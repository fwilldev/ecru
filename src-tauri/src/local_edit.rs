//! Local edits: deterministic image edits without a model (text, logo, crop, rotate, flip, resize,
//! the editor's adjustments). The core validates the ops; the open window renders them with the
//! editor's WebGL renderer plus a 2D canvas for overlays (bridge op `local_edit`) and saves the
//! result through the editor's save path, so it is one new asset with an `edit` thread to its source.
//! On a video, only layers (`canvas`, `shape`, `text`, `overlay_image`) work: the window renders
//! them as one transparent PNG and the core composites it over the whole clip with ffmpeg
//! (`video_layers.rs`). Free: nothing leaves the machine.

use std::time::Duration;

use serde_json::{Map, Value, json};

use crate::mcp::{Host, Shared};

/// Chain `edit` op and bridge op.
pub const OP: &str = "local_edit";
pub const MAX_OPS: usize = 40;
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
pub const KINDS: [&str; 9] = [
    "adjust",
    "crop",
    "rotate",
    "flip",
    "resize",
    "canvas",
    "shape",
    "overlay_image",
    "text",
];
/// Ops that work on a video: layers over the whole clip, plus reframing to a canvas.
pub const VIDEO_OPS: [&str; 4] = ["canvas", "shape", "overlay_image", "text"];
/// Fields of a `text` op; a brand text style (templates) sets the same ones except `text` and placement.
pub const TEXT_FIELDS: [&str; 30] = [
    "text",
    "anchor",
    "x_pct",
    "y_pct",
    "offset_x_pct",
    "offset_y_pct",
    "rotation",
    "italic",
    "opacity",
    "max_lines",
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
    "line_height",
    "letter_spacing",
    "uppercase",
    "fit",
    "max_height_pct",
    "min_size_pct",
    "style",
    "id",
];

pub fn num(o: &Map<String, Value>, k: &str, lo: f64, hi: f64) -> Result<Option<f64>, String> {
    match o.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => match v.as_f64() {
            Some(n) if (lo..=hi).contains(&n) => Ok(Some(n)),
            _ => Err(format!("`{k}` is a number from {lo} to {hi}")),
        },
    }
}

pub fn one_of(o: &Map<String, Value>, k: &str, allowed: &[&str]) -> Result<(), String> {
    match o.get(k) {
        None => Ok(()),
        Some(v) if v.as_str().is_some_and(|s| allowed.contains(&s)) => Ok(()),
        _ => Err(format!("`{k}` is one of {}", allowed.join(", "))),
    }
}

/// A CSS colour as the canvas takes it: `#rgb`, `#rrggbb`, `#rrggbbaa` or a colour name.
pub fn color(o: &Map<String, Value>, k: &str) -> Result<(), String> {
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

pub fn only(o: &Map<String, Value>, allowed: &[&str]) -> Result<(), String> {
    match o
        .keys()
        .find(|k| *k != "op" && *k != "id" && !allowed.contains(&k.as_str()))
    {
        Some(k) => Err(format!(
            "unknown field `{k}` (allowed: {})",
            allowed.join(", ")
        )),
        None => Ok(()),
    }
}

fn boolean(o: &Map<String, Value>, k: &str) -> Result<(), String> {
    if o.get(k).is_some_and(|v| !v.is_boolean()) {
        return Err(format!("`{k}` is true or false"));
    }
    Ok(())
}

/// Placement of a layer: an `anchor` or `x_pct`+`y_pct` (from `lo` to `hi`), plus optional
/// offsets and a free rotation in degrees.
fn place(o: &Map<String, Value>, lo: f64, hi: f64) -> Result<(), String> {
    one_of(o, "anchor", &ANCHORS)?;
    let x = num(o, "x_pct", lo, hi)?;
    let y = num(o, "y_pct", lo, hi)?;
    if x.is_some() != y.is_some() {
        return Err("give both `x_pct` and `y_pct`, or an `anchor`".into());
    }
    if x.is_some() && o.contains_key("anchor") {
        return Err("give either `anchor` or `x_pct`/`y_pct`".into());
    }
    num(o, "offset_x_pct", -100.0, 100.0)?;
    num(o, "offset_y_pct", -100.0, 100.0)?;
    num(o, "rotation", -360.0, 360.0)?;
    Ok(())
}

/// Text look shared by text ops and brand text styles.
pub fn check_text_look(o: &Map<String, Value>) -> Result<(), String> {
    num(o, "size_pct", 0.5, 50.0)?;
    num(o, "padding_pct", 0.0, 10.0)?;
    num(o, "radius_pct", 0.0, 10.0)?;
    num(o, "max_width_pct", 10.0, 100.0)?;
    num(o, "max_height_pct", 2.0, 100.0)?;
    num(o, "min_size_pct", 0.5, 50.0)?;
    num(o, "margin_pct", 0.0, 40.0)?;
    num(o, "line_height", 0.6, 3.0)?;
    num(o, "letter_spacing", -0.2, 1.0)?;
    if let Some(f) = o.get("font")
        && !f.as_str().is_some_and(crate::fonts::valid_id)
    {
        return Err("`font` is a font id from list_fonts".into());
    }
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
    for k in ["shadow", "uppercase", "fit"] {
        boolean(o, k)?;
    }
    Ok(())
}

fn check_op(o: &Map<String, Value>) -> Result<(), String> {
    let kind = o.get("op").and_then(Value::as_str).unwrap_or("");
    if let Some(id) = o.get("id")
        && !id.as_str().is_some_and(|s| {
            !s.is_empty()
                && s.len() <= 40
                && s.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        })
    {
        return Err("`id` is a short layer name (letters, digits, - and _)".into());
    }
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
                &[
                    "asset",
                    "anchor",
                    "x_pct",
                    "y_pct",
                    "offset_x_pct",
                    "offset_y_pct",
                    "width_pct",
                    "height_pct",
                    "fit",
                    "margin_pct",
                    "opacity",
                    "radius_pct",
                    "mask",
                    "border",
                    "border_pct",
                    "shadow",
                    "rotation",
                ],
            )?;
            if !o
                .get("asset")
                .and_then(Value::as_str)
                .is_some_and(asset_ref)
            {
                return Err("needs `asset`: an image or logo asset id or {{step:N}}".into());
            }
            place(o, -50.0, 150.0)?;
            num(o, "width_pct", 1.0, 100.0)?;
            num(o, "height_pct", 1.0, 100.0)?;
            one_of(o, "fit", &["cover", "contain"])?;
            one_of(o, "mask", &["circle"])?;
            num(o, "margin_pct", 0.0, 40.0)?;
            num(o, "opacity", 0.0, 1.0)?;
            num(o, "radius_pct", 0.0, 50.0)?;
            num(o, "border_pct", 0.0, 10.0)?;
            color(o, "border")?;
            boolean(o, "shadow")?;
        }
        "canvas" => {
            only(o, &["width", "height", "fit", "anchor", "background"])?;
            for k in ["width", "height"] {
                num(o, k, 16.0, 8192.0)?.ok_or("needs `width` and `height` in px")?;
            }
            one_of(o, "fit", &["cover", "contain"])?;
            one_of(o, "anchor", &ANCHORS)?;
            if o.get("background").and_then(Value::as_str) != Some("blur") {
                color(o, "background")?;
            }
        }
        "shape" => {
            only(
                o,
                &[
                    "kind",
                    "x_pct",
                    "y_pct",
                    "offset_x_pct",
                    "offset_y_pct",
                    "w_pct",
                    "h_pct",
                    "anchor",
                    "margin_pct",
                    "fill",
                    "gradient",
                    "radius_pct",
                    "opacity",
                    "stroke",
                    "stroke_pct",
                    "rotation",
                ],
            )?;
            one_of(o, "kind", &["rect", "ellipse", "line"])?;
            let line = o.get("kind").and_then(Value::as_str) == Some("line");
            let min = if line { 0.0 } else { 0.1 };
            for k in ["w_pct", "h_pct"] {
                num(o, k, min, 100.0)?
                    .ok_or("needs `w_pct` and `h_pct` (size in % of the image)")?;
            }
            // Shapes are placed by their top-left corner (bars may start outside the image).
            place(o, -100.0, 100.0)?;
            num(o, "margin_pct", 0.0, 40.0)?;
            num(o, "radius_pct", 0.0, 50.0)?;
            num(o, "opacity", 0.0, 1.0)?;
            num(o, "stroke_pct", 0.0, 10.0)?;
            color(o, "fill")?;
            color(o, "stroke")?;
            match o.get("gradient") {
                None => {
                    if !line && !o.contains_key("fill") && !o.contains_key("stroke") {
                        return Err("needs `fill`, `gradient` or `stroke`".into());
                    }
                }
                Some(Value::Object(g)) => {
                    only(g, &["from", "to", "direction"])
                        .map_err(|e| format!("`gradient`: {e}"))?;
                    if !g.contains_key("from") || !g.contains_key("to") {
                        return Err("`gradient` needs `from` and `to` colours".into());
                    }
                    color(g, "from")?;
                    color(g, "to")?;
                    one_of(g, "direction", &["top", "bottom", "left", "right"])?;
                }
                Some(_) => {
                    return Err("`gradient` is {from, to, direction: top|bottom|left|right}".into());
                }
            }
        }
        "text" => {
            let fields: Vec<&str> = TEXT_FIELDS
                .iter()
                .copied()
                .filter(|k| *k != "style")
                .collect();
            if o.contains_key("style") {
                return Err("`style` (a brand text style) works in templates only".into());
            }
            only(o, &fields)?;
            let text = o.get("text").and_then(Value::as_str).unwrap_or("");
            if text.trim().is_empty() || text.chars().count() > 500 {
                return Err("needs `text` (1 to 500 characters)".into());
            }
            place(o, 0.0, 100.0)?;
            num(o, "opacity", 0.0, 1.0)?;
            boolean(o, "italic")?;
            if o.get("max_lines")
                .is_some_and(|v| !v.as_u64().is_some_and(|n| (1..=50).contains(&n)))
            {
                return Err("`max_lines` is a whole number from 1 to 50".into());
            }
            check_text_look(o)?;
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
    let mut seen = std::collections::HashSet::new();
    if let Some(id) = ops
        .iter()
        .filter_map(|o| o.get("id").and_then(Value::as_str))
        .find(|id| !seen.insert(*id))
    {
        return Err(format!("two layers have the id `{id}`; ids are unique"));
    }
    if let Some(r) = args.get("revision_of")
        && !r
            .as_str()
            .is_some_and(|r| asset_ref(r) && !r.starts_with('{'))
    {
        return Err("`revision_of` is the asset id of the design this one revises".into());
    }
    Ok(())
}

/// Ops drawn on top of the final pixels (the rest is geometry and colour).
pub const LAYER_OPS: [&str; 3] = ["shape", "overlay_image", "text"];

/// Gives every op without an `id` a stable one, so the LLM and the user can name layers: the first
/// text is `headline`, the first image `logo`, then `text-2`, `image-2`, `shape`, `shape-2`, ….
pub fn assign_ids(ops: &mut [Value]) {
    let mut taken: std::collections::HashSet<String> = ops
        .iter()
        .filter_map(|o| o.get("id").and_then(Value::as_str).map(str::to_owned))
        .collect();
    let mut counts: std::collections::HashMap<&'static str, usize> = Default::default();
    for o in ops.iter_mut().filter_map(Value::as_object_mut) {
        let kind = o.get("op").and_then(Value::as_str).unwrap_or("op");
        let (first, base): (&'static str, &'static str) = match kind {
            "text" => ("headline", "text"),
            "overlay_image" => ("logo", "image"),
            "shape" => ("shape", "shape"),
            "canvas" => ("canvas", "canvas"),
            "adjust" => ("adjust", "adjust"),
            "crop" => ("crop", "crop"),
            "rotate" => ("rotate", "rotate"),
            "flip" => ("flip", "flip"),
            "resize" => ("resize", "resize"),
            _ => ("layer", "layer"),
        };
        let n = counts.entry(base).or_insert(0);
        *n += 1;
        if o.get("id").and_then(Value::as_str).is_some() {
            continue;
        }
        let mut k = *n;
        let id = loop {
            let id = if k == 1 {
                first.to_owned()
            } else {
                format!("{base}-{k}")
            };
            if !taken.contains(&id) {
                break id;
            }
            k += 1;
        };
        taken.insert(id.clone());
        o.insert("id".into(), id.into());
    }
}

/// One layer as a compact line for the chat context: `headline: text "Sommerfest" top 9% fraunces`.
pub fn layer_line(o: &Value) -> String {
    let s = |k: &str| o.get(k).and_then(Value::as_str);
    let n = |k: &str| o.get(k).and_then(Value::as_f64);
    let kind = s("op").unwrap_or("?");
    let mut parts = vec![format!("{}: {kind}", s("id").unwrap_or("?"))];
    if let Some(t) = s("text") {
        let short: String = t.chars().take(40).collect();
        parts.push(format!("{short:?}"));
    }
    if let (Some(x), Some(y)) = (n("x_pct"), n("y_pct")) {
        parts.push(format!("at {x}/{y}%"));
    } else if let Some(a) = s("anchor") {
        parts.push(a.to_owned());
    }
    for (k, unit) in [
        ("size_pct", "% size"),
        ("width_pct", "% wide"),
        ("w_pct", "% w"),
        ("h_pct", "% h"),
    ] {
        if let Some(v) = n(k) {
            parts.push(format!("{v}{unit}"));
        }
    }
    for k in ["font", "kind", "fit"] {
        if let Some(v) = s(k) {
            parts.push(v.to_owned());
        }
    }
    if let (Some(w), Some(h)) = (n("width"), n("height")) {
        parts.push(format!("{w}x{h}"));
    }
    parts.join(" ")
}

pub fn is_video(core: &crate::Core, id: &str) -> bool {
    core.library
        .asset(id)
        .and_then(|a| a["mime"].as_str().map(|m| m.starts_with("video/")))
        .unwrap_or(false)
}

/// A local edit on a video: only layers (and a canvas) work there.
pub fn check_video(args: &Map<String, Value>) -> Result<(), String> {
    for (i, op) in args
        .get("ops")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .enumerate()
    {
        let kind = op.get("op").and_then(Value::as_str).unwrap_or("?");
        if !VIDEO_OPS.contains(&kind) {
            return Err(format!(
                "op {} ({kind}): on a video a local edit only adds layers ({}); use an `edit` step (trim, reframe) for the rest",
                i + 1,
                VIDEO_OPS.join(", ")
            ));
        }
    }
    Ok(())
}

pub const NO_FFMPEG: &str = "ffmpeg:ffmpeg is needed to put layers on a video";

/// Renders and saves one local edit in the open window; returns the new asset id.
pub async fn run(
    host: &Host,
    shared: &Shared,
    source: &str,
    ops: &Value,
    project: Option<&str>,
    name: &str,
    revision_of: Option<&str>,
) -> Result<String, String> {
    if is_video(host.core(), source) && host.core().ffmpeg.ffmpeg.is_none() {
        return Err(NO_FFMPEG.into());
    }
    let out = host
        .bridge(
            shared,
            OP,
            json!({ "source": source, "ops": ops, "project": project, "name": name, "revisionOf": revision_of }),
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
            { "op": "canvas", "width": 1080, "height": 1350, "fit": "contain", "background": "blur" },
            { "op": "canvas", "width": 1080, "height": 1080, "anchor": "top", "background": "#000" },
            { "id": "scrim", "op": "shape", "anchor": "bottom", "w_pct": 100, "h_pct": 40, "gradient": { "from": "#00000000", "to": "#000000cc", "direction": "bottom" } },
            { "op": "shape", "x_pct": 5, "y_pct": 80, "w_pct": 30, "h_pct": 5, "fill": "#ffcc00", "radius_pct": 50, "opacity": 0.8 },
            { "id": "headline", "op": "text", "text": "Hallo", "font": "fraunces", "weight": 800, "line_height": 1.05, "letter_spacing": 0.02, "uppercase": true, "fit": true, "max_height_pct": 30, "min_size_pct": 3 },
            { "op": "text", "text": "x", "font": "user-abc123" },
        ]);
        check(&step(ok)).unwrap();
    }

    #[test]
    fn new_ops_say_what_is_wrong() {
        let bad = [
            (
                json!([{ "op": "canvas", "width": 1080 }]),
                "needs `width` and `height`",
            ),
            (
                json!([{ "op": "canvas", "width": 1080, "height": 1080, "fit": "fill" }]),
                "`fit` is one of",
            ),
            (
                json!([{ "op": "canvas", "width": 1080, "height": 1080, "background": "#zz" }]),
                "`background` is a colour",
            ),
            (
                json!([{ "op": "shape", "w_pct": 10 }]),
                "needs `w_pct` and `h_pct`",
            ),
            (
                json!([{ "op": "shape", "w_pct": 10, "h_pct": 10 }]),
                "needs `fill`, `gradient` or `stroke`",
            ),
            (
                json!([{ "op": "shape", "w_pct": 10, "h_pct": 10, "gradient": { "from": "#000" } }]),
                "needs `from` and `to`",
            ),
            (
                json!([{ "op": "shape", "w_pct": 10, "h_pct": 10, "fill": "#000", "x_pct": 1, "anchor": "top" }]),
                "both `x_pct`",
            ),
            (
                json!([{ "op": "text", "text": "a", "style": "headline" }]),
                "templates only",
            ),
            (
                json!([{ "op": "text", "text": "a", "line_height": 9 }]),
                "`line_height`",
            ),
            (
                json!([{ "op": "text", "text": "a", "uppercase": "yes" }]),
                "`uppercase` is true or false",
            ),
            (
                json!([{ "id": "a b", "op": "flip", "axis": "h" }]),
                "`id` is a short layer name",
            ),
        ];
        for (ops, want) in bad {
            let e = check(&step(ops.clone())).unwrap_err();
            assert!(e.contains(want), "{ops}: {e}");
        }
    }

    #[test]
    fn free_design_layers_validate() {
        check(&step(json!([
            { "op": "text", "text": "Zeile 1\nZeile 2", "x_pct": 50, "y_pct": 20, "rotation": -8, "italic": true, "opacity": 0.8, "max_lines": 2, "offset_y_pct": -3 },
            { "op": "overlay_image", "asset": "photo2", "x_pct": 70, "y_pct": 60, "width_pct": 40, "height_pct": 30, "fit": "cover", "radius_pct": 8, "border": "#fff", "border_pct": 1, "shadow": true, "rotation": 4 },
            { "op": "overlay_image", "asset": "face", "anchor": "top-left", "width_pct": 20, "height_pct": 20, "mask": "circle", "offset_x_pct": 2 },
            { "op": "shape", "kind": "ellipse", "anchor": "center", "w_pct": 30, "h_pct": 30, "stroke": "#ffffff", "stroke_pct": 0.6 },
            { "op": "shape", "kind": "line", "anchor": "bottom", "w_pct": 60, "h_pct": 0, "stroke": "white", "margin_pct": 12 },
            { "op": "shape", "anchor": "top", "w_pct": 100, "h_pct": 12, "fill": "#000", "rotation": 2 },
        ])))
        .unwrap();
        let bad = [
            (
                json!([{ "op": "text", "text": "a", "max_lines": 0 }]),
                "`max_lines`",
            ),
            (
                json!([{ "op": "text", "text": "a", "rotation": 400 }]),
                "`rotation`",
            ),
            (
                json!([{ "op": "overlay_image", "asset": "a", "fit": "fill" }]),
                "`fit`",
            ),
            (
                json!([{ "op": "overlay_image", "asset": "a", "mask": "star" }]),
                "`mask`",
            ),
            (
                json!([{ "op": "shape", "kind": "star", "w_pct": 1, "h_pct": 1, "fill": "#000" }]),
                "`kind`",
            ),
            (
                json!([{ "op": "shape", "w_pct": 10, "h_pct": 0, "fill": "#000" }]),
                "`h_pct`",
            ),
            (
                json!([{ "op": "text", "text": "a", "id": "x" }, { "op": "text", "text": "b", "id": "x" }]),
                "two layers have the id `x`",
            ),
        ];
        for (ops, want) in bad {
            let e = check(&step(ops.clone())).unwrap_err();
            assert!(e.contains(want), "{ops}: {e}");
        }
        let mut s = step(json!([{ "op": "flip", "axis": "h" }]));
        s.insert("revision_of".into(), json!("{{step:1}}"));
        assert!(check(&s).unwrap_err().contains("revision_of"));
    }

    #[test]
    fn layers_get_stable_ids() {
        let mut ops = vec![
            json!({ "op": "canvas", "width": 1080, "height": 1350 }),
            json!({ "op": "shape", "w_pct": 100, "h_pct": 30, "fill": "#000" }),
            json!({ "op": "text", "text": "A" }),
            json!({ "op": "text", "text": "B", "id": "text-2" }),
            json!({ "op": "text", "text": "C" }),
            json!({ "op": "overlay_image", "asset": "logo1" }),
            json!({ "op": "overlay_image", "asset": "p" }),
        ];
        assign_ids(&mut ops);
        let ids: Vec<&str> = ops.iter().map(|o| o["id"].as_str().unwrap()).collect();
        assert_eq!(
            ids,
            [
                "canvas", "shape", "headline", "text-2", "text-3", "logo", "image-2"
            ]
        );
        assert_eq!(layer_line(&ops[2]), "headline: text \"A\"");
        assert_eq!(
            layer_line(
                &json!({ "id": "logo", "op": "overlay_image", "anchor": "bottom-right", "width_pct": 18 })
            ),
            "logo: overlay_image bottom-right 18% wide"
        );
    }

    #[test]
    fn videos_take_layers_only() {
        let s = step(json!([
            { "op": "canvas", "width": 1080, "height": 1920 },
            { "op": "text", "text": "Hi" },
            { "op": "overlay_image", "asset": "logo" },
            { "op": "shape", "anchor": "bottom", "w_pct": 100, "h_pct": 30, "fill": "#0008" },
        ]));
        check_video(&s).unwrap();
        let e = check_video(&step(
            json!([{ "op": "text", "text": "a" }, { "op": "adjust", "contrast": 5 }]),
        ))
        .unwrap_err();
        assert!(e.contains("op 2 (adjust)"), "{e}");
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
                "`font` is a font id",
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
