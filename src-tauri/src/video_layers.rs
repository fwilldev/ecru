//! Layers on a video (local edits and video templates): the window renders the layers (text, logos,
//! shapes) as ONE transparent PNG at the output size; here ffmpeg reframes the clip to that size
//! (cover crop, or contain on a colour or a blurred copy of itself) and lays the PNG over the whole
//! duration in one pass. The router's `overlay` tool only places an asset at x/y/width and cannot
//! reframe, and it would need the layer PNG as a library asset, so Ecru runs the app's ffmpeg itself.
//! The result is saved like other edits: a new asset with an `edit` thread to the clip and reference
//! threads to the logos. Free and local.

use std::path::Path;

use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::{Core, library};

const MAX_LAYER: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// What the window computed with the local-edit layout (`renderVideoLayers`).
#[derive(Debug, Clone, Deserialize)]
pub struct Spec {
    pub source: String,
    /// Output size (even numbers for yuv420p).
    pub width: u32,
    pub height: u32,
    /// Part of the clip to show (source pixels); none: all of it.
    #[serde(default)]
    pub crop: Option<Rect>,
    /// Where the (cropped) clip sits in the output; none: the whole frame.
    #[serde(default, rename = "box")]
    pub place: Option<Rect>,
    /// Around a contained clip: a colour, or `blur` (the clip itself, blurred).
    #[serde(default)]
    pub background: Option<String>,
    #[serde(default)]
    pub project: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub refs: Vec<String>,
    /// The design version this one revises.
    #[serde(default, rename = "revisionOf")]
    pub revision_of: Option<String>,
    #[serde(default)]
    pub ops: Value,
}

/// A CSS colour as ffmpeg takes it (`#rgb`/`#rrggbb`/`#rrggbbaa` → `0xRRGGBB[@a]`, names as they are).
pub fn ff_color(c: &str) -> Result<String, String> {
    let bad = || format!("`{c}` is not a colour");
    match c.strip_prefix('#') {
        Some(h) if h.chars().all(|c| c.is_ascii_hexdigit()) => {
            let full: String = match h.len() {
                3 | 4 => h.chars().flat_map(|c| [c, c]).collect(),
                6 | 8 => h.to_owned(),
                _ => return Err(bad()),
            };
            let (rgb, a) = full.split_at(6);
            Ok(if a.is_empty() {
                format!("0x{rgb}")
            } else {
                let alpha = u8::from_str_radix(a, 16).map_err(|_| bad())?;
                format!("0x{rgb}@{:.3}", f64::from(alpha) / 255.0)
            })
        }
        None if !c.is_empty() && c.len() <= 20 && c.chars().all(|c| c.is_ascii_alphabetic()) => {
            Ok(c.to_ascii_lowercase())
        }
        _ => Err(bad()),
    }
}

fn even(n: f64) -> u32 {
    ((n.round() as u32) / 2 * 2).max(2)
}

/// The `-filter_complex` graph: input 0 the clip, input 1 the layer PNG; output `[out]`.
pub fn filter(spec: &Spec) -> Result<String, String> {
    let (w, h) = (spec.width, spec.height);
    if !(16..=8192).contains(&w) || !(16..=8192).contains(&h) || w % 2 == 1 || h % 2 == 1 {
        return Err("the output size must be even and 16 to 8192 px".into());
    }
    let crop = match spec.crop {
        Some(r) if r.w >= 2.0 && r.h >= 2.0 && r.x >= 0.0 && r.y >= 0.0 => format!(
            "crop={}:{}:{}:{},",
            even(r.w),
            even(r.h),
            r.x.round() as u32,
            r.y.round() as u32
        ),
        Some(_) => return Err("invalid crop".into()),
        None => String::new(),
    };
    let place = spec.place.unwrap_or(Rect {
        x: 0.0,
        y: 0.0,
        w: f64::from(w),
        h: f64::from(h),
    });
    let (bw, bh) = (even(place.w).min(w), even(place.h).min(h));
    let (bx, by) = (
        place.x.round().max(0.0) as u32,
        place.y.round().max(0.0) as u32,
    );
    let full = bw == w && bh == h;
    let base = match spec.background.as_deref() {
        _ if full => format!("[0:v]{crop}scale={w}:{h},setsar=1[base]"),
        Some("blur") => format!(
            "[0:v]split=2[a][b];[a]scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},boxblur=luma_radius=min(h\\,w)/20:luma_power=2,setsar=1[bg];[b]{crop}scale={bw}:{bh},setsar=1[fg];[bg][fg]overlay={bx}:{by}[base]"
        ),
        bg => format!(
            "[0:v]{crop}scale={bw}:{bh},setsar=1,pad={w}:{h}:{bx}:{by}:color={}[base]",
            ff_color(bg.unwrap_or("black"))?
        ),
    };
    Ok(format!(
        "{base};[1:v]scale={w}:{h},format=rgba[ov];[base][ov]overlay=0:0:format=auto,format=yuv420p[out]"
    ))
}

/// Runs ffmpeg: `video` + `layer` (PNG) → `out` (H.264 MP4, audio re-encoded to AAC when present).
pub async fn composite(
    ffmpeg: &Path,
    video: &Path,
    layer: &Path,
    out: &Path,
    spec: &Spec,
) -> Result<(), String> {
    let graph = filter(spec)?;
    let mut cmd = tokio::process::Command::new(ffmpeg);
    cmd.args(["-v", "error", "-nostdin", "-y", "-i"])
        .arg(video)
        .arg("-i")
        .arg(layer)
        .args([
            "-filter_complex",
            &graph,
            "-map",
            "[out]",
            "-map",
            "0:a?",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "18",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
        ])
        .arg(out);
    #[cfg(windows)]
    cmd.creation_flags(crate::sidecar::CREATE_NO_WINDOW);
    let res = cmd.output().await.map_err(|e| format!("ffmpeg: {e}"))?;
    if !res.status.success() {
        return Err(format!(
            "ffmpeg could not put the layers on the video: {}",
            String::from_utf8_lossy(&res.stderr).trim()
        ));
    }
    Ok(())
}

/// The layer PNG as the raw body, the spec as JSON in `x-spec`; returns the new video asset.
/// An activity entry (kind `edit`, step `render`); `x-activity-id` appends to the UI's.
#[tauri::command]
pub async fn video_layers_save(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<library::Item, String> {
    use crate::activity::{self, Kind, New, Source, Step};
    let core = app.state::<Core>();
    let new = New {
        kind: Kind::Edit,
        source: Source::Editor,
        ..Default::default()
    };
    let work = save_layers(&core, &request);
    activity::track(
        &core,
        activity::header(&request),
        new,
        Step::new("render"),
        work,
        activity::made,
    )
    .await
}

async fn save_layers(
    core: &Core,
    request: &tauri::ipc::Request<'_>,
) -> Result<library::Item, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the layer image".into());
    };
    if bytes.len() > MAX_LAYER || !bytes.starts_with(b"\x89PNG") {
        return Err("the layers must be a PNG".into());
    }
    let spec: Spec = request
        .headers()
        .get("x-spec")
        .and_then(|v| v.to_str().ok())
        .map(library::decode)
        .and_then(|s| serde_json::from_str(&s).ok())
        .ok_or("invalid layer spec")?;
    if !crate::local_edit::asset_ref(&spec.source) || spec.source.starts_with('{') {
        return Err("invalid source asset id".into());
    }
    if spec
        .refs
        .iter()
        .any(|r| !crate::local_edit::asset_ref(r) || r.starts_with('{'))
    {
        return Err("invalid reference asset id".into());
    }
    let ffmpeg = core
        .ffmpeg
        .ffmpeg
        .as_ref()
        .ok_or(crate::local_edit::NO_FFMPEG)?
        .path
        .clone();
    let video = core
        .library
        .asset(&spec.source)
        .and_then(|a| a["path"].as_str().map(std::path::PathBuf::from))
        .ok_or_else(|| format!("no video {}", spec.source))?;
    let tmp = std::env::temp_dir();
    let tag = uuid::Uuid::new_v4().simple().to_string();
    let layer = tmp.join(format!("ecru-layers-{tag}.png"));
    let out = tmp.join(format!("ecru-layers-{tag}.mp4"));
    tokio::fs::write(&layer, bytes)
        .await
        .map_err(|e| e.to_string())?;
    let made = composite(&ffmpeg, &video, &layer, &out, &spec).await;
    let _ = tokio::fs::remove_file(&layer).await;
    if let Err(e) = made {
        let _ = tokio::fs::remove_file(&out).await;
        return Err(e);
    }
    let recipe = serde_json::json!({ "v": 1, "kind": "local_edit", "ops": spec.ops }).to_string();
    crate::editor::save_file(
        core,
        &out,
        spec.name.as_deref().unwrap_or("Video layers"),
        spec.source.clone(),
        spec.refs.clone(),
        spec.revision_of
            .clone()
            .filter(|r| crate::local_edit::asset_ref(r) && !r.starts_with('{')),
        spec.project.clone().filter(|p| !p.trim().is_empty()),
        crate::local_edit::OPS_PREFIX,
        &recipe,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(v: Value) -> Spec {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn colours_for_ffmpeg() {
        assert_eq!(ff_color("#fff").unwrap(), "0xffffff");
        assert_eq!(ff_color("#112233").unwrap(), "0x112233");
        assert_eq!(ff_color("#00000080").unwrap(), "0x000000@0.502");
        assert_eq!(ff_color("Black").unwrap(), "black");
        assert!(ff_color("rgb(0,0,0)").is_err());
    }

    #[test]
    fn filter_graphs() {
        let cover = spec(serde_json::json!({
            "source": "v1", "width": 1080, "height": 1920,
            "crop": { "x": 656.2, "y": 0, "w": 607.5, "h": 1080 }
        }));
        assert_eq!(
            filter(&cover).unwrap(),
            "[0:v]crop=608:1080:656:0,scale=1080:1920,setsar=1[base];[1:v]scale=1080:1920,format=rgba[ov];[base][ov]overlay=0:0:format=auto,format=yuv420p[out]"
        );
        let contain = spec(serde_json::json!({
            "source": "v1", "width": 1080, "height": 1920,
            "box": { "x": 0, "y": 656.25, "w": 1080, "h": 607.5 }, "background": "#112233"
        }));
        assert!(
            filter(&contain).unwrap().starts_with(
                "[0:v]scale=1080:608,setsar=1,pad=1080:1920:0:656:color=0x112233[base];"
            )
        );
        let blur = spec(serde_json::json!({
            "source": "v1", "width": 1080, "height": 1920,
            "box": { "x": 0, "y": 656, "w": 1080, "h": 608 }, "background": "blur"
        }));
        let g = filter(&blur).unwrap();
        assert!(
            g.contains("split=2[a][b]")
                && g.contains("boxblur")
                && g.contains("[bg][fg]overlay=0:656[base]"),
            "{g}"
        );
        let odd = spec(serde_json::json!({ "source": "v1", "width": 1081, "height": 1920 }));
        assert!(filter(&odd).is_err());
    }

    /// Real ffmpeg (skipped when it is not installed): a 2 s 640×360 test clip with a tone gets a
    /// half-transparent 1080×1920 layer; the result is 1080×1920 H.264 with audio, about 2 s long.
    #[tokio::test]
    async fn composites_layers_over_a_test_clip() {
        let status = crate::ffmpeg::detect();
        let (Some(ff), Some(probe)) = (status.ffmpeg, status.ffprobe) else {
            return;
        };
        let dir = tempfile::tempdir().unwrap();
        let clip = dir.path().join("clip.mp4");
        let layer = dir.path().join("layer.png");
        let out = dir.path().join("out.mp4");
        let run = |args: &[&str], out: &Path| {
            let ok = std::process::Command::new(&ff.path)
                .args(["-v", "error", "-y"])
                .args(args)
                .arg(out)
                .status()
                .unwrap()
                .success();
            assert!(ok, "{args:?}");
        };
        run(
            &[
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=640x360:rate=25:duration=2",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=2",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-shortest",
            ],
            &clip,
        );
        run(
            &[
                "-f",
                "lavfi",
                "-i",
                "color=c=red@0.5:s=1080x1920,format=rgba",
                "-frames:v",
                "1",
            ],
            &layer,
        );
        for s in [
            spec(
                serde_json::json!({ "source": "v", "width": 1080, "height": 1920, "box": { "x": 0, "y": 656, "w": 1080, "h": 608 }, "background": "blur" }),
            ),
            spec(
                serde_json::json!({ "source": "v", "width": 1080, "height": 1920, "crop": { "x": 218, "y": 0, "w": 203, "h": 360 } }),
            ),
        ] {
            composite(&ff.path, &clip, &layer, &out, &s).await.unwrap();
            let info = std::process::Command::new(&probe.path)
                .args([
                    "-v",
                    "error",
                    "-show_entries",
                    "stream=codec_type,width,height:format=duration",
                    "-of",
                    "json",
                ])
                .arg(&out)
                .output()
                .unwrap();
            let v: Value = serde_json::from_slice(&info.stdout).unwrap();
            let streams = v["streams"].as_array().unwrap();
            let video = streams.iter().find(|s| s["codec_type"] == "video").unwrap();
            assert_eq!(
                (video["width"].as_u64(), video["height"].as_u64()),
                (Some(1080), Some(1920))
            );
            assert!(streams.iter().any(|s| s["codec_type"] == "audio"));
            let d: f64 = v["format"]["duration"].as_str().unwrap().parse().unwrap();
            assert!((1.8..2.3).contains(&d), "duration {d}");
        }
    }
}
