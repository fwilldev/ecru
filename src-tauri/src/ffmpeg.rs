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
