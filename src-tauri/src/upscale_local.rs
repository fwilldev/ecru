//! Local upscale, free and without a provider or ComfyUI: the bundled Real-ESRGAN ncnn-vulkan sidecar
//! (xinntao, MIT; pinned in `scripts/router.lock.json`) makes a ×4 copy with realesrgan-x4plus
//! (BSD-3-Clause), the `image` crate resizes it to the target height (Lanczos3). The result is a new
//! asset with an `edit` thread to its source (`editor::save_file`). The router records local jobs only
//! for its own media operations, so this one has no job row; it costs nothing either way.

use std::path::{Path, PathBuf};

use serde_json::json;
use tauri::{AppHandle, Manager};

use crate::{Core, library};

/// Chain `edit` op (parameters `asset_id`, `height`).
pub const OP: &str = "local_upscale";
const MODEL: &str = "realesrgan-x4plus";
const BINARY: &str = "realesrgan-ncnn-vulkan";
pub const MIN_HEIGHT: u32 = 256;
pub const MAX_HEIGHT: u32 = 8192;

pub struct Tool {
    pub binary: PathBuf,
    pub models: PathBuf,
}

/// The bundled sidecar next to the executable and its models in the resources; debug builds fall
/// back to the fetched files in `src-tauri/binaries/` (`tauri dev` does not copy them).
pub fn tool(app: &AppHandle) -> Option<Tool> {
    let exe = std::env::current_exe().ok()?;
    let bundled = Tool {
        binary: exe.with_file_name(format!("{BINARY}{}", std::env::consts::EXE_SUFFIX)),
        models: app.path().resource_dir().ok()?.join("realesrgan-models"),
    };
    let dev = || {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
        Tool {
            binary: dir.join(format!(
                "{BINARY}-{}{}",
                env!("TARGET_TRIPLE"),
                std::env::consts::EXE_SUFFIX
            )),
            models: dir.join("realesrgan-models"),
        }
    };
    [bundled]
        .into_iter()
        .chain(cfg!(debug_assertions).then(dev))
        .find(|t| t.binary.is_file() && t.models.join(format!("{MODEL}.bin")).is_file())
}

/// Output size for `height`, keeping the source ratio; both sides rounded to /16 like the hires
/// templates.
pub fn target_size(w: u32, h: u32, height: u32) -> (u32, u32) {
    let r16 = |v: f64| ((v / 16.0).round() as u32).max(1) * 16;
    (
        r16(f64::from(w) * f64::from(height) / f64::from(h.max(1))),
        r16(f64::from(height)),
    )
}

/// Drops the Windows verbatim prefix (`\\?\C:\…`, which `resource_dir` returns): Real-ESRGAN takes such
/// a path for a relative one, puts its own folder in front and cannot open the model.
pub fn plain_path(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p.to_owned()
    }
}

/// Upscales `src` ×4 with the sidecar, then resizes to `height` into `out` (PNG).
pub async fn upscale_file(tool: &Tool, src: &Path, out: &Path, height: u32) -> Result<(), String> {
    let big = out.with_extension("x4.png");
    let mut cmd = tokio::process::Command::new(&tool.binary);
    cmd.arg("-i")
        .arg(plain_path(src))
        .arg("-o")
        .arg(plain_path(&big))
        .args(["-n", MODEL, "-s", "4", "-f", "png", "-m"])
        .arg(plain_path(&tool.models));
    #[cfg(windows)]
    cmd.creation_flags(crate::sidecar::CREATE_NO_WINDOW);
    let res = cmd
        .output()
        .await
        .map_err(|e| format!("Real-ESRGAN did not start: {e}"))?;
    if !res.status.success() || !big.is_file() {
        let _ = tokio::fs::remove_file(&big).await;
        let err = String::from_utf8_lossy(&res.stderr);
        let last = err
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("");
        return Err(format!(
            "Real-ESRGAN failed ({}): {last}. It needs a GPU with Vulkan (Metal on macOS).",
            res.status
        ));
    }
    let (big2, out2) = (big.clone(), out.to_owned());
    let done = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let img = image::open(&big2).map_err(|e| e.to_string())?;
        let (w, h) = target_size(img.width() / 4, img.height() / 4, height);
        img.resize_exact(w, h, image::imageops::FilterType::Lanczos3)
            .save(&out2)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?;
    let _ = tokio::fs::remove_file(&big).await;
    done
}

/// Upscales a library image to `height` and imports the result next to it.
pub async fn run(
    app: &AppHandle,
    asset_id: &str,
    height: u32,
    project: Option<&str>,
) -> Result<library::Item, String> {
    if !(MIN_HEIGHT..=MAX_HEIGHT).contains(&height) {
        return Err(format!(
            "the target height must be {MIN_HEIGHT} to {MAX_HEIGHT} px"
        ));
    }
    let tool = tool(app).ok_or("local upscale is not bundled with this build")?;
    let core = app.state::<Core>();
    let src = core
        .library
        .asset(asset_id)
        .and_then(|a| a["path"].as_str().map(PathBuf::from))
        .ok_or_else(|| format!("no image {asset_id}"))?;
    let out = std::env::temp_dir().join(format!(
        "ecru-upscale-{}.png",
        uuid::Uuid::new_v4().simple()
    ));
    if let Err(e) = upscale_file(&tool, &src, &out, height).await {
        let _ = tokio::fs::remove_file(&out).await;
        return Err(e);
    }
    let recipe = json!({ "v": 1, "kind": OP, "model": MODEL, "height": height }).to_string();
    crate::editor::save_file(
        &core,
        &out,
        "Local upscale",
        asset_id.to_owned(),
        Vec::new(),
        None,
        project.map(str::to_owned),
        "upscale.local.",
        &recipe,
    )
    .await
}

#[tauri::command]
pub fn local_upscale_available(app: AppHandle) -> bool {
    tool(&app).is_some()
}

/// An activity entry (kind `upscale`, step `render`) unless `activity_id` names the UI's.
#[tauri::command]
pub async fn local_upscale(
    app: AppHandle,
    asset_id: String,
    height: u32,
    project: Option<String>,
    activity_id: Option<String>,
) -> Result<library::Item, String> {
    use crate::activity::{self, Kind, New, Source, Step};
    let new = New {
        kind: Kind::Upscale,
        source: Source::Library,
        project: project.clone(),
        provider: Some("local".into()),
        model: Some(MODEL.into()),
        request: Some(json!({ "assetId": asset_id, "height": height })),
        ..Default::default()
    };
    let work = run(&app, &asset_id, height, project.as_deref());
    let core = app.state::<Core>();
    activity::track(
        &core,
        activity_id,
        new,
        Step::new("render"),
        work,
        activity::made,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verbatim_windows_paths_become_plain() {
        assert_eq!(
            plain_path(Path::new(
                r"\\?\C:\Users\F\AppData\Local\Ecru\realesrgan-models"
            )),
            PathBuf::from(r"C:\Users\F\AppData\Local\Ecru\realesrgan-models")
        );
        assert_eq!(
            plain_path(Path::new(r"\\?\UNC\server\share\m")),
            PathBuf::from(r"\\server\share\m")
        );
        assert_eq!(
            plain_path(Path::new("/opt/ecru/m")),
            PathBuf::from("/opt/ecru/m")
        );
    }

    #[test]
    fn sizes_keep_the_ratio_on_a_16_grid() {
        assert_eq!(target_size(1152, 1536, 2304), (1728, 2304));
        assert_eq!(target_size(1000, 1000, 1728), (1728, 1728));
        assert_eq!(target_size(1920, 1080, 2304), (4096, 2304));
        assert_eq!(target_size(333, 500, 1000), (672, 1008));
    }

    /// Runs the fetched sidecar for real (free, local GPU): `cargo test real_esrgan -- --ignored`.
    #[tokio::test]
    #[ignore = "needs `node scripts/fetch-router` and a Vulkan/Metal GPU"]
    async fn real_esrgan_upscales_and_resizes() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
        let tool = Tool {
            binary: dir.join(format!("{BINARY}-{}", env!("TARGET_TRIPLE"))),
            models: dir.join("realesrgan-models"),
        };
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("in.png");
        image::RgbImage::from_fn(96, 128, |x, y| image::Rgb([x as u8, y as u8, 128]))
            .save(&src)
            .unwrap();
        let out = tmp.path().join("out.png");
        upscale_file(&tool, &src, &out, 400).await.unwrap();
        let img = image::open(&out).unwrap();
        assert_eq!((img.width(), img.height()), (304, 400));
    }
}
