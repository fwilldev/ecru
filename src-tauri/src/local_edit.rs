//! Local edits: deterministic image edits without a model (text, logo, crop, rotate, flip, resize,
//! the editor's adjustments). The core validates the ops; the open window renders them with the
//! editor's WebGL renderer plus a 2D canvas for overlays (bridge op `local_edit`) and saves the
//! result through the editor's save path, so it is one new asset with an `edit` thread to its source.
//! Free: nothing leaves the machine.

use std::time::Duration;

use serde_json::{Map, Value, json};

use crate::mcp::{Host, Shared};

/// Chain `edit` op and bridge op.
pub const OP: &str = "local_edit";
pub const MAX_OPS: usize = 12;
/// Setting prefix of the ops of a local edit (the editor's own recipes use `editor.recipe.`).
pub const OPS_PREFIX: &str = "editor.local.";
const WAIT: Duration = Duration::from_secs(120);

pub const ANCHORS: [&str; 9] = [
    "top-left",
    "top",
    "top-right",
    "left",
    "center",
    "right",
    "bottom-left",
    "bottom",
    "bottom-right",
];
pub const FONTS: [&str; 6] = [
    "archivo",
    "jetbrains-mono",
    "helvetica",
    "georgia",
    "times",
    "impact",
];
/// The editor's adjustments and ranges (`src/features/editor/recipe.ts`, `ADJUST`).
const ADJUST: [(&str, f64, f64); 17] = [
    ("exposure", -3.0, 3.0),
    ("brightness", -100.0, 100.0),
    ("contrast", -100.0, 100.0),
    ("highlights", -100.0, 100.0),
    ("shadows", -100.0, 100.0),
    ("whites", -100.0, 100.0),
    ("blacks", -100.0, 100.0),
    ("temperature", -100.0, 100.0),
    ("tint", -100.0, 100.0),
    ("saturation", -100.0, 100.0),
    ("vibrance", -100.0, 100.0),
    ("sharpness", 0.0, 100.0),
    ("vignette", -100.0, 100.0),
    ("vignetteMidpoint", 0.0, 100.0),
    ("vignetteFeather", 0.0, 100.0),
    ("grain", 0.0, 100.0),
    ("grainSize", 0.0, 100.0),
];
pub const KINDS: [&str; 7] = [
    "adjust",
    "crop",
    "rotate",
    "flip",
    "resize",
    "overlay_image",
    "text",
];

fn num(o: &Map<String, Value>, k: &str, lo: f64, hi: f64) -> Result<Option<f64>, String> {
    match o.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => match v.as_f64() {
            Some(n) if (lo..=hi).contains(&n) => Ok(Some(n)),
            _ => Err(format!("`{k}` is a number from {lo} to {hi}")),
        },
    }
}

fn one_of(o: &Map<String, Value>, k: &str, allowed: &[&str]) -> Result<(), String> {
    match o.get(k) {
        None => Ok(()),
        Some(v) if v.as_str().is_some_and(|s| allowed.contains(&s)) => Ok(()),
        _ => Err(format!("`{k}` is one of {}", allowed.join(", "))),
    }
}

/// A CSS colour as the canvas takes it: `#rgb`, `#rrggbb`, `#rrggbbaa` or a colour name.
fn color(o: &Map<String, Value>, k: &str) -> Result<(), String> {
    let Some(v) = o.get(k) else { return Ok(()) };
    let s = v.as_str().unwrap_or_default();
    let ok = match s.strip_prefix('#') {
        Some(h) => [3, 4, 6, 8].contains(&h.len()) && h.chars().all(|c| c.is_ascii_hexdigit()),
        None => !s.is_empty() && s.len() <= 20 && s.chars().all(|c| c.is_ascii_alphabetic()),
    };
    if ok {
        Ok(())
    } else {
        Err(format!("`{k}` is a colour like #ffffff or white"))
    }
}

/// An asset id or a step reference.
pub fn asset_ref(s: &str) -> bool {
    s.starts_with("{{step:")
        || (!s.is_empty()
            && s.len() <= 100
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
}

fn only(o: &Map<String, Value>, allowed: &[&str]) -> Result<(), String> {
    match o
        .keys()
        .find(|k| *k != "op" && !allowed.contains(&k.as_str()))
    {
        Some(k) => Err(format!(
            "unknown field `{k}` (allowed: {})",
            allowed.join(", ")
        )),
        None => Ok(()),
    }
}

fn check_op(o: &Map<String, Value>) -> Result<(), String> {
    let kind = o.get("op").and_then(Value::as_str).unwrap_or("");
    match kind {
        "adjust" => {
            let keys: Vec<&str> = ADJUST.iter().map(|(k, ..)| *k).collect();
            only(o, &keys)?;
            if o.len() < 2 {
                return Err(format!("needs at least one of {}", keys.join(", ")));
            }
            for (k, lo, hi) in ADJUST {
                num(o, k, lo, hi)?;
            }
        }
        "crop" => {
            only(o, &["aspect", "anchor", "rect"])?;
            one_of(o, "anchor", &ANCHORS)?;
            match (o.get("aspect"), o.get("rect")) {
                (Some(a), None) => {
                    let ok = a
                        .as_str()
                        .and_then(|s| s.split_once(':'))
                        .is_some_and(|(w, h)| {
                            [w, h].iter().all(|n| {
                                n.trim().parse::<f64>().is_ok_and(|n| n > 0.0 && n <= 100.0)
                            })
                        });
                    if !ok {
                        return Err("`aspect` is a ratio like \"1:1\" or \"16:9\"".into());
                    }
                }
                (None, Some(Value::Object(r))) => {
                    let x = num(r, "x", 0.0, 1.0)?.unwrap_or(0.0);
                    let y = num(r, "y", 0.0, 1.0)?.unwrap_or(0.0);
                    let w = num(r, "w", 0.01, 1.0)?.ok_or("`rect` needs w and h")?;
                    let h = num(r, "h", 0.01, 1.0)?.ok_or("`rect` needs w and h")?;
                    if x + w > 1.0001 || y + h > 1.0001 {
                        return Err(
                            "`rect` must stay inside the image (x + w ≤ 1, y + h ≤ 1)".into()
                        );
                    }
                }
                _ => {
                    return Err(
                        "needs either `aspect` (\"16:9\") or `rect` ({x, y, w, h} from 0 to 1)"
                            .into(),
                    );
                }
            }
        }
        "rotate" => {
            only(o, &["degrees"])?;
            if !o
                .get("degrees")
                .and_then(Value::as_i64)
                .is_some_and(|d| [90, 180, 270, -90].contains(&d))
            {
                return Err("`degrees` is 90, 180 or 270 (clockwise)".into());
            }
        }
        "flip" => {
            only(o, &["axis"])?;
            if !o.contains_key("axis") {
                return Err("needs `axis` h or v".into());
            }
            one_of(o, "axis", &["h", "v"])?;
        }
        "resize" => {
            only(o, &["max", "width", "height"])?;
            let max = num(o, "max", 16.0, 8192.0)?;
            let w = num(o, "width", 16.0, 8192.0)?;
            let h = num(o, "height", 16.0, 8192.0)?;
            if max.is_none() && w.is_none() && h.is_none() {
                return Err("needs `max` (longest side in px) or `width`/`height`".into());
            }
            if max.is_some() && (w.is_some() || h.is_some()) {
                return Err("give either `max` or `width`/`height`".into());
            }
        }
        "overlay_image" => {
            only(
                o,
                &["asset", "anchor", "width_pct", "margin_pct", "opacity"],
            )?;
            if !o
                .get("asset")
                .and_then(Value::as_str)
                .is_some_and(asset_ref)
            {
                return Err("needs `asset`: the logo's asset id or {{step:N}}".into());
            }
            one_of(o, "anchor", &ANCHORS)?;
            num(o, "width_pct", 1.0, 100.0)?;
            num(o, "margin_pct", 0.0, 40.0)?;
            num(o, "opacity", 0.0, 1.0)?;
        }
        "text" => {
            only(
                o,
                &[
                    "text",
                    "anchor",
                    "x_pct",
                    "y_pct",
                    "size_pct",
                    "color",
                    "font",
                    "weight",
                    "shadow",
                    "outline",
                    "background",
                    "padding_pct",
                    "radius_pct",
                    "align",
                    "max_width_pct",
                    "margin_pct",
                ],
            )?;
            let text = o.get("text").and_then(Value::as_str).unwrap_or("");
            if text.trim().is_empty() || text.chars().count() > 500 {
                return Err("needs `text` (1 to 500 characters)".into());
            }
            one_of(o, "anchor", &ANCHORS)?;
            let x = num(o, "x_pct", 0.0, 100.0)?;
            let y = num(o, "y_pct", 0.0, 100.0)?;
            if x.is_some() != y.is_some() {
                return Err("give both `x_pct` and `y_pct`, or an `anchor`".into());
            }
            if x.is_some() && o.contains_key("anchor") {
                return Err("give either `anchor` or `x_pct`/`y_pct`".into());
            }
            num(o, "size_pct", 1.0, 50.0)?;
            num(o, "padding_pct", 0.0, 10.0)?;
            num(o, "radius_pct", 0.0, 10.0)?;
            num(o, "max_width_pct", 10.0, 100.0)?;
            num(o, "margin_pct", 0.0, 40.0)?;
            one_of(o, "font", &FONTS)?;
            one_of(o, "align", &["left", "center", "right"])?;
            color(o, "color")?;
            color(o, "outline")?;
            color(o, "background")?;
            match o.get("weight") {
                None => {}
                Some(Value::String(s)) if s == "normal" || s == "bold" => {}
                Some(v) if v.as_u64().is_some_and(|w| (100..=900).contains(&w)) => {}
                _ => return Err("`weight` is normal, bold or 100 to 900".into()),
            }
            if o.get("shadow").is_some_and(|v| !v.is_boolean()) {
                return Err("`shadow` is true or false".into());
            }
        }
        k => {
            return Err(format!("unknown op `{k}` (one of {})", KINDS.join(", ")));
        }
    }
    Ok(())
}

/// Validates a `local_edit` step: `source` plus 1 to `MAX_OPS` ops; errors name the op.
pub fn check(args: &Map<String, Value>) -> Result<(), String> {
    if !args
        .get("source")
        .and_then(Value::as_str)
        .is_some_and(asset_ref)
    {
        return Err("needs a `source` image (asset id or {{step:N}})".into());
    }
    let ops = args
        .get("ops")
        .and_then(Value::as_array)
        .filter(|l| !l.is_empty() && l.len() <= MAX_OPS)
        .ok_or_else(|| format!("needs `ops`: 1 to {MAX_OPS} edits"))?;
    for (i, op) in ops.iter().enumerate() {
        let o = op
            .as_object()
            .ok_or_else(|| format!("op {}: must be an object", i + 1))?;
        check_op(o).map_err(|e| {
            format!(
                "op {} ({}): {e}",
                i + 1,
                o.get("op").and_then(Value::as_str).unwrap_or("?")
            )
        })?;
    }
    Ok(())
}

pub fn is_video(core: &crate::Core, id: &str) -> bool {
    core.library
        .asset(id)
        .and_then(|a| a["mime"].as_str().map(|m| m.starts_with("video/")))
        .unwrap_or(false)
}

pub const VIDEO_ERROR: &str =
    "local edits work on images only; for a logo on a video use an `edit` step with op `overlay`";

/// Renders and saves one local edit in the open window; returns the new asset id.
pub async fn run(
    host: &Host,
    shared: &Shared,
    source: &str,
    ops: &Value,
    project: Option<&str>,
    name: &str,
) -> Result<String, String> {
    if is_video(host.core(), source) {
        return Err(VIDEO_ERROR.into());
    }
    let out = host
        .bridge(
            shared,
            OP,
            json!({ "source": source, "ops": ops, "project": project, "name": name }),
            WAIT,
        )
        .await?;
    out["assetId"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "the window returned no asset".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(ops: Value) -> Map<String, Value> {
        json!({ "action": "local_edit", "source": "a1", "ops": ops })
            .as_object()
            .cloned()
            .unwrap()
    }

    #[test]
    fn accepts_every_op_kind() {
        let ok = json!([
            { "op": "adjust", "contrast": 20, "exposure": -0.5, "temperature": 30 },
            { "op": "crop", "aspect": "16:9", "anchor": "top" },
            { "op": "crop", "rect": { "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.5 } },
            { "op": "rotate", "degrees": 90 },
            { "op": "flip", "axis": "h" },
            { "op": "resize", "max": 2048 },
            { "op": "resize", "width": 1080, "height": 1350 },
            { "op": "overlay_image", "asset": "{{step:1}}", "anchor": "bottom-right", "width_pct": 15, "margin_pct": 3, "opacity": 0.9 },
            { "op": "text", "text": "test", "anchor": "bottom", "size_pct": 8, "color": "#fff", "font": "archivo", "weight": "bold", "shadow": true, "outline": "black", "background": "#00000080", "padding_pct": 1, "radius_pct": 1, "align": "center", "max_width_pct": 80 },
            { "op": "text", "text": "x", "x_pct": 50, "y_pct": 10, "weight": 700 },
        ]);
        check(&step(ok)).unwrap();
    }

    #[test]
    fn errors_name_the_op_and_the_field() {
        let bad = [
            (json!([]), "needs `ops`"),
            (json!([{ "op": "blur" }]), "op 1 (blur): unknown op"),
            (json!([{ "op": "adjust" }]), "needs at least one of"),
            (
                json!([{ "op": "adjust", "contrast": 300 }]),
                "`contrast` is a number from -100 to 100",
            ),
            (json!([{ "op": "adjust", "hue": 3 }]), "unknown field `hue`"),
            (json!([{ "op": "crop" }]), "needs either `aspect`"),
            (
                json!([{ "op": "crop", "aspect": "wide" }]),
                "`aspect` is a ratio",
            ),
            (
                json!([{ "op": "crop", "rect": { "x": 0.5, "w": 0.8, "h": 1 } }]),
                "inside the image",
            ),
            (json!([{ "op": "rotate", "degrees": 45 }]), "90, 180 or 270"),
            (json!([{ "op": "flip" }]), "needs `axis`"),
            (json!([{ "op": "resize" }]), "needs `max`"),
            (
                json!([{ "op": "resize", "max": 900, "width": 300 }]),
                "either `max`",
            ),
            (json!([{ "op": "overlay_image" }]), "needs `asset`"),
            (
                json!([{ "op": "overlay_image", "asset": "../x" }]),
                "needs `asset`",
            ),
            (json!([{ "op": "text", "text": "" }]), "needs `text`"),
            (
                json!([{ "op": "text", "text": "a", "anchor": "middle" }]),
                "`anchor` is one of",
            ),
            (
                json!([{ "op": "text", "text": "a", "x_pct": 3 }]),
                "both `x_pct` and `y_pct`",
            ),
            (
                json!([{ "op": "text", "text": "a", "font": "comic" }]),
                "`font` is one of",
            ),
            (
                json!([{ "op": "text", "text": "a", "color": "rgb(0,0,0)" }]),
                "`color` is a colour",
            ),
            (
                json!([{ "op": "text", "text": "a", "weight": 50 }]),
                "`weight`",
            ),
            (
                json!([{ "op": "adjust", "contrast": 1 }, { "op": "text" }]),
                "op 2 (text)",
            ),
        ];
        for (ops, want) in bad {
            let e = check(&step(ops.clone())).unwrap_err();
            assert!(e.contains(want), "{ops}: {e}");
        }
        let mut s = step(json!([{ "op": "flip", "axis": "v" }]));
        s.remove("source");
        assert!(check(&s).unwrap_err().contains("needs a `source`"));
        let many = Value::Array(vec![json!({ "op": "flip", "axis": "v" }); MAX_OPS + 1]);
        assert!(check(&step(many)).is_err());
    }
}
