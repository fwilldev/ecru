//! Editor steps for the chat and the MCP server: open a document on an image without showing the
//! workspace, run editor ops (select, AI actions, layers, adjustments) and save a new asset with the
//! document behind it, so the user can open the layers in the Editor and a follow-up step continues
//! them. The core validates the ops; the window runs them (bridge ops `editor_step`, `editor_quote`,
//! `editor_get`, `editor_preview`, `src/features/editor/chat.ts`). Paid ops go through the window's
//! normal job path (preflight, budget, activity log, ledger) after the user clicked Run.

use std::time::Duration;

use serde_json::{Map, Value, json};

use crate::mcp::{Host, Shared};

/// Plan step action and chain `edit` op.
pub const OP: &str = "editor";
pub const MAX_OPS: usize = 20;
/// AI jobs run inside the step: long enough for a queue and a slow model.
const WAIT: Duration = Duration::from_secs(20 * 60);
const QUICK: Duration = Duration::from_secs(60);

pub const OPS: [&str; 8] = [
    "select",
    "ai",
    "text",
    "shape",
    "adjustment",
    "set_layer",
    "remove_layer",
    "move_layer",
];
pub const SELECT_BY: [&str; 9] = [
    "all",
    "none",
    "invert",
    "box",
    "subject",
    "background",
    "part",
    "depth",
    "text",
];
pub const AI_ACTIONS: [&str; 13] = [
    "fill",
    "harmonize",
    "remove",
    "expand",
    "bg_replace",
    "bg_remove",
    "relight",
    "detail",
    "face",
    "upscale",
    "instruct",
    "extract",
    "split",
];
pub const PARTS: [&str; 5] = ["face", "hair", "skin", "clothes", "background"];
pub const ADJUSTMENTS: [&str; 10] = [
    "basic",
    "curves",
    "levels",
    "hsl",
    "color_balance",
    "bw",
    "lut",
    "invert",
    "posterize",
    "threshold",
];
const MODES: [&str; 4] = ["replace", "add", "subtract", "intersect"];
const MOVES: [&str; 4] = ["top", "bottom", "up", "down"];
const PROMPTED: [&str; 3] = ["bg_replace", "relight", "instruct"];

fn text<'a>(o: &'a Map<String, Value>, k: &str) -> Option<&'a str> {
    o.get(k).and_then(Value::as_str)
}

fn frac(o: &Map<String, Value>, k: &str) -> Result<(), String> {
    crate::local_edit::num(o, k, 0.0, 1.0).map(|_| ())
}

/// Text fields only the editor knows (`TextOp` in localEdit.ts); a text with one of them becomes
/// point text or a text box. Checks them and returns the op as `local_edit` knows it.
fn check_editor_text(o: &Map<String, Value>) -> Result<Map<String, Value>, String> {
    use crate::local_edit::{num, one_of};
    const FLAGS: [&str; 4] = ["point", "underline", "strike", "small_caps"];
    const NUMBERS: [(&str, f64, f64); 6] = [
        ("box_w_pct", 1.0, 100.0),
        ("box_h_pct", 1.0, 100.0),
        ("h_scale", 10.0, 1000.0),
        ("baseline_shift", -3.0, 3.0),
        ("paragraph_spacing", 0.0, 10.0),
        ("outline_width", 0.0, 2.0),
    ];
    let mut plain = o.clone();
    for k in FLAGS {
        if plain.remove(k).is_some_and(|v| !v.is_boolean()) {
            return Err(format!("`{k}` is true or false"));
        }
    }
    for (k, lo, hi) in NUMBERS {
        num(o, k, lo, hi)?;
        plain.remove(k);
    }
    one_of(o, "valign", &["top", "middle", "bottom"])?;
    plain.remove("valign");
    if text(o, "align") == Some("justify") {
        plain.insert("align".into(), json!("left"));
    }
    if let Some(runs) = plain.remove("runs") {
        let words = text(o, "text").unwrap_or("");
        let runs = runs.as_array().ok_or("`runs` is a list")?;
        for r in runs {
            let r = r.as_object().ok_or("`runs` holds objects")?;
            match text(r, "match") {
                Some(m) if !m.is_empty() && words.contains(m) => {}
                _ => return Err("a run needs `match`: words that are in `text`".into()),
            }
            num(r, "size_pct", 0.1, 100.0)?;
        }
    }
    Ok(plain)
}

fn check_op(o: &Map<String, Value>, source: &str) -> Result<(), String> {
    let op = text(o, "op").unwrap_or("");
    match op {
        "select" => {
            let by = text(o, "by").ok_or("needs `by`")?;
            crate::local_edit::one_of(o, "by", &SELECT_BY)?;
            crate::local_edit::one_of(o, "mode", &MODES)?;
            crate::local_edit::num(o, "grow", -200.0, 200.0)?;
            crate::local_edit::num(o, "feather", 0.0, 200.0)?;
            match by {
                "box" => {
                    let r = o
                        .get("rect")
                        .and_then(Value::as_object)
                        .ok_or("`box` needs `rect` {x, y, w, h} as fractions 0…1")?;
                    for k in ["x", "y", "w", "h"] {
                        frac(r, k)?;
                    }
                    crate::local_edit::one_of(o, "shape", &["rect", "ellipse"])?;
                }
                "part" => {
                    if text(o, "part").is_none() {
                        return Err("`part` needs `part`".into());
                    }
                    crate::local_edit::one_of(o, "part", &PARTS)?;
                }
                "depth" => {
                    for k in ["near", "far", "softness"] {
                        frac(o, k)?;
                    }
                }
                "text" if text(o, "prompt").is_none_or(|p| p.trim().is_empty()) => {
                    return Err("`text` needs a `prompt` naming what to select".into());
                }
                _ => {}
            }
            Ok(())
        }
        "ai" => {
            if o.contains_key("layer") {
                if text(o, "layer").is_none_or(str::is_empty) {
                    return Err("`layer` is the id or name of a generated layer".into());
                }
                return Ok(());
            }
            let action = text(o, "action").ok_or("needs `action` (or `layer` to re-run)")?;
            crate::local_edit::one_of(o, "action", &AI_ACTIONS)?;
            if PROMPTED.contains(&action) && text(o, "prompt").is_none_or(|p| p.trim().is_empty()) {
                return Err(format!("`{action}` needs a `prompt`"));
            }
            crate::local_edit::num(o, "variants", 1.0, 4.0)?;
            crate::local_edit::num(o, "strength", 5.0, 80.0)?;
            if let Some(a) = o.get("aspect") {
                let ok = a.as_str().is_some_and(|a| {
                    a == "grow"
                        || a.split_once(':').is_some_and(|(w, h)| {
                            w.parse::<u32>().is_ok_and(|w| w > 0)
                                && h.parse::<u32>().is_ok_and(|h| h > 0)
                        })
                });
                if !ok {
                    return Err("`aspect` is `grow` or a ratio like `16:9`".into());
                }
            }
            Ok(())
        }
        "text" | "shape" => {
            let o = if op == "text" {
                check_editor_text(o)?
            } else {
                o.clone()
            };
            let mut step = Map::new();
            step.insert("source".into(), json!(source));
            step.insert("ops".into(), json!([o]));
            crate::local_edit::check(&step).map_err(|e| e.trim_start_matches("op 1 ").to_owned())
        }
        "adjustment" => {
            if text(o, "type").is_none() {
                return Err("needs `type`".into());
            }
            crate::local_edit::one_of(o, "type", &ADJUSTMENTS)?;
            if o.get("values").is_some_and(|v| !v.is_object()) {
                return Err("`values` is an object".into());
            }
            Ok(())
        }
        "set_layer" | "remove_layer" | "move_layer" => {
            if text(o, "layer").is_none_or(str::is_empty) {
                return Err("needs `layer` (id, name, `top` or `active`)".into());
            }
            crate::local_edit::num(o, "opacity", 0.0, 100.0)?;
            if op == "move_layer" {
                crate::local_edit::one_of(o, "to", &MOVES)?;
            }
            Ok(())
        }
        _ => Err(format!("unknown op; one of {}", OPS.join(", "))),
    }
}

/// Validates an `editor` step: `source` plus 1 to `MAX_OPS` ops; errors name the op.
pub fn check(args: &Map<String, Value>) -> Result<(), String> {
    let source = text(args, "source")
        .filter(|s| crate::local_edit::asset_ref(s))
        .ok_or("needs a `source` image (asset id or {{step:N}})")?;
    let ops = args
        .get("ops")
        .and_then(Value::as_array)
        .filter(|l| !l.is_empty() && l.len() <= MAX_OPS)
        .ok_or_else(|| format!("needs `ops`: 1 to {MAX_OPS} editor ops"))?;
    for (i, op) in ops.iter().enumerate() {
        let o = op
            .as_object()
            .ok_or_else(|| format!("op {}: must be an object", i + 1))?;
        check_op(o, source)
            .map_err(|e| format!("op {} ({}): {e}", i + 1, text(o, "op").unwrap_or("?")))?;
    }
    Ok(())
}

/// Whether an op may cost money (the window's quote decides; this only guards the MCP confirm).
pub fn may_pay(ops: &Value) -> bool {
    ops.as_array().into_iter().flatten().any(|o| {
        text(o.as_object().unwrap_or(&Map::new()), "op") == Some("ai")
            || o["by"].as_str() == Some("text")
    })
}

/// The window's price check: `{paid: [{op, action, model, name, provider, usd}], totalUsd, unknown}`.
pub async fn quote(
    host: &Host,
    shared: &Shared,
    source: &str,
    ops: &Value,
) -> Result<Value, String> {
    host.bridge(
        shared,
        "editor_quote",
        json!({ "source": source, "ops": ops }),
        QUICK,
    )
    .await
}

/// Model names and providers of a quote, for the plan card.
pub fn quote_models(q: &Value) -> Option<String> {
    let names: Vec<String> = q["paid"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|p| {
            format!(
                "{} · {}",
                p["name"].as_str().unwrap_or("?"),
                p["provider"].as_str().unwrap_or("?")
            )
        })
        .collect();
    (!names.is_empty()).then(|| names.join(", "))
}

/// Runs the ops in the window and saves the result; returns the new asset id.
pub async fn run(
    host: &Host,
    shared: &Shared,
    source: &str,
    ops: &Value,
    project: Option<&str>,
    name: &str,
) -> Result<String, String> {
    let out = host
        .bridge(
            shared,
            "editor_step",
            json!({ "source": source, "ops": ops, "project": project, "name": name }),
            WAIT,
        )
        .await?;
    out["assetId"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "the window returned no asset".into())
}

/// `get_document`: layers, generated-layer settings, the kept selection and what each action can use.
pub async fn get(host: &Host, shared: &Shared, args: &Value) -> Result<Value, String> {
    host.bridge(
        shared,
        "editor_get",
        json!({ "asset_id": args["asset_id"] }),
        QUICK,
    )
    .await
}

/// `preview_document`: free ops on a throwaway copy; returns the JPEG data URL apart.
pub async fn preview(
    host: &Host,
    shared: &Shared,
    args: &Value,
    max: u32,
) -> Result<(Value, Option<(String, String)>), String> {
    let ops = args.get("ops").cloned().unwrap_or_else(|| json!([]));
    if ops.as_array().is_some_and(|l| !l.is_empty()) {
        let mut step = Map::new();
        step.insert("source".into(), args["asset_id"].clone());
        step.insert("ops".into(), ops.clone());
        check(&step)?;
    }
    let mut out = host
        .bridge(
            shared,
            "editor_preview",
            json!({ "asset_id": args["asset_id"], "ops": ops, "max": max }),
            Duration::from_secs(5 * 60),
        )
        .await?;
    let image = out
        .get("image")
        .and_then(Value::as_str)
        .and_then(|u| u.strip_prefix("data:image/jpeg;base64,"))
        .map(|b| ("image/jpeg".to_owned(), b.to_owned()));
    if let Some(o) = out.as_object_mut() {
        o.remove("image");
    }
    Ok((out, image))
}

/// Shown to the LLM (propose_plan and edit_document).
pub const OPS_DOC: &str = "editor: layered, non-destructive edits on `source` (asset id or `{{step:N}}`), saved as a new image whose layers the user can open in the Editor; give an earlier editor result as `source` to change its layers instead of stacking on the flat image (get_document shows them). Ops run in order: \
select {by: all|none|invert|box (rect {x,y,w,h} fractions 0..1, shape rect|ellipse)|subject|background|part (part face|hair|skin|clothes|background)|depth (near, far, softness 0..1; 1 = nearest)|text (prompt, a provider model: paid), mode replace|add|subtract|intersect, grow px (negative shrinks), feather px}; subject/background/part/depth run locally and free when the model is downloaded; \
ai {action: instruct|fill|remove|expand|bg_replace|harmonize|bg_remove|relight|detail|face|upscale|extract|split, prompt (instruct, bg_replace, relight need one), model (id from get_document › actions; default: the one marked auto), variants 1..4, aspect (expand: grow or 16:9…), strength 5..80 (detail), fill_hole (extract)} or ai {layer: generated layer id/name, prompt} to re-run it with a changed prompt; with a selection every action changes only the selected area (instruct = \"Edit selection\", without one the whole image); instruct takes a command (\"remove these plants\") and runs instruction models (style instruct), fill takes a description of what should appear, or no prompt to continue the surroundings; harmonize {layer} matches a pasted layer to the light and colours below it; remove needs no prompt; fill and remove need a selection first; local models are free, provider models are paid and need the user's Run; \
text / shape: the same fields as local_edit text and shape ops, as a new layer; text also takes point (true: lines break only at \\n) or box_w_pct, box_h_pct (a text box that wraps, % of the image) with valign top|middle|bottom, align justify, underline, strike, small_caps, h_scale % (width of the letters), baseline_shift em, paragraph_spacing em, outline_width em (0.04 = default; outline is the colour), runs [{match: words in the text, then weight, italic, color, size_pct, font, underline …}] for single words in another style; \
adjustment {type: basic|curves|levels|hsl|color_balance|bw|lut|invert|posterize|threshold, values (basic: exposure, contrast, highlights, shadows, whites, blacks, temperature, tint, vibrance, saturation, clarity …), name}; \
set_layer {layer: id|name|top|active, name, opacity 0..100, blend, visible, values (adjustment), set (text/shape fields)}; remove_layer {layer}; move_layer {layer, to top|bottom|up|down}.";

#[cfg(test)]
mod tests {
    use super::*;

    fn step(ops: Value) -> Map<String, Value> {
        json!({ "action": "editor", "source": "a1", "ops": ops })
            .as_object()
            .cloned()
            .unwrap()
    }

    #[test]
    fn accepts_every_op() {
        check(&step(json!([
            { "op": "select", "by": "subject" },
            { "op": "select", "by": "box", "rect": { "x": 0.1, "y": 0.1, "w": 0.5, "h": 0.5 }, "mode": "add", "feather": 4 },
            { "op": "select", "by": "part", "part": "hair" },
            { "op": "select", "by": "depth", "near": 1, "far": 0.6 },
            { "op": "select", "by": "text", "prompt": "the red car" },
            { "op": "ai", "action": "fill", "prompt": "a hot-air balloon", "variants": 2 },
            { "op": "ai", "action": "fill" },
            { "op": "ai", "action": "harmonize", "layer": "top" },
            { "op": "ai", "action": "remove" },
            { "op": "ai", "action": "expand", "aspect": "16:9" },
            { "op": "ai", "layer": "Fill", "prompt": "a blue balloon" },
            { "op": "text", "text": "Hello", "anchor": "bottom", "size_pct": 8 },
            { "op": "text", "text": "Big sale today", "box_w_pct": 40, "box_h_pct": 20, "valign": "middle", "align": "justify",
              "underline": true, "outline": "#000", "outline_width": 0.1, "runs": [{ "match": "sale", "color": "#f00" }] },
            { "op": "shape", "w_pct": 20, "h_pct": 5, "fill": "#000" },
            { "op": "adjustment", "type": "basic", "values": { "contrast": 20 } },
            { "op": "set_layer", "layer": "top", "opacity": 50, "blend": "multiply" },
            { "op": "move_layer", "layer": "Fill", "to": "bottom" },
            { "op": "remove_layer", "layer": "active" },
        ])))
        .unwrap();
    }

    #[test]
    fn errors_name_the_op() {
        for (ops, want) in [
            (
                json!([{ "op": "select", "by": "box" }]),
                "op 1 (select): `box` needs `rect`",
            ),
            (json!([{ "op": "select", "by": "lasso" }]), "`by` is one of"),
            (
                json!([{ "op": "ai", "action": "bg_replace" }]),
                "`bg_replace` needs a `prompt`",
            ),
            (
                json!([{ "op": "ai", "action": "remove", "variants": 9 }]),
                "`variants`",
            ),
            (
                json!([{ "op": "ai", "action": "expand", "aspect": "wide" }]),
                "`aspect`",
            ),
            (json!([{ "op": "text" }]), "op 1 (text)"),
            (
                json!([{ "op": "text", "text": "a", "point": 1 }]),
                "`point` is true or false",
            ),
            (
                json!([{ "op": "text", "text": "a", "runs": [{ "match": "b" }] }]),
                "a run needs `match`",
            ),
            (
                json!([{ "op": "text", "text": "a", "glow": 1 }]),
                "unknown field `glow`",
            ),
            (
                json!([{ "op": "adjustment", "type": "glow" }]),
                "`type` is one of",
            ),
            (
                json!([{ "op": "move_layer", "layer": "x", "to": "left" }]),
                "`to` is one of",
            ),
            (json!([{ "op": "paint" }]), "unknown op"),
            (json!([]), "1 to 20"),
        ] {
            let e = check(&step(ops)).unwrap_err();
            assert!(e.contains(want), "{e}");
        }
        assert!(
            check(
                &json!({ "ops": [{ "op": "select", "by": "all" }] })
                    .as_object()
                    .unwrap()
                    .clone()
            )
            .is_err()
        );
    }

    #[test]
    fn paid_guard_and_quote_names() {
        assert!(may_pay(&json!([{ "op": "ai", "action": "remove" }])));
        assert!(may_pay(
            &json!([{ "op": "select", "by": "text", "prompt": "x" }])
        ));
        assert!(!may_pay(
            &json!([{ "op": "select", "by": "subject" }, { "op": "text", "text": "a" }])
        ));
        let q = json!({ "paid": [{ "name": "FLUX.1 Fill", "provider": "fal" }] });
        assert_eq!(quote_models(&q).as_deref(), Some("FLUX.1 Fill · fal"));
        assert_eq!(quote_models(&json!({ "paid": [] })), None);
    }
}
