//! Designs: a local edit's result keeps its layers (`editor.local.<id>`) and an `edit` thread to the
//! image it was drawn on, so a revision ("headline bigger", "remove the bar") is rendered again from
//! that original with changed ops instead of stacking a new edit on the baked-in pixels. A revision
//! gets an `edit` thread with the slot `revision` from the version it changes; the previous version
//! stays. Older results that were edited on top of an earlier design are folded back to the first
//! source as long as the later edits only add layers.

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::{Core, local_edit};

/// Slot field of the thread from a design to its next version.
pub const REVISION: &str = "revision";
const MAX_CHAIN: usize = 10;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Design {
    pub asset: String,
    /// The original image or video the layers are drawn on.
    pub source: String,
    /// The ops as they ran, from the original source.
    pub ops: Vec<Value>,
    /// Earlier results this one was stacked on (folded into `ops`), newest first.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub folded: Vec<String>,
    /// The version this one revised.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revision_of: Option<String>,
}

pub fn stored_ops(conn: &Connection, id: &str) -> Option<Vec<Value>> {
    let raw: String = conn
        .query_row(
            "SELECT value FROM settings WHERE key = ?1",
            [format!("{}{id}", local_edit::OPS_PREFIX)],
            |r| r.get(0),
        )
        .optional()
        .ok()??;
    serde_json::from_str::<Value>(&raw).ok()?["ops"]
        .as_array()
        .cloned()
}

fn thread_source(conn: &Connection, id: &str, slot: &str) -> Option<String> {
    conn.query_row(
        "SELECT source_asset_id FROM thread_roles
         WHERE result_asset_id = ?1 AND role = 'edit' AND slot_field = ?2 LIMIT 1",
        [id, slot],
        |r| r.get(0),
    )
    .optional()
    .ok()?
}

/// The design of `asset`, folded back to its first source while the later edits only add layers.
pub fn resolve(
    asset: &str,
    ops_of: &dyn Fn(&str) -> Option<Vec<Value>>,
    source_of: &dyn Fn(&str) -> Option<String>,
) -> Option<Design> {
    let mut ops = ops_of(asset)?;
    let mut source = source_of(asset)?;
    let mut folded = Vec::new();
    while folded.len() < MAX_CHAIN {
        let layers_only = ops.iter().all(|o| {
            o.get("op")
                .and_then(Value::as_str)
                .is_some_and(|k| local_edit::LAYER_OPS.contains(&k))
        });
        if !layers_only {
            break;
        }
        let (Some(before), Some(first)) = (ops_of(&source), source_of(&source)) else {
            break;
        };
        folded.push(source.clone());
        // Ids of the later edit that clash with the earlier one are given again.
        let taken: Vec<String> = before
            .iter()
            .filter_map(|o| o.get("id").and_then(Value::as_str).map(str::to_owned))
            .collect();
        for o in ops.iter_mut().filter_map(Value::as_object_mut) {
            if o.get("id")
                .and_then(Value::as_str)
                .is_some_and(|id| taken.iter().any(|t| t == id))
            {
                o.remove("id");
            }
        }
        ops = before.into_iter().chain(ops).collect();
        local_edit::assign_ids(&mut ops);
        source = first;
    }
    Some(Design {
        asset: asset.to_owned(),
        source,
        ops,
        folded,
        revision_of: None,
    })
}

pub fn of(conn: &Connection, asset: &str) -> Option<Design> {
    let mut d = resolve(asset, &|id| stored_ops(conn, id), &|id| {
        thread_source(conn, id, "edit")
    })?;
    d.revision_of = thread_source(conn, asset, REVISION);
    Some(d)
}

/// `get_design`: the design with what the chat plan that made it knew (template, brand kit).
pub fn tool(core: &Core, args: &Value) -> Result<Value, String> {
    let id = args["asset_id"].as_str().unwrap_or_default();
    let conn = core.db.lock().unwrap();
    let Some(d) = of(&conn, id) else {
        return Err(format!(
            "asset {id} is not a design (no layers stored): use it as the `source` of a new local_edit"
        ));
    };
    let mut v = json!(d);
    v["source_kind"] = json!(if local_edit::is_video(core, &d.source) {
        "video"
    } else {
        "image"
    });
    if let Some((_, message)) = crate::chat::origin_of(&conn, id).ok().flatten()
        && let Ok(m) = crate::chat::message(&conn, &message)
        && let Some(t) = m.plan.as_ref().and_then(|p| p.template.as_ref())
    {
        v["template"] = json!({ "name": t.name, "vars": t.vars });
        if let Some(b) = &t.brand_name {
            v["brand"] = json!(b);
        }
    }
    v["next"] = json!(
        "To change it: propose a local_edit with this `source`, the ops with only the asked changes, and `revision_of` = this asset id."
    );
    Ok(v)
}

/// The chat's current design for the context: the newest design result of the chat, with its
/// layers as compact lines (or none).
pub fn current(conn: &Connection, results: &[String]) -> Option<String> {
    results.iter().rev().find_map(|id| {
        let d = of(conn, id)?;
        let layers: Vec<String> = d.ops.iter().map(local_edit::layer_line).collect();
        Some(format!(
            "{id} (source {}; layers: {})",
            d.source,
            layers.join("; ")
        ))
    })
}

#[tauri::command]
pub fn design_get(app: AppHandle, asset_id: String) -> Result<Option<Design>, String> {
    Ok(of(&app.state::<Core>().db.lock().unwrap(), &asset_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn ops(v: Value) -> Vec<Value> {
        v.as_array().cloned().unwrap()
    }

    #[test]
    fn a_design_folds_stacked_layer_edits_back_to_the_original() {
        let stored: HashMap<&str, Vec<Value>> = HashMap::from([
            (
                "d1",
                ops(json!([
                    { "op": "canvas", "width": 1080, "height": 1350, "id": "canvas" },
                    { "op": "text", "text": "Hallo", "id": "headline" },
                ])),
            ),
            // Stacked on d1: only a layer, so it folds.
            (
                "d2",
                ops(json!([{ "op": "text", "text": "Datum", "id": "headline" }])),
            ),
            // Stacked on d2 with a crop: stops there.
            ("d3", ops(json!([{ "op": "crop", "aspect": "1:1" }]))),
        ]);
        let sources: HashMap<&str, &str> =
            HashMap::from([("d1", "photo"), ("d2", "d1"), ("d3", "d2")]);
        let ops_of = |id: &str| stored.get(id).cloned();
        let source_of = |id: &str| sources.get(id).map(|s| s.to_string());

        let d = resolve("d2", &ops_of, &source_of).unwrap();
        assert_eq!(d.source, "photo");
        assert_eq!(d.folded, ["d1"]);
        let ids: Vec<&str> = d.ops.iter().map(|o| o["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["canvas", "headline", "text-2"]);
        assert_eq!(d.ops[2]["text"], "Datum");

        let d = resolve("d3", &ops_of, &source_of).unwrap();
        assert_eq!((d.source.as_str(), d.folded.len()), ("d2", 0));
        assert!(resolve("photo", &ops_of, &source_of).is_none());
    }

    #[test]
    fn designs_and_revisions_are_read_from_app_db() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("app.db")).unwrap();
        let ops = json!({ "v": 1, "kind": "local_edit", "ops": [{ "op": "text", "text": "A", "id": "headline" }] });
        crate::db::set_setting(&conn, "editor.local.v2", &ops.to_string()).unwrap();
        let thread = |src: &str, slot: &str| crate::db::Thread {
            source_asset_id: src.into(),
            role: "edit".into(),
            slot_field: Some(slot.into()),
        };
        crate::db::add_thread_roles(
            &conn,
            "v2",
            &[thread("photo", "edit"), thread("v1", REVISION)],
        )
        .unwrap();
        let d = of(&conn, "v2").unwrap();
        assert_eq!(d.source, "photo");
        assert_eq!(d.revision_of.as_deref(), Some("v1"));
        let line = current(&conn, &["other".into(), "v2".into()]).unwrap();
        assert!(
            line.starts_with("v2 (source photo; layers: headline: text \"A\""),
            "{line}"
        );
        assert!(current(&conn, &["other".into()]).is_none());
    }
}
