//! Local editor models (docs/editor-pro/README.md, "Local models"): the list in
//! `config/local-models.json`, downloaded on first use into `<app data>/models/<id>/` with progress
//! and a SHA-256 check per file, removable in Settings. Inference lives in `local_ai.rs`.

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};

use crate::Core;

const LIST: &str = include_str!("../../config/local-models.json");

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelFile {
    pub name: String,
    pub url: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModel {
    pub id: String,
    pub name: String,
    /// `object` | `subject` | `parts` | `depth` | `erase`.
    pub purpose: String,
    /// The model a purpose uses when the user has not picked another.
    pub default: bool,
    pub source: String,
    pub licence: String,
    pub notice: String,
    pub files: Vec<ModelFile>,
}

#[derive(Deserialize)]
struct List {
    models: Vec<LocalModel>,
}

pub static MODELS: LazyLock<Vec<LocalModel>> = LazyLock::new(|| {
    serde_json::from_str::<List>(LIST)
        .expect("config/local-models.json is valid")
        .models
});

pub fn find(id: &str) -> Option<&'static LocalModel> {
    MODELS.iter().find(|m| m.id == id)
}

pub fn dir(data: &Path, id: &str) -> PathBuf {
    data.join("models").join(id)
}

/// Every file present with its listed size (the hash was checked when it was written).
pub fn installed(data: &Path, m: &LocalModel) -> bool {
    let d = dir(data, &m.id);
    m.files.iter().all(|f| {
        std::fs::metadata(d.join(&f.name))
            .map(|x| x.len() == f.bytes)
            .unwrap_or(false)
    })
}

/// Path of `file` of an installed model, or `model_missing:<id>` (the editor offers the download).
pub fn path(data: &Path, id: &str, file: &str) -> Result<PathBuf, String> {
    let m = find(id).ok_or_else(|| format!("unknown local model {id}"))?;
    if !installed(data, m) {
        return Err(format!("model_missing:{id}"));
    }
    Ok(dir(data, id).join(file))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelRow {
    #[serde(flatten)]
    model: LocalModel,
    bytes: u64,
    installed: bool,
}

#[tauri::command]
pub fn local_models_list(app: AppHandle) -> Vec<ModelRow> {
    let data = &app.state::<Core>().data;
    MODELS
        .iter()
        .map(|m| ModelRow {
            model: m.clone(),
            bytes: m.files.iter().map(|f| f.bytes).sum(),
            installed: installed(data, m),
        })
        .collect()
}

#[tauri::command]
pub fn local_models_dir(app: AppHandle) -> String {
    app.state::<Core>()
        .data
        .join("models")
        .display()
        .to_string()
}

static CANCEL: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);
static RUNNING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress<'a> {
    id: &'a str,
    done: u64,
    total: u64,
}

/// Downloads every missing file of `id`, emitting `local-model-progress` (bytes over all files).
#[tauri::command]
pub async fn local_model_download(app: AppHandle, id: String) -> Result<(), String> {
    let m = find(&id).ok_or_else(|| format!("unknown local model {id}"))?;
    if !RUNNING.lock().unwrap().insert(id.clone()) {
        return Err("already downloading".into());
    }
    CANCEL.lock().unwrap().remove(&id);
    let core = app.state::<Core>();
    let out = download(&core.http, &core.data, m, |done, total| {
        let _ = app.emit(
            "local-model-progress",
            Progress {
                id: &id,
                done,
                total,
            },
        );
        !CANCEL.lock().unwrap().contains(&id)
    })
    .await;
    RUNNING.lock().unwrap().remove(&id);
    out
}

#[tauri::command]
pub fn local_model_cancel(id: String) {
    CANCEL.lock().unwrap().insert(id);
}

#[tauri::command]
pub async fn local_model_delete(app: AppHandle, id: String) -> Result<(), String> {
    let m = find(&id).ok_or_else(|| format!("unknown local model {id}"))?;
    let d = dir(&app.state::<Core>().data, &m.id);
    crate::local_ai::forget(&d);
    match tokio::fs::remove_dir_all(&d).await {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// `progress(done, total)` returns false to cancel. Files are written as `.part`, hashed while
/// streaming and renamed only when the hash matches.
pub async fn download(
    http: &reqwest::Client,
    data: &Path,
    m: &LocalModel,
    mut progress: impl FnMut(u64, u64) -> bool,
) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;
    let d = dir(data, &m.id);
    tokio::fs::create_dir_all(&d)
        .await
        .map_err(|e| e.to_string())?;
    let total: u64 = m.files.iter().map(|f| f.bytes).sum();
    let mut done = 0u64;
    for f in &m.files {
        let target = d.join(&f.name);
        if tokio::fs::metadata(&target).await.map(|x| x.len()).ok() == Some(f.bytes) {
            done += f.bytes;
            continue;
        }
        let part = d.join(format!("{}.part", f.name));
        let mut resp = http
            .get(&f.url)
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|e| format!("{}: {e}", f.name))?;
        let mut file = tokio::fs::File::create(&part)
            .await
            .map_err(|e| e.to_string())?;
        let mut hash = Sha256::new();
        let mut got = 0u64;
        let mut last = 0u64;
        while let Some(chunk) = resp.chunk().await.map_err(|e| format!("{}: {e}", f.name))? {
            hash.update(&chunk);
            file.write_all(&chunk).await.map_err(|e| e.to_string())?;
            got += chunk.len() as u64;
            if got > f.bytes {
                break;
            }
            if got - last >= 1 << 20 || got == f.bytes {
                last = got;
                if !progress(done + got, total) {
                    drop(file);
                    let _ = tokio::fs::remove_file(&part).await;
                    return Err("cancelled".into());
                }
            }
        }
        file.flush().await.map_err(|e| e.to_string())?;
        drop(file);
        let sum = format!("{:x}", hash.finalize());
        if got != f.bytes || sum != f.sha256 {
            let _ = tokio::fs::remove_file(&part).await;
            return Err(format!("{}: checksum mismatch", f.name));
        }
        tokio::fs::rename(&part, &target)
            .await
            .map_err(|e| e.to_string())?;
        done += f.bytes;
    }
    progress(total, total);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_is_complete() {
        let purposes = ["object", "subject", "parts", "depth", "erase"];
        for p in purposes {
            let defaults = MODELS
                .iter()
                .filter(|m| m.purpose == p && m.default)
                .count();
            assert_eq!(defaults, 1, "one default per purpose: {p}");
        }
        for m in MODELS.iter() {
            assert!(purposes.contains(&m.purpose.as_str()), "{}", m.id);
            assert!(crate::editor::safe_id(&m.id), "{}", m.id);
            assert!(!m.licence.is_empty() && !m.notice.is_empty(), "{}", m.id);
            for f in &m.files {
                assert!(f.url.starts_with("https://huggingface.co/"), "{}", f.url);
                // Pinned to a commit, never a moving branch.
                assert!(!f.url.contains("/resolve/main/"), "{}", f.url);
                assert_eq!(f.sha256.len(), 64, "{}", f.name);
                assert!(f.bytes > 0 && !f.name.contains('/'), "{}", f.name);
            }
        }
    }

    #[test]
    fn missing_models_say_so() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(
            path(tmp.path(), "migan", "migan_pipeline_v2.onnx").unwrap_err(),
            "model_missing:migan"
        );
        assert!(path(tmp.path(), "nope", "x").is_err());
    }

    /// Downloads MI-GAN (28 MB) from Hugging Face and checks it. Network; not paid.
    #[tokio::test]
    #[ignore]
    async fn downloads_and_verifies() {
        let tmp = tempfile::tempdir().unwrap();
        let m = find("migan").unwrap();
        let mut calls = 0;
        download(&reqwest::Client::new(), tmp.path(), m, |_, _| {
            calls += 1;
            true
        })
        .await
        .unwrap();
        assert!(installed(tmp.path(), m) && calls > 1);
    }
}
