//! Ecru's trash. Router v0.1.0 `DELETE /v1/assets/{id}` removes row, file and preview at once and has
//! no restore, so a deleted asset first only leaves Ecru (app.db `trash`, hidden by `library::load`):
//! `removed` leaves the file where it is, `file` moves it to `<app data>/trash/`. Only emptying the
//! trash calls the router.

use std::{
    io::ErrorKind,
    path::{Path, PathBuf},
};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::{Core, db, library};

pub const REMOVED: &str = "removed";
pub const FILE: &str = "file";

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub asset_id: String,
    pub kind: String,
    pub original_path: String,
    pub trash_path: Option<String>,
    pub deleted_at: i64,
    /// The file is gone from where the entry expects it (moved or deleted outside Ecru).
    pub missing: bool,
    /// The library item as it was when deleted.
    pub item: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Restored {
    pub items: Vec<library::Item>,
    pub failed: Vec<String>,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

/// Rename, or copy and remove across volumes.
fn move_file(from: &Path, to: &Path) -> std::io::Result<()> {
    if let Some(dir) = to.parent() {
        std::fs::create_dir_all(dir)?;
    }
    if std::fs::rename(from, to).is_ok() {
        return Ok(());
    }
    std::fs::copy(from, to)?;
    std::fs::remove_file(from)
}

/// `<trash dir>/<asset id>-<file name>`: unique per asset, still recognisable in a file manager.
fn trash_target(dir: &Path, id: &str, original: &Path) -> PathBuf {
    let name = original
        .file_name()
        .map_or_else(|| id.to_owned(), |n| n.to_string_lossy().into_owned());
    dir.join(format!("{id}-{name}"))
}

fn entry(row: db::TrashRow) -> Entry {
    let at = match row.kind.as_str() {
        FILE => row.trash_path.clone().unwrap_or_default(),
        _ => row.original_path.clone(),
    };
    Entry {
        missing: !Path::new(&at).exists(),
        item: serde_json::from_str(&row.snapshot).unwrap_or(Value::Null),
        asset_id: row.asset_id,
        kind: row.kind,
        original_path: row.original_path,
        trash_path: row.trash_path,
        deleted_at: row.deleted_at,
    }
}

/// Moves the file of a `file` entry into the trash dir; `removed` entries keep it in place.
fn put_away(dir: &Path, id: &str, kind: &str, path: &str) -> Result<Option<String>, String> {
    if kind != FILE || path.is_empty() {
        return Ok(None);
    }
    let target = trash_target(dir, id, Path::new(path));
    match move_file(Path::new(path), &target) {
        Ok(()) => Ok(Some(target.to_string_lossy().into_owned())),
        // Already gone: nothing to keep, the entry can still be restored as an entry or emptied.
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("cannot move {path} to the trash: {e}")),
    }
}

/// Moves a `file` entry's file back to where the router expects it.
fn bring_back(row: &db::TrashRow) -> Result<(), String> {
    let Some(from) = row.trash_path.as_deref().filter(|_| row.kind == FILE) else {
        return Ok(());
    };
    move_file(Path::new(from), Path::new(&row.original_path))
        .map_err(|e| format!("cannot restore {}: {e}", row.original_path))
}

#[tauri::command]
pub fn trash_list(app: AppHandle) -> Result<Vec<Entry>, String> {
    let core = app.state::<Core>();
    let rows = db::trash(&core.db.lock().unwrap()).map_err(|e| e.to_string())?;
    Ok(rows.into_iter().map(entry).collect())
}

/// "Remove from Ecru" (`removed`) or "Delete file" (`file`): the assets leave the library.
#[tauri::command]
pub async fn assets_trash(app: AppHandle, ids: Vec<String>, kind: String) -> Result<(), String> {
    if kind != REMOVED && kind != FILE {
        return Err(format!("unknown trash kind {kind}"));
    }
    let core = app.state::<Core>();
    let dir = core.data.join("trash");
    let mut items = core.library.items(&ids);
    // Assets outside the loaded project (a character's image) come straight from the router.
    let outside: Vec<String> = ids
        .iter()
        .filter(|id| !items.iter().any(|i| &i.id == *id))
        .cloned()
        .collect();
    for id in &outside {
        let a = crate::jobs::router(
            &core,
            reqwest::Method::GET,
            &format!("/v1/assets/{}", library::encode(id)),
            None,
        )
        .await?;
        items.push(library::Item {
            id: id.clone(),
            created_at: a["created_at"].as_i64().unwrap_or(0) * 1000,
            asset: Some(a),
            job: None,
            refs: Vec::new(),
            loras: Vec::new(),
            collections: Vec::new(),
        });
    }
    for id in &ids {
        let item = items.iter().find(|i| &i.id == id);
        let path = item
            .and_then(|i| i.asset.as_ref()?["path"].as_str())
            .unwrap_or_default()
            .to_owned();
        let trash_path = put_away(&dir, id, &kind, &path)?;
        let row = db::TrashRow {
            asset_id: id.clone(),
            kind: kind.clone(),
            original_path: path,
            trash_path,
            deleted_at: now_ms(),
            snapshot: serde_json::to_string(&item).map_err(|e| e.to_string())?,
        };
        if let Err(e) = db::put_trash(&core.db.lock().unwrap(), &row) {
            // Keep file and entry together: without the row nothing would find the moved file.
            let _ = bring_back(&row);
            return Err(e.to_string());
        }
        core.media.forget(id);
    }
    core.library.remove(&ids);
    Ok(())
}

/// Puts entries back into the library; a `file` entry whose trashed file is gone stays in the trash.
#[tauri::command]
pub fn trash_restore(app: AppHandle, ids: Vec<String>) -> Result<Restored, String> {
    let core = app.state::<Core>();
    let rows = db::trash(&core.db.lock().unwrap()).map_err(|e| e.to_string())?;
    let mut out = Restored {
        items: Vec::new(),
        failed: Vec::new(),
    };
    for row in rows.iter().filter(|r| ids.contains(&r.asset_id)) {
        if let Err(e) = bring_back(row) {
            log::warn!("{e}");
            out.failed.push(row.asset_id.clone());
            continue;
        }
        db::drop_trash(&core.db.lock().unwrap(), &row.asset_id).map_err(|e| e.to_string())?;
        core.media.forget(&row.asset_id);
        if let Ok(item) = serde_json::from_str::<library::Item>(&row.snapshot) {
            out.items.push(item);
        }
    }
    core.library.restore(&out.items);
    Ok(out)
}

/// Deletes entries for good: the router entry, and the file of `file` entries. A `removed` entry's
/// file is kept: it is parked next to itself while the router deletes the asset, then put back.
#[tauri::command]
pub async fn trash_purge(app: AppHandle, ids: Vec<String>) -> Result<(), String> {
    let core = app.state::<Core>();
    let rows = db::trash(&core.db.lock().unwrap()).map_err(|e| e.to_string())?;
    for row in rows.into_iter().filter(|r| ids.contains(&r.asset_id)) {
        let keep = (row.kind == REMOVED && !row.original_path.is_empty())
            .then(|| PathBuf::from(format!("{}.ecru-keep", row.original_path)))
            .filter(|parked| std::fs::rename(&row.original_path, parked).is_ok());
        let deleted = library::delete_in_router(&core, &row.asset_id).await;
        if let Some(parked) = &keep
            && let Err(e) = std::fs::rename(parked, &row.original_path)
        {
            log::error!("cannot put back {}: {e}", row.original_path);
        }
        deleted?;
        if let Some(p) = row.trash_path.as_deref().filter(|_| row.kind == FILE)
            && let Err(e) = std::fs::remove_file(p)
            && e.kind() != ErrorKind::NotFound
        {
            return Err(format!("cannot delete {p}: {e}"));
        }
        let job = serde_json::from_str::<library::Item>(&row.snapshot)
            .ok()
            .and_then(|i| i.asset?["job_id"].as_str().map(str::to_owned));
        let conn = core.db.lock().unwrap();
        db::dismiss_jobs(&conn, &job.into_iter().collect::<Vec<_>>()).map_err(|e| e.to_string())?;
        db::drop_trash(&conn, &row.asset_id).map_err(|e| e.to_string())?;
        // The router dropped it from its references; the character views in app.db follow.
        db::drop_asset_from_characters(&conn, &row.asset_id).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(kind: &str, original: &Path, trash_path: Option<String>) -> db::TrashRow {
        db::TrashRow {
            asset_id: "a1".into(),
            kind: kind.into(),
            original_path: original.to_string_lossy().into_owned(),
            trash_path,
            deleted_at: 1,
            snapshot: "null".into(),
        }
    }

    #[test]
    fn delete_file_moves_into_the_trash_and_restore_moves_back() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("library").join("a1.png");
        std::fs::create_dir_all(original.parent().unwrap()).unwrap();
        std::fs::write(&original, b"png").unwrap();
        let trash = dir.path().join("trash");

        let moved = put_away(&trash, "a1", FILE, original.to_str().unwrap())
            .unwrap()
            .unwrap();
        assert_eq!(Path::new(&moved), trash.join("a1-a1.png"));
        assert!(!original.exists());
        let r = row(FILE, &original, Some(moved.clone()));
        assert!(!entry(r.clone()).missing);

        bring_back(&r).unwrap();
        assert_eq!(std::fs::read(&original).unwrap(), b"png");
        assert!(!Path::new(&moved).exists());
    }

    #[test]
    fn remove_from_ecru_leaves_the_file_in_place() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("a1.png");
        std::fs::write(&original, b"png").unwrap();
        let kept = put_away(
            &dir.path().join("trash"),
            "a1",
            REMOVED,
            original.to_str().unwrap(),
        );
        assert_eq!(kept, Ok(None));
        assert!(original.exists());
        bring_back(&row(REMOVED, &original, None)).unwrap();
        assert!(original.exists());
    }

    #[test]
    fn a_trashed_file_deleted_outside_ecru_is_reported_not_fatal() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("a1.png");
        let gone = dir.path().join("trash").join("a1-a1.png");
        let r = row(FILE, &original, Some(gone.to_string_lossy().into_owned()));
        let e = entry(r.clone());
        assert!(e.missing);
        assert_eq!(e.item, Value::Null);
        assert!(bring_back(&r).is_err());
        // A file already gone when deleting still makes a trash entry.
        assert_eq!(
            put_away(
                &dir.path().join("trash"),
                "a1",
                FILE,
                original.to_str().unwrap()
            ),
            Ok(None)
        );
    }
}
