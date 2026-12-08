//! Catalog loading for ways 1 and 2 of a provider package (`catalog.yaml`, static or declarative),
//! the on-disk cache (24 h per provider) and `provider_fetch` for bundled `catalog.ts` loaders.
//! The output is a list of raw entries (id, schema, pricing, content hints); the frontend's generic
//! JSON Schema translation turns them into `CatalogModel`s.

use std::{
    collections::BTreeMap,
    path::PathBuf,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::providers::{CatalogKind, Manifest, Package};

pub const MAX_AGE: Duration = Duration::from_secs(24 * 60 * 60);
const FETCH_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_BODY: usize = 32 * 1024 * 1024;

#[derive(Debug, Clone, Deserialize)]
pub struct CatalogDef {
    #[serde(default)]
    pub models: Vec<Entry>,
    #[serde(default)]
    pub sources: Vec<Source>,
    /// Passed to the frontend, which quotes through `provider_fetch`.
    pub quote: Option<Value>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Source {
    pub url: String,
    #[serde(default = "yes")]
    pub auth: bool,
    pub items: String,
    pub fields: BTreeMap<String, String>,
    #[serde(default)]
    pub defaults: BTreeMap<String, Value>,
    #[serde(default)]
    pub policy_map: BTreeMap<String, String>,
    /// Provider label → `image`/`video`/`audio`.
    #[serde(default)]
    pub modality_map: BTreeMap<String, String>,
    /// Provider label → task name or list of task names.
    #[serde(default)]
    pub task_map: BTreeMap<String, Value>,
    #[serde(default)]
    pub filter: Vec<Condition>,
    pub sort: Option<Sort>,
    pub limit: Option<usize>,
    pub paging: Option<Paging>,
    pub detail: Option<Detail>,
}

/// One `filter` condition on the value at `pointer`; every given test must hold (`not` negates).
/// On an array value, `equals`/`in`/`glob` hold when any element matches.
#[derive(Debug, Clone, Deserialize)]
pub struct Condition {
    pub pointer: String,
    pub equals: Option<Value>,
    #[serde(rename = "in")]
    pub one_of: Option<Vec<Value>>,
    pub glob: Option<String>,
    pub exists: Option<bool>,
    #[serde(default)]
    pub not: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Sort {
    pub pointer: String,
    #[serde(default)]
    pub desc: bool,
}

/// Cursor style (`next`, optional `cursor_param`) or page/offset style (`param`).
#[derive(Debug, Clone, Deserialize)]
pub struct Paging {
    pub next: Option<String>,
    pub cursor_param: Option<String>,
    pub param: Option<String>,
    pub start: Option<i64>,
    #[serde(default)]
    pub offset: bool,
    pub size_param: Option<String>,
    pub size: Option<u64>,
    #[serde(default = "ten")]
    pub max_pages: usize,
}

/// Per-model request, run when a model is opened (`catalog_detail`).
#[derive(Debug, Clone, Deserialize)]
pub struct Detail {
    pub url: String,
    pub schema: Option<String>,
    pub pricing: Option<String>,
    pub name: Option<String>,
    pub description: Option<String>,
}

impl Detail {
    pub fn url_for(&self, id: &str) -> String {
        self.url.replace("{{id}}", id)
    }
}

fn ten() -> usize {
    10
}

fn yes() -> bool {
    true
}

/// One model as the provider describes it; `catalog.yaml` `models` use the same fields in snake_case.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct Entry {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub family: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub modality: String,
    #[serde(default)]
    pub tasks: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schema: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pricing: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quantity_field: Option<String>,
    /// Content level from the provider's own label (`policy_map`) or a static catalog.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    /// Provider flag "made for explicit content" (e.g. SpicyAPI `mature`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub explicit: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    /// ComfyUI template (`comfyui.rs`): graph, input mapping, LoRA insertion point, server state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflow: Option<Value>,
    /// Pending per-model detail URL (source `detail`); cleared once fetched.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

const MODALITIES: [&str; 3] = ["image", "video", "audio"];

/// Fields that static models, overrides and `defaults` may complete, in that order.
const LATE: [&str; 5] = ["modality", "tasks", "schema", "pricing", "quantity_field"];

/// `*` matches any text.
pub fn glob(pattern: &str, s: &str) -> bool {
    let mut parts = pattern.split('*');
    let Some(mut rest) = s.strip_prefix(parts.next().unwrap_or_default()) else {
        return false;
    };
    let parts: Vec<&str> = parts.collect();
    let Some((last, mid)) = parts.split_last() else {
        return rest.is_empty();
    };
    for m in mid {
        match rest.find(m) {
            Some(i) => rest = &rest[i + m.len()..],
            None => return false,
        }
    }
    rest.ends_with(last)
}

fn holds(c: &Condition, item: &Value) -> bool {
    let v = item.pointer(&c.pointer).filter(|v| !v.is_null());
    let any = |f: &dyn Fn(&Value) -> bool| {
        v.is_some_and(|v| f(v) || v.as_array().is_some_and(|a| a.iter().any(f)))
    };
    let ok = c.exists.is_none_or(|e| v.is_some() == e)
        && c.equals.as_ref().is_none_or(|x| any(&|v| v == x))
        && c.one_of.as_ref().is_none_or(|xs| any(&|v| xs.contains(v)))
        && c.glob
            .as_ref()
            .is_none_or(|g| any(&|v| v.as_str().is_some_and(|s| glob(g, s))));
    ok != c.not
}

/// Numbers (also decimal strings) numerically, other values as text; missing values last.
fn by(s: &Sort, a: &Value, b: &Value) -> std::cmp::Ordering {
    use std::cmp::Ordering::*;
    let key = |v: &Value| v.pointer(&s.pointer).filter(|v| !v.is_null()).cloned();
    let num = |v: &Value| v.as_f64().or_else(|| v.as_str()?.trim().parse().ok());
    match (key(a), key(b)) {
        (None, None) => Equal,
        (None, _) => Greater,
        (_, None) => Less,
        (Some(x), Some(y)) => {
            let o = match (num(&x), num(&y)) {
                (Some(m), Some(n)) => m.partial_cmp(&n).unwrap_or(Equal),
                _ => x.to_string().cmp(&y.to_string()),
            };
            if s.desc { o.reverse() } else { o }
        }
    }
}

fn items_at(src: &Source, body: &Value) -> Result<Vec<Value>, String> {
    body.pointer(&src.items)
        .and_then(Value::as_array)
        .cloned()
        .ok_or_else(|| format!("`{}` is not an array in the response", src.items))
}

fn strings(v: Option<Value>) -> Vec<String> {
    match v {
        Some(Value::String(s)) => vec![s],
        Some(Value::Array(a)) => a
            .into_iter()
            .filter_map(|s| s.as_str().map(str::to_owned))
            .collect(),
        _ => Vec::new(),
    }
}

/// Raw items → entries (filter, sort, `limit`); late fields stay empty where the item lacks them,
/// `modality` as "" until something completes it.
fn entries_of(src: &Source, items: &[Value]) -> Vec<Entry> {
    let at = |item: &Value, field: &str| -> Option<Value> {
        let v = src
            .fields
            .get(field)
            .and_then(|p| item.pointer(p))
            .filter(|v| !v.is_null())
            .cloned();
        v.or_else(|| {
            (!LATE.contains(&field))
                .then(|| src.defaults.get(field).cloned())
                .flatten()
        })
    };
    let text = |v: Option<Value>| v.and_then(|v| v.as_str().map(str::to_owned));
    let mut items: Vec<&Value> = items
        .iter()
        .filter(|i| src.filter.iter().all(|c| holds(c, i)))
        .collect();
    if let Some(s) = &src.sort {
        items.sort_by(|a, b| by(s, a, b));
    }
    let entry = |item: &Value| -> Option<Entry> {
        let id = text(at(item, "id")).filter(|s| !s.is_empty())?;
        let modality = match text(at(item, "modality")) {
            None => String::new(),
            Some(m) => {
                let m = src.modality_map.get(&m).cloned().unwrap_or(m);
                MODALITIES.contains(&m.as_str()).then_some(m)?
            }
        };
        if at(item, "available") == Some(Value::Bool(false)) {
            return None;
        }
        let tasks = strings(at(item, "tasks"))
            .into_iter()
            .flat_map(|t| match src.task_map.get(&t) {
                Some(v) => strings(Some(v.clone())),
                None => vec![t],
            })
            .collect();
        Some(Entry {
            name: text(at(item, "name")).unwrap_or_else(|| id.clone()),
            family: text(at(item, "family")),
            description: text(at(item, "description")),
            modality,
            tasks,
            schema: at(item, "schema").filter(Value::is_object),
            pricing: at(item, "pricing").filter(Value::is_array),
            quantity_field: text(at(item, "quantity_field")).filter(|s| !s.is_empty()),
            content: text(at(item, "policy")).and_then(|p| src.policy_map.get(&p).cloned()),
            explicit: at(item, "explicit").and_then(|v| v.as_bool()),
            tags: strings(at(item, "tags")),
            workflow: None,
            detail: src.detail.as_ref().map(|d| d.url_for(&id)),
            id,
        })
    };
    items
        .into_iter()
        .filter_map(entry)
        .take(src.limit.unwrap_or(usize::MAX))
        .collect()
}

fn empty_schema(e: &Entry) -> bool {
    e.schema.as_ref().is_none_or(|s| {
        s.get("properties")
            .and_then(Value::as_object)
            .is_none_or(|p| p.is_empty())
    })
}

fn empty_pricing(e: &Entry) -> bool {
    e.pricing
        .as_ref()
        .and_then(Value::as_array)
        .is_none_or(|a| a.is_empty())
}

/// Fills `e`'s missing late fields from `from` (a static model or source `defaults`).
fn fill(e: &mut Entry, get: impl Fn(&str) -> Option<Value>) {
    let text = |k| get(k).and_then(|v| v.as_str().map(str::to_owned));
    if e.modality.is_empty()
        && let Some(m) = text("modality").filter(|m| MODALITIES.contains(&m.as_str()))
    {
        e.modality = m;
    }
    if e.tasks.is_empty() {
        e.tasks = strings(get("tasks"));
    }
    if empty_schema(e)
        && let Some(s) = get("schema").filter(Value::is_object)
    {
        e.schema = Some(s);
    }
    if empty_pricing(e)
        && let Some(p) = get("pricing").filter(Value::is_array)
    {
        e.pricing = Some(p);
    }
    if e.quantity_field.is_none() {
        e.quantity_field = text("quantity_field");
    }
}

fn matches(o: &Value, id: &str) -> bool {
    match &o["match"] {
        Value::String(g) => glob(g, id),
        Value::Array(a) => a.iter().filter_map(Value::as_str).any(|g| glob(g, id)),
        _ => false,
    }
}

/// Completes `e` from `overrides/*.yaml` (`schema`, `pricing`, `quantity_field`, `modality`);
/// per field the last matching override wins. `schema_mode: replace` replaces any schema.
pub fn complete(e: &mut Entry, overrides: &[Value]) {
    let id = e.id.clone();
    let last = |k: &str| {
        overrides
            .iter()
            .rev()
            .find(|o| o.get(k).is_some() && matches(o, &id))
    };
    if let Some(o) = last("schema")
        && o["schema_mode"] == "replace"
    {
        e.schema = Some(o["schema"].clone());
    }
    fill(e, |k| last(k).map(|o| o[k].clone()));
}

/// Applies a declarative source to one model list response (`defaults` included).
#[cfg(test)]
pub fn extract(src: &Source, body: &Value) -> Result<Vec<Entry>, String> {
    Ok(finish(
        src,
        entries_of(src, &items_at(src, body)?),
        &[],
        &[],
    ))
}

/// Static model of the same id, then overrides, then the source's `defaults`; entries without a
/// usable modality are dropped.
fn finish(
    src: &Source,
    mut list: Vec<Entry>,
    statics: &[Entry],
    overrides: &[Value],
) -> Vec<Entry> {
    for e in &mut list {
        if let Some(s) = statics.iter().find(|s| s.id == e.id) {
            // Serialized camelCase: `quantity_field` is `quantityField` there.
            let s = serde_json::to_value(s).unwrap_or_default();
            fill(e, |k| s.get(k.replace("_f", "F")).cloned());
        }
        complete(e, overrides);
        fill(e, |k| src.defaults.get(k).cloned());
    }
    list.retain(|e| MODALITIES.contains(&e.modality.as_str()));
    list
}

/// The whole catalog: each source's items (in `def.sources` order) completed, then the static
/// models no source listed. Without items (no key, offline) only the static models remain.
pub fn assemble(def: &CatalogDef, overrides: &[Value], items: Vec<Vec<Value>>) -> Vec<Entry> {
    let mut out = Vec::new();
    for (src, items) in def.sources.iter().zip(items) {
        out.extend(finish(src, entries_of(src, &items), &def.models, overrides));
    }
    for s in &def.models {
        if !out.iter().any(|e| e.id == s.id) {
            let mut s = s.clone();
            complete(&mut s, overrides);
            out.push(s);
        }
    }
    out
}

/// `url` with query parameter `k` set to `v` (replacing an earlier value).
fn with_param(url: &str, k: &str, v: &str) -> Result<String, String> {
    let mut u = reqwest::Url::parse(url).map_err(|e| format!("bad URL {url}: {e}"))?;
    let rest: Vec<(String, String)> = u
        .query_pairs()
        .filter(|(n, _)| n != k)
        .map(|(a, b)| (a.into_owned(), b.into_owned()))
        .collect();
    u.query_pairs_mut()
        .clear()
        .extend_pairs(rest)
        .append_pair(k, v);
    Ok(u.into())
}

/// All raw items of a source, following `paging` until an empty page, no next page or `max_pages`.
pub async fn collect<F, Fut>(src: &Source, mut get: F) -> Result<Vec<Value>, String>
where
    F: FnMut(String) -> Fut,
    Fut: std::future::Future<Output = Result<Value, String>>,
{
    let Some(p) = &src.paging else {
        return items_at(src, &get(src.url.clone()).await?);
    };
    let mut url = src.url.clone();
    if let (Some(k), Some(n)) = (&p.size_param, p.size) {
        url = with_param(&url, k, &n.to_string())?;
    }
    let mut n = p.start.unwrap_or(if p.offset { 0 } else { 1 });
    if let Some(k) = &p.param {
        url = with_param(&url, k, &n.to_string())?;
    }
    let mut out = Vec::new();
    for _ in 0..p.max_pages {
        let body = get(url.clone()).await?;
        let items = items_at(src, &body)?;
        let count = items.len() as i64;
        if count == 0 {
            break;
        }
        out.extend(items);
        let next = if let Some(ptr) = &p.next {
            let cursor = match body.pointer(ptr) {
                Some(Value::String(s)) if !s.is_empty() => s.clone(),
                Some(Value::Number(n)) => n.to_string(),
                _ => break,
            };
            match &p.cursor_param {
                Some(k) => with_param(&url, k, &cursor)?,
                None => reqwest::Url::parse(&url)
                    .and_then(|u| u.join(&cursor))
                    .map_err(|e| format!("bad next page {cursor}: {e}"))?
                    .into(),
            }
        } else if let Some(k) = &p.param {
            n += if p.offset { count } else { 1 };
            with_param(&url, k, &n.to_string())?
        } else {
            break;
        };
        if next == url {
            break;
        }
        url = next;
    }
    Ok(out)
}

/// GET `url` through `fetch`, as JSON; any status but 200 is an error.
async fn get_json(
    http: &reqwest::Client,
    pkg: &Package,
    key: Option<&str>,
    url: String,
) -> Result<Value, String> {
    match fetch(http, pkg, key, "GET", &url, None).await? {
        (200, body) => {
            serde_json::from_str(&body).map_err(|e| format!("response is not JSON: {e}"))
        }
        (status, body) => {
            let snippet: String = body.chars().take(200).collect();
            Err(format!("HTTP {status}: {snippet}"))
        }
    }
}

/// `url` if the key may go there: host in provider.yaml `hosts`, https (plain http only to loopback).
pub fn allowed_url(manifest: &Manifest, url: &str) -> Result<reqwest::Url, String> {
    let u = reqwest::Url::parse(url).map_err(|e| format!("bad URL {url}: {e}"))?;
    let host = u.host_str().unwrap_or_default();
    let host_port = match u.port() {
        Some(p) => format!("{host}:{p}"),
        None => host.to_owned(),
    };
    if !manifest.hosts.contains(&host_port) {
        return Err(format!(
            "{host_port} is not in the hosts of provider {}",
            manifest.id
        ));
    }
    let loopback = host == "127.0.0.1" || host == "localhost" || host == "[::1]";
    if u.scheme() != "https" && !(u.scheme() == "http" && loopback) {
        return Err(format!("{url}: only https is allowed"));
    }
    Ok(u)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogState {
    pub provider: String,
    pub kind: CatalogKind,
    pub entries: Vec<Entry>,
    /// Unix seconds of the last successful fetch; none for static catalogs.
    pub fetched_at: Option<u64>,
    /// Older than 24 h (script catalogs: the frontend refreshes them).
    pub stale: bool,
    /// Why the last refresh failed; `entries` then hold the last good state, if any.
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheFile {
    fetched_at: u64,
    entries: Vec<Entry>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or_default()
}

pub struct Cache {
    dir: PathBuf,
}

impl Cache {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    fn path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.json"))
    }

    fn read(&self, id: &str) -> Option<(u64, Vec<Entry>)> {
        let text = std::fs::read(self.path(id)).ok()?;
        let c: CacheFile = serde_json::from_slice(&text).ok()?;
        Some((c.fetched_at, c.entries))
    }

    /// Stores a fresh catalog (also the target of `catalog_store` for script catalogs).
    pub fn write(&self, id: &str, entries: &[Entry]) -> Result<u64, String> {
        self.write_at(id, now(), entries)
    }

    fn write_at(&self, id: &str, at: u64, entries: &[Entry]) -> Result<u64, String> {
        std::fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let body = serde_json::to_vec(&serde_json::json!({ "fetchedAt": at, "entries": entries }))
            .map_err(|e| e.to_string())?;
        let tmp = self.path(id).with_extension("tmp");
        std::fs::write(&tmp, body)
            .and_then(|()| std::fs::rename(&tmp, self.path(id)))
            .map_err(|e| format!("cannot write the catalog cache: {e}"))?;
        Ok(at)
    }

    pub fn forget(&self, id: &str) {
        let _ = std::fs::remove_file(self.path(id));
    }

    fn state(&self, pkg: &Package, error: Option<String>) -> CatalogState {
        let cached = self.read(&pkg.id);
        let fetched_at = cached.as_ref().map(|c| c.0);
        CatalogState {
            provider: pkg.id.clone(),
            kind: pkg.catalog_kind,
            stale: fetched_at.is_none_or(|t| now().saturating_sub(t) > MAX_AGE.as_secs()),
            entries: cached.map(|c| c.1).unwrap_or_default(),
            fetched_at,
            error,
        }
    }
}

/// HTTP for catalog sources and `provider_fetch`: only hosts listed in provider.yaml, plain http
/// only to loopback, no redirects (a redirect could carry the key elsewhere).
pub async fn fetch(
    http: &reqwest::Client,
    pkg: &Package,
    key: Option<&str>,
    method: &str,
    url: &str,
    body: Option<&Value>,
) -> Result<(u16, String), String> {
    let manifest = pkg.manifest.as_ref().ok_or("invalid package")?;
    let u = allowed_url(manifest, url)?;
    let mut req = match method {
        "GET" => http.get(u),
        "POST" => http.post(u),
        // Only the core sends DELETE (a rented pod); provider_fetch refuses it.
        "DELETE" => http.delete(u),
        _ => return Err(format!("method {method} is not allowed")),
    }
    .timeout(FETCH_TIMEOUT);
    if let Some(key) = key {
        let (name, value) = manifest.auth.header_for(key);
        req = req.header(name, value);
    }
    if let Some(body) = body {
        req = req.json(body);
    }
    let mut res = req.send().await.map_err(|e| e.without_url().to_string())?;
    let status = res.status().as_u16();
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| e.without_url().to_string())? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > MAX_BODY {
            return Err("response larger than 32 MB".into());
        }
    }
    Ok((status, String::from_utf8_lossy(&bytes).into_owned()))
}

/// POST through `provider_fetch` is limited to the catalog's free quotes, so the frontend cannot
/// start paid work with the attached key.
pub fn is_quote_url(pkg: &Package, url: &str) -> bool {
    let Some(quote) = pkg.catalog.as_ref().and_then(|c| c.quote.as_ref()) else {
        return false;
    };
    let list = quote
        .as_array()
        .map_or_else(|| vec![quote], |a| a.iter().collect());
    list.iter().any(|q| q["url"].as_str() == Some(url))
}

/// The account balance in USD from provider.yaml `balance`, with the key attached; `None` without
/// a balance request or a key.
pub async fn balance(
    http: &reqwest::Client,
    pkg: &Package,
    key: Option<&str>,
) -> Result<Option<f64>, String> {
    let manifest = pkg.manifest.as_ref().ok_or("invalid package")?;
    let (Some(spec), Some(key)) = (&manifest.balance, key) else {
        return Ok(None);
    };
    let u = allowed_url(manifest, &spec.url)?;
    let req = if spec.method == "POST" {
        http.post(u)
    } else {
        http.get(u)
    };
    let (name, value) = match &spec.header {
        Some(h) => (h.clone(), key.to_owned()),
        None => manifest.auth.header_for(key),
    };
    let res = req
        .header(name, value)
        .timeout(FETCH_TIMEOUT)
        .send()
        .await
        .map_err(|e| e.without_url().to_string())?;
    let status = res.status().as_u16();
    let body: Value = res
        .json()
        .await
        .map_err(|e| format!("balance: response is not JSON: {}", e.without_url()))?;
    if status != 200 {
        return Err(format!("balance: HTTP {status}"));
    }
    balance_usd(&body, spec)
        .map(Some)
        .ok_or_else(|| format!("balance: no number at {}", spec.value))
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "result"
)]
pub enum KeyCheckResult {
    /// The key works; `balance_usd` when the check was the balance request.
    Valid {
        balance_usd: Option<f64>,
    },
    Invalid {
        error: String,
    },
    /// No key stored, or the package declares no free check.
    Unchecked,
}

/// Onboarding's "Add key" check: the balance request, else provider.yaml `key_check` (a free GET
/// that answers 2xx only with a valid key). Never a paid call.
pub async fn key_check(http: &reqwest::Client, pkg: &Package, key: Option<&str>) -> KeyCheckResult {
    let Some(manifest) = pkg.manifest.as_ref() else {
        return KeyCheckResult::Unchecked;
    };
    let Some(key) = key else {
        return KeyCheckResult::Unchecked;
    };
    if manifest.balance.is_some() {
        return match balance(http, pkg, Some(key)).await {
            Ok(balance_usd) => KeyCheckResult::Valid { balance_usd },
            Err(error) => KeyCheckResult::Invalid { error },
        };
    }
    let Some(spec) = &manifest.key_check else {
        return KeyCheckResult::Unchecked;
    };
    let u = match allowed_url(manifest, &spec.url) {
        Ok(u) => u,
        Err(error) => return KeyCheckResult::Invalid { error },
    };
    let (name, value) = manifest.auth.header_for(key);
    match http
        .get(u)
        .header(name, value)
        .timeout(FETCH_TIMEOUT)
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => KeyCheckResult::Valid { balance_usd: None },
        Ok(r) => KeyCheckResult::Invalid {
            error: format!("HTTP {}", r.status().as_u16()),
        },
        Err(e) => KeyCheckResult::Invalid {
            error: e.without_url().to_string(),
        },
    }
}

/// A USD amount at `pointer`, as a JSON number or a decimal string.
pub fn parse_usd(body: &Value, pointer: &str) -> Option<f64> {
    let v = body.pointer(pointer)?;
    v.as_f64()
        .or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))
        .filter(|n: &f64| n.is_finite())
}

/// The balance at provider.yaml `balance.value`, divided by `divisor` when the answer uses smaller units.
pub fn balance_usd(body: &Value, spec: &crate::providers::Balance) -> Option<f64> {
    parse_usd(body, &spec.value).map(|v| v / spec.divisor.unwrap_or(1.0))
}

/// Loads one package's catalog: static entries directly, declarative ones from the cache when it
/// is younger than 24 h (unless `force`), otherwise from the network, falling back to the cache
/// (or, without one, to the catalog's static `models`).
pub async fn load(
    http: &reqwest::Client,
    cache: &Cache,
    pkg: &Package,
    key: Option<&str>,
    force: bool,
) -> CatalogState {
    let def = match (&pkg.catalog, pkg.catalog_kind) {
        (Some(def), CatalogKind::Declarative) if pkg.is_valid() => def,
        (Some(def), CatalogKind::Static) => {
            return CatalogState {
                provider: pkg.id.clone(),
                kind: CatalogKind::Static,
                entries: assemble(def, &pkg.overrides, Vec::new()),
                fetched_at: None,
                stale: false,
                error: None,
            };
        }
        _ => return cache.state(pkg, None),
    };
    let cached = cache.state(pkg, None);
    if !force && !cached.stale {
        return cached;
    }
    let fail = |e: String| {
        let mut s = cache.state(pkg, Some(e));
        if s.entries.is_empty() {
            s.entries = assemble(def, &pkg.overrides, Vec::new());
        }
        s
    };
    let mut lists = Vec::new();
    for src in &def.sources {
        if src.auth && key.is_none() {
            return fail("needs a key".into());
        }
        let key = key.filter(|_| src.auth);
        match collect(src, |url| get_json(http, pkg, key, url)).await {
            Ok(items) => lists.push(items),
            Err(e) => return fail(e),
        }
    }
    let entries = assemble(def, &pkg.overrides, lists);
    match cache.write(&pkg.id, &entries) {
        Ok(at) => CatalogState {
            provider: pkg.id.clone(),
            kind: pkg.catalog_kind,
            entries,
            fetched_at: Some(at),
            stale: false,
            error: None,
        },
        Err(e) => CatalogState {
            error: Some(e),
            ..cached
        },
    }
}

/// Fills one cached entry from its source's `detail` request (once; the result is cached with the
/// catalog). `None` when the entry has no pending detail; on error the entry stays as it is.
pub async fn detail(
    http: &reqwest::Client,
    cache: &Cache,
    pkg: &Package,
    key: Option<&str>,
    id: &str,
) -> Result<Option<Entry>, String> {
    detail_with(cache, pkg, key.is_some(), id, |url, auth| {
        get_json(http, pkg, key.filter(|_| auth), url)
    })
    .await
}

async fn detail_with<F, Fut>(
    cache: &Cache,
    pkg: &Package,
    has_key: bool,
    id: &str,
    get: F,
) -> Result<Option<Entry>, String>
where
    F: FnOnce(String, bool) -> Fut,
    Fut: std::future::Future<Output = Result<Value, String>>,
{
    let Some((at, mut entries)) = cache.read(&pkg.id) else {
        return Ok(None);
    };
    let Some(e) = entries.iter_mut().find(|e| e.id == id) else {
        return Ok(None);
    };
    let Some(url) = e.detail.clone() else {
        return Ok(None);
    };
    let (src, d) = pkg
        .catalog
        .iter()
        .flat_map(|c| &c.sources)
        .find_map(|s| Some((s, s.detail.as_ref().filter(|d| d.url_for(id) == url)?)))
        .ok_or("the detail request is no longer in catalog.yaml")?;
    if src.auth && !has_key {
        return Err("needs a key".into());
    }
    apply_detail(e, d, &get(url, src.auth).await?);
    complete(e, &pkg.overrides);
    let out = e.clone();
    cache.write_at(&pkg.id, at, &entries)?;
    Ok(Some(out))
}

/// The detail response's values replace the list's; missing ones leave the entry as it is.
fn apply_detail(e: &mut Entry, d: &Detail, body: &Value) {
    let at = |p: &Option<String>| p.as_ref().and_then(|p| body.pointer(p)).cloned();
    let text = |p| at(p).and_then(|v| v.as_str().map(str::to_owned));
    if let Some(s) = at(&d.schema).filter(Value::is_object) {
        e.schema = Some(s);
    }
    if let Some(p) = at(&d.pricing).filter(Value::is_array) {
        e.pricing = Some(p);
    }
    if let Some(n) = text(&d.name) {
        e.name = n;
    }
    if let Some(t) = text(&d.description) {
        e.description = Some(t);
    }
    e.detail = None;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::{Registry, tests::repo_providers};
    use std::path::Path;

    /// A package's raw catalog response, as its declarative source receives it.
    fn fixture(dir: &Path) -> PathBuf {
        dir.join("fixtures/raw/catalog.json")
    }

    fn registry() -> Registry {
        Registry::discover(&repo_providers(), Path::new("/none"), true, &|p: &Path| {
            Ok(p.parent()
                .unwrap()
                .file_name()
                .unwrap()
                .to_str()
                .unwrap()
                .into())
        })
    }

    /// Compares with a checked-in snapshot; `UPDATE_SNAPSHOTS=1 cargo test` rewrites it.
    fn snapshot(path: &Path, value: &impl Serialize) {
        let text = serde_json::to_string_pretty(value).unwrap() + "\n";
        if std::env::var_os("UPDATE_SNAPSHOTS").is_some() {
            std::fs::write(path, &text).unwrap();
            return;
        }
        let want = std::fs::read_to_string(path).unwrap_or_else(|_| {
            panic!(
                "{} missing; run UPDATE_SNAPSHOTS=1 cargo test",
                path.display()
            )
        });
        assert!(
            want == text,
            "{} differs; run UPDATE_SNAPSHOTS=1 cargo test and review the diff",
            path.display()
        );
    }

    /// Every declarative package (its raw fixture through its own catalog.yaml) and every static one,
    /// overrides as `fixtures/snapshots/entries.json` (the input of the frontend's snapshot tests).
    /// A raw response by URL: `fixtures/raw/responses.json` (URL → body) when the package has one,
    /// else `fixtures/raw/catalog.json` for every URL.
    fn responder(dir: &Path) -> impl Fn(&str) -> Result<Value, String> {
        let read = |f: &str| -> Option<Value> {
            serde_json::from_str(&std::fs::read_to_string(dir.join("fixtures/raw").join(f)).ok()?)
                .ok()
        };
        let map = read("responses.json");
        let single = read("catalog.json");
        move |url| match (&map, &single) {
            (Some(m), _) => m.get(url).cloned().ok_or(format!("no fixture for {url}")),
            (None, Some(v)) => Ok(v.clone()),
            _ => Err("no fixture".into()),
        }
    }

    /// The whole declarative pipeline (paging, filter, statics, overrides) on the raw fixtures.
    async fn offline(pkg: &Package, def: &CatalogDef) -> Vec<Entry> {
        let get = responder(&pkg.dir);
        let mut lists = Vec::new();
        for src in &def.sources {
            lists.push(
                collect(src, |url| std::future::ready(get(&url)))
                    .await
                    .unwrap(),
            );
        }
        assemble(def, &pkg.overrides, lists)
    }

    #[tokio::test]
    async fn declarative_packages_extract_their_fixtures() {
        let reg = registry();
        let mut seen = 0;
        for pkg in &reg.packages {
            let entries = match (&pkg.catalog, pkg.catalog_kind) {
                (Some(def), CatalogKind::Declarative) => offline(pkg, def).await,
                // Static catalogs (fal) go through the same snapshot, so the frontend tests see them.
                (Some(def), CatalogKind::Static) => assemble(def, &pkg.overrides, Vec::new()),
                // Workflow templates typed by the mock server's /object_info.
                (_, CatalogKind::Workflows) => {
                    let info: Value = serde_json::from_str(
                        &std::fs::read_to_string(pkg.dir.join("fixtures/raw/object_info.json"))
                            .unwrap(),
                    )
                    .unwrap();
                    pkg.workflows
                        .iter()
                        .map(|t| crate::comfyui::entry(t, &info))
                        .collect()
                }
                _ => continue,
            };
            assert!(!entries.is_empty(), "{}: no entries", pkg.id);
            snapshot(
                &pkg.dir.join("fixtures/snapshots/entries.json"),
                &serde_json::json!({
                    "content": pkg.manifest.as_ref().and_then(|m| m.content.clone()),
                    "lora": pkg.manifest.as_ref().and_then(|m| m.lora.clone()),
                    "overrides": pkg.overrides,
                    "entries": entries
                }),
            );
            seen += 1;
        }
        assert!(seen >= 3, "expected the mock, SpicyAPI and fal packages");
    }

    fn mock_live() -> (Package, CatalogDef) {
        let reg = registry();
        let pkg = reg.get("mock-live").unwrap().clone();
        assert!(pkg.errors.is_empty(), "{:?}", pkg.errors);
        let def = pkg.catalog.clone().unwrap();
        (pkg, def)
    }

    #[tokio::test]
    async fn live_list_is_paged_filtered_sorted_limited_and_completed() {
        let (pkg, def) = mock_live();
        let entries = offline(&pkg, &def).await;
        let ids: Vec<&str> = entries.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(
            ids,
            [
                // Source 1: page style, text models and private ones filtered, by run count, top 5.
                "acme/kling-v2",
                "acme/sketch-xl",
                "acme/kling-v2-turbo",
                "acme/pixel-art",
                "acme/doodle",
                // Source 2: cursor style over two pages.
                "acme/upscale-4x",
                "acme/cutout-pro",
                "acme/upscale-8x",
                // Static only.
                "acme/legacy-upscaler",
            ]
        );
        let by = |id: &str| entries.iter().find(|e| e.id == id).unwrap();
        let sketch = by("acme/sketch-xl");
        assert_eq!(sketch.name, "Sketch XL", "the live entry wins");
        assert!(sketch.schema.as_ref().unwrap()["properties"]["aspect_ratio"].is_object());
        assert_eq!(sketch.pricing.as_ref().unwrap()[0]["price"], 0.003);
        let kling = by("acme/kling-v2-turbo");
        assert_eq!(kling.modality, "video");
        assert_eq!(kling.quantity_field.as_deref(), Some("duration"));
        assert_eq!(kling.pricing.as_ref().unwrap()[0]["unit"], "per_second");
        let pixel = by("acme/pixel-art");
        assert_eq!(
            pixel.pricing.as_ref().unwrap()[0]["price"],
            0.01,
            "defaults"
        );
        assert_eq!(
            pixel.detail.as_deref(),
            Some("http://127.0.0.1:8799/live/v1/models/acme/pixel-art")
        );
        assert_eq!(by("acme/cutout-pro").tasks, ["bg_remove"]);
        assert_eq!(by("acme/upscale-4x").modality, "image");
    }

    #[test]
    fn filter_conditions_and_globs() {
        let item = serde_json::json!({ "type": "video", "tags": ["a", "flux-dev"], "n": 0 });
        let c = |v: Value| serde_json::from_value::<Condition>(v).unwrap();
        assert!(holds(
            &c(serde_json::json!({ "pointer": "/type", "equals": "video" })),
            &item
        ));
        assert!(holds(
            &c(serde_json::json!({ "pointer": "/tags", "glob": "flux-*" })),
            &item
        ));
        assert!(holds(
            &c(serde_json::json!({ "pointer": "/tags", "in": ["x", "a"] })),
            &item
        ));
        assert!(holds(
            &c(serde_json::json!({ "pointer": "/gone", "exists": false })),
            &item
        ));
        assert!(!holds(
            &c(serde_json::json!({ "pointer": "/n", "exists": true, "not": true })),
            &item
        ));
        assert!(glob("a*b*c", "a-b-c") && glob("*", "") && glob("x", "x"));
        assert!(!glob("a*a", "a") && !glob("kling-*", "acme/kling-v2"));
    }

    #[tokio::test]
    async fn cursor_paging_follows_relative_next_urls_and_stops_at_max_pages() {
        let src: Source = serde_json::from_value(serde_json::json!({
            "url": "https://x.test/m", "items": "/d", "fields": { "id": "/id" },
            "paging": { "next": "/next", "max_pages": 2 }
        }))
        .unwrap();
        let mut seen = Vec::new();
        let items = collect(&src, |url| {
            seen.push(url);
            std::future::ready(Ok(
                serde_json::json!({ "d": [{ "id": "a" }], "next": "/m?after=a" }),
            ))
        })
        .await
        .unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(seen, ["https://x.test/m", "https://x.test/m?after=a"]);
    }

    #[tokio::test]
    async fn without_a_key_the_static_models_still_show() {
        let (mut pkg, _) = mock_live();
        for s in &mut pkg.catalog.as_mut().unwrap().sources {
            s.auth = true;
        }
        let tmp = tempfile::tempdir().unwrap();
        let state = load(
            &reqwest::Client::new(),
            &Cache::new(tmp.path().to_owned()),
            &pkg,
            None,
            false,
        )
        .await;
        assert_eq!(state.error.as_deref(), Some("needs a key"));
        let ids: Vec<&str> = state.entries.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, ["acme/sketch-xl", "acme/legacy-upscaler"]);
    }

    #[tokio::test]
    async fn lazy_detail_fills_one_entry_once_and_caches_it() {
        let (pkg, def) = mock_live();
        let tmp = tempfile::tempdir().unwrap();
        let cache = Cache::new(tmp.path().to_owned());
        let at = 1_000;
        cache
            .write_at("mock-live", at, &offline(&pkg, &def).await)
            .unwrap();
        let get = responder(&pkg.dir);
        let fetch = |url: String, _| std::future::ready(get(&url));
        let e = detail_with(&cache, &pkg, false, "acme/pixel-art", fetch)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            e.description.as_deref(),
            Some("Pixel art in four palettes.")
        );
        assert_eq!(
            e.schema.as_ref().unwrap()["properties"]["palette"]["default"],
            "pico8"
        );
        assert_eq!(e.pricing.as_ref().unwrap()[0]["price"], "0.004");
        assert_eq!(e.detail, None);
        let (kept_at, cached) = cache.read("mock-live").unwrap();
        assert_eq!(kept_at, at, "a detail does not refresh the list's age");
        assert_eq!(cached.iter().find(|x| x.id == e.id), Some(&e));
        // Done once: no second request.
        let again = detail_with(&cache, &pkg, false, "acme/pixel-art", |_, _| async {
            panic!("fetched twice")
        });
        assert_eq!(again.await.unwrap(), None);
        // A failing detail leaves the entry (default schema) as it was.
        let fail = |_, _| std::future::ready(Err("HTTP 404".to_string()));
        assert!(
            detail_with(&cache, &pkg, false, "acme/doodle", fail)
                .await
                .is_err()
        );
        let doodle = cache.read("mock-live").unwrap().1;
        let doodle = doodle.iter().find(|x| x.id == "acme/doodle").unwrap();
        assert!(doodle.detail.is_some() && doodle.schema.is_some());
    }

    #[test]
    fn override_schema_replace_beats_any_schema() {
        let mut e = Entry {
            id: "a/b".into(),
            schema: Some(serde_json::json!({ "properties": { "prompt": {} } })),
            ..Default::default()
        };
        let fill = serde_json::json!({ "match": "a/*", "schema": { "properties": { "x": {} } } });
        complete(&mut e, std::slice::from_ref(&fill));
        assert!(e.schema.as_ref().unwrap()["properties"]["prompt"].is_object());
        let mut replace = fill.clone();
        replace["schema_mode"] = "replace".into();
        complete(&mut e, &[replace]);
        assert!(e.schema.as_ref().unwrap()["properties"]["x"].is_object());
    }

    #[test]
    fn spicyapi_extraction_maps_content_hints() {
        let reg = registry();
        let pkg = reg.get("spicyapi").unwrap();
        let raw: Value =
            serde_json::from_str(&std::fs::read_to_string(fixture(&pkg.dir)).unwrap()).unwrap();
        let entries = extract(&pkg.catalog.as_ref().unwrap().sources[0], &raw).unwrap();
        let by = |id: &str| entries.iter().find(|e| e.id == id);
        assert!(
            by("google/gemini-decision-1/decision").is_none(),
            "text model kept"
        );
        assert!(
            by("bytedance/seedance-1.5-pro/image-to-video").is_none(),
            "unavailable model kept"
        );
        let wan = by("alibaba/wan-3.0-spicy/image-to-video").unwrap();
        assert_eq!(
            (wan.explicit, wan.content.as_deref()),
            (Some(true), Some("permissive")),
            "`unrestricted` is permissive; `mature` alone makes it explicit"
        );
        let gpt = by("openai/gpt-image-2/text-to-image").unwrap();
        assert_eq!(gpt.content.as_deref(), Some("filtered"));
        let meshy = by("meshy/relief/image-to-3d").unwrap();
        assert_eq!(meshy.content, None, "`unspecified` must fall through");
        assert_eq!(
            pkg.manifest.as_ref().unwrap().content.as_deref(),
            Some("permissive")
        );
        let pix = by("pixverse/v6/image-to-video").unwrap();
        assert_eq!(pix.quantity_field.as_deref(), Some("duration_seconds"));
        assert!(pix.schema.as_ref().unwrap()["x-pricing"]["variantFields"].is_array());
    }

    #[test]
    fn extract_applies_defaults_and_skips_unusable_items() {
        let src: Source = serde_json::from_value(serde_json::json!({
            "url": "https://x.test/models", "items": "/data",
            "fields": { "id": "/slug", "name": "/title" },
            "defaults": { "modality": "image", "tasks": ["t2i"] }
        }))
        .unwrap();
        let body = serde_json::json!({ "data": [ { "slug": "a/b", "title": "B" }, { "title": "no id" } ] });
        assert_eq!(
            extract(&src, &body).unwrap(),
            vec![Entry {
                id: "a/b".into(),
                name: "B".into(),
                modality: "image".into(),
                tasks: vec!["t2i".into()],
                ..Default::default()
            }]
        );
        assert!(extract(&src, &serde_json::json!({ "data": {} })).is_err());
    }

    #[test]
    fn only_the_quote_url_takes_post() {
        let reg = registry();
        let spicy = reg.get("spicyapi").unwrap();
        assert!(is_quote_url(
            spicy,
            "https://api.spicyapi.ai/api/v1/jobs/quote"
        ));
        assert!(!is_quote_url(
            spicy,
            "https://api.spicyapi.ai/api/v1/jobs/createTask"
        ));
        assert!(!is_quote_url(
            reg.get("openrouter").unwrap(),
            "https://openrouter.ai/api/v1/images"
        ));
        let nano = reg.get("nanogpt").unwrap();
        for url in ["estimate-image-cost", "estimate-video-cost"] {
            assert!(is_quote_url(
                nano,
                &format!("https://api.nano-gpt.com/api/{url}")
            ));
        }
        assert!(!is_quote_url(
            nano,
            "https://api.nano-gpt.com/api/v1/images/generations"
        ));
    }

    #[test]
    fn nanogpt_is_a_script_catalog_with_quotes_and_a_balance() {
        let reg = registry();
        let nano = reg.get("nanogpt").unwrap();
        assert!(nano.errors.is_empty(), "{:?}", nano.errors);
        assert_eq!(nano.catalog_kind, CatalogKind::Script);
        let info = nano.info(&[]);
        assert!(info.balance);
        assert_eq!(info.quote.unwrap().as_array().unwrap().len(), 2);
        assert!(reg.get("spicyapi").unwrap().info(&[]).balance);
        assert!(!reg.get("openrouter").unwrap().info(&[]).balance);
    }

    #[test]
    fn balance_values_parse_from_numbers_and_decimal_strings() {
        // Shapes of NanoGPT POST /check-balance and SpicyAPI GET /api/v1/chat/credit.
        let nano = serde_json::json!({"usd_balance": "129.46956147", "nano_balance": "26.7"});
        assert_eq!(parse_usd(&nano, "/usd_balance"), Some(129.469_561_47));
        let spicy = serde_json::json!({"code": 200, "data": {"available": "10.34438979"}});
        assert_eq!(parse_usd(&spicy, "/data/available"), Some(10.344_389_79));
        assert_eq!(parse_usd(&serde_json::json!({"b": 2.5}), "/b"), Some(2.5));
        assert_eq!(parse_usd(&serde_json::json!({"b": "n/a"}), "/b"), None);
        assert_eq!(parse_usd(&serde_json::json!({}), "/b"), None);
    }

    #[test]
    fn novita_balance_is_in_ten_thousandths_of_a_dollar() {
        let reg = registry();
        let novita = reg.get("novita").unwrap();
        assert!(novita.errors.is_empty(), "{:?}", novita.errors);
        assert!(novita.info(&[]).balance);
        let spec = novita.manifest.as_ref().unwrap().balance.as_ref().unwrap();
        // Documented example (docs.novita.ai "Get User Balance", fixtures/raw/balance.md).
        let body = serde_json::json!({
            "availableBalance": "1000000", "cashBalance": "800000", "creditLimit": "200000",
            "pendingCharges": "0", "outstandingInvoices": "0"
        });
        assert_eq!(balance_usd(&body, spec), Some(100.0));
    }

    #[tokio::test]
    async fn fetch_enforces_the_host_allowlist() {
        let reg = registry();
        let pkg = reg.get("spicyapi").unwrap();
        let http = reqwest::Client::new();
        for url in [
            "https://evil.test/api",
            "http://api.spicyapi.ai/api/v1/models",
            "https://api.spicyapi.ai:8443/x",
        ] {
            assert!(
                fetch(&http, pkg, Some("k"), "GET", url, None)
                    .await
                    .is_err(),
                "{url} allowed"
            );
        }
        assert!(
            fetch(&http, pkg, None, "PUT", "https://api.spicyapi.ai/x", None)
                .await
                .unwrap_err()
                .contains("not allowed")
        );
    }

    #[tokio::test]
    async fn cache_serves_fresh_entries_and_falls_back_when_offline() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = Cache::new(tmp.path().to_owned());
        let reg = registry();
        // The mock server is not running: every fetch fails.
        let mut pkg = reg.get("mock").unwrap().clone();
        if let Some(def) = pkg.catalog.as_mut() {
            def.sources[0].url = "http://127.0.0.1:9/v1/models".into();
        }
        pkg.manifest.as_mut().unwrap().hosts = vec!["127.0.0.1:9".into()];
        let http = reqwest::Client::new();

        let empty = load(&http, &cache, &pkg, None, false).await;
        assert!(empty.entries.is_empty() && empty.error.is_some() && empty.stale);

        let entry = Entry {
            id: "mock/x".into(),
            name: "X".into(),
            modality: "image".into(),
            ..Default::default()
        };
        cache.write("mock", std::slice::from_ref(&entry)).unwrap();
        let fresh = load(&http, &cache, &pkg, None, false).await;
        assert_eq!(
            (fresh.entries.len(), fresh.error, fresh.stale),
            (1, None, false)
        );

        let forced = load(&http, &cache, &pkg, None, true).await;
        assert_eq!(
            forced.entries,
            vec![entry],
            "offline refresh lost the last good state"
        );
        assert!(forced.error.is_some());
    }

    #[tokio::test]
    async fn declarative_source_without_key_waits_for_one() {
        let tmp = tempfile::tempdir().unwrap();
        let reg = registry();
        let state = load(
            &reqwest::Client::new(),
            &Cache::new(tmp.path().to_owned()),
            reg.get("spicyapi").unwrap(),
            None,
            false,
        )
        .await;
        assert_eq!(state.error.as_deref(), Some("needs a key"));
    }
}
