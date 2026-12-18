//! Export and import of all Ecru data as one `.ecru` file (a ZIP, docs/data-transfer.md). The import
//! merges onto the existing data and never replaces it: router assets keep their ids (the first 16 hex
//! chars of the file's SHA-256) and the router restores each generated file's job from metadata in the
//! file, so app.db references stay valid. Unique names (characters, references, snippets) that collide
//! are renamed and `{{ref:…}}` / `{{snippet:…}}` in the imported rows follow. The router is reached only
//! through its REST API; its database is only copied for the backup taken before an import.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::File,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

use rusqlite::{Connection, OptionalExtension, types::Value as Sql};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Emitter, Manager};

use crate::{
    Core, db,
    jobs::router,
    library::{LIST_LIMIT, encode},
    organize,
};

/// Bumped when an older Ecru could not read the file correctly.
pub const FORMAT: u32 = 1;
const ROUTER_DB: &str = "ai-media-router.db";
const RESTORE_MARKER: &str = "restore.pending";
/// Read and write unit for streamed files; a cancel is noticed between units.
const BUF: usize = 1 << 20;

type Row = Map<String, Value>;

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    pub videos: bool,
    pub loras: bool,
    pub chats: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub format: u32,
    pub app_version: String,
    /// app.db `user_version` of the exporting app.
    pub db_version: i64,
    pub router_version: Option<String>,
    /// Unix milliseconds.
    pub created_at: i64,
    pub device: String,
    pub counts: BTreeMap<String, u64>,
    pub total_bytes: u64,
    pub options: ExportOptions,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct AssetEntry {
    pub id: String,
    /// Path inside the archive (`media/<id>.<ext>`).
    pub file: String,
    pub mime: String,
    pub bytes: u64,
    pub prompt: String,
    pub tags: String,
    pub description: String,
    pub status: String,
    pub rating: Option<i64>,
    pub review_notes: String,
    /// Unix seconds.
    pub created_at: i64,
    pub job_id: Option<String>,
    pub collections: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct RefAsset {
    pub id: String,
    pub role: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct RefEntry {
    pub name: String,
    pub kind: String,
    pub description: String,
    pub tags: String,
    /// In position order.
    pub assets: Vec<RefAsset>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Snippet {
    pub name: String,
    pub text: String,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RouterData {
    pub assets: Vec<AssetEntry>,
    /// id, provider, model, input, cost, cost_unit, created_at, status, outputs, inputs.
    pub jobs: Vec<Value>,
    pub refs: Vec<RefEntry>,
    /// `{name, description}`.
    pub collections: Vec<Value>,
    pub snippets: Vec<Snippet>,
    /// `{name, limit_usd}`.
    pub budgets: Vec<Value>,
}

/// app.db rows per table, column → value.
pub type AppData = BTreeMap<String, Vec<Row>>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    /// `export` or `import`.
    pub phase: &'static str,
    /// `media`, `files`, `backup`, `router`, `database`.
    pub step: &'static str,
    pub done: u64,
    pub total: u64,
}

pub struct Ctl {
    pub cancel: Arc<AtomicBool>,
    pub progress: Box<dyn Fn(Progress) + Send + Sync>,
}

impl Ctl {
    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }
}

const CANCELLED: &str = "cancelled";

/// One file to put into the archive.
struct Entry {
    name: String,
    path: PathBuf,
    size: u64,
    /// `image`, `video`, `lora` or `font`, for the size estimate.
    kind: &'static str,
}

struct Collected {
    app: AppData,
    router: RouterData,
    files: Vec<Entry>,
}

/// Tables in import order (parents before children). `spend`, `trash`, `mcp_jobs`, `lora_uploads`,
/// the activity log (`activities`, `activity_steps`) and `editor_documents` (their pixel files stay in
/// the app data dir) are device state and never exported.
const TABLES: &[&str] = &[
    "settings",
    "llm_endpoints",
    "llm_tasks",
    "llm_vision",
    "prompt_overrides",
    "projects",
    "characters",
    "character_images",
    "loras",
    "job_loras",
    "trainings",
    "lora_drafts",
    "thread_roles",
    "job_threads",
    "chains",
    "chain_runs",
    "svg_assets",
    "dismissed_jobs",
    "chats",
    "chat_messages",
    "chat_message_assets",
    "brands",
    "templates",
    "fonts",
    "imported_jobs",
    "imported_assets",
    "model_favorites",
];
const CHAT_TABLES: &[&str] = &["chats", "chat_messages", "chat_message_assets"];

fn sql_to_json(v: Sql) -> Value {
    match v {
        Sql::Null | Sql::Blob(_) => Value::Null,
        Sql::Integer(i) => json!(i),
        Sql::Real(f) => json!(f),
        Sql::Text(s) => Value::String(s),
    }
}

fn json_to_sql(v: &Value) -> Sql {
    match v {
        Value::Null => Sql::Null,
        Value::Bool(b) => Sql::Integer(i64::from(*b)),
        Value::Number(n) => n
            .as_i64()
            .map(Sql::Integer)
            .unwrap_or_else(|| Sql::Real(n.as_f64().unwrap_or(0.0))),
        Value::String(s) => Sql::Text(s.clone()),
        other => Sql::Text(other.to_string()),
    }
}

fn table_rows(conn: &Connection, table: &str) -> rusqlite::Result<Vec<Row>> {
    let mut stmt = conn.prepare(&format!("SELECT * FROM {table}"))?;
    let cols: Vec<String> = stmt.column_names().map(String::from).collect();
    stmt.query_map([], |r| {
        let mut m = Row::new();
        for (i, c) in cols.iter().enumerate() {
            m.insert(c.clone(), sql_to_json(r.get::<_, Sql>(i)?));
        }
        Ok(m)
    })?
    .collect()
}

fn columns(conn: &Connection, table: &str) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    stmt.query_map([], |r| r.get::<_, String>(1))?.collect()
}

pub fn db_version(conn: &Connection) -> rusqlite::Result<i64> {
    conn.pragma_query_value(None, "user_version", |r| r.get(0))
}

fn s(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_owned()
}

fn ext_of(path: &str, mime: &str) -> String {
    Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| e.len() <= 5 && e.chars().all(|c| c.is_ascii_alphanumeric()))
        .map(str::to_ascii_lowercase)
        .unwrap_or_else(|| mime.rsplit('/').next().unwrap_or("bin").to_owned())
}

fn is_video(mime: &str) -> bool {
    mime.starts_with("video/")
}

/// A file the router reports must lie inside its home; anything else is never read.
fn inside(root: &Path, file: &Path) -> Option<PathBuf> {
    let root = root.canonicalize().ok()?;
    let file = file.canonicalize().ok()?;
    file.starts_with(&root).then_some(file)
}

/// Reads everything to export: router lists over REST, app.db rows, the files.
async fn collect(core: &Core, opts: &ExportOptions) -> Result<Collected, String> {
    let get = |p: String| async move { router(core, reqwest::Method::GET, &p, None).await };
    let assets = get(format!("/v1/assets?limit={LIST_LIMIT}")).await?;
    let jobs = get(format!("/v1/jobs?limit={LIST_LIMIT}")).await?;
    let refs = get("/v1/references?limit=1000".into()).await?;
    let colls = get("/v1/collections".into()).await?;
    let snippets = get("/v1/snippets".into()).await?;
    let budgets = get("/v1/budgets".into()).await?;
    let base = core.sidecar.base_url().unwrap_or_default();

    let (mut app, trashed, imported) = {
        let conn = core.db.lock().unwrap();
        let mut app = AppData::new();
        for t in TABLES {
            if !opts.chats && CHAT_TABLES.contains(t) {
                continue;
            }
            app.insert(
                (*t).to_owned(),
                table_rows(&conn, t).map_err(|e| e.to_string())?,
            );
        }
        let imported = db::imported(&conn).map_err(|e| e.to_string())?;
        (
            app,
            db::trashed_ids(&conn).map_err(|e| e.to_string())?,
            imported,
        )
    };

    let mut members: HashMap<String, Vec<String>> = HashMap::new();
    let mut collections = Vec::new();
    for c in colls["collections"].as_array().into_iter().flatten() {
        let name = s(&c["name"]);
        if name.is_empty() || name.starts_with(organize::EXPORT_PREFIX) {
            continue;
        }
        for id in organize::collection_members_at(&core.http, &base, &name).await? {
            members.entry(id).or_default().push(name.clone());
        }
        collections.push(json!({ "name": name, "description": s(&c["description"]) }));
    }

    let mut files = Vec::new();
    let mut entries = Vec::new();
    for a in assets["assets"].as_array().into_iter().flatten() {
        let id = s(&a["id"]);
        let mime = s(&a["mime"]);
        let tags = s(&a["tags"]);
        let lora_file = tags
            .split_whitespace()
            .any(|t| t == crate::loras::ROUTER_TAG);
        if id.is_empty() || lora_file || trashed.contains(&id) || (!opts.videos && is_video(&mime))
        {
            continue;
        }
        let Some(path) = a["path"]
            .as_str()
            .and_then(|p| inside(&core.paths.router_home, Path::new(p)))
        else {
            log::warn!("export: asset {id} has no file in the router home; skipped");
            continue;
        };
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let file = format!("media/{id}.{}", ext_of(&path.to_string_lossy(), &mime));
        files.push(Entry {
            name: file.clone(),
            path,
            size,
            kind: if is_video(&mime) { "video" } else { "image" },
        });
        entries.push(AssetEntry {
            created_at: imported
                .assets
                .get(&id)
                .copied()
                .unwrap_or_else(|| a["created_at"].as_i64().unwrap_or(0)),
            collections: members.remove(&id).unwrap_or_default(),
            id,
            file,
            bytes: size,
            prompt: s(&a["prompt"]),
            tags,
            description: s(&a["description"]),
            status: a["status"].as_str().unwrap_or("draft").to_owned(),
            rating: a["rating"].as_i64(),
            review_notes: s(&a["review_notes"]),
            job_id: a["job_id"].as_str().map(str::to_owned),
            mime,
        });
    }
    let exported: HashSet<&str> = entries.iter().map(|a| a.id.as_str()).collect();
    let job_ids: HashSet<&str> = entries.iter().filter_map(|a| a.job_id.as_deref()).collect();
    let jobs: Vec<Value> = jobs["jobs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|j| j["id"].as_str().is_some_and(|id| job_ids.contains(id)))
        .map(|j| export_job(j, imported.jobs.get(j["id"].as_str().unwrap_or_default())))
        .collect();
    let refs: Vec<RefEntry> = refs["references"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| RefEntry {
            name: s(&r["name"]),
            kind: s(&r["kind"]),
            description: s(&r["description"]),
            tags: s(&r["tags"]),
            assets: r["assets"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|a| exported.contains(a["id"].as_str().unwrap_or_default()))
                .map(|a| RefAsset {
                    id: s(&a["id"]),
                    role: a["role"].as_str().map(str::to_owned),
                })
                .collect(),
        })
        .collect();
    let snippets: Vec<Snippet> = serde_json::from_value(snippets["snippets"].clone())
        .map_err(|e| format!("router snippets: {e}"))?;
    let budgets: Vec<Value> = budgets["budgets"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|b| json!({ "name": b["name"], "limit_usd": b["limit_usd"] }))
        .collect();

    filter_rows(&mut app, opts, &job_ids, &core.data, &mut files);
    Ok(Collected {
        app,
        router: RouterData {
            assets: entries,
            jobs,
            refs,
            collections,
            snippets,
            budgets,
        },
        files,
    })
}

/// The job as exported: what the router loses on import (cost, time) comes back from `imported_jobs`
/// when this library got the job from an earlier import.
fn export_job(j: &Value, imported: Option<&Value>) -> Value {
    let mut out = json!({
        "id": j["id"],
        "provider": j["provider"],
        "model": j["model"],
        "input": j["input"],
        "cost": j["cost"],
        "cost_unit": j["cost_unit"],
        "created_at": j["created_at"],
        "status": j["status"],
        "outputs": j["assets"].as_array().map(|l| l.iter().map(|a| a["id"].clone()).collect::<Vec<_>>()),
        "inputs": j["inputs"],
    });
    if let Some(i) = imported {
        for k in ["cost", "cost_unit"] {
            if out[k].is_null() {
                out[k] = i[k].clone();
            }
        }
        if !i["created_at"].is_null() {
            out["created_at"] = i["created_at"].clone();
        }
    }
    out
}

/// Leaves out device state and unfinished work, turns absolute paths into archive paths and adds the
/// font and LoRA files.
fn filter_rows(
    app: &mut AppData,
    opts: &ExportOptions,
    jobs: &HashSet<&str>,
    data: &Path,
    files: &mut Vec<Entry>,
) {
    if let Some(rows) = app.get_mut("settings") {
        rows.retain(|r| r["key"] != crate::comfyui::CLIENT_ID_KEY);
    }
    if let Some(rows) = app.get_mut("trainings") {
        rows.retain(|r| {
            crate::training::State::parse(r["state"].as_str().unwrap_or_default())
                .is_some_and(|s| s.finished())
        });
    }
    if let Some(rows) = app.get_mut("chain_runs") {
        rows.retain(|r| r["state"] != "running");
    }
    if let Some(rows) = app.get_mut("dismissed_jobs") {
        rows.retain(|r| jobs.contains(r["job_id"].as_str().unwrap_or_default()));
    }
    for r in app.get_mut("loras").into_iter().flatten() {
        let file = r["file_path"].as_str().map(PathBuf::from);
        r.insert("router_asset_id".into(), Value::Null);
        let Some(file) = file else { continue };
        let name = file
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let size = std::fs::metadata(&file).map(|m| m.len()).ok();
        match size {
            Some(size) if opts.loras && !name.is_empty() => {
                files.push(Entry {
                    name: format!("loras/{name}"),
                    path: file,
                    size,
                    kind: "lora",
                });
                r.insert("file_path".into(), json!(format!("loras/{name}")));
            }
            _ => {
                r.insert("file_path".into(), Value::Null);
            }
        }
    }
    let fonts = data.join("fonts");
    for r in app.get("fonts").into_iter().flatten() {
        for f in font_files(r) {
            let path = fonts.join(&f);
            if let Ok(m) = std::fs::metadata(&path) {
                files.push(Entry {
                    name: format!("fonts/{f}"),
                    path,
                    size: m.len(),
                    kind: "font",
                });
            }
        }
    }
}

/// The font row's files: `file` plus every face; plain names only.
fn font_files(r: &Row) -> Vec<String> {
    let faces: Vec<Value> = r["faces"]
        .as_str()
        .and_then(|f| serde_json::from_str(f).ok())
        .unwrap_or_default();
    let mut out: Vec<String> = std::iter::once(s(&r["file"]))
        .chain(faces.iter().map(|f| s(&f["file"])))
        .filter(|f| plain_name(f))
        .collect();
    out.dedup();
    out
}

fn plain_name(f: &str) -> bool {
    !f.is_empty() && !f.contains(['/', '\\']) && f != "." && f != ".."
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Size {
    pub count: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Estimate {
    pub images: Size,
    pub videos: Size,
    pub loras: Size,
    pub fonts: Size,
    pub chats: u64,
}

pub async fn estimate(core: &Core) -> Result<Estimate, String> {
    let all = ExportOptions {
        videos: true,
        loras: true,
        chats: true,
    };
    let c = collect(core, &all).await?;
    let mut e = Estimate {
        chats: c.app.get("chats").map_or(0, |r| r.len() as u64),
        ..Default::default()
    };
    for f in &c.files {
        let slot = match f.kind {
            "video" => &mut e.videos,
            "lora" => &mut e.loras,
            "font" => &mut e.fonts,
            _ => &mut e.images,
        };
        slot.count += 1;
        slot.bytes += f.size;
    }
    Ok(e)
}

fn counts(c: &Collected) -> BTreeMap<String, u64> {
    let mut m = BTreeMap::new();
    let n = |t: &str| c.app.get(t).map_or(0, |r| r.len() as u64);
    let videos = c.router.assets.iter().filter(|a| is_video(&a.mime)).count() as u64;
    m.insert("assets".into(), c.router.assets.len() as u64);
    m.insert("videos".into(), videos);
    m.insert("jobs".into(), c.router.jobs.len() as u64);
    m.insert("references".into(), c.router.refs.len() as u64);
    m.insert("snippets".into(), c.router.snippets.len() as u64);
    m.insert("collections".into(), c.router.collections.len() as u64);
    m.insert(
        "loraFiles".into(),
        c.files.iter().filter(|f| f.kind == "lora").count() as u64,
    );
    for t in [
        "characters",
        "loras",
        "chats",
        "templates",
        "brands",
        "fonts",
        "chains",
    ] {
        m.insert(t.into(), n(t));
    }
    m
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub path: String,
    pub bytes: u64,
    pub counts: BTreeMap<String, u64>,
}

/// Writes the archive to `dest` (through `<dest>.part`, renamed at the end).
pub async fn export(
    core: &Core,
    opts: &ExportOptions,
    dest: &Path,
    ctl: &Ctl,
) -> Result<ExportResult, String> {
    let c = collect(core, opts).await?;
    let db_version = db_version(&core.db.lock().unwrap()).map_err(|e| e.to_string())?;
    let total: u64 = c.files.iter().map(|f| f.size).sum();
    let manifest = Manifest {
        format: FORMAT,
        app_version: env!("CARGO_PKG_VERSION").into(),
        db_version,
        router_version: core.sidecar.status().version,
        created_at: crate::templates::now_ms(),
        device: device_name(),
        counts: counts(&c),
        total_bytes: total,
        options: *opts,
    };
    let part = dest.with_extension("ecru.part");
    let res = tokio::task::block_in_place(|| write_archive(&part, &manifest, &c, ctl));
    if let Err(e) = res {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    std::fs::rename(&part, dest).map_err(|e| e.to_string())?;
    let bytes = std::fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
    log::info!("data export: {} ({bytes} bytes)", dest.display());
    Ok(ExportResult {
        path: dest.to_string_lossy().into_owned(),
        bytes,
        counts: manifest.counts,
    })
}

fn write_archive(part: &Path, manifest: &Manifest, c: &Collected, ctl: &Ctl) -> Result<(), String> {
    let e = |e: &dyn std::fmt::Display| e.to_string();
    if let Some(dir) = part.parent() {
        std::fs::create_dir_all(dir).map_err(|x| e(&x))?;
    }
    let mut zip = zip::ZipWriter::new(File::create(part).map_err(|x| e(&x))?);
    let text = zip::write::SimpleFileOptions::default();
    for (name, v) in [
        ("manifest.json", serde_json::to_vec_pretty(manifest)),
        ("app.json", serde_json::to_vec(&c.app)),
        ("router.json", serde_json::to_vec(&c.router)),
    ] {
        zip.start_file(name, text).map_err(|x| e(&x))?;
        zip.write_all(&v.map_err(|x| e(&x))?).map_err(|x| e(&x))?;
    }
    let mut done = 0u64;
    let mut buf = vec![0u8; BUF];
    for f in &c.files {
        // Media and weights do not shrink; storing them keeps the export fast.
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored)
            .large_file(f.size >= u64::from(u32::MAX));
        zip.start_file(f.name.as_str(), opts).map_err(|x| e(&x))?;
        let mut src = File::open(&f.path).map_err(|x| format!("{}: {x}", f.path.display()))?;
        loop {
            if ctl.cancelled() {
                return Err(CANCELLED.into());
            }
            let n = src.read(&mut buf).map_err(|x| e(&x))?;
            if n == 0 {
                break;
            }
            zip.write_all(&buf[..n]).map_err(|x| e(&x))?;
            done += n as u64;
            (ctl.progress)(Progress {
                phase: "export",
                step: "files",
                done,
                total: manifest.total_bytes,
            });
        }
    }
    zip.finish().map_err(|x| e(&x))?;
    Ok(())
}

fn device_name() -> String {
    #[cfg(unix)]
    {
        let mut buf = [0u8; 256];
        // SAFETY: gethostname writes at most `len` bytes into our buffer.
        if unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) } == 0 {
            let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
            return String::from_utf8_lossy(&buf[..end]).into_owned();
        }
    }
    std::env::var("COMPUTERNAME").unwrap_or_default()
}

pub struct Archive {
    zip: zip::ZipArchive<File>,
    pub manifest: Manifest,
    pub app: AppData,
    pub router: RouterData,
}

fn read_json<T: serde::de::DeserializeOwned>(
    zip: &mut zip::ZipArchive<File>,
    name: &str,
) -> Result<T, String> {
    let f = zip
        .by_name(name)
        .map_err(|_| format!("not an Ecru export: {name} is missing"))?;
    serde_json::from_reader(std::io::BufReader::new(f)).map_err(|e| format!("{name}: {e}"))
}

pub fn open_archive(path: &Path) -> Result<Archive, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut zip =
        zip::ZipArchive::new(file).map_err(|_| "not an Ecru export (no ZIP file)".to_owned())?;
    let manifest: Manifest = read_json(&mut zip, "manifest.json")?;
    Ok(Archive {
        app: read_json(&mut zip, "app.json")?,
        router: read_json(&mut zip, "router.json")?,
        zip,
        manifest,
    })
}

/// Files from a newer Ecru may hold data this one would lose or misread.
pub fn check_versions(m: &Manifest, local_db_version: i64) -> Result<(), String> {
    if m.format > FORMAT || m.db_version > local_db_version {
        return Err(format!(
            "update:this file comes from a newer Ecru ({}); update Ecru to import it",
            m.app_version
        ));
    }
    Ok(())
}

impl Archive {
    /// Streams one entry into `dest`; `false` when the archive does not hold it.
    fn extract(&mut self, name: &str, dest: &Path, ctl: &Ctl) -> Result<bool, String> {
        let Ok(mut f) = self.zip.by_name(name) else {
            return Ok(false);
        };
        let part = dest.with_extension("part");
        let res = (|| {
            let mut out = File::create(&part).map_err(|e| e.to_string())?;
            let mut buf = vec![0u8; BUF];
            loop {
                if ctl.cancelled() {
                    return Err(CANCELLED.to_owned());
                }
                let n = f.read(&mut buf).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            }
            std::fs::rename(&part, dest).map_err(|e| e.to_string())
        })();
        if res.is_err() {
            let _ = std::fs::remove_file(&part);
        }
        res.map(|_| true)
    }

    fn has(&self, name: &str) -> bool {
        self.zip.index_for_name(name).is_some()
    }
}

/// `Mara` → `Mara (2)`, unique against `taken` (case-insensitive).
pub fn free_name(name: &str, taken: &HashSet<String>) -> String {
    if !taken.contains(&name.to_lowercase()) {
        return name.to_owned();
    }
    (2..)
        .map(|i| format!("{name} ({i})"))
        .find(|n| !taken.contains(&n.to_lowercase()))
        .unwrap_or_default()
}

/// Snippet names are identifiers: `foo` → `foo_2`.
pub fn free_snippet(name: &str, taken: &HashSet<String>) -> String {
    if !taken.contains(name) {
        return name.to_owned();
    }
    (2..)
        .map(|i| format!("{name}_{i}"))
        .find(|n| !taken.contains(n))
        .unwrap_or_default()
}

/// `Mara (3)` is a variant of `Mara`; `foo_3` of `foo`.
fn is_variant(candidate: &str, name: &str, snippet: bool) -> bool {
    let tail = if snippet {
        candidate
            .strip_prefix(name)
            .and_then(|r| r.strip_prefix('_'))
            .map(str::to_owned)
    } else {
        let (c, n) = (candidate.to_lowercase(), name.to_lowercase());
        c.strip_prefix(&n)
            .and_then(|r| r.strip_prefix(" ("))
            .and_then(|r| r.strip_suffix(')'))
            .map(str::to_owned)
    };
    tail.is_some_and(|t| !t.is_empty() && t.chars().all(|c| c.is_ascii_digit()))
}

/// Replaces `{{<kind>:old}}` and `{{<kind>:old.<field>}}` by the new name; `None` when nothing changed.
pub fn rewrite(text: &str, kind: &str, map: &HashMap<String, String>) -> Option<String> {
    if map.is_empty() {
        return None;
    }
    let open = format!("{{{{{kind}:");
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    let mut changed = false;
    while let Some(i) = rest.find(&open) {
        out.push_str(&rest[..i + open.len()]);
        let tail = &rest[i + open.len()..];
        let Some(end) = tail.find("}}") else {
            rest = tail;
            break;
        };
        let inner = &tail[..end];
        let (name, field) = match map.get(inner) {
            Some(_) => (inner, ""),
            None => inner
                .find('.')
                .map_or((inner, ""), |d| (&inner[..d], &inner[d..])),
        };
        match map.get(name) {
            Some(new) => {
                out.push_str(new);
                out.push_str(field);
                changed = true;
            }
            None => out.push_str(inner),
        }
        rest = &tail[end..];
    }
    out.push_str(rest);
    changed.then_some(out)
}

fn rewrite_value(
    v: &mut Value,
    refs: &HashMap<String, String>,
    snippets: &HashMap<String, String>,
) -> bool {
    match v {
        Value::String(s) => {
            let mut changed = false;
            if let Some(n) = rewrite(s, "ref", refs) {
                *s = n;
                changed = true;
            }
            if let Some(n) = rewrite(s, "snippet", snippets) {
                *s = n;
                changed = true;
            }
            changed
        }
        Value::Array(l) => l
            .iter_mut()
            .fold(false, |c, x| rewrite_value(x, refs, snippets) | c),
        Value::Object(m) => m
            .values_mut()
            .fold(false, |c, x| rewrite_value(x, refs, snippets) | c),
        _ => false,
    }
}

/// A JSON text column with the placeholders rewritten.
fn rewrite_column(row: &mut Row, col: &str, names: &Names) {
    let Some(text) = row.get(col).and_then(Value::as_str) else {
        return;
    };
    let mut v: Value = serde_json::from_str(text).unwrap_or_else(|_| Value::String(text.into()));
    if rewrite_value(&mut v, &names.refs, &names.snippets) {
        let text = match v {
            Value::String(s) => s,
            other => other.to_string(),
        };
        row.insert(col.into(), Value::String(text));
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Act {
    New,
    Present,
    Updated,
    Renamed,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CharacterPlan {
    pub id: String,
    pub act: Act,
    pub name: String,
    pub ref_name: String,
    /// The ref name the character has locally now (to delete after a rename).
    pub local_ref: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NamedPlan {
    /// Name in the export.
    pub from: String,
    /// Name it gets here.
    pub to: String,
    pub act: Act,
}

#[derive(Debug, Default)]
pub struct Names {
    pub refs: HashMap<String, String>,
    pub snippets: HashMap<String, String>,
    pub characters: Vec<CharacterPlan>,
    pub plain_refs: Vec<NamedPlan>,
    pub snippet_plans: Vec<NamedPlan>,
}

#[derive(Debug, Clone)]
pub struct CharRow {
    pub id: String,
    pub name: String,
    pub ref_name: String,
    pub updated_at: String,
}

fn lower(v: impl IntoIterator<Item = impl AsRef<str>>) -> HashSet<String> {
    v.into_iter().map(|x| x.as_ref().to_lowercase()).collect()
}

/// Same UUID: the newer `updated_at` wins. A different character with the same name or ref name
/// makes the imported one `Name (2)`, unique against characters and router references.
pub fn plan_characters(
    import: &[CharRow],
    local: &[CharRow],
    local_refs: &[String],
) -> Vec<CharacterPlan> {
    let mut taken = lower(local.iter().map(|c| &c.name));
    taken.extend(lower(local.iter().map(|c| &c.ref_name)));
    taken.extend(lower(local_refs));
    let mut out = Vec::new();
    for c in import {
        let mine = local.iter().find(|l| l.id == c.id);
        if let Some(l) = mine
            && c.updated_at <= l.updated_at
        {
            out.push(CharacterPlan {
                id: c.id.clone(),
                act: Act::Present,
                name: l.name.clone(),
                ref_name: l.ref_name.clone(),
                local_ref: Some(l.ref_name.clone()),
            });
            continue;
        }
        // The character's own current names are free for it.
        let mut free = taken.clone();
        if let Some(l) = mine {
            free.remove(&l.name.to_lowercase());
            free.remove(&l.ref_name.to_lowercase());
        }
        let name = free_name(&c.name, &free);
        let ref_name = if c.ref_name == c.name {
            name.clone()
        } else {
            free_name(&c.ref_name, &free)
        };
        let act = match (mine.is_some(), name != c.name || ref_name != c.ref_name) {
            (_, true) => Act::Renamed,
            (true, false) => Act::Updated,
            (false, false) => Act::New,
        };
        taken.insert(name.to_lowercase());
        taken.insert(ref_name.to_lowercase());
        out.push(CharacterPlan {
            id: c.id.clone(),
            act,
            name,
            ref_name,
            local_ref: mine.map(|l| l.ref_name.clone()),
        });
    }
    out
}

/// Plain references and snippets have no id: same name and same content is the same record; a
/// variant made by an earlier import of the same file (`Name (2)`, `foo_2`) with the same content
/// counts too; otherwise a free name.
pub fn plan_named<T>(
    import: &[(String, T)],
    local: &[(String, T)],
    taken: &mut HashSet<String>,
    snippet: bool,
) -> Vec<NamedPlan>
where
    T: PartialEq,
{
    let key = |n: &str| {
        if snippet {
            n.to_owned()
        } else {
            n.to_lowercase()
        }
    };
    let mut out = Vec::new();
    for (name, content) in import {
        let same = local
            .iter()
            .find(|(n, c)| key(n) == key(name) && c == content);
        let variant = || {
            local
                .iter()
                .find(|(n, c)| is_variant(n, name, snippet) && c == content)
        };
        if let Some((n, _)) = same.or_else(variant) {
            out.push(NamedPlan {
                from: name.clone(),
                to: n.clone(),
                act: Act::Present,
            });
            continue;
        }
        let to = if snippet {
            free_snippet(name, taken)
        } else {
            free_name(name, taken)
        };
        taken.insert(key(&to));
        out.push(NamedPlan {
            act: if &to == name { Act::New } else { Act::Renamed },
            from: name.clone(),
            to,
        });
    }
    out
}

struct Local {
    assets: HashMap<String, Value>,
    refs: Vec<RefEntry>,
    snippets: Vec<Snippet>,
    budgets: HashSet<String>,
    collections: HashSet<String>,
}

async fn local_router(core: &Core) -> Result<Local, String> {
    let get = |p: String| async move { router(core, reqwest::Method::GET, &p, None).await };
    let assets = get(format!("/v1/assets?limit={LIST_LIMIT}")).await?;
    let refs = get("/v1/references?limit=1000".into()).await?;
    let snippets = get("/v1/snippets".into()).await?;
    let budgets = get("/v1/budgets".into()).await?;
    let colls = get("/v1/collections".into()).await?;
    Ok(Local {
        assets: assets["assets"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|a| (s(&a["id"]), a.clone()))
            .collect(),
        refs: refs["references"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|r| RefEntry {
                name: s(&r["name"]),
                kind: s(&r["kind"]),
                description: s(&r["description"]),
                tags: s(&r["tags"]),
                assets: r["assets"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|a| RefAsset {
                        id: s(&a["id"]),
                        role: a["role"].as_str().map(str::to_owned),
                    })
                    .collect(),
            })
            .collect(),
        snippets: serde_json::from_value(snippets["snippets"].clone()).unwrap_or_default(),
        budgets: budgets["budgets"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|b| s(&b["name"]))
            .collect(),
        collections: lower(
            colls["collections"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|c| s(&c["name"])),
        ),
    })
}

fn char_rows(rows: &[Row]) -> Vec<CharRow> {
    rows.iter()
        .map(|r| CharRow {
            id: s(&r["id"]),
            name: s(&r["name"]),
            ref_name: s(&r["ref_name"]),
            updated_at: s(&r["updated_at"]),
        })
        .collect()
}

/// What a reference holds, for "same content".
fn ref_content(r: &RefEntry) -> (String, String, Vec<RefAsset>) {
    (r.kind.clone(), r.description.clone(), r.assets.clone())
}

fn names(conn: &Connection, a: &Archive, local: &Local) -> rusqlite::Result<Names> {
    let local_chars = char_rows(&table_rows(conn, "characters")?);
    let import_chars = char_rows(a.app.get("characters").map_or(&[][..], Vec::as_slice));
    let local_ref_names: Vec<String> = local.refs.iter().map(|r| r.name.clone()).collect();
    let characters = plan_characters(&import_chars, &local_chars, &local_ref_names);

    let mut refs = HashMap::new();
    for c in &characters {
        let from = import_chars
            .iter()
            .find(|x| x.id == c.id)
            .map(|x| x.ref_name.clone())
            .unwrap_or_default();
        if c.act != Act::Present && from != c.ref_name {
            refs.insert(from, c.ref_name.clone());
        }
    }
    // References of characters (here or in the export) follow their character.
    let char_refs: HashSet<String> = lower(
        import_chars
            .iter()
            .chain(&local_chars)
            .map(|c| c.ref_name.clone())
            .chain(characters.iter().map(|c| c.ref_name.clone())),
    );
    let mut taken = lower(&local_ref_names);
    taken.extend(lower(local_chars.iter().map(|c| &c.name)));
    taken.extend(lower(characters.iter().map(|c| &c.name)));
    let plain = |r: &&RefEntry| !char_refs.contains(&r.name.to_lowercase());
    let import_refs: Vec<(String, _)> = a
        .router
        .refs
        .iter()
        .filter(plain)
        .map(|r| (r.name.clone(), ref_content(r)))
        .collect();
    let local_refs: Vec<(String, _)> = local
        .refs
        .iter()
        .map(|r| (r.name.clone(), ref_content(r)))
        .collect();
    let plain_refs = plan_named(&import_refs, &local_refs, &mut taken, false);
    for p in &plain_refs {
        if p.from != p.to {
            refs.insert(p.from.clone(), p.to.clone());
        }
    }

    let mut taken: HashSet<String> = local.snippets.iter().map(|s| s.name.clone()).collect();
    let pair = |s: &Snippet| (s.name.clone(), s.text.clone());
    let snippet_plans = plan_named(
        &a.router.snippets.iter().map(pair).collect::<Vec<_>>(),
        &local.snippets.iter().map(pair).collect::<Vec<_>>(),
        &mut taken,
        true,
    );
    let snippets = snippet_plans
        .iter()
        .filter(|p| p.from != p.to)
        .map(|p| (p.from.clone(), p.to.clone()))
        .collect();
    Ok(Names {
        refs,
        snippets,
        characters,
        plain_refs,
        snippet_plans,
    })
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Mode {
    /// Same key: the newer `updated_at` wins.
    Newer,
    /// Same key: the local row stays.
    Keep,
}

struct Spec {
    table: &'static str,
    key: &'static [&'static str],
    mode: Mode,
    /// Shown per kind in the preview; `None`: counted nowhere.
    kind: Option<&'static str>,
    /// JSON columns whose `{{ref:…}}` / `{{snippet:…}}` follow renames.
    rewrite: &'static [&'static str],
}

const fn spec(
    table: &'static str,
    key: &'static [&'static str],
    mode: Mode,
    kind: Option<&'static str>,
) -> Spec {
    Spec {
        table,
        key,
        mode,
        kind,
        rewrite: &[],
    }
}

const SETTINGS_TABLES: &[&str] = &[
    "settings",
    "llm_endpoints",
    "llm_tasks",
    "llm_vision",
    "model_favorites",
];

const SPECS: &[Spec] = &[
    spec("settings", &["key"], Mode::Newer, Some("settings")),
    spec("llm_endpoints", &["id"], Mode::Newer, Some("settings")),
    spec("llm_tasks", &["task"], Mode::Newer, Some("settings")),
    spec(
        "llm_vision",
        &["provider_id", "model"],
        Mode::Newer,
        Some("settings"),
    ),
    spec(
        "prompt_overrides",
        &["prompt_id"],
        Mode::Keep,
        Some("prompts"),
    ),
    spec("projects", &["name"], Mode::Keep, None),
    spec("characters", &["id"], Mode::Newer, None),
    spec("character_images", &["id"], Mode::Keep, None),
    spec("loras", &["id"], Mode::Newer, Some("loras")),
    spec("job_loras", &["id"], Mode::Keep, None),
    spec("trainings", &["id"], Mode::Newer, Some("trainings")),
    spec("lora_drafts", &["character_id"], Mode::Newer, None),
    spec(
        "thread_roles",
        &["source_asset_id", "result_asset_id", "slot_field"],
        Mode::Keep,
        None,
    ),
    spec("job_threads", &["id"], Mode::Keep, None),
    Spec {
        rewrite: &["steps"],
        ..spec("chains", &["id"], Mode::Newer, Some("chains"))
    },
    spec("chain_runs", &["id"], Mode::Newer, None),
    spec("svg_assets", &["asset_id"], Mode::Newer, None),
    spec("dismissed_jobs", &["job_id"], Mode::Keep, None),
    spec("chats", &["id"], Mode::Newer, Some("chats")),
    Spec {
        rewrite: &["plan"],
        ..spec("chat_messages", &["id"], Mode::Keep, None)
    },
    spec(
        "chat_message_assets",
        &["message_id", "asset_id"],
        Mode::Keep,
        None,
    ),
    Spec {
        rewrite: &["data"],
        ..spec("brands", &["id"], Mode::Newer, Some("brands"))
    },
    Spec {
        rewrite: &["data"],
        ..spec("templates", &["id"], Mode::Newer, Some("templates"))
    },
    spec("fonts", &["id"], Mode::Keep, Some("fonts")),
    spec("imported_jobs", &["job_id"], Mode::Keep, None),
    spec("imported_assets", &["asset_id"], Mode::Keep, None),
    spec(
        "model_favorites",
        &["kind", "key"],
        Mode::Keep,
        Some("settings"),
    ),
];

/// `a` newer than `b`: ISO text compares as text, unix milliseconds as numbers.
pub fn newer(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::String(x), Value::String(y)) => x > y,
        (Value::Number(x), Value::Number(y)) => x.as_f64() > y.as_f64(),
        (x, Value::Null) => !x.is_null(),
        _ => false,
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KindCount {
    pub new: u64,
    pub present: u64,
    pub updated: u64,
    pub renamed: u64,
}

impl KindCount {
    fn add(&mut self, act: Act) {
        match act {
            Act::New => self.new += 1,
            Act::Present => self.present += 1,
            Act::Updated => self.updated += 1,
            Act::Renamed => self.renamed += 1,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Rename {
    pub kind: &'static str,
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Warning {
    /// i18n key below `data.warning.`.
    pub code: &'static str,
    pub count: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub manifest: Manifest,
    pub kinds: BTreeMap<&'static str, KindCount>,
    pub renames: Vec<Rename>,
    pub warnings: Vec<Warning>,
    /// Bytes of media and files to copy.
    pub bytes: u64,
    /// The file holds device settings (applied only with "Also import settings").
    pub has_settings: bool,
}

type Kinds = BTreeMap<&'static str, KindCount>;

struct RowOp {
    spec: usize,
    update: bool,
    row: Row,
}

fn key_where(key: &[&str], offset: usize) -> String {
    key.iter()
        .enumerate()
        .map(|(i, k)| format!("{k} IS ?{}", i + offset + 1))
        .collect::<Vec<_>>()
        .join(" AND ")
}

fn find_local(conn: &Connection, sp: &Spec, row: &Row) -> rusqlite::Result<Option<Row>> {
    let sql = format!(
        "SELECT * FROM {} WHERE {} LIMIT 1",
        sp.table,
        key_where(sp.key, 0)
    );
    let mut stmt = conn.prepare(&sql)?;
    let cols: Vec<String> = stmt.column_names().map(String::from).collect();
    let params: Vec<Sql> = sp
        .key
        .iter()
        .map(|k| json_to_sql(row.get(*k).unwrap_or(&Value::Null)))
        .collect();
    stmt.query_row(rusqlite::params_from_iter(params), |r| {
        let mut m = Row::new();
        for (i, c) in cols.iter().enumerate() {
            m.insert(c.clone(), sql_to_json(r.get::<_, Sql>(i)?));
        }
        Ok(m)
    })
    .optional()
}

fn exists(conn: &Connection, sql: &str, p: impl rusqlite::Params) -> rusqlite::Result<bool> {
    conn.query_row(sql, p, |_| Ok(()))
        .optional()
        .map(|x| x.is_some())
}

/// The app.db part of an import: decisions per row (with renames, rewritten placeholders and local
/// paths applied), counts per kind. Pure reads, so analyze and apply share it.
fn plan_rows(
    conn: &Connection,
    a: &Archive,
    names: &Names,
    settings: bool,
    data: &Path,
) -> rusqlite::Result<(Vec<RowOp>, Kinds, Vec<Warning>)> {
    let mut ops = Vec::new();
    let mut kinds: BTreeMap<&'static str, KindCount> = BTreeMap::new();
    let mut lora_missing = 0;
    let chars: HashMap<&str, &CharacterPlan> = names
        .characters
        .iter()
        .map(|c| (c.id.as_str(), c))
        .collect();
    let char_wins = |id: &str| chars.get(id).is_some_and(|c| c.act != Act::Present);
    let local_chars: HashSet<String> = table_rows(conn, "characters")?
        .iter()
        .map(|r| s(&r["id"]))
        .collect();
    let char_known = |id: &str| local_chars.contains(id) || chars.contains_key(id);
    let local_sources: HashSet<String> = table_rows(conn, "fonts")?
        .iter()
        .map(|r| s(&r["source"]))
        .filter(|s| !s.is_empty())
        .collect();
    for (i, sp) in SPECS.iter().enumerate() {
        if SETTINGS_TABLES.contains(&sp.table) && !settings {
            continue;
        }
        let cols: HashSet<String> = columns(conn, sp.table)?.into_iter().collect();
        for row in a.app.get(sp.table).into_iter().flatten() {
            let mut row: Row = row
                .iter()
                .filter(|(k, _)| cols.contains(*k))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            for col in sp.rewrite {
                rewrite_column(&mut row, col, names);
            }
            match sp.table {
                "characters" => {
                    let c = chars.get(s(&row["id"]).as_str());
                    if let Some(c) = c {
                        row.insert("name".into(), json!(c.name));
                        row.insert("ref_name".into(), json!(c.ref_name));
                    }
                }
                // A winning character brings its views; a losing one keeps the local ones.
                "character_images" if !char_wins(&s(&row["character_id"])) => continue,
                "lora_drafts" if !char_known(&s(&row["character_id"])) => continue,
                "loras" | "trainings" => {
                    if !row["character_id"].is_null() && !char_known(&s(&row["character_id"])) {
                        row.insert("character_id".into(), Value::Null);
                    }
                    if sp.table == "loras" {
                        let rel = row["file_path"].as_str().map(str::to_owned);
                        let abs = rel
                            .as_deref()
                            .and_then(|r| r.strip_prefix("loras/"))
                            .filter(|n| plain_name(n) && a.has(&format!("loras/{n}")))
                            .map(|n| data.join("loras").join(n).to_string_lossy().into_owned());
                        if abs.is_none() && row["source_kind"] == "localFile" {
                            lora_missing += 1;
                        }
                        row.insert("file_path".into(), json!(abs));
                    }
                }
                "chat_messages" => {
                    let plan = row["plan_id"].as_str().map(str::to_owned);
                    if let Some(p) = plan
                        && exists(
                            conn,
                            "SELECT 1 FROM chat_messages WHERE plan_id = ?1 AND id != ?2",
                            (&p, s(&row["id"])),
                        )?
                    {
                        row.insert("plan_id".into(), json!(uuid::Uuid::new_v4().to_string()));
                    }
                }
                "fonts" if local_sources.contains(&s(&row["source"])) => {
                    // The same catalog font under another id: the local one serves.
                    if find_local(conn, sp, &row)?.is_none() {
                        kinds.entry("fonts").or_default().add(Act::Present);
                        continue;
                    }
                }
                _ => {}
            }
            let local = find_local(conn, sp, &row)?;
            let act = match &local {
                None => Act::New,
                Some(l) if sp.mode == Mode::Newer => {
                    let ts = "updated_at";
                    if newer(
                        row.get(ts).unwrap_or(&Value::Null),
                        l.get(ts).unwrap_or(&Value::Null),
                    ) {
                        Act::Updated
                    } else {
                        Act::Present
                    }
                }
                Some(_) => Act::Present,
            };
            if let Some(k) = sp.kind {
                kinds.entry(k).or_default().add(act);
            }
            if act != Act::Present {
                ops.push(RowOp {
                    spec: i,
                    update: local.is_some(),
                    row,
                });
            }
        }
    }
    let mut warnings = Vec::new();
    if lora_missing > 0 {
        warnings.push(Warning {
            code: "loraFilesMissing",
            count: lora_missing,
        });
    }
    Ok((ops, kinds, warnings))
}

fn apply_row(conn: &Connection, op: &RowOp) -> rusqlite::Result<()> {
    let sp = &SPECS[op.spec];
    let cols: Vec<&String> = op.row.keys().collect();
    let vals: Vec<Sql> = op.row.values().map(json_to_sql).collect();
    if op.update {
        let set = cols
            .iter()
            .enumerate()
            .map(|(i, c)| format!("{c} = ?{}", i + 1))
            .collect::<Vec<_>>()
            .join(", ");
        let keys: Vec<Sql> = sp
            .key
            .iter()
            .map(|k| json_to_sql(op.row.get(*k).unwrap_or(&Value::Null)))
            .collect();
        let sql = format!(
            "UPDATE {} SET {set} WHERE {}",
            sp.table,
            key_where(sp.key, cols.len())
        );
        conn.execute(
            &sql,
            rusqlite::params_from_iter(vals.into_iter().chain(keys)),
        )?;
    } else {
        let marks = (1..=cols.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(", ");
        let names = cols
            .iter()
            .map(|c| c.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        // OR IGNORE: a row that collides on another unique column (a view, a role edge) stays local.
        let sql = format!(
            "INSERT OR IGNORE INTO {} ({names}) VALUES ({marks})",
            sp.table
        );
        conn.execute(&sql, rusqlite::params_from_iter(vals))?;
    }
    Ok(())
}

/// Characters that win replace their views; that happens before their new views are inserted.
fn apply_rows(conn: &mut Connection, ops: &[RowOp], names: &Names) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    for c in names.characters.iter().filter(|c| c.act != Act::Present) {
        tx.execute(
            "DELETE FROM character_images WHERE character_id = ?1",
            [&c.id],
        )?;
    }
    for op in ops {
        apply_row(&tx, op)?;
    }
    tx.commit()
}

/// Parents before children (job inputs), oldest first otherwise, so the router links lineage.
pub fn topo_order(assets: &[AssetEntry], jobs: &[Value]) -> Vec<usize> {
    let ids: HashMap<&str, usize> = assets
        .iter()
        .enumerate()
        .map(|(i, a)| (a.id.as_str(), i))
        .collect();
    let inputs: HashMap<&str, Vec<&str>> = jobs
        .iter()
        .filter_map(|j| {
            let id = j["id"].as_str()?;
            let ins = j["inputs"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|x| x["asset_id"].as_str())
                .collect();
            Some((id, ins))
        })
        .collect();
    let parents: Vec<Vec<usize>> = assets
        .iter()
        .map(|a| {
            a.job_id
                .as_deref()
                .and_then(|j| inputs.get(j))
                .into_iter()
                .flatten()
                .filter_map(|p| ids.get(p).copied())
                .filter(|&p| assets[p].id != a.id)
                .collect()
        })
        .collect();
    let mut by_age: Vec<usize> = (0..assets.len()).collect();
    by_age.sort_by_key(|&i| (assets[i].created_at, i));
    let mut done = vec![false; assets.len()];
    let mut out = Vec::with_capacity(assets.len());
    // ponytail: O(n²) passes over a few thousand assets; Kahn's queue if libraries get huge.
    while out.len() < assets.len() {
        let before = out.len();
        for &i in &by_age {
            if !done[i] && parents[i].iter().all(|&p| done[p]) {
                done[i] = true;
                out.push(i);
            }
        }
        if out.len() == before {
            // A cycle cannot come from the router; take the rest as they are.
            out.extend(by_age.iter().copied().filter(|&i| !done[i]));
            break;
        }
    }
    out
}

/// Everything except the media and rows: projects, budgets, references, snippets.
fn router_kinds(
    a: &Archive,
    local: &Local,
    names: &Names,
    kinds: &mut BTreeMap<&'static str, KindCount>,
) {
    let mut media = KindCount::default();
    for x in &a.router.assets {
        media.add(if local.assets.contains_key(&x.id) {
            Act::Present
        } else {
            Act::New
        });
    }
    kinds.insert("media", media);
    let mut projects = KindCount::default();
    let mut seen = HashSet::new();
    let names_of = a.router.collections.iter().map(|c| s(&c["name"])).chain(
        a.app
            .get("projects")
            .into_iter()
            .flatten()
            .map(|p| s(&p["name"])),
    );
    for n in names_of {
        if seen.insert(n.to_lowercase()) {
            projects.add(if local.collections.contains(&n.to_lowercase()) {
                Act::Present
            } else {
                Act::New
            });
        }
    }
    kinds.insert("projects", projects);
    let mut budgets = KindCount::default();
    for b in &a.router.budgets {
        budgets.add(if local.budgets.contains(&s(&b["name"])) {
            Act::Present
        } else {
            Act::New
        });
    }
    kinds.insert("budgets", budgets);
    let mut chars = KindCount::default();
    names.characters.iter().for_each(|c| chars.add(c.act));
    kinds.insert("characters", chars);
    let mut refs = KindCount::default();
    names.plain_refs.iter().for_each(|r| refs.add(r.act));
    kinds.insert("references", refs);
    let mut snips = KindCount::default();
    names.snippet_plans.iter().for_each(|r| snips.add(r.act));
    kinds.insert("snippets", snips);
}

fn renames(a: &Archive, names: &Names) -> Vec<Rename> {
    let mut out = Vec::new();
    for c in names.characters.iter().filter(|c| c.act == Act::Renamed) {
        let from = a
            .app
            .get("characters")
            .into_iter()
            .flatten()
            .find(|r| r["id"] == c.id.as_str())
            .map(|r| s(&r["name"]))
            .unwrap_or_default();
        out.push(Rename {
            kind: "character",
            from,
            to: c.name.clone(),
        });
    }
    for (kind, list) in [
        ("reference", &names.plain_refs),
        ("snippet", &names.snippet_plans),
    ] {
        for p in list.iter().filter(|p| p.act == Act::Renamed) {
            out.push(Rename {
                kind,
                from: p.from.clone(),
                to: p.to.clone(),
            });
        }
    }
    out
}

struct Prepared {
    archive: Archive,
    local: Local,
    names: Names,
    plan: Plan,
}

async fn prepare(core: &Core, path: &Path, settings: bool) -> Result<Prepared, String> {
    let archive = tokio::task::block_in_place(|| open_archive(path))?;
    let local_version = db_version(&core.db.lock().unwrap()).map_err(|e| e.to_string())?;
    check_versions(&archive.manifest, local_version)?;
    let local = local_router(core).await?;
    let (names, mut kinds, mut warnings) = {
        let conn = core.db.lock().unwrap();
        let names = names(&conn, &archive, &local).map_err(|e| e.to_string())?;
        let (_, kinds, warnings) =
            plan_rows(&conn, &archive, &names, settings, &core.data).map_err(|e| e.to_string())?;
        (names, kinds, warnings)
    };
    router_kinds(&archive, &local, &names, &mut kinds);
    let ours = core.sidecar.status().version;
    if archive.manifest.router_version.is_some() && archive.manifest.router_version != ours {
        warnings.push(Warning {
            code: "routerVersion",
            count: 1,
        });
    }
    let missing = archive
        .router
        .assets
        .iter()
        .filter(|x| !local.assets.contains_key(&x.id) && !archive.has(&x.file))
        .count() as u64;
    if missing > 0 {
        warnings.push(Warning {
            code: "mediaMissing",
            count: missing,
        });
    }
    let bytes = archive
        .router
        .assets
        .iter()
        .filter(|x| !local.assets.contains_key(&x.id))
        .map(|x| x.bytes)
        .sum();
    let plan = Plan {
        manifest: archive.manifest.clone(),
        renames: renames(&archive, &names),
        has_settings: SETTINGS_TABLES
            .iter()
            .any(|t| archive.app.get(*t).is_some_and(|r| !r.is_empty())),
        kinds,
        warnings,
        bytes,
    };
    Ok(Prepared {
        archive,
        local,
        names,
        plan,
    })
}

pub async fn analyze(core: &Core, path: &Path) -> Result<Plan, String> {
    Ok(prepare(core, path, true).await?.plan)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub kinds: BTreeMap<&'static str, KindCount>,
    pub renames: Vec<Rename>,
    pub warnings: Vec<Warning>,
    pub cancelled: bool,
    /// The backup taken before the import (`backups/<name>`).
    pub backup: Option<String>,
}

/// Union of space-separated tags, order kept.
fn union_tags(local: &str, add: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    for t in local.split_whitespace().chain(add.split_whitespace()) {
        if !out.contains(&t) {
            out.push(t);
        }
    }
    out.join(" ")
}

/// The local asset keeps its review and notes; only empty fields are filled and tags are joined.
fn fill_existing(local: &Value, x: &AssetEntry) -> (Value, Value) {
    let mut patch = Map::new();
    let tags = union_tags(local["tags"].as_str().unwrap_or_default(), &x.tags);
    if tags != local["tags"].as_str().unwrap_or_default() {
        patch.insert("tags".into(), json!(tags));
    }
    if local["description"].as_str().unwrap_or_default().is_empty() && !x.description.is_empty() {
        patch.insert("description".into(), json!(x.description));
    }
    let mut review = Map::new();
    if local["status"].as_str().is_none_or(|s| s == "draft") && x.status != "draft" {
        review.insert("status".into(), json!(x.status));
    }
    if local["rating"].is_null()
        && let Some(r) = x.rating.filter(|r| (1..=5).contains(r))
    {
        review.insert("rating".into(), json!(r));
    }
    if local["review_notes"]
        .as_str()
        .unwrap_or_default()
        .is_empty()
        && !x.review_notes.is_empty()
    {
        review.insert("notes".into(), json!(x.review_notes));
    }
    (Value::Object(patch), Value::Object(review))
}

fn review_of(x: &AssetEntry) -> Value {
    let mut review = Map::new();
    if x.status != "draft" && !x.status.is_empty() {
        review.insert("status".into(), json!(x.status));
    }
    if let Some(r) = x.rating.filter(|r| (1..=5).contains(r)) {
        review.insert("rating".into(), json!(r));
    }
    if !x.review_notes.is_empty() {
        review.insert("notes".into(), json!(x.review_notes));
    }
    Value::Object(review)
}

async fn review(core: &Core, id: &str, body: Value) -> Result<(), String> {
    let Value::Object(mut m) = body else {
        return Ok(());
    };
    if m.is_empty() {
        return Ok(());
    }
    m.insert("asset_ids".into(), json!([id]));
    router(
        core,
        reqwest::Method::POST,
        "/v1/review",
        Some(&Value::Object(m)),
    )
    .await
    .map(|_| ())
}

async fn patch(core: &Core, id: &str, body: Value) -> Result<(), String> {
    if body.as_object().is_none_or(Map::is_empty) {
        return Ok(());
    }
    let path = format!("/v1/assets/{}", encode(id));
    router(core, reqwest::Method::PATCH, &path, Some(&body))
        .await
        .map(|_| ())
}

/// Saves a reference so it holds exactly `assets` in order with their roles.
async fn save_ref(
    core: &Core,
    name: &str,
    r: &RefEntry,
    present: &HashSet<String>,
) -> Result<(), String> {
    let images: Vec<crate::references::RefImage> = r
        .assets
        .iter()
        .filter(|x| present.contains(&x.id))
        .map(|x| crate::references::RefImage {
            asset_id: x.id.clone(),
            role: x.role.clone(),
        })
        .collect();
    crate::references::save_reference(core, name, &r.kind, &r.description, &images)
        .await
        .map(|_| ())
}

/// Applies an analyzed file. Order: backup, media (parents first) with their metadata, projects,
/// budgets, snippets, references, then all app.db rows in one transaction. Router calls are idempotent,
/// so a cancelled or failed import can be run again.
pub async fn apply(core: &Core, path: &Path, settings: bool, ctl: &Ctl) -> Result<Summary, String> {
    let Prepared {
        mut archive,
        local,
        names,
        plan,
    } = prepare(core, path, settings).await?;
    let backup = backup(core)?;
    let tmp = core
        .data
        .join("imports")
        .join(format!("tmp-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let res = run(core, &mut archive, &local, &names, settings, &tmp, ctl).await;
    let _ = std::fs::remove_dir_all(&tmp);
    core.library.clear();
    let mut warnings = plan.warnings;
    let cancelled = match res {
        Ok(w) => {
            warnings.extend(w);
            false
        }
        Err(e) if e == CANCELLED => true,
        Err(e) => return Err(e),
    };
    log::info!(
        "data import: {} (cancelled: {cancelled}, backup {backup})",
        path.display()
    );
    Ok(Summary {
        kinds: plan.kinds,
        renames: plan.renames,
        warnings,
        cancelled,
        backup: Some(backup),
    })
}

async fn run(
    core: &Core,
    a: &mut Archive,
    local: &Local,
    names: &Names,
    settings: bool,
    tmp: &Path,
    ctl: &Ctl,
) -> Result<Vec<Warning>, String> {
    let assets = a.router.assets.clone();
    let order = topo_order(&assets, &a.router.jobs);
    let total = (assets.len() + a.router.refs.len() + a.router.snippets.len() + 2) as u64;
    let mut done = 0u64;
    let tick = |done: &mut u64, step| {
        *done += 1;
        (ctl.progress)(Progress {
            phase: "import",
            step,
            done: *done,
            total,
        });
    };
    let check = || {
        if ctl.cancelled() {
            Err(CANCELLED.to_owned())
        } else {
            Ok(())
        }
    };
    // Images of a renamed character carry the new name as their tag.
    let mut retag: HashMap<&str, (String, String)> = HashMap::new();
    for c in names.characters.iter().filter(|c| c.act == Act::Renamed) {
        let from = a
            .app
            .get("characters")
            .into_iter()
            .flatten()
            .find(|r| r["id"] == c.id.as_str())
            .map(|r| s(&r["name"]))
            .unwrap_or_default();
        for img in a.app.get("character_images").into_iter().flatten() {
            if img["character_id"] == c.id.as_str()
                && let Some(id) = assets.iter().find(|x| x.id == s(&img["asset_id"]))
            {
                retag.insert(id.id.as_str(), (from.clone(), c.name.clone()));
            }
        }
    }

    let mut present: HashSet<String> = local.assets.keys().cloned().collect();
    let mut mismatched = 0u64;
    let mut new_assets = Vec::new();
    for i in order {
        check()?;
        let x = &assets[i];
        if let Some(l) = local.assets.get(&x.id) {
            let (p, r) = fill_existing(l, x);
            patch(core, &x.id, p).await?;
            review(core, &x.id, r).await?;
            tick(&mut done, "media");
            continue;
        }
        let file = tmp.join(x.file.rsplit('/').next().unwrap_or("file"));
        let name = x.file.clone();
        if !tokio::task::block_in_place(|| a.extract(&name, &file, ctl))? {
            tick(&mut done, "media");
            continue;
        }
        let tags = retag
            .get(x.id.as_str())
            .and_then(|(from, to)| organize::retag(&x.tags, from, to))
            .unwrap_or_else(|| x.tags.clone());
        let v = router(
            core,
            reqwest::Method::POST,
            "/v1/assets",
            Some(&json!({ "path": file, "prompt": x.prompt, "tags": tags })),
        )
        .await;
        let _ = std::fs::remove_file(&file);
        let v = v?;
        let id = v["id"]
            .as_str()
            .or(v["asset"]["id"].as_str())
            .unwrap_or_default()
            .to_owned();
        if id != x.id {
            log::warn!("data import: {} came back as {id}", x.id);
            mismatched += 1;
        }
        // The router sets "provider model" as tags on a restored job; the export's tags replace them.
        let mut p = json!({ "tags": tags });
        if !x.description.is_empty() {
            p["description"] = json!(x.description);
        }
        patch(core, &id, p).await?;
        review(core, &id, review_of(x)).await?;
        present.insert(id.clone());
        new_assets.push((id, x.created_at));
        tick(&mut done, "media");
    }

    check()?;
    let mut by_collection: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for x in assets.iter().filter(|x| present.contains(&x.id)) {
        for c in &x.collections {
            by_collection
                .entry(c.clone())
                .or_default()
                .push(x.id.clone());
        }
    }
    for (name, ids) in &by_collection {
        organize::collection_at(
            &core.http,
            &core.sidecar.base_url().unwrap_or_default(),
            name,
            ids,
            true,
        )
        .await?;
    }
    for b in &a.router.budgets {
        if !local.budgets.contains(&s(&b["name"])) && b["limit_usd"].is_number() {
            router(core, reqwest::Method::PUT, "/v1/budgets", Some(b)).await?;
        }
    }
    tick(&mut done, "router");

    for p in &names.snippet_plans {
        check()?;
        if p.act != Act::Present
            && let Some(sn) = a.router.snippets.iter().find(|x| x.name == p.from)
        {
            let text = rewrite(&sn.text, "ref", &names.refs).unwrap_or_else(|| sn.text.clone());
            let text = rewrite(&text, "snippet", &names.snippets).unwrap_or(text);
            let body = json!({ "name": p.to, "text": text, "description": sn.description });
            router(core, reqwest::Method::PUT, "/v1/snippets", Some(&body)).await?;
        }
        tick(&mut done, "router");
    }
    for p in &names.plain_refs {
        check()?;
        if p.act != Act::Present
            && let Some(r) = a.router.refs.iter().find(|r| r.name == p.from)
        {
            save_ref(core, &p.to, r, &present).await?;
        }
        tick(&mut done, "router");
    }
    for c in names.characters.iter().filter(|c| c.act != Act::Present) {
        check()?;
        let row = a
            .app
            .get("characters")
            .into_iter()
            .flatten()
            .find(|r| r["id"] == c.id.as_str());
        let from = row.map(|r| s(&r["ref_name"])).unwrap_or_default();
        let r = a.router.refs.iter().find(|r| r.name == from).cloned();
        let r = r.unwrap_or_else(|| RefEntry {
            name: from.clone(),
            kind: "character".into(),
            description: row.map(|r| s(&r["description"])).unwrap_or_default(),
            tags: String::new(),
            assets: a
                .app
                .get("character_images")
                .into_iter()
                .flatten()
                .filter(|i| i["character_id"] == c.id.as_str())
                .map(|i| RefAsset {
                    id: s(&i["asset_id"]),
                    role: Some(s(&i["view"])),
                })
                .collect(),
        });
        save_ref(core, &c.ref_name, &r, &present).await?;
        if let Some(old) = c.local_ref.as_ref().filter(|o| **o != c.ref_name) {
            let path = format!("/v1/references/{}", encode(old));
            match router(core, reqwest::Method::DELETE, &path, None).await {
                Err(e) if !e.contains("HTTP 404") => return Err(e),
                _ => {}
            }
        }
    }

    check()?;
    let mut warnings = Vec::new();
    if mismatched > 0 {
        warnings.push(Warning {
            code: "idMismatch",
            count: mismatched,
        });
    }
    tokio::task::block_in_place(|| copy_files(core, a, ctl))?;
    let jobs: Vec<Row> = a.router.jobs.iter().filter_map(imported_job_row).collect();
    let imported_assets: Vec<Row> = new_assets
        .iter()
        .map(|(id, at)| {
            let mut r = Row::new();
            r.insert("asset_id".into(), json!(id));
            r.insert("created_at".into(), json!(at));
            r
        })
        .collect();
    a.app.insert("imported_jobs".into(), jobs);
    a.app.insert("imported_assets".into(), imported_assets);
    {
        let mut conn = core.db.lock().unwrap();
        let (ops, _, _) =
            plan_rows(&conn, a, names, settings, &core.data).map_err(|e| e.to_string())?;
        apply_rows(&mut conn, &ops, names).map_err(|e| e.to_string())?;
    }
    tick(&mut done, "database");
    Ok(warnings)
}

/// One `imported_jobs` row from an exported job.
fn imported_job_row(j: &Value) -> Option<Row> {
    let id = j["id"].as_str()?;
    let mut r = Row::new();
    r.insert("job_id".into(), json!(id));
    r.insert("provider".into(), j["provider"].clone());
    r.insert("model".into(), j["model"].clone());
    r.insert("cost".into(), j["cost"].clone());
    r.insert("cost_unit".into(), j["cost_unit"].clone());
    r.insert("created_at".into(), j["created_at"].clone());
    r.insert("data".into(), json!(j.to_string()));
    Some(r)
}

/// LoRA and font files the import adds; files already here stay.
fn copy_files(core: &Core, a: &mut Archive, ctl: &Ctl) -> Result<(), String> {
    let mut wanted = Vec::new();
    for r in a.app.get("loras").into_iter().flatten() {
        if let Some(n) = r["file_path"]
            .as_str()
            .and_then(|p| p.strip_prefix("loras/"))
            && plain_name(n)
        {
            wanted.push((format!("loras/{n}"), core.data.join("loras").join(n)));
        }
    }
    for r in a.app.get("fonts").into_iter().flatten() {
        for f in font_files(r) {
            wanted.push((format!("fonts/{f}"), core.data.join("fonts").join(&f)));
        }
    }
    for (name, dest) in wanted {
        if dest.exists() {
            continue;
        }
        if let Some(dir) = dest.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        a.extract(&name, &dest, ctl)?;
    }
    Ok(())
}

/// Copies app.db and the router database into `backups/import-<unix ms>/`. Both are in WAL mode, so
/// `VACUUM INTO` makes a consistent copy while they are in use (the router keeps running; the copy
/// only reads its file).
fn backup(core: &Core) -> Result<String, String> {
    let name = format!("import-{}", crate::templates::now_ms());
    let dir = core.data.join("backups").join(&name);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let into = |conn: &Connection, file: &str| {
        conn.execute("VACUUM INTO ?1", [dir.join(file).to_string_lossy()])
            .map(|_| ())
            .map_err(|e| format!("backup of {file} failed: {e}"))
    };
    into(&core.db.lock().unwrap(), "app.db")?;
    let routerdb = core.paths.router_home.join(ROUTER_DB);
    if routerdb.exists() {
        let conn = Connection::open_with_flags(
            &routerdb,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| e.to_string())?;
        into(&conn, ROUTER_DB)?;
    }
    prune_backups(&core.data, KEEP_BACKUPS);
    Ok(name)
}

/// Import backups kept; older ones are removed after each new backup.
const KEEP_BACKUPS: usize = 5;

/// Removes all but the newest `keep` import backups, never the one a restore is scheduled for.
fn prune_backups(data: &Path, keep: usize) {
    let pending = std::fs::read_to_string(data.join("backups").join(RESTORE_MARKER)).ok();
    for b in backups(data).into_iter().skip(keep) {
        if pending.as_deref().map(str::trim) == Some(b.name.as_str()) {
            continue;
        }
        if let Err(e) = delete_backup(data, &b.name) {
            log::warn!("removing the old backup {} failed: {e}", b.name);
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    pub name: String,
    /// Unix milliseconds.
    pub created_at: i64,
    pub bytes: u64,
}

fn backup_name_ok(name: &str) -> bool {
    name.strip_prefix("import-")
        .is_some_and(|r| !r.is_empty() && r.chars().all(|c| c.is_ascii_digit()))
}

pub fn backups(data: &Path) -> Vec<Backup> {
    let mut out: Vec<Backup> = std::fs::read_dir(data.join("backups"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            backup_name_ok(&name).then_some(())?;
            let bytes = std::fs::read_dir(e.path())
                .into_iter()
                .flatten()
                .flatten()
                .filter_map(|f| f.metadata().ok())
                .map(|m| m.len())
                .sum();
            Some(Backup {
                created_at: name["import-".len()..].parse().unwrap_or(0),
                name,
                bytes,
            })
        })
        .collect();
    out.sort_by_key(|b| std::cmp::Reverse(b.created_at));
    out
}

/// A restore needs app.db and the router database closed, so it is done at the next start, before
/// either is opened (`restore_pending`).
pub fn schedule_restore(data: &Path, name: &str) -> Result<(), String> {
    if !backup_name_ok(name) || !data.join("backups").join(name).join("app.db").is_file() {
        return Err(format!("no backup `{name}`"));
    }
    std::fs::write(data.join("backups").join(RESTORE_MARKER), name).map_err(|e| e.to_string())
}

/// Called at startup before app.db and the router are opened.
pub fn restore_pending(data: &Path) {
    let marker = data.join("backups").join(RESTORE_MARKER);
    let Ok(name) = std::fs::read_to_string(&marker) else {
        return;
    };
    let _ = std::fs::remove_file(&marker);
    let name = name.trim();
    if !backup_name_ok(name) {
        return;
    }
    let dir = data.join("backups").join(name);
    let put = |from: PathBuf, to: PathBuf| -> std::io::Result<()> {
        if !from.is_file() {
            return Ok(());
        }
        for ext in ["-wal", "-shm"] {
            let mut side = to.clone().into_os_string();
            side.push(ext);
            let _ = std::fs::remove_file(PathBuf::from(side));
        }
        std::fs::copy(from, to).map(|_| ())
    };
    let res = put(dir.join("app.db"), data.join("app.db"))
        .and_then(|_| put(dir.join(ROUTER_DB), data.join("router").join(ROUTER_DB)));
    match res {
        Ok(()) => log::warn!("restored the backup {name}"),
        Err(e) => log::error!("restoring the backup {name} failed: {e}"),
    }
}

pub fn delete_backup(data: &Path, name: &str) -> Result<(), String> {
    if !backup_name_ok(name) {
        return Err(format!("no backup `{name}`"));
    }
    std::fs::remove_dir_all(data.join("backups").join(name)).map_err(|e| e.to_string())
}

/// One export or import at a time; its cancel flag.
static RUNNING: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

struct Running(Arc<AtomicBool>);

impl Running {
    fn start() -> Result<Self, String> {
        let mut r = RUNNING.lock().unwrap();
        if r.is_some() {
            return Err("an export or import is already running".into());
        }
        let flag = Arc::new(AtomicBool::new(false));
        *r = Some(flag.clone());
        Ok(Self(flag))
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        *RUNNING.lock().unwrap() = None;
    }
}

/// Progress goes to `data-transfer` and, as the fraction of its `export`/`import` step, to `act`.
fn ctl(app: &AppHandle, flag: Arc<AtomicBool>, act: Option<String>) -> Ctl {
    let app = app.clone();
    let last = Mutex::new(std::time::Instant::now());
    Ctl {
        cancel: flag,
        progress: Box::new(move |p| {
            // At most ~10 events a second, plus the last one.
            let mut l = last.lock().unwrap();
            if p.done < p.total && l.elapsed() < std::time::Duration::from_millis(100) {
                return;
            }
            *l = std::time::Instant::now();
            let step = crate::activity::Step::new(p.phase)
                .with(json!({ "n": p.total }))
                .fraction(Some(p.done as f64 / p.total.max(1) as f64))
                .detail(Some(p.step));
            crate::activity::step(&app.state::<Core>(), act.as_deref(), step);
            let _ = app.emit("data-transfer", p);
        }),
    }
}

/// The activity entry of an export or import (`activity_id`: the UI's).
fn transfer_activity(
    app: &AppHandle,
    kind: crate::activity::Kind,
    activity_id: Option<String>,
) -> Option<String> {
    crate::activity::claim(
        &app.state::<Core>(),
        activity_id,
        crate::activity::New {
            kind,
            source: crate::activity::Source::Library,
            ..Default::default()
        },
    )
}

/// Ends the transfer's entry: cancelled (also an import that stopped), failed or done.
fn transfer_end(app: &AppHandle, act: Option<&str>, res: Result<bool, &String>) {
    use crate::activity::{self, State};
    let core = app.state::<Core>();
    match res {
        Ok(false) => activity::finish(&core, act, State::Done, None, &[]),
        Ok(true) => activity::finish(&core, act, State::Cancelled, None, &[]),
        Err(e) if e == CANCELLED => activity::finish(&core, act, State::Cancelled, None, &[]),
        Err(e) => activity::finish(&core, act, State::Failed, Some(e), &[]),
    }
}

#[tauri::command]
pub async fn data_export_estimate(app: AppHandle) -> Result<Estimate, String> {
    estimate(&app.state::<Core>()).await
}

#[tauri::command]
pub async fn data_export(
    app: AppHandle,
    options: ExportOptions,
    activity_id: Option<String>,
) -> Result<ExportResult, String> {
    let act = transfer_activity(&app, crate::activity::Kind::Export, activity_id);
    crate::activity::step(
        &app.state::<Core>(),
        act.as_deref(),
        crate::activity::Step::new("export"),
    );
    let res = async {
        let run = Running::start()?;
        let day = &crate::mcp_tools::iso(crate::templates::now_ms())[..10];
        let dest = crate::templates::export_path(&app, &format!("ecru-export-{day}"), "ecru")?;
        let ctl = ctl(&app, run.0.clone(), act.clone());
        export(&app.state::<Core>(), &options, &dest, &ctl).await
    }
    .await;
    transfer_end(&app, act.as_deref(), res.as_ref().map(|_| false));
    res
}

#[tauri::command]
pub fn data_export_reveal(app: AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let p = Path::new(&path);
    if p.extension().and_then(|e| e.to_str()) != Some("ecru") || !p.is_file() {
        return Err("not an Ecru export".into());
    }
    app.opener()
        .reveal_item_in_dir(p)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn data_transfer_cancel() {
    if let Some(f) = RUNNING.lock().unwrap().as_ref() {
        f.store(true, Ordering::Relaxed);
    }
}

struct Upload {
    path: PathBuf,
    size: u64,
    written: u64,
    file: File,
}

static UPLOADS: Mutex<Option<HashMap<String, Upload>>> = Mutex::new(None);

fn imports_dir(core: &Core) -> PathBuf {
    core.data.join("imports")
}

pub(crate) fn upload_path(core: &Core, token: &str) -> Result<PathBuf, String> {
    if token.is_empty() || !token.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Err("unknown import".into());
    }
    let p = imports_dir(core).join(format!("{token}.ecru"));
    p.is_file()
        .then_some(p)
        .ok_or_else(|| "unknown import".into())
}

/// The picked file arrives in chunks (a WebView file has no path, and a multi-GB file must not sit
/// in memory). Earlier leftovers in `imports/` are removed.
#[tauri::command]
pub fn data_import_begin(app: AppHandle, size: u64) -> Result<String, String> {
    let core = app.state::<Core>();
    let dir = imports_dir(&core);
    let mut map = UPLOADS.lock().unwrap();
    let map = map.get_or_insert_with(HashMap::new);
    if map.is_empty() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let token = uuid::Uuid::new_v4().to_string();
    let path = dir.join(format!("{token}.ecru.part"));
    let file = File::create(&path).map_err(|e| e.to_string())?;
    map.insert(
        token.clone(),
        Upload {
            path,
            size,
            written: 0,
            file,
        },
    );
    Ok(token)
}

#[tauri::command]
pub fn data_import_chunk(request: tauri::ipc::Request<'_>) -> Result<u64, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the file bytes".into());
    };
    let token = request
        .headers()
        .get("x-import")
        .and_then(|v| v.to_str().ok())
        .ok_or("missing import token")?;
    let mut map = UPLOADS.lock().unwrap();
    let map = map.get_or_insert_with(HashMap::new);
    let up = map.get_mut(token).ok_or("unknown import")?;
    if up.written + bytes.len() as u64 > up.size {
        let up = map.remove(token);
        if let Some(up) = up {
            let _ = std::fs::remove_file(up.path);
        }
        return Err("the file is larger than announced".into());
    }
    up.file.write_all(bytes).map_err(|e| e.to_string())?;
    up.written += bytes.len() as u64;
    Ok(up.written)
}

#[tauri::command]
pub fn data_import_finish(token: String) -> Result<(), String> {
    let up = UPLOADS
        .lock()
        .unwrap()
        .get_or_insert_with(HashMap::new)
        .remove(&token)
        .ok_or("unknown import")?;
    drop(up.file);
    if up.written != up.size {
        let _ = std::fs::remove_file(&up.path);
        return Err("the file did not arrive completely".into());
    }
    std::fs::rename(&up.path, up.path.with_extension("")).map_err(|e| e.to_string())
}

/// Drops an upload (finished or not).
#[tauri::command]
pub fn data_import_discard(app: AppHandle, token: String) {
    if let Some(up) = UPLOADS
        .lock()
        .unwrap()
        .get_or_insert_with(HashMap::new)
        .remove(&token)
    {
        drop(up.file);
        let _ = std::fs::remove_file(up.path);
    }
    if let Ok(p) = upload_path(&app.state::<Core>(), &token) {
        let _ = std::fs::remove_file(p);
    }
}

#[tauri::command]
pub async fn data_import_analyze(app: AppHandle, token: String) -> Result<Plan, String> {
    let core = app.state::<Core>();
    analyze(&core, &upload_path(&core, &token)?).await
}

#[tauri::command]
pub async fn data_import_apply(
    app: AppHandle,
    token: String,
    settings: bool,
    activity_id: Option<String>,
) -> Result<Summary, String> {
    let act = transfer_activity(&app, crate::activity::Kind::Import, activity_id);
    crate::activity::step(
        &app.state::<Core>(),
        act.as_deref(),
        crate::activity::Step::new("import"),
    );
    let res = async {
        let run = Running::start()?;
        let core = app.state::<Core>();
        let path = upload_path(&core, &token)?;
        let ctl = ctl(&app, run.0.clone(), act.clone());
        let res = apply(&core, &path, settings, &ctl).await;
        if res.as_ref().is_ok_and(|s| !s.cancelled) {
            let _ = std::fs::remove_file(&path);
        }
        res
    }
    .await;
    transfer_end(&app, act.as_deref(), res.as_ref().map(|s| s.cancelled));
    res
}

#[tauri::command]
pub fn data_backups_list(app: AppHandle) -> Vec<Backup> {
    backups(&app.state::<Core>().data)
}

/// Marks the backup for restore and restarts Ecru, which restores it before opening anything.
#[tauri::command]
pub fn data_backup_restore(app: AppHandle, name: String) -> Result<(), String> {
    schedule_restore(&app.state::<Core>().data, &name)?;
    log::warn!("restoring backup {name}; restarting");
    app.restart();
}

#[tauri::command]
pub fn data_backup_delete(app: AppHandle, name: String) -> Result<(), String> {
    delete_backup(&app.state::<Core>().data, &name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set(v: &[&str]) -> HashSet<String> {
        v.iter().map(|x| x.to_lowercase()).collect()
    }

    #[test]
    fn free_names_count_up_case_insensitively() {
        assert_eq!(free_name("Mara", &set(&[])), "Mara");
        assert_eq!(free_name("Mara", &set(&["mara"])), "Mara (2)");
        assert_eq!(free_name("Mara", &set(&["MARA", "mara (2)"])), "Mara (3)");
        let snips: HashSet<String> = ["foo", "foo_2"].iter().map(|s| s.to_string()).collect();
        assert_eq!(free_snippet("foo", &snips), "foo_3");
        assert_eq!(free_snippet("Foo", &snips), "Foo");
        assert!(is_variant("Mara (3)", "mara", false));
        assert!(!is_variant("Mara (x)", "Mara", false));
        assert!(is_variant("foo_12", "foo", true));
        assert!(!is_variant("foo_bar", "foo", true));
    }

    #[test]
    fn placeholders_follow_renames() {
        let map = HashMap::from([("Mara".to_string(), "Mara (2)".to_string())]);
        assert_eq!(
            rewrite(
                "{{ref:Mara}} and {{ref:Mara.description}}, {{ref:Marad}}",
                "ref",
                &map
            )
            .as_deref(),
            Some("{{ref:Mara (2)}} and {{ref:Mara (2).description}}, {{ref:Marad}}")
        );
        assert_eq!(rewrite("{{snippet:Mara}}", "ref", &map), None);
        assert_eq!(rewrite("{{ref:Mara", "ref", &map), None);
        let snips = HashMap::from([("foo".to_string(), "foo_2".to_string())]);
        let mut row = Row::new();
        row.insert(
            "steps".into(),
            json!(
                json!([{ "input": { "prompt": "{{snippet:foo}} {{ref:Mara.description}}" } }])
                    .to_string()
            ),
        );
        let names = Names {
            refs: map,
            snippets: snips,
            ..Default::default()
        };
        rewrite_column(&mut row, "steps", &names);
        let v: Value = serde_json::from_str(row["steps"].as_str().unwrap()).unwrap();
        assert_eq!(
            v[0]["input"]["prompt"],
            "{{snippet:foo_2}} {{ref:Mara (2).description}}"
        );
    }

    fn ch(id: &str, name: &str, at: &str) -> CharRow {
        CharRow {
            id: id.into(),
            name: name.into(),
            ref_name: name.into(),
            updated_at: at.into(),
        }
    }

    #[test]
    fn characters_newer_wins_and_collisions_rename() {
        let local = [ch("a", "Mara", "2026-01-02"), ch("b", "Lin", "2026-01-02")];
        let import = [
            ch("a", "Mara", "2026-01-01"),
            ch("b", "Lin Wei", "2026-01-03"),
            ch("c", "mara", "2026-01-01"),
            ch("d", "Ref Only", "2026-01-01"),
        ];
        let plan = plan_characters(&import, &local, &["Ref Only".into()]);
        let got: Vec<(&str, Act, &str)> = plan
            .iter()
            .map(|p| (p.id.as_str(), p.act, p.name.as_str()))
            .collect();
        assert_eq!(
            got,
            [
                ("a", Act::Present, "Mara"),
                ("b", Act::Updated, "Lin Wei"),
                ("c", Act::Renamed, "mara (2)"),
                ("d", Act::Renamed, "Ref Only (2)"),
            ]
        );
        assert_eq!(plan[1].local_ref.as_deref(), Some("Lin"));
        assert_eq!(plan[2].ref_name, "mara (2)");
    }

    #[test]
    fn named_records_match_by_content_and_earlier_variants() {
        let local = vec![
            ("foo".to_string(), "local text".to_string()),
            ("foo_2".to_string(), "their text".to_string()),
            ("bar".to_string(), "same".to_string()),
        ];
        let import = vec![
            ("foo".to_string(), "their text".to_string()),
            ("bar".to_string(), "same".to_string()),
            ("bar".to_string(), "other".to_string()),
            ("new".to_string(), "x".to_string()),
        ];
        let mut taken: HashSet<String> = local.iter().map(|(n, _)| n.clone()).collect();
        let got: Vec<(String, Act)> = plan_named(&import, &local, &mut taken, true)
            .into_iter()
            .map(|p| (p.to, p.act))
            .collect();
        assert_eq!(
            got,
            [
                ("foo_2".into(), Act::Present),
                ("bar".into(), Act::Present),
                ("bar_2".into(), Act::Renamed),
                ("new".into(), Act::New),
            ]
        );
    }

    #[test]
    fn newer_compares_text_and_milliseconds() {
        assert!(newer(
            &json!("2026-02-01T00:00:00Z"),
            &json!("2026-01-31T23:59:59Z")
        ));
        assert!(!newer(&json!("2026-01-01"), &json!("2026-01-01")));
        assert!(newer(&json!(1001), &json!(1000)));
        assert!(!newer(&json!(999), &json!(1000)));
        assert!(newer(&json!(1), &Value::Null));
    }

    #[test]
    fn parents_come_before_children() {
        let a = |id: &str, job: Option<&str>, at: i64| AssetEntry {
            id: id.into(),
            job_id: job.map(Into::into),
            created_at: at,
            ..Default::default()
        };
        // The child is older than its parent's file (clock skew, restored times): order still holds.
        let assets = vec![
            a("child", Some("j2"), 1),
            a("parent", Some("j1"), 5),
            a("upload", None, 3),
        ];
        let jobs = vec![
            json!({ "id": "j1", "inputs": [] }),
            json!({ "id": "j2", "inputs": [{ "asset_id": "parent" }, { "asset_id": "gone" }] }),
        ];
        let order: Vec<&str> = topo_order(&assets, &jobs)
            .into_iter()
            .map(|i| assets[i].id.as_str())
            .collect();
        assert_eq!(order, ["upload", "parent", "child"]);
    }

    fn manifest(format: u32, db: i64) -> Manifest {
        Manifest {
            format,
            app_version: "9.9.9".into(),
            db_version: db,
            router_version: None,
            created_at: 0,
            device: String::new(),
            counts: BTreeMap::new(),
            total_bytes: 0,
            options: ExportOptions::default(),
        }
    }

    #[test]
    fn newer_files_are_refused() {
        assert!(check_versions(&manifest(FORMAT, 20), 20).is_ok());
        assert!(check_versions(&manifest(FORMAT, 19), 20).is_ok());
        let e = check_versions(&manifest(FORMAT + 1, 20), 20).unwrap_err();
        assert!(e.starts_with("update:") && e.contains("9.9.9"));
        assert!(check_versions(&manifest(FORMAT, 21), 20).is_err());
    }

    #[test]
    fn existing_assets_keep_their_review() {
        let x = AssetEntry {
            tags: "a b".into(),
            description: "theirs".into(),
            status: "approved".into(),
            rating: Some(4),
            review_notes: "n".into(),
            ..Default::default()
        };
        let (p, r) = fill_existing(
            &json!({ "tags": "b c", "description": "", "status": "rejected", "rating": 2, "review_notes": "" }),
            &x,
        );
        assert_eq!(p, json!({ "tags": "b c a", "description": "theirs" }));
        assert_eq!(r, json!({ "notes": "n" }));
        let (p, r) = fill_existing(
            &json!({ "tags": "a b", "description": "mine", "status": "draft", "rating": null, "review_notes": "x" }),
            &x,
        );
        assert_eq!(p, json!({}));
        assert_eq!(r, json!({ "status": "approved", "rating": 4 }));
    }

    #[test]
    fn old_backups_are_pruned_except_a_pending_restore() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("backups");
        for i in 1..=8 {
            let b = dir.join(format!("import-{i}"));
            std::fs::create_dir_all(&b).unwrap();
            std::fs::write(b.join("app.db"), "x").unwrap();
        }
        std::fs::write(dir.join(RESTORE_MARKER), "import-2").unwrap();
        prune_backups(tmp.path(), 5);
        let left: Vec<String> = backups(tmp.path()).into_iter().map(|b| b.name).collect();
        assert_eq!(
            left,
            [
                "import-8", "import-7", "import-6", "import-5", "import-4", "import-2"
            ]
        );
    }

    #[test]
    fn rows_merge_newer_wins_and_keep_local() {
        let tmp = tempfile::tempdir().unwrap();
        let mut conn = db::open(&tmp.path().join("app.db")).unwrap();
        conn.execute(
            "INSERT INTO chains (id, name, steps, updated_at) VALUES ('c1', 'old', '[]', '2026-01-01'), ('c2', 'mine', '[]', '2026-03-01')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO prompt_overrides (id, prompt_id, text) VALUES ('p1', 'enhance', 'local')",
            [],
        )
        .unwrap();
        let row = |v: Value| v.as_object().unwrap().clone();
        let mut app = AppData::new();
        app.insert(
            "chains".into(),
            vec![
                row(json!({ "id": "c1", "name": "new", "steps": "[{\"p\":\"{{ref:Mara}}\"}]", "created_at": "x", "updated_at": "2026-02-01" })),
                row(json!({ "id": "c2", "name": "theirs", "steps": "[]", "created_at": "x", "updated_at": "2026-02-01" })),
                row(json!({ "id": "c3", "name": "extra", "steps": "[]", "created_at": "x", "updated_at": "2026-02-01", "unknown_col": 1 })),
            ],
        );
        app.insert(
            "prompt_overrides".into(),
            vec![
                row(json!({ "id": "p2", "prompt_id": "enhance", "text": "theirs", "updated_at": "2027" })),
                row(json!({ "id": "p3", "prompt_id": "describe", "text": "theirs", "updated_at": "2027" })),
            ],
        );
        app.insert(
            "settings".into(),
            vec![row(
                json!({ "id": "s1", "key": "k", "value": "v", "updated_at": "2027" }),
            )],
        );
        let path = tmp.path().join("x.ecru");
        {
            let mut zip = zip::ZipWriter::new(File::create(&path).unwrap());
            let o = zip::write::SimpleFileOptions::default();
            zip.start_file("manifest.json", o).unwrap();
            zip.write_all(&serde_json::to_vec(&manifest(FORMAT, 1)).unwrap())
                .unwrap();
            zip.start_file("app.json", o).unwrap();
            zip.write_all(&serde_json::to_vec(&app).unwrap()).unwrap();
            zip.start_file("router.json", o).unwrap();
            zip.write_all(&serde_json::to_vec(&RouterData::default()).unwrap())
                .unwrap();
            zip.finish().unwrap();
        }
        let a = open_archive(&path).unwrap();
        let names = Names {
            refs: HashMap::from([("Mara".into(), "Mara (2)".into())]),
            ..Default::default()
        };
        let (ops, kinds, _) = plan_rows(&conn, &a, &names, false, tmp.path()).unwrap();
        assert_eq!(
            kinds["chains"],
            KindCount {
                new: 1,
                present: 1,
                updated: 1,
                renamed: 0
            }
        );
        assert_eq!(kinds["prompts"].new, 1);
        assert!(!kinds.contains_key("settings"), "settings only on request");
        apply_rows(&mut conn, &ops, &names).unwrap();
        let get = |sql: &str| -> String { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(get("SELECT name FROM chains WHERE id = 'c1'"), "new");
        assert_eq!(
            get("SELECT steps FROM chains WHERE id = 'c1'"),
            "[{\"p\":\"{{ref:Mara (2)}}\"}]"
        );
        assert_eq!(get("SELECT name FROM chains WHERE id = 'c2'"), "mine");
        assert_eq!(get("SELECT name FROM chains WHERE id = 'c3'"), "extra");
        assert_eq!(
            get("SELECT text FROM prompt_overrides WHERE prompt_id = 'enhance'"),
            "local"
        );
        assert_eq!(
            get("SELECT text FROM prompt_overrides WHERE prompt_id = 'describe'"),
            "theirs"
        );
        let (ops, kinds, _) = plan_rows(&conn, &a, &names, true, tmp.path()).unwrap();
        assert_eq!(kinds["settings"].new, 1);
        assert_eq!(
            ops.len(),
            1,
            "a second run changes nothing but the settings"
        );
    }
}
