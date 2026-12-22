//! SVG studio (feedback H): vector assets in the router library, checked by the one sanitizer
//! (`sanitize.rs`) before they are stored or shown, rendered with resvg (previews, PNG export,
//! hit-testing for click-to-select), edited with JSON operations (`edit.rs`) and made from images by
//! VTracer. The WebView only ever sees sanitized SVG through `<img>` (media:// or a PNG data URL).

#[cfg(test)]
mod compare;
pub mod edit;
pub mod sanitize;

use std::{
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
};

use base64::Engine;
use resvg::{tiny_skia, usvg};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{
    AppHandle, Manager,
    http::{Response, StatusCode, header},
};

use crate::{Core, db, jobs, library};
use edit::Op;
use sanitize::El;

pub const MIME: &str = "image/svg+xml";
/// Long side of library thumbnails and of the editor preview.
const THUMB: u32 = 512;
const PREVIEW: u32 = 1024;
const EXPORT_MAX: u32 = 8192;
/// Vectorizer input is scaled down to this long side: detail beyond it only adds paths.
const TRACE_MAX: u32 = 1024;

/// System fonts, loaded once (texts render with what the machine has).
fn fonts() -> Arc<usvg::fontdb::Database> {
    static DB: OnceLock<Arc<usvg::fontdb::Database>> = OnceLock::new();
    DB.get_or_init(|| {
        let mut db = usvg::fontdb::Database::new();
        db.load_system_fonts();
        fill_generic_families(&mut db);
        Arc::new(db)
    })
    .clone()
}

/// The generic families default to Microsoft fonts (Times New Roman, Arial, …). Most Linux systems
/// have none of them, and text without a match is dropped: point them at an installed font instead.
fn fill_generic_families(db: &mut usvg::fontdb::Database) {
    use usvg::fontdb::Family;
    let has = |db: &usvg::fontdb::Database, name: &str| {
        db.faces()
            .any(|f| f.families.iter().any(|(n, _)| n.eq_ignore_ascii_case(name)))
    };
    let pick = |db: &usvg::fontdb::Database, wanted: &[&str]| {
        wanted
            .iter()
            .find(|n| has(db, n))
            .map(|n| (*n).to_owned())
            .or_else(|| {
                db.faces()
                    .find_map(|f| f.families.first().map(|(n, _)| n.clone()))
            })
    };
    const SERIF: &[&str] = &["Liberation Serif", "Noto Serif", "DejaVu Serif"];
    const SANS: &[&str] = &["Liberation Sans", "Noto Sans", "DejaVu Sans", "Ubuntu"];
    const MONO: &[&str] = &["Liberation Mono", "Noto Sans Mono", "DejaVu Sans Mono"];
    let missing = |db: &usvg::fontdb::Database, family: Family| !has(db, db.family_name(&family));
    if missing(db, Family::Serif)
        && let Some(name) = pick(db, &[SERIF, SANS].concat())
    {
        db.set_serif_family(name);
    }
    if missing(db, Family::SansSerif)
        && let Some(name) = pick(db, SANS)
    {
        db.set_sans_serif_family(name);
    }
    if missing(db, Family::Monospace)
        && let Some(name) = pick(db, MONO)
    {
        db.set_monospace_family(name);
    }
}

fn options() -> usvg::Options<'static> {
    usvg::Options {
        fontdb: fonts(),
        ..Default::default()
    }
}

/// Parses already sanitized markup for rendering.
fn tree(code: &str) -> Result<usvg::Tree, String> {
    usvg::Tree::from_str(code, &options()).map_err(|e| format!("cannot render the SVG: {e}"))
}

/// Pixel size for a render whose long side is `long` (or exactly `width` wide when given).
fn fit(size: usvg::Size, long: u32) -> (u32, u32) {
    let (w, h) = (size.width(), size.height());
    let s = long as f32 / w.max(h);
    (
        ((w * s).round() as u32).max(1),
        ((h * s).round() as u32).max(1),
    )
}

fn render(t: &usvg::Tree, w: u32, h: u32) -> Result<tiny_skia::Pixmap, String> {
    let mut pix = tiny_skia::Pixmap::new(w, h).ok_or("bad render size")?;
    let size = t.size();
    let tf = tiny_skia::Transform::from_scale(w as f32 / size.width(), h as f32 / size.height());
    resvg::render(t, tf, &mut pix.as_mut());
    Ok(pix)
}

fn png(code: &str, long: u32) -> Result<Vec<u8>, String> {
    let t = tree(code)?;
    let (w, h) = fit(t.size(), long);
    render(&t, w, h)?.encode_png().map_err(|e| e.to_string())
}

fn data_url(png: &[u8]) -> String {
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png)
    )
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    pub width: f64,
    pub height: f64,
    pub view_box: Option<String>,
    pub elements: usize,
    pub bytes: usize,
}

fn info(root: &El, code: &str, t: &usvg::Tree) -> Info {
    Info {
        width: t.size().width() as f64,
        height: t.size().height() as f64,
        view_box: root.attr("viewBox").map(str::to_owned),
        elements: root.count(),
        bytes: code.len(),
    }
}

/// Everything the editor shows for one state of a document.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Doc {
    pub code: String,
    pub info: Info,
    /// PNG data URL; the SVG itself is never put into the DOM.
    pub preview: String,
    pub palette: Vec<edit::Swatch>,
    pub texts: Vec<edit::TextInfo>,
    pub elements: Vec<edit::ElementInfo>,
    /// Set when the input lost something in sanitizing (scripts, external links, …).
    pub cleaned: bool,
    pub applied: Option<edit::Applied>,
}

fn doc_of(root: &El, cleaned: bool, applied: Option<edit::Applied>) -> Result<Doc, String> {
    let code = sanitize::serialize(root);
    let t = tree(&code)?;
    let (w, h) = fit(t.size(), PREVIEW);
    let preview = data_url(&render(&t, w, h)?.encode_png().map_err(|e| e.to_string())?);
    Ok(Doc {
        info: info(root, &code, &t),
        preview,
        palette: edit::palette(root),
        texts: edit::texts(root),
        elements: edit::elements(root),
        code,
        cleaned,
        applied,
    })
}

/// Pulls the SVG out of an LLM answer (or takes the input as is) and sanitizes it.
fn check_text(code: &str) -> Result<(El, bool), String> {
    let src = edit::extract_svg(code).unwrap_or(code);
    let (root, dropped) = sanitize::parse_counted(src)?;
    tree(&sanitize::serialize(&root))?;
    Ok((root, dropped > 0))
}

#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub width: f64,
    pub height: f64,
    pub source: String,
    pub parent: Option<String>,
}

fn row(conn: &Connection, asset_id: &str) -> rusqlite::Result<Option<Row>> {
    conn.query_row(
        "SELECT width, height, source, parent_asset_id FROM svg_assets WHERE asset_id = ?1",
        [asset_id],
        |r| {
            Ok(Row {
                width: r.get(0)?,
                height: r.get(1)?,
                source: r.get(2)?,
                parent: r.get(3)?,
            })
        },
    )
    .optional()
}

fn save_row(
    conn: &Connection,
    asset_id: &str,
    i: &Info,
    source: &str,
    parent: Option<&str>,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO svg_assets (id, asset_id, width, height, view_box, elements, source, parent_asset_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT (asset_id) DO UPDATE SET width = excluded.width, height = excluded.height,
           view_box = excluded.view_box, elements = excluded.elements,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
        rusqlite::params![
            uuid::Uuid::new_v4().to_string(),
            asset_id,
            i.width,
            i.height,
            i.view_box,
            i.elements as i64,
            source,
            parent
        ],
    )?;
    Ok(())
}

/// Router SVGs: imported as `.svg` (no MIME in router v0.1.0) or provider output typed `image/svg+xml`.
pub fn is_svg(asset: &Value) -> bool {
    asset["mime"].as_str() == Some(MIME)
        || asset["path"]
            .as_str()
            .is_some_and(|p| p.to_ascii_lowercase().ends_with(".svg"))
}

pub fn is_svg_file(file: &Path, mime: &str) -> bool {
    mime == MIME
        || file
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("svg"))
}

/// Gives a router SVG asset what the UI expects of an image: MIME, size and a preview.
pub fn decorate(asset: &mut Value, r: &Row) {
    asset["mime"] = json!(MIME);
    asset["width"] = json!(r.width.round() as i64);
    asset["height"] = json!(r.height.round() as i64);
    // media.rs renders SVG previews itself; any non-null value makes the UI ask for one.
    asset["preview"] = json!("svg");
    asset["svg_source"] = json!(r.source);
}

/// Sanitizes a router SVG file in place (provider output, files from before the SVG studio) and
/// records it. Router v0.1.0 stores provider output before Ecru sees it, so this runs as soon as a
/// job's outputs arrive and again for anything unknown when the library loads.
pub(crate) fn adopt(conn: &Connection, asset: &Value, source: &str) -> Result<Row, String> {
    let id = asset["id"].as_str().ok_or("asset without id")?;
    let path = asset["path"].as_str().ok_or("asset without file")?;
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if meta.len() as usize > sanitize::MAX_INPUT {
        return Err("SVG is too large".into());
    }
    let raw = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    let root = sanitize::parse(&raw)?;
    let code = sanitize::serialize(&root);
    if code != raw {
        std::fs::write(path, &code).map_err(|e| e.to_string())?;
    }
    let i = info(&root, &code, &tree(&code)?);
    save_row(conn, id, &i, source, None).map_err(|e| e.to_string())?;
    Ok(Row {
        width: i.width,
        height: i.height,
        source: source.to_owned(),
        parent: None,
    })
}

/// Decorates the SVG items of a library load or a finished job; unknown ones are adopted first.
/// A file that fails to sanitize is emptied, so it can never be shown raw.
pub fn decorate_items(core: &Core, items: &mut [library::Item]) {
    let conn = core.db.lock().unwrap();
    for it in items.iter_mut() {
        let Some(a) = it.asset.as_mut().filter(|a| is_svg(a)) else {
            continue;
        };
        let known = a["id"]
            .as_str()
            .and_then(|id| row(&conn, id).ok().flatten());
        let source = if it.job.is_some() { "model" } else { "import" };
        let r = match known {
            Some(r) => Ok(r),
            None => adopt(&conn, a, source),
        };
        match r {
            Ok(r) => decorate(a, &r),
            Err(e) => {
                log::warn!("SVG asset {}: {e}", a["id"]);
                if let Some(p) = a["path"].as_str() {
                    let _ = std::fs::write(p, "");
                }
            }
        }
    }
}

/// Imports sanitized markup into the router library, records it and files it into the project.
async fn store(
    core: &Core,
    root: &El,
    source: &str,
    prompt: &str,
    parent: Option<(&str, &str)>,
    project: Option<&str>,
) -> Result<library::Item, String> {
    let code = sanitize::serialize(root);
    let i = info(root, &code, &tree(&code)?);
    let tmp = std::env::temp_dir().join(format!("ecru-svg-{}.svg", uuid::Uuid::new_v4()));
    tokio::fs::write(&tmp, &code)
        .await
        .map_err(|e| e.to_string())?;
    let v = jobs::router(
        core,
        reqwest::Method::POST,
        "/v1/assets",
        Some(&json!({ "path": tmp, "prompt": prompt })),
    )
    .await;
    let _ = tokio::fs::remove_file(&tmp).await;
    let v = v?;
    let mut asset = if v["asset"].is_object() {
        v["asset"].clone()
    } else {
        v
    };
    let id = asset["id"].as_str().ok_or("router:no asset id")?.to_owned();
    let mut collections = Vec::new();
    if let Some(p) = project {
        crate::organize::collection_at(
            &core.http,
            &core.sidecar.base_url().unwrap_or_default(),
            p,
            std::slice::from_ref(&id),
            true,
        )
        .await?;
        collections.push(p.to_owned());
    }
    let refs: Vec<db::Thread> = parent
        .map(|(src, role)| db::Thread {
            source_asset_id: src.to_owned(),
            role: role.to_owned(),
            slot_field: Some(source.to_owned()),
        })
        .into_iter()
        .collect();
    {
        let conn = core.db.lock().unwrap();
        save_row(&conn, &id, &i, source, parent.map(|p| p.0)).map_err(|e| e.to_string())?;
        db::add_thread_roles(&conn, &id, &refs).map_err(|e| e.to_string())?;
        if let Some(p) = project {
            db::add_project(&conn, p).map_err(|e| e.to_string())?;
        }
    }
    decorate(
        &mut asset,
        &Row {
            width: i.width,
            height: i.height,
            source: source.to_owned(),
            parent: parent.map(|p| p.0.to_owned()),
        },
    );
    let item = library::Item {
        created_at: asset["created_at"].as_i64().unwrap_or(0) * 1000,
        id,
        asset: Some(asset),
        job: None,
        refs,
        loras: Vec::new(),
        collections,
    };
    core.library.upsert(std::slice::from_ref(&item));
    Ok(item)
}

/// A dropped or picked `.svg` (library import): sanitized, then stored like any SVG asset.
pub async fn import_bytes(core: &Core, bytes: &[u8], name: &str) -> Result<library::Item, String> {
    if bytes.len() > sanitize::MAX_INPUT {
        return Err(format!(
            "SVG is larger than {} MB",
            sanitize::MAX_INPUT >> 20
        ));
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "SVG is not UTF-8 text")?;
    let root = sanitize::parse(text)?;
    store(core, &root, "import", name, None, None).await
}

/// File of a router asset (checked to sit in the router home), read with a size cap.
async fn asset_file(core: &Core, id: &str) -> Result<(Vec<u8>, Value), String> {
    let a = jobs::router(
        core,
        reqwest::Method::GET,
        &format!("/v1/assets/{}", library::encode(id)),
        None,
    )
    .await?;
    let path = PathBuf::from(a["path"].as_str().ok_or("asset has no file")?);
    let root = core.data.join("router");
    let inside = match (path.canonicalize(), root.canonicalize()) {
        (Ok(p), Ok(r)) => p.starts_with(r),
        _ => false,
    };
    if !inside {
        return Err("asset file is outside the library".into());
    }
    let meta = tokio::fs::metadata(&path)
        .await
        .map_err(|e| e.to_string())?;
    if meta.len() > 64 << 20 {
        return Err("file is too large".into());
    }
    let bytes = tokio::fs::read(&path).await.map_err(|e| e.to_string())?;
    Ok((bytes, a))
}

fn status(code: StatusCode) -> Response<Vec<u8>> {
    Response::builder()
        .status(code)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(Vec::new())
        .unwrap()
}

/// `asset`: the sanitized SVG (sanitized again on every read, whatever is on disk) with a CSP that
/// forbids scripts even if the file is opened directly. `preview`: a PNG rendered once and cached.
pub async fn serve(endpoint: &str, id: &str, file: &Path, root: &Path) -> Response<Vec<u8>> {
    let inside = match (file.canonicalize(), root.canonicalize()) {
        (Ok(p), Ok(r)) => p.starts_with(r),
        _ => false,
    };
    if !inside {
        return status(StatusCode::FORBIDDEN);
    }
    let file = file.to_path_buf();
    let cache = root
        .parent()
        .unwrap_or(root)
        .join("svg-previews")
        .join(format!("{id}.png"));
    let preview = endpoint == "preview";
    let made = tokio::task::spawn_blocking(move || -> Result<(Vec<u8>, &'static str), String> {
        if preview && let Ok(b) = std::fs::read(&cache) {
            return Ok((b, "image/png"));
        }
        let raw = std::fs::read_to_string(&file).map_err(|e| e.to_string())?;
        let code = sanitize::sanitize(&raw)?;
        if !preview {
            return Ok((code.into_bytes(), MIME));
        }
        let b = png(&code, THUMB)?;
        if let Some(dir) = cache.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(&cache, &b);
        Ok((b, "image/png"))
    })
    .await;
    match made {
        Ok(Ok((body, mime))) => Response::builder()
            .header(header::CONTENT_TYPE, mime)
            .header(header::CONTENT_LENGTH, body.len())
            .header(
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
            )
            .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
            // SVG logos are drawn into a canvas (local edits, templates), which needs CORS.
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CACHE_CONTROL, "max-age=31536000, immutable")
            .body(body)
            .unwrap(),
        Ok(Err(e)) => {
            log::warn!("SVG {id}: {e}");
            status(StatusCode::UNPROCESSABLE_ENTITY)
        }
        Err(_) => status(StatusCode::INTERNAL_SERVER_ERROR),
    }
}

/// Topmost element whose bounding box contains `(x, y)` (fractions of the rendered size).
pub fn hit(root: &El, x: f64, y: f64) -> Result<Option<String>, String> {
    fn stamp(e: &mut El) {
        let key = e.key.clone();
        e.set_attr("id", Some(&key));
        for k in &mut e.kids {
            if let sanitize::Kid::El(c) = k {
                stamp(c);
            }
        }
    }
    // Keys are the existing ids or `@n`, so stamping them as ids keeps every `#id` reference intact.
    let mut copy = root.clone();
    stamp(&mut copy);
    let t = tree(&sanitize::serialize(&copy))?;
    let (px, py) = (
        (x * t.size().width() as f64) as f32,
        (y * t.size().height() as f64) as f32,
    );
    fn walk(g: &usvg::Group, owner: &str, px: f32, py: f32, best: &mut Option<String>) {
        for n in g.children() {
            let id = if n.id().is_empty() { owner } else { n.id() };
            match n {
                usvg::Node::Group(c) => walk(c, id, px, py, best),
                _ => {
                    if let Some(b) = n.abs_bounding_box()
                        && px >= b.left()
                        && px <= b.right()
                        && py >= b.top()
                        && py <= b.bottom()
                        && !id.is_empty()
                    {
                        *best = Some(id.to_owned());
                    }
                }
            }
        }
    }
    let mut best = None;
    walk(t.root(), "", px, py, &mut best);
    Ok(best)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Trace {
    /// `logo` (flat colour), `illustration`, `lineart` (black and white).
    pub preset: String,
    /// Colour count for the colour presets (2…64).
    pub colors: Option<usize>,
    /// Speckle filter in pixels (0…64).
    pub speckle: Option<usize>,
    /// `spline` (smooth), `polygon`, `pixel`.
    pub mode: Option<String>,
}

pub fn trace_config(t: &Trace) -> Result<vtracer::Config, String> {
    let mut cfg = match t.preset.as_str() {
        "logo" => vtracer::Config {
            max_colors: Some(8),
            ..vtracer::Config::from_preset(vtracer::Preset::Poster)
        },
        "illustration" => vtracer::Config {
            max_colors: Some(24),
            filter_speckle: 6,
            ..vtracer::Config::from_preset(vtracer::Preset::Poster)
        },
        "lineart" => vtracer::Config::from_preset(vtracer::Preset::Bw),
        p => return Err(format!("unknown preset `{p}`")),
    };
    if let Some(c) = t.colors
        && t.preset != "lineart"
    {
        cfg.max_colors = Some(c.clamp(2, 64));
    }
    if let Some(s) = t.speckle {
        cfg.filter_speckle = s.min(64);
    }
    cfg.mode = match t.mode.as_deref().unwrap_or("spline") {
        "spline" => vtracer::FitMode::Spline,
        "polygon" => vtracer::FitMode::Polygon,
        "pixel" => vtracer::FitMode::Pixel,
        m => return Err(format!("unknown curve mode `{m}`")),
    };
    Ok(cfg)
}

/// Decodes a raster (PNG, JPEG, WebP, GIF) through usvg's image support and traces it.
pub fn vectorize(bytes: &[u8], mime: &str, t: &Trace) -> Result<String, String> {
    const NS: &str = sanitize::SVG_NS;
    let cfg = trace_config(t)?;
    let href = format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    );
    let probe = tree(&format!(
        r#"<svg xmlns="{NS}" width="1" height="1"><image href="{href}"/></svg>"#
    ))?;
    let size = probe
        .root()
        .children()
        .iter()
        .find_map(|n| match n {
            usvg::Node::Image(i) => Some(i.size()),
            usvg::Node::Group(g) => g.children().iter().find_map(|n| match n {
                usvg::Node::Image(i) => Some(i.size()),
                _ => None,
            }),
            _ => None,
        })
        .ok_or("cannot read the image")?;
    let (w, h) = if size.width().max(size.height()) > TRACE_MAX as f32 {
        fit(size, TRACE_MAX)
    } else {
        (size.width() as u32, size.height() as u32)
    };
    let t = tree(&format!(
        r#"<svg xmlns="{NS}" width="{w}" height="{h}" viewBox="0 0 {w} {h}"><image width="{w}" height="{h}" preserveAspectRatio="none" href="{href}"/></svg>"#
    ))?;
    let pix = render(&t, w, h)?;
    let pixels = pix
        .pixels()
        .iter()
        .flat_map(|p| {
            let c = p.demultiply();
            [c.red(), c.green(), c.blue(), c.alpha()]
        })
        .collect();
    let img = vtracer::ColorImage {
        pixels,
        width: w as usize,
        height: h as usize,
    };
    cfg.build()
        .and_then(|p| p.to_svg(&img))
        .map_err(|e| format!("vectorizer: {e}"))
}

/// Markup for export: sanitized, optionally with every text turned into paths (system fonts).
pub fn export_svg(root: &El, text_to_paths: bool) -> Result<String, String> {
    let code = sanitize::serialize(root);
    if !text_to_paths {
        return Ok(code);
    }
    let flat = tree(&code)?.to_string(&usvg::WriteOptions::default());
    sanitize::sanitize(&flat)
}

async fn open_asset(core: &Core, id: &str) -> Result<El, String> {
    let (bytes, _) = asset_file(core, id).await?;
    let text = String::from_utf8(bytes).map_err(|_| "SVG is not UTF-8 text")?;
    sanitize::parse(&text)
}

/// Sanitizes markup (an LLM answer, a pasted file) and returns the editor view of it.
#[tauri::command]
pub async fn svg_check(code: String) -> Result<Doc, String> {
    tokio::task::spawn_blocking(move || {
        let (root, cleaned) = check_text(&code)?;
        doc_of(&root, cleaned, None)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn svg_open(app: AppHandle, asset_id: String) -> Result<Doc, String> {
    let core = app.state::<Core>();
    let root = open_asset(&core, &asset_id).await?;
    tokio::task::spawn_blocking(move || doc_of(&root, false, None))
        .await
        .map_err(|e| e.to_string())?
}

/// Applies edit operations (editor or LLM) to the given markup; nothing is stored.
#[tauri::command]
pub async fn svg_apply(code: String, ops: Vec<Op>) -> Result<Doc, String> {
    tokio::task::spawn_blocking(move || {
        let mut root = sanitize::parse(&code)?;
        let applied = edit::apply(&mut root, &ops);
        let clean = sanitize::parse(&sanitize::serialize(&root))?;
        doc_of(&clean, false, Some(applied))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The JSON operations in an LLM answer, applied like `svg_apply`.
#[tauri::command]
pub async fn svg_apply_answer(code: String, answer: String) -> Result<Doc, String> {
    let ops = edit::extract_ops(&answer)?;
    svg_apply(code, ops).await
}

/// Outline for an LLM edit of a large file (keys, attributes, cut path data, selected elements).
#[tauri::command]
pub fn svg_outline(code: String, selected: Vec<String>) -> Result<String, String> {
    Ok(edit::outline(&sanitize::parse(&code)?, &selected))
}

#[tauri::command]
pub fn svg_hit(code: String, x: f64, y: f64) -> Result<Option<String>, String> {
    hit(&sanitize::parse(&code)?, x, y)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveRequest {
    code: String,
    /// `llm`, `edit`, `import`.
    source: String,
    prompt: String,
    /// The asset this one was edited from (thread `edit`).
    parent_id: Option<String>,
    project: Option<String>,
}

/// Sanitizes markup the chat LLM wrote and stores it like the SVG studio's `llm` source.
pub async fn create(
    core: &Core,
    code: &str,
    prompt: &str,
    project: Option<&str>,
) -> Result<String, String> {
    let root = sanitize::parse(code)?;
    Ok(store(core, &root, "llm", prompt, None, project).await?.id)
}

#[tauri::command]
pub async fn svg_save(app: AppHandle, req: SaveRequest) -> Result<library::Item, String> {
    if !matches!(req.source.as_str(), "llm" | "edit" | "import") {
        return Err(format!("unknown source `{}`", req.source));
    }
    let core = app.state::<Core>();
    let root = sanitize::parse(&req.code)?;
    let parent = req.parent_id.as_deref().map(|p| (p, "edit"));
    store(
        &core,
        &root,
        &req.source,
        &req.prompt,
        parent,
        req.project.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn svg_vectorize(
    app: AppHandle,
    asset_id: String,
    trace: Trace,
    project: Option<String>,
) -> Result<library::Item, String> {
    vectorize_asset(&app.state::<Core>(), &asset_id, trace, project.as_deref()).await
}

/// Traces a raster library asset into a new SVG asset (also a chain step, `chains.rs`).
pub async fn vectorize_asset(
    core: &Core,
    asset_id: &str,
    trace: Trace,
    project: Option<&str>,
) -> Result<library::Item, String> {
    let (bytes, a) = asset_file(core, asset_id).await?;
    let mime = a["mime"].as_str().unwrap_or_default().to_owned();
    if !mime.starts_with("image/") || mime == MIME {
        return Err("only raster images can be vectorized".into());
    }
    let svg = tokio::task::spawn_blocking(move || vectorize(&bytes, &mime, &trace))
        .await
        .map_err(|e| e.to_string())??;
    let root = sanitize::parse(&svg)?;
    store(
        core,
        &root,
        "vectorize",
        &format!("Vectorized {asset_id}"),
        Some((asset_id, "edit")),
        project,
    )
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    code: String,
    /// `svg` or `png`.
    format: String,
    /// PNG width in pixels (height follows the aspect ratio).
    width: Option<u32>,
    text_to_paths: bool,
    name: String,
}

/// Writes the export into the Downloads folder and returns its path.
#[tauri::command]
pub async fn svg_export(app: AppHandle, req: ExportRequest) -> Result<String, String> {
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || {
        let root = sanitize::parse(&req.code)?;
        let stem: String = req
            .name
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' {
                    c
                } else {
                    '_'
                }
            })
            .take(60)
            .collect();
        let stem = if stem.is_empty() {
            "ecru-vector".into()
        } else {
            stem
        };
        let (bytes, ext) = match req.format.as_str() {
            "svg" => (export_svg(&root, req.text_to_paths)?.into_bytes(), "svg"),
            "png" => {
                let t = tree(&sanitize::serialize(&root))?;
                let w = req.width.unwrap_or(1024).clamp(16, EXPORT_MAX);
                let size = t.size();
                let h =
                    ((size.height() / size.width() * w as f32).round() as u32).clamp(1, EXPORT_MAX);
                let png = render(&t, w, h)?.encode_png().map_err(|e| e.to_string())?;
                (png, "png")
            }
            f => return Err(format!("unknown format `{f}`")),
        };
        let mut path = dir.join(format!("{stem}.{ext}"));
        let mut n = 1;
        while path.exists() {
            n += 1;
            path = dir.join(format!("{stem}-{n}.{ext}"));
        }
        std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
        Ok(path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const ICON: &str = r##"<svg viewBox="0 0 100 50"><rect id="bg" width="100" height="50" fill="#0b1b3a"/><circle cx="25" cy="25" r="10" fill="#f3ead8"/><g id="grp"><rect x="60" y="10" width="20" height="20" fill="red"/></g></svg>"##;

    #[test]
    fn renders_and_describes() {
        let (root, cleaned) = check_text(&format!("Sure!\n```svg\n{ICON}\n```")).unwrap();
        assert!(!cleaned);
        let d = doc_of(&root, cleaned, None).unwrap();
        assert_eq!((d.info.width, d.info.height), (100.0, 50.0));
        assert_eq!(d.info.view_box.as_deref(), Some("0 0 100 50"));
        assert_eq!(d.info.elements, 5);
        assert!(d.preview.starts_with("data:image/png;base64,"));
        assert_eq!(d.palette.len(), 3);
        let (_, dirty) = check_text(r#"<svg><script>x</script></svg>"#).unwrap();
        assert!(dirty);
    }

    #[test]
    fn hit_test_finds_the_topmost_element() {
        let root = sanitize::parse(ICON).unwrap();
        assert_eq!(
            hit(&root, 0.25, 0.5).unwrap().as_deref(),
            Some("@2"),
            "circle"
        );
        assert_eq!(
            hit(&root, 0.7, 0.4).unwrap().as_deref(),
            Some("@4"),
            "rect in the group"
        );
        assert_eq!(hit(&root, 0.95, 0.95).unwrap().as_deref(), Some("bg"));
    }

    #[test]
    fn vectorizes_a_raster() {
        let src = r##"<svg width="16" height="16"><rect width="8" height="16" fill="#0b1b3a"/><rect x="8" width="8" height="16" fill="#f3ead8"/></svg>"##;
        let png = png(src, 16).unwrap();
        for preset in ["logo", "illustration", "lineart"] {
            let t = Trace {
                preset: preset.into(),
                colors: Some(4),
                speckle: Some(0),
                mode: None,
            };
            let svg = vectorize(&png, "image/png", &t).unwrap();
            let root = sanitize::parse(&svg).unwrap();
            assert!(root.count() > 1, "{preset}: {svg}");
            if preset != "lineart" {
                let colors: Vec<String> =
                    edit::palette(&root).into_iter().map(|s| s.color).collect();
                assert!(
                    colors.iter().any(|c| c == "#0b1b3a"),
                    "{preset}: {colors:?}"
                );
            }
        }
        assert!(
            trace_config(&Trace {
                preset: "x".into(),
                colors: None,
                speckle: None,
                mode: None
            })
            .is_err()
        );
    }

    #[test]
    fn exports_text_as_paths() {
        let root = sanitize::parse(
            r#"<svg viewBox="0 0 200 50"><text x="10" y="40" font-size="30">Ecru</text></svg>"#,
        )
        .unwrap();
        let plain = export_svg(&root, false).unwrap();
        assert!(plain.contains("<text"));
        let flat = export_svg(&root, true).unwrap();
        assert!(!flat.contains("<text"), "{flat}");
        // Without any system font the text just disappears; with one it becomes paths.
        if !fonts().is_empty() {
            assert!(flat.contains("<path"), "{flat}");
        }
    }

    #[test]
    fn generic_families_use_an_installed_font() {
        use usvg::fontdb::Family;
        let mut db = (*fonts()).clone();
        let Some(any) = db.faces().next().map(|f| f.families[0].0.clone()) else {
            return;
        };
        db.set_serif_family("Not Installed");
        db.set_sans_serif_family("Not Installed");
        db.set_monospace_family(&any);
        fill_generic_families(&mut db);
        assert_ne!(db.family_name(&Family::Serif), "Not Installed");
        assert_ne!(db.family_name(&Family::SansSerif), "Not Installed");
        assert_eq!(db.family_name(&Family::Monospace), any);
    }

    #[test]
    fn rows_round_trip_and_decorate() {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("app.db")).unwrap();
        let i = Info {
            width: 64.0,
            height: 32.0,
            view_box: Some("0 0 64 32".into()),
            elements: 3,
            bytes: 10,
        };
        save_row(&conn, "a1", &i, "llm", Some("p0")).unwrap();
        let r = row(&conn, "a1").unwrap().unwrap();
        assert_eq!(
            (r.width, r.source.as_str(), r.parent.as_deref()),
            (64.0, "llm", Some("p0"))
        );
        let mut a = json!({ "id": "a1", "path": "/x/a1.svg", "mime": null });
        assert!(is_svg(&a));
        decorate(&mut a, &r);
        assert_eq!(a["mime"], MIME);
        assert_eq!(a["width"], 64);
        assert!(a["preview"].is_string());

        let file = dir.path().join("out.bin");
        std::fs::write(
            &file,
            r#"<svg width="4" height="4" onload="x()"><rect width="4" height="4"/></svg>"#,
        )
        .unwrap();
        let out = json!({ "id": "m1", "path": file, "mime": MIME });
        let r = adopt(&conn, &out, "model").unwrap();
        assert_eq!(r.width, 4.0);
        assert!(!std::fs::read_to_string(&file).unwrap().contains("onload"));
        assert_eq!(row(&conn, "m1").unwrap().unwrap().source, "model");
    }
}
