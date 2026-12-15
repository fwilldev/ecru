//! Model intelligence for the picker and the MCP `list_models`: Elo scores (Arena's public
//! Hugging Face dataset `lmarena-ai/leaderboard-dataset`, CC BY 4.0), name aliases and curated
//! capability tags. The files are bundled; the scores refresh at most once a day straight from the
//! dataset's public rows API (never arena.ai itself) into app data, and fail silently.

use std::{
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

const RANKINGS: &str = include_str!("../../config/rankings/arena.json");
const ALIASES: &str = include_str!("../../config/rankings/aliases.yaml");
const CAPABILITIES: &str = include_str!("../../config/model-capabilities.yaml");
const DATASET: &str = "lmarena-ai/leaderboard-dataset";
const ROWS: &str = "https://datasets-server.huggingface.co/filter";
/// Ecru board → dataset config (same as `scripts/update-rankings.mjs`).
const BOARDS: [(&str, &str); 5] = [
    ("t2i", "text_to_image"),
    ("edit", "image_edit"),
    ("t2v", "text_to_video"),
    ("i2v", "image_to_video"),
    ("v2v", "video_edit"),
];
const PAGE: usize = 100;
const EVERY: Duration = Duration::from_secs(24 * 60 * 60);

/// A rankings file we can use: the four main boards are arrays (`v2v` is optional).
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

/// The latest leaderboard publish date in a file ("2026-12-08"; ISO dates compare as text).
fn published(v: &Value) -> &str {
    v["published"]
        .as_object()
        .and_then(|m| m.values().filter_map(Value::as_str).max())
        .unwrap_or_default()
}

/// The cached rankings when Arena published newer boards than the bundled ones, else the bundle.
fn newest(cached: Option<Value>) -> Value {
    let bundled: Value = serde_json::from_str(RANKINGS).unwrap_or(Value::Null);
    match cached {
        Some(c) if valid(&c) && published(&c) > published(&bundled) => c,
        _ => bundled,
    }
}

/// "GPT-Image-2.6 Sunburst (Medium)" → "gpt-image-2-6-sunburst-medium" (the key of aliases.yaml).
fn slug(name: &str) -> String {
    name.to_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

/// One dataset row as a board entry; rows without a name or rating are dropped.
fn entry(row: &Value) -> Option<Value> {
    let name = row["model_name"].as_str()?;
    let rating = row["rating"].as_f64()?;
    let ci = (row["rating_upper"].as_f64()? - row["rating_lower"].as_f64()?) / 2.0;
    Some(json!({
        "slug": slug(name),
        "name": name,
        "creator": row["organization"].as_str().unwrap_or_default(),
        "elo": rating.round() as i64,
        "ci95": ci.round() as i64,
        "votes": row["vote_count"].as_i64(),
    }))
}

/// A board sorted best first, like the bundled file.
fn board(rows: &[Value]) -> Vec<Value> {
    let mut list: Vec<Value> = rows.iter().filter_map(entry).collect();
    list.sort_by(|a, b| {
        b["elo"]
            .as_i64()
            .cmp(&a["elo"].as_i64())
            .then_with(|| a["slug"].as_str().cmp(&b["slug"].as_str()))
    });
    list
}

/// Every "overall" row of one dataset config, page by page.
async fn rows(client: &reqwest::Client, config: &str) -> Option<Vec<Value>> {
    let mut all = Vec::new();
    for page in 0..10 {
        let offset = (page * PAGE).to_string();
        let url = reqwest::Url::parse_with_params(
            ROWS,
            [
                ("dataset", DATASET),
                ("config", config),
                ("split", "latest"),
                ("where", "\"category\"='overall'"),
                ("offset", &offset),
                ("length", &PAGE.to_string()),
            ],
        )
        .ok()?;
        let res = client.get(url).send().await.ok()?;
        let v: Value = res.error_for_status().ok()?.json().await.ok()?;
        let got = v["rows"].as_array()?;
        all.extend(got.iter().map(|r| r["row"].clone()));
        let total = v["num_rows_total"].as_u64().unwrap_or(0) as usize;
        if got.is_empty() || all.len() >= total {
            return Some(all);
        }
    }
    Some(all)
}

/// The whole rankings file from the dataset; None if any board fails or comes back empty.
async fn fetch_arena() -> Option<Value> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .ok()?;
    let mut boards = serde_json::Map::new();
    let mut published = serde_json::Map::new();
    for (id, config) in BOARDS {
        let list = rows(&client, config).await?;
        if list.is_empty() {
            return None;
        }
        published.insert(id.into(), list[0]["leaderboard_publish_date"].clone());
        boards.insert(id.into(), Value::Array(board(&list)));
    }
    let v = json!({
        "source": format!("https://huggingface.co/datasets/{DATASET}"),
        "license": "CC BY 4.0",
        "published": published,
        "boards": boards,
    });
    valid(&v).then_some(v)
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

/// Rebuilds the file from the dataset once per day; the marker is touched first so a failing fetch is not retried at once.
async fn refresh(cache: PathBuf) {
    let marker = cache.with_extension("checked");
    if !is_stale(&marker) {
        return;
    }
    if let Some(dir) = cache.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(&marker, "");
    if let Some(v) = fetch_arena().await {
        let _ = std::fs::write(&cache, v.to_string());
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

/// Opens the source of the Arena scores, with `source: "models.dev"` that of the text-model
/// capabilities (the attribution links), with `"ecru-meta"` the model-notes repo.
#[tauri::command]
pub fn intel_source_open(app: AppHandle, source: Option<String>) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let meta = crate::model_notes::repo();
    let url = match source.as_deref() {
        Some("models.dev") => "https://models.dev",
        Some("ecru-meta") => &meta,
        _ => "https://arena.ai/leaderboard",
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
    fn dataset_rows_become_sorted_entries() {
        let rows = [
            json!({"model_name": "Seedream 5.5", "organization": "bytedance", "rating": 1295.6,
                   "rating_lower": 1290.0, "rating_upper": 1300.0, "vote_count": 14841}),
            json!({"model_name": "GPT-Image-2.6 Sunburst (Medium)", "organization": "openai",
                   "rating": 1415.4, "rating_lower": 1409.1, "rating_upper": 1421.9, "vote_count": 1}),
            json!({"model_name": "broken"}),
        ];
        let list = board(&rows);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0]["slug"], "gpt-image-2-6-sunburst-medium");
        assert_eq!(list[0]["elo"], 1415);
        assert_eq!(list[0]["ci95"], 6);
        assert_eq!(list[1]["creator"], "bytedance");
        let v = json!({"boards": {"t2i": list, "edit": [], "t2v": [], "i2v": []}});
        assert!(valid(&v));
    }

    /// Network: `cargo test --lib intel -- --ignored`.
    #[test]
    #[ignore]
    fn fetches_the_public_dataset() {
        let v = tauri::async_runtime::block_on(fetch_arena()).expect("dataset reachable");
        assert!(v["boards"]["t2i"].as_array().unwrap().len() > 50);
        assert!(published(&v) >= published(&serde_json::from_str(RANKINGS).unwrap()));
    }

    #[test]
    fn newest_prefers_a_valid_newer_cache() {
        let boards = json!({"t2i": [], "edit": [], "t2v": [], "i2v": []});
        let newer = json!({"published": {"t2i": "2999-01-01"}, "boards": boards});
        assert_eq!(published(&newest(Some(newer))), "2999-01-01");
        let broken = json!({"published": {"t2i": "2999-01-01"}, "boards": {}});
        assert_ne!(published(&newest(Some(broken))), "2999-01-01");
        let older = json!({"published": {"t2i": "2000-01-01"}, "boards": boards});
        assert_ne!(published(&newest(Some(older))), "2000-01-01");
        assert_ne!(published(&newest(None)), "");
    }
}
