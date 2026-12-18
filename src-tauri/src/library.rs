//! Library and timeline data: router jobs and assets merged into one list of items with their lineage
//! threads, kept in the core and handed to the frontend in pages. Router v0.1.0 has no offset for
//! `/v1/assets` or `/v1/jobs` (only `limit`, newest first), so the core loads each list once per refresh
//! and pages from memory; metadata only, the media stay behind `media://`.

use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::{Core, db, jobs};

/// ponytail: one request per list; a project with more items than this needs the router to page.
pub const LIST_LIMIT: usize = 100_000;
pub const PAGE_MAX: usize = 1_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    /// The asset id, or the job id while a job has no output (running, failed).
    pub id: String,
    /// Router asset (`GET /v1/assets`), absent for jobs without output.
    pub asset: Option<Value>,
    /// Router job that made the asset, when known.
    pub job: Option<Value>,
    pub refs: Vec<db::Thread>,
    /// LoRAs the job used, with their strength.
    pub loras: Vec<db::JobLora>,
    /// Router collections holding the asset (projects and library collections).
    pub collections: Vec<String>,
    /// Milliseconds, for the time axis.
    pub created_at: i64,
}

#[derive(Default)]
pub struct Library(Mutex<Option<Cached>>);

struct Cached {
    project: Option<String>,
    /// Newest first.
    items: Vec<Item>,
}

impl Library {
    /// Adds or replaces items (finished jobs) without a reload.
    pub fn upsert(&self, items: &[Item]) {
        let mut guard = self.0.lock().unwrap();
        let Some(c) = guard.as_mut() else { return };
        for it in items {
            c.items
                .retain(|x| x.id != it.id && !is_placeholder_of(x, it));
            c.items.insert(0, it.clone());
        }
    }

    /// Drops the cache; the next page reloads from the router (after a data import).
    pub fn clear(&self) {
        *self.0.lock().unwrap() = None;
    }

    pub fn remove(&self, ids: &[String]) {
        if let Some(c) = self.0.lock().unwrap().as_mut() {
            c.items.retain(|x| !ids.contains(&x.id));
        }
    }

    /// Cached items by id (trash snapshots).
    pub fn items(&self, ids: &[String]) -> Vec<Item> {
        let guard = self.0.lock().unwrap();
        guard
            .iter()
            .flat_map(|c| &c.items)
            .filter(|i| ids.contains(&i.id))
            .cloned()
            .collect()
    }

    /// Puts restored items back in their place on the time axis (newest first).
    pub fn restore(&self, items: &[Item]) {
        if let Some(c) = self.0.lock().unwrap().as_mut() {
            let ours = |i: &Item| {
                c.project
                    .as_deref()
                    .is_none_or(|p| i.collections.iter().any(|x| x.eq_ignore_ascii_case(p)))
            };
            let back: Vec<Item> = items.iter().filter(|i| ours(i)).cloned().collect();
            c.items.retain(|x| !back.iter().any(|i| i.id == x.id));
            c.items.extend(back);
            c.items.sort_by_key(|i| std::cmp::Reverse(i.created_at));
        }
    }

    fn each(&self, mut f: impl FnMut(&mut Item)) {
        if let Some(c) = self.0.lock().unwrap().as_mut() {
            c.items.iter_mut().for_each(&mut f);
        }
    }

    /// Replaces the router asset of cached items after a PATCH or review.
    pub fn patch_assets(&self, assets: &[Value]) {
        self.each(|it| {
            if let Some(a) = assets.iter().find(|a| a["id"] == it.id.as_str()) {
                it.asset = Some(a.clone());
            }
        });
    }

    pub fn asset(&self, id: &str) -> Option<Value> {
        let guard = self.0.lock().unwrap();
        guard
            .as_ref()?
            .items
            .iter()
            .find(|i| i.id == id)
            .and_then(|i| i.asset.clone())
    }

    pub fn set_collection(&self, ids: &[String], name: &str, add: bool) {
        self.each(|it| {
            if !ids.contains(&it.id) {
                return;
            }
            it.collections.retain(|c| !c.eq_ignore_ascii_case(name));
            if add {
                it.collections.push(name.to_owned());
            }
        });
    }

    pub fn rename_collection(&self, from: &str, to: &str) {
        self.each(|it| {
            for c in it.collections.iter_mut() {
                if c.eq_ignore_ascii_case(from) {
                    *c = to.to_owned();
                }
            }
        });
    }

    /// `(asset id, prompt + tags + notes)` of the cached assets, for the local similarity fallback.
    pub fn texts(&self) -> Vec<(String, String)> {
        let guard = self.0.lock().unwrap();
        guard
            .as_ref()
            .map(|c| {
                c.items
                    .iter()
                    .filter_map(|i| {
                        Some((i.id.clone(), crate::organize::asset_text(i.asset.as_ref()?)))
                    })
                    .collect()
            })
            .unwrap_or_default()
    }
}

/// The running placeholder of the job that produced `out`.
fn is_placeholder_of(x: &Item, out: &Item) -> bool {
    x.asset.is_none() && out.job.as_ref().is_some_and(|j| j["id"] == x.id.as_str())
}

pub fn encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Asset ids referenced as `{{asset:<id>}}` anywhere in `input`, with the top-level field they sit in.
pub fn placeholders(input: &Value) -> Vec<(String, String)> {
    fn walk(v: &Value, field: &str, out: &mut Vec<(String, String)>) {
        match v {
            Value::String(s) => {
                let mut rest = s.as_str();
                while let Some(i) = rest.find("{{asset:") {
                    let tail = &rest[i + 8..];
                    let Some(end) = tail.find("}}") else { break };
                    out.push((tail[..end].to_owned(), field.to_owned()));
                    rest = &tail[end..];
                }
            }
            Value::Array(l) => l.iter().for_each(|x| walk(x, field, out)),
            Value::Object(m) => m.values().for_each(|x| walk(x, field, out)),
            _ => {}
        }
    }
    let mut out = Vec::new();
    if let Some(m) = input.as_object() {
        for (k, v) in m {
            walk(v, k, &mut out);
        }
    }
    out
}

/// Threads of one output: stored roles first, then the job's roles, then plain references from `input`.
fn refs_for(asset_id: Option<&str>, job: Option<&Value>, roles: &db::Roles) -> Vec<db::Thread> {
    if let Some(r) = asset_id.and_then(|id| roles.0.get(id)) {
        return r.clone();
    }
    let Some(job) = job else { return Vec::new() };
    if let Some(r) = job["id"].as_str().and_then(|id| roles.1.get(id)) {
        return r.clone();
    }
    let mut seen = Vec::new();
    placeholders(&job["input"])
        .into_iter()
        .filter(|(id, _)| Some(id.as_str()) != asset_id)
        .filter_map(|(id, field)| {
            (!seen.contains(&id)).then(|| {
                seen.push(id.clone());
                db::Thread {
                    source_asset_id: id,
                    role: "reference".into(),
                    slot_field: Some(field),
                }
            })
        })
        .collect()
}

fn ms(v: &Value) -> i64 {
    v["created_at"].as_i64().unwrap_or(0) * 1000
}

/// Merges router assets and jobs (both newest first) into timeline items, newest first. A job
/// without outputs becomes an item of its own unless it was dismissed or is done (its outputs were
/// deleted; it would otherwise come back as a running ghost).
pub fn merge(
    assets: &[Value],
    jobs: &[Value],
    project: Option<&str>,
    roles: &db::Roles,
    dismissed: &HashSet<String>,
) -> Vec<Item> {
    let by_id: HashMap<&str, &Value> = jobs
        .iter()
        .filter_map(|j| j["id"].as_str().map(|id| (id, j)))
        .collect();
    let mut items: Vec<Item> = assets
        .iter()
        .filter(|a| !is_lora_file(a))
        .filter_map(|a| {
            let id = a["id"].as_str()?;
            let job = a["job_id"].as_str().and_then(|j| by_id.get(j)).copied();
            Some(Item {
                id: id.to_owned(),
                asset: Some(a.clone()),
                job: job.map(slim),
                refs: refs_for(Some(id), job, roles),
                loras: Vec::new(),
                collections: Vec::new(),
                created_at: ms(a),
            })
        })
        .collect();
    for j in jobs {
        let empty = j["assets"].as_array().is_none_or(Vec::is_empty);
        let ours = project.is_none_or(|p| {
            j["save_to"]["collection"]
                .as_str()
                .is_some_and(|c| c.eq_ignore_ascii_case(p))
        });
        if empty
            && ours
            && j["status"] != "done"
            && let Some(id) = j["id"].as_str()
            && !dismissed.contains(id)
        {
            items.push(Item {
                id: id.to_owned(),
                asset: None,
                job: Some(slim(j)),
                refs: refs_for(None, Some(j), roles),
                loras: Vec::new(),
                collections: saved_to(j),
                created_at: ms(j),
            });
        }
    }
    items.sort_by_key(|i| std::cmp::Reverse(i.created_at));
    items
}

/// Data imports (data_transfer.rs): the router restores a job from the file but not its cost or
/// times, and a file without embedded metadata has no job at all; `imported_*` fill that in.
pub fn apply_imported(items: &mut [Item], imported: &db::Imported) {
    if imported.jobs.is_empty() && imported.assets.is_empty() {
        return;
    }
    for it in items.iter_mut() {
        if let Some(at) = imported.assets.get(&it.id) {
            it.created_at = at * 1000;
            if let Some(a) = it.asset.as_mut() {
                a["created_at"] = json!(at);
            }
        }
        let job_id = it
            .job
            .as_ref()
            .and_then(|j| j["id"].as_str())
            .or_else(|| it.asset.as_ref().and_then(|a| a["job_id"].as_str()))
            .map(str::to_owned);
        let Some(saved) = job_id.and_then(|id| imported.jobs.get(&id)) else {
            continue;
        };
        match it.job.as_mut() {
            Some(j) => {
                for k in ["cost", "cost_unit"] {
                    if j[k].is_null() {
                        j[k] = saved[k].clone();
                    }
                }
                if !saved["created_at"].is_null() {
                    j["created_at"] = saved["created_at"].clone();
                }
            }
            None => it.job = Some(saved.clone()),
        }
    }
    items.sort_by_key(|i| std::cmp::Reverse(i.created_at));
}

/// LoRA weights imported for an upload (`loras::ROUTER_TAG`) are library files, not media.
fn is_lora_file(a: &Value) -> bool {
    a["tags"].as_str().is_some_and(|t| {
        t.split(|c: char| c == ',' || c.is_whitespace())
            .any(|x| x == crate::loras::ROUTER_TAG)
    })
}

/// Fills each item's LoRAs from what its job used.
pub fn attach_loras(items: &mut [Item], by_job: &HashMap<String, Vec<db::JobLora>>) {
    for it in items {
        if let Some(l) = it
            .job
            .as_ref()
            .and_then(|j| j["id"].as_str())
            .and_then(|id| by_job.get(id))
        {
            it.loras = l.clone();
        }
    }
}

/// The collection a job files its outputs into.
fn saved_to(j: &Value) -> Vec<String> {
    j["save_to"]["collection"]
        .as_str()
        .map(|c| vec![c.to_owned()])
        .unwrap_or_default()
}

/// Fills each item's collections from `members` (collection name → asset ids).
pub fn attach_collections(items: &mut [Item], members: &[(String, Vec<String>)]) {
    let mut by_asset: HashMap<&str, Vec<String>> = HashMap::new();
    for (name, ids) in members {
        for id in ids {
            by_asset.entry(id).or_default().push(name.clone());
        }
    }
    for it in items {
        if let Some(c) = by_asset.get(it.id.as_str()) {
            it.collections = c.clone();
        }
    }
}

/// The job without its outputs (they are items of their own) and without the debug trace.
fn slim(j: &Value) -> Value {
    let mut j = j.clone();
    if let Some(m) = j.as_object_mut() {
        m.remove("assets");
        m.remove("trace");
        m.remove("hint");
    }
    j
}

/// Items of a finished job, from the job's own asset list.
pub fn items_of_job(job: &Value, threads: &[db::Thread]) -> Vec<Item> {
    job["assets"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|a| {
            let id = a["id"].as_str()?;
            let refs = if threads.is_empty() {
                refs_for(Some(id), Some(job), &Default::default())
            } else {
                threads.to_vec()
            };
            Some(Item {
                id: id.to_owned(),
                asset: Some(a.clone()),
                job: Some(slim(job)),
                refs,
                loras: Vec::new(),
                collections: saved_to(job),
                created_at: ms(a),
            })
        })
        .collect()
}

pub fn page(items: &[Item], offset: usize, limit: usize) -> &[Item] {
    let start = offset.min(items.len());
    &items[start..(start + limit.min(PAGE_MAX)).min(items.len())]
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub items: Vec<Item>,
    pub total: usize,
}

async fn load(core: &Core, project: Option<&str>) -> Result<Vec<Item>, String> {
    let filter = project.map_or(String::new(), |p| format!("&collection={}", encode(p)));
    let assets = jobs::router(
        core,
        reqwest::Method::GET,
        &format!("/v1/assets?limit={LIST_LIMIT}{filter}"),
        None,
    )
    .await?;
    let list = jobs::router(
        core,
        reqwest::Method::GET,
        &format!("/v1/jobs?limit={LIST_LIMIT}{filter}"),
        None,
    )
    .await?;
    let (roles, used, dismissed, trashed, imported) = {
        let conn = core.db.lock().unwrap();
        (
            db::roles(&conn).map_err(|e| e.to_string())?,
            db::job_loras(&conn).map_err(|e| e.to_string())?,
            db::dismissed_jobs(&conn).map_err(|e| e.to_string())?,
            db::trashed_ids(&conn).map_err(|e| e.to_string())?,
            db::imported(&conn).map_err(|e| e.to_string())?,
        )
    };
    let empty = Vec::new();
    let mut items = merge(
        assets["assets"].as_array().unwrap_or(&empty),
        list["jobs"].as_array().unwrap_or(&empty),
        project,
        &roles,
        &dismissed,
    );
    // Trashed assets stay in the router until the trash is emptied; Ecru shows them only there.
    items.retain(|i| !trashed.contains(&i.id));
    apply_imported(&mut items, &imported);
    attach_loras(&mut items, &used);
    crate::mcp::label_items(&core.db.lock().unwrap(), &mut items);
    crate::svg::decorate_items(core, &mut items);
    let listed = jobs::router(core, reqwest::Method::GET, "/v1/collections", None).await?;
    let mut members = Vec::new();
    for c in listed["collections"].as_array().into_iter().flatten() {
        let Some(name) = c["name"].as_str() else {
            continue;
        };
        if name.starts_with(crate::organize::EXPORT_PREFIX) {
            continue;
        }
        let ids = crate::organize::collection_members_at(
            &core.http,
            &core.sidecar.base_url().unwrap_or_default(),
            name,
        )
        .await?;
        members.push((name.to_owned(), ids));
    }
    attach_collections(&mut items, &members);
    Ok(items)
}

/// Every library item (all projects), loaded fresh and without touching the page cache.
pub async fn load_all(core: &Core) -> Result<Vec<Item>, String> {
    load(core, None).await
}

/// One page of the current project's items, newest first. `refresh` reloads from the router.
#[tauri::command]
pub async fn library_page(
    app: AppHandle,
    project: Option<String>,
    offset: usize,
    limit: usize,
    refresh: bool,
) -> Result<Page, String> {
    let core = app.state::<Core>();
    let fresh = {
        let c = core.library.0.lock().unwrap();
        !refresh && c.as_ref().is_some_and(|c| c.project == project)
    };
    if !fresh {
        let items = load(&core, project.as_deref()).await?;
        *core.library.0.lock().unwrap() = Some(Cached {
            project: project.clone(),
            items,
        });
    }
    let c = core.library.0.lock().unwrap();
    let items = &c.as_ref().ok_or("library not loaded")?.items;
    Ok(Page {
        items: page(items, offset, limit).to_vec(),
        total: items.len(),
    })
}

/// Deletes one asset in the router (row, file and preview). An asset the router no longer knows
/// counts as deleted, so a trash entry whose asset vanished can still be emptied.
pub async fn delete_in_router(core: &Core, id: &str) -> Result<(), String> {
    match jobs::router(
        core,
        reqwest::Method::DELETE,
        &format!("/v1/assets/{}", encode(id)),
        None,
    )
    .await
    {
        Err(e) if !e.contains("(HTTP 404)") => Err(e),
        _ => {
            core.media.forget(id);
            Ok(())
        }
    }
}

/// Removes job-only items (running or failed). Router v0.1.0 has no job delete, so the dismissal is
/// kept in app.db; a running job is cancelled by the caller first.
#[tauri::command]
pub fn jobs_dismiss(app: AppHandle, ids: Vec<String>) -> Result<(), String> {
    let core = app.state::<Core>();
    db::dismiss_jobs(&core.db.lock().unwrap(), &ids).map_err(|e| e.to_string())?;
    core.library.remove(&ids);
    Ok(())
}

#[tauri::command]
pub async fn assets_rate(app: AppHandle, ids: Vec<String>, rating: u8) -> Result<(), String> {
    let core = app.state::<Core>();
    jobs::router(
        &core,
        reqwest::Method::POST,
        "/v1/review",
        Some(&json!({ "asset_ids": ids, "rating": rating })),
    )
    .await
    .map(|_| ())
}

/// "Show in folder": the router's file path, revealed by the OS file manager.
#[tauri::command]
pub async fn asset_reveal(app: AppHandle, id: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let core = app.state::<Core>();
    let a = jobs::router(
        &core,
        reqwest::Method::GET,
        &format!("/v1/assets/{}", encode(&id)),
        None,
    )
    .await?;
    let path = a["path"].as_str().ok_or("asset has no file")?;
    app.opener()
        .reveal_item_in_dir(path)
        .map_err(|e| e.to_string())
}

/// A file dropped from Finder/Explorer (or picked) arrives as bytes plus its name in the
/// `x-file-name` header; it is written to a temp file and imported into the router library.
#[tauri::command]
pub async fn asset_import(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<Item, String> {
    let core = app.state::<Core>();
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the file bytes".into());
    };
    if bytes.len() > IMPORT_MAX {
        return Err(format!("file is larger than {} MB", IMPORT_MAX >> 20));
    }
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(decode)
        .unwrap_or_default();
    use crate::activity::{self, Kind, New, Source, Step};
    let new = New {
        kind: Kind::Import,
        source: Source::Library,
        title: Some(name.clone()),
        ..Default::default()
    };
    let step = Step::new("import").with(serde_json::json!({ "n": 1 }));
    let work = import_bytes(&core, bytes, &name);
    activity::track(
        &core,
        activity::header(&request),
        new,
        step,
        work,
        activity::made,
    )
    .await
}

/// Imports file bytes into the router library under `name` (its extension picks the type).
pub async fn import_bytes(core: &Core, bytes: &[u8], name: &str) -> Result<Item, String> {
    let ext = std::path::Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| e.len() <= 5 && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .unwrap_or("bin")
        .to_ascii_lowercase();
    if ext == "svg" {
        return crate::svg::import_bytes(core, bytes, name).await;
    }
    let path = std::env::temp_dir().join(format!("ecru-import-{}.{ext}", uuid::Uuid::new_v4()));
    tokio::fs::write(&path, bytes)
        .await
        .map_err(|e| e.to_string())?;
    // The router copies the file into its library, so the temp file can go either way.
    let v = jobs::router(
        core,
        reqwest::Method::POST,
        "/v1/assets",
        Some(&json!({ "path": path, "prompt": name })),
    )
    .await;
    let _ = tokio::fs::remove_file(&path).await;
    let v = v?;
    let asset = if v["asset"].is_object() {
        v["asset"].clone()
    } else {
        v
    };
    let item = Item {
        id: asset["id"].as_str().ok_or("router:no asset id")?.to_owned(),
        created_at: ms(&asset),
        asset: Some(asset),
        job: None,
        refs: Vec::new(),
        loras: Vec::new(),
        collections: Vec::new(),
    };
    core.library.upsert(std::slice::from_ref(&item));
    Ok(item)
}

const IMPORT_MAX: usize = 512 * 1024 * 1024;

/// The file name header is percent-encoded so non-ASCII names survive HTTP header rules.
pub fn decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%'
            && let Some(v) = s
                .get(i + 1..i + 3)
                .and_then(|h| u8::from_str_radix(h, 16).ok())
        {
            out.push(v);
            i += 3;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInfo {
    pub name: String,
    pub assets: i64,
    pub budget_usd: Option<f64>,
}

/// Router collections plus projects created in Ecru that have no assets yet.
#[tauri::command]
pub async fn projects_list(app: AppHandle) -> Result<Vec<ProjectInfo>, String> {
    projects(&app.state::<Core>()).await
}

pub async fn projects(core: &Core) -> Result<Vec<ProjectInfo>, String> {
    let v = jobs::router(core, reqwest::Method::GET, "/v1/collections", None).await?;
    let ours = db::projects(&core.db.lock().unwrap()).map_err(|e| e.to_string())?;
    let mut out: Vec<ProjectInfo> = v["collections"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| {
            let name = c["name"].as_str()?.to_owned();
            if name.starts_with(crate::organize::EXPORT_PREFIX) {
                return None;
            }
            let budget_usd = ours
                .iter()
                .find(|p| p.name.eq_ignore_ascii_case(&name))
                .and_then(|p| p.budget_usd);
            Some(ProjectInfo {
                assets: c["assets"].as_i64().unwrap_or(0),
                name,
                budget_usd,
            })
        })
        .collect();
    for p in ours {
        if !out.iter().any(|o| o.name.eq_ignore_ascii_case(&p.name)) {
            out.push(ProjectInfo {
                name: p.name,
                assets: 0,
                budget_usd: p.budget_usd,
            });
        }
    }
    out.sort_by_key(|p| p.name.to_lowercase());
    Ok(out)
}

/// The router creates a collection with its first asset; until then the project lives in app.db.
#[tauri::command]
pub fn project_create(app: AppHandle, name: String) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty() || name.len() > 80 {
        return Err("a project name needs 1 to 80 characters".into());
    }
    db::add_project(&app.state::<Core>().db.lock().unwrap(), name).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roles() -> db::Roles {
        Default::default()
    }

    #[test]
    fn finds_asset_placeholders_with_their_field() {
        let input = json!({
            "prompt": "a {{snippet:x}}",
            "frame_images": [
                { "type": "image_url", "image_url": { "url": "{{asset:aa11}}" }, "frame_type": "first_frame" },
                { "type": "image_url", "image_url": { "url": "{{asset:bb22}}" } }
            ],
            "image_url": "{{asset:cc33}}"
        });
        let mut got = placeholders(&input);
        got.sort();
        assert_eq!(
            got,
            vec![
                ("aa11".into(), "frame_images".into()),
                ("bb22".into(), "frame_images".into()),
                ("cc33".into(), "image_url".into()),
            ]
        );
    }

    #[test]
    fn merges_assets_jobs_and_roles() {
        let assets = vec![
            json!({ "id": "out1", "job_id": "j2", "created_at": 200 }),
            json!({ "id": "src1", "job_id": "j1", "created_at": 100 }),
            json!({ "id": "imp1", "job_id": null, "created_at": 50 }),
        ];
        let jobs = vec![
            json!({ "id": "j3", "status": "running", "created_at": 300, "input": { "image": "{{asset:out1}}" },
                    "save_to": { "collection": "P" }, "assets": [] }),
            json!({ "id": "jx", "status": "failed", "created_at": 250, "save_to": { "collection": "Other" }, "assets": [] }),
            json!({ "id": "j2", "status": "done", "created_at": 190, "input": { "frame_images": ["{{asset:src1}}"] },
                    "assets": [{ "id": "out1" }], "trace": { "big": true } }),
            json!({ "id": "j1", "status": "done", "created_at": 90, "input": {}, "assets": [{ "id": "src1" }] }),
        ];
        let all = merge(&assets, &jobs, None, &roles(), &HashSet::new());
        let ids: Vec<&str> = all.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(ids, ["j3", "jx", "out1", "src1", "imp1"]);
        let out1 = &all[2];
        assert_eq!(out1.created_at, 200_000);
        assert_eq!(
            out1.refs,
            vec![db::Thread {
                source_asset_id: "src1".into(),
                role: "reference".into(),
                slot_field: Some("frame_images".into())
            }]
        );
        let job = out1.job.as_ref().unwrap();
        assert!(job.get("assets").is_none() && job.get("trace").is_none());
        assert_eq!(all[0].refs[0].source_asset_id, "out1");

        // A project shows its own running/failed jobs only; stored roles win over the input scan.
        let mut r = roles();
        let first = db::Thread {
            source_asset_id: "src1".into(),
            role: "first".into(),
            slot_field: Some("frame_images".into()),
        };
        r.1.insert("j2".into(), vec![first.clone()]);
        let p = merge(&assets, &jobs, Some("p"), &r, &HashSet::new());
        assert!(p.iter().any(|i| i.id == "j3") && !p.iter().any(|i| i.id == "jx"));
        assert_eq!(p.iter().find(|i| i.id == "out1").unwrap().refs, vec![first]);
    }

    #[test]
    fn skips_dismissed_and_done_jobs_without_outputs() {
        let jobs = vec![
            json!({ "id": "run", "status": "running", "created_at": 5, "assets": [] }),
            json!({ "id": "wait", "status": "waiting", "created_at": 4, "assets": [] }),
            json!({ "id": "fail", "status": "failed", "created_at": 3, "assets": [] }),
            json!({ "id": "gone", "status": "done", "created_at": 2, "assets": [] }),
            json!({ "id": "bin", "status": "failed", "created_at": 1, "assets": [] }),
        ];
        let dismissed = HashSet::from(["bin".to_owned()]);
        let ids: Vec<String> = merge(&[], &jobs, None, &roles(), &dismissed)
            .into_iter()
            .map(|i| i.id)
            .collect();
        assert_eq!(ids, ["run", "wait", "fail"]);
    }

    #[test]
    fn pages_and_upserts() {
        let item = |id: &str, t: i64| Item {
            id: id.into(),
            asset: Some(json!({ "id": id })),
            job: None,
            refs: vec![],
            loras: Vec::new(),
            collections: Vec::new(),
            created_at: t,
        };
        let items: Vec<Item> = (0..2500).map(|i| item(&format!("a{i}"), i)).collect();
        assert_eq!(page(&items, 0, 500).len(), 500);
        assert_eq!(page(&items, 0, 5000).len(), PAGE_MAX);
        assert_eq!(page(&items, 2400, 500).len(), 100);
        assert_eq!(page(&items, 9999, 500).len(), 0);
        assert_eq!(page(&items, 500, 1)[0].id, "a500");

        let lib = Library::default();
        *lib.0.lock().unwrap() = Some(Cached {
            project: None,
            items: vec![
                Item {
                    id: "job9".into(),
                    asset: None,
                    job: Some(json!({ "id": "job9" })),
                    refs: vec![],
                    loras: Vec::new(),
                    collections: Vec::new(),
                    created_at: 5,
                },
                item("old", 1),
            ],
        });
        let done = Item {
            job: Some(json!({ "id": "job9" })),
            ..item("new", 6)
        };
        lib.upsert(&[done]);
        lib.remove(&["old".into()]);
        let ids: Vec<String> = lib
            .0
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .items
            .iter()
            .map(|i| i.id.clone())
            .collect();
        assert_eq!(ids, ["new"]);
    }

    #[test]
    fn imported_jobs_fill_cost_time_and_missing_jobs() {
        let item = |id: &str, job: Option<Value>, at: i64| Item {
            id: id.into(),
            asset: Some(json!({ "id": id, "job_id": "j2", "created_at": at })),
            job,
            refs: vec![],
            loras: Vec::new(),
            collections: Vec::new(),
            created_at: at * 1000,
        };
        let mut items = vec![
            item(
                "a",
                Some(json!({ "id": "j1", "cost": null, "created_at": 900 })),
                900,
            ),
            item("b", None, 800),
        ];
        let mut imported = db::Imported::default();
        imported.jobs.insert(
            "j1".into(),
            json!({ "id": "j1", "cost": 0.04, "cost_unit": "USD", "created_at": 100 }),
        );
        imported
            .jobs
            .insert("j2".into(), json!({ "id": "j2", "model": "m" }));
        imported.assets.insert("a".into(), 100);
        apply_imported(&mut items, &imported);
        assert_eq!(items[0].id, "b");
        let a = &items[1];
        assert_eq!(a.created_at, 100_000);
        assert_eq!(a.asset.as_ref().unwrap()["created_at"], 100);
        let j = a.job.as_ref().unwrap();
        assert_eq!(
            (j["cost"].as_f64(), j["created_at"].as_i64()),
            (Some(0.04), Some(100))
        );
        assert_eq!(items[0].job.as_ref().unwrap()["model"], "m");
    }

    #[test]
    fn header_and_path_encoding() {
        assert_eq!(decode("Bild%20%C3%BC.png"), "Bild ü.png");
        assert_eq!(decode("100%"), "100%");
        assert_eq!(encode("Night Shift/ü"), "Night%20Shift%2F%C3%BC");
    }
}
