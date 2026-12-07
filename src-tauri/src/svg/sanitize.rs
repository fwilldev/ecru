//! The one SVG sanitizer. Every SVG that enters Ecru (LLM, vector model, vectorizer, import, edit) is
//! parsed here with roxmltree (no DTD, so no entity or XXE tricks) and rebuilt from an allowlist of
//! elements and attributes. Nothing outside the allowlist survives: no scripts, no event handlers, no
//! `foreignObject`, no animation, only `#id` references and `data:` raster images.

use std::collections::HashSet;

/// Input size cap (bytes). Vectorizer output of a detailed photo stays well below it.
pub const MAX_INPUT: usize = 5 << 20;
pub const MAX_ELEMENTS: usize = 50_000;
const MAX_DEPTH: usize = 128;
const MAX_VALUE: usize = 1 << 20;

const SVG_NS: &str = "http://www.w3.org/2000/svg";
const XLINK_NS: &str = "http://www.w3.org/1999/xlink";
const XML_NS: &str = "http://www.w3.org/XML/1998/namespace";

/// Static SVG 1.1 subset. Animation, scripts, `foreignObject`, `feImage` and fonts are left out.
const ELEMENTS: &[&str] = &[
    "svg",
    "g",
    "defs",
    "symbol",
    "use",
    "title",
    "desc",
    "path",
    "rect",
    "circle",
    "ellipse",
    "line",
    "polyline",
    "polygon",
    "text",
    "tspan",
    "textPath",
    "linearGradient",
    "radialGradient",
    "stop",
    "clipPath",
    "mask",
    "pattern",
    "marker",
    "filter",
    "style",
    "image",
    "feBlend",
    "feColorMatrix",
    "feComponentTransfer",
    "feComposite",
    "feConvolveMatrix",
    "feDiffuseLighting",
    "feDisplacementMap",
    "feDistantLight",
    "feDropShadow",
    "feFlood",
    "feFuncA",
    "feFuncB",
    "feFuncG",
    "feFuncR",
    "feGaussianBlur",
    "feMerge",
    "feMergeNode",
    "feMorphology",
    "feOffset",
    "fePointLight",
    "feSpecularLighting",
    "feSpotLight",
    "feTile",
    "feTurbulence",
];

/// Containers whose children are kept while the element itself goes (links, conditional groups).
const UNWRAP: &[&str] = &["a", "switch"];

/// Elements whose text content is kept.
const TEXTUAL: &[&str] = &["text", "tspan", "textPath", "title", "desc", "style"];

pub const ATTRIBUTES: &[&str] = &[
    "id",
    "class",
    "style",
    "transform",
    "x",
    "y",
    "x1",
    "y1",
    "x2",
    "y2",
    "cx",
    "cy",
    "r",
    "rx",
    "ry",
    "fx",
    "fy",
    "fr",
    "width",
    "height",
    "d",
    "points",
    "pathLength",
    "viewBox",
    "preserveAspectRatio",
    "fill",
    "fill-opacity",
    "fill-rule",
    "stroke",
    "stroke-width",
    "stroke-linecap",
    "stroke-linejoin",
    "stroke-miterlimit",
    "stroke-dasharray",
    "stroke-dashoffset",
    "stroke-opacity",
    "opacity",
    "color",
    "display",
    "visibility",
    "overflow",
    "clip-path",
    "clip-rule",
    "clipPathUnits",
    "mask",
    "maskUnits",
    "maskContentUnits",
    "filter",
    "filterUnits",
    "primitiveUnits",
    "gradientUnits",
    "gradientTransform",
    "spreadMethod",
    "offset",
    "stop-color",
    "stop-opacity",
    "patternUnits",
    "patternContentUnits",
    "patternTransform",
    "marker-start",
    "marker-mid",
    "marker-end",
    "markerWidth",
    "markerHeight",
    "markerUnits",
    "refX",
    "refY",
    "orient",
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "font-variant",
    "font-stretch",
    "text-anchor",
    "dominant-baseline",
    "alignment-baseline",
    "baseline-shift",
    "letter-spacing",
    "word-spacing",
    "text-decoration",
    "writing-mode",
    "dx",
    "dy",
    "rotate",
    "textLength",
    "lengthAdjust",
    "startOffset",
    "method",
    "spacing",
    "side",
    "white-space",
    "xml:space",
    "href",
    "xlink:href",
    "mix-blend-mode",
    "isolation",
    "shape-rendering",
    "text-rendering",
    "image-rendering",
    "color-interpolation",
    "color-interpolation-filters",
    "vector-effect",
    "paint-order",
    "transform-origin",
    "flood-color",
    "flood-opacity",
    "lighting-color",
    "in",
    "in2",
    "result",
    "stdDeviation",
    "mode",
    "type",
    "values",
    "tableValues",
    "slope",
    "intercept",
    "amplitude",
    "exponent",
    "k1",
    "k2",
    "k3",
    "k4",
    "operator",
    "radius",
    "scale",
    "xChannelSelector",
    "yChannelSelector",
    "baseFrequency",
    "numOctaves",
    "seed",
    "stitchTiles",
    "order",
    "kernelMatrix",
    "divisor",
    "bias",
    "targetX",
    "targetY",
    "edgeMode",
    "kernelUnitLength",
    "preserveAlpha",
    "surfaceScale",
    "diffuseConstant",
    "specularConstant",
    "specularExponent",
    "azimuth",
    "elevation",
    "z",
    "pointsAtX",
    "pointsAtY",
    "pointsAtZ",
    "limitingConeAngle",
    "pointer-events",
    "role",
    "aria-label",
    "aria-hidden",
];

const RASTER: &[&str] = &[
    "data:image/png;base64,",
    "data:image/jpeg;base64,",
    "data:image/jpg;base64,",
    "data:image/gif;base64,",
    "data:image/webp;base64,",
];

#[derive(Debug, Clone, PartialEq)]
pub struct El {
    pub name: String,
    pub attrs: Vec<(String, String)>,
    pub kids: Vec<Kid>,
    /// Stable handle for editing: the element's id, else `@<pre-order index>`. Never serialized.
    pub key: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Kid {
    El(El),
    Text(String),
}

impl El {
    pub fn new(name: &str) -> Self {
        Self {
            name: name.to_owned(),
            attrs: Vec::new(),
            kids: Vec::new(),
            key: String::new(),
        }
    }

    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }

    pub fn set_attr(&mut self, name: &str, value: Option<&str>) {
        self.attrs.retain(|(k, _)| k != name);
        if let Some(v) = value {
            self.attrs.push((name.to_owned(), v.to_owned()));
        }
    }

    pub fn elements(&self) -> impl Iterator<Item = &El> {
        self.kids.iter().filter_map(|k| match k {
            Kid::El(e) => Some(e),
            Kid::Text(_) => None,
        })
    }

    /// Text of this element and its descendants.
    pub fn text(&self) -> String {
        let mut s = String::new();
        for k in &self.kids {
            match k {
                Kid::Text(t) => s.push_str(t),
                Kid::El(e) => s.push_str(&e.text()),
            }
        }
        s
    }

    pub fn count(&self) -> usize {
        1 + self.elements().map(El::count).sum::<usize>()
    }
}

/// Parses and sanitizes a whole document. The root must be `<svg>`.
pub fn parse(src: &str) -> Result<El, String> {
    parse_counted(src).map(|(e, _)| e)
}

#[derive(Default)]
struct Ctx {
    elements: usize,
    /// Elements, attributes and style texts the allowlist removed.
    dropped: usize,
}

/// Like `parse`, plus how many elements, attributes and styles were removed.
pub fn parse_counted(src: &str) -> Result<(El, usize), String> {
    if src.len() > MAX_INPUT {
        return Err(format!("SVG is larger than {} MB", MAX_INPUT >> 20));
    }
    let opt = roxmltree::ParsingOptions {
        allow_dtd: false,
        nodes_limit: (MAX_ELEMENTS * 4) as u32,
        entity_resolver: None,
    };
    let doc = roxmltree::Document::parse_with_options(src, opt)
        .map_err(|e| format!("not valid SVG: {e}"))?;
    let root = doc.root_element();
    if root.tag_name().name() != "svg" || !svg_ns(root) {
        return Err("not an SVG document: the root element must be <svg>".into());
    }
    let mut ctx = Ctx::default();
    let mut out = convert(root, 0, &mut ctx)?
        .into_iter()
        .next()
        .and_then(|k| match k {
            Kid::El(e) => Some(e),
            Kid::Text(_) => None,
        })
        .ok_or("empty SVG")?;
    stamp_keys(&mut out);
    Ok((out, ctx.dropped))
}

/// Sanitized markup: parse + serialize.
pub fn sanitize(src: &str) -> Result<String, String> {
    Ok(serialize(&parse(src)?))
}

/// A fragment (`<rect/>`, several siblings) from an LLM edit, sanitized like a document.
pub fn parse_fragment(src: &str) -> Result<Vec<El>, String> {
    let wrapped = format!("<svg xmlns=\"{SVG_NS}\" xmlns:xlink=\"{XLINK_NS}\">{src}</svg>");
    Ok(parse(&wrapped)?
        .kids
        .into_iter()
        .filter_map(|k| match k {
            Kid::El(e) => Some(e),
            Kid::Text(_) => None,
        })
        .collect())
}

/// A missing namespace is accepted (LLMs often drop `xmlns`); any other namespace is foreign.
fn svg_ns(n: roxmltree::Node) -> bool {
    matches!(n.tag_name().namespace(), None | Some(SVG_NS))
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 200
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ':'))
}

fn convert(n: roxmltree::Node, depth: usize, ctx: &mut Ctx) -> Result<Vec<Kid>, String> {
    if depth > MAX_DEPTH {
        return Err("SVG is nested too deeply".into());
    }
    let name = n.tag_name().name();
    if !svg_ns(n) {
        ctx.dropped += 1;
        return Ok(Vec::new());
    }
    let kids = |ctx: &mut Ctx| -> Result<Vec<Kid>, String> {
        let mut out = Vec::new();
        for c in n.children() {
            if c.is_element() {
                out.extend(convert(c, depth + 1, ctx)?);
            } else if c.is_text() && TEXTUAL.contains(&name) {
                out.push(Kid::Text(c.text().unwrap_or_default().to_owned()));
            }
        }
        Ok(out)
    };
    if UNWRAP.contains(&name) {
        ctx.dropped += 1;
        return kids(ctx);
    }
    if !ELEMENTS.contains(&name) {
        ctx.dropped += 1;
        return Ok(Vec::new());
    }
    ctx.elements += 1;
    if ctx.elements > MAX_ELEMENTS {
        return Err(format!("SVG has more than {MAX_ELEMENTS} elements"));
    }
    let mut el = El::new(name);
    for a in n.attributes() {
        let key = match a.namespace() {
            None => a.name().to_owned(),
            Some(XLINK_NS) if a.name() == "href" => "xlink:href".to_owned(),
            Some(XML_NS) if a.name() == "space" => "xml:space".to_owned(),
            _ => {
                ctx.dropped += 1;
                continue;
            }
        };
        match clean_attr(name, &key, a.value()) {
            Some(v) => el.set_attr(&key, Some(&v)),
            None => ctx.dropped += 1,
        }
    }
    if name == "style" {
        let css = n.children().filter_map(|c| c.text()).collect::<String>();
        match clean_css(&css) {
            Some(css) => el.kids.push(Kid::Text(css)),
            None => ctx.dropped += 1,
        }
        return Ok(vec![Kid::El(el)]);
    }
    el.kids = kids(ctx)?;
    Ok(vec![Kid::El(el)])
}

/// The checked value of one attribute, or None to drop it. A dangling local `#id` is harmless and kept.
pub fn clean_attr(element: &str, name: &str, value: &str) -> Option<String> {
    if !ATTRIBUTES.contains(&name) || value.len() > MAX_VALUE {
        return None;
    }
    let v = value.trim();
    if dangerous(v) {
        return None;
    }
    match name {
        "id" => valid_id(v).then(|| v.to_owned()),
        "href" | "xlink:href" => {
            if element == "image" {
                let lower = v.to_ascii_lowercase();
                RASTER
                    .iter()
                    .any(|p| lower.starts_with(p))
                    .then(|| v.to_owned())
            } else {
                local_ref(v).map(|_| v.to_owned())
            }
        }
        "style" => clean_css(v),
        _ if v.to_ascii_lowercase().contains("url(") => clean_urls(v),
        _ => Some(value.to_owned()),
    }
}

fn local_ref(v: &str) -> Option<&str> {
    v.strip_prefix('#').filter(|id| valid_id(id))
}

/// Script schemes and legacy CSS hooks, checked on decoded values (roxmltree resolves entities).
fn dangerous(v: &str) -> bool {
    let compact: String = v
        .chars()
        .filter(|c| !c.is_whitespace() && !c.is_control())
        .collect::<String>()
        .to_ascii_lowercase();
    [
        "javascript:",
        "vbscript:",
        "data:text",
        "data:application",
        "data:image/svg",
        "expression(",
        "-moz-binding",
        "behavior:",
    ]
    .iter()
    .any(|p| compact.contains(p))
}

/// Keeps a value only when every `url(...)` points at a local `#id`.
fn clean_urls(v: &str) -> Option<String> {
    let lower = v.to_ascii_lowercase();
    let mut rest = lower.as_str();
    while let Some(i) = rest.find("url(") {
        let tail = &rest[i + 4..];
        let end = tail.find(')')?;
        let target = tail[..end].trim().trim_matches(['"', '\'']).trim();
        local_ref(target)?;
        rest = &tail[end + 1..];
    }
    Some(v.to_owned())
}

/// CSS for `style` attributes and `<style>`: no escapes (they could hide `url(`), no at-rules except
/// `@media` / `@font-face` without sources, no external `url()`, nothing script-like.
pub fn clean_css(css: &str) -> Option<String> {
    if css.contains('\\') || dangerous(css) || css.len() > MAX_VALUE {
        return None;
    }
    let lower = css.to_ascii_lowercase();
    if lower.contains("@import") || lower.contains("@namespace") || lower.contains("<") {
        return None;
    }
    clean_urls(css)
}

/// Pre-order keys: the element's id when unique, else `@<index>` (`@` never appears in a valid id).
pub fn stamp_keys(root: &mut El) {
    fn walk(e: &mut El, i: &mut usize, seen: &mut HashSet<String>) {
        let key = match e.attr("id") {
            Some(id) if seen.insert(id.to_owned()) => id.to_owned(),
            _ => format!("@{i}"),
        };
        e.key = key;
        *i += 1;
        for k in &mut e.kids {
            if let Kid::El(c) = k {
                walk(c, i, seen);
            }
        }
    }
    walk(root, &mut 0, &mut HashSet::new());
}

fn escape(s: &str, attr: bool) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' if attr => out.push_str("&quot;"),
            _ => out.push(c),
        }
    }
    out
}

pub fn serialize(root: &El) -> String {
    let mut out = String::new();
    write_el(root, true, &mut out);
    out.push('\n');
    out
}

fn uses_xlink(e: &El) -> bool {
    e.attr("xlink:href").is_some() || e.elements().any(uses_xlink)
}

fn write_el(e: &El, root: bool, out: &mut String) {
    out.push('<');
    out.push_str(&e.name);
    if root {
        out.push_str(&format!(" xmlns=\"{SVG_NS}\""));
        if uses_xlink(e) {
            out.push_str(&format!(" xmlns:xlink=\"{XLINK_NS}\""));
        }
    }
    for (k, v) in &e.attrs {
        out.push_str(&format!(" {k}=\"{}\"", escape(v, true)));
    }
    if e.kids.is_empty() {
        out.push_str("/>");
        return;
    }
    out.push('>');
    for k in &e.kids {
        match k {
            Kid::El(c) => write_el(c, false, out),
            Kid::Text(t) => out.push_str(&escape(t, false)),
        }
    }
    out.push_str(&format!("</{}>", e.name));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clean(s: &str) -> String {
        sanitize(s).unwrap()
    }

    #[test]
    fn keeps_a_plain_icon() {
        let src = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><linearGradient id="g"><stop offset="0" stop-color="#f00"/></linearGradient></defs><circle cx="12" cy="12" r="10" fill="url(#g)"/><text x="2" y="20" font-family="Archivo">Hi &amp; bye</text></svg>"##;
        let out = clean(src);
        assert!(out.contains(r##"fill="url(#g)""##), "{out}");
        assert!(out.contains("Hi &amp; bye"));
        assert!(out.contains(r#"viewBox="0 0 24 24""#));
        // Stable: sanitizing twice changes nothing.
        assert_eq!(clean(&out), out);
    }

    #[test]
    fn drops_scripts_and_handlers() {
        let out = clean(
            r#"<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><rect width="5" height="5" onclick="alert(3)" onmouseover="x()"/><g><script type="text/ecmascript"><![CDATA[alert(4)]]></script></g></svg>"#,
        );
        assert!(!out.contains("script"), "{out}");
        assert!(!out.contains("alert"), "{out}");
        for h in ["onload", "onclick", "onmouseover"] {
            assert!(!out.contains(h), "{out}");
        }
        assert!(out.contains("<rect"));
    }

    #[test]
    fn drops_javascript_and_external_links() {
        let out = clean(
            r##"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><a href="javascript:alert(1)"><rect id="r" width="5" height="5"/></a><a xlink:href="https://evil.example"><circle r="2"/></a><use href="https://evil.example/x.svg#a"/><use xlink:href="#r"/><use href="  JaVa&#x09;script:alert(1)"/><image href="https://evil.example/p.png"/><image href="file:///etc/passwd"/><image href="data:image/png;base64,iVBORw0KGgo="/><image href="data:image/svg+xml;base64,PHN2Zz4="/></svg>"##,
        );
        assert!(!out.contains("javascript"), "{out}");
        assert!(!out.contains("evil"), "{out}");
        assert!(!out.contains("file:"), "{out}");
        assert!(!out.contains("<a"), "{out}");
        assert!(
            out.contains("<rect"),
            "links are unwrapped, their content stays: {out}"
        );
        assert!(out.contains(r##"xlink:href="#r""##), "{out}");
        assert!(out.contains("data:image/png;base64"), "{out}");
        assert!(!out.contains("image/svg"), "{out}");
    }

    #[test]
    fn drops_foreign_object_and_foreign_namespaces() {
        let out = clean(
            r#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:h="http://www.w3.org/1999/xhtml" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"><foreignObject><h:iframe src="https://evil.example"/><h:script>alert(1)</h:script></foreignObject><h:div>x</h:div><inkscape:namedview/><rect inkscape:label="l" width="1" height="1"/><animate attributeName="href" to="javascript:alert(1)"/><set attributeName="onclick" to="alert(1)"/></svg>"#,
        );
        assert!(!out.contains("foreignObject"), "{out}");
        assert!(
            !out.contains("iframe") && !out.contains("div") && !out.contains("inkscape"),
            "{out}"
        );
        assert!(!out.contains("animate") && !out.contains("<set"), "{out}");
        assert!(out.contains("<rect"));
    }

    #[test]
    fn use_only_points_at_local_ids() {
        let out = clean(
            r##"<svg xmlns="http://www.w3.org/2000/svg"><symbol id="s"><rect width="1" height="1"/></symbol><use href="#s"/><use href="other.svg#s"/><use href="data:image/png;base64,AA=="/></svg>"##,
        );
        assert_eq!(out.matches("href").count(), 1, "{out}");
        assert!(out.contains(r##"href="#s""##));
    }

    #[test]
    fn cleans_style_urls_and_imports() {
        let out = clean(
            r##"<svg xmlns="http://www.w3.org/2000/svg"><style>@import url(https://evil.example/a.css); rect { fill: red }</style><style>.a { fill: url(https://evil.example/x) }</style><style>.b { fill: url(#g) } .c { stroke: blue }</style><style>.d { background: u\72l(https://evil.example) }</style><rect style="fill: url('https://evil.example/x')" width="1" height="1"/><rect style="fill:url(#g);stroke:#000" width="1" height="1"/><rect fill="url(http://evil.example/#g)" width="1" height="1"/><rect style="width: expression(alert(1))"/></svg>"##,
        );
        assert!(!out.contains("evil"), "{out}");
        assert!(!out.contains("import"), "{out}");
        assert!(!out.contains("expression"), "{out}");
        assert!(out.contains(".b { fill: url(#g) }"), "{out}");
        assert!(
            out.contains(r##"style="fill:url(#g);stroke:#000""##),
            "{out}"
        );
        assert_eq!(out.matches("<style").count(), 4, "{out}");
        assert_eq!(out.matches("<style/>").count(), 3, "emptied styles: {out}");
    }

    #[test]
    fn rejects_dtd_entities_and_xxe() {
        let xxe = r#"<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg"><text>&x;</text></svg>"#;
        assert!(sanitize(xxe).is_err());
        let laughs = r#"<!DOCTYPE svg [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]><svg xmlns="http://www.w3.org/2000/svg"><text>&b;</text></svg>"#;
        assert!(sanitize(laughs).is_err());
        // An undeclared entity is a parse error, not text.
        assert!(
            sanitize(r#"<svg xmlns="http://www.w3.org/2000/svg"><text>&x;</text></svg>"#).is_err()
        );
        // Character references are fine and end up escaped.
        let ok = clean(r#"<svg xmlns="http://www.w3.org/2000/svg"><text>&#60;b&#62;</text></svg>"#);
        assert!(ok.contains("&lt;b&gt;"), "{ok}");
    }

    #[test]
    fn rejects_non_svg_and_huge_input() {
        assert!(sanitize("<html><body/></html>").is_err());
        assert!(sanitize("not xml").is_err());
        assert!(sanitize(r#"<svg xmlns="http://www.w3.org/1999/xhtml"/>"#).is_err());
        let huge = format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg">{}</svg>"#,
            "<g/>".repeat(MAX_INPUT / 4)
        );
        assert!(sanitize(&huge).is_err());
        let deep = format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg">{}{}</svg>"#,
            "<g>".repeat(200),
            "</g>".repeat(200)
        );
        assert!(sanitize(&deep).is_err());
    }

    #[test]
    fn counts_what_it_removes() {
        let (_, n) = parse_counted(
            r#"<svg xmlns="http://www.w3.org/2000/svg" onload="x()"><script/><a><rect width="1" bogus="2"/></a></svg>"#,
        )
        .unwrap();
        assert_eq!(n, 4, "onload, script, a, bogus");
        let (_, n) =
            parse_counted(r#"<svg xmlns="http://www.w3.org/2000/svg"><rect width="1"/></svg>"#)
                .unwrap();
        assert_eq!(n, 0);
    }

    #[test]
    fn missing_namespace_is_accepted() {
        let out = clean(r#"<svg viewBox="0 0 2 2"><rect width="2" height="2"/></svg>"#);
        assert!(
            out.starts_with(r#"<svg xmlns="http://www.w3.org/2000/svg""#),
            "{out}"
        );
    }

    #[test]
    fn keys_are_ids_or_indices() {
        let mut root = parse(
            r#"<svg xmlns="http://www.w3.org/2000/svg"><g id="a"><rect/><rect id="a"/></g><circle id="bad id"/></svg>"#,
        )
        .unwrap();
        stamp_keys(&mut root);
        let g = root.elements().next().unwrap();
        assert_eq!(root.key, "@0");
        assert_eq!(g.key, "a");
        let keys: Vec<&str> = g.elements().map(|e| e.key.as_str()).collect();
        assert_eq!(keys, ["@2", "@3"], "duplicate ids fall back to the index");
        assert_eq!(root.elements().nth(1).unwrap().attr("id"), None);
    }
}
