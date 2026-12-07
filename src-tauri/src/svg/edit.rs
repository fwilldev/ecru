//! Deterministic SVG edits on the sanitized tree: JSON operations (the same schema for the editor UI
//! and for LLM answers on large files), palette extraction and recolouring, text and element lists,
//! and the outline sent to an LLM instead of a large file.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::sanitize::{self, El, Kid};

/// Edit operations. Targets are element keys (`id` or `@<index>`, see `sanitize::stamp_keys`) of the
/// document the batch was made for; all targets resolve before the first operation runs.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    /// `value: null` removes the attribute.
    SetAttr {
        id: String,
        name: String,
        value: Option<String>,
    },
    /// Replaces the element's content with one text node.
    SetText {
        id: String,
        text: String,
    },
    /// Sets (or with `null` removes) properties in the `style` attribute.
    SetStyle {
        id: String,
        props: BTreeMap<String, Option<String>>,
    },
    /// Replaces the element with sanitized markup (one or more elements).
    Replace {
        id: String,
        svg: String,
    },
    /// Inserts sanitized markup into `parent` at `index` (default: at the end).
    Insert {
        parent: String,
        index: Option<usize>,
        svg: String,
    },
    Delete {
        id: String,
    },
    /// Replaces colours everywhere at once (`#rrggbb` → `#rrggbb`), so swaps work.
    Recolor {
        map: BTreeMap<String, String>,
    },
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Applied {
    pub applied: usize,
    /// One line per rejected operation (`#n: reason`).
    pub rejected: Vec<String>,
}

const MAX_VALUE: usize = 20_000;

/// Path of child indices from the root to every keyed element.
fn index(root: &El) -> BTreeMap<String, Vec<usize>> {
    fn walk(e: &El, path: &mut Vec<usize>, out: &mut BTreeMap<String, Vec<usize>>) {
        out.insert(e.key.clone(), path.clone());
        for (i, k) in e.kids.iter().enumerate() {
            if let Kid::El(c) = k {
                path.push(i);
                walk(c, path, out);
                path.pop();
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(root, &mut Vec::new(), &mut out);
    out
}

fn at<'a>(root: &'a mut El, path: &[usize]) -> Option<&'a mut El> {
    let mut e = root;
    for &i in path {
        e = match e.kids.get_mut(i)? {
            Kid::El(c) => c,
            Kid::Text(_) => return None,
        };
    }
    Some(e)
}

/// Applies a batch; rejected operations are skipped and reported. The result is re-sanitized by the
/// caller (`serialize` + `sanitize::parse`), so an operation can never smuggle in a disallowed value.
pub fn apply(root: &mut El, ops: &[Op]) -> Applied {
    let paths = index(root);
    // Deletions and replacements shift sibling indices, so targets are marked first and found by mark.
    let mut marks: BTreeMap<String, String> = BTreeMap::new();
    for (i, op) in ops.iter().enumerate() {
        for key in targets(op) {
            if let Some(path) = paths.get(key)
                && let Some(e) = at(root, path)
            {
                let mark = format!("\u{1}{i}:{key}");
                e.key = mark.clone();
                marks.insert(key.to_owned(), mark);
            }
        }
    }
    let mut applied = 0;
    let mut rejected = Vec::new();
    for (i, op) in ops.iter().enumerate() {
        match apply_one(root, op, &marks) {
            Ok(()) => applied += 1,
            Err(e) => rejected.push(format!("#{}: {e}", i + 1)),
        }
    }
    sanitize::stamp_keys(root);
    Applied { applied, rejected }
}

fn targets(op: &Op) -> Vec<&str> {
    match op {
        Op::SetAttr { id, .. }
        | Op::SetText { id, .. }
        | Op::SetStyle { id, .. }
        | Op::Replace { id, .. }
        | Op::Delete { id } => vec![id],
        Op::Insert { parent, .. } => vec![parent],
        Op::Recolor { .. } => vec![],
    }
}

fn find_path(e: &El, key: &str) -> Option<Vec<usize>> {
    if e.key == key {
        return Some(Vec::new());
    }
    for (i, k) in e.kids.iter().enumerate() {
        if let Kid::El(c) = k
            && let Some(mut p) = find_path(c, key)
        {
            p.insert(0, i);
            return Some(p);
        }
    }
    None
}

fn apply_one(root: &mut El, op: &Op, marks: &BTreeMap<String, String>) -> Result<(), String> {
    let path_of = |root: &El, key: &str| -> Result<Vec<usize>, String> {
        let mark = marks.get(key).ok_or(format!("no element `{key}`"))?;
        find_path(root, mark).ok_or(format!("element `{key}` is gone"))
    };
    match op {
        Op::SetAttr { id, name, value } => {
            let p = path_of(root, id)?;
            let e = at(root, &p).ok_or("bad path")?;
            match value {
                None => e.set_attr(name, None),
                Some(v) => {
                    if v.len() > MAX_VALUE {
                        return Err("value too long".into());
                    }
                    let clean = sanitize::clean_attr(&e.name, name, v)
                        .ok_or(format!("attribute `{name}` or its value is not allowed"))?;
                    e.set_attr(name, Some(&clean));
                }
            }
        }
        Op::SetText { id, text } => {
            let p = path_of(root, id)?;
            let e = at(root, &p).ok_or("bad path")?;
            if !matches!(
                e.name.as_str(),
                "text" | "tspan" | "textPath" | "title" | "desc"
            ) {
                return Err(format!("`{id}` is a <{}>, not text", e.name));
            }
            if text.len() > MAX_VALUE {
                return Err("text too long".into());
            }
            e.kids = vec![Kid::Text(text.clone())];
        }
        Op::SetStyle { id, props } => {
            let p = path_of(root, id)?;
            let e = at(root, &p).ok_or("bad path")?;
            let mut decl = parse_style(e.attr("style").unwrap_or_default());
            for (k, v) in props {
                let k = k.trim().to_ascii_lowercase();
                if !sanitize::ATTRIBUTES.contains(&k.as_str()) && k != "display" {
                    return Err(format!("style property `{k}` is not allowed"));
                }
                decl.retain(|(n, _)| *n != k);
                if let Some(v) = v {
                    decl.push((k, v.trim().to_owned()));
                }
            }
            let css = decl
                .iter()
                .map(|(k, v)| format!("{k}:{v}"))
                .collect::<Vec<_>>()
                .join(";");
            if css.is_empty() {
                e.set_attr("style", None);
            } else {
                let clean = sanitize::clean_css(&css).ok_or("style value is not allowed")?;
                e.set_attr("style", Some(&clean));
            }
        }
        Op::Replace { id, svg } => {
            let p = path_of(root, id)?;
            let (last, parent) = p.split_last().ok_or("the root cannot be replaced")?;
            let new = sanitize::parse_fragment(svg)?;
            if new.is_empty() {
                return Err("replacement has no allowed elements".into());
            }
            let parent = at(root, parent).ok_or("bad path")?;
            parent
                .kids
                .splice(*last..=*last, new.into_iter().map(Kid::El));
        }
        Op::Insert { parent, index, svg } => {
            let p = path_of(root, parent)?;
            let new = sanitize::parse_fragment(svg)?;
            if new.is_empty() {
                return Err("insert has no allowed elements".into());
            }
            let e = at(root, &p).ok_or("bad path")?;
            let i = index.unwrap_or(e.kids.len()).min(e.kids.len());
            e.kids.splice(i..i, new.into_iter().map(Kid::El));
        }
        Op::Delete { id } => {
            let p = path_of(root, id)?;
            let (last, parent) = p.split_last().ok_or("the root cannot be deleted")?;
            at(root, parent).ok_or("bad path")?.kids.remove(*last);
        }
        Op::Recolor { map } => {
            let map: BTreeMap<String, String> = map
                .iter()
                .map(|(a, b)| {
                    Ok((
                        normalize(a).ok_or(format!("`{a}` is not a colour"))?,
                        normalize(b).ok_or(format!("`{b}` is not a colour"))?,
                    ))
                })
                .collect::<Result<_, String>>()?;
            recolor(root, &map);
        }
    }
    Ok(())
}

pub fn parse_style(s: &str) -> Vec<(String, String)> {
    s.split(';')
        .filter_map(|d| {
            let (k, v) = d.split_once(':')?;
            let k = k.trim().to_ascii_lowercase();
            (!k.is_empty()).then(|| (k, v.trim().to_owned()))
        })
        .collect()
}

/* Colours */

const COLOR_PROPS: &[&str] = &[
    "fill",
    "stroke",
    "stop-color",
    "flood-color",
    "lighting-color",
    "color",
];

const NAMED: &[(&str, &str)] = &[
    ("black", "#000000"),
    ("white", "#ffffff"),
    ("red", "#ff0000"),
    ("green", "#008000"),
    ("blue", "#0000ff"),
    ("yellow", "#ffff00"),
    ("cyan", "#00ffff"),
    ("aqua", "#00ffff"),
    ("magenta", "#ff00ff"),
    ("fuchsia", "#ff00ff"),
    ("gray", "#808080"),
    ("grey", "#808080"),
    ("silver", "#c0c0c0"),
    ("maroon", "#800000"),
    ("olive", "#808000"),
    ("lime", "#00ff00"),
    ("teal", "#008080"),
    ("navy", "#000080"),
    ("purple", "#800080"),
    ("orange", "#ffa500"),
    ("pink", "#ffc0cb"),
    ("brown", "#a52a2a"),
    ("gold", "#ffd700"),
    ("beige", "#f5f5dc"),
    ("ivory", "#fffff0"),
    ("crimson", "#dc143c"),
    ("coral", "#ff7f50"),
    ("salmon", "#fa8072"),
    ("tomato", "#ff6347"),
    ("indigo", "#4b0082"),
    ("violet", "#ee82ee"),
    ("turquoise", "#40e0d0"),
    ("skyblue", "#87ceeb"),
    ("darkblue", "#00008b"),
    ("darkgreen", "#006400"),
    ("darkred", "#8b0000"),
    ("darkgray", "#a9a9a9"),
    ("darkgrey", "#a9a9a9"),
    ("lightgray", "#d3d3d3"),
    ("lightgrey", "#d3d3d3"),
    ("whitesmoke", "#f5f5f5"),
];

/// `#rrggbb` for hex (3/6 digits, 4/8 with alpha dropped), `rgb()` and common names; None otherwise.
pub fn normalize(c: &str) -> Option<String> {
    let c = c.trim().to_ascii_lowercase();
    if let Some(h) = c.strip_prefix('#') {
        if !h.chars().all(|x| x.is_ascii_hexdigit()) {
            return None;
        }
        let full: String = match h.len() {
            3 | 4 => h[..3].chars().flat_map(|x| [x, x]).collect(),
            6 | 8 => h[..6].to_owned(),
            _ => return None,
        };
        return Some(format!("#{full}"));
    }
    if let Some(args) = c
        .strip_prefix("rgb(")
        .or_else(|| c.strip_prefix("rgba("))
        .and_then(|r| r.strip_suffix(')'))
    {
        let parts: Vec<&str> = args
            .split([',', ' ', '/'])
            .filter(|p| !p.is_empty())
            .collect();
        if parts.len() < 3 {
            return None;
        }
        let mut rgb = [0u8; 3];
        for (i, p) in parts[..3].iter().enumerate() {
            let v = match p.strip_suffix('%') {
                Some(n) => n.parse::<f64>().ok()? * 2.55,
                None => p.parse::<f64>().ok()?,
            };
            rgb[i] = v.round().clamp(0.0, 255.0) as u8;
        }
        return Some(format!("#{:02x}{:02x}{:02x}", rgb[0], rgb[1], rgb[2]));
    }
    NAMED
        .iter()
        .find(|(n, _)| *n == c)
        .map(|(_, h)| (*h).to_owned())
}

/// Calls `f` for each colour value in a CSS text; `f` may return a replacement.
fn map_css(css: &str, f: &mut impl FnMut(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(css.len());
    let mut seg = String::new();
    let flush = |seg: &mut String, out: &mut String, f: &mut dyn FnMut(&str) -> Option<String>| {
        if let Some((k, v)) = seg.split_once(':')
            && COLOR_PROPS.contains(&k.trim().to_ascii_lowercase().as_str())
        {
            let (val, imp) = match v.trim().strip_suffix("!important") {
                Some(x) => (x.trim(), " !important"),
                None => (v.trim(), ""),
            };
            if let Some(new) = f(val) {
                out.push_str(&format!("{}: {new}{imp}", k.trim_end()));
                seg.clear();
                return;
            }
        }
        out.push_str(seg);
        seg.clear();
    };
    for ch in css.chars() {
        if matches!(ch, ';' | '{' | '}') {
            flush(&mut seg, &mut out, f);
            out.push(ch);
        } else {
            seg.push(ch);
        }
    }
    flush(&mut seg, &mut out, f);
    out
}

fn each_color(e: &El, f: &mut impl FnMut(&str)) {
    for (k, v) in &e.attrs {
        if COLOR_PROPS.contains(&k.as_str()) {
            f(v);
        } else if k == "style" {
            map_css(v, &mut |c| {
                f(c);
                None
            });
        }
    }
    if e.name == "style" {
        map_css(&e.text(), &mut |c| {
            f(c);
            None
        });
    }
    e.elements().for_each(|c| each_color(c, f));
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Swatch {
    pub color: String,
    pub uses: usize,
}

/// Every fill/stroke/stop colour (attributes, inline `style`, `<style>`), most used first.
pub fn palette(root: &El) -> Vec<Swatch> {
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    each_color(root, &mut |c| {
        if let Some(n) = normalize(c) {
            *counts.entry(n).or_default() += 1;
        }
    });
    let mut out: Vec<Swatch> = counts
        .into_iter()
        .map(|(color, uses)| Swatch { color, uses })
        .collect();
    out.sort_by(|a, b| b.uses.cmp(&a.uses).then(a.color.cmp(&b.color)));
    out
}

fn recolor(e: &mut El, map: &BTreeMap<String, String>) {
    let mut swap = |c: &str| normalize(c).and_then(|n| map.get(&n).cloned());
    for (k, v) in e.attrs.iter_mut() {
        if COLOR_PROPS.contains(&k.as_str()) {
            if let Some(n) = swap(v) {
                *v = n;
            }
        } else if k == "style" {
            *v = map_css(v, &mut swap);
        }
    }
    if e.name == "style" {
        let css = map_css(&e.text(), &mut swap);
        e.kids = vec![Kid::Text(css)];
    }
    for k in &mut e.kids {
        if let Kid::El(c) = k {
            recolor(c, map);
        }
    }
}

/* Lists for the editor */

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TextInfo {
    pub key: String,
    pub text: String,
    pub font_family: Option<String>,
    pub font_size: Option<String>,
    pub font_weight: Option<String>,
}

/// A presentation value as the renderer sees it: `style` wins over the attribute.
pub fn prop(e: &El, name: &str) -> Option<String> {
    parse_style(e.attr("style").unwrap_or_default())
        .into_iter()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v)
        .or_else(|| e.attr(name).map(str::to_owned))
}

pub fn texts(root: &El) -> Vec<TextInfo> {
    fn walk(e: &El, out: &mut Vec<TextInfo>) {
        if e.name == "text" {
            out.push(TextInfo {
                key: e.key.clone(),
                text: e.text().trim().to_owned(),
                font_family: prop(e, "font-family"),
                font_size: prop(e, "font-size"),
                font_weight: prop(e, "font-weight"),
            });
            return;
        }
        e.elements().for_each(|c| walk(c, out));
    }
    let mut out = Vec::new();
    walk(root, &mut out);
    out
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ElementInfo {
    pub key: String,
    pub name: String,
    pub depth: usize,
    pub label: String,
    pub hidden: bool,
}

const SHAPES: &[&str] = &[
    "svg", "g", "use", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text",
    "image",
];

/// Visible structure (shapes, groups, texts) in document order; defs and styles are left out.
pub fn elements(root: &El) -> Vec<ElementInfo> {
    fn walk(e: &El, depth: usize, out: &mut Vec<ElementInfo>) {
        if !SHAPES.contains(&e.name.as_str()) {
            return;
        }
        let text = e.text();
        let label = e
            .attr("id")
            .map(str::to_owned)
            .or_else(|| (e.name == "text").then(|| text.trim().chars().take(40).collect()))
            .unwrap_or_default();
        out.push(ElementInfo {
            key: e.key.clone(),
            name: e.name.clone(),
            depth,
            label,
            hidden: prop(e, "display").as_deref() == Some("none"),
        });
        if e.name != "text" {
            e.elements().for_each(|c| walk(c, depth + 1, out));
        }
    }
    let mut out = Vec::new();
    walk(root, 0, &mut out);
    out
}

/// Compact tree for an LLM: one line per element with its key and attributes, long values cut.
pub fn outline(root: &El, selected: &[String]) -> String {
    fn walk(e: &El, depth: usize, out: &mut String) {
        out.push_str(&"  ".repeat(depth));
        out.push_str(&format!("<{} key=\"{}\"", e.name, e.key));
        for (k, v) in &e.attrs {
            let cut: String = v.chars().take(if k == "d" { 40 } else { 80 }).collect();
            let more = if cut.len() < v.len() { "…" } else { "" };
            out.push_str(&format!(" {k}=\"{cut}{more}\""));
        }
        let text: String = e
            .kids
            .iter()
            .filter_map(|k| match k {
                Kid::Text(t) => Some(t.as_str()),
                Kid::El(_) => None,
            })
            .collect::<String>();
        if !text.trim().is_empty() {
            let cut: String = text.trim().chars().take(80).collect();
            out.push_str(&format!(" text=\"{cut}\""));
        }
        out.push_str(">\n");
        e.elements().for_each(|c| walk(c, depth + 1, out));
    }
    let mut out = String::new();
    walk(root, 0, &mut out);
    if !selected.is_empty() {
        out.push_str("\nSelected elements in full:\n");
        let paths = index(root);
        for key in selected {
            if let Some(p) = paths.get(key) {
                let mut e = root;
                for &i in p {
                    if let Some(Kid::El(c)) = e.kids.get(i) {
                        e = c;
                    }
                }
                out.push_str(&format!("key {key}: "));
                let mut s = sanitize::serialize(e);
                s = s.replacen(" xmlns=\"http://www.w3.org/2000/svg\"", "", 1);
                out.push_str(&s);
            }
        }
    }
    out
}

/// LLM answers wrap code in prose or fences; this takes the SVG markup out.
pub fn extract_svg(answer: &str) -> Option<&str> {
    let start = answer.find("<svg")?;
    let end = answer.rfind("</svg>")? + "</svg>".len();
    (end > start).then(|| &answer[start..end])
}

/// The ops of an LLM answer: a JSON object `{"ops": [...]}` or a bare array, fences allowed.
pub fn extract_ops(answer: &str) -> Result<Vec<Op>, String> {
    let a = answer.find(['{', '[']).ok_or("the answer has no JSON")?;
    let b = answer.rfind(['}', ']']).ok_or("the answer has no JSON")?;
    let json: serde_json::Value = serde_json::from_str(&answer[a..=b])
        .map_err(|e| format!("the answer is not valid JSON: {e}"))?;
    let list = json.get("ops").cloned().unwrap_or(json);
    serde_json::from_value(list).map_err(|e| format!("bad operation list: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const DOC: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><style>.a { fill: #FF0000 } .b{stroke:blue !important}</style><defs><linearGradient id="g"><stop offset="0" stop-color="rgb(255, 0, 0)"/><stop offset="1" style="stop-color:#00f"/></linearGradient></defs><rect id="bg" width="100" height="100" fill="#fff"/><circle cx="50" cy="50" r="20" fill="red" style="stroke:#000;stroke-width:2"/><text id="t" x="10" y="90" style="font-family:Arial;font-size:12px">Hello <tspan>world</tspan></text><g><path d="M0 0L10 10" fill="url(#g)"/></g></svg>"##;

    fn doc() -> El {
        sanitize::parse(DOC).unwrap()
    }

    fn ops(v: serde_json::Value) -> Vec<Op> {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn palette_reads_attributes_styles_and_stops() {
        let p = palette(&doc());
        let get = |c: &str| p.iter().find(|s| s.color == c).map(|s| s.uses);
        assert_eq!(get("#ff0000"), Some(3), "{p:?}");
        assert_eq!(get("#0000ff"), Some(2));
        assert_eq!(get("#ffffff"), Some(1));
        assert_eq!(get("#000000"), Some(1));
        assert_eq!(p[0].color, "#ff0000");
        assert!(p.iter().all(|s| s.color.len() == 7), "url(#g) is no colour");
    }

    #[test]
    fn normalizes_colours() {
        assert_eq!(normalize("#ABC").as_deref(), Some("#aabbcc"));
        assert_eq!(normalize("#11223344").as_deref(), Some("#112233"));
        assert_eq!(normalize("rgb(100%, 0%, 0%)").as_deref(), Some("#ff0000"));
        assert_eq!(
            normalize("rgba(0 128 255 / 50%)").as_deref(),
            Some("#0080ff")
        );
        assert_eq!(normalize("Navy").as_deref(), Some("#000080"));
        assert_eq!(normalize("none"), None);
        assert_eq!(normalize("url(#g)"), None);
        assert_eq!(normalize("#12"), None);
    }

    #[test]
    fn recolor_swaps_at_once_everywhere() {
        let mut d = doc();
        let r = apply(
            &mut d,
            &ops(json!([{ "op": "recolor", "map": { "red": "#0000ff", "#00f": "#ff0000" } }])),
        );
        assert_eq!(r.applied, 1);
        let p = palette(&d);
        let get = |c: &str| p.iter().find(|s| s.color == c).map(|s| s.uses);
        assert_eq!(get("#0000ff"), Some(3), "{p:?}");
        assert_eq!(get("#ff0000"), Some(2));
        let out = sanitize::serialize(&d);
        assert!(out.contains("stroke: #ff0000 !important"), "{out}");
        assert!(
            out.contains("stroke:#000"),
            "untouched colours keep their form: {out}"
        );
    }

    #[test]
    fn ops_apply_by_key_and_report_rejections() {
        let mut d = doc();
        let els = elements(&d);
        let circle = els.iter().find(|e| e.name == "circle").unwrap().key.clone();
        let path = els.iter().find(|e| e.name == "path").unwrap().key.clone();
        let r = apply(
            &mut d,
            &ops(json!([
                { "op": "delete", "id": "bg" },
                { "op": "set_attr", "id": circle, "name": "r", "value": "30" },
                { "op": "set_text", "id": "t", "text": "Bye" },
                { "op": "set_style", "id": "t", "props": { "font-family": "Archivo", "font-size": null } },
                { "op": "replace", "id": path, "svg": "<rect width=\"4\" height=\"4\" rx=\"1\"/>" },
                { "op": "insert", "parent": "@0", "index": 0, "svg": "<title>Logo</title>" },
                { "op": "set_attr", "id": "nope", "name": "r", "value": "1" },
                { "op": "set_attr", "id": circle, "name": "onclick", "value": "alert(1)" },
                { "op": "set_attr", "id": circle, "name": "fill", "value": "url(https://evil.example)" },
                { "op": "insert", "parent": "t", "svg": "<script>alert(1)</script>" },
                { "op": "set_text", "id": circle, "text": "x" },
                { "op": "delete", "id": "@0" }
            ])),
        );
        assert_eq!(r.applied, 6, "{r:?}");
        assert_eq!(r.rejected.len(), 6, "{r:?}");
        assert!(r.rejected[0].starts_with("#7: no element"));
        let out = sanitize::serialize(&d);
        assert!(!out.contains(r#"id="bg""#), "{out}");
        assert!(out.contains(r#"r="30""#));
        assert!(out.contains(">Bye</text>"));
        assert!(
            out.contains("font-family:Archivo") && !out.contains("font-size:12px"),
            "{out}"
        );
        assert!(
            out.contains(r#"<rect width="4" height="4" rx="1"/>"#),
            "{out}"
        );
        assert!(out.contains("<title>Logo</title>"));
        assert!(!out.contains("onclick") && !out.contains("evil") && !out.contains("script"));
        assert_eq!(
            sanitize::sanitize(&out).unwrap(),
            out,
            "the result is already clean"
        );
    }

    #[test]
    fn texts_and_elements_lists() {
        let d = doc();
        let t = texts(&d);
        assert_eq!(t.len(), 1);
        assert_eq!(t[0].text, "Hello world");
        assert_eq!(t[0].font_family.as_deref(), Some("Arial"));
        assert_eq!(t[0].font_size.as_deref(), Some("12px"));
        let e = elements(&d);
        let names: Vec<&str> = e.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["svg", "rect", "circle", "text", "g", "path"]);
        assert_eq!(e[4].depth, 1);
        assert_eq!(e[5].depth, 2);
    }

    #[test]
    fn outline_cuts_path_data_and_extracts_answers() {
        let mut d = doc();
        let long = format!("M0 0 {}", "L1 1 ".repeat(50));
        let k = elements(&d)
            .iter()
            .find(|e| e.name == "path")
            .unwrap()
            .key
            .clone();
        apply(
            &mut d,
            &[Op::SetAttr {
                id: k.clone(),
                name: "d".into(),
                value: Some(long),
            }],
        );
        let o = outline(&d, std::slice::from_ref(&k));
        assert!(o.contains(&format!("<path key=\"{k}\"")), "{o}");
        assert!(o.contains("…"));
        assert!(o.contains(&format!("key {k}: <path")));
        assert_eq!(
            extract_svg("Here:\n```svg\n<svg><rect/></svg>\n```"),
            Some("<svg><rect/></svg>")
        );
        let got =
            extract_ops("```json\n{\"ops\":[{\"op\":\"delete\",\"id\":\"a\"}]}\n```").unwrap();
        assert_eq!(got, vec![Op::Delete { id: "a".into() }]);
        assert!(extract_ops("no json").is_err());
        assert!(extract_ops("[{\"op\":\"rm\",\"id\":\"a\"}]").is_err());
    }
}
