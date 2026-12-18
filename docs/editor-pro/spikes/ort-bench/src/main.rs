//! P0 spike: SAM 2.1 hiera-tiny + MI-GAN through `ort`, CPU vs CoreML, cold and warm latency.
use std::time::Instant;

use image::{GrayImage, RgbImage, imageops::FilterType};
use ort::{
    ep,
    session::{Session, builder::GraphOptimizationLevel},
    value::Tensor,
};

const WARM: usize = 5;

fn session(env: &ort::environment::Environment, path: &str, mode: &str) -> ort::Result<Session> {
    let b = Session::builder(env)?
        .with_optimization_level(GraphOptimizationLevel::Level3)?
        .with_auto_device(ort::session::builder::AutoDevicePolicy::PreferCPU)?;
    let b = match mode {
        "coreml" => b.with_execution_providers([ep::CoreML::default()
            .with_model_format(ep::coreml::ModelFormat::MLProgram)
            .with_compute_units(ep::coreml::ComputeUnits::All)
            .with_model_cache_dir("/tmp/ecru-p0/coreml-cache")
            .build()
            .error_on_failure()])?,
        "coreml-gpu" => b.with_execution_providers([ep::CoreML::default()
            .with_model_format(ep::coreml::ModelFormat::MLProgram)
            .with_compute_units(ep::coreml::ComputeUnits::CPUAndGPU)
            .build()
            .error_on_failure()])?,
        "coreml-nn" => b.with_execution_providers([ep::CoreML::default()
            .with_model_format(ep::coreml::ModelFormat::NeuralNetwork)
            .with_compute_units(ep::coreml::ComputeUnits::All)
            .build()
            .error_on_failure()])?,
        "coreml-static" => b.with_execution_providers([ep::CoreML::default()
            .with_model_format(ep::coreml::ModelFormat::MLProgram)
            .with_static_input_shapes(true)
            .with_compute_units(ep::coreml::ComputeUnits::All)
            .build()
            .error_on_failure()])?,
        _ => b.with_execution_providers([ep::CPU::default().build()])?,
    };
    let mut b = b;
    b.commit_from_file(path)
}

fn ms(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1000.0
}

fn main() -> ort::Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let mode = args.get(1).map(String::as_str).unwrap_or("cpu");
    let img_path = args.get(2).expect("image path");
    let m = "/tmp/ecru-p0/models";
    let env = ort::init().build()?;
    let src = image::open(img_path).expect("image").to_rgb8();

    let skip_sam = std::env::var("SKIP_SAM").is_ok();
    let (mut load, mut enc_times, mut dec_times) = (0.0, vec![0.0, 0.0], vec![0.0, 0.0]);
    if !skip_sam {
        // SAM 2.1 tiny: encoder on a 1024² stretch (good enough for timing), one positive click.
        let t = Instant::now();
        let mut enc = session(&env, &format!("{m}/vision_encoder.onnx"), mode)?;
        // The decoder is tiny and has dynamic prompt shapes, which CoreML rejects: always CPU.
        let mut dec = session(
            &env,
            &format!("{m}/prompt_encoder_mask_decoder.onnx"),
            "cpu",
        )?;
        load = ms(t);
        let r = image::imageops::resize(&src, 1024, 1024, FilterType::Triangle);
        let mean = [0.485f32, 0.456, 0.406];
        let std = [0.229f32, 0.224, 0.225];
        let mut px = vec![0f32; 3 * 1024 * 1024];
        for (x, y, p) in r.enumerate_pixels() {
            for c in 0..3 {
                px[c * 1024 * 1024 + (y * 1024 + x) as usize] =
                    (p[c] as f32 / 255.0 - mean[c]) / std[c];
            }
        }
        enc_times.clear();
        dec_times.clear();
        let mut mask_out = None;
        for i in 0..=WARM {
            let t = Instant::now();
            let input = Tensor::from_array(([1usize, 3, 1024, 1024], px.clone()))?;
            let out = enc.run(ort::inputs!["pixel_values" => input])?;
            let e0 = out["image_embeddings.0"]
                .try_extract_array::<f32>()?
                .to_owned();
            let e1 = out["image_embeddings.1"]
                .try_extract_array::<f32>()?
                .to_owned();
            let e2 = out["image_embeddings.2"]
                .try_extract_array::<f32>()?
                .to_owned();
            enc_times.push(ms(t));
            drop(out);
            let t = Instant::now();
            let pts = Tensor::from_array(([1usize, 1, 1, 2], vec![512f32, 512.0]))?;
            let lbl = Tensor::from_array(([1usize, 1, 1], vec![1i64]))?;
            let boxes = Tensor::from_array(([1usize, 0, 4], Vec::<f32>::new()))?;
            let d = dec.run(ort::inputs![
                "input_points" => pts,
                "input_labels" => lbl,
                "input_boxes" => boxes,
                "image_embeddings.0" => Tensor::from_array(e0)?,
                "image_embeddings.1" => Tensor::from_array(e1)?,
                "image_embeddings.2" => Tensor::from_array(e2)?,
            ])?;
            dec_times.push(ms(t));
            if i == 0 {
                let (shape, data) = d["pred_masks"].try_extract_tensor::<f32>()?;
                let (h, w) = (shape[3] as u32, shape[4] as u32);
                let (_, iou) = d["iou_scores"].try_extract_tensor::<f32>()?;
                let best = (0..iou.len())
                    .max_by(|a, b| iou[*a].total_cmp(&iou[*b]))
                    .unwrap();
                println!("iou {iou:?} best {best}");
                let off = best * (h * w) as usize;
                let g = GrayImage::from_fn(w, h, |x, y| {
                    image::Luma([if data[off + (y * w + x) as usize] > 0.0 {
                        255
                    } else {
                        0
                    }])
                });
                mask_out = Some(g);
            }
        }
        mask_out
            .unwrap()
            .save(format!("/tmp/ecru-p0/sam-mask-{mode}.png"))
            .unwrap();
    }

    // MI-GAN pipeline: uint8 NCHW image + mask (0 = hole), 512².
    let t = Instant::now();
    let mut mig = session(&env, &format!("{m}/migan_pipeline_v2.onnx"), mode)?;
    let mig_load = ms(t);
    let r5: RgbImage = image::imageops::resize(&src, 512, 512, FilterType::Triangle);
    let mut im = vec![0u8; 3 * 512 * 512];
    for (x, y, p) in r5.enumerate_pixels() {
        for c in 0..3 {
            im[c * 512 * 512 + (y * 512 + x) as usize] = p[c];
        }
    }
    let mk: Vec<u8> = (0..512 * 512)
        .map(|i| {
            let (x, y) = (i % 512, i / 512);
            if (192..320).contains(&x) && (192..320).contains(&y) {
                0
            } else {
                255
            }
        })
        .collect();
    let mut mig_times = vec![];
    for i in 0..=WARM {
        let t = Instant::now();
        let o = mig.run(ort::inputs![
            "image" => Tensor::from_array(([1usize, 3, 512, 512], im.clone()))?,
            "mask" => Tensor::from_array(([1usize, 1, 512, 512], mk.clone()))?,
        ])?;
        mig_times.push(ms(t));
        if i == 0 {
            let (s, d) = o["result"].try_extract_tensor::<u8>()?;
            let (h, w) = (s[2] as u32, s[3] as u32);
            let n = (h * w) as usize;
            RgbImage::from_fn(w, h, |x, y| {
                let k = (y * w + x) as usize;
                image::Rgb([d[k], d[n + k], d[2 * n + k]])
            })
            .save(format!("/tmp/ecru-p0/migan-{mode}.png"))
            .unwrap();
        }
    }
    let warm = |v: &[f64]| v[1..].iter().sum::<f64>() / (v.len() - 1) as f64;
    println!("mode={mode}");
    println!(
        "sam load {load:.0} ms | encoder first {:.0} ms warm {:.0} ms | decoder first {:.1} ms warm {:.1} ms",
        enc_times[0],
        warm(&enc_times),
        dec_times[0],
        warm(&dec_times)
    );
    println!(
        "migan load {mig_load:.0} ms | first {:.0} ms warm {:.0} ms",
        mig_times[0],
        warm(&mig_times)
    );
    Ok(())
}
