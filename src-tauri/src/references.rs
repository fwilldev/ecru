//! Presets (router snippets, `{{snippet:name}}`), references (router `/v1/references`, `{{ref:name}}`) and
//! Character Studio characters (a router reference of kind `character` plus the view per image in app.db).
//! Shapes verified against router v0.1.0 `src/api/mod.rs` and `src/interfaces/rest.rs`.

use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::{Core, db, jobs::router, library::encode};

/// Reference list size; the router's default is 20.
const LIST_LIMIT: usize = 1000;

#[tauri::command]
pub async fn snippets_list(app: AppHandle) -> Result<Value, String> {
    let core = app.state::<Core>();
    Ok(router(&core, reqwest::Method::GET, "/v1/snippets", None).await?["snippets"].take())
}

#[tauri::command]
pub async fn snippet_save(
    app: AppHandle,
    name: String,
    text: String,
    description: Option<String>,
) -> Result<Value, String> {
    let core = app.state::<Core>();
    let body = json!({ "name": name, "text": text, "description": description });
    router(&core, reqwest::Method::PUT, "/v1/snippets", Some(&body)).await
}

#[tauri::command]
pub async fn snippet_delete(app: AppHandle, name: String) -> Result<(), String> {
    let core = app.state::<Core>();
    let path = format!("/v1/snippets/{}", encode(&name));
    router(&core, reqwest::Method::DELETE, &path, None)
        .await
        .map(|_| ())
}

#[tauri::command]
pub async fn references_list(app: AppHandle) -> Result<Value, String> {
    let core = app.state::<Core>();
    let path = format!("/v1/references?limit={LIST_LIMIT}");
    Ok(router(&core, reqwest::Method::GET, &path, None).await?["references"].take())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefImage {
    pub asset_id: String,
    /// Free text in the router (`front`, `side`, …); Character Studio stores its view here.
    pub role: Option<String>,
}

pub fn save_body(name: &str, kind: &str, description: &str, images: &[RefImage]) -> Value {
    json!({
        "name": name,
        "kind": kind,
        "description": description,
        "asset_ids": images.iter().map(|i| &i.asset_id).collect::<Vec<_>>(),
    })
}

/// Creates or updates a reference so it holds exactly `images` in order, each with its role.
async fn save_reference(
    core: &Core,
    name: &str,
    kind: &str,
    description: &str,
    images: &[RefImage],
) -> Result<Value, String> {
    let mut saved = router(
        core,
        reqwest::Method::POST,
        "/v1/references",
        Some(&save_body(name, kind, description, images)),
    )
    .await?;
    for img in images.iter().filter(|i| i.role.is_some()) {
        let path = format!("/v1/references/{}/assets", encode(name));
        let body = json!({ "asset_ids": [img.asset_id], "role": img.role });
        saved = router(core, reqwest::Method::POST, &path, Some(&body)).await?;
    }
    Ok(saved)
}

async fn delete_reference(core: &Core, name: &str) -> Result<(), String> {
    let path = format!("/v1/references/{}", encode(name));
    match router(core, reqwest::Method::DELETE, &path, None).await {
        Err(e) if e.contains("HTTP 404") => Ok(()),
        r => r.map(|_| ()),
    }
}

#[tauri::command]
pub async fn reference_save(
    app: AppHandle,
    name: String,
    kind: String,
    description: String,
    images: Vec<RefImage>,
) -> Result<Value, String> {
    let name = name.trim();
    if name.is_empty() || name.contains("{{") || name.contains("}}") {
        return Err("use letters, digits, spaces, `-` or `_` for the name".into());
    }
    save_reference(&app.state::<Core>(), name, &kind, &description, &images).await
}

#[tauri::command]
pub async fn reference_delete(app: AppHandle, name: String) -> Result<(), String> {
    delete_reference(&app.state::<Core>(), &name).await
}

#[tauri::command]
pub fn characters_list(app: AppHandle) -> Result<Vec<db::Character>, String> {
    db::characters(&app.state::<Core>().db.lock().unwrap()).map_err(|e| e.to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterSave {
    pub id: Option<String>,
    pub name: String,
    pub description: String,
    pub images: Vec<db::CharacterImage>,
}

/// Saves the router reference first (it validates the asset ids), then the views in app.db.
#[tauri::command]
pub async fn character_save(app: AppHandle, req: CharacterSave) -> Result<db::Character, String> {
    let core = app.state::<Core>();
    let name = req.name.trim();
    if name.is_empty() || name.contains("{{") || name.contains("}}") {
        return Err("use letters, digits, spaces, `-` or `_` for the name".into());
    }
    let existing = db::characters(&core.db.lock().unwrap()).map_err(|e| e.to_string())?;
    let prev = req
        .id
        .as_deref()
        .and_then(|id| existing.iter().find(|c| c.id == id));
    let images: Vec<RefImage> = req
        .images
        .iter()
        .map(|i| RefImage {
            asset_id: i.asset_id.clone(),
            role: Some(i.view.clone()),
        })
        .collect();
    save_reference(&core, name, "character", &req.description, &images).await?;
    if let Some(p) = prev.filter(|p| p.ref_name != name) {
        delete_reference(&core, &p.ref_name).await?;
    }
    let id = db::save_character(
        &mut core.db.lock().unwrap(),
        req.id.as_deref(),
        name,
        name,
        &req.description,
        &req.images,
    )
    .map_err(|e| e.to_string())?;
    db::characters(&core.db.lock().unwrap())
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|c| c.id == id)
        .ok_or_else(|| "character vanished".into())
}

#[tauri::command]
pub async fn character_delete(app: AppHandle, id: String) -> Result<(), String> {
    let core = app.state::<Core>();
    let c = db::characters(&core.db.lock().unwrap())
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|c| c.id == id);
    if let Some(c) = c {
        delete_reference(&core, &c.ref_name).await?;
    }
    db::delete_character(&core.db.lock().unwrap(), &id).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_body_matches_the_router_params() {
        let b = save_body(
            "Mara",
            "character",
            "adult woman",
            &[
                RefImage {
                    asset_id: "a1".into(),
                    role: Some("face".into()),
                },
                RefImage {
                    asset_id: "a2".into(),
                    role: None,
                },
            ],
        );
        assert_eq!(
            b,
            json!({ "name": "Mara", "kind": "character", "description": "adult woman", "asset_ids": ["a1", "a2"] })
        );
    }
}
