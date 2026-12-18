//! Image editor: a render is saved as a new router asset with an `edit` thread to its source. What
//! reopens it goes to the app.db setting `editor.recipe.<asset id>`: a recipe v1 (classic Adjust) or
//! `{"v":2,"kind":"document","doc":<id>}` naming an editor document. Documents (layer stacks) live in
//! `editor_documents`, their pixel files in `<app data>/editor/<doc id>/`. The source asset is never
//! touched.

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::{Core, db, jobs, library, organize};

pub const RECIPE_PREFIX: &str = "editor.recipe.";
const MAX_BYTES: usize = 512 * 1024 * 1024;
const MAX_RECIPE: usize = 64 * 1024;

/// Checks what the frontend sends; returns the file extension. An empty source is a document with
/// no source asset (a blank canvas or an imported PSD): its result gets no `edit` thread.
pub fn check(name: &str, source: &str, recipe: &str) -> Result<String, String> {
    let ext = std::path::Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .filter(|e| matches!(e.as_str(), "png" | "jpg" | "jpeg" | "webp"))
        .ok_or("the edit must be a PNG, JPEG or WebP")?;
    let id_ok = source
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !id_ok {
        return Err("invalid source asset id".into());
    }
    if recipe.len() > MAX_RECIPE
        || !serde_json::from_str::<Value>(recipe).is_ok_and(|v| v.is_object())
    {
        return Err("invalid edit recipe".into());
    }
    Ok(ext)
}

/// An activity entry (kind `edit`, step `render`); `x-activity-id` appends to the UI's.
#[tauri::command]
pub async fn asset_edit_save(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<library::Item, String> {
    use crate::activity::{self, Kind, New, Source, Step};
    let core = app.state::<Core>();
    let new = New {
        kind: Kind::Edit,
        source: Source::Editor,
        title: request
            .headers()
            .get("x-name")
            .and_then(|v| v.to_str().ok())
            .map(library::decode),
        ..Default::default()
    };
    let work = save_edit(&core, &request);
    activity::track(
        &core,
        activity::header(&request),
        new,
        Step::new("render"),
        work,
        activity::made,
    )
    .await
}

async fn save_edit(
    core: &Core,
    request: &tauri::ipc::Request<'_>,
) -> Result<library::Item, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the image bytes".into());
    };
    if bytes.len() > MAX_BYTES {
        return Err(format!("image is larger than {} MB", MAX_BYTES >> 20));
    }
    let header = |k: &str| {
        request
            .headers()
            .get(k)
            .and_then(|v| v.to_str().ok())
            .map(library::decode)
    };
    let source = header("x-source-id").unwrap_or_default();
    let recipe = header("x-recipe").unwrap_or_default();
    let ext = check(&header("x-file-name").unwrap_or_default(), &source, &recipe)?;
    let project = header("x-project").filter(|p| !p.trim().is_empty());
    let name = header("x-name").unwrap_or_else(|| "edit".into());
    // Local edits (chat): the ops are kept apart from editor recipes, and logos get a reference thread.
    let local = header("x-kind").as_deref() == Some("local");
    let refs: Vec<String> = header("x-refs")
        .unwrap_or_default()
        .split(',')
        .filter(|r| !r.is_empty())
        .map(str::to_owned)
        .collect();
    let revision = header("x-revision-of").filter(|r| !r.is_empty());
    if local && source.is_empty() {
        return Err("a local edit needs its source asset".into());
    }
    if refs
        .iter()
        .chain(&revision)
        .any(|r| !crate::local_edit::asset_ref(r) || r.starts_with('{'))
    {
        return Err("invalid reference asset id".into());
    }

    let path = std::env::temp_dir().join(format!("ecru-edit-{}.{ext}", uuid::Uuid::new_v4()));
    // WebKit cannot encode WebP: the editor sends a PNG and the core re-encodes it (lossless).
    let bytes = if ext == "webp" {
        std::borrow::Cow::Owned(to_webp(bytes)?)
    } else {
        std::borrow::Cow::Borrowed(&bytes[..])
    };
    tokio::fs::write(&path, &*bytes)
        .await
        .map_err(|e| e.to_string())?;
    let prefix = if local {
        crate::local_edit::OPS_PREFIX
    } else {
        RECIPE_PREFIX
    };
    save_file(
        core, &path, &name, source, refs, revision, project, prefix, &recipe,
    )
    .await
}

/// Imports an edited file (removed afterwards) as a new asset with an `edit` thread to `source` and
/// reference threads to `refs` (logos), stores its recipe under `prefix` and files it into `project`.
/// A new version of a design also gets an `edit` thread (slot `revision`) from the version it revises.
#[allow(clippy::too_many_arguments)]
pub async fn save_file(
    core: &Core,
    path: &std::path::Path,
    name: &str,
    source: String,
    refs: Vec<String>,
    revision_of: Option<String>,
    project: Option<String>,
    prefix: &str,
    recipe: &str,
) -> Result<library::Item, String> {
    // The router copies the file into its library, so the temp file can go either way.
    let v = jobs::router(
        core,
        reqwest::Method::POST,
        "/v1/assets",
        Some(&json!({ "path": path, "prompt": name })),
    )
    .await;
    let _ = tokio::fs::remove_file(path).await;
    let v = v?;
    let asset = if v["asset"].is_object() {
        v["asset"].clone()
    } else {
        v
    };
    let id = asset["id"].as_str().ok_or("router:no asset id")?.to_owned();
    if let Some(p) = &project {
        let base = core.sidecar.base_url().ok_or("router:not running")?;
        organize::collection_at(&core.http, &base, p, std::slice::from_ref(&id), true).await?;
    }
    let mut threads: Vec<db::Thread> = (!source.is_empty())
        .then(|| db::Thread {
            source_asset_id: source,
            role: "edit".into(),
            slot_field: Some("edit".into()),
        })
        .into_iter()
        .collect();
    threads.extend(refs.into_iter().map(|r| db::Thread {
        source_asset_id: r,
        role: "reference".into(),
        slot_field: Some("overlay".into()),
    }));
    threads.extend(revision_of.map(|r| db::Thread {
        source_asset_id: r,
        role: "edit".into(),
        slot_field: Some(crate::design::REVISION.into()),
    }));
    {
        let conn = core.db.lock().unwrap();
        db::add_thread_roles(&conn, &id, &threads).map_err(|e| e.to_string())?;
        db::set_setting(&conn, &format!("{prefix}{id}"), recipe).map_err(|e| e.to_string())?;
        if let Some(p) = &project {
            db::add_project(&conn, p).map_err(|e| e.to_string())?;
        }
    }
    let item = library::Item {
        id,
        created_at: asset["created_at"].as_i64().unwrap_or(0) * 1000,
        asset: Some(asset),
        job: None,
        refs: threads,
        loras: Vec::new(),
        collections: project.into_iter().collect(),
    };
    core.library.upsert(std::slice::from_ref(&item));
    Ok(item)
}

/// A PNG (or JPEG) as lossless WebP; the `image` crate has no lossy WebP encoder.
pub fn to_webp(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let img = image::load_from_memory(bytes).map_err(|e| format!("decode: {e}"))?;
    let mut out = std::io::Cursor::new(Vec::new());
    img.to_rgba8()
        .write_to(&mut out, image::ImageFormat::WebP)
        .map_err(|e| format!("webp: {e}"))?;
    Ok(out.into_inner())
}

/// Writes an editor export (PNG, JPEG, WebP or PSD; raw body) into the Downloads folder and returns
/// its path. Name and extension ride in headers; WebP arrives as PNG and is re-encoded here.
#[tauri::command]
pub fn editor_export_file(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the file bytes".into());
    };
    if bytes.len() > MAX_BYTES {
        return Err(format!("file is larger than {} MB", MAX_BYTES >> 20));
    }
    let header = |k: &str| {
        request
            .headers()
            .get(k)
            .and_then(|v| v.to_str().ok())
            .map(library::decode)
    };
    let ext = export_ext(&header("x-ext").unwrap_or_default())?;
    let name = header("x-name").unwrap_or_else(|| "ecru-edit".into());
    let path = crate::templates::export_path(&app, &name, ext)?;
    let data = if ext == "webp" {
        std::borrow::Cow::Owned(to_webp(bytes)?)
    } else {
        std::borrow::Cow::Borrowed(&bytes[..])
    };
    std::fs::write(&path, &*data).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// The export extensions the editor may write.
pub fn export_ext(ext: &str) -> Result<&'static str, String> {
    match ext.to_ascii_lowercase().as_str() {
        "png" => Ok("png"),
        "jpg" | "jpeg" => Ok("jpg"),
        "webp" => Ok("webp"),
        "psd" => Ok("psd"),
        _ => Err("unsupported export format".into()),
    }
}

/* ---------- editor documents ---------- */

const MAX_DOC: usize = 4 * 1024 * 1024;
const MAX_FILE: usize = 512 * 1024 * 1024;

/// Document and file ids: letters, digits, `-`, `_`, `.` (no leading dot, so no `..`).
pub fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && !id.starts_with('.')
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn check_id(id: &str) -> Result<(), String> {
    safe_id(id).then_some(()).ok_or_else(|| "invalid id".into())
}

fn doc_dir(core: &Core, doc: &str) -> std::path::PathBuf {
    core.data.join("editor").join(doc)
}

#[tauri::command]
pub fn editor_docs_list(app: AppHandle) -> Result<Vec<db::EditorDoc>, String> {
    db::editor_docs(&app.state::<Core>().db.lock().unwrap()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn editor_doc_get(app: AppHandle, id: String) -> Result<Option<db::EditorDoc>, String> {
    check_id(&id)?;
    db::editor_doc(&app.state::<Core>().db.lock().unwrap(), &id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn editor_doc_put(
    app: AppHandle,
    id: String,
    source: Option<String>,
    data: String,
) -> Result<(), String> {
    check_id(&id)?;
    if let Some(s) = &source {
        check_id(s)?;
    }
    if data.len() > MAX_DOC || !serde_json::from_str::<Value>(&data).is_ok_and(|v| v.is_object()) {
        return Err("invalid editor document".into());
    }
    let at = crate::templates::now_ms();
    db::put_editor_doc(
        &app.state::<Core>().db.lock().unwrap(),
        &id,
        source.as_deref(),
        &data,
        at,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn editor_doc_saved(app: AppHandle, id: String, asset_id: String) -> Result<(), String> {
    check_id(&id)?;
    check_id(&asset_id)?;
    db::set_editor_doc_saved(&app.state::<Core>().db.lock().unwrap(), &id, &asset_id)
        .map_err(|e| e.to_string())
}

/// A new draft with the data and files of `from` (a saved result is edited as a copy).
#[tauri::command]
pub async fn editor_doc_copy(app: AppHandle, from: String) -> Result<String, String> {
    check_id(&from)?;
    let core = app.state::<Core>();
    let row = db::editor_doc(&core.db.lock().unwrap(), &from)
        .map_err(|e| e.to_string())?
        .ok_or("unknown editor document")?;
    let id = uuid::Uuid::new_v4().simple().to_string()[..16].to_owned();
    let src = doc_dir(&core, &from);
    let dst = doc_dir(&core, &id);
    if src.is_dir() {
        tokio::fs::create_dir_all(&dst)
            .await
            .map_err(|e| e.to_string())?;
        let mut dir = tokio::fs::read_dir(&src).await.map_err(|e| e.to_string())?;
        while let Some(entry) = dir.next_entry().await.map_err(|e| e.to_string())? {
            if entry.file_type().await.is_ok_and(|t| t.is_file()) {
                tokio::fs::copy(entry.path(), dst.join(entry.file_name()))
                    .await
                    .map_err(|e| e.to_string())?;
            }
        }
    }
    let at = crate::templates::now_ms();
    db::put_editor_doc(
        &core.db.lock().unwrap(),
        &id,
        row.source_asset_id.as_deref(),
        row.data.as_deref().unwrap_or("{}"),
        at,
    )
    .map_err(|e| e.to_string())?;
    Ok(id)
}

#[tauri::command]
pub async fn editor_doc_delete(app: AppHandle, id: String) -> Result<(), String> {
    check_id(&id)?;
    let core = app.state::<Core>();
    db::drop_editor_doc(&core.db.lock().unwrap(), &id).map_err(|e| e.to_string())?;
    let dir = doc_dir(&core, &id);
    if dir.is_dir() {
        tokio::fs::remove_dir_all(dir)
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Writes a pixel or LUT file of a document; bytes as the raw IPC body, ids in `x-doc` / `x-file`.
#[tauri::command]
pub async fn editor_blob_put(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the file bytes".into());
    };
    if bytes.len() > MAX_FILE {
        return Err(format!("file is larger than {} MB", MAX_FILE >> 20));
    }
    let header = |k: &str| {
        request
            .headers()
            .get(k)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_owned()
    };
    let (doc, file) = (header("x-doc"), header("x-file"));
    check_id(&doc)?;
    check_id(&file)?;
    let dir = doc_dir(&app.state::<Core>(), &doc);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| e.to_string())?;
    // Write then rename, so a crash never leaves a half-written file behind a draft.
    let tmp = dir.join(format!(".{file}.tmp"));
    tokio::fs::write(&tmp, bytes)
        .await
        .map_err(|e| e.to_string())?;
    tokio::fs::rename(&tmp, dir.join(&file))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn editor_blob_get(
    app: AppHandle,
    doc: String,
    file: String,
) -> Result<tauri::ipc::Response, String> {
    check_id(&doc)?;
    check_id(&file)?;
    let path = doc_dir(&app.state::<Core>(), &doc).join(&file);
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|e| format!("{file}: {e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_cannot_leave_the_document_folder() {
        assert!(safe_id("background.png"));
        assert!(safe_id("a1b2.mask"));
        assert!(safe_id("lut-x_1"));
        assert!(!safe_id(""));
        assert!(!safe_id(".."));
        assert!(!safe_id("../x"));
        assert!(!safe_id("a/b"));
        assert!(!safe_id("a\\b"));
        assert!(!safe_id(".hidden"));
        assert!(!safe_id(&"a".repeat(81)));
    }

    #[test]
    fn png_becomes_lossless_webp() {
        let img = image::RgbaImage::from_pixel(3, 2, image::Rgba([10, 20, 30, 128]));
        let mut png = std::io::Cursor::new(Vec::new());
        img.write_to(&mut png, image::ImageFormat::Png).unwrap();
        let webp = to_webp(png.get_ref()).unwrap();
        assert_eq!(&webp[..4], b"RIFF");
        let back = image::load_from_memory(&webp).unwrap().to_rgba8();
        assert_eq!(back.get_pixel(2, 1), &image::Rgba([10, 20, 30, 128]));
        assert!(to_webp(b"not an image").is_err());
    }

    #[test]
    fn checks_the_request() {
        let r = r#"{"v":1,"adjust":{}}"#;
        assert_eq!(check("edit.PNG", "a1-b_2", r).unwrap(), "png");
        assert_eq!(check("edit.jpg", "a1", r).unwrap(), "jpg");
        assert_eq!(check("edit.webp", "a1", r).unwrap(), "webp");
        assert!(check("edit.svg", "a1", r).is_err());
        assert!(check("edit", "a1", r).is_err());
        assert!(check("edit.png", "../x", r).is_err());
        assert_eq!(check("edit.png", "", r).unwrap(), "png");
        assert!(check("edit.png", "a b", r).is_err());
        assert_eq!(export_ext("PSD").unwrap(), "psd");
        assert_eq!(export_ext("jpeg").unwrap(), "jpg");
        assert!(export_ext("exe").is_err());
        assert!(check("edit.png", "a1", "[1]").is_err());
        assert!(check("edit.png", "a1", "not json").is_err());
        assert!(
            check(
                "edit.png",
                "a1",
                &format!("{{\"x\":\"{}\"}}", "a".repeat(MAX_RECIPE))
            )
            .is_err()
        );
    }
}
