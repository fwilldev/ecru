//! Chat `character` plan steps: create or edit a Character Studio character (fields, phrase, outfits,
//! images). Free; validated here, applied in the open window with the Studio's own description
//! serialiser (`src/characters/step.ts`) and saved through `character_save`.

use serde_json::{Map, Value, json};

use crate::{
    db,
    mcp::{Host, Shared},
};

pub const OP: &str = "character";
pub const OPS: [&str; 7] = [
    "create",
    "update",
    "add_outfit",
    "update_outfit",
    "rename_outfit",
    "remove_outfit",
    "add_images",
];
pub const FIELDS: [&str; 5] = ["general", "face", "hair", "body", "features"];
pub const VIEWS: [&str; 6] = ["face", "body", "three_quarter", "side", "back", "profile"];
pub const SIDES: [&str; 3] = ["front", "side", "back"];
const MAX_TEXT: usize = 2000;
const WAIT: std::time::Duration = std::time::Duration::from_secs(60);

/// The Studio's `outfitName`: no colons (they separate image views), one line.
pub fn outfit_name(s: &str) -> String {
    s.replace(':', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Outfits named in the description (`Outfit <name>: …`) or present as images (`outfit:<name>:<side>`).
pub fn outfits(c: &db::Character) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let named = c.description.lines().filter_map(|l| {
        let (name, _) = l.trim().strip_prefix("Outfit ")?.split_once(':')?;
        Some(name.trim().to_owned())
    });
    let shots = c.images.iter().filter_map(|i| {
        let rest = i.view.strip_prefix("outfit:")?;
        let (name, side) = rest.rsplit_once(':')?;
        SIDES.contains(&side).then(|| name.to_owned())
    });
    for n in named.chain(shots) {
        if !n.is_empty() && !out.contains(&n) {
            out.push(n);
        }
    }
    out
}

fn text<'a>(a: &'a Map<String, Value>, k: &str) -> Option<&'a str> {
    a.get(k).and_then(Value::as_str).map(str::trim)
}

fn check_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name.contains("{{") || name.contains("}}") || name.chars().count() > 100 {
        return Err("use letters, digits, spaces, `-` or `_` for the name (1 to 100)".into());
    }
    Ok(())
}

/// `images`: view (or outfit side) → asset id or `{{step:N}}`; every id must pass `media`.
fn check_images(
    a: &Map<String, Value>,
    keys: &[&str],
    media: &dyn Fn(&str) -> Result<(), String>,
) -> Result<usize, String> {
    let Some(v) = a.get("images") else {
        return Ok(0);
    };
    let m = v.as_object().ok_or("`images` maps a view to an asset id")?;
    for (k, id) in m {
        if !keys.contains(&k.as_str()) {
            return Err(format!("`images.{k}`: use {}", keys.join(", ")));
        }
        let id = id
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| format!("`images.{k}` needs an asset id or {{{{step:N}}}}"))?;
        media(id.trim()).map_err(|e| format!("`images.{k}`: {e}"))?;
    }
    Ok(m.len())
}

fn check_extras(
    a: &Map<String, Value>,
    media: &dyn Fn(&str) -> Result<(), String>,
) -> Result<usize, String> {
    let Some(v) = a.get("extras") else {
        return Ok(0);
    };
    let l = v.as_array().ok_or("`extras` is a list of asset ids")?;
    for id in l {
        let id = id
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or("`extras` holds asset ids or {{step:N}}")?;
        media(id.trim()).map_err(|e| format!("`extras`: {e}"))?;
    }
    Ok(l.len())
}

/// Number of fields and phrase the step sets.
fn check_fields(a: &Map<String, Value>) -> Result<usize, String> {
    let mut n = 0;
    if let Some(v) = a.get("fields") {
        let m = v
            .as_object()
            .ok_or("`fields` is an object (general, face, hair, body, features)")?;
        for (k, v) in m {
            if !FIELDS.contains(&k.as_str()) {
                return Err(format!("`fields.{k}`: use {}", FIELDS.join(", ")));
            }
            let s = v.as_str().ok_or_else(|| format!("`fields.{k}` is text"))?;
            if s.chars().count() > MAX_TEXT {
                return Err(format!("`fields.{k}` is longer than {MAX_TEXT} characters"));
            }
            n += 1;
        }
    }
    if let Some(v) = a.get("phrase") {
        let s = v.as_str().ok_or("`phrase` is text")?;
        if s.chars().count() > 300 {
            return Err("`phrase` is longer than 300 characters".into());
        }
        n += 1;
    }
    Ok(n)
}

/// Validates one `character` step against the saved characters. `media` checks an image input
/// (asset id or `{{step:N}}`).
pub fn check(
    a: &Map<String, Value>,
    characters: &[db::Character],
    media: &dyn Fn(&str) -> Result<(), String>,
) -> Result<(), String> {
    let op = text(a, "character_op").unwrap_or("");
    if !OPS.contains(&op) {
        return Err(format!("needs `character_op`: {}", OPS.join(", ")));
    }
    let name = text(a, "character").unwrap_or("");
    check_name(name).map_err(|e| format!("`character`: {e}"))?;
    let find = |n: &str| {
        characters
            .iter()
            .find(|c| c.name.to_lowercase() == n.to_lowercase())
    };
    if op == "create" {
        if find(name).is_some() {
            return Err(format!(
                "a character named {name} already exists; use `update` or another name"
            ));
        }
        let set = check_fields(a)? + check_images(a, &VIEWS, media)? + check_extras(a, media)?;
        if set == 0 {
            return Err("create needs `fields` (at least general) or `images`".into());
        }
        return Ok(());
    }
    let ch = find(name).ok_or_else(|| format!("unknown character {name}; see list_characters"))?;
    let have = outfits(ch);
    let outfit = || -> Result<String, String> {
        let o = outfit_name(text(a, "outfit").unwrap_or(""));
        if o.is_empty() {
            return Err("needs the `outfit` name".into());
        }
        Ok(o)
    };
    let existing = |o: &str| have.iter().find(|h| h.to_lowercase() == o.to_lowercase());
    let prompt_len = |a: &Map<String, Value>| -> Result<usize, String> {
        match a.get("outfit_prompt") {
            None => Ok(0),
            Some(v) => {
                let s = v.as_str().ok_or("`outfit_prompt` is text")?;
                if s.chars().count() > MAX_TEXT {
                    return Err(format!(
                        "`outfit_prompt` is longer than {MAX_TEXT} characters"
                    ));
                }
                Ok(usize::from(!s.trim().is_empty()))
            }
        }
    };
    match op {
        "update" => {
            let mut set = check_fields(a)?;
            if let Some(r) = text(a, "rename").filter(|r| *r != ch.name) {
                check_name(r).map_err(|e| format!("`rename`: {e}"))?;
                if find(r).is_some_and(|o| o.id != ch.id) {
                    return Err(format!("a character named {r} already exists"));
                }
                set += 1;
            }
            if set == 0 {
                return Err("update needs `fields`, `phrase` or `rename`".into());
            }
        }
        "add_outfit" => {
            let o = outfit()?;
            if let Some(h) = existing(&o) {
                return Err(format!(
                    "{} already has an outfit {h}; use `update_outfit`",
                    ch.name
                ));
            }
            if prompt_len(a)? + check_images(a, &SIDES, media)? == 0 {
                return Err(
                    "add_outfit needs `outfit_prompt` or `images` (front, side, back)".into(),
                );
            }
        }
        "update_outfit" => {
            let o = outfit()?;
            existing(&o).ok_or_else(|| unknown_outfit(ch, &o, &have))?;
            if prompt_len(a)? + check_images(a, &SIDES, media)? == 0 {
                return Err(
                    "update_outfit needs `outfit_prompt` or `images` (front, side, back)".into(),
                );
            }
        }
        "rename_outfit" => {
            let o = outfit()?;
            let h = existing(&o).ok_or_else(|| unknown_outfit(ch, &o, &have))?;
            let to = outfit_name(text(a, "rename").unwrap_or(""));
            if to.is_empty() {
                return Err("rename_outfit needs the new name in `rename`".into());
            }
            if let Some(c) = existing(&to).filter(|c| *c != h) {
                return Err(format!("{} already has an outfit {c}", ch.name));
            }
        }
        "remove_outfit" => {
            let o = outfit()?;
            existing(&o).ok_or_else(|| unknown_outfit(ch, &o, &have))?;
        }
        _ => {
            if check_images(a, &VIEWS, media)? + check_extras(a, media)? == 0 {
                return Err("add_images needs `images` (a view) or `extras`".into());
            }
        }
    }
    Ok(())
}

fn unknown_outfit(ch: &db::Character, o: &str, have: &[String]) -> String {
    if have.is_empty() {
        format!(
            "{} has no outfit {o} (no outfits yet; use `add_outfit`)",
            ch.name
        )
    } else {
        format!(
            "{} has no outfit {o}; outfits: {}",
            ch.name,
            have.join(", ")
        )
    }
}

/// An image input from the library: unknown ids pass (the router checks them on save), known ones
/// must be images.
pub fn library_image(core: &crate::Core, id: &str) -> Result<(), String> {
    match core
        .library
        .asset(id)
        .and_then(|a| a["mime"].as_str().map(str::to_owned))
    {
        Some(m) if !m.starts_with("image/") => Err(format!("asset {id} is not an image ({m})")),
        _ => Ok(()),
    }
}

/// Applies the step in the open window (the Studio's serialiser and save path); returns the
/// character's id.
pub async fn run(
    host: &Host,
    shared: &Shared,
    args: &Map<String, Value>,
) -> Result<String, String> {
    let out = host.bridge(shared, OP, json!(args), WAIT).await?;
    out["id"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "the window returned no character".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ecru() -> db::Character {
        db::Character {
            id: "c1".into(),
            name: "Ecru".into(),
            ref_name: "Ecru".into(),
            description: "General: adult woman\nOutfit Casual: jeans and a white t-shirt".into(),
            images: vec![
                db::CharacterImage {
                    view: "face".into(),
                    asset_id: "f1".into(),
                },
                db::CharacterImage {
                    view: "outfit:Gala:front".into(),
                    asset_id: "g1".into(),
                },
            ],
            updated_at: String::new(),
        }
    }

    fn step(v: Value) -> Map<String, Value> {
        v.as_object().cloned().unwrap()
    }

    fn no_video(id: &str) -> Result<(), String> {
        if id == "v1" {
            Err("asset v1 is not an image (video/mp4)".into())
        } else {
            Ok(())
        }
    }

    fn err(v: Value) -> String {
        check(&step(v), &[ecru()], &no_video).unwrap_err()
    }

    #[test]
    fn outfits_come_from_description_and_images() {
        assert_eq!(outfits(&ecru()), ["Casual", "Gala"]);
        assert_eq!(outfit_name("  Hand:werk  x "), "Hand werk x");
    }

    #[test]
    fn accepts_every_op() {
        for v in [
            json!({ "character_op": "create", "character": "Mara", "fields": { "general": "adult man" }, "images": { "face": "a1" } }),
            json!({ "character_op": "update", "character": "ecru", "fields": { "hair": "short red hair" }, "phrase": "Ecru, red hair" }),
            json!({ "character_op": "update", "character": "Ecru", "rename": "Ecru Two" }),
            json!({ "character_op": "add_outfit", "character": "Ecru", "outfit": "Handwerk", "outfit_prompt": "blue overalls", "images": { "front": "{{step:1}}", "back": "a2" } }),
            json!({ "character_op": "update_outfit", "character": "Ecru", "outfit": "gala", "images": { "side": "a3" } }),
            json!({ "character_op": "rename_outfit", "character": "Ecru", "outfit": "Casual", "rename": "Weekend" }),
            json!({ "character_op": "remove_outfit", "character": "Ecru", "outfit": "Gala" }),
            json!({ "character_op": "add_images", "character": "Ecru", "images": { "profile": "a4" }, "extras": ["a5"] }),
        ] {
            check(&step(v.clone()), &[ecru()], &no_video).unwrap_or_else(|e| panic!("{v}: {e}"));
        }
    }

    #[test]
    fn errors_name_the_problem() {
        assert!(err(json!({ "character": "Ecru" })).contains("character_op"));
        assert!(
            err(json!({ "character_op": "update", "character": "Nobody", "phrase": "x" }))
                .contains("unknown character Nobody")
        );
        assert!(err(json!({ "character_op": "create", "character": "ECRU", "fields": { "general": "x" } }))
            .contains("already exists"));
        assert!(err(json!({ "character_op": "update_outfit", "character": "Ecru", "outfit": "Beach", "outfit_prompt": "x" }))
            .contains("outfits: Casual, Gala"));
        assert!(err(json!({ "character_op": "add_outfit", "character": "Ecru", "outfit": "casual", "outfit_prompt": "x" }))
            .contains("update_outfit"));
        assert!(err(json!({ "character_op": "rename_outfit", "character": "Ecru", "outfit": "Casual", "rename": "Gala" }))
            .contains("already has an outfit Gala"));
        assert!(err(json!({ "character_op": "add_outfit", "character": "Ecru", "outfit": "X", "images": { "front": "v1" } }))
            .contains("not an image"));
        assert!(err(json!({ "character_op": "add_outfit", "character": "Ecru", "outfit": "X", "images": { "face": "a1" } }))
            .contains("front, side, back"));
        assert!(
            err(
                json!({ "character_op": "update", "character": "Ecru", "fields": { "eyes": "x" } })
            )
            .contains("fields.eyes")
        );
        assert!(err(json!({ "character_op": "update", "character": "Ecru" })).contains("needs"));
        assert!(err(json!({ "character_op": "create", "character": "{{x}}" })).contains("name"));
    }
}
