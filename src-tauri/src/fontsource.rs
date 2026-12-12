//! Online font catalog (Fontsource: free, no key, open-licence fonts). The core fetches the list
//! (`api.fontsource.org`, cached in the app data dir, refreshed at most once a week), searches it by
//! name (typos forgiven) and by description ("handwritten", "elegant serif", "bold condensed"), and
//! installs a font on use: latin + latin-ext from the Fontsource CDN (`cdn.jsdelivr.net`), the
//! variable file when there is one, else the needed weights, registered like an imported font. The
//! webview never fetches anything: it gets the bytes through `font_bytes`, so the CSP stays as it is.

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::{
    Core,
    fonts::{self, FontInfo},
};

const API: &str = "https://api.fontsource.org/v1/fonts";
const CDN: &str = "https://cdn.jsdelivr.net/fontsource/fonts/";
/// The only hosts font requests go to.
pub const HOSTS: [&str; 2] = ["api.fontsource.org", "cdn.jsdelivr.net"];
const CACHE: &str = "fontsource.json";
const WEEK_MS: i64 = 7 * 24 * 3600 * 1000;
const MAX_FILE: usize = 4 * 1024 * 1024;
const SUBSETS: [&str; 2] = ["latin", "latin-ext"];
/// Licences of fonts Ecru installs (every part of a combined licence must be one of these).
const OPEN: [&str; 6] = [
    "ofl-1.1",
    "apache-2.0",
    "ufl-1.0",
    "cc0-1.0",
    "mit",
    "unlicense",
];
/// Prefix of ids of fonts installed from the catalog (`user-fs<id without dashes>`).
const PREFIX: &str = "user-fs";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CatalogFont {
    pub id: String,
    pub family: String,
    #[serde(default)]
    pub subsets: Vec<String>,
    #[serde(default)]
    pub weights: Vec<u32>,
    #[serde(default)]
    pub styles: Vec<String>,
    #[serde(default)]
    pub variable: bool,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub license: String,
}

fn open_licence(l: &str) -> bool {
    let parts: Vec<String> = l
        .to_lowercase()
        .split(" and ")
        .map(|p| p.trim().to_owned())
        .collect();
    !l.trim().is_empty() && parts.iter().all(|p| OPEN.contains(&p.as_str()))
}

/// The catalog list: open-licence fonts with latin glyphs only.
pub fn parse(json: &str) -> Result<Vec<CatalogFont>, String> {
    let all: Vec<CatalogFont> =
        serde_json::from_str(json).map_err(|e| format!("font catalog: {e}"))?;
    Ok(all
        .into_iter()
        .filter(|f| open_licence(&f.license) && f.subsets.iter().any(|s| s == "latin"))
        .filter(|f| f.category != "icons")
        .collect())
}

/// The id a catalog font has once installed (stable, so a plan can name it before it is there).
pub fn font_id(catalog_id: &str) -> String {
    let rest: String = catalog_id
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .take(38)
        .collect();
    format!("{PREFIX}{rest}")
}

/// The catalog font behind an installed id.
pub fn by_font_id<'a>(catalog: &'a [CatalogFont], id: &str) -> Option<&'a CatalogFont> {
    id.starts_with(PREFIX)
        .then(|| catalog.iter().find(|f| font_id(&f.id) == id))
        .flatten()
}

/// A catalog font by a loose name ("dancing script", "Cormorant", "Pacifco").
pub fn find<'a>(catalog: &'a [CatalogFont], name: &str) -> Option<&'a CatalogFont> {
    let key = fonts::norm(name);
    if key.len() < 3 {
        return None;
    }
    if let Some(f) = catalog
        .iter()
        .find(|f| fonts::norm(&f.family) == key || fonts::norm(&f.id) == key)
    {
        return Some(f);
    }
    let limit = (key.len() / 5).max(1);
    catalog
        .iter()
        .filter_map(|f| {
            let d = fonts::distance(&key, &fonts::norm(&f.family));
            (d <= limit).then_some((d, f))
        })
        .min_by_key(|(d, _)| *d)
        .map(|(_, f)| f)
}

/// Description words → catalog category.
const CATEGORIES: [(&str, &[&str]); 5] = [
    (
        "handwriting",
        &[
            "handwritten",
            "handwriting",
            "script",
            "brush",
            "cursive",
            "signature",
            "calligraphy",
            "calligraphic",
            "hand",
            "handschrift",
            "handgeschrieben",
            "schreibschrift",
            "marker",
        ],
    ),
    (
        "serif",
        &[
            "serif",
            "elegant",
            "classic",
            "editorial",
            "luxury",
            "luxurious",
            "traditional",
            "book",
            "klassisch",
            "edel",
            "elegante",
        ],
    ),
    (
        "sans-serif",
        &[
            "sans",
            "modern",
            "clean",
            "minimal",
            "minimalist",
            "geometric",
            "neutral",
            "grotesk",
            "grotesque",
            "schlicht",
        ],
    ),
    (
        "display",
        &[
            "display",
            "poster",
            "decorative",
            "playful",
            "fun",
            "retro",
            "loud",
            "headline",
            "verspielt",
        ],
    ),
    (
        "monospace",
        &[
            "mono",
            "monospace",
            "monospaced",
            "code",
            "typewriter",
            "technical",
        ],
    ),
];

/// Traits that cut across categories, with well-known fonts that have them (first = most used).
const TRAITS: [(&[&str], &[&str]); 6] = [
    (
        &["condensed", "narrow", "compressed", "tall", "schmal"],
        &[
            "oswald",
            "bebas-neue",
            "anton",
            "barlow-condensed",
            "league-gothic",
            "fjalla-one",
            "archivo-narrow",
            "big-shoulders-display",
        ],
    ),
    (
        &["rounded", "round", "soft", "friendly", "rund", "freundlich"],
        &[
            "nunito",
            "quicksand",
            "varela-round",
            "comfortaa",
            "fredoka",
            "baloo-2",
            "m-plus-rounded-1c",
        ],
    ),
    (
        &[
            "elegant",
            "luxury",
            "luxurious",
            "fashion",
            "refined",
            "edel",
        ],
        &[
            "playfair-display",
            "cormorant-garamond",
            "cinzel",
            "bodoni-moda",
            "dm-serif-display",
            "libre-baskerville",
            "italiana",
            "marcellus",
            "prata",
        ],
    ),
    (
        &[
            "handwritten",
            "handwriting",
            "script",
            "brush",
            "signature",
            "handschrift",
            "handgeschrieben",
        ],
        &[
            "dancing-script",
            "caveat",
            "pacifico",
            "great-vibes",
            "satisfy",
            "sacramento",
            "allura",
            "kalam",
            "shadows-into-light",
            "indie-flower",
            "permanent-marker",
            "homemade-apple",
        ],
    ),
    (
        &["modern", "clean", "minimal", "geometric", "tech"],
        &[
            "inter",
            "montserrat",
            "poppins",
            "dm-sans",
            "manrope",
            "space-grotesk",
            "plus-jakarta-sans",
            "outfit",
            "work-sans",
            "sora",
        ],
    ),
    (
        &["bold", "heavy", "strong", "loud", "fett", "kräftig"],
        &[
            "anton",
            "bebas-neue",
            "archivo-black",
            "oswald",
            "montserrat",
            "poppins",
        ],
    ),
];

/// Catalog font ids of the fonts Ecru bundles (`src/data/fonts.json`), so they count as installed.
const BUNDLED: [&str; 12] = [
    "fraunces",
    "inter",
    "playfair-display",
    "bebas-neue",
    "montserrat",
    "poppins",
    "oswald",
    "dm-serif-display",
    "space-grotesk",
    "caveat",
    "anton",
    "lora",
];

fn words(q: &str) -> Vec<String> {
    q.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_owned)
        .collect()
}

/// How well a font fits a query (0: not at all). Names first, then the description.
pub fn score(f: &CatalogFont, query: &str) -> i64 {
    let key = fonts::norm(query);
    let name = fonts::norm(&f.family);
    if key.is_empty() {
        return 0;
    }
    if name == key || fonts::norm(&f.id) == key {
        return 1000;
    }
    if key.len() >= 4 && name.starts_with(&key) {
        return 800 - name.len() as i64;
    }
    if key.len() >= 5 && fonts::distance(&key, &name) <= (key.len() / 5).max(1) {
        return 700;
    }
    let ws = words(query);
    let mut s = 0;
    for (category, list) in CATEGORIES {
        if ws.iter().any(|w| list.contains(&w.as_str())) && f.category == category {
            s += 40;
        }
    }
    for (trait_words, known) in TRAITS {
        if !ws.iter().any(|w| trait_words.contains(&w.as_str())) {
            continue;
        }
        if let Some(i) = known.iter().position(|k| *k == f.id) {
            s += 60 - i as i64 * 2;
        }
        let fam = f.family.to_lowercase();
        if ws
            .iter()
            .any(|w| trait_words.contains(&w.as_str()) && fam.contains(w.as_str()))
        {
            s += 30;
        }
    }
    // A word of the family name in the query ("garamond", "gothic").
    let fam_words = words(&f.family);
    if ws
        .iter()
        .any(|w| w.len() >= 4 && fam_words.iter().any(|x| x == w))
    {
        s += 50;
    }
    if s > 0 {
        if f.variable {
            s += 3;
        }
        if ws
            .iter()
            .any(|w| ["bold", "heavy", "fett"].contains(&w.as_str()))
            && f.weights.iter().any(|w| *w >= 800)
        {
            s += 5;
        }
    }
    s
}

/// Candidates for a query: installed fonts first (bundled, imported, from the catalog), then the
/// catalog, best first; at most `limit`.
pub fn search(
    installed: &[FontInfo],
    catalog: &[CatalogFont],
    query: &str,
    category: Option<&str>,
    limit: usize,
) -> Vec<Value> {
    let is_installed = |f: &CatalogFont| -> Option<String> {
        if BUNDLED.contains(&f.id.as_str()) && installed.iter().any(|i| i.id == f.id) {
            return Some(f.id.clone());
        }
        let id = font_id(&f.id);
        installed.iter().any(|i| i.id == id).then_some(id)
    };
    let mut hits: Vec<(i64, Value)> = catalog
        .iter()
        .filter(|f| category.is_none_or(|c| f.category == c))
        .filter_map(|f| {
            let s = score(f, query);
            if s <= 0 && !(query.trim().is_empty() && category.is_some()) {
                return None;
            }
            let inst = is_installed(f);
            let v = json!({
                "name": f.family,
                "font": inst.clone().unwrap_or_else(|| font_id(&f.id)),
                "installed": inst.is_some(),
                "category": f.category,
                "licence": f.license,
                "variable": f.variable,
                "weights": f.weights,
                "catalog_id": f.id,
            });
            Some((s + if inst.is_some() { 15 } else { 0 }, v))
        })
        .collect();
    // Imported fonts the catalog does not know, by name.
    if let Some((id, _)) = fonts::lookup(installed, query)
        && let Some(f) = installed
            .iter()
            .find(|f| f.id == id && f.source.is_empty() && f.kind == "user")
    {
        hits.push((
            900,
            json!({ "name": f.label, "font": f.id, "installed": true, "category": "imported" }),
        ));
    }
    hits.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1["name"].as_str().cmp(&b.1["name"].as_str()))
    });
    hits.into_iter().take(limit).map(|(_, v)| v).collect()
}

/// What to download for a font: (url, weight descriptor, style, unicode range) per file.
pub fn plan_faces(detail: &Value, needed: &[u32]) -> Vec<(String, String, String, String)> {
    let id = detail["id"].as_str().unwrap_or_default();
    let version = detail["npmVersion"].as_str().unwrap_or("latest");
    let subsets: Vec<&str> = SUBSETS
        .into_iter()
        .filter(|s| {
            detail["subsets"]
                .as_array()
                .is_some_and(|l| l.iter().any(|x| x == s))
        })
        .collect();
    let range = |s: &str| {
        detail["unicodeRange"][s]
            .as_str()
            .unwrap_or_default()
            .to_owned()
    };
    let weights: Vec<u32> = detail["weights"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|w| w.as_u64().map(|w| w as u32))
        .collect();
    let mut out = Vec::new();
    if detail["variable"].as_bool().unwrap_or(false) || detail["variable"].is_object() {
        let (lo, hi) = (
            weights.iter().min().copied().unwrap_or(400),
            weights.iter().max().copied().unwrap_or(400),
        );
        let styles: Vec<&str> = ["normal", "italic"]
            .into_iter()
            .filter(|st| {
                detail["styles"]
                    .as_array()
                    .is_some_and(|l| l.iter().any(|x| x == st))
            })
            .collect();
        for st in styles {
            for s in &subsets {
                out.push((
                    format!("{CDN}{id}:vf@{version}/{s}-wght-{st}.woff2"),
                    if lo == hi {
                        lo.to_string()
                    } else {
                        format!("{lo} {hi}")
                    },
                    st.to_owned(),
                    range(s),
                ));
            }
        }
        return out;
    }
    let mut want: Vec<u32> = Vec::new();
    for w in [400, 700].iter().chain(needed) {
        if let Some(n) = weights.iter().min_by_key(|x| x.abs_diff(*w))
            && !want.contains(n)
        {
            want.push(*n);
        }
    }
    for w in want {
        for s in &subsets {
            if let Some(u) =
                detail["variants"][w.to_string()]["normal"][*s]["url"]["woff2"].as_str()
            {
                out.push((u.to_owned(), w.to_string(), "normal".into(), range(s)));
            }
        }
    }
    out
}

fn allowed(url: &str) -> bool {
    url.strip_prefix("https://")
        .and_then(|r| r.split('/').next())
        .is_some_and(|h| HOSTS.contains(&h))
}

async fn get(core: &Core, url: &str) -> Result<reqwest::Response, String> {
    if !allowed(url) {
        return Err(format!("font host not allowed: {url}"));
    }
    let r = core
        .http
        .get(url)
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|e| format!("the font catalog is not reachable ({e}); check the connection"))?;
    if !r.status().is_success() {
        return Err(format!(
            "the font catalog answered HTTP {}",
            r.status().as_u16()
        ));
    }
    Ok(r)
}

type Memo = Mutex<Option<Arc<Vec<CatalogFont>>>>;
static MEMO: Memo = Mutex::new(None);

#[derive(Serialize, Deserialize)]
struct Cached {
    fetched_at: i64,
    fonts: Vec<CatalogFont>,
}

/// The catalog without going online: memory, else the cache file (any age).
pub fn cached(core: &Core) -> Option<Arc<Vec<CatalogFont>>> {
    if let Some(c) = MEMO.lock().unwrap().clone() {
        return Some(c);
    }
    let c: Cached = serde_json::from_slice(&std::fs::read(core.data.join(CACHE)).ok()?).ok()?;
    let list = Arc::new(c.fonts);
    *MEMO.lock().unwrap() = Some(list.clone());
    Some(list)
}

/// The catalog, refreshed when the cache is older than a week (a stale cache beats no catalog).
pub async fn catalog(core: &Core) -> Result<Arc<Vec<CatalogFont>>, String> {
    let path = core.data.join(CACHE);
    let fresh = std::fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice::<Cached>(&b).ok())
        .filter(|c| crate::templates::now_ms() - c.fetched_at < WEEK_MS);
    if let Some(c) = fresh {
        if let Some(m) = MEMO.lock().unwrap().clone() {
            return Ok(m);
        }
        let list = Arc::new(c.fonts);
        *MEMO.lock().unwrap() = Some(list.clone());
        return Ok(list);
    }
    let fetched = async {
        let body = get(core, API)
            .await?
            .text()
            .await
            .map_err(|e| e.to_string())?;
        parse(&body)
    }
    .await;
    match fetched {
        Ok(fonts) => {
            let c = Cached {
                fetched_at: crate::templates::now_ms(),
                fonts,
            };
            if let Ok(b) = serde_json::to_vec(&c) {
                let _ = std::fs::write(&path, b);
            }
            let list = Arc::new(c.fonts);
            *MEMO.lock().unwrap() = Some(list.clone());
            Ok(list)
        }
        Err(e) => cached(core).ok_or(e),
    }
}

/// `search_fonts` (chat and MCP): installed fonts and the online catalog.
pub async fn tool(core: &Core, args: &Value) -> Result<Value, String> {
    let query = args["query"].as_str().unwrap_or_default();
    let category = args["category"].as_str().filter(|c| !c.is_empty());
    let installed = {
        let conn = core.db.lock().unwrap();
        fonts::all(&conn, &core.data).map_err(|e| e.to_string())?
    };
    let (list, note) = match catalog(core).await {
        Ok(c) => (c, None),
        Err(e) => (Arc::new(Vec::new()), Some(e)),
    };
    let fonts = search(&installed, &list, query, category, 8);
    let mut v = json!({
        "fonts": fonts,
        "next": "Use a result's `font` in text ops. Fonts that are not installed yet are downloaded (free) when the user runs the plan or when you preview it.",
    });
    if let Some(e) = note {
        v["catalog_error"] = json!(e);
    }
    Ok(v)
}

/// Downloads a catalog font into the user fonts dir and registers it; returns it when it is there.
pub async fn install(core: &Core, catalog_id: &str, needed: &[u32]) -> Result<FontInfo, String> {
    let id = font_id(catalog_id);
    let have = |core: &Core| {
        let conn = core.db.lock().unwrap();
        fonts::all(&conn, &core.data)
            .ok()
            .and_then(|l| l.into_iter().find(|f| f.id == id && !f.missing))
    };
    if let Some(f) = have(core) {
        return Ok(f);
    }
    let detail: Value = get(core, &format!("{API}/{catalog_id}"))
        .await?
        .json()
        .await
        .map_err(|e| format!("font catalog: {e}"))?;
    let licence = detail["license"].as_str().unwrap_or_default();
    if !open_licence(licence) {
        return Err(format!(
            "{catalog_id} has the licence {licence}; Ecru only installs open-licence fonts"
        ));
    }
    let faces = plan_faces(&detail, needed);
    if faces.is_empty() {
        return Err(format!("{catalog_id} has no latin files"));
    }
    let dir = core.data.join("fonts");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut stored = Vec::new();
    for (i, (url, weight, style, range)) in faces.iter().enumerate() {
        let bytes = get(core, url)
            .await?
            .bytes()
            .await
            .map_err(|e| format!("font download: {e}"))?;
        if bytes.len() > MAX_FILE || !bytes.starts_with(b"wOF2") {
            return Err(format!("{catalog_id}: the download is not a WOFF2 font"));
        }
        let file = format!("{id}-{i}.woff2");
        std::fs::write(dir.join(&file), &bytes).map_err(|e| e.to_string())?;
        stored.push(json!({ "file": file, "weight": weight, "style": style, "range": range }));
    }
    let family = detail["family"].as_str().unwrap_or(catalog_id).to_owned();
    let first = stored[0]["file"].as_str().unwrap_or_default().to_owned();
    {
        let conn = core.db.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO fonts (id, family, file, added_at, faces, source) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![
                id,
                family,
                first,
                crate::templates::now_ms(),
                Value::Array(stored).to_string(),
                format!("fontsource:{catalog_id}")
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    have(core).ok_or_else(|| "the font was not saved".into())
}

/// Installs the catalog fonts a plan names (by installed id); returns their families.
pub async fn install_all(core: &Core, ids: &[String]) -> Result<(), String> {
    for id in ids {
        let Some(f) = cached(core).and_then(|c| by_font_id(&c, id).cloned()) else {
            continue;
        };
        install(core, &f.id, &[])
            .await
            .map_err(|e| format!("font {}: {e}", f.family))?;
    }
    Ok(())
}

/// Catalog fonts that `ops` name but that are not installed yet (installed ids).
pub fn missing_in(core: &Core, ops: &[Value], installed: &[FontInfo]) -> Vec<String> {
    let Some(cat) = cached(core) else {
        return Vec::new();
    };
    let mut out: Vec<String> = Vec::new();
    for o in ops {
        if let Some(f) = o.get("font").and_then(Value::as_str)
            && !installed.iter().any(|i| i.id == f && !i.missing)
            && by_font_id(&cat, f).is_some()
            && !out.iter().any(|x| x == f)
        {
            out.push(f.to_owned());
        }
    }
    out
}

/// A loose font name that is not installed but in the (cached) catalog → its installed id.
pub fn resolve_name(core: &Core, name: &str) -> Option<String> {
    let cat = cached(core)?;
    if by_font_id(&cat, name).is_some() {
        return Some(name.to_owned());
    }
    // Weight words ("dancing script bold") are not part of the name.
    let plain: Vec<&str> = name
        .split_whitespace()
        .filter(|w| {
            !w.chars().all(|c| c.is_ascii_digit())
                && ![
                    "bold", "light", "regular", "medium", "black", "thin", "semibold", "italic",
                ]
                .contains(&w.to_lowercase().as_str())
        })
        .collect();
    find(&cat, &plain.join(" ")).map(|f| font_id(&f.id))
}

#[tauri::command]
pub async fn font_search(
    app: AppHandle,
    query: String,
    category: Option<String>,
) -> Result<Value, String> {
    tool(
        &app.state::<Core>(),
        &json!({ "query": query, "category": category }),
    )
    .await
}

#[tauri::command]
pub async fn font_install(app: AppHandle, catalog_id: String) -> Result<FontInfo, String> {
    install(&app.state::<Core>(), &catalog_id, &[]).await
}

/// The latin regular file of a catalog font, to show a sample before installing it.
#[tauri::command]
pub async fn font_sample(
    app: AppHandle,
    catalog_id: String,
) -> Result<tauri::ipc::Response, String> {
    let core = app.state::<Core>();
    let cat = catalog(&core).await?;
    let f = cat
        .iter()
        .find(|f| f.id == catalog_id)
        .ok_or_else(|| format!("no font `{catalog_id}` in the catalog"))?;
    let w = f
        .weights
        .iter()
        .min_by_key(|w| w.abs_diff(400))
        .copied()
        .unwrap_or(400);
    let url = format!("{CDN}{}@latest/latin-{w}-normal.woff2", f.id);
    let bytes = get(&core, &url)
        .await?
        .bytes()
        .await
        .map_err(|e| e.to_string())?;
    if bytes.len() > MAX_FILE || !bytes.starts_with(b"wOF2") {
        return Err("the sample is not a WOFF2 font".into());
    }
    Ok(tauri::ipc::Response::new(bytes.to_vec()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Vec<CatalogFont> {
        parse(include_str!("../tests/fixtures/fontsource-catalog.json")).unwrap()
    }

    fn names(v: &[Value]) -> Vec<&str> {
        v.iter().filter_map(|x| x["name"].as_str()).collect()
    }

    #[test]
    fn the_catalog_keeps_open_licence_latin_fonts() {
        let c = fixture();
        assert!(c.iter().any(|f| f.id == "dancing-script"));
        // "OFL-1.1 AND CC-BY-4.0" and icon fonts are left out.
        assert!(!c.iter().any(|f| f.id == "pass-a38"));
        assert!(!c.iter().any(|f| f.category == "icons"));
        assert!(open_licence("OFL-1.1") && open_licence("Apache-2.0") && open_licence("mit"));
        assert!(!open_licence("OFL-1.1 AND CC-BY-4.0") && !open_licence(""));
        assert_eq!(font_id("dancing-script"), "user-fsdancingscript");
        assert!(fonts::valid_id(&font_id("m-plus-rounded-1c")));
        assert_eq!(
            by_font_id(&c, "user-fsdancingscript").map(|f| f.id.as_str()),
            Some("dancing-script")
        );
    }

    #[test]
    fn search_ranks_names_typos_and_descriptions() {
        let c = fixture();
        let installed = fonts::builtin().to_vec();
        let s = |q: &str| search(&installed, &c, q, None, 5);
        assert_eq!(names(&s("Dancing Script"))[0], "Dancing Script");
        assert_eq!(names(&s("dancing scirpt"))[0], "Dancing Script");
        assert_eq!(names(&s("Pacifco"))[0], "Pacifico");
        let hand = s("something handwritten");
        assert_eq!(names(&hand)[0], "Caveat", "bundled first: {hand:?}");
        assert_eq!(hand[0]["installed"], true);
        assert_eq!(hand[0]["font"], "caveat");
        assert!(names(&hand).contains(&"Dancing Script"));
        assert_eq!(hand[1]["installed"], false);
        assert_eq!(hand[1]["font"], "user-fsdancingscript");
        let elegant = s("elegant serif");
        let elegant = names(&elegant);
        assert!(elegant.contains(&"Playfair Display") && elegant.contains(&"Cormorant Garamond"));
        assert!(!elegant.contains(&"Pacifico"));
        let condensed = s("bold condensed");
        let condensed = names(&condensed);
        assert!(
            ["Oswald", "Bebas Neue", "Anton"]
                .iter()
                .all(|n| condensed.contains(n)),
            "{condensed:?}"
        );
        assert!(names(&s("rounded")).contains(&"Nunito"));
        let mono = search(&installed, &c, "", Some("monospace"), 8);
        assert!(names(&mono).contains(&"JetBrains Mono"));
        assert!(mono.iter().all(|f| f["category"] == "monospace"));
        assert!(s("zzzzqqq").is_empty());
    }

    #[test]
    fn install_plans_variable_or_the_needed_weights() {
        let vf: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/fontsource-dancing-script.json"
        ))
        .unwrap();
        let faces = plan_faces(&vf, &[]);
        assert_eq!(faces.len(), 2, "{faces:?}");
        assert_eq!(
            faces[0].0,
            "https://cdn.jsdelivr.net/fontsource/fonts/dancing-script:vf@5.3.1/latin-wght-normal.woff2"
        );
        assert_eq!(
            (faces[0].1.as_str(), faces[0].2.as_str()),
            ("400 700", "normal")
        );
        assert!(faces[1].0.ends_with("/latin-ext-wght-normal.woff2"));
        assert!(faces[1].3.starts_with("U+0100"));
        let st: Value =
            serde_json::from_str(include_str!("../tests/fixtures/fontsource-anton.json")).unwrap();
        let faces = plan_faces(&st, &[900]);
        // Anton has only 400: one weight, two subsets.
        assert_eq!(faces.len(), 2, "{faces:?}");
        assert!(faces.iter().all(|f| f.1 == "400" && allowed(&f.0)));
        assert!(!allowed("https://evil.example/x.woff2"));
        assert!(!allowed("http://cdn.jsdelivr.net/x"));
    }
}
