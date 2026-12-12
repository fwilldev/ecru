//! Font registry for local edits and templates: the app's, system and bundled (OFL) fonts from
//! `src/data/fonts.json` (the renderer reads the same file) plus fonts the user imported (TTF, OTF,
//! WOFF, WOFF2 in `fonts/` below the app data dir, listed in the `fonts` table). The window loads a
//! user font from the bytes `font_bytes` returns (`new FontFace`), so the CSP stays as it is.

use std::sync::LazyLock;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::Core;

/// Prefix of imported fonts' ids.
pub const USER: &str = "user-";
pub const FALLBACK: &str = "archivo";
const MAX_BYTES: usize = 20 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FontInfo {
    pub id: String,
    pub label: String,
    /// CSS family the renderer draws with.
    pub family: String,
    #[serde(default)]
    pub fallback: String,
    /// `app`, `system`, `bundled` or `user`.
    pub kind: String,
    /// A user font whose file is gone: drawn with Archivo, and the step says so.
    #[serde(default)]
    pub missing: bool,
    /// Files of a font from the online catalog (one per subset and weight); empty: one file.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub faces: Vec<Face>,
    /// `fontsource:<id>` for a font installed from the online catalog.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub source: String,
}

/// One file of a user font as `new FontFace` takes it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Face {
    #[serde(default, skip_serializing)]
    pub file: String,
    /// `400` or a range `100 900`.
    pub weight: String,
    pub style: String,
    /// CSS `unicode-range`; empty: all.
    #[serde(default)]
    pub range: String,
}

static BUILTIN: LazyLock<Vec<FontInfo>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../src/data/fonts.json")).expect("fonts.json parses")
});

pub fn builtin() -> &'static [FontInfo] {
    &BUILTIN
}

/// Built-in fonts plus the user's, in that order.
pub fn all(conn: &Connection, data: &std::path::Path) -> rusqlite::Result<Vec<FontInfo>> {
    let mut out = builtin().to_vec();
    let mut st = conn.prepare(
        "SELECT id, family, file, faces, source FROM fonts ORDER BY family COLLATE NOCASE",
    )?;
    let rows = st.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
        ))
    })?;
    for row in rows {
        let (id, label, file, faces, source) = row?;
        let faces: Vec<Face> = serde_json::from_str(&faces).unwrap_or_default();
        let dir = data.join("fonts");
        let missing = if faces.is_empty() {
            !dir.join(&file).is_file()
        } else {
            faces.iter().any(|f| !dir.join(&f.file).is_file())
        };
        out.push(FontInfo {
            family: format!("ecru-{id}"),
            fallback: "\"Archivo Variable\", sans-serif".into(),
            kind: "user".into(),
            missing,
            id,
            label,
            faces,
            source,
        });
    }
    Ok(out)
}

/// A font id as local edits take it: a built-in id, or a user font's id (it may be missing; the
/// renderer then falls back to Archivo with a warning).
pub fn valid_id(id: &str) -> bool {
    builtin().iter().any(|f| f.id == id)
        || id.strip_prefix(USER).is_some_and(|r| {
            !r.is_empty() && r.len() <= 40 && r.chars().all(|c| c.is_ascii_alphanumeric())
        })
}

const WEIGHTS: [(&str, u32); 14] = [
    ("thin", 100),
    ("hairline", 100),
    ("extralight", 200),
    ("ultralight", 200),
    ("light", 300),
    ("regular", 400),
    ("normal", 400),
    ("book", 400),
    ("medium", 500),
    ("semibold", 600),
    ("bold", 700),
    ("extrabold", 800),
    ("black", 900),
    ("heavy", 900),
];
const NOISE: [&str; 3] = ["italic", "variable", "font"];

pub(crate) fn norm(s: &str) -> String {
    s.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

pub(crate) fn distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut prev = row[0];
        row[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let cur = row[j + 1];
            row[j + 1] = (prev + usize::from(ca != *cb)).min(row[j] + 1).min(cur + 1);
            prev = cur;
        }
    }
    row[b.len()]
}

/// A loose font name ("Frauncet", "fraunces bold", "Playfair-Display") → font id and the weight the
/// name implies. Case, spaces, dashes and small typos are forgiven.
pub fn lookup(fonts: &[FontInfo], query: &str) -> Option<(String, Option<u32>)> {
    let mut weight = None;
    let mut rest = Vec::new();
    for w in query
        .split(|c: char| c.is_whitespace() || c == '-' || c == '_' || c == ',')
        .filter(|w| !w.is_empty())
    {
        let n = norm(w);
        // "semi bold" and "extra bold" come as two words.
        if let Some(last) = rest
            .last()
            .filter(|l: &&String| ["semi", "extra", "ultra"].contains(&l.as_str()))
            && let Some((_, v)) = WEIGHTS.iter().find(|(k, _)| *k == format!("{last}{n}"))
        {
            rest.pop();
            weight = Some(*v);
            continue;
        }
        match WEIGHTS.iter().find(|(k, _)| *k == n) {
            Some((_, v)) => weight = Some(*v),
            None if n.chars().all(|c| c.is_ascii_digit()) && !n.is_empty() => {
                weight = n.parse().ok().filter(|w| (100..=900).contains(w));
            }
            None if NOISE.contains(&n.as_str()) => {}
            None => rest.push(n),
        }
    }
    let key = rest.concat();
    if key.is_empty() {
        return None;
    }
    let names = |f: &FontInfo| [norm(&f.id), norm(&f.label), norm(&f.family)];
    if let Some(f) = fonts.iter().find(|f| names(f).contains(&key)) {
        return Some((f.id.clone(), weight));
    }
    let prefixed: Vec<&FontInfo> = fonts
        .iter()
        .filter(|f| key.len() >= 4 && names(f).iter().any(|n| n.starts_with(&key)))
        .collect();
    if let [f] = prefixed[..] {
        return Some((f.id.clone(), weight));
    }
    let limit = (key.len() / 4).max(1);
    fonts
        .iter()
        .filter_map(|f| {
            let d = names(f).iter().map(|n| distance(&key, n)).min()?;
            (d <= limit).then_some((d, f))
        })
        .min_by_key(|(d, _)| *d)
        .map(|(_, f)| (f.id.clone(), weight))
}

/// The font of a text op (or text style) resolved to an id; a loose name's weight fills `weight`
/// when the op has none. Errors name the font and point to `list_fonts`.
pub fn canonicalize(
    o: &mut serde_json::Map<String, serde_json::Value>,
    fonts: &[FontInfo],
) -> Result<(), String> {
    let Some(name) = o.get("font").and_then(|v| v.as_str()).map(str::to_owned) else {
        return Ok(());
    };
    if valid_id(&name) && (fonts.iter().any(|f| f.id == name) || name.starts_with(USER)) {
        return Ok(());
    }
    let (id, weight) =
        lookup(fonts, &name).ok_or_else(|| format!("unknown font `{name}`; see list_fonts"))?;
    o.insert("font".into(), id.into());
    if let Some(w) = weight
        && !o.contains_key("weight")
    {
        o.insert("weight".into(), w.into());
    }
    Ok(())
}

fn font_kind(bytes: &[u8]) -> Option<&'static str> {
    match bytes.get(..4)? {
        [0, 1, 0, 0] | b"true" => Some("ttf"),
        b"OTTO" => Some("otf"),
        b"wOFF" => Some("woff"),
        b"wOF2" => Some("woff2"),
        _ => None,
    }
}

/// Family name from a file name: `Brand-Sans_Bold.ttf` → `Brand Sans Bold`.
pub fn family_of(file_name: &str) -> String {
    let stem = std::path::Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Font");
    let words: Vec<&str> = stem
        .split(|c: char| c == '-' || c == '_' || c.is_whitespace())
        .filter(|w| !w.is_empty())
        .collect();
    let name: String = words.join(" ").chars().take(60).collect();
    if name.is_empty() { "Font".into() } else { name }
}

fn data_of(app: &AppHandle) -> std::path::PathBuf {
    app.state::<Core>().data.clone()
}

#[tauri::command]
pub fn fonts_list(app: AppHandle) -> Result<Vec<FontInfo>, String> {
    let core = app.state::<Core>();
    all(&core.db.lock().unwrap(), &core.data).map_err(|e| e.to_string())
}

/// Imports a font file (raw body, name in `x-file-name`); the family comes from the file name.
#[tauri::command]
pub fn font_import(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<FontInfo, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the font file".into());
    };
    if bytes.len() > MAX_BYTES {
        return Err(format!("the font is larger than {} MB", MAX_BYTES >> 20));
    }
    let ext = font_kind(bytes).ok_or("not a font file (TTF, OTF, WOFF or WOFF2)")?;
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(crate::library::decode)
        .unwrap_or_default();
    let id = format!("{USER}{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
    let file = format!("{id}.{ext}");
    let dir = data_of(&app).join("fonts");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(&file), bytes).map_err(|e| e.to_string())?;
    let core = app.state::<Core>();
    let conn = core.db.lock().unwrap();
    conn.execute(
        "INSERT INTO fonts (id, family, file, added_at) VALUES (?1, ?2, ?3, ?4)",
        params![id, family_of(&name), file, crate::templates::now_ms()],
    )
    .map_err(|e| e.to_string())?;
    all(&conn, &core.data)
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|f| f.id == id)
        .ok_or_else(|| "the font was not saved".into())
}

/// Removes a user font and its file; templates that use it fall back to Archivo with a warning.
#[tauri::command]
pub fn font_remove(app: AppHandle, id: String) -> Result<(), String> {
    let core = app.state::<Core>();
    let conn = core.db.lock().unwrap();
    let row: Option<(String, String)> = conn
        .query_row("SELECT file, faces FROM fonts WHERE id = ?1", [&id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .ok();
    let (file, faces) = row.ok_or_else(|| format!("no font `{id}`"))?;
    conn.execute("DELETE FROM fonts WHERE id = ?1", [&id])
        .map_err(|e| e.to_string())?;
    let faces: Vec<Face> = serde_json::from_str(&faces).unwrap_or_default();
    for f in std::iter::once(file).chain(faces.into_iter().map(|f| f.file)) {
        let _ = std::fs::remove_file(core.data.join("fonts").join(f));
    }
    Ok(())
}

/// The bytes of a user font (or of one of its faces) for `new FontFace(family, bytes)`.
#[tauri::command]
pub fn font_bytes(
    app: AppHandle,
    id: String,
    face: Option<usize>,
) -> Result<tauri::ipc::Response, String> {
    let core = app.state::<Core>();
    let (file, faces): (String, String) = core
        .db
        .lock()
        .unwrap()
        .query_row("SELECT file, faces FROM fonts WHERE id = ?1", [&id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .map_err(|_| format!("no font `{id}`"))?;
    let file = match face {
        Some(i) => serde_json::from_str::<Vec<Face>>(&faces)
            .unwrap_or_default()
            .get(i)
            .map(|f| f.file.clone())
            .ok_or_else(|| format!("font `{id}` has no face {i}"))?,
        None => file,
    };
    let bytes = std::fs::read(core.data.join("fonts").join(file))
        .map_err(|_| format!("the file of font `{id}` is missing"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(id: &str, label: &str) -> FontInfo {
        FontInfo {
            id: id.into(),
            label: label.into(),
            family: format!("ecru-{id}"),
            fallback: String::new(),
            kind: "user".into(),
            missing: false,
            faces: Vec::new(),
            source: String::new(),
        }
    }

    #[test]
    fn registry_has_the_old_ids_and_the_bundled_fonts() {
        for id in [
            "archivo",
            "jetbrains-mono",
            "helvetica",
            "georgia",
            "times",
            "impact",
            "fraunces",
            "inter",
            "playfair-display",
            "bebas-neue",
            "montserrat",
            "poppins",
            "oswald",
            "dm-serif-display",
            "space-grotesk",
            "caveat",
            "anton",
            "lora",
        ] {
            assert!(valid_id(id), "{id}");
        }
        assert!(valid_id("user-abc123"));
        assert!(!valid_id("comic"));
        assert!(!valid_id("user-../x"));
    }

    #[test]
    fn font_lookup_forgives_case_spaces_and_typos() {
        let mut fonts = builtin().to_vec();
        fonts.push(user("user-1a2b", "Brand Sans"));
        let l = |q: &str| lookup(&fonts, q);
        assert_eq!(l("Fraunces"), Some(("fraunces".into(), None)));
        assert_eq!(l("Frauncet"), Some(("fraunces".into(), None)));
        assert_eq!(l("fraunces bold"), Some(("fraunces".into(), Some(700))));
        assert_eq!(
            l("Playfair-Display"),
            Some(("playfair-display".into(), None))
        );
        assert_eq!(
            l("playfairdisplay"),
            Some(("playfair-display".into(), None))
        );
        assert_eq!(l("Bebas"), Some(("bebas-neue".into(), None)));
        assert_eq!(l("Bebas Neue"), Some(("bebas-neue".into(), None)));
        assert_eq!(
            l("montserat semi bold"),
            Some(("montserrat".into(), Some(600)))
        );
        assert_eq!(l("Poppins 800"), Some(("poppins".into(), Some(800))));
        assert_eq!(l("brand sans"), Some(("user-1a2b".into(), None)));
        assert_eq!(l("JetBrains Mono"), Some(("jetbrains-mono".into(), None)));
        assert_eq!(l("Comic Sans"), None);
        assert_eq!(l("bold"), None);
    }

    #[test]
    fn canonicalize_rewrites_loose_names() {
        let fonts = builtin().to_vec();
        let mut o = serde_json::json!({ "op": "text", "font": "fraunces Bold" })
            .as_object()
            .cloned()
            .unwrap();
        canonicalize(&mut o, &fonts).unwrap();
        assert_eq!(o["font"], "fraunces");
        assert_eq!(o["weight"], 700);
        let mut o = serde_json::json!({ "font": "Inter Light", "weight": 500 })
            .as_object()
            .cloned()
            .unwrap();
        canonicalize(&mut o, &fonts).unwrap();
        assert_eq!(
            (o["font"].as_str(), o["weight"].as_u64()),
            (Some("inter"), Some(500))
        );
        let mut o = serde_json::json!({ "font": "wingdings" })
            .as_object()
            .cloned()
            .unwrap();
        assert!(
            canonicalize(&mut o, &fonts)
                .unwrap_err()
                .contains("list_fonts")
        );
    }

    #[test]
    fn font_files_and_names() {
        assert_eq!(font_kind(b"wOF2...."), Some("woff2"));
        assert_eq!(font_kind(&[0, 1, 0, 0, 9]), Some("ttf"));
        assert_eq!(font_kind(b"OTTO"), Some("otf"));
        assert_eq!(font_kind(b"<svg"), None);
        assert_eq!(family_of("Brand-Sans_Bold.ttf"), "Brand Sans Bold");
        assert_eq!(family_of(""), "Font");
    }
}
