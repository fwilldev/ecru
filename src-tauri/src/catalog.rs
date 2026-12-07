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
}

const MODALITIES: [&str; 3] = ["image", "video", "audio"];

/// Applies a declarative source to one model list response.
pub fn extract(src: &Source, body: &Value) -> Result<Vec<Entry>, String> {
    let items = body
        .pointer(&src.items)
        .and_then(Value::as_array)
        .ok_or_else(|| format!("`{}` is not an array in the response", src.items))?;
    let at = |item: &Value, field: &str| -> Option<Value> {
        let v = src
            .fields
            .get(field)
            .and_then(|p| item.pointer(p))
            .filter(|v| !v.is_null())
            .cloned();
        v.or_else(|| src.defaults.get(field).cloned())
    };
    let text = |v: Option<Value>| v.and_then(|v| v.as_str().map(str::to_owned));
    let list = |v: Option<Value>| -> Vec<String> {
        v.and_then(|v| v.as_array().cloned())
            .unwrap_or_default()
            .into_iter()
            .filter_map(|s| s.as_str().map(str::to_owned))
            .collect()
    };
    let mut out = Vec::new();
    for item in items {
        let Some(id) = text(at(item, "id")).filter(|s| !s.is_empty()) else {
            continue;
        };
        let Some(modality) =
            text(at(item, "modality")).filter(|m| MODALITIES.contains(&m.as_str()))
        else {
            continue;
        };
        if at(item, "available") == Some(Value::Bool(false)) {
            continue;
        }
        out.push(Entry {
            name: text(at(item, "name")).unwrap_or_else(|| id.clone()),
            id,
            family: text(at(item, "family")),
            description: text(at(item, "description")),
            modality,
            tasks: list(at(item, "tasks")),
            schema: at(item, "schema").filter(Value::is_object),
            pricing: at(item, "pricing").filter(Value::is_array),
            quantity_field: text(at(item, "quantity_field")).filter(|s| !s.is_empty()),
            content: text(at(item, "policy")).and_then(|p| src.policy_map.get(&p).cloned()),
            explicit: at(item, "explicit").and_then(|v| v.as_bool()),
            tags: list(at(item, "tags")),
            workflow: None,
        });
    }
    Ok(out)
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
        let at = now();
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
/// is younger than 24 h (unless `force`), otherwise from the network, falling back to the cache.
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
                entries: def.models.clone(),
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
    let mut entries = Vec::new();
    for src in &def.sources {
        if src.auth && key.is_none() {
            return cache.state(pkg, Some("needs a key".into()));
        }
        let res = fetch(http, pkg, key.filter(|_| src.auth), "GET", &src.url, None).await;
        let body = match res {
            Ok((200, body)) => body,
            Ok((status, body)) => {
                let snippet: String = body.chars().take(200).collect();
                return cache.state(pkg, Some(format!("HTTP {status}: {snippet}")));
            }
            Err(e) => return cache.state(pkg, Some(e)),
        };
        let parsed = serde_json::from_str::<Value>(&body)
            .map_err(|e| format!("response is not JSON: {e}"))
            .and_then(|v| extract(src, &v));
        match parsed {
            Ok(list) => entries.extend(list),
            Err(e) => return cache.state(pkg, Some(e)),
        }
    }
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
    #[test]
    fn declarative_packages_extract_their_fixtures() {
        let reg = registry();
        let mut seen = 0;
        for pkg in &reg.packages {
            let entries = match (&pkg.catalog, pkg.catalog_kind) {
                (Some(def), CatalogKind::Declarative) => {
                    let raw: Value =
                        serde_json::from_str(&std::fs::read_to_string(fixture(&pkg.dir)).unwrap())
                            .unwrap();
                    extract(&def.sources[0], &raw).unwrap()
                }
                // Static catalogs (fal) go through the same snapshot, so the frontend tests see them.
                (Some(def), CatalogKind::Static) => def.models.clone(),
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
        let info = nano.info(&[], true);
        assert!(info.balance);
        assert_eq!(info.quote.unwrap().as_array().unwrap().len(), 2);
        assert!(reg.get("spicyapi").unwrap().info(&[], true).balance);
        assert!(!reg.get("openrouter").unwrap().info(&[], true).balance);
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
        assert!(novita.info(&[], true).balance);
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
