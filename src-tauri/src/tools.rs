//! Local media tools (Phase 9): the router's ffmpeg operations `POST /v1/media/<op>`. They run
//! synchronously and record a local job (provider `local`, model = operation, cost 0) with lineage to
//! the sources; Ecru adds the thread roles and files the result into the current project.

use serde::Deserialize;
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Manager};

use crate::{Core, db, jobs::router, library};

pub const OPS: [&str; 6] = [
    "extract_frame",
    "reframe",
    "trim",
    "concat",
    "overlay",
    "mux_audio",
];

/// Parameter fields that name source assets, with the thread role they get.
const SOURCES: [(&str, &str); 5] = [
    ("asset_id", "reference"),
    ("base_asset_id", "reference"),
    ("overlay_asset_id", "style"),
    ("video_asset_id", "reference"),
    ("audio_asset_id", "reference"),
];

/// Request body for `/v1/media/<op>`: the tool's parameters plus `save_to` the project.
pub fn media_body(
    op: &str,
    params: &Map<String, Value>,
    project: Option<&str>,
) -> Result<Value, String> {
    if !OPS.contains(&op) {
        return Err(format!("unknown media tool `{op}`"));
    }
    let mut body = Value::Object(params.clone());
    if let Some(p) = project {
        body["save_to"] = json!({ "collection": p });
    }
    Ok(body)
}

/// Threads from the result to its sources, in parameter order (concat: every clip).
pub fn edit_threads(params: &Map<String, Value>) -> Vec<db::Thread> {
    let mut out: Vec<db::Thread> = Vec::new();
    let mut push = |id: &str, role: &str, field: &str| {
        if !out.iter().any(|t| t.source_asset_id == id) {
            out.push(db::Thread {
                source_asset_id: id.to_owned(),
                role: role.to_owned(),
                slot_field: Some(field.to_owned()),
            });
        }
    };
    for (field, role) in SOURCES {
        if let Some(id) = params.get(field).and_then(Value::as_str) {
            push(id, role, field);
        }
    }
    for id in params
        .get("asset_ids")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        push(id, "reference", "asset_ids");
    }
    out
}

/// Runs one media operation; returns the library item of the result (already in the core's cache).
pub async fn run_edit(
    core: &Core,
    op: &str,
    params: &Map<String, Value>,
    project: Option<&str>,
) -> Result<library::Item, String> {
    if core.ffmpeg.ffmpeg.is_none() || core.ffmpeg.ffprobe.is_none() {
        return Err("ffmpeg:ffmpeg and ffprobe are needed for media tools".into());
    }
    let body = media_body(op, params, project)?;
    let edited = router(
        core,
        reqwest::Method::POST,
        &format!("/v1/media/{op}"),
        Some(&body),
    )
    .await?;
    let asset = edited["asset"].clone();
    let asset_id = asset["id"]
        .as_str()
        .ok_or("router:no asset in the answer")?
        .to_owned();
    let job_id = edited["job_id"].as_str().unwrap_or_default().to_owned();
    let threads = edit_threads(params);
    {
        let conn = core.db.lock().unwrap();
        db::add_job_threads(&conn, &job_id, &threads).map_err(|e| e.to_string())?;
        db::add_thread_roles(&conn, &asset_id, &threads).map_err(|e| e.to_string())?;
        if let Some(p) = project {
            db::add_project(&conn, p).map_err(|e| e.to_string())?;
        }
    }
    let job = router(
        core,
        reqwest::Method::GET,
        &format!("/v1/jobs/{}", library::encode(&job_id)),
        None,
    )
    .await
    .unwrap_or_else(|_| json!({ "id": job_id, "provider": "local", "model": op, "input": params }));
    let mut job = job;
    if let Some(m) = job.as_object_mut() {
        m.insert("assets".into(), json!([asset]));
    }
    let items = library::items_of_job(&job, &threads);
    core.library.upsert(&items);
    items
        .into_iter()
        .find(|i| i.id == asset_id)
        .ok_or_else(|| "router:no asset in the answer".into())
}

#[derive(Deserialize)]
pub struct ToolRun {
    op: String,
    params: Map<String, Value>,
    project: Option<String>,
}

/// An activity entry (kind `mediaTool`, step `toolRun`) unless `activity_id` names the UI's.
#[tauri::command]
pub async fn media_tool(
    app: AppHandle,
    req: ToolRun,
    activity_id: Option<String>,
) -> Result<library::Item, String> {
    use crate::activity::{self, Kind, New, Source, Step};
    let core = app.state::<Core>();
    let new = New {
        kind: Kind::MediaTool,
        source: Source::Tools,
        project: req.project.clone(),
        model: Some(req.op.clone()),
        request: Some(json!({ "op": req.op, "params": req.params })),
        ..Default::default()
    };
    let step = Step::new("toolRun").with(json!({ "tool": req.op }));
    let work = run_edit(&core, &req.op, &req.params, req.project.as_deref());
    activity::track(&core, activity_id, new, step, work, activity::made).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bodies_and_threads() {
        let p = |v: Value| v.as_object().cloned().unwrap();
        let params = p(json!({ "asset_id": "v1", "at": "last" }));
        assert_eq!(
            media_body("extract_frame", &params, Some("P")).unwrap(),
            json!({ "asset_id": "v1", "at": "last", "save_to": { "collection": "P" } })
        );
        assert!(media_body("rm_rf", &params, None).is_err());
        let t = edit_threads(&params);
        assert_eq!(t.len(), 1);
        assert_eq!(
            (t[0].source_asset_id.as_str(), t[0].role.as_str()),
            ("v1", "reference")
        );

        let concat = p(json!({ "asset_ids": ["a", "b", "a"] }));
        let ids: Vec<String> = edit_threads(&concat)
            .into_iter()
            .map(|t| t.source_asset_id)
            .collect();
        assert_eq!(ids, ["a", "b"]);

        let overlay = p(json!({ "base_asset_id": "b", "overlay_asset_id": "logo", "x": 4 }));
        let roles: Vec<(String, String)> = edit_threads(&overlay)
            .into_iter()
            .map(|t| (t.source_asset_id, t.role))
            .collect();
        assert_eq!(
            roles,
            [
                ("b".into(), "reference".into()),
                ("logo".into(), "style".into())
            ]
        );
    }
}
