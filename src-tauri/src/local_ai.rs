//! Local editor inference through ONNX Runtime (`ort`, CPU execution provider; decisions D1, D7):
//! SAM 2.1 click/box selection, subject matting (BiRefNet lite, MODNet), person parts (MediaPipe
//! selfie multiclass), depth (Depth Anything V2 Small) and erase (MI-GAN, LaMa). Images arrive as raw
//! RGBA in the IPC body (size in `x-w` / `x-h`); masks go back as one byte per pixel at that size.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
};

use image::{GrayImage, ImageBuffer, Luma, RgbaImage, imageops::FilterType};
use ort::{
    environment::Environment,
    session::{
        Session,
        builder::{AutoDevicePolicy, GraphOptimizationLevel},
    },
    value::Tensor,
};
use tauri::{AppHandle, Manager, ipc::Response};

use crate::{Core, local_models};

const MEAN: [f32; 3] = [0.485, 0.456, 0.406];
const STD: [f32; 3] = [0.229, 0.224, 0.225];
const HALF: [f32; 3] = [0.5, 0.5, 0.5];
/// Largest image side the core accepts (the editor's `WORK_MAX`).
const MAX_SIDE: u32 = 8192;

static ENV: LazyLock<Result<Environment, String>> =
    LazyLock::new(|| ort::init().build().map_err(|e| e.to_string()));

// ponytail: one lock for every session, so two inferences never run at once; per-model locks if
// a slow erase ever blocks object-select clicks for too long.
static SESSIONS: LazyLock<Mutex<HashMap<PathBuf, Session>>> = LazyLock::new(Default::default);

/// Runs `f` on the session for `path`, loading it on first use.
fn with_session<T>(
    path: &Path,
    f: impl FnOnce(&mut Session) -> Result<T, String>,
) -> Result<T, String> {
    let mut map = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
    if !map.contains_key(path) {
        let env = ENV.as_ref().map_err(Clone::clone)?;
        let build = || -> ort::Result<Session> {
            Session::builder(env)?
                .with_optimization_level(GraphOptimizationLevel::Level3)?
                // Without this ort registers CoreML on macOS by itself, which fails or crawls (D1).
                .with_auto_device(AutoDevicePolicy::PreferCPU)?
                .commit_from_file(path)
        };
        let s = build().map_err(|e| format!("{}: {e}", path.display()))?;
        map.insert(path.to_path_buf(), s);
    }
    f(map.get_mut(path).expect("inserted above"))
}

/// Drops sessions and cached embeddings of a model folder (before it is deleted).
pub fn forget(dir: &Path) {
    SESSIONS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .retain(|p, _| !p.starts_with(dir));
    EMBEDDINGS.lock().unwrap_or_else(|e| e.into_inner()).clear();
}

fn err(e: ort::Error) -> String {
    e.to_string()
}

/// `img` stretched to `w`×`h` as normalised CHW floats.
fn chw(img: &RgbaImage, w: u32, h: u32, mean: [f32; 3], std: [f32; 3]) -> Vec<f32> {
    let r = image::imageops::resize(img, w, h, FilterType::Triangle);
    let n = (w * h) as usize;
    let mut out = vec![0f32; 3 * n];
    for (i, p) in r.pixels().enumerate() {
        for c in 0..3 {
            out[c * n + i] = (p[c] as f32 / 255.0 - mean[c]) / std[c];
        }
    }
    out
}

/// A `w`×`h` float plane mapped through `f` to bytes and resized to `W`×`H`.
fn plane(data: &[f32], w: u32, h: u32, ow: u32, oh: u32, f: impl Fn(f32) -> f32) -> Vec<u8> {
    let g: GrayImage = ImageBuffer::from_fn(w, h, |x, y| {
        Luma([(f(data[(y * w + x) as usize]) * 255.0)
            .round()
            .clamp(0.0, 255.0) as u8])
    });
    if (w, h) == (ow, oh) {
        return g.into_raw();
    }
    image::imageops::resize(&g, ow, oh, FilterType::Triangle).into_raw()
}

fn sigmoid(v: f32) -> f32 {
    1.0 / (1.0 + (-v).exp())
}

/// Nearest multiple of `k` (at least `k`).
fn multiple(v: f32, k: u32) -> u32 {
    ((v / k as f32).round() as u32).max(1) * k
}

/// Model input size keeping the aspect: longest side `long`, both sides multiples of `k`.
fn fit(w: u32, h: u32, long: u32, k: u32) -> (u32, u32) {
    let s = long as f32 / w.max(h) as f32;
    (multiple(w as f32 * s, k), multiple(h as f32 * s, k))
}

/// Subject matte (255 = subject) at the image size.
pub fn matte(model: &str, s: &mut Session, img: &RgbaImage) -> Result<Vec<u8>, String> {
    let (w, h) = img.dimensions();
    match model {
        "birefnet-lite" => {
            let x = Tensor::from_array(([1usize, 3, 1024, 1024], chw(img, 1024, 1024, MEAN, STD)))
                .map_err(err)?;
            let out = s.run(ort::inputs!["input_image" => x]).map_err(err)?;
            let (_, d) = out["output_image"]
                .try_extract_tensor::<f32>()
                .map_err(err)?;
            Ok(plane(d, 1024, 1024, w, h, sigmoid))
        }
        "modnet" => {
            let (iw, ih) = fit(w, h, 512, 32);
            let x = Tensor::from_array((
                [1usize, 3, ih as usize, iw as usize],
                chw(img, iw, ih, HALF, HALF),
            ))
            .map_err(err)?;
            let out = s.run(ort::inputs!["input" => x]).map_err(err)?;
            let (_, d) = out["output"].try_extract_tensor::<f32>().map_err(err)?;
            Ok(plane(d, iw, ih, w, h, |v| v))
        }
        _ => Err(format!("{model} is not a matting model")),
    }
}

/// MediaPipe selfie multiclass: summed probability of `classes` (0 background, 1 hair, 2 body
/// skin, 3 face skin, 4 clothes, 5 accessories) at the image size.
pub fn parts(s: &mut Session, img: &RgbaImage, classes: &[usize]) -> Result<Vec<u8>, String> {
    let (w, h) = img.dimensions();
    let r = image::imageops::resize(img, 256, 256, FilterType::Triangle);
    let px: Vec<f32> = r
        .pixels()
        .flat_map(|p| [p[0], p[1], p[2]].map(|v| v as f32 / 255.0))
        .collect();
    let x = Tensor::from_array(([1usize, 256, 256, 3], px)).map_err(err)?;
    let out = s.run(ort::inputs!["input_29" => x]).map_err(err)?;
    let (_, d) = out["Identity"].try_extract_tensor::<f32>().map_err(err)?;
    let probs: Vec<f32> = d
        .as_chunks::<6>()
        .0
        .iter()
        .map(|l| {
            let m = l.iter().copied().fold(f32::MIN, f32::max);
            let e: Vec<f32> = l.iter().map(|v| (v - m).exp()).collect();
            let sum: f32 = e.iter().sum();
            classes.iter().filter_map(|&c| e.get(c)).sum::<f32>() / sum
        })
        .collect();
    Ok(plane(&probs, 256, 256, w, h, |v| v))
}

/// Relative depth, 255 = nearest, at the image size.
pub fn depth(s: &mut Session, img: &RgbaImage) -> Result<Vec<u8>, String> {
    let (w, h) = img.dimensions();
    let (iw, ih) = fit(w, h, 518, 14);
    let x = Tensor::from_array((
        [1usize, 3, ih as usize, iw as usize],
        chw(img, iw, ih, MEAN, STD),
    ))
    .map_err(err)?;
    let out = s.run(ort::inputs!["pixel_values" => x]).map_err(err)?;
    let (shape, d) = out["predicted_depth"]
        .try_extract_tensor::<f32>()
        .map_err(err)?;
    let (oh, ow) = (shape[1] as u32, shape[2] as u32);
    let lo = d.iter().copied().fold(f32::MAX, f32::min);
    let hi = d.iter().copied().fold(f32::MIN, f32::max);
    let span = (hi - lo).max(1e-6);
    Ok(plane(d, ow, oh, w, h, |v| (v - lo) / span))
}

/// SAM image embeddings of one image (shapes and data of the encoder's three outputs).
pub struct Embedding {
    w: u32,
    h: u32,
    parts: [(Vec<usize>, Vec<f32>); 3],
}

pub fn sam_embed(enc: &mut Session, img: &RgbaImage) -> Result<Embedding, String> {
    let (w, h) = img.dimensions();
    // The SAM 2 processor stretches to 1024² (no letterbox); prompts are scaled the same way.
    let x = Tensor::from_array(([1usize, 3, 1024, 1024], chw(img, 1024, 1024, MEAN, STD)))
        .map_err(err)?;
    let out = enc.run(ort::inputs!["pixel_values" => x]).map_err(err)?;
    let part = |k: &str| -> Result<(Vec<usize>, Vec<f32>), String> {
        let (s, d) = out[k].try_extract_tensor::<f32>().map_err(err)?;
        Ok((s.iter().map(|&v| v as usize).collect(), d.to_vec()))
    };
    Ok(Embedding {
        w,
        h,
        parts: [
            part("image_embeddings.0")?,
            part("image_embeddings.1")?,
            part("image_embeddings.2")?,
        ],
    })
}

/// Mask for clicks `[x, y, label]` (1 = add, 0 = remove) and an optional box `[x0, y0, x1, y1]`,
/// in image pixels; 255 = inside, at the embedded image's size.
pub fn sam_decode(
    dec: &mut Session,
    e: &Embedding,
    points: &[[f32; 3]],
    bbox: Option<[f32; 4]>,
) -> Result<Vec<u8>, String> {
    let (sx, sy) = (1024.0 / e.w as f32, 1024.0 / e.h as f32);
    let pts: Vec<f32> = points.iter().flat_map(|p| [p[0] * sx, p[1] * sy]).collect();
    let labels: Vec<i64> = points.iter().map(|p| p[2] as i64).collect();
    let boxes: Vec<f32> = bbox
        .map(|b| vec![b[0] * sx, b[1] * sy, b[2] * sx, b[3] * sy])
        .unwrap_or_default();
    let emb = |i: usize| {
        let (s, d) = &e.parts[i];
        Tensor::from_array((s.clone(), d.clone())).map_err(err)
    };
    let out = dec
        .run(ort::inputs![
            "input_points" => Tensor::from_array(([1usize, 1, points.len(), 2], pts)).map_err(err)?,
            "input_labels" => Tensor::from_array(([1usize, 1, points.len()], labels)).map_err(err)?,
            "input_boxes" => Tensor::from_array(([1usize, boxes.len() / 4, 4], boxes)).map_err(err)?,
            "image_embeddings.0" => emb(0)?,
            "image_embeddings.1" => emb(1)?,
            "image_embeddings.2" => emb(2)?,
        ])
        .map_err(err)?;
    let (shape, masks) = out["pred_masks"].try_extract_tensor::<f32>().map_err(err)?;
    let (_, iou) = out["iou_scores"].try_extract_tensor::<f32>().map_err(err)?;
    let (mh, mw) = (shape[3] as u32, shape[4] as u32);
    let best = (0..iou.len())
        .max_by(|a, b| iou[*a].total_cmp(&iou[*b]))
        .unwrap_or(0);
    let n = (mw * mh) as usize;
    let logits = masks
        .get(best * n..(best + 1) * n)
        .ok_or("SAM returned no mask")?;
    // Upscale the logits, then squash: smoother edges than upscaling a thresholded mask. (The
    // image crate clamps f32 pixels to 0…1 when resizing, so this is done by hand.)
    Ok(bilinear(logits, mw, mh, e.w, e.h)
        .into_iter()
        .map(|v| (sigmoid(v * 2.0) * 255.0).round() as u8)
        .collect())
}

/// Bilinear resize of a float plane (pixel centres aligned), without clamping.
fn bilinear(src: &[f32], w: u32, h: u32, ow: u32, oh: u32) -> Vec<f32> {
    let at = |x: i64, y: i64| {
        src[(y.clamp(0, h as i64 - 1) * w as i64 + x.clamp(0, w as i64 - 1)) as usize]
    };
    let (kx, ky) = (w as f32 / ow as f32, h as f32 / oh as f32);
    let mut out = Vec::with_capacity((ow * oh) as usize);
    for y in 0..oh {
        let fy = (y as f32 + 0.5) * ky - 0.5;
        let (y0, ty) = (fy.floor() as i64, fy - fy.floor());
        for x in 0..ow {
            let fx = (x as f32 + 0.5) * kx - 0.5;
            let (x0, tx) = (fx.floor() as i64, fx - fx.floor());
            let top = at(x0, y0) * (1.0 - tx) + at(x0 + 1, y0) * tx;
            let bot = at(x0, y0 + 1) * (1.0 - tx) + at(x0 + 1, y0 + 1) * tx;
            out.push(top * (1.0 - ty) + bot * ty);
        }
    }
    out
}

/// Fills the pixels whose alpha is set (alpha = coverage of the hole); returns opaque RGBA.
pub fn inpaint(model: &str, s: &mut Session, img: &RgbaImage) -> Result<Vec<u8>, String> {
    let (w, h) = img.dimensions();
    let n = (w * h) as usize;
    let rgb = match model {
        "migan" => {
            let mut im = vec![0u8; 3 * n];
            let mut mk = vec![0u8; n];
            for (i, p) in img.pixels().enumerate() {
                for c in 0..3 {
                    im[c * n + i] = p[c];
                }
                // MI-GAN: 0 = hole (D1).
                mk[i] = if p[3] >= 128 { 0 } else { 255 };
            }
            let out = s
                .run(ort::inputs![
                    "image" => Tensor::from_array(([1usize, 3, h as usize, w as usize], im)).map_err(err)?,
                    "mask" => Tensor::from_array(([1usize, 1, h as usize, w as usize], mk)).map_err(err)?,
                ])
                .map_err(err)?;
            let (_, d) = out["result"].try_extract_tensor::<u8>().map_err(err)?;
            d.to_vec()
        }
        "lama" => {
            // The export takes only 512²; it is resized there and back.
            let small = image::imageops::resize(img, 512, 512, FilterType::Triangle);
            let k = 512 * 512;
            let mut im = vec![0f32; 3 * k];
            let mut mk = vec![0f32; k];
            for (i, p) in small.pixels().enumerate() {
                for c in 0..3 {
                    im[c * k + i] = p[c] as f32 / 255.0;
                }
                mk[i] = if p[3] >= 32 { 1.0 } else { 0.0 };
            }
            let out = s
                .run(ort::inputs![
                    "image" => Tensor::from_array(([1usize, 3, 512, 512], im)).map_err(err)?,
                    "mask" => Tensor::from_array(([1usize, 1, 512, 512], mk)).map_err(err)?,
                ])
                .map_err(err)?;
            let (_, d) = out["output"].try_extract_tensor::<f32>().map_err(err)?;
            let res: RgbaImage = ImageBuffer::from_fn(512, 512, |x, y| {
                let i = (y * 512 + x) as usize;
                let v = |c: usize| d[c * k + i].round().clamp(0.0, 255.0) as u8;
                image::Rgba([v(0), v(1), v(2), 255])
            });
            let big = image::imageops::resize(&res, w, h, FilterType::CatmullRom);
            let mut out = vec![0u8; 3 * n];
            for (i, p) in big.pixels().enumerate() {
                for c in 0..3 {
                    out[c * n + i] = p[c];
                }
            }
            out
        }
        _ => return Err(format!("{model} is not an erase model")),
    };
    // Planar RGB → RGBA; pixels outside the hole stay exactly as sent.
    let mut out = Vec::with_capacity(4 * n);
    for (i, p) in img.pixels().enumerate() {
        let a = p[3] as u32;
        for c in 0..3 {
            let v = rgb[c * n + i] as u32;
            out.push(((v * a + p[c] as u32 * (255 - a)) / 255) as u8);
        }
        out.push(255);
    }
    Ok(out)
}

static EMBEDDINGS: LazyLock<Mutex<Vec<(String, Embedding)>>> = LazyLock::new(Default::default);

fn header(req: &tauri::ipc::Request<'_>, k: &str) -> String {
    req.headers()
        .get(k)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_owned()
}

/// The RGBA body with its size from `x-w` / `x-h`.
fn body_image(req: &tauri::ipc::Request<'_>) -> Result<RgbaImage, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = req.body() else {
        return Err("expected RGBA bytes".into());
    };
    let w: u32 = header(req, "x-w").parse().map_err(|_| "x-w")?;
    let h: u32 = header(req, "x-h").parse().map_err(|_| "x-h")?;
    if w == 0 || h == 0 || w > MAX_SIDE || h > MAX_SIDE {
        return Err("bad image size".into());
    }
    RgbaImage::from_raw(w, h, bytes.clone()).ok_or_else(|| "size does not match the bytes".into())
}

/// Model file `index` of `id` (only models of `purpose`).
fn model_path(app: &AppHandle, id: &str, purpose: &str, index: usize) -> Result<PathBuf, String> {
    let m = local_models::find(id)
        .filter(|m| m.purpose == purpose)
        .ok_or_else(|| format!("{id} is not a {purpose} model"))?;
    let f = m.files.get(index).ok_or("model file")?;
    local_models::path(&app.state::<Core>().data, id, &f.name)
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_matte(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<Response, String> {
    let img = body_image(&request)?;
    let id = header(&request, "x-model");
    let path = model_path(&app, &id, "subject", 0)?;
    blocking(move || with_session(&path, |s| matte(&id, s, &img)))
        .await
        .map(Response::new)
}

#[tauri::command]
pub async fn local_parts(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<Response, String> {
    let img = body_image(&request)?;
    let classes: Vec<usize> = header(&request, "x-classes")
        .split(',')
        .filter_map(|c| c.trim().parse().ok())
        .filter(|&c| c < 6)
        .collect();
    let path = model_path(&app, "selfie-multiclass", "parts", 0)?;
    blocking(move || with_session(&path, |s| parts(s, &img, &classes)))
        .await
        .map(Response::new)
}

#[tauri::command]
pub async fn local_depth(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<Response, String> {
    let img = body_image(&request)?;
    let path = model_path(&app, "depth-anything-v2-small", "depth", 0)?;
    blocking(move || with_session(&path, |s| depth(s, &img)))
        .await
        .map(Response::new)
}

/// Computes and keeps the SAM embedding of the body image under `x-key` (the last two stay).
#[tauri::command]
pub async fn local_sam_embed(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let img = body_image(&request)?;
    let key = header(&request, "x-key");
    let path = model_path(&app, "sam2.1-tiny", "object", 0)?;
    let e = blocking(move || with_session(&path, |s| sam_embed(s, &img))).await?;
    let mut cache = EMBEDDINGS.lock().unwrap_or_else(|e| e.into_inner());
    cache.retain(|(k, _)| *k != key);
    cache.push((key, e));
    if cache.len() > 2 {
        cache.remove(0);
    }
    Ok(())
}

#[tauri::command]
pub fn local_sam_has(key: String) -> bool {
    EMBEDDINGS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .any(|(k, _)| *k == key)
}

#[tauri::command]
pub async fn local_sam_decode(
    app: AppHandle,
    key: String,
    points: Vec<[f32; 3]>,
    bbox: Option<[f32; 4]>,
) -> Result<Response, String> {
    if points.is_empty() && bbox.is_none() {
        return Err("no prompt".into());
    }
    let path = model_path(&app, "sam2.1-tiny", "object", 2)?;
    blocking(move || {
        let cache = EMBEDDINGS.lock().unwrap_or_else(|e| e.into_inner());
        let (_, e) = cache
            .iter()
            .find(|(k, _)| *k == key)
            .ok_or("embedding_missing")?;
        with_session(&path, |s| sam_decode(s, e, &points, bbox))
    })
    .await
    .map(Response::new)
}

#[tauri::command]
pub async fn local_inpaint(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<Response, String> {
    let img = body_image(&request)?;
    let id = header(&request, "x-model");
    let path = model_path(&app, &id, "erase", 0)?;
    blocking(move || with_session(&path, |s| inpaint(&id, s, &img)))
        .await
        .map(Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn input_sizes_keep_the_aspect_on_the_grid() {
        assert_eq!(fit(4000, 3000, 512, 32), (512, 384));
        assert_eq!(fit(1000, 1000, 518, 14), (518, 518));
        assert_eq!(fit(1920, 1080, 518, 14), (518, 294));
        assert_eq!(fit(10, 4000, 512, 32), (32, 512));
    }

    #[test]
    fn bilinear_keeps_values_outside_zero_to_one() {
        let out = bilinear(&[-10.0, 10.0], 2, 1, 4, 1);
        assert_eq!(out[0], -10.0);
        assert_eq!(out[3], 10.0);
        assert!(out[1] < 0.0 && out[2] > 0.0);
    }

    #[test]
    fn planes_resize_and_map() {
        let p = plane(&[0.0, 1.0, 0.5, 0.25], 2, 2, 2, 2, |v| v);
        assert_eq!(p, vec![0, 255, 128, 64]);
        assert_eq!(plane(&[1.0; 4], 2, 2, 5, 3, |v| v).len(), 15);
    }

    /// Cold and warm latency of every model on a 1024×768 image (`ECRU_TEST_MODELS` as below).
    #[test]
    #[ignore]
    fn bench() {
        let dir = PathBuf::from(std::env::var("ECRU_TEST_MODELS").expect("ECRU_TEST_MODELS"));
        let img: RgbaImage = ImageBuffer::from_fn(1024, 768, |x, y| {
            image::Rgba([(x / 4) as u8, (y / 3) as u8, 90, 255])
        });
        let run =
            |name: &str, path: PathBuf, f: &dyn Fn(&mut Session) -> Result<Vec<u8>, String>| {
                let t = std::time::Instant::now();
                with_session(&path, f).unwrap();
                let cold = t.elapsed();
                let t = std::time::Instant::now();
                for _ in 0..3 {
                    with_session(&path, f).unwrap();
                }
                println!("{name}: cold {cold:?}, warm {:?}", t.elapsed() / 3);
            };
        for (id, file) in std::env::var("ECRU_BENCH")
            .unwrap_or_default()
            .split(',')
            .filter_map(|x| x.split_once(':'))
        {
            let path = dir.join(file);
            match id {
                "sam" => run(file, path, &|s| sam_embed(s, &img).map(|_| vec![])),
                "birefnet-lite" | "modnet" => run(file, path, &|s| matte(id, s, &img)),
                "depth" => run(file, path, &|s| depth(s, &img)),
                "parts" => run(file, path, &|s| parts(s, &img, &[1])),
                "migan" | "lama" => run(file, path, &|s| inpaint(id, s, &img)),
                _ => {}
            }
        }
    }

    /// The real models, from `ECRU_TEST_MODELS` (a folder with the files of
    /// `config/local-models.json` in one folder per model id, as the app keeps them). Prints latencies; checks the outputs are plausible.
    #[test]
    #[ignore]
    fn real_models() {
        let dir = PathBuf::from(std::env::var("ECRU_TEST_MODELS").expect("ECRU_TEST_MODELS"));
        let file = |id: &str, i: usize| {
            dir.join(id)
                .join(&local_models::find(id).unwrap().files[i].name)
        };
        // Synthetic photo: a cream disc (the "subject") on a navy-to-teal gradient.
        let img: RgbaImage = ImageBuffer::from_fn(640, 480, |x, y| {
            let d = ((x as f32 - 320.0).powi(2) + (y as f32 - 240.0).powi(2)).sqrt();
            if d < 120.0 {
                image::Rgba([235, 225, 200, 255])
            } else {
                image::Rgba([10, 20 + (y / 4) as u8, 60 + (x / 8) as u8, 255])
            }
        });
        let at = |m: &[u8], x: u32, y: u32| m[(y * 640 + x) as usize];
        let t = std::time::Instant::now();
        let e = with_session(&file("sam2.1-tiny", 0), |s| sam_embed(s, &img)).unwrap();
        println!("sam embed {:?}", t.elapsed());
        let t = std::time::Instant::now();
        let m = with_session(&file("sam2.1-tiny", 2), |s| {
            sam_decode(s, &e, &[[320.0, 240.0, 1.0]], None)
        })
        .unwrap();
        println!("sam decode {:?}", t.elapsed());
        println!(
            "click: centre {} corner {}",
            at(&m, 320, 240),
            at(&m, 20, 20)
        );
        if let Ok(d) = std::env::var("ECRU_TEST_OUT") {
            GrayImage::from_raw(640, 480, m.clone())
                .unwrap()
                .save(format!("{d}/sam-click.png"))
                .unwrap();
        }
        assert!(
            at(&m, 320, 240) > 200 && at(&m, 20, 20) < 50,
            "click selects the disc"
        );
        let m = with_session(&file("sam2.1-tiny", 2), |s| {
            sam_decode(s, &e, &[], Some([190.0, 110.0, 450.0, 370.0]))
        })
        .unwrap();
        assert!(
            at(&m, 320, 240) > 200 && at(&m, 20, 20) < 50,
            "box selects the disc"
        );
        for id in ["birefnet-lite", "modnet"] {
            let t = std::time::Instant::now();
            let m = with_session(&file(id, 0), |s| matte(id, s, &img)).unwrap();
            println!(
                "{id} {:?} centre {} corner {}",
                t.elapsed(),
                at(&m, 320, 240),
                at(&m, 5, 5)
            );
            assert_eq!(m.len(), 640 * 480);
        }
        let t = std::time::Instant::now();
        let m = with_session(&file("selfie-multiclass", 0), |s| parts(s, &img, &[0])).unwrap();
        println!(
            "parts {:?} background at corner {}",
            t.elapsed(),
            at(&m, 5, 5)
        );
        let t = std::time::Instant::now();
        let m = with_session(&file("depth-anything-v2-small", 0), |s| depth(s, &img)).unwrap();
        println!(
            "depth {:?} centre {} corner {}",
            t.elapsed(),
            at(&m, 320, 240),
            at(&m, 5, 5)
        );
        // Erase: punch a hole into the disc's right edge and fill it.
        let mut hole = img.clone();
        for p in hole.pixels_mut() {
            p.0[3] = 0;
        }
        for y in 200..280 {
            for x in 400..480 {
                hole.get_pixel_mut(x, y).0[3] = 255;
            }
        }
        for id in ["migan", "lama"] {
            let t = std::time::Instant::now();
            let out = with_session(&file(id, 0), |s| inpaint(id, s, &hole)).unwrap();
            println!("{id} {:?}", t.elapsed());
            assert_eq!(out.len(), 640 * 480 * 4);
            // Outside the hole the pixels come back unchanged.
            assert_eq!(
                &out[..4],
                &[
                    img.get_pixel(0, 0).0[0],
                    img.get_pixel(0, 0).0[1],
                    img.get_pixel(0, 0).0[2],
                    255
                ]
            );
            if let Ok(d) = std::env::var("ECRU_TEST_OUT") {
                RgbaImage::from_raw(640, 480, out)
                    .unwrap()
                    .save(format!("{d}/{id}.png"))
                    .unwrap();
            }
        }
    }
}
