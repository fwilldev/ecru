//! Library organisation through the router (Phase 9): tags and notes (`PATCH /v1/assets/{id}`), review
//! state and rating (`POST /v1/review`), collections, full-text search, similar assets and ZIP export.
//! The pure helpers and the `*_at` functions take the router's base URL, so the e2e tests drive the real
//! router; the commands wrap them and keep the core's library cache in step.

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::{
    Core, db,
    jobs::router_at,
    library::{LIST_LIMIT, encode},
};

/// Temporary collections that carry a selection into the router's per-collection ZIP export.
pub const EXPORT_PREFIX: &str = "ecru-export-";
const SIMILAR_LIMIT: usize = 60;

/// A tag cannot hold whitespace: the router stores tags as one space-separated string.
pub fn clean_tag(t: &str) -> Option<String> {
    let t = t.split_whitespace().collect::<Vec<_>>().join("-");
    (!t.is_empty()).then_some(t)
}

/// The router's tag string with `add` appended and `remove` taken out, without duplicates, in order.
pub fn merge_tags(current: &str, add: &[String], remove: &[String]) -> String {
    let remove: HashSet<String> = remove.iter().filter_map(|t| clean_tag(t)).collect();
    let mut out: Vec<String> = Vec::new();
    for t in current
        .split_whitespace()
        .map(str::to_owned)
        .chain(add.iter().filter_map(|t| clean_tag(t)))
    {
        if !remove.contains(&t) && !out.contains(&t) {
            out.push(t);
        }
    }
    out.join(" ")
}

/// The tag string with `from` renamed to `to`; None when `from` is not on it.
pub fn retag(current: &str, from: &str, to: &str) -> Option<String> {
    let (from, to) = (clean_tag(from)?, clean_tag(to)?);
    current.split_whitespace().any(|t| t == from).then(|| {
        merge_tags(
            current,
            std::slice::from_ref(&to),
            std::slice::from_ref(&from),
        )
    })
}

/// Adds `tag` to the assets that lack it; returns the patched router assets. Ids the router no
/// longer knows (deleted for good) are skipped.
pub async fn ensure_tag(core: &Core, ids: &[String], tag: &str) -> Result<Vec<Value>, String> {
    let base = base(core)?;
    let mut out = Vec::new();
    let add = [tag.to_owned()];
    for id in ids {
        let path = format!("/v1/assets/{}", encode(id));
        let current = match core.library.asset(id) {
            Some(a) => a,
            None => match router_at(&core.http, &base, reqwest::Method::GET, &path, None).await {
                Err(e) if e.contains("(HTTP 404)") => continue,
                got => got?,
            },
        };
        let now = current["tags"].as_str().unwrap_or("");
        let tags = merge_tags(now, &add, &[]);
        if tags == now {
            continue;
        }
        let body = json!({ "tags": tags });
        out.push(
            router_at(
                &core.http,
                &base,
                reqwest::Method::PATCH,
                &path,
                Some(&body),
            )
            .await?,
        );
    }
    core.library.patch_assets(&out);
    Ok(out)
}

/// Renames a tag on every router asset that carries it; returns the patched assets.
pub async fn rename_tag(core: &Core, from: &str, to: &str) -> Result<Vec<Value>, String> {
    let base = base(core)?;
    let all = router_at(
        &core.http,
        &base,
        reqwest::Method::GET,
        &format!("/v1/assets?limit={LIST_LIMIT}"),
        None,
    )
    .await?;
    let mut out = Vec::new();
    for a in all["assets"].as_array().into_iter().flatten() {
        let (Some(id), Some(tags)) = (
            a["id"].as_str(),
            retag(a["tags"].as_str().unwrap_or(""), from, to),
        ) else {
            continue;
        };
        let path = format!("/v1/assets/{}", encode(id));
        let body = json!({ "tags": tags });
        out.push(
            router_at(
                &core.http,
                &base,
                reqwest::Method::PATCH,
                &path,
                Some(&body),
            )
            .await?,
        );
    }
    core.library.patch_assets(&out);
    Ok(out)
}

/// `PATCH /v1/assets/{id}` body: the router replaces tags and description (Ecru's notes) when given.
pub fn patch_body(tags: Option<&[String]>, notes: Option<&str>) -> Value {
    let mut body = json!({});
    if let Some(t) = tags {
        body["tags"] = json!(merge_tags("", t, &[]));
    }
    if let Some(n) = notes {
        body["description"] = json!(n);
    }
    body
}

/// `POST /v1/review` body; `None` leaves a field as it is. Rating 0 is not a router value (1–5).
pub fn review_body(
    ids: &[String],
    status: Option<&str>,
    rating: Option<u8>,
    notes: Option<&str>,
) -> Result<Value, String> {
    let mut body = json!({ "asset_ids": ids });
    if let Some(s) = status {
        if !["draft", "approved", "rejected"].contains(&s) {
            return Err(format!("unknown review status `{s}`"));
        }
        body["status"] = json!(s);
    }
    if let Some(r) = rating {
        if !(1..=5).contains(&r) {
            return Err("a rating is 1 to 5 stars".into());
        }
        body["rating"] = json!(r);
    }
    if let Some(n) = notes {
        body["notes"] = json!(n);
    }
    Ok(body)
}

fn words(text: &str) -> HashSet<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 3)
        .map(str::to_owned)
        .collect()
}

/// Text of an asset that similarity compares: prompt, tags and notes, like the router's embeddings.
pub fn asset_text(a: &Value) -> String {
    ["prompt", "tags", "description", "review_notes"]
        .iter()
        .filter_map(|k| a[*k].as_str())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Fallback when the router has no embeddings endpoint: word overlap (cosine of word sets) between
/// `target` and each candidate, best first, without zero scores.
pub fn similar_local(target: &str, candidates: &[(String, String)], limit: usize) -> Vec<Scored> {
    let t = words(target);
    if t.is_empty() {
        return Vec::new();
    }
    let mut out: Vec<Scored> = candidates
        .iter()
        .filter_map(|(id, text)| {
            let w = words(text);
            let shared = t.intersection(&w).count();
            (shared > 0).then(|| Scored {
                id: id.clone(),
                score: shared as f32 / ((t.len() * w.len()) as f32).sqrt(),
            })
        })
        .collect();
    out.sort_by(|a, b| b.score.total_cmp(&a.score));
    out.truncate(limit);
    out
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Scored {
    pub id: String,
    pub score: f32,
}

#[derive(Debug, Serialize)]
pub struct Similar {
    /// `router` (embeddings) or `local` (word overlap; the router has no embeddings endpoint).
    pub source: &'static str,
    pub items: Vec<Scored>,
}

/// The router answers this when no `EMBEDDINGS_*` endpoint is configured (v0.1.0 `library/embeddings.rs`).
pub fn needs_embeddings(err: &str) -> bool {
    err.contains("embeddings endpoint")
}

/// Ids of a full-text search (prompt, tags, description, review notes), best match first.
pub async fn search_at(
    http: &reqwest::Client,
    base: &str,
    query: &str,
    collection: Option<&str>,
) -> Result<Vec<String>, String> {
    let filter = collection.map_or(String::new(), |c| format!("&collection={}", encode(c)));
    let v = router_at(
        http,
        base,
        reqwest::Method::GET,
        &format!(
            "/v1/assets?query={}&limit={LIST_LIMIT}{filter}",
            encode(query)
        ),
        None,
    )
    .await?;
    Ok(ids_of(&v["assets"]))
}

fn ids_of(list: &Value) -> Vec<String> {
    list.as_array()
        .into_iter()
        .flatten()
        .filter_map(|a| a["id"].as_str().map(str::to_owned))
        .collect()
}

pub async fn collection_members_at(
    http: &reqwest::Client,
    base: &str,
    name: &str,
) -> Result<Vec<String>, String> {
    let v = router_at(
        http,
        base,
        reqwest::Method::GET,
        &format!("/v1/assets?collection={}&limit={LIST_LIMIT}", encode(name)),
        None,
    )
    .await?;
    Ok(ids_of(&v["assets"]))
}

pub async fn collection_at(
    http: &reqwest::Client,
    base: &str,
    name: &str,
    ids: &[String],
    add: bool,
) -> Result<(), String> {
    if ids.is_empty() {
        return Ok(());
    }
    let method = if add {
        reqwest::Method::POST
    } else {
        reqwest::Method::DELETE
    };
    router_at(
        http,
        base,
        method,
        &format!("/v1/collections/{}/assets", encode(name)),
        Some(&json!({ "asset_ids": ids })),
    )
    .await
    .map(|_| ())
}

/// The router exports whole collections only: the selection goes into a temporary collection, which
/// the router deletes again once it is emptied. Its own copy in `<home>/exports/` is removed; the ZIP
/// (files, previews, `collection.json` with prompts, jobs and review data) is written into `dest`.
pub async fn export_zip_at(
    http: &reqwest::Client,
    base: &str,
    ids: &[String],
    router_home: &Path,
    dest: &Path,
) -> Result<PathBuf, String> {
    if ids.is_empty() {
        return Err("select at least one asset".into());
    }
    let name = format!("{EXPORT_PREFIX}{}", uuid::Uuid::new_v4().simple());
    collection_at(http, base, &name, ids, true).await?;
    let res = http
        .get(format!("{base}/v1/collections/{}/export", encode(&name)))
        .send()
        .await;
    let _ = collection_at(http, base, &name, ids, false).await;
    if let Ok(dir) = std::fs::read_dir(router_home.join("exports")) {
        for e in dir.flatten() {
            if e.file_name().to_string_lossy().starts_with(&name) {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    let res = res.map_err(|e| format!("router:{e}"))?;
    if !res.status().is_success() {
        let v: Value = res.json().await.unwrap_or(Value::Null);
        return Err(format!(
            "router:{}",
            v["error"].as_str().unwrap_or("export failed")
        ));
    }
    let bytes = res.bytes().await.map_err(|e| format!("router:{e}"))?;
    std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    let path = dest.join(format!(
        "ecru-export-{}-{}.zip",
        ids.len(),
        crate::loras::now()
    ));
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    Ok(path)
}

fn base(core: &Core) -> Result<String, String> {
    core.sidecar
        .base_url()
        .ok_or_else(|| "router:the router is not running".into())
}

/// Tags and/or notes of one asset; returns the router's asset.
#[tauri::command]
pub async fn asset_update(
    app: AppHandle,
    id: String,
    tags: Option<Vec<String>>,
    notes: Option<String>,
) -> Result<Value, String> {
    let core = app.state::<Core>();
    let body = patch_body(tags.as_deref(), notes.as_deref());
    let a = router_at(
        &core.http,
        &base(&core)?,
        reqwest::Method::PATCH,
        &format!("/v1/assets/{}", encode(&id)),
        Some(&body),
    )
    .await?;
    core.library.patch_assets(std::slice::from_ref(&a));
    Ok(a)
}

/// Adds and removes tags on several assets (each keeps its other tags).
#[tauri::command]
pub async fn assets_tag(
    app: AppHandle,
    ids: Vec<String>,
    add: Vec<String>,
    remove: Vec<String>,
) -> Result<Vec<Value>, String> {
    tag(&app.state::<Core>(), &ids, &add, &remove).await
}

pub async fn tag(
    core: &Core,
    ids: &[String],
    add: &[String],
    remove: &[String],
) -> Result<Vec<Value>, String> {
    let base = base(core)?;
    let mut out = Vec::new();
    for id in ids {
        let path = format!("/v1/assets/{}", encode(id));
        let current = match core.library.asset(id) {
            Some(a) => a,
            None => router_at(&core.http, &base, reqwest::Method::GET, &path, None).await?,
        };
        let tags = merge_tags(current["tags"].as_str().unwrap_or(""), add, remove);
        let a = router_at(
            &core.http,
            &base,
            reqwest::Method::PATCH,
            &path,
            Some(&json!({ "tags": tags })),
        )
        .await?;
        out.push(a);
    }
    core.library.patch_assets(&out);
    Ok(out)
}

/// Review state, rating and/or review notes of several assets in one router call.
#[tauri::command]
pub async fn assets_review(
    app: AppHandle,
    ids: Vec<String>,
    status: Option<String>,
    rating: Option<u8>,
    notes: Option<String>,
) -> Result<Vec<Value>, String> {
    let core = app.state::<Core>();
    let body = review_body(&ids, status.as_deref(), rating, notes.as_deref())?;
    let v = router_at(
        &core.http,
        &base(&core)?,
        reqwest::Method::POST,
        "/v1/review",
        Some(&body),
    )
    .await?;
    let list = v["assets"].as_array().cloned().unwrap_or_default();
    core.library.patch_assets(&list);
    Ok(list)
}

/// Adds assets to a collection (created when missing) or removes them (an emptied one is deleted).
#[tauri::command]
pub async fn collection_assets(
    app: AppHandle,
    name: String,
    ids: Vec<String>,
    add: bool,
) -> Result<(), String> {
    let core = app.state::<Core>();
    let name = name.trim();
    if name.is_empty() || name.len() > 80 {
        return Err("a collection name needs 1 to 80 characters".into());
    }
    collection_at(&core.http, &base(&core)?, name, &ids, add).await?;
    core.library.set_collection(&ids, name, add);
    Ok(())
}

/// The router has no rename: members move to the new name, the old collection empties and goes away.
/// A project record (budget) in app.db moves along.
#[tauri::command]
pub async fn collection_rename(app: AppHandle, from: String, to: String) -> Result<(), String> {
    let core = app.state::<Core>();
    let to = to.trim().to_owned();
    if to.is_empty() || to.len() > 80 {
        return Err("a collection name needs 1 to 80 characters".into());
    }
    let base = base(&core)?;
    let ids = collection_members_at(&core.http, &base, &from).await?;
    collection_at(&core.http, &base, &to, &ids, true).await?;
    collection_at(&core.http, &base, &from, &ids, false).await?;
    db::rename_project(&core.db.lock().unwrap(), &from, &to).map_err(|e| e.to_string())?;
    core.library.rename_collection(&from, &to);
    Ok(())
}

/// Deletes a collection, not its assets.
#[tauri::command]
pub async fn collection_delete(app: AppHandle, name: String) -> Result<(), String> {
    let core = app.state::<Core>();
    let base = base(&core)?;
    let ids = collection_members_at(&core.http, &base, &name).await?;
    collection_at(&core.http, &base, &name, &ids, false).await?;
    db::delete_project(&core.db.lock().unwrap(), &name).map_err(|e| e.to_string())?;
    core.library.set_collection(&ids, &name, false);
    Ok(())
}

#[tauri::command]
pub async fn assets_search(
    app: AppHandle,
    query: String,
    collection: Option<String>,
) -> Result<Vec<String>, String> {
    let core = app.state::<Core>();
    search_at(&core.http, &base(&core)?, &query, collection.as_deref()).await
}

/// Similar assets by the router's embeddings; without an embeddings endpoint, by word overlap over the
/// loaded library (prompt, tags, notes), which the result says.
#[tauri::command]
pub async fn assets_similar(
    app: AppHandle,
    id: Option<String>,
    query: Option<String>,
    collection: Option<String>,
) -> Result<Similar, String> {
    let core = app.state::<Core>();
    let mut path = format!("/v1/similar?limit={SIMILAR_LIMIT}");
    if let Some(id) = &id {
        path.push_str(&format!("&asset_id={}", encode(id)));
    }
    if let Some(q) = &query {
        path.push_str(&format!("&query={}", encode(q)));
    }
    if let Some(c) = &collection {
        path.push_str(&format!("&collection={}", encode(c)));
    }
    match router_at(&core.http, &base(&core)?, reqwest::Method::GET, &path, None).await {
        Ok(v) => Ok(Similar {
            source: "router",
            items: v["assets"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|a| {
                    Some(Scored {
                        id: a["id"].as_str()?.to_owned(),
                        score: a["score"].as_f64().unwrap_or(0.0) as f32,
                    })
                })
                .filter(|s| Some(&s.id) != id.as_ref())
                .collect(),
        }),
        Err(e) if needs_embeddings(&e) => {
            let candidates = core.library.texts();
            let target = match (&id, &query) {
                (Some(id), _) => candidates
                    .iter()
                    .find(|(x, _)| x == id)
                    .map(|(_, t)| t.clone())
                    .unwrap_or_default(),
                (None, Some(q)) => q.clone(),
                _ => return Err("pass an asset or a text".into()),
            };
            let others: Vec<(String, String)> = candidates
                .into_iter()
                .filter(|(x, _)| Some(x) != id.as_ref())
                .collect();
            Ok(Similar {
                source: "local",
                items: similar_local(&target, &others, SIMILAR_LIMIT),
            })
        }
        Err(e) => Err(e),
    }
}

/// Writes the selection as a ZIP into the Downloads folder; returns the file path.
#[tauri::command]
pub async fn assets_export_zip(
    app: AppHandle,
    ids: Vec<String>,
    activity_id: Option<String>,
) -> Result<String, String> {
    use crate::activity::{self, Kind, New, Source, State, Step};
    let core = app.state::<Core>();
    let new = New {
        kind: Kind::Export,
        source: Source::Library,
        ..Default::default()
    };
    let step = Step::new("export").with(json!({ "n": ids.len() }));
    let work = async {
        let dest = app.path().download_dir().map_err(|e| e.to_string())?;
        let path = export_zip_at(
            &core.http,
            &base(&core)?,
            &ids,
            &core.paths.router_home,
            &dest,
        )
        .await?;
        Ok(path.to_string_lossy().into_owned())
    };
    activity::track(&core, activity_id, new, step, work, |_| {
        (State::Done, Vec::new())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_merge_without_duplicates_or_whitespace() {
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(
            merge_tags("hero night", &s(&["night", "blue sky", " "]), &[]),
            "hero night blue-sky"
        );
        assert_eq!(
            merge_tags("hero night ecru-lora", &[], &s(&["night"])),
            "hero ecru-lora"
        );
        assert_eq!(merge_tags("", &[], &[]), "");
        assert_eq!(clean_tag("  a  b "), Some("a-b".into()));
        assert_eq!(clean_tag("   "), None);
    }

    #[test]
    fn character_tags_rename_only_where_present() {
        assert_eq!(
            retag("hero Mila night", "Mila", "Mira"),
            Some("hero night Mira".into())
        );
        assert_eq!(retag("Mila Mira", "Mila", "Mira"), Some("Mira".into()));
        assert_eq!(retag("Mila-Rose", "Mila Rose", "Mia"), Some("Mia".into()));
        assert_eq!(retag("Milan", "Mila", "Mira"), None);
        assert_eq!(retag("", "Mila", "Mira"), None);
    }

    #[test]
    fn patch_and_review_bodies() {
        let tags = vec!["a".to_string(), "b c".to_string()];
        assert_eq!(
            patch_body(Some(&tags), Some("note")),
            json!({ "tags": "a b-c", "description": "note" })
        );
        assert_eq!(patch_body(None, Some("")), json!({ "description": "" }));
        assert_eq!(patch_body(None, None), json!({}));
        let ids = vec!["x".to_string()];
        assert_eq!(
            review_body(&ids, Some("approved"), Some(4), None).unwrap(),
            json!({ "asset_ids": ["x"], "status": "approved", "rating": 4 })
        );
        assert!(review_body(&ids, None, Some(0), None).is_err());
        assert!(review_body(&ids, Some("keep"), None, None).is_err());
        assert_eq!(
            review_body(&ids, None, None, Some("hands")).unwrap(),
            json!({ "asset_ids": ["x"], "notes": "hands" })
        );
    }

    #[test]
    fn local_similarity_ranks_by_shared_words() {
        let c = |id: &str, t: &str| (id.to_string(), t.to_string());
        let got = similar_local(
            "red-haired woman in neon rain",
            &[
                c("a", "a woman with red hair, neon city, rain"),
                c("b", "mountain lake at dawn"),
                c("c", "neon sign"),
            ],
            10,
        );
        let ids: Vec<&str> = got.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, ["a", "c"]);
        assert!(got[0].score > got[1].score);
        assert!(similar_local("", &[c("a", "x")], 5).is_empty());
        assert_eq!(
            asset_text(
                &json!({ "prompt": "p", "tags": "t", "description": "d", "review_notes": null })
            ),
            "p t d"
        );
        assert!(needs_embeddings(
            "router:similarity search needs an embeddings endpoint: set … (HTTP 400)"
        ));
    }
}
