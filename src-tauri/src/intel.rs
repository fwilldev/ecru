//! Model intelligence for the picker and the MCP `list_models`: Elo rankings (Artificial Analysis),
//! name aliases and curated capability tags. The files are bundled; the rankings refresh at most
//! once a day from the public repo (fails silently, e.g. while the repo is private) into app data.

use std::{
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

const RANKINGS: &str = include_str!("../../config/rankings/artificialanalysis.json");
const ALIASES: &str = include_str!("../../config/rankings/aliases.yaml");
const CAPABILITIES: &str = include_str!("../../config/model-capabilities.yaml");
const REMOTE: &str =
    "https://raw.githubusercontent.com/fwilldev/ecru/main/config/rankings/artificialanalysis.json";
const EVERY: Duration = Duration::from_secs(24 * 60 * 60);

/// A rankings file we can use: all four boards are arrays.
fn valid(v: &Value) -> bool {
    ["t2i", "edit", "t2v", "i2v"]
        .iter()
        .all(|b| v["boards"][b].is_array())
}

/// A YAML mapping; a file with only comments parses as null, which counts as empty too.
fn yaml(text: &str, what: &str) -> Value {
    match serde_yaml_ng::from_str::<Value>(text) {
        Ok(v) if v.is_object() => v,
        Ok(_) => json!({}),
        Err(e) => {
            log::warn!("{what}: {e}");
            json!({})
        }
    }
}

fn fetched_at(v: &Value) -> &str {
    v["fetched_at"].as_str().unwrap_or_default()
}

/// The newer of the bundled and the cached rankings (ISO timestamps compare as text).
fn newest(cached: Option<Value>) -> Value {
    let bundled: Value = serde_json::from_str(RANKINGS).unwrap_or(Value::Null);
    match cached {
        Some(c) if valid(&c) && fetched_at(&c) > fetched_at(&bundled) => c,
        _ => bundled,
    }
}

fn cache_file(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|d| d.join("rankings.json"))
}

fn is_stale(marker: &Path) -> bool {
    std::fs::metadata(marker)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| SystemTime::now().duration_since(t).ok())
        .is_none_or(|age| age >= EVERY)
}

/// Tries the remote file once per day; the marker is touched first so a failing fetch is not retried at once.
async fn refresh(cache: PathBuf) {
    let marker = cache.with_extension("checked");
    if !is_stale(&marker) {
        return;
    }
    if let Some(dir) = cache.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(&marker, "");
    let fetched = async {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .ok()?;
        let res = client.get(REMOTE).send().await.ok()?;
        let text = res.error_for_status().ok()?.text().await.ok()?;
        let v: Value = serde_json::from_str(&text).ok()?;
        valid(&v).then_some(text)
    }
    .await;
    if let Some(text) = fetched {
        let _ = std::fs::write(&cache, text);
    }
}

/// Rankings, aliases and capability tags as JSON; starts the daily refresh in the background.
#[tauri::command]
pub fn model_intel(app: AppHandle) -> Value {
    let cache = cache_file(&app);
    if let Some(c) = cache.clone() {
        tauri::async_runtime::spawn(refresh(c));
    }
    let cached = cache
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str(&t).ok());
    json!({
        "rankings": newest(cached),
        "aliases": yaml(ALIASES, "aliases.yaml"),
        "capabilities": yaml(CAPABILITIES, "model-capabilities.yaml"),
    })
}

/// Opens the source of the Elo values, or with `source: "models.dev"` that of the text-model
/// capabilities (the attribution links).
#[tauri::command]
pub fn intel_source_open(app: AppHandle, source: Option<String>) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let url = match source.as_deref() {
        Some("models.dev") => "https://models.dev",
        _ => "https://artificialanalysis.ai",
    };
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comment_only_yaml_is_an_empty_mapping() {
        assert_eq!(yaml("# only a comment\n", "test"), json!({}));
        assert!(yaml(ALIASES, "aliases").is_object());
    }

    #[test]
    fn bundled_files_are_usable() {
        let v: Value = serde_json::from_str(RANKINGS).unwrap();
        assert!(valid(&v));
        assert!(yaml(CAPABILITIES, "caps")["families"].is_array());
        assert!(yaml(ALIASES, "aliases").is_object() || yaml(ALIASES, "aliases").is_null());
    }

    #[test]
    fn snapshots_with_and_without_aa_ids_are_valid() {
        let entry = json!({"slug": "s", "name": "N", "creator": "C", "elo": 1000, "ci95": 9});
        let mut with_ids = entry.clone();
        with_ids["id"] = json!("aa-1");
        with_ids["creatorId"] = json!("c");
        for e in [entry, with_ids] {
            let v = json!({"boards": {"t2i": [e], "edit": [], "t2v": [], "i2v": []}});
            assert!(valid(&v));
        }
    }

    #[test]
    fn newest_prefers_a_valid_newer_cache() {
        let newer = json!({"fetched_at": "2999-01-01T00:00:00Z", "boards": {"t2i": [], "edit": [], "t2v": [], "i2v": []}});
        assert_eq!(fetched_at(&newest(Some(newer))), "2999-01-01T00:00:00Z");
        let broken = json!({"fetched_at": "2999-01-01T00:00:00Z", "boards": {}});
        assert_ne!(fetched_at(&newest(Some(broken))), "2999-01-01T00:00:00Z");
        assert_ne!(fetched_at(&newest(None)), "");
    }
}
