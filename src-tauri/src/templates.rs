//! Templates and brand kits (`docs/templates.md`). A brand kit holds an account's logos, colours,
//! fonts, text styles and style phrase; a template is a saved plan with typed slots whose steps (the
//! chat's plan step schema) use placeholders:
//!
//! - `{{slot:<key>}}`: the value of a slot (image or video asset id, text, choice, colour),
//! - `{{brand.logo}}`, `{{brand.logo.dark}}`, `{{brand.logo.light}}`, `{{brand.color.<name>}}`,
//!   `{{brand.font.<style>}}`, `{{brand.style}}`, `{{brand.name}}`, `{{brand.handle}}`, and
//!   `"{{brand.refs}}"` as an array item (the style reference images),
//! - `style: "<text style>"` on a text op: the brand's text style, explicit fields win,
//! - `{{step:N}}` as in every plan.
//!
//! A run expands in the core to ordinary plan steps (`expand`), so the chat's plan card, estimate,
//! chains, timeline and library work as for any plan. Without a brand kit neutral defaults apply and
//! layers whose brand asset is missing (no logo) are left out.

use std::collections::{BTreeMap, HashSet};

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Manager};

use crate::{Core, fonts::FontInfo, local_edit};

pub const MAX_BATCH: usize = 20;
/// Steps of one template (one batch item).
pub const MAX_STEPS: usize = 6;
pub const SLOT_TYPES: [&str; 5] = ["image", "video", "text", "choice", "color"];
pub const KINDS: [&str; 2] = ["image", "video"];
/// Plan step actions that create or change templates and brand kits (free, run in the core).
pub const TEMPLATE_STEP: &str = "template";
pub const BRAND_STEP: &str = "brand";
pub const TEMPLATE_OPS: [&str; 4] = ["create", "update", "rename", "duplicate"];
pub const BRAND_OPS: [&str; 6] = [
    "create",
    "update",
    "add_logo",
    "set_fonts",
    "set_colors",
    "set_text_style",
];
/// Fields of a brand text style (a text op without its text and placement).
pub const STYLE_FIELDS: [&str; 15] = [
    "font",
    "weight",
    "size_pct",
    "color",
    "letter_spacing",
    "line_height",
    "uppercase",
    "shadow",
    "outline",
    "background",
    "padding_pct",
    "radius_pct",
    "align",
    "max_width_pct",
    "fit",
];
const PLACEMENT_FIELDS: [&str; 4] = ["anchor", "width_pct", "margin_pct", "opacity"];
/// Actions a template's steps may use.
const ACTIONS: [&str; 4] = ["generate", "edit", "local_edit", "vectorize"];
/// app.db setting: starter ids that were seeded once (deleted starters stay deleted).
pub const SEEDED: &str = "templates.starters";

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Logos {
    pub default: Option<String>,
    /// For dark backgrounds (usually a light logo).
    pub dark: Option<String>,
    pub light: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Brand {
    pub id: String,
    pub name: String,
    pub handle: String,
    pub logos: Logos,
    /// primary, secondary, text, background and free extras → CSS colour.
    pub colors: BTreeMap<String, String>,
    pub fonts: Vec<String>,
    /// headline, body, caption, … → text look (`STYLE_FIELDS`).
    pub text_styles: BTreeMap<String, Map<String, Value>>,
    pub style_phrase: String,
    pub style_refs: Vec<String>,
    /// Default logo placement (anchor, width_pct, margin_pct, opacity).
    pub logo_placement: Map<String, Value>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Slot {
    pub key: String,
    pub label: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub required: bool,
    pub default: Option<Value>,
    /// `choice` slots.
    pub choices: Vec<String>,
    /// `choice` slots: choice → prompt fragment, used as `{{slot:<key>.prompt}}`.
    pub prompts: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Template {
    pub id: String,
    pub name: String,
    pub description: String,
    /// `image` or `video`.
    pub kind: String,
    pub width: u32,
    pub height: u32,
    pub brand_id: Option<String>,
    pub slots: Vec<Slot>,
    pub steps: Vec<Map<String, Value>>,
    /// When set, the chat writes a ready-to-copy caption with hashtags in its answer.
    pub caption_hint: String,
    pub preview_asset_id: Option<String>,
    /// The starter this template came from.
    pub starter: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl Default for Template {
    fn default() -> Self {
        Template {
            id: String::new(),
            name: String::new(),
            description: String::new(),
            kind: "image".into(),
            width: 1080,
            height: 1350,
            brand_id: None,
            slots: Vec::new(),
            steps: Vec::new(),
            caption_hint: String::new(),
            preview_asset_id: None,
            starter: None,
            created_at: 0,
            updated_at: 0,
        }
    }
}

/// Which template a plan was expanded from (stored on the plan).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TemplateUse {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub brand: Option<String>,
    #[serde(default)]
    pub brand_name: Option<String>,
    #[serde(default)]
    pub vars: Map<String, Value>,
    #[serde(default)]
    pub overrides: Map<String, Value>,
    /// The steps were changed freely from the expansion: they are the plan, the template only names
    /// where it started (no re-expansion).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub free: bool,
}

pub trait Named {
    fn id(&self) -> &str;
    fn name(&self) -> &str;
}
impl Named for Brand {
    fn id(&self) -> &str {
        &self.id
    }
    fn name(&self) -> &str {
        &self.name
    }
}
impl Named for Template {
    fn id(&self) -> &str {
        &self.id
    }
    fn name(&self) -> &str {
        &self.name
    }
}

/// By id, else by name (case and surrounding spaces ignored).
pub fn find<'a, T: Named>(list: &'a [T], key: &str) -> Option<&'a T> {
    let k = key.trim();
    list.iter().find(|x| x.id() == k).or_else(|| {
        list.iter()
            .find(|x| x.name().trim().to_lowercase() == k.to_lowercase())
    })
}

fn names<T: Named>(list: &[T]) -> String {
    let n: Vec<&str> = list.iter().map(Named::name).collect();
    if n.is_empty() {
        "none".into()
    } else {
        n.join(", ")
    }
}

/* Storage */

fn rows<T: for<'de> Deserialize<'de>>(conn: &Connection, sql: &str) -> rusqlite::Result<Vec<T>> {
    let mut st = conn.prepare(sql)?;
    let list = st
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(list
        .into_iter()
        .filter_map(|s| serde_json::from_str(&s).ok())
        .collect())
}

pub fn brands(conn: &Connection) -> rusqlite::Result<Vec<Brand>> {
    rows(conn, "SELECT data FROM brands ORDER BY name COLLATE NOCASE")
}

pub fn templates(conn: &Connection) -> rusqlite::Result<Vec<Template>> {
    rows(
        conn,
        "SELECT data FROM templates ORDER BY name COLLATE NOCASE",
    )
}

fn put_brand(conn: &Connection, b: &Brand) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO brands (id, name, data, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(id) DO UPDATE SET name = ?2, data = ?3, updated_at = ?5",
        params![
            b.id,
            b.name,
            serde_json::to_string(b).unwrap_or_default(),
            b.created_at,
            b.updated_at
        ],
    )
    .map(|_| ())
}

fn put_template(conn: &Connection, t: &Template) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO templates (id, name, data, starter, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET name = ?2, data = ?3, updated_at = ?6",
        params![
            t.id,
            t.name,
            serde_json::to_string(t).unwrap_or_default(),
            t.starter,
            t.created_at,
            t.updated_at
        ],
    )
    .map(|_| ())
}

/// Validates and stores a brand kit (new id when empty); the name must be free.
pub fn save_brand(conn: &Connection, mut b: Brand) -> Result<Brand, String> {
    b.name = b.name.trim().to_owned();
    check_brand(&b)?;
    let all = brands(conn).map_err(|e| e.to_string())?;
    if let Some(o) = all
        .iter()
        .find(|o| o.id != b.id && o.name.to_lowercase() == b.name.to_lowercase())
    {
        return Err(format!("a brand kit named {} already exists", o.name));
    }
    let now = now_ms();
    if b.id.is_empty() {
        b.id = uuid::Uuid::new_v4().to_string();
        b.created_at = now;
    } else if let Some(o) = all.iter().find(|o| o.id == b.id) {
        b.created_at = o.created_at;
    }
    b.updated_at = now;
    put_brand(conn, &b).map_err(|e| e.to_string())?;
    Ok(b)
}

/// Validates and stores a template (new id when empty); the name must be free.
pub fn save_template(conn: &Connection, mut t: Template) -> Result<Template, String> {
    t.name = t.name.trim().to_owned();
    let all_brands = brands(conn).map_err(|e| e.to_string())?;
    let brand = t
        .brand_id
        .as_deref()
        .and_then(|id| all_brands.iter().find(|b| b.id == id));
    check_template(&t, brand)?;
    let all = templates(conn).map_err(|e| e.to_string())?;
    if let Some(o) = all
        .iter()
        .find(|o| o.id != t.id && o.name.to_lowercase() == t.name.to_lowercase())
    {
        return Err(format!("a template named {} already exists", o.name));
    }
    let now = now_ms();
    if t.id.is_empty() {
        t.id = uuid::Uuid::new_v4().to_string();
        t.created_at = now;
    } else if let Some(o) = all.iter().find(|o| o.id == t.id) {
        t.created_at = o.created_at;
        t.starter = o.starter.clone();
    }
    t.updated_at = now;
    put_template(conn, &t).map_err(|e| e.to_string())?;
    Ok(t)
}

/// `name`, else `name (2)`, `name (3)`, … whatever is free in `taken`.
pub fn free_name(name: &str, taken: &[&str]) -> String {
    let lower: HashSet<String> = taken.iter().map(|n| n.to_lowercase()).collect();
    if !lower.contains(&name.to_lowercase()) {
        return name.to_owned();
    }
    (2..)
        .map(|i| format!("{name} ({i})"))
        .find(|n| !lower.contains(&n.to_lowercase()))
        .unwrap_or_default()
}

/* Validation */

fn check_name(what: &str, n: &str) -> Result<(), String> {
    let n = n.trim();
    if n.is_empty() || n.chars().count() > 80 || n.contains("{{") {
        return Err(format!("{what} needs a name (1 to 80 characters)"));
    }
    Ok(())
}

fn key_ok(k: &str) -> bool {
    !k.is_empty()
        && k.len() <= 30
        && k.chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
}

fn plain_asset(s: &str) -> bool {
    local_edit::asset_ref(s) && !s.contains("{{")
}

fn check_style(name: &str, s: &Map<String, Value>) -> Result<(), String> {
    local_edit::only(s, &STYLE_FIELDS).map_err(|e| format!("text style {name}: {e}"))?;
    local_edit::check_text_look(s).map_err(|e| format!("text style {name}: {e}"))
}

fn check_placement(p: &Map<String, Value>) -> Result<(), String> {
    local_edit::only(p, &PLACEMENT_FIELDS).map_err(|e| format!("logo placement: {e}"))?;
    local_edit::one_of(p, "anchor", &local_edit::ANCHORS)?;
    local_edit::num(p, "width_pct", 1.0, 100.0)?;
    local_edit::num(p, "margin_pct", 0.0, 40.0)?;
    local_edit::num(p, "opacity", 0.0, 1.0)?;
    Ok(())
}

pub fn check_brand(b: &Brand) -> Result<(), String> {
    check_name("a brand kit", &b.name)?;
    if b.handle.chars().count() > 60 {
        return Err("the handle is longer than 60 characters".into());
    }
    for (k, v) in [
        ("default", &b.logos.default),
        ("dark", &b.logos.dark),
        ("light", &b.logos.light),
    ] {
        if v.as_deref().is_some_and(|id| !local_edit::asset_ref(id)) {
            return Err(format!("logo {k}: not an asset id"));
        }
    }
    for (k, c) in &b.colors {
        if !key_ok(k) {
            return Err(format!("colour name `{k}`: use a-z, 0-9, - or _"));
        }
        local_edit::color(
            &json!({ "c": c }).as_object().cloned().unwrap_or_default(),
            "c",
        )
        .map_err(|_| format!("colour {k}: `{c}` is not a colour like #ffffff"))?;
    }
    if let Some(f) = b.fonts.iter().find(|f| !crate::fonts::valid_id(f)) {
        return Err(format!("unknown font `{f}`; see list_fonts"));
    }
    for (k, s) in &b.text_styles {
        if !key_ok(k) {
            return Err(format!("text style name `{k}`: use a-z, 0-9, - or _"));
        }
        check_style(k, s)?;
    }
    if b.style_phrase.chars().count() > 500 {
        return Err("the style phrase is longer than 500 characters".into());
    }
    if b.style_refs.len() > 8 || b.style_refs.iter().any(|r| !local_edit::asset_ref(r)) {
        return Err("style references: up to 8 asset ids".into());
    }
    check_placement(&b.logo_placement)
}

/// Every `{{…}}` in `s`.
fn placeholders(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut rest = s;
    while let Some(i) = rest.find("{{") {
        let Some(j) = rest[i..].find("}}") else { break };
        out.push(rest[i + 2..i + j].trim());
        rest = &rest[i + j + 2..];
    }
    out
}

fn strings<'a>(v: &'a Value, out: &mut Vec<&'a str>) {
    match v {
        Value::String(s) => out.push(s),
        Value::Array(l) => l.iter().for_each(|x| strings(x, out)),
        Value::Object(m) => m.values().for_each(|x| strings(x, out)),
        _ => {}
    }
}

/// Dummy slot values for validation: every layer is checked as if all slots were filled.
fn dummy_vars(t: &Template) -> Map<String, Value> {
    t.slots
        .iter()
        .map(|s| {
            let v = match s.kind.as_str() {
                "image" => "dummy-image".to_owned(),
                "video" => "dummy-video".to_owned(),
                "choice" => s.choices.first().cloned().unwrap_or_default(),
                "color" => "#ffffff".to_owned(),
                _ => {
                    if s.label.trim().is_empty() {
                        "Text".to_owned()
                    } else {
                        s.label.clone()
                    }
                }
            };
            (s.key.clone(), Value::String(v))
        })
        .collect()
}

fn check_slot_value(s: &Slot, v: &str) -> Result<(), String> {
    let bad = |what: &str| format!("slot `{}` ({}) needs {what}", s.key, s.label);
    match s.kind.as_str() {
        "image" | "video" if !plain_asset(v) => Err(bad("an asset id")),
        "text" if v.chars().count() > 500 => Err(bad("a text up to 500 characters")),
        "choice" if !s.choices.iter().any(|c| c == v) => {
            Err(bad(&format!("one of {}", s.choices.join(", "))))
        }
        "color"
            if local_edit::color(
                &json!({ "c": v }).as_object().cloned().unwrap_or_default(),
                "c",
            )
            .is_err() =>
        {
            Err(bad("a colour like #ffffff"))
        }
        _ => Ok(()),
    }
}

pub fn check_template(t: &Template, brand: Option<&Brand>) -> Result<(), String> {
    check_name("a template", &t.name)?;
    if !KINDS.contains(&t.kind.as_str()) {
        return Err("`kind` is image or video".into());
    }
    if !(16..=8192).contains(&t.width) || !(16..=8192).contains(&t.height) {
        return Err("the format is 16 to 8192 px wide and high".into());
    }
    if t.description.chars().count() > 1000 || t.caption_hint.chars().count() > 500 {
        return Err("description (1000) or caption hint (500) is too long".into());
    }
    let mut keys = HashSet::new();
    for s in &t.slots {
        if !key_ok(&s.key) || !keys.insert(s.key.as_str()) {
            return Err(format!("slot key `{}`: unique, a-z, 0-9, - or _", s.key));
        }
        if !SLOT_TYPES.contains(&s.kind.as_str()) {
            return Err(format!(
                "slot `{}`: type is one of {}",
                s.key,
                SLOT_TYPES.join(", ")
            ));
        }
        if s.kind == "choice" && s.choices.is_empty() {
            return Err(format!("slot `{}`: a choice needs `choices`", s.key));
        }
        if let Some(c) = s.prompts.keys().find(|c| !s.choices.contains(c)) {
            return Err(format!(
                "slot `{}`: prompt for `{c}`, which is not a choice",
                s.key
            ));
        }
        if let Some(d) = s
            .default
            .as_ref()
            .and_then(Value::as_str)
            .filter(|d| !d.is_empty())
        {
            check_slot_value(s, d)?;
        }
    }
    if t.slots.len() > 20 {
        return Err("a template has up to 20 slots".into());
    }
    if t.steps.is_empty() || t.steps.len() > MAX_STEPS {
        return Err(format!("a template has 1 to {MAX_STEPS} steps"));
    }
    for (i, st) in t.steps.iter().enumerate() {
        let action = st
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("generate");
        if !ACTIONS.contains(&action) {
            return Err(format!(
                "step {}: a template step is one of {}",
                i + 1,
                ACTIONS.join(", ")
            ));
        }
        let whole = Value::Object(st.clone());
        let mut all = Vec::new();
        strings(&whole, &mut all);
        for p in all.iter().flat_map(|s| placeholders(s)) {
            if let Some(k) = p
                .strip_prefix("slot:")
                .map(|k| k.strip_suffix(".prompt").unwrap_or(k))
                && !keys.contains(k)
            {
                return Err(format!("step {}: no slot `{k}`", i + 1));
            }
        }
    }
    let steps = expand(t, brand, &dummy_vars(t), &Map::new())?;
    for (i, st) in steps.iter().enumerate() {
        let at = i + 1;
        let err = |e: String| format!("step {at}: {e}");
        match st
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("generate")
        {
            "local_edit" => {
                local_edit::check(st).map_err(err)?;
                if t.kind == "video" {
                    local_edit::check_video(st).map_err(err)?;
                }
            }
            "generate" => {
                // No model (or `auto`): resolved when the plan is made (pin, quality, auto).
                if !st.get("model").is_none_or(Value::is_string) {
                    return Err(err("`model` is a model id or auto".into()));
                }
                if !st.get("prompt").is_none_or(Value::is_string) {
                    return Err(err("`prompt` is text".into()));
                }
            }
            "edit" => {
                let op = st.get("op").and_then(Value::as_str).unwrap_or("");
                if !crate::tools::OPS.contains(&op) {
                    return Err(err(format!(
                        "needs a media tool `op`: {}",
                        crate::tools::OPS.join(", ")
                    )));
                }
            }
            _ => {}
        }
    }
    Ok(())
}

/* Expansion */

fn default_color(name: &str) -> Option<&'static str> {
    Some(match name {
        "primary" => "#ffffff",
        "secondary" => "#d9d2c3",
        "text" => "#ffffff",
        "background" => "#111111",
        "accent" => "#e8c547",
        _ => return None,
    })
}

/// Text styles without a brand kit (and for styles a kit lacks).
pub fn default_style(name: &str) -> Option<Map<String, Value>> {
    let v = match name {
        "headline" => {
            json!({ "font": "archivo", "weight": 800, "size_pct": 6.5, "color": "#ffffff", "line_height": 1.05, "shadow": true })
        }
        "body" => {
            json!({ "font": "archivo", "weight": 500, "size_pct": 3.6, "color": "#ffffff", "line_height": 1.3, "shadow": true })
        }
        "caption" => {
            json!({ "font": "archivo", "weight": 600, "size_pct": 2.4, "color": "#ffffff", "letter_spacing": 0.08, "uppercase": true })
        }
        _ => return None,
    };
    v.as_object().cloned()
}

struct Ctx<'a> {
    brand: Option<&'a Brand>,
    values: &'a BTreeMap<String, String>,
    slots: &'a [Slot],
    format: (u32, u32),
}

fn gcd(a: u32, b: u32) -> u32 {
    if b == 0 { a.max(1) } else { gcd(b, a % b) }
}

/// `1080×1350` → `4:5`.
pub fn aspect_of((w, h): (u32, u32)) -> String {
    let g = gcd(w, h);
    format!("{}:{}", w / g, h / g)
}

impl Ctx<'_> {
    /// The value of a placeholder; `None` keeps it (step references).
    fn resolve(&self, p: &str) -> Result<Option<String>, String> {
        let b = self.brand;
        if p.starts_with("step:") {
            return Ok(None);
        }
        if let Some(k) = p
            .strip_prefix("slot:")
            .and_then(|k| k.strip_suffix(".prompt"))
        {
            let s = self
                .slots
                .iter()
                .find(|s| s.key == k)
                .ok_or_else(|| format!("no slot `{k}`"))?;
            let v = self.values.get(k).map(String::as_str).unwrap_or("");
            return Ok(Some(s.prompts.get(v).cloned().unwrap_or_default()));
        }
        match p {
            "format.aspect" => return Ok(Some(aspect_of(self.format))),
            "format.width" => return Ok(Some(self.format.0.to_string())),
            "format.height" => return Ok(Some(self.format.1.to_string())),
            _ => {}
        }
        if let Some(k) = p.strip_prefix("slot:") {
            return self
                .values
                .get(k)
                .cloned()
                .map(Some)
                .ok_or_else(|| format!("no slot `{k}`"));
        }
        let logo = |l: Option<&Option<String>>| {
            l.and_then(Clone::clone)
                .or_else(|| b.and_then(|b| b.logos.default.clone()))
                .unwrap_or_default()
        };
        Ok(Some(match p {
            "brand.logo" => logo(None),
            "brand.logo.dark" => logo(b.map(|b| &b.logos.dark)),
            "brand.logo.light" => logo(b.map(|b| &b.logos.light)),
            "brand.style" => b.map(|b| b.style_phrase.clone()).unwrap_or_default(),
            "brand.name" => b.map(|b| b.name.clone()).unwrap_or_default(),
            "brand.handle" => b.map(|b| b.handle.clone()).unwrap_or_default(),
            _ => {
                if let Some(c) = p.strip_prefix("brand.color.") {
                    b.and_then(|b| b.colors.get(c).cloned())
                        .or_else(|| default_color(c).map(str::to_owned))
                        .ok_or_else(|| format!("no brand colour `{c}`"))?
                } else if let Some(s) = p.strip_prefix("brand.font.") {
                    self.style(s)?
                        .get("font")
                        .and_then(Value::as_str)
                        .unwrap_or(crate::fonts::FALLBACK)
                        .to_owned()
                } else {
                    return Err(format!("unknown placeholder {{{{{p}}}}}"));
                }
            }
        }))
    }

    fn style(&self, name: &str) -> Result<Map<String, Value>, String> {
        self.brand
            .and_then(|b| b.text_styles.get(name).cloned())
            .or_else(|| default_style(name))
            .ok_or_else(|| format!("no text style `{name}`"))
    }

    fn fill_str(&self, s: &str) -> Result<String, String> {
        let mut out = String::new();
        let mut rest = s;
        while let Some(i) = rest.find("{{") {
            let Some(j) = rest[i..].find("}}") else { break };
            out.push_str(&rest[..i]);
            let whole = &rest[i..i + j + 2];
            match self.resolve(rest[i + 2..i + j].trim())? {
                Some(v) => out.push_str(&v),
                None => out.push_str(whole),
            }
            rest = &rest[i + j + 2..];
        }
        out.push_str(rest);
        Ok(out)
    }

    fn fill(&self, v: &mut Value) -> Result<(), String> {
        match v {
            Value::String(s) => *s = self.fill_str(s)?,
            Value::Array(l) => {
                let mut out = Vec::new();
                for mut x in std::mem::take(l) {
                    if x.as_str().map(str::trim) == Some("{{brand.refs}}") {
                        let refs = self.brand.map(|b| b.style_refs.clone()).unwrap_or_default();
                        out.extend(refs.into_iter().map(Value::String));
                        continue;
                    }
                    self.fill(&mut x)?;
                    out.push(x);
                }
                *l = out;
            }
            Value::Object(m) => m.values_mut().try_for_each(|x| self.fill(x))?,
            _ => {}
        }
        Ok(())
    }
}

/// One slot value per batch item (a list for one slot makes a batch).
fn slot_values(
    t: &Template,
    vars: &Map<String, Value>,
) -> Result<Vec<BTreeMap<String, String>>, String> {
    if let Some(k) = vars.keys().find(|k| !t.slots.iter().any(|s| &s.key == *k)) {
        let keys: Vec<&str> = t.slots.iter().map(|s| s.key.as_str()).collect();
        return Err(format!(
            "{} has no slot `{k}`; slots: {}",
            t.name,
            if keys.is_empty() {
                "none".into()
            } else {
                keys.join(", ")
            }
        ));
    }
    let as_text = |v: &Value| match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Null => Some(String::new()),
        _ => None,
    };
    let mut batch: Option<(&Slot, Vec<String>)> = None;
    let mut base = BTreeMap::new();
    for s in &t.slots {
        let v = vars.get(&s.key).or(s.default.as_ref());
        if let Some(Value::Array(l)) = v {
            if batch.is_some() {
                return Err("only one slot can take several values (a batch)".into());
            }
            if !["image", "video", "text"].contains(&s.kind.as_str()) {
                return Err(format!(
                    "slot `{}`: only image, video and text slots take several values",
                    s.key
                ));
            }
            if l.is_empty() || l.len() > MAX_BATCH {
                return Err(format!("a batch has 1 to {MAX_BATCH} values"));
            }
            let items = l
                .iter()
                .map(|x| as_text(x).ok_or_else(|| format!("slot `{}`: values are text", s.key)))
                .collect::<Result<Vec<_>, _>>()?;
            batch = Some((s, items));
            continue;
        }
        let value = match v {
            None => String::new(),
            Some(x) => as_text(x).ok_or_else(|| format!("slot `{}`: the value is text", s.key))?,
        };
        base.insert(s.key.clone(), value);
    }
    let items: Vec<BTreeMap<String, String>> = match batch {
        None => vec![base],
        Some((s, list)) => list
            .into_iter()
            .map(|v| {
                let mut m = base.clone();
                m.insert(s.key.clone(), v);
                m
            })
            .collect(),
    };
    for m in &items {
        for s in &t.slots {
            let v = m.get(&s.key).map(String::as_str).unwrap_or("");
            if v.trim().is_empty() {
                if s.required {
                    return Err(format!("fill the slot `{}` ({})", s.key, s.label));
                }
                continue;
            }
            check_slot_value(s, v)?;
        }
    }
    Ok(items)
}

fn ops_mut(st: &mut Map<String, Value>) -> impl Iterator<Item = &mut Map<String, Value>> {
    st.get_mut("ops")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object_mut)
}

/// Layer ids of a template's steps.
pub fn layer_ids(steps: &[Map<String, Value>]) -> Vec<String> {
    steps
        .iter()
        .flat_map(|s| s.get("ops").and_then(Value::as_array).into_iter().flatten())
        .filter_map(|o| o.get("id").and_then(Value::as_str).map(str::to_owned))
        .collect()
}

fn patch(o: &mut Map<String, Value>, p: &Map<String, Value>) {
    for (k, v) in p {
        if v.is_null() {
            o.remove(k);
        } else {
            o.insert(k.clone(), v.clone());
        }
    }
}

/// Where a template step ended up in the plan: its number, or (skipped) the value passed through.
enum Placed {
    At(usize),
    Skipped(String),
}

/// `{{step:N}}` of a template → the plan's step number; a whole reference to a skipped step becomes
/// what that step would have used (its first reference or its source).
fn remap_str(s: &str, map: &[Placed]) -> String {
    let t = s.trim();
    if let Some(inner) = t.strip_prefix("{{step:").and_then(|r| r.strip_suffix("}}")) {
        let n: usize = inner.split(':').next().unwrap_or("").parse().unwrap_or(0);
        if let Some(Placed::Skipped(pass)) = n.checked_sub(1).and_then(|i| map.get(i)) {
            return remap_str(pass, map);
        }
    }
    let mut out = String::new();
    let mut rest = s;
    while let Some(i) = rest.find("{{step:") {
        out.push_str(&rest[..i]);
        let tail = &rest[i + 7..];
        let digits: String = tail.chars().take_while(char::is_ascii_digit).collect();
        let to = digits
            .parse::<usize>()
            .ok()
            .and_then(|n| match map.get(n.checked_sub(1)?) {
                Some(Placed::At(k)) => Some(*k),
                _ => None,
            });
        match to {
            Some(k) => out.push_str(&format!("{{{{step:{k}")),
            None => out.push_str(&format!("{{{{step:{digits}")),
        }
        rest = &tail[digits.len()..];
    }
    out.push_str(rest);
    out
}

fn remap(v: &mut Value, map: &[Placed]) {
    match v {
        Value::String(s) if s.contains("{{step:") => *s = remap_str(s, map),
        Value::Array(l) => l.iter_mut().for_each(|x| remap(x, map)),
        Value::Object(m) => m.values_mut().for_each(|x| remap(x, map)),
        _ => {}
    }
}

/// An optional step (`if`) is left out when its condition is empty or no/false/off/none/0.
fn skipped(cond: &Value) -> bool {
    match cond {
        Value::Bool(b) => !b,
        Value::String(s) => {
            ["", "no", "false", "off", "none", "0"].contains(&s.trim().to_lowercase().as_str())
        }
        Value::Null => true,
        _ => false,
    }
}

/// A prompt with empty placeholders tidied: no `()`, doubled commas, stray spaces or periods.
pub fn tidy(p: &str) -> String {
    let mut s = p.to_owned();
    loop {
        let before = s.clone();
        for (a, b) in [
            ("( )", ""),
            ("()", ""),
            ("  ", " "),
            (" ,", ","),
            (",,", ","),
            (" .", "."),
            (",.", "."),
            ("..", "."),
            (". .", "."),
        ] {
            s = s.replace(a, b);
        }
        if s == before {
            break;
        }
    }
    s.trim()
        .trim_matches(',')
        .trim_start_matches('.')
        .trim()
        .to_owned()
}

/// A template run → plan steps: slot values (a list for one slot = a batch, one group of steps per
/// value), brand kit (or neutral defaults), and one-off `overrides` (`format: {width, height}` and
/// patches per layer id; `null` removes a field) that leave the saved template alone.
pub fn expand(
    t: &Template,
    brand: Option<&Brand>,
    vars: &Map<String, Value>,
    overrides: &Map<String, Value>,
) -> Result<Vec<Map<String, Value>>, String> {
    let items = slot_values(t, vars)?;
    if items.len() * t.steps.len() > crate::chains::MAX_STEPS {
        return Err(format!(
            "a batch of {} needs {} steps; at most {} (fewer values)",
            items.len(),
            items.len() * t.steps.len(),
            crate::chains::MAX_STEPS
        ));
    }
    let ids = layer_ids(&t.steps);
    let mut format = (t.width, t.height);
    for (k, v) in overrides {
        if k == "format" {
            let w = v["width"].as_u64().filter(|w| (16..=8192).contains(w));
            let h = v["height"].as_u64().filter(|h| (16..=8192).contains(h));
            match (w, h) {
                (Some(w), Some(h)) => format = (w as u32, h as u32),
                _ => return Err("override `format` is {width, height} in px".into()),
            }
        } else if let Some(n) = k.strip_prefix("step:") {
            if !n
                .parse::<usize>()
                .is_ok_and(|n| (1..=t.steps.len()).contains(&n))
                || !v.is_object()
            {
                return Err(format!(
                    "override `{k}`: a step number 1 to {} with an object of fields",
                    t.steps.len()
                ));
            }
        } else if !ids.contains(k) {
            return Err(format!(
                "no layer `{k}` to override; layers: {}",
                if ids.is_empty() {
                    "none".into()
                } else {
                    ids.join(", ")
                }
            ));
        } else if !v.is_object() {
            return Err(format!("override `{k}` is an object of fields"));
        }
    }
    let mut out = Vec::new();
    for values in &items {
        let ctx = Ctx {
            brand,
            values,
            slots: &t.slots,
            format,
        };
        let base = out.len();
        let mut kept: Vec<Map<String, Value>> = Vec::new();
        let mut map: Vec<Placed> = Vec::new();
        for (j, st) in t.steps.iter().enumerate() {
            let mut st = st.clone();
            if let Some(p) = overrides
                .get(&format!("step:{}", j + 1))
                .and_then(Value::as_object)
            {
                patch(&mut st, p);
            }
            for o in ops_mut(&mut st) {
                let kind = o.get("op").and_then(Value::as_str).unwrap_or("").to_owned();
                if kind == "canvas" {
                    let has = o.contains_key("width") && o.contains_key("height");
                    if !has || overrides.contains_key("format") {
                        o.insert("width".into(), format.0.into());
                        o.insert("height".into(), format.1.into());
                    }
                }
                if let Some(p) = o
                    .get("id")
                    .and_then(Value::as_str)
                    .and_then(|id| overrides.get(id))
                    .and_then(Value::as_object)
                    .cloned()
                {
                    patch(o, &p);
                }
                if kind == "text"
                    && let Some(name) = o.remove("style")
                {
                    let name = name.as_str().unwrap_or("").to_owned();
                    let mut merged = ctx.style(&name)?;
                    merged.remove("id");
                    patch(&mut merged, o);
                    *o = merged;
                }
                if kind == "overlay_image"
                    && o.get("asset")
                        .and_then(Value::as_str)
                        .is_some_and(|a| a.contains("{{brand.logo"))
                    && let Some(b) = brand
                {
                    for (k, v) in &b.logo_placement {
                        o.entry(k.clone()).or_insert_with(|| v.clone());
                    }
                }
            }
            let mut v = Value::Object(st);
            ctx.fill(&mut v)?;
            let Value::Object(mut st) = v else { continue };
            if let Some(cond) = st.remove("if")
                && skipped(&cond)
            {
                let pass = st
                    .get("references")
                    .and_then(Value::as_array)
                    .and_then(|r| r.first())
                    .or_else(|| st.get("source"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned();
                map.push(Placed::Skipped(pass));
                continue;
            }
            if st
                .get("action")
                .and_then(Value::as_str)
                .unwrap_or("generate")
                == "generate"
            {
                if let Some(Value::String(p)) = st.get_mut("prompt") {
                    *p = tidy(p);
                }
                // Which template step it came from: the Use form picks its model per step.
                st.insert("template_step".into(), (j + 1).into());
            }
            // Layers whose content is empty (no logo in the kit, an optional text left out) go.
            if let Some(Value::Array(ops)) = st.get_mut("ops") {
                ops.retain(|o| match o.get("op").and_then(Value::as_str) {
                    Some("overlay_image") => {
                        o["asset"].as_str().is_some_and(|a| !a.trim().is_empty())
                    }
                    Some("text") => o["text"].as_str().is_some_and(|a| !a.trim().is_empty()),
                    _ => true,
                });
            }
            if let Some(Value::Array(refs)) = st.get_mut("references") {
                refs.retain(|r| r.as_str().is_some_and(|r| !r.trim().is_empty()));
            }
            kept.push(st);
            map.push(Placed::At(base + kept.len()));
        }
        for st in kept {
            let mut v = Value::Object(st);
            remap(&mut v, &map);
            if let Value::Object(st) = v {
                out.push(st);
            }
        }
    }
    Ok(out)
}

/// Template (id or name) and brand kit for a run: `brand` given, else the template's own kit.
pub fn resolve(
    conn: &Connection,
    template: &str,
    brand: Option<&str>,
) -> Result<(Template, Option<Brand>), String> {
    let all = templates(conn).map_err(|e| e.to_string())?;
    let t = find(&all, template)
        .cloned()
        .ok_or_else(|| format!("no template `{template}`; templates: {}", names(&all)))?;
    let kits = brands(conn).map_err(|e| e.to_string())?;
    let b = match brand.map(str::trim).filter(|b| !b.is_empty()) {
        Some(k) => Some(
            find(&kits, k)
                .cloned()
                .ok_or_else(|| format!("no brand kit `{k}`; brand kits: {}", names(&kits)))?,
        ),
        None => t
            .brand_id
            .as_deref()
            .and_then(|id| kits.iter().find(|b| b.id == id))
            .cloned(),
    };
    Ok((t, b))
}

/* Starters */

#[allow(clippy::too_many_arguments)]
fn starter(
    id: &str,
    name: &str,
    desc: &str,
    kind: &str,
    (w, h): (u32, u32),
    slots: Value,
    steps: Value,
    caption: &str,
) -> Template {
    Template {
        id: id.into(),
        name: name.into(),
        description: desc.into(),
        kind: kind.into(),
        width: w,
        height: h,
        slots: serde_json::from_value(slots).unwrap_or_default(),
        steps: serde_json::from_value(steps).unwrap_or_default(),
        caption_hint: caption.into(),
        starter: Some(id.into()),
        ..Template::default()
    }
}

const IG_CAPTION: &str =
    "Instagram caption: one or two sentences about the post, then 5 to 8 fitting hashtags.";

fn post_steps(fit: &str) -> Value {
    json!([{
        "action": "local_edit",
        "label": "Layout",
        "source": "{{slot:image}}",
        "ops": [
            { "id": "canvas", "op": "canvas", "fit": fit, "background": "blur" },
            { "id": "scrim", "op": "shape", "anchor": "bottom", "w_pct": 100, "h_pct": 38, "gradient": { "from": "#00000000", "to": "#000000b3", "direction": "bottom" } },
            { "id": "headline", "op": "text", "text": "{{slot:headline}}", "style": "headline", "anchor": "bottom-left", "max_width_pct": 70, "margin_pct": 6, "fit": true, "max_height_pct": 26 },
            { "id": "logo", "op": "overlay_image", "asset": "{{brand.logo.dark}}", "anchor": "bottom-right", "width_pct": 14, "margin_pct": 5 }
        ]
    }])
}

/// Scenes of the product templates: choice → prompt fragment.
fn scenes() -> Value {
    json!({
        "Studio white": "on a seamless pure white studio background, soft even studio light, gentle contact shadow",
        "Marble": "on a polished white marble surface, soft window light from the side, subtle reflections",
        "Wood table": "on a warm natural wooden table, soft daylight, shallow depth of field",
        "Outdoor lifestyle": "outdoors in a natural lifestyle setting, warm golden-hour sunlight, softly blurred background",
        "Gradient backdrop": "in front of a smooth colour gradient studio backdrop, clean modern lighting"
    })
}

fn product_slots(extra: Value) -> Value {
    let scenes = scenes();
    let choices = [
        "Studio white",
        "Marble",
        "Wood table",
        "Outdoor lifestyle",
        "Gradient backdrop",
    ];
    let mut slots = json!([
        { "key": "product", "label": "Product image", "type": "image", "required": true },
        { "key": "name", "label": "Product name", "type": "text", "required": false },
        { "key": "scene", "label": "Scene", "type": "choice", "required": true, "default": "Studio white", "choices": choices, "prompts": scenes },
        { "key": "cutout", "label": "Cut out the product first", "type": "choice", "required": true, "default": "No", "choices": ["No", "Yes"] }
    ]);
    if let (Some(l), Some(e)) = (slots.as_array_mut(), extra.as_array()) {
        l.extend(e.iter().cloned());
    }
    slots
}

/// Product photo steps: optional background removal, the product placed in the scene by an image
/// edit model (model left to the user's pins and defaults), then the layout `ops` on the format.
fn product_steps(ops: Value) -> Value {
    json!([
        {
            "action": "generate",
            "label": "Cut out",
            "task": "remove-background",
            "if": "{{slot:cutout}}",
            "references": ["{{slot:product}}"]
        },
        {
            "action": "generate",
            "label": "Product in the scene",
            "task": "image-to-image",
            "references": ["{{step:1}}", "{{brand.refs}}"],
            "aspect_hint": "{{format.aspect}}",
            "prompt": "Professional commercial product photograph of the exact product from the first reference image ({{slot:name}}). Keep the product completely unchanged: same shape, proportions, materials, colours, label, printed text and logo; do not redraw, restyle or add anything to it. Place it {{slot:scene.prompt}}. Realistic lighting and shadows that match the scene, sharp focus on the product, high-end advertising look. {{brand.style}}. No added text, no captions, no watermark."
        },
        { "action": "local_edit", "label": "Layout", "source": "{{step:2}}", "ops": ops }
    ])
}

fn product_ad_ops() -> Value {
    json!([
        { "id": "canvas", "op": "canvas", "fit": "cover" },
        { "id": "scrim", "op": "shape", "anchor": "bottom", "w_pct": 100, "h_pct": 42, "gradient": { "from": "#00000000", "to": "#000000b3", "direction": "bottom" } },
        { "id": "headline", "op": "text", "text": "{{slot:headline}}", "style": "headline", "anchor": "bottom-left", "max_width_pct": 72, "margin_pct": 6, "fit": true, "max_height_pct": 20 },
        { "id": "subline", "op": "text", "text": "{{slot:subline}}", "style": "body", "x_pct": 6, "y_pct": 92, "align": "left" },
        { "id": "badge", "op": "text", "text": "{{slot:price}}", "style": "caption", "anchor": "top-right", "margin_pct": 5, "size_pct": 3.2, "color": "{{brand.color.background}}", "background": "{{brand.color.primary}}", "padding_pct": 1.2, "radius_pct": 1.2, "shadow": false },
        { "id": "logo", "op": "overlay_image", "asset": "{{brand.logo.dark}}", "anchor": "top-left", "width_pct": 16, "margin_pct": 5 }
    ])
}

fn product_ad(id: &str, name: &str, format: (u32, u32)) -> Template {
    starter(
        id,
        name,
        "The product in a chosen scene, with headline, subline, a price or badge and the logo. The product stays unchanged; texts are layers, never generated.",
        "image",
        format,
        product_slots(json!([
            { "key": "headline", "label": "Headline", "type": "text", "required": true },
            { "key": "subline", "label": "Subline", "type": "text", "required": false },
            { "key": "price", "label": "Price or badge", "type": "text", "required": false }
        ])),
        product_steps(product_ad_ops()),
        IG_CAPTION,
    )
}

/// Starter templates; seeded once per id (`seed`), so new starters arrive and deleted ones stay gone.
pub fn starters() -> Vec<Template> {
    let image_slots = json!([
        { "key": "image", "label": "Image", "type": "image", "required": true },
        { "key": "headline", "label": "Headline", "type": "text", "required": false }
    ]);
    vec![
        starter(
            "starter-ig-post",
            "Instagram post 4:5",
            "Portrait post with a headline over a dark fade and the logo bottom right.",
            "image",
            (1080, 1350),
            image_slots.clone(),
            post_steps("cover"),
            IG_CAPTION,
        ),
        starter(
            "starter-ig-square",
            "Instagram square",
            "Square post with a headline over a dark fade and the logo bottom right.",
            "image",
            (1080, 1080),
            image_slots,
            post_steps("cover"),
            IG_CAPTION,
        ),
        starter(
            "starter-story",
            "Story 9:16",
            "Full-screen story: the image fits on a blurred copy of itself, headline on top, logo at the bottom.",
            "image",
            (1080, 1920),
            json!([
                { "key": "image", "label": "Image", "type": "image", "required": true },
                { "key": "headline", "label": "Headline", "type": "text", "required": false },
                { "key": "fit", "label": "Fit", "type": "choice", "required": true, "default": "contain", "choices": ["contain", "cover"] }
            ]),
            json!([{
                "action": "local_edit",
                "label": "Layout",
                "source": "{{slot:image}}",
                "ops": [
                    { "id": "canvas", "op": "canvas", "fit": "{{slot:fit}}", "background": "blur" },
                    { "id": "headline", "op": "text", "text": "{{slot:headline}}", "style": "headline", "anchor": "top", "max_width_pct": 84, "margin_pct": 12, "size_pct": 4.5, "fit": true, "max_height_pct": 20 },
                    { "id": "logo", "op": "overlay_image", "asset": "{{brand.logo.dark}}", "anchor": "bottom", "width_pct": 22, "margin_pct": 9 }
                ]
            }]),
            "",
        ),
        starter(
            "starter-quote",
            "Quote card",
            "A quote large in the middle of a darkened image, the author below, logo at the bottom.",
            "image",
            (1080, 1350),
            json!([
                { "key": "image", "label": "Background image", "type": "image", "required": true },
                { "key": "quote", "label": "Quote", "type": "text", "required": true },
                { "key": "author", "label": "Author", "type": "text", "required": false }
            ]),
            json!([{
                "action": "local_edit",
                "label": "Quote card",
                "source": "{{slot:image}}",
                "ops": [
                    { "id": "canvas", "op": "canvas", "fit": "cover" },
                    { "id": "shade", "op": "shape", "x_pct": 0, "y_pct": 0, "w_pct": 100, "h_pct": 100, "fill": "{{brand.color.background}}", "opacity": 0.6 },
                    { "id": "quote", "op": "text", "text": "{{slot:quote}}", "style": "headline", "anchor": "center", "align": "center", "max_width_pct": 80, "fit": true, "max_height_pct": 55, "shadow": false },
                    { "id": "author", "op": "text", "text": "{{slot:author}}", "style": "caption", "x_pct": 50, "y_pct": 80 },
                    { "id": "logo", "op": "overlay_image", "asset": "{{brand.logo.dark}}", "anchor": "bottom", "width_pct": 16, "margin_pct": 5 }
                ]
            }]),
            IG_CAPTION,
        ),
        starter(
            "starter-reel",
            "Reel / video overlay 9:16",
            "A video reframed to 9:16 with a headline on a dark fade and the logo, for the whole clip.",
            "video",
            (1080, 1920),
            json!([
                { "key": "video", "label": "Video", "type": "video", "required": true },
                { "key": "headline", "label": "Headline", "type": "text", "required": false }
            ]),
            json!([{
                "action": "local_edit",
                "label": "Video layers",
                "source": "{{slot:video}}",
                "ops": [
                    { "id": "canvas", "op": "canvas", "fit": "cover" },
                    { "id": "scrim", "op": "shape", "anchor": "bottom", "w_pct": 100, "h_pct": 30, "gradient": { "from": "#00000000", "to": "#000000a6", "direction": "bottom" } },
                    { "id": "headline", "op": "text", "text": "{{slot:headline}}", "style": "headline", "anchor": "bottom", "align": "center", "size_pct": 4.5, "max_width_pct": 84, "margin_pct": 16, "fit": true, "max_height_pct": 18 },
                    { "id": "logo", "op": "overlay_image", "asset": "{{brand.logo.dark}}", "anchor": "top-right", "width_pct": 16, "margin_pct": 5 }
                ]
            }]),
            IG_CAPTION,
        ),
        starter(
            "starter-product-shot",
            "Product shot",
            "The product placed in a chosen scene (studio, marble, wood, outdoor, gradient) by an image edit model, unchanged, on the template's format, with the logo.",
            "image",
            (1080, 1350),
            product_slots(json!([])),
            product_steps(json!([
                { "id": "canvas", "op": "canvas", "fit": "cover" },
                { "id": "logo", "op": "overlay_image", "asset": "{{brand.logo}}", "anchor": "bottom-right", "width_pct": 14, "margin_pct": 4 }
            ])),
            "",
        ),
        product_ad("starter-product-ad", "Product ad 4:5", (1080, 1350)),
        product_ad("starter-product-ad-story", "Product ad 9:16", (1080, 1920)),
        starter(
            "starter-product-video",
            "Product video",
            "A short clip animated from the product image (push-in, orbit, turntable, handheld), with headline and logo over the whole clip. 9:16; other formats via the format override.",
            "video",
            (1080, 1920),
            json!([
                { "key": "product", "label": "Product image", "type": "image", "required": true },
                { "key": "name", "label": "Product name", "type": "text", "required": false },
                { "key": "motion", "label": "Motion", "type": "choice", "required": true, "default": "Slow push-in", "choices": ["Slow push-in", "Orbit", "Turntable", "Handheld lifestyle"], "prompts": {
                    "Slow push-in": "a slow, smooth camera push-in towards the product",
                    "Orbit": "the camera slowly orbits around the product in a smooth arc",
                    "Turntable": "the product turns slowly on a turntable while the camera stays still",
                    "Handheld lifestyle": "subtle handheld camera movement in a natural lifestyle setting"
                } },
                { "key": "headline", "label": "Headline", "type": "text", "required": false }
            ]),
            json!([
                {
                    "action": "generate",
                    "label": "Product clip",
                    "task": "image-to-video",
                    "references": ["{{slot:product}}"],
                    "aspect_hint": "{{format.aspect}}",
                    "prompt": "Commercial product video of the exact product from the start image ({{slot:name}}). The product itself stays completely unchanged: same shape, proportions, colours, label, printed text and logo, no morphing. Motion: {{slot:motion.prompt}}. Clean, premium advertising look, realistic light. {{brand.style}}. No text, no captions, no watermark."
                },
                {
                    "action": "local_edit",
                    "label": "Video layers",
                    "source": "{{step:1}}",
                    "ops": [
                        { "id": "canvas", "op": "canvas", "fit": "cover" },
                        { "id": "scrim", "op": "shape", "anchor": "bottom", "w_pct": 100, "h_pct": 28, "gradient": { "from": "#00000000", "to": "#000000a6", "direction": "bottom" } },
                        { "id": "headline", "op": "text", "text": "{{slot:headline}}", "style": "headline", "anchor": "bottom", "align": "center", "size_pct": 4.5, "max_width_pct": 84, "margin_pct": 14, "fit": true, "max_height_pct": 16 },
                        { "id": "logo", "op": "overlay_image", "asset": "{{brand.logo.dark}}", "anchor": "top-right", "width_pct": 16, "margin_pct": 5 }
                    ]
                }
            ]),
            IG_CAPTION,
        ),
    ]
}

/// Starters not seeded yet (by id).
pub fn to_seed(all: Vec<Template>, seeded: &[String]) -> Vec<Template> {
    all.into_iter()
        .filter(|t| !seeded.iter().any(|s| Some(s) == t.starter.as_ref()))
        .collect()
}

/// Adds starters that were never seeded; a starter the user deleted does not come back.
pub fn seed(conn: &Connection) -> Result<(), String> {
    let settings = crate::db::settings(conn).map_err(|e| e.to_string())?;
    let mut seeded: Vec<String> = settings
        .get(SEEDED)
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_default();
    let new = to_seed(starters(), &seeded);
    if new.is_empty() {
        return Ok(());
    }
    let taken: Vec<String> = templates(conn)
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|t| t.name)
        .collect();
    let now = now_ms();
    for mut t in new {
        let starter = t.starter.clone().unwrap_or_default();
        t.name = free_name(
            &t.name,
            &taken.iter().map(String::as_str).collect::<Vec<_>>(),
        );
        t.created_at = now;
        t.updated_at = now;
        put_template(conn, &t).map_err(|e| e.to_string())?;
        seeded.push(starter);
    }
    crate::db::set_setting(conn, SEEDED, &json!(seeded).to_string()).map_err(|e| e.to_string())
}

/* Chat steps: create and change templates and brand kits (free, no delete) */

fn text<'a>(a: &'a Map<String, Value>, k: &str) -> &'a str {
    a.get(k)
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
}

/// The template a `template` step makes (create/update), or the renamed/duplicated one.
/// `planned` names brand kits an earlier step of the same plan creates (not resolvable yet).
pub fn build_template(
    a: &Map<String, Value>,
    all: &[Template],
    kits: &[Brand],
    planned: &[String],
) -> Result<Template, String> {
    let op = text(a, "template_op");
    if !TEMPLATE_OPS.contains(&op) {
        return Err(format!("needs `template_op`: {}", TEMPLATE_OPS.join(", ")));
    }
    let name = text(a, "template");
    check_name("the template", name)?;
    let existing = find(all, name);
    let taken = |n: &str, own: Option<&str>| {
        all.iter()
            .any(|t| t.name.to_lowercase() == n.to_lowercase() && Some(t.id.as_str()) != own)
    };
    let mut t = match (op, existing) {
        ("create", Some(t)) => {
            return Err(format!(
                "a template named {} already exists; use `update`",
                t.name
            ));
        }
        ("create", None) => Template {
            name: name.to_owned(),
            ..Template::default()
        },
        (_, None) => return Err(format!("no template `{name}`; templates: {}", names(all))),
        (_, Some(t)) => t.clone(),
    };
    let rename = text(a, "rename");
    match op {
        "rename" => {
            check_name("the new name", rename)?;
            if taken(rename, Some(&t.id)) {
                return Err(format!("a template named {rename} already exists"));
            }
            t.name = rename.to_owned();
            return Ok(t);
        }
        "duplicate" => {
            let to = if rename.is_empty() {
                format!("{} copy", t.name)
            } else {
                rename.to_owned()
            };
            check_name("the copy", &to)?;
            if taken(&to, None) {
                return Err(format!("a template named {to} already exists"));
            }
            t.id = String::new();
            t.starter = None;
            t.name = to;
            return Ok(t);
        }
        _ => {}
    }
    let def = a.get("definition").and_then(Value::as_object).ok_or(
        "needs `definition` (description, kind, width, height, brand, slots, steps, caption_hint)",
    )?;
    let mut planned_brand = false;
    for (k, v) in def {
        let bad = |what: &str| format!("`definition.{k}` is {what}");
        match k.as_str() {
            "description" => t.description = v.as_str().ok_or_else(|| bad("text"))?.to_owned(),
            "caption_hint" => t.caption_hint = v.as_str().ok_or_else(|| bad("text"))?.to_owned(),
            "kind" => t.kind = v.as_str().ok_or_else(|| bad("image or video"))?.to_owned(),
            "width" => t.width = v.as_u64().ok_or_else(|| bad("px"))? as u32,
            "height" => t.height = v.as_u64().ok_or_else(|| bad("px"))? as u32,
            "slots" => {
                t.slots = serde_json::from_value(v.clone())
                    .map_err(|e| bad(&format!("a list of slots ({e})")))?
            }
            "steps" => {
                t.steps =
                    serde_json::from_value(v.clone()).map_err(|_| bad("a list of plan steps"))?
            }
            "brand" => {
                let b = v.as_str().unwrap_or("").trim();
                if b.is_empty() {
                    t.brand_id = None;
                } else if let Some(kit) = find(kits, b) {
                    t.brand_id = Some(kit.id.clone());
                } else if planned.iter().any(|p| p.to_lowercase() == b.to_lowercase()) {
                    planned_brand = true;
                    t.brand_id = None;
                } else {
                    return Err(format!("no brand kit `{b}`; brand kits: {}", names(kits)));
                }
            }
            _ => return Err(format!("unknown field `definition.{k}`")),
        }
    }
    if op == "create" && t.steps.is_empty() {
        return Err("create needs `definition.steps`".into());
    }
    let brand = t
        .brand_id
        .as_deref()
        .and_then(|id| kits.iter().find(|b| b.id == id));
    check_template(&t, brand).map_err(|e| {
        if planned_brand {
            format!("{e} (with neutral brand defaults)")
        } else {
            e
        }
    })?;
    Ok(t)
}

/// The brand kit a `brand` step makes or changes. Font names are resolved loosely.
pub fn build_brand(
    a: &Map<String, Value>,
    kits: &[Brand],
    fonts: &[FontInfo],
) -> Result<Brand, String> {
    let op = text(a, "brand_op");
    if !BRAND_OPS.contains(&op) {
        return Err(format!("needs `brand_op`: {}", BRAND_OPS.join(", ")));
    }
    let name = text(a, "brand");
    check_name("the brand kit", name)?;
    let mut b = match (op, find(kits, name)) {
        ("create", Some(b)) => {
            return Err(format!(
                "a brand kit named {} already exists; use `update`",
                b.name
            ));
        }
        ("create", None) => Brand {
            name: name.to_owned(),
            ..Brand::default()
        },
        (_, None) => {
            return Err(format!(
                "no brand kit `{name}`; brand kits: {}",
                names(kits)
            ));
        }
        (_, Some(b)) => b.clone(),
    };
    let need = |k: &str| -> Result<(), String> {
        if a.contains_key(k) {
            Ok(())
        } else {
            Err(format!("{op} needs `{k}`"))
        }
    };
    match op {
        "add_logo" => need("logos")?,
        "set_fonts" => need("fonts")?,
        "set_colors" => need("colors")?,
        "set_text_style" => need("text_style")?,
        _ => {}
    }
    let mut changed = op == "create";
    let rename = text(a, "rename");
    if !rename.is_empty() && rename != b.name {
        if kits
            .iter()
            .any(|k| k.id != b.id && k.name.to_lowercase() == rename.to_lowercase())
        {
            return Err(format!("a brand kit named {rename} already exists"));
        }
        b.name = rename.to_owned();
        changed = true;
    }
    if let Some(h) = a.get("handle") {
        b.handle = h.as_str().ok_or("`handle` is text")?.trim().to_owned();
        changed = true;
    }
    if let Some(l) = a.get("logos") {
        let m = l
            .as_object()
            .ok_or("`logos` is {default, dark, light} → asset id")?;
        for (k, v) in m {
            let id = v.as_str().ok_or("logos are asset ids")?.trim();
            let id = (!id.is_empty()).then(|| id.to_owned());
            match k.as_str() {
                "default" => b.logos.default = id,
                "dark" => b.logos.dark = id,
                "light" => b.logos.light = id,
                _ => return Err(format!("`logos.{k}`: use default, dark or light")),
            }
        }
        changed = true;
    }
    if let Some(c) = a.get("colors") {
        let m = c.as_object().ok_or("`colors` maps a name to a colour")?;
        for (k, v) in m {
            match v.as_str().map(str::trim) {
                Some("") | None => {
                    b.colors.remove(k);
                }
                Some(c) => {
                    b.colors.insert(k.to_lowercase(), c.to_owned());
                }
            }
        }
        changed = true;
    }
    if let Some(f) = a.get("fonts") {
        let l = f.as_array().ok_or("`fonts` is a list of font names")?;
        b.fonts = l
            .iter()
            .map(|n| {
                let n = n.as_str().unwrap_or("");
                crate::fonts::lookup(fonts, n)
                    .map(|(id, _)| id)
                    .ok_or_else(|| format!("unknown font `{n}`; see list_fonts"))
            })
            .collect::<Result<_, _>>()?;
        changed = true;
    }
    if let Some(s) = a.get("text_style") {
        let mut m = s
            .as_object()
            .cloned()
            .ok_or("`text_style` is {name, font, size_pct, …}")?;
        let style = m
            .remove("name")
            .and_then(|n| n.as_str().map(str::to_lowercase))
            .unwrap_or_default();
        if style.is_empty() {
            return Err("`text_style` needs `name` (headline, body, caption, …)".into());
        }
        crate::fonts::canonicalize(&mut m, fonts)?;
        let entry = b.text_styles.entry(style).or_default();
        patch(entry, &m);
        changed = true;
    }
    if let Some(p) = a.get("style_phrase") {
        b.style_phrase = p
            .as_str()
            .ok_or("`style_phrase` is text")?
            .trim()
            .to_owned();
        changed = true;
    }
    if let Some(r) = a.get("style_refs") {
        b.style_refs =
            serde_json::from_value(r.clone()).map_err(|_| "`style_refs` is a list of asset ids")?;
        changed = true;
    }
    if let Some(p) = a.get("logo_placement") {
        b.logo_placement = p
            .as_object()
            .cloned()
            .ok_or("`logo_placement` is {anchor, width_pct, margin_pct, opacity}")?;
        changed = true;
    }
    if !changed {
        return Err("update needs a field to change".into());
    }
    check_brand(&b)?;
    Ok(b)
}

/// Runs a `template` or `brand` step (chat plans); returns the id of what it saved.
pub fn apply_step(
    conn: &Connection,
    fonts: &[FontInfo],
    a: &Map<String, Value>,
) -> Result<String, String> {
    let kits = brands(conn).map_err(|e| e.to_string())?;
    match a.get("action").and_then(Value::as_str) {
        Some(BRAND_STEP) => Ok(save_brand(conn, build_brand(a, &kits, fonts)?)?.id),
        Some(TEMPLATE_STEP) => {
            let all = templates(conn).map_err(|e| e.to_string())?;
            let mut t = build_template(a, &all, &kits, &[])?;
            // A brand kit made by an earlier step of the same plan exists now.
            if let Some(b) = a
                .get("definition")
                .and_then(|d| d.get("brand"))
                .and_then(Value::as_str)
                .filter(|b| !b.trim().is_empty())
            {
                t.brand_id = find(&kits, b).map(|k| k.id.clone());
            }
            Ok(save_template(conn, t)?.id)
        }
        _ => Err("not a template or brand step".into()),
    }
}

/* Tool views */

pub fn template_summary(t: &Template, kits: &[Brand]) -> Value {
    json!({
        "id": t.id,
        "name": t.name,
        "description": t.description,
        "kind": t.kind,
        "format": format!("{}x{}", t.width, t.height),
        "brand": t.brand_id.as_deref().and_then(|id| kits.iter().find(|b| b.id == id)).map(|b| b.name.clone()),
        "slots": t.slots.iter().map(|s| json!({ "key": s.key, "label": s.label, "type": s.kind, "required": s.required, "choices": s.choices, "default": s.default })).collect::<Vec<_>>(),
        "layers": layer_ids(&t.steps),
        "caption_hint": t.caption_hint,
        "starter": t.starter.is_some(),
    })
}

pub fn brand_summary(b: &Brand) -> Value {
    json!({
        "id": b.id,
        "name": b.name,
        "handle": b.handle,
        "colors": b.colors,
        "fonts": b.fonts,
        "text_styles": b.text_styles.keys().collect::<Vec<_>>(),
        "logos": b.logos,
        "has_style_phrase": !b.style_phrase.is_empty(),
    })
}

/// Read tools of the MCP server and the chat.
pub fn tool(core: &Core, name: &str, args: &Value) -> Result<Value, String> {
    let conn = core.db.lock().unwrap();
    let kits = brands(&conn).map_err(|e| e.to_string())?;
    match name {
        "list_templates" => {
            let all = templates(&conn).map_err(|e| e.to_string())?;
            Ok(
                json!({ "templates": all.iter().map(|t| template_summary(t, &kits)).collect::<Vec<_>>() }),
            )
        }
        "get_template" => {
            let all = templates(&conn).map_err(|e| e.to_string())?;
            let key = args["template"].as_str().unwrap_or_default();
            let t = find(&all, key)
                .ok_or_else(|| format!("no template `{key}`; templates: {}", names(&all)))?;
            let mut v = template_summary(t, &kits);
            v["width"] = json!(t.width);
            v["height"] = json!(t.height);
            v["steps"] = json!(t.steps);
            if let Some(vars) = args["vars"].as_object() {
                let (t, b) = resolve(&conn, key, args["brand"].as_str())?;
                let mut steps = expand(&t, b.as_ref(), vars, &Map::new())?;
                for st in &mut steps {
                    if let Some(Value::Array(ops)) = st.get_mut("ops") {
                        crate::local_edit::assign_ids(ops);
                    }
                }
                v["expanded"] = json!(steps);
            }
            Ok(v)
        }
        "list_brands" => {
            Ok(json!({ "brands": kits.iter().map(brand_summary).collect::<Vec<_>>() }))
        }
        "get_brand" => {
            let key = args["brand"].as_str().unwrap_or_default();
            let b = find(&kits, key)
                .ok_or_else(|| format!("no brand kit `{key}`; brand kits: {}", names(&kits)))?;
            let mut v = json!(b);
            v.as_object_mut().map(|m| m.remove("created_at"));
            Ok(v)
        }
        "list_fonts" => {
            let fonts = crate::fonts::all(&conn, &core.data).map_err(|e| e.to_string())?;
            let found = args["query"]
                .as_str()
                .filter(|q| !q.trim().is_empty())
                .map(|q| crate::fonts::lookup(&fonts, q));
            let list: Vec<Value> = fonts
                .iter()
                .map(|f| json!({ "id": f.id, "name": f.label, "kind": f.kind, "missing": f.missing }))
                .collect();
            Ok(match found {
                Some(Some((id, weight))) => json!({ "match": id, "weight": weight, "fonts": list }),
                Some(None) => json!({ "match": null, "fonts": list }),
                None => json!({ "fonts": list }),
            })
        }
        _ => Err(format!("unknown tool: {name}")),
    }
}

/* Export and import */

#[derive(Debug, Serialize)]
pub struct ImportReport<T> {
    pub item: T,
    pub missing_assets: Vec<String>,
    pub missing_fonts: Vec<String>,
    /// A template's brand kit that is not in this Ecru.
    pub missing_brand: bool,
}

fn asset_ids(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::Object(m) => {
            for (k, x) in m {
                match (k.as_str(), x) {
                    ("asset" | "source", Value::String(s)) if plain_asset(s) => out.push(s.clone()),
                    ("references", Value::Array(l)) => out.extend(
                        l.iter()
                            .filter_map(Value::as_str)
                            .filter(|s| plain_asset(s))
                            .map(str::to_owned),
                    ),
                    _ => asset_ids(x, out),
                }
            }
        }
        Value::Array(l) => l.iter().for_each(|x| asset_ids(x, out)),
        _ => {}
    }
}

fn font_ids(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::Object(m) => {
            for (k, x) in m {
                if k == "font"
                    && let Some(f) = x.as_str()
                {
                    out.push(f.to_owned());
                } else {
                    font_ids(x, out);
                }
            }
        }
        Value::Array(l) => l.iter().for_each(|x| font_ids(x, out)),
        _ => {}
    }
}

fn missing(
    core: &Core,
    assets: Vec<String>,
    fonts_used: Vec<String>,
) -> (Vec<String>, Vec<String>) {
    let fonts = crate::fonts::all(&core.db.lock().unwrap(), &core.data).unwrap_or_default();
    let mut a: Vec<String> = assets
        .into_iter()
        .filter(|id| core.library.asset(id).is_none())
        .collect();
    a.dedup();
    let mut f: Vec<String> = fonts_used
        .into_iter()
        .filter(|id| !fonts.iter().any(|x| &x.id == id && !x.missing))
        .collect();
    f.sort();
    f.dedup();
    (a, f)
}

pub(crate) fn export_path(
    app: &AppHandle,
    name: &str,
    ext: &str,
) -> Result<std::path::PathBuf, String> {
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    let stem: String = name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let stem = stem.trim_matches('-');
    let stem = if stem.is_empty() { "ecru" } else { stem };
    let mut path = dir.join(format!("{stem}.{ext}"));
    let mut i = 2;
    while path.exists() {
        path = dir.join(format!("{stem}-{i}.{ext}"));
        i += 1;
    }
    Ok(path)
}

/* Commands */

fn conn_of(app: &AppHandle) -> std::sync::MutexGuard<'_, Connection> {
    app.state::<Core>().inner().db.lock().unwrap()
}

#[tauri::command]
pub fn templates_list(app: AppHandle) -> Result<Vec<Template>, String> {
    templates(&conn_of(&app)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn template_save(app: AppHandle, template: Template) -> Result<Template, String> {
    save_template(&conn_of(&app), template)
}

#[tauri::command]
pub fn template_delete(app: AppHandle, id: String) -> Result<(), String> {
    conn_of(&app)
        .execute("DELETE FROM templates WHERE id = ?1", [id])
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn template_duplicate(app: AppHandle, id: String) -> Result<Template, String> {
    let conn = conn_of(&app);
    let all = templates(&conn).map_err(|e| e.to_string())?;
    let mut t = all
        .iter()
        .find(|t| t.id == id)
        .cloned()
        .ok_or("no such template")?;
    let taken: Vec<&str> = all.iter().map(|t| t.name.as_str()).collect();
    t.name = free_name(&format!("{} copy", t.name), &taken);
    t.id = String::new();
    t.starter = None;
    save_template(&conn, t)
}

/// Plan steps of a (possibly unsaved) template, for previews; nothing runs.
#[tauri::command]
pub fn template_expand(
    app: AppHandle,
    template: Template,
    brand: Option<String>,
    vars: Map<String, Value>,
    overrides: Option<Map<String, Value>>,
) -> Result<Vec<Map<String, Value>>, String> {
    let conn = conn_of(&app);
    let kits = brands(&conn).map_err(|e| e.to_string())?;
    let key = brand.or_else(|| template.brand_id.clone());
    let b = key.as_deref().and_then(|k| find(&kits, k));
    expand(&template, b, &vars, &overrides.unwrap_or_default())
}

#[tauri::command]
pub fn template_export(app: AppHandle, id: String) -> Result<String, String> {
    let t = templates(&conn_of(&app))
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|t| t.id == id)
        .ok_or("no such template")?;
    let path = export_path(&app, &t.name, "ecru-template.json")?;
    let body = json!({ "ecru": "template", "version": 1, "template": t });
    std::fs::write(&path, serde_json::to_vec_pretty(&body).unwrap_or_default())
        .map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn brand_export(app: AppHandle, id: String) -> Result<String, String> {
    let b = brands(&conn_of(&app))
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|b| b.id == id)
        .ok_or("no such brand kit")?;
    let path = export_path(&app, &b.name, "ecru-brand.json")?;
    let body = json!({ "ecru": "brand", "version": 1, "brand": b });
    std::fs::write(&path, serde_json::to_vec_pretty(&body).unwrap_or_default())
        .map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

fn import_body(request: &tauri::ipc::Request<'_>, kind: &str) -> Result<Value, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the file".into());
    };
    let v: Value =
        serde_json::from_slice(bytes).map_err(|_| "not an Ecru file (JSON)".to_owned())?;
    if v["ecru"] != kind {
        return Err(format!("not an Ecru {kind} file"));
    }
    Ok(v[kind].clone())
}

/// Imports a `.ecru-template.json`; missing assets, fonts and brand kit are reported, not fatal.
#[tauri::command]
pub fn template_import(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<ImportReport<Template>, String> {
    let v = import_body(&request, "template")?;
    let mut t: Template =
        serde_json::from_value(v.clone()).map_err(|e| format!("invalid template: {e}"))?;
    let core = app.state::<Core>();
    let mut assets = Vec::new();
    asset_ids(&json!(t.steps), &mut assets);
    let mut fonts_used = Vec::new();
    font_ids(&json!(t.steps), &mut fonts_used);
    let (missing_assets, missing_fonts) = missing(&core, assets, fonts_used);
    let conn = core.db.lock().unwrap();
    let kits = brands(&conn).map_err(|e| e.to_string())?;
    let missing_brand = t
        .brand_id
        .as_ref()
        .is_some_and(|id| !kits.iter().any(|b| &b.id == id));
    if missing_brand {
        t.brand_id = None;
    }
    let all = templates(&conn).map_err(|e| e.to_string())?;
    t.name = free_name(
        &t.name,
        &all.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(),
    );
    t.id = String::new();
    t.starter = None;
    t.preview_asset_id = t
        .preview_asset_id
        .filter(|id| core.library.asset(id).is_some());
    Ok(ImportReport {
        item: save_template(&conn, t)?,
        missing_assets,
        missing_fonts,
        missing_brand,
    })
}

#[tauri::command]
pub fn brand_import(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<ImportReport<Brand>, String> {
    let v = import_body(&request, "brand")?;
    let mut b: Brand = serde_json::from_value(v).map_err(|e| format!("invalid brand kit: {e}"))?;
    let core = app.state::<Core>();
    let mut assets: Vec<String> = [&b.logos.default, &b.logos.dark, &b.logos.light]
        .into_iter()
        .flatten()
        .cloned()
        .collect();
    assets.extend(b.style_refs.iter().cloned());
    let mut fonts_used = b.fonts.clone();
    font_ids(&json!(b.text_styles), &mut fonts_used);
    let (missing_assets, missing_fonts) = missing(&core, assets, fonts_used);
    let conn = core.db.lock().unwrap();
    let all = brands(&conn).map_err(|e| e.to_string())?;
    b.name = free_name(
        &b.name,
        &all.iter().map(|b| b.name.as_str()).collect::<Vec<_>>(),
    );
    b.id = String::new();
    Ok(ImportReport {
        item: save_brand(&conn, b)?,
        missing_assets,
        missing_fonts,
        missing_brand: false,
    })
}

#[tauri::command]
pub fn brands_list(app: AppHandle) -> Result<Vec<Brand>, String> {
    brands(&conn_of(&app)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn brand_save(app: AppHandle, brand: Brand) -> Result<Brand, String> {
    save_brand(&conn_of(&app), brand)
}

/// Deletes a brand kit; templates that used it keep working with neutral defaults.
#[tauri::command]
pub fn brand_delete(app: AppHandle, id: String) -> Result<(), String> {
    let conn = conn_of(&app);
    conn.execute("DELETE FROM brands WHERE id = ?1", [&id])
        .map_err(|e| e.to_string())?;
    for mut t in templates(&conn).map_err(|e| e.to_string())? {
        if t.brand_id.as_deref() == Some(id.as_str()) {
            t.brand_id = None;
            put_template(&conn, &t).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn brand_duplicate(app: AppHandle, id: String) -> Result<Brand, String> {
    let conn = conn_of(&app);
    let all = brands(&conn).map_err(|e| e.to_string())?;
    let mut b = all
        .iter()
        .find(|b| b.id == id)
        .cloned()
        .ok_or("no such brand kit")?;
    b.name = free_name(
        &format!("{} copy", b.name),
        &all.iter().map(|b| b.name.as_str()).collect::<Vec<_>>(),
    );
    b.id = String::new();
    save_brand(&conn, b)
}

#[cfg(test)]
mod tests;
