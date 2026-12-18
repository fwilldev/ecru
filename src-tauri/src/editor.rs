//! Image editor (feedback G): an adjusted copy is saved as a new router asset with an `edit` thread to
//! its source. The recipe goes to the app.db setting `editor.recipe.<asset id>`, so the edit can be
//! reopened from the original. The source asset is never touched.

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::{Core, db, jobs, library, organize};

pub const RECIPE_PREFIX: &str = "editor.recipe.";
const MAX_BYTES: usize = 512 * 1024 * 1024;
const MAX_RECIPE: usize = 64 * 1024;

/// Checks what the frontend sends; returns the file extension.
pub fn check(name: &str, source: &str, recipe: &str) -> Result<String, String> {
    let ext = std::path::Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .filter(|e| matches!(e.as_str(), "png" | "jpg" | "jpeg"))
        .ok_or("the edit must be a PNG or JPEG")?;
    let id_ok = !source.is_empty()
        && source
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
    if refs
        .iter()
        .chain(&revision)
        .any(|r| !crate::local_edit::asset_ref(r) || r.starts_with('{'))
    {
        return Err("invalid reference asset id".into());
    }

    let path = std::env::temp_dir().join(format!("ecru-edit-{}.{ext}", uuid::Uuid::new_v4()));
    tokio::fs::write(&path, bytes)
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
    let mut threads = vec![db::Thread {
        source_asset_id: source,
        role: "edit".into(),
        slot_field: Some("edit".into()),
    }];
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_the_request() {
        let r = r#"{"v":1,"adjust":{}}"#;
        assert_eq!(check("edit.PNG", "a1-b_2", r).unwrap(), "png");
        assert_eq!(check("edit.jpg", "a1", r).unwrap(), "jpg");
        assert!(check("edit.svg", "a1", r).is_err());
        assert!(check("edit", "a1", r).is_err());
        assert!(check("edit.png", "../x", r).is_err());
        assert!(check("edit.png", "", r).is_err());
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
