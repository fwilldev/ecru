//! Detects a system ffmpeg/ffprobe. Ecru does not bundle ffmpeg; the UI shows an install hint instead.

use std::{
    path::{Path, PathBuf},
    process::Command,
};

use serde::Serialize;

/// GUI apps on macOS start with a minimal PATH, so the usual package-manager dirs are searched too.
const EXTRA_DIRS: &[&str] = if cfg!(target_os = "macos") {
    &["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"]
} else if cfg!(target_os = "linux") {
    &["/usr/bin", "/usr/local/bin", "/snap/bin"]
} else {
    &[]
};

#[derive(Debug, Clone, Serialize)]
pub struct Tool {
    pub path: PathBuf,
    pub version: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FfmpegStatus {
    /// `macos`, `windows` or `linux`; picks the install hint.
    pub platform: &'static str,
    pub ffmpeg: Option<Tool>,
    pub ffprobe: Option<Tool>,
}

impl FfmpegStatus {
    /// Absolute paths for the router (its `FFMPEG` / `FFPROBE` settings), so it does not depend on PATH.
    pub fn router_env(&self) -> Vec<(String, String)> {
        [("FFMPEG", &self.ffmpeg), ("FFPROBE", &self.ffprobe)]
            .into_iter()
            .filter_map(|(k, t)| {
                Some((
                    k.to_owned(),
                    t.as_ref()?.path.to_string_lossy().into_owned(),
                ))
            })
            .collect()
    }
}

pub fn detect() -> FfmpegStatus {
    FfmpegStatus {
        platform: std::env::consts::OS,
        ffmpeg: probe("ffmpeg"),
        ffprobe: probe("ffprobe"),
    }
}

fn probe(name: &str) -> Option<Tool> {
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    let path_dirs = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect::<Vec<_>>())
        .unwrap_or_default();
    path_dirs
        .iter()
        .map(PathBuf::as_path)
        .chain(EXTRA_DIRS.iter().map(Path::new))
        .map(|d| d.join(&file))
        .filter(|p| p.is_file())
        .find_map(|path| {
            Some(Tool {
                version: version(&path)?,
                path,
            })
        })
}

fn version(path: &Path) -> Option<String> {
    let mut cmd = Command::new(path);
    cmd.arg("-version");
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(
        &mut cmd,
        crate::sidecar::CREATE_NO_WINDOW,
    );
    let out = cmd.output().ok().filter(|o| o.status.success())?;
    let line = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()?
        .to_owned();
    Some(line.chars().take(80).collect())
}

/// Long sides tried in turn when a reference must fit a provider's inline limit.
pub const LONG_SIDES: [u32; 5] = [2048, 1536, 1024, 768, 512];

/// An image too large for a provider that takes references only inline (data URIs) and declares a limit.
pub fn needs_shrink(bytes: u64, mime: &str, max: u64) -> bool {
    bytes > max && mime.starts_with("image/")
}

/// A JPEG of `src` with the long side at most `long_side` px (smaller images keep their size).
pub async fn jpeg(ffmpeg: &Path, src: &Path, long_side: u32, out: &Path) -> Result<(), String> {
    let scale = format!(
        "scale='if(gt(iw,ih),min({long_side},iw),-2)':'if(gt(iw,ih),-2,min({long_side},ih))'"
    );
    let res = tokio::process::Command::new(ffmpeg)
        .args(["-v", "error", "-nostdin", "-y", "-i"])
        .arg(src)
        .args(["-frames:v", "1", "-vf", &scale, "-q:v", "3"])
        .arg(out)
        .output()
        .await
        .map_err(|e| format!("ffmpeg: {e}"))?;
    if !res.status.success() {
        return Err(format!(
            "ffmpeg could not convert the reference: {}",
            String::from_utf8_lossy(&res.stderr).trim()
        ));
    }
    Ok(())
}

/// The largest JPEG of `src` from `LONG_SIDES` that fits `max` bytes, with its long side.
pub async fn shrink(ffmpeg: &Path, src: &Path, max: u64) -> Result<(Vec<u8>, u32), String> {
    let tmp = std::env::temp_dir().join(format!("ecru-ref-{}.jpg", uuid::Uuid::new_v4().simple()));
    let mut result =
        Err("the reference does not fit the provider's size limit even at 512 px".into());
    for side in LONG_SIDES {
        if let Err(e) = jpeg(ffmpeg, src, side, &tmp).await {
            result = Err(e);
            break;
        }
        let bytes = tokio::fs::read(&tmp).await.map_err(|e| e.to_string())?;
        if bytes.len() as u64 <= max {
            result = Ok((bytes, side));
            break;
        }
    }
    let _ = tokio::fs::remove_file(&tmp).await;
    result
}

#[cfg(test)]
mod shrink_tests {
    use super::*;

    #[test]
    fn only_oversized_images_shrink() {
        assert!(needs_shrink(5 << 20, "image/png", 4 << 20));
        assert!(!needs_shrink(3 << 20, "image/png", 4 << 20));
        assert!(!needs_shrink(9 << 20, "video/mp4", 4 << 20));
    }

    /// Real ffmpeg (skipped when it is not installed): a noisy 4096 px PNG over 4 MB becomes a JPEG
    /// under the limit at the largest long side that fits.
    #[tokio::test]
    async fn shrinks_a_large_png_below_the_limit() {
        let Some(ff) = detect().ffmpeg else { return };
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("big.png");
        let made = std::process::Command::new(&ff.path)
            .args([
                "-v",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "nullsrc=s=4096x3072,geq=random(1)*255:128:128",
                "-frames:v",
                "1",
            ])
            .arg(&src)
            .status()
            .unwrap();
        assert!(made.success());
        let size = std::fs::metadata(&src).unwrap().len();
        assert!(size > 4 << 20, "test image is only {size} bytes");
        let (jpeg, side) = shrink(&ff.path, &src, 4 << 20).await.unwrap();
        assert!(jpeg.len() as u64 <= 4 << 20);
        assert!(LONG_SIDES.contains(&side));
        assert_eq!(&jpeg[..2], &[0xFF, 0xD8]);
    }
}
