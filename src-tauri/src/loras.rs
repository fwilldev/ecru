//! LoRA library (app.db `loras`) and how a job gets each LoRA in the form its provider accepts.
//!
//! The Composer puts `{{lora:<id>}}` where the model's LoRA item wants the weights (filled through the
//! catalog's `itemShape`/`template`); before preflight, quote and submit the core replaces each one:
//! a URL source passes through, a provider reference is used at its own provider, and a local file is
//! uploaded through the router's `[upload]` for providers that declare `lora.upload` in provider.yaml.
//! Upload references expire (SpicyAPI: one day), so they are cached in `lora_uploads` and uploaded
//! again once less than `MARGIN_SECS` is left.

use std::{
    collections::HashMap,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};

use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::{Core, db, jobs::router, library::encode};

/// SpicyAPI's limit for `.safetensors` uploads; no provider we know takes more.
pub const MAX_BYTES: u64 = 2 << 30;
/// A cached upload with less time left than this (or a quarter of its lifetime) is uploaded again;
/// a job may queue for a while before the provider reads the file.
pub const MARGIN_SECS: i64 = 3600;
/// Upload validity when provider.yaml does not say (SpicyAPI: one day).
const DEFAULT_TTL_SECS: i64 = 86_400;
/// Router library tag of imported LoRA files; the Library and timeline skip such assets.
pub const ROUTER_TAG: &str = "ecru-lora";
/// Larger `.safetensors` headers do not exist in practice; protects against garbage files.
const HEADER_MAX: u64 = 100 << 20;

pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or_default()
}

/// Ids of whole-string `{{lora:<id>}}` values anywhere in `input`, in order, without duplicates.
pub fn placeholders(input: &Value) -> Vec<String> {
    fn walk(v: &Value, out: &mut Vec<String>) {
        match v {
            Value::String(s) => {
                if let Some(id) = s.strip_prefix("{{lora:").and_then(|r| r.strip_suffix("}}"))
                    && !out.iter().any(|x| x == id)
                {
                    out.push(id.to_owned());
                }
            }
            Value::Array(l) => l.iter().for_each(|x| walk(x, out)),
            Value::Object(m) => m.values().for_each(|x| walk(x, out)),
            _ => {}
        }
    }
    let mut out = Vec::new();
    walk(input, &mut out);
    out
}

/// Replaces whole-string `{{lora:<id>}}` values with `refs[id]`; returns how many were replaced.
pub fn substitute(v: &mut Value, refs: &HashMap<String, String>) -> usize {
    match v {
        Value::String(s) => {
            let id = s.strip_prefix("{{lora:").and_then(|r| r.strip_suffix("}}"));
            match id.and_then(|id| refs.get(id)) {
                Some(r) => {
                    *s = r.clone();
                    1
                }
                None => 0,
            }
        }
        Value::Array(l) => l.iter_mut().map(|x| substitute(x, refs)).sum(),
        Value::Object(m) => m.values_mut().map(|x| substitute(x, refs)).sum(),
        _ => 0,
    }
}

/// Download links people paste: Hugging Face `blob/` pages become `resolve/` file links. Refuses
/// anything but https and pages that are not files (a Civitai model page instead of its download).
pub fn normalize_url(raw: &str) -> Result<String, String> {
    let url = raw.trim();
    let Some(rest) = url.strip_prefix("https://") else {
        return Err("use an https:// link to the .safetensors file".into());
    };
    let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
    let host = host.to_ascii_lowercase();
    if host.is_empty() || host.contains('@') {
        return Err("this is not a valid link".into());
    }
    if host == "huggingface.co" || host == "www.huggingface.co" {
        if let Some((repo, file)) = path.split_once("/blob/") {
            return Ok(format!("https://huggingface.co/{repo}/resolve/{file}"));
        }
        if !path.contains("/resolve/") {
            return Err(
                "use the file's download link (…/resolve/main/<file>.safetensors), not the model page"
                    .into(),
            );
        }
    }
    if (host == "civitai.com" || host == "www.civitai.com") && !path.starts_with("api/download/") {
        return Err(
            "use Civitai's download link (https://civitai.com/api/download/models/<version id>), not the model page"
                .into(),
        );
    }
    Ok(url.to_owned())
}

/// File size from a HEAD answer: `content-length` of a direct answer, Hugging Face's `x-linked-size` on
/// its redirect.
pub fn link_size(redirect: bool, h: &reqwest::header::HeaderMap) -> Option<u64> {
    let num = |k: &str| {
        h.get(k)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|n| *n > 0)
    };
    num("x-linked-size").or_else(|| (!redirect).then(|| num("content-length")).flatten())
}

/// A name for a LoRA added from a link: the file name without extension.
pub fn name_from_url(url: &str) -> String {
    let path = url.split(['?', '#']).next().unwrap_or(url);
    let file = path.rsplit('/').next().unwrap_or(path);
    let stem = file.strip_suffix(".safetensors").unwrap_or(file);
    let decoded = crate::library::decode(stem);
    if decoded.is_empty() {
        "LoRA".into()
    } else {
        decoded
    }
}

/// Checks a local file before it enters the library: the name ends in `.safetensors`, the size fits,
/// and the bytes start like a safetensors file (u64 header length, then a JSON object).
pub fn check_safetensors(name: &str, size: u64, head: &[u8]) -> Result<(), String> {
    if !name.to_ascii_lowercase().ends_with(".safetensors") {
        return Err(
            "pick the LoRA weights file itself (.safetensors, not .ckpt, .pt or .zip)".into(),
        );
    }
    if size > MAX_BYTES {
        return Err(format!("the file is larger than {} GB", MAX_BYTES >> 30));
    }
    let Some(len) = head
        .get(..8)
        .map(|b| u64::from_le_bytes(b.try_into().unwrap()))
    else {
        return Err("the file is too short to be a .safetensors file".into());
    };
    if !(2..=HEADER_MAX).contains(&len) || 8 + len > size || head.get(8) != Some(&b'{') {
        return Err("the file is not a complete .safetensors file".into());
    }
    Ok(())
}

/// Expiry to store after an upload: the router caches its own uploads, so it may hand back the same
/// reference again; that one keeps its first expiry instead of getting a fresh lifetime.
pub fn next_expiry(prev: Option<(&str, i64)>, got: &str, now: i64, ttl: i64) -> i64 {
    match prev {
        Some((r, exp)) if r == got => exp,
        _ => now + ttl,
    }
}

/// How a provider takes local and linked LoRAs (provider.yaml `lora`).
#[derive(Debug, Clone, PartialEq)]
pub enum Mode {
    /// Links only.
    Links,
    /// Local files go through the router's `[upload]`; the reference lives this many seconds.
    Upload(i64),
    /// File names on the provider's own server (ComfyUI): copied into `dir` when configured,
    /// otherwise matched by file name against `files` (the server's list).
    ServerFiles {
        dir: Option<PathBuf>,
        files: Vec<String>,
    },
}

/// What resolving needs: the router, app.db and each provider's LoRA mode. A struct so the e2e test
/// can run it without `Core`.
pub type Policy<'a> = Box<dyn Fn(&str) -> Result<Mode, String> + Send + Sync + 'a>;

pub struct Ctx<'a> {
    pub http: &'a reqwest::Client,
    pub base: String,
    pub db: &'a Mutex<rusqlite::Connection>,
    pub policy: Policy<'a>,
    /// Re-reads the ComfyUI LoRA list after a copy; none in tests without a server.
    pub comfy: Option<&'a Core>,
}

impl Ctx<'_> {
    async fn router(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Value, String> {
        crate::jobs::router_at(self.http, &self.base, method, path, body).await
    }
}

pub fn ctx(core: &Core) -> Result<Ctx<'_>, String> {
    Ok(Ctx {
        http: &core.http,
        base: core
            .sidecar
            .base_url()
            .ok_or("router:the router is not running")?,
        db: &core.db,
        policy: Box::new(|provider| {
            let pkg = core.package(provider)?;
            let Some(l) = pkg.manifest.as_ref().and_then(|m| m.lora.as_ref()) else {
                return Ok(Mode::Links);
            };
            if l.files.as_deref() == Some("server") {
                let files = crate::comfyui::conn(core, &pkg)?
                    .and_then(|c| core.comfy_info.get(provider, &c.url))
                    .map(|info| crate::comfyui::lora_files(&info))
                    .unwrap_or_default();
                let dir = crate::comfyui::loras_dir(core, provider);
                if let Some(d) = &dir {
                    crate::comfyui::check_loras_dir(d, &core.data)
                        .map_err(|e| format!("lora:{e}"))?;
                }
                return Ok(Mode::ServerFiles { dir, files });
            }
            Ok(if l.upload {
                Mode::Upload(l.upload_ttl_secs.map_or(DEFAULT_TTL_SECS, |s| s as i64))
            } else {
                Mode::Links
            })
        }),
        comfy: Some(core),
    })
}

/// One upload per (LoRA, provider) at a time. Preflight and submit may resolve while a large file is
/// still going up; each extra upload would hold another SpicyAPI ticket (at most 1 GiB pending).
static FLIGHTS: LazyLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> =
    LazyLock::new(Default::default);

/// Runs `f` once at a time per `key`; later callers wait and then find the first one's result cached.
pub async fn single_flight<T>(key: String, f: impl Future<Output = T>) -> T {
    let lock = FLIGHTS.lock().unwrap().entry(key).or_default().clone();
    let _held = lock.lock().await;
    f.await
}

/// A cached upload reference with enough lifetime left.
fn fresh(prev: &Option<(String, i64)>, t: i64, ttl: i64) -> Option<String> {
    prev.as_ref()
        .filter(|(_, exp)| *exp > t + MARGIN_SECS.min(ttl / 4))
        .map(|(r, _)| r.clone())
}

/// The activity a resolve reports its LoRA steps to.
type Act<'a> = Option<(&'a Core, &'a str)>;

async fn upload(
    cx: &Ctx<'_>,
    l: &db::Lora,
    provider: &str,
    ttl: i64,
    act: Act<'_>,
) -> Result<String, String> {
    single_flight(
        format!("{}\n{provider}", l.id),
        upload_once(cx, l, provider, ttl, act),
    )
    .await
}

/// Imports the file into the router library (once) and uploads it to `provider` through the router.
async fn upload_once(
    cx: &Ctx<'_>,
    l: &db::Lora,
    provider: &str,
    ttl: i64,
    act: Act<'_>,
) -> Result<String, String> {
    let prev = db::upload_of(&cx.db.lock().unwrap(), &l.id, provider).map_err(|e| e.to_string())?;
    let t = now();
    if let Some(r) = fresh(&prev, t, ttl) {
        return Ok(r);
    }
    // The router uploads in one request, so there is no byte progress to show.
    if let Some((core, id)) = act {
        let mb = (l.file_size.unwrap_or(0) as f64 / 1e6 * 10.0).round() / 10.0;
        crate::activity::step(
            core,
            Some(id),
            crate::activity::Step::new("loraUpload").with(json!({ "name": l.name, "mb": mb })),
        );
    }
    let mut asset = db::lora(&cx.db.lock().unwrap(), &l.id)
        .map_err(|e| e.to_string())?
        .and_then(|x| x.router_asset_id);
    for attempt in 0..2 {
        let id = match asset.clone() {
            Some(a) => a,
            None => {
                let path = l.file_path.as_deref().ok_or("the LoRA has no file")?;
                let v = cx
                    .router(
                        reqwest::Method::POST,
                        "/v1/assets",
                        Some(&json!({ "path": path, "tags": ROUTER_TAG, "prompt": l.name })),
                    )
                    .await?;
                let a = v["id"]
                    .as_str()
                    .or(v["asset"]["id"].as_str())
                    .ok_or("router:no asset id")?
                    .to_owned();
                db::set_lora_router_asset(&cx.db.lock().unwrap(), &l.id, &a)
                    .map_err(|e| e.to_string())?;
                a
            }
        };
        let up = cx
            .router(
                reqwest::Method::POST,
                &format!("/v1/assets/{}/upload", encode(&id)),
                Some(&json!({ "provider": provider })),
            )
            .await;
        match up {
            // The router home was reset (or the asset deleted): import the file again once.
            Err(e) if attempt == 0 && e.contains("HTTP 404") => asset = None,
            Err(e) => return Err(e),
            Ok(v) => {
                let r = v["reference"]
                    .as_str()
                    .ok_or("upload returned no reference")?
                    .to_owned();
                let exp = next_expiry(prev.as_ref().map(|(a, b)| (a.as_str(), *b)), &r, t, ttl);
                db::put_upload(&cx.db.lock().unwrap(), &l.id, provider, &r, exp)
                    .map_err(|e| e.to_string())?;
                return Ok(r);
            }
        }
    }
    Err("upload failed".into())
}

/// What `provider` gets for one LoRA; `None` when `upload` is off and a local file is not uploaded yet.
async fn reference(
    cx: &Ctx<'_>,
    l: &db::Lora,
    provider: &str,
    upload: bool,
    act: Act<'_>,
) -> Result<Option<String>, String> {
    match l.source_kind.as_str() {
        "providerRef" => match (&l.provider, &l.provider_ref) {
            (Some(p), Some(r)) if p == provider => Ok(Some(r.clone())),
            (Some(p), _) => Err(format!(
                "lora:{} is stored at {p}; this model runs on {provider}",
                l.name
            )),
            _ => Err(format!("lora:{} has no provider reference", l.name)),
        },
        kind => match ((cx.policy)(provider)?, &l.url) {
            (Mode::ServerFiles { dir, files }, _) => match (server_file(l, &dir, &files)?, dir) {
                ((name, true), Some(dir)) if upload && let Some(core) = cx.comfy => {
                    crate::comfyui::listed_copy(core, provider, &name, &dir)
                        .await
                        .map(Some)
                }
                ((name, _), _) => Ok(Some(name)),
            },
            (Mode::Upload(ttl), _) if kind == "localFile" && upload => {
                self::upload(cx, l, provider, ttl, act).await.map(Some)
            }
            (Mode::Upload(ttl), _) if kind == "localFile" => {
                let prev = db::upload_of(&cx.db.lock().unwrap(), &l.id, provider)
                    .map_err(|e| e.to_string())?;
                Ok(fresh(&prev, now(), ttl))
            }
            (_, Some(url)) => Ok(Some(url.clone())),
            (_, None) if kind == "localFile" => Err(format!(
                "lora:{provider} takes LoRAs only as links; add a download URL for {}",
                l.name
            )),
            (_, None) => Err(format!("lora:{} has no URL", l.name)),
        },
    }
}

/// A library LoRA as a file name on a ComfyUI server: already there under its file name, else
/// copied into the configured LoRA folder (local files only; `true`), else a hint where to put it.
pub fn server_file(
    l: &db::Lora,
    dir: &Option<PathBuf>,
    files: &[String],
) -> Result<(String, bool), String> {
    let file = l
        .file_name
        .clone()
        .or_else(|| {
            l.url
                .as_deref()
                .map(|u| format!("{}.safetensors", name_from_url(u)))
        })
        .unwrap_or_else(|| format!("{}.safetensors", l.name));
    if let Some(found) = crate::comfyui::match_lora(files, &file) {
        return Ok((found, false));
    }
    match (dir, &l.file_path) {
        (Some(dir), Some(src)) => crate::comfyui::copy_lora(
            dir,
            Path::new(src),
            &crate::comfyui::copy_name(&l.id, &file),
        )
        .map(|name| (name, true))
        .map_err(|e| format!("lora:{e}")),
        _ => Err(format!(
            "lora:{} is not on the ComfyUI server; put {file} into ComfyUI/models/loras{}",
            l.name,
            if l.file_path.is_some() {
                " or set the LoRA folder in Settings › Local"
            } else {
                ""
            }
        )),
    }
}

/// Replaces every `{{lora:<id>}}` in `input` with what `provider` accepts.
#[cfg(test)]
pub async fn resolve_with(cx: &Ctx<'_>, provider: &str, input: &mut Value) -> Result<(), String> {
    resolve_inner(cx, provider, input, true, None).await
}

async fn resolve_inner(
    cx: &Ctx<'_>,
    provider: &str,
    input: &mut Value,
    upload: bool,
    act: Act<'_>,
) -> Result<(), String> {
    let ids = placeholders(input);
    if ids.is_empty() {
        return Ok(());
    }
    let mut refs = HashMap::new();
    for id in ids {
        let l = db::lora(&cx.db.lock().unwrap(), &id)
            .map_err(|e| e.to_string())?
            .ok_or("lora:a LoRA of this job is no longer in the library")?;
        if let Some((core, id)) = act {
            crate::activity::next(
                core,
                Some(id),
                crate::activity::Step::new("loraResolve").with(json!({ "name": l.name })),
            );
        }
        if let Some(r) = reference(cx, &l, provider, upload, act).await? {
            refs.insert(id, r);
        }
    }
    substitute(input, &refs);
    Ok(())
}

/// `act`: the activity that shows a `loraResolve` step per LoRA and `loraUpload` when one goes up.
pub async fn resolve(
    core: &Core,
    provider: &str,
    input: &mut Value,
    act: Option<&str>,
) -> Result<(), String> {
    if placeholders(input).is_empty() {
        return Ok(());
    }
    resolve_inner(&ctx(core)?, provider, input, true, act.map(|a| (core, a))).await
}

/// Like `resolve`, for a price quote: never uploads. A local LoRA without a valid cached upload is
/// left out, since LoRAs do not change the price (SpicyAPI: same quote with 0, 1 or 3 LoRAs); it goes
/// up when the job is submitted.
pub async fn resolve_for_quote(
    core: &Core,
    provider: &str,
    input: &mut Value,
) -> Result<(), String> {
    if placeholders(input).is_empty() {
        return Ok(());
    }
    resolve_inner(&ctx(core)?, provider, input, false, None).await?;
    drop_unresolved(input);
    Ok(())
}

/// Removes array items and object fields that still hold a `{{lora:…}}` placeholder.
pub fn drop_unresolved(v: &mut Value) {
    let open = |x: &Value| !placeholders(x).is_empty();
    match v {
        Value::Array(l) => {
            l.retain(|x| !open(x));
            l.iter_mut().for_each(drop_unresolved);
        }
        Value::Object(m) => {
            m.retain(|_, x| !(x.is_string() && open(x)));
            m.values_mut().for_each(drop_unresolved);
        }
        _ => {}
    }
}

/// Directory of copied LoRA files.
pub fn dir(core: &Core) -> PathBuf {
    core.data.join("loras")
}

#[tauri::command]
pub fn loras_list(app: AppHandle) -> Result<Vec<db::Lora>, String> {
    db::loras(&app.state::<Core>().db.lock().unwrap()).map_err(|e| e.to_string())
}

/// LoRA wizard drafts, newest first.
#[tauri::command]
pub fn lora_drafts_list(app: AppHandle) -> Result<Vec<db::LoraDraft>, String> {
    db::lora_drafts(&app.state::<Core>().db.lock().unwrap()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn lora_draft_save(app: AppHandle, character_id: String, data: String) -> Result<(), String> {
    let at = crate::templates::now_ms();
    db::put_lora_draft(
        &app.state::<Core>().db.lock().unwrap(),
        &character_id,
        &data,
        at,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn lora_draft_delete(app: AppHandle, character_id: String) -> Result<(), String> {
    db::drop_lora_draft(&app.state::<Core>().db.lock().unwrap(), &character_id)
        .map_err(|e| e.to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewLora {
    pub name: Option<String>,
    pub base_family: String,
    pub trigger_words: Vec<String>,
    pub default_scale: f64,
    #[serde(default)]
    pub notes: String,
    pub character_id: Option<String>,
}

fn entry(meta: &NewLora, kind: &str, name: String) -> db::Lora {
    db::Lora {
        id: String::new(),
        name,
        base_family: meta.base_family.trim().to_owned(),
        source_kind: kind.into(),
        url: None,
        file_name: None,
        file_path: None,
        file_size: None,
        router_asset_id: None,
        provider: None,
        provider_ref: None,
        trigger_words: clean_words(&meta.trigger_words),
        default_scale: meta.default_scale,
        preview_asset_id: None,
        notes: meta.notes.clone(),
        character_id: meta.character_id.clone(),
        created_at: String::new(),
        updated_at: String::new(),
    }
}

/// Trimmed, non-empty, without duplicates (case-insensitive), in order.
pub fn clean_words(words: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for w in words.iter().map(|w| w.trim()).filter(|w| !w.is_empty()) {
        if !out.iter().any(|x| x.eq_ignore_ascii_case(w)) {
            out.push(w.to_owned());
        }
    }
    out
}

fn saved(core: &Core, l: &db::Lora) -> Result<db::Lora, String> {
    let conn = core.db.lock().unwrap();
    let id = db::insert_lora(&conn, l).map_err(|e| e.to_string())?;
    db::lora(&conn, &id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "LoRA vanished".into())
}

/// Adds a LoRA by link. A HEAD request (redirects followed, no key) catches private, missing and
/// oversized files early; when the host does not answer the link is kept anyway.
#[tauri::command]
pub async fn lora_add_url(app: AppHandle, url: String, meta: NewLora) -> Result<db::Lora, String> {
    let core = app.state::<Core>();
    let url = normalize_url(&url)?;
    // First hop only (no redirects, no key): Hugging Face answers 302 with the size in `x-linked-size`,
    // private files 401 right here; Civitai redirects to a short-lived signed URL.
    let head = core
        .provider_http
        .head(&url)
        .timeout(Duration::from_secs(15))
        .send()
        .await;
    let mut size = None;
    if let Ok(r) = head {
        match r.status().as_u16() {
            401 | 403 => {
                return Err(
                    "the link needs a login (private or gated file); use a public link or add the file"
                        .into(),
                );
            }
            404 | 410 => return Err("nothing found at this link".into()),
            _ => {}
        }
        size = link_size(r.status().is_redirection(), r.headers());
        if size.is_some_and(|n| n > MAX_BYTES) {
            return Err(format!("the file is larger than {} GB", MAX_BYTES >> 30));
        }
    }
    let name = meta
        .name
        .clone()
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| name_from_url(&url));
    let mut l = entry(&meta, "url", name.trim().to_owned());
    l.url = Some(url);
    l.file_size = size.map(|n| n as i64);
    saved(&core, &l)
}

/// A one-time token is replaced in every message that could leave the core (errors, events, logs).
pub fn redact(msg: &str, token: &str) -> String {
    let t = token.trim();
    if t.is_empty() {
        return msg.to_owned();
    }
    msg.replace(t, "[REDACTED]")
}

/// A pasted link may carry the token as `?token=…` (Civitai): it is moved out of the URL so it is
/// never stored with the LoRA; returns the clean URL and the token found.
pub fn split_token(url: &str) -> (String, Option<String>) {
    let Ok(mut u) = reqwest::Url::parse(url.trim()) else {
        return (url.trim().to_owned(), None);
    };
    let mut found = None;
    let kept: Vec<(String, String)> = u
        .query_pairs()
        .filter_map(|(k, v)| {
            if k.eq_ignore_ascii_case("token") {
                found = Some(v.into_owned());
                None
            } else {
                Some((k.into_owned(), v.into_owned()))
            }
        })
        .collect();
    if found.is_some() {
        if kept.is_empty() {
            u.set_query(None);
        } else {
            u.query_pairs_mut().clear().extend_pairs(kept);
        }
    }
    (u.to_string(), found)
}

/// Downloads a gated file with a one-time bearer token into `dest`. The token goes only to the
/// first host (and the same host after a redirect), never along to a CDN; nothing is logged.
pub async fn download_private(
    http: &reqwest::Client,
    url: &str,
    token: &str,
    dest: &Path,
) -> Result<u64, String> {
    let first = reqwest::Url::parse(url).map_err(|_| "this is not a valid link".to_string())?;
    let mut next = first.clone();
    for _ in 0..6 {
        let same_host = next.host_str() == first.host_str() && next.scheme() == "https"
            || next.host_str() == Some("127.0.0.1");
        let mut req = http.get(next.clone()).timeout(Duration::from_secs(3600));
        if same_host {
            req = req.bearer_auth(token);
        }
        let mut res = req
            .send()
            .await
            .map_err(|e| redact(&format!("download failed: {e}"), token))?;
        let status = res.status();
        if status.is_redirection() {
            let loc = res
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or("the server redirected without a target")?;
            next = next
                .join(loc)
                .map_err(|_| "the server redirected to an invalid link".to_string())?;
            continue;
        }
        match status.as_u16() {
            200..=299 => {}
            401 | 403 => return Err("the token was refused or has no access to this file".into()),
            404 | 410 => return Err("nothing found at this link".into()),
            n => return Err(format!("download failed (HTTP {n})")),
        }
        let mut file = std::fs::File::create(dest).map_err(|e| e.to_string())?;
        let mut written = 0u64;
        while let Some(chunk) = res
            .chunk()
            .await
            .map_err(|e| redact(&format!("download failed: {e}"), token))?
        {
            written += chunk.len() as u64;
            if written > MAX_BYTES {
                drop(file);
                let _ = std::fs::remove_file(dest);
                return Err(format!("the file is larger than {} GB", MAX_BYTES >> 30));
            }
            file.write_all(&chunk).map_err(|e| e.to_string())?;
        }
        return Ok(written);
    }
    Err("too many redirects".into())
}

/// provider.yaml `lora.import`: the provider fetches the private link itself with the token.
/// Returns the provider reference; error texts never contain the token or the key.
pub async fn provider_import(
    http: &reqwest::Client,
    manifest: &crate::providers::Manifest,
    key: &str,
    url: &str,
    token: &str,
) -> Result<String, String> {
    let imp = manifest
        .lora
        .as_ref()
        .and_then(|l| l.import.as_ref())
        .ok_or_else(|| format!("{} cannot import private links", manifest.name))?;
    let target = crate::catalog::allowed_url(manifest, &imp.url)?;
    let (name, value) = manifest.auth.header_for(key);
    let mut body = json!({ "url": url });
    if !token.is_empty() {
        body["token"] = json!(token);
    }
    let clean = |m: String| redact(&redact(&m, token), key);
    let res = http
        .post(target)
        .header(name, value)
        .json(&body)
        .timeout(Duration::from_secs(600))
        .send()
        .await
        .map_err(|e| clean(format!("import failed: {e}")))?;
    let status = res.status();
    let v: Value = res.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let msg = v["error"]["message"]
            .as_str()
            .or(v["error"].as_str())
            .or(v["message"].as_str())
            .or(v["detail"].as_str())
            .unwrap_or("the import was refused");
        return Err(clean(format!(
            "{}: {msg} (HTTP {})",
            manifest.name,
            status.as_u16()
        )));
    }
    v.pointer(&imp.result)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| clean(format!("{} returned no file reference", manifest.name)))
}

/// Adds a private or gated LoRA link with a one-time token: imported server-side by `provider` when
/// its package declares `lora.import`, else downloaded into Ecru's LoRA folder. The token is not
/// stored, logged or returned, and is removed from every error.
#[tauri::command]
pub async fn lora_add_private(
    app: AppHandle,
    url: String,
    token: String,
    provider: Option<String>,
    meta: NewLora,
) -> Result<db::Lora, String> {
    let (url, in_url) = split_token(&url);
    let token = match token.trim() {
        "" => in_url.unwrap_or_default(),
        t => t.to_owned(),
    };
    if token.is_empty() {
        return Err("enter the access token".into());
    }
    let core = app.state::<Core>();
    add_private(&core, &url, &token, provider.as_deref(), &meta)
        .await
        .map_err(|e| redact(&e, &token))
}

async fn add_private(
    core: &Core,
    url: &str,
    token: &str,
    provider: Option<&str>,
    meta: &NewLora,
) -> Result<db::Lora, String> {
    let name = meta
        .name
        .clone()
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| name_from_url(url));
    if let Some(p) = provider {
        let pkg = core.package(p)?;
        let manifest = pkg.manifest.as_ref().ok_or("invalid provider package")?;
        let key = core
            .key_for(&pkg)?
            .ok_or_else(|| format!("add a {} key first", manifest.name))?;
        let reference = provider_import(&core.provider_http, manifest, &key, url, token).await?;
        let mut l = entry(meta, "providerRef", name.trim().to_owned());
        l.provider = Some(p.to_owned());
        l.provider_ref = Some(reference);
        return saved(core, &l);
    }
    let url = normalize_url(url)?;
    let dir = dir(core);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut l = entry(meta, "localFile", name.trim().to_owned());
    l.id = uuid::Uuid::new_v4().to_string();
    let part = dir.join(format!("{}.part", l.id));
    let size = download_private(&core.provider_http, &url, token, &part).await?;
    let fail = |e: String| {
        let _ = std::fs::remove_file(&part);
        e
    };
    let mut head = vec![0u8; 9];
    std::fs::File::open(&part)
        .and_then(|mut f| f.read_exact(&mut head))
        .map_err(|_| fail("the download is not a .safetensors file".into()))?;
    let file_name = format!("{}.safetensors", name_from_url(&url));
    check_safetensors(&file_name, size, &head).map_err(fail)?;
    let path = part.with_file_name(format!("{}.safetensors", l.id));
    std::fs::rename(&part, &path).map_err(|e| fail(e.to_string()))?;
    l.file_name = Some(file_name);
    l.file_path = Some(path.to_string_lossy().into_owned());
    l.file_size = Some(size as i64);
    saved(core, &l).inspect_err(|_| {
        let _ = std::fs::remove_file(&path);
    })
}

/// Adds a LoRA that already lives at a provider (its id or URI there).
#[tauri::command]
pub fn lora_add_ref(
    app: AppHandle,
    provider: String,
    reference: String,
    meta: NewLora,
) -> Result<db::Lora, String> {
    let core = app.state::<Core>();
    core.package(&provider)?;
    let reference = reference.trim();
    if reference.is_empty() {
        return Err("enter the provider's id of the LoRA".into());
    }
    let name = meta
        .name
        .clone()
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| reference.to_owned());
    let mut l = entry(&meta, "providerRef", name.trim().to_owned());
    l.provider = Some(provider);
    l.provider_ref = Some(reference.to_owned());
    saved(&core, &l)
}

struct Upload {
    path: PathBuf,
    name: String,
    size: u64,
    written: u64,
    file: std::fs::File,
}

/// Local files arrive in chunks (a picked or dropped file has no path in the WebView, and one IPC
/// message per 2 GB file would sit in memory twice).
#[derive(Default)]
pub struct Imports(Mutex<HashMap<String, Upload>>);

#[tauri::command]
pub fn lora_import_begin(app: AppHandle, name: String, size: u64) -> Result<String, String> {
    let core = app.state::<Core>();
    if !name.to_ascii_lowercase().ends_with(".safetensors") {
        return Err(
            "pick the LoRA weights file itself (.safetensors, not .ckpt, .pt or .zip)".into(),
        );
    }
    if size > MAX_BYTES {
        return Err(format!("the file is larger than {} GB", MAX_BYTES >> 30));
    }
    let dir = dir(&core);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let token = uuid::Uuid::new_v4().to_string();
    let path = dir.join(format!("{token}.part"));
    let file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
    core.loras.0.lock().unwrap().insert(
        token.clone(),
        Upload {
            path,
            name,
            size,
            written: 0,
            file,
        },
    );
    Ok(token)
}

#[tauri::command]
pub fn lora_import_chunk(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<u64, String> {
    let core = app.state::<Core>();
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the file bytes".into());
    };
    let token = request
        .headers()
        .get("x-import")
        .and_then(|v| v.to_str().ok())
        .ok_or("missing import token")?;
    let mut map = core.loras.0.lock().unwrap();
    let up = map.get_mut(token).ok_or("unknown import")?;
    if up.written + bytes.len() as u64 > up.size {
        let path = up.path.clone();
        map.remove(token);
        let _ = std::fs::remove_file(path);
        return Err("the file is larger than announced".into());
    }
    up.file.write_all(bytes).map_err(|e| e.to_string())?;
    up.written += bytes.len() as u64;
    Ok(up.written)
}

/// Checks the finished file and adds the entry; the `.part` file becomes `<id>.safetensors`.
#[tauri::command]
pub fn lora_import_finish(
    app: AppHandle,
    token: String,
    meta: NewLora,
) -> Result<db::Lora, String> {
    let core = app.state::<Core>();
    let up = core
        .loras
        .0
        .lock()
        .unwrap()
        .remove(&token)
        .ok_or("unknown import")?;
    let fail = |e: String| {
        let _ = std::fs::remove_file(&up.path);
        e
    };
    drop(up.file);
    if up.written != up.size {
        return Err(fail("the file did not arrive completely".into()));
    }
    let mut head = vec![0u8; 9];
    std::fs::File::open(&up.path)
        .and_then(|mut f| f.read_exact(&mut head))
        .map_err(|e| fail(e.to_string()))?;
    check_safetensors(&up.name, up.size, &head).map_err(fail)?;
    let mut l = entry(
        &meta,
        "localFile",
        meta.name
            .clone()
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| up.name.trim_end_matches(".safetensors").to_owned()),
    );
    l.id = uuid::Uuid::new_v4().to_string();
    let path = up.path.with_file_name(format!("{}.safetensors", l.id));
    std::fs::rename(&up.path, &path).map_err(|e| fail(e.to_string()))?;
    l.file_name = Some(up.name.clone());
    l.file_path = Some(path.to_string_lossy().into_owned());
    l.file_size = Some(up.size as i64);
    saved(&core, &l).inspect_err(|_| {
        let _ = std::fs::remove_file(&path);
    })
}

#[tauri::command]
pub fn lora_import_cancel(app: AppHandle, token: String) {
    if let Some(up) = app.state::<Core>().loras.0.lock().unwrap().remove(&token) {
        drop(up.file);
        let _ = std::fs::remove_file(up.path);
    }
}

#[tauri::command]
pub fn lora_update(app: AppHandle, id: String, edit: db::LoraEdit) -> Result<db::Lora, String> {
    let core = app.state::<Core>();
    if edit.name.trim().is_empty() {
        return Err("a LoRA needs a name".into());
    }
    if !(edit.default_scale.is_finite() && (-4.0..=4.0).contains(&edit.default_scale)) {
        return Err("the default strength must be between -4 and 4".into());
    }
    let edit = db::LoraEdit {
        name: edit.name.trim().to_owned(),
        base_family: edit.base_family.trim().to_owned(),
        trigger_words: clean_words(&edit.trigger_words),
        ..edit
    };
    let conn = core.db.lock().unwrap();
    if db::update_lora(&conn, &id, &edit).map_err(|e| e.to_string())? == 0 {
        return Err("LoRA not found".into());
    }
    db::lora(&conn, &id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "LoRA not found".into())
}

/// Removes the entry, its copied file and the router's copy (the job history keeps the name).
#[tauri::command]
pub async fn lora_delete(app: AppHandle, id: String) -> Result<(), String> {
    let core = app.state::<Core>();
    let l = db::lora(&core.db.lock().unwrap(), &id).map_err(|e| e.to_string())?;
    let Some(l) = l else { return Ok(()) };
    if let Some(a) = &l.router_asset_id {
        let path = format!("/v1/assets/{}", encode(a));
        if let Err(e) = router(&core, reqwest::Method::DELETE, &path, None).await
            && !e.contains("HTTP 404")
        {
            log::warn!("LoRA {id}: router copy not deleted: {e}");
        }
    }
    db::delete_lora(&core.db.lock().unwrap(), &id).map_err(|e| e.to_string())?;
    if let Some(p) = l
        .file_path
        .as_deref()
        .filter(|p| inside(&dir(&core), Path::new(p)))
    {
        let _ = std::fs::remove_file(p);
    }
    Ok(())
}

fn inside(dir: &Path, p: &Path) -> bool {
    p.parent().is_some_and(|d| d == dir)
}

/// "Show in folder" for local files.
#[tauri::command]
pub fn lora_reveal(app: AppHandle, id: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let core = app.state::<Core>();
    let l = db::lora(&core.db.lock().unwrap(), &id)
        .map_err(|e| e.to_string())?
        .ok_or("LoRA not found")?;
    let path = l.file_path.ok_or("this LoRA has no local file")?;
    app.opener()
        .reveal_item_in_dir(path)
        .map_err(|e| e.to_string())
}

/// Jobs per LoRA id, for "Used in" on the LoRA page.
#[tauri::command]
pub fn lora_usage(app: AppHandle) -> Result<HashMap<String, Vec<String>>, String> {
    let core = app.state::<Core>();
    let by_job = db::job_loras(&core.db.lock().unwrap()).map_err(|e| e.to_string())?;
    let mut out: HashMap<String, Vec<String>> = HashMap::new();
    for (job, list) in by_job {
        for l in list {
            out.entry(l.lora_id).or_default().push(job.clone());
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_and_replaces_whole_placeholders_only() {
        let mut input = json!({
            "prompt": "mention {{lora:a}} in text",
            "loras": [{ "path": "{{lora:a}}", "scale": 0.8 }, { "path": "{{lora:b}}", "scale": 1 }],
            "other": [{ "path": "{{lora:a}}" }],
        });
        assert_eq!(placeholders(&input), vec!["a", "b"]);
        let refs = HashMap::from([("a".to_string(), "spicy://f/fil_1".to_string())]);
        assert_eq!(substitute(&mut input, &refs), 2);
        assert_eq!(input["loras"][0]["path"], "spicy://f/fil_1");
        assert_eq!(input["loras"][0]["scale"], 0.8, "numbers untouched");
        assert_eq!(input["loras"][1]["path"], "{{lora:b}}");
        assert_eq!(input["prompt"], "mention {{lora:a}} in text");
    }

    #[test]
    fn normalizes_download_links() {
        assert_eq!(
            normalize_url(" https://huggingface.co/strangerzonehf/Flux-Midjourney-Mix2-LoRA/blob/main/mjV6.safetensors ")
                .unwrap(),
            "https://huggingface.co/strangerzonehf/Flux-Midjourney-Mix2-LoRA/resolve/main/mjV6.safetensors"
        );
        let resolve = "https://huggingface.co/a/b/resolve/main/c.safetensors?download=true";
        assert_eq!(normalize_url(resolve).unwrap(), resolve);
        assert!(
            normalize_url("https://huggingface.co/a/b").is_err(),
            "model page"
        );
        assert!(normalize_url("http://example.com/x.safetensors").is_err());
        assert!(normalize_url("https://civitai.com/models/12345/foo").is_err());
        assert!(normalize_url("https://civitai.com/api/download/models/67890").is_ok());
        assert!(normalize_url("https://user@evil.example/x").is_err());
        assert_eq!(
            name_from_url("https://h/x/resolve/main/Film%20Grain_v2.safetensors?download=true"),
            "Film Grain_v2"
        );
        assert_eq!(
            name_from_url("https://civitai.com/api/download/models/67890"),
            "67890"
        );
    }

    fn header(json: &str) -> Vec<u8> {
        let mut b = (json.len() as u64).to_le_bytes().to_vec();
        b.extend_from_slice(json.as_bytes());
        b
    }

    #[test]
    fn checks_safetensors_files() {
        let h = header(r#"{"__metadata__":{}}"#);
        let size = h.len() as u64 + 1000;
        assert!(check_safetensors("film.safetensors", size, &h).is_ok());
        assert!(check_safetensors("FILM.SAFETENSORS", size, &h).is_ok());
        assert!(
            check_safetensors("film.ckpt", size, &h)
                .unwrap_err()
                .contains(".safetensors")
        );
        assert!(
            check_safetensors("film.safetensors", MAX_BYTES + 1, &h)
                .unwrap_err()
                .contains("GB")
        );
        assert!(
            check_safetensors("film.safetensors", 4, b"abcd").is_err(),
            "too short"
        );
        assert!(
            check_safetensors("film.safetensors", 10, &h).is_err(),
            "header longer than the file"
        );
        let mut zip = h.clone();
        zip[8] = b'P';
        assert!(
            check_safetensors("film.safetensors", size, &zip).is_err(),
            "not JSON"
        );
    }

    #[test]
    fn reuploads_only_when_the_router_hands_out_a_new_reference() {
        assert_eq!(next_expiry(None, "spicy://f/a", 1_000, 86_400), 87_400);
        assert_eq!(
            next_expiry(Some(("spicy://f/a", 5_000)), "spicy://f/a", 4_000, 86_400),
            5_000,
            "the router's cached upload keeps its first expiry"
        );
        assert_eq!(
            next_expiry(Some(("spicy://f/a", 5_000)), "spicy://f/b", 6_000, 86_400),
            92_400
        );
    }

    #[test]
    fn link_size_from_head_answers() {
        use reqwest::header::{HeaderMap, HeaderValue};
        let mut hf = HeaderMap::new();
        hf.insert("x-linked-size", HeaderValue::from_static("19260704"));
        hf.insert("content-length", HeaderValue::from_static("1234"));
        assert_eq!(link_size(true, &hf), Some(19_260_704));
        let mut direct = HeaderMap::new();
        direct.insert("content-length", HeaderValue::from_static("5000"));
        assert_eq!(link_size(false, &direct), Some(5000));
        assert_eq!(
            link_size(true, &direct),
            None,
            "a redirect's body length is not the file"
        );
    }

    #[test]
    fn tokens_leave_urls_and_messages() {
        assert_eq!(
            split_token("https://civitai.com/api/download/models/42?type=Model&token=abc123secret"),
            (
                "https://civitai.com/api/download/models/42?type=Model".into(),
                Some("abc123secret".into())
            )
        );
        assert_eq!(
            split_token("https://civitai.com/api/download/models/42?token=t0k"),
            (
                "https://civitai.com/api/download/models/42".into(),
                Some("t0k".into())
            )
        );
        let (u, t) = split_token("https://huggingface.co/a/b/resolve/main/x.safetensors");
        assert_eq!(
            (u.as_str(), t),
            (
                "https://huggingface.co/a/b/resolve/main/x.safetensors",
                None
            )
        );
        assert_eq!(
            redact("Bearer hf_secret refused", "hf_secret"),
            "Bearer [REDACTED] refused"
        );
        assert_eq!(redact("nothing", ""), "nothing");
    }

    #[test]
    fn trigger_words_are_cleaned() {
        let w = |l: &[&str]| l.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(
            clean_words(&w(&[" mjv6 ", "", "MJV6", "film look"])),
            w(&["mjv6", "film look"])
        );
    }

    #[tokio::test]
    async fn concurrent_resolves_share_one_upload() {
        use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
        let uploads = AtomicUsize::new(0);
        let cache: Mutex<Option<String>> = Mutex::new(None);
        // Same shape as `upload`: cache check inside the flight, then a slow upload that fills it.
        let resolve = |key: &str| {
            single_flight(key.to_owned(), async {
                if let Some(r) = cache.lock().unwrap().clone() {
                    return r;
                }
                let n = uploads.fetch_add(1, SeqCst) + 1;
                tokio::time::sleep(Duration::from_millis(30)).await;
                let r = format!("spicy://f/{n}");
                *cache.lock().unwrap() = Some(r.clone());
                r
            })
        };
        let (a, b, c) = tokio::join!(
            resolve("sf-lora\nspicyapi"),
            resolve("sf-lora\nspicyapi"),
            resolve("sf-lora\nspicyapi")
        );
        assert_eq!(uploads.load(SeqCst), 1);
        assert!(a == "spicy://f/1" && b == a && c == a);
    }

    #[tokio::test]
    async fn single_flight_keys_do_not_block_each_other() {
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        // The first flight waits for the second; with one shared lock this would deadlock.
        let first = single_flight("sf-a\np".into(), async { rx.await.is_ok() });
        let second = single_flight("sf-b\np".into(), async { tx.send(()).is_ok() });
        let (a, b) = tokio::time::timeout(Duration::from_secs(2), async {
            tokio::join!(first, second)
        })
        .await
        .expect("flights of different keys ran one after the other");
        assert!(a && b);
    }

    #[test]
    fn quote_input_leaves_out_loras_not_uploaded_yet() {
        let mut v = json!({
            "prompt": "{{lora:keep}} stays text",
            "loras": [{ "path": "{{lora:x}}", "scale": 1 }, { "path": "spicy://f/1", "scale": 0.5 }],
            "lora_path": "{{lora:y}}",
            "high_noise_loras": [{ "path": "{{lora:z}}" }],
        });
        drop_unresolved(&mut v);
        assert_eq!(
            v,
            json!({
                "prompt": "{{lora:keep}} stays text",
                "loras": [{ "path": "spicy://f/1", "scale": 0.5 }],
                "high_noise_loras": [],
            })
        );
    }
}
