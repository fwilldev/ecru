//! Ecru Meta Data Updater: model notes (picks, descriptions, content-filter levels) refresh from the
//! public `ecru-meta` repo (`config/meta.json`) without an app release. Files are minisign-signed with
//! the updater key and validated strictly; anything unsigned, invalid or not newer is ignored and the
//! current data stays. Checks run once on start, then at most every 24 h, plus "Check now" in Settings.

use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, UNIX_EPOCH},
};

use base64::Engine;
use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

const BUNDLED: &str = include_str!("../../src/data/model-notes.json");
const META: &str = include_str!("../../config/meta.json");
const SCHEMA: u64 = 1;
const MAX_BYTES: usize = 1024 * 1024;
const MAX_NOTES: usize = 5000;
const MAX_NAME: usize = 120;
const MAX_TEXT: usize = 400;
const EVERY: Duration = Duration::from_secs(24 * 60 * 60);
const TIMEOUT: Duration = Duration::from_secs(10);

static STARTED: AtomicBool = AtomicBool::new(false);
static LOGGED: AtomicBool = AtomicBool::new(false);

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Media,
    Text,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Content {
    Strict,
    Mixed,
    Open,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
#[allow(dead_code)]
struct Family {
    kind: Kind,
    prefix: String,
    content: Content,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
#[allow(dead_code)]
struct Note {
    kind: Kind,
    name: String,
    maker: Option<String>,
    recommended: Option<bool>,
    text: Option<String>,
    content: Option<Content>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
#[allow(dead_code)]
struct NotesFile {
    schema: u64,
    version: u64,
    updated: String,
    #[serde(default)]
    families: Vec<Family>,
    notes: Vec<Note>,
}

/// A file the app may use: its version, its date and the parsed JSON for the frontend.
#[derive(Debug)]
struct Valid {
    version: u64,
    updated: String,
    json: Value,
}

/// The `ecru-meta` repo page (Settings link).
pub fn repo() -> String {
    meta("repo")
}

fn meta(key: &str) -> String {
    serde_json::from_str::<Value>(META).unwrap_or_default()[key]
        .as_str()
        .unwrap_or_default()
        .to_owned()
}

/// "claude", "nano banana": lowercase words of letters and digits, one space apart.
fn is_prefix(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= MAX_NAME
        && s.split(' ').all(|w| {
            !w.is_empty()
                && w.chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        })
}

fn is_date(s: &str) -> bool {
    s.len() == 10
        && s.char_indices().all(|(i, c)| match i {
            4 | 7 => c == '-',
            _ => c.is_ascii_digit(),
        })
}

/// Strict check of a notes file; one bad field rejects the whole file.
fn parse(text: &str) -> Result<Valid, String> {
    if text.len() > MAX_BYTES {
        return Err("larger than 1 MB".into());
    }
    let json: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    // A newer schema may carry fields this app does not know; skip it before the strict parse.
    let schema = json["schema"].as_u64().ok_or("no schema")?;
    if schema > SCHEMA {
        return Err(format!("unknown schema {schema}"));
    }
    let file: NotesFile = serde_json::from_value(json.clone()).map_err(|e| e.to_string())?;
    if !is_date(&file.updated) {
        return Err("updated is not YYYY-MM-DD".into());
    }
    if file.notes.len() > MAX_NOTES {
        return Err("too many notes".into());
    }
    if let Some(f) = file.families.iter().find(|f| !is_prefix(&f.prefix)) {
        return Err(format!("bad family prefix {:?}", f.prefix));
    }
    for n in &file.notes {
        let name_ok = |s: &str| !s.trim().is_empty() && s.chars().count() <= MAX_NAME;
        if !name_ok(&n.name) || n.maker.as_deref().is_some_and(|m| !name_ok(m)) {
            return Err(format!("bad name or maker in {:?}", n.name));
        }
        if n.text
            .as_deref()
            .is_some_and(|t| t.chars().count() > MAX_TEXT)
        {
            return Err(format!("text of {:?} is longer than {MAX_TEXT}", n.name));
        }
    }
    Ok(Valid {
        version: file.version,
        updated: file.updated,
        json,
    })
}

/// `data` signed by the minisign key `pubkey`; key and signature come base64-wrapped like the
/// updater's (`tauri.conf.json`, `tauri signer sign`).
fn verify(data: &[u8], sig: &str, pubkey: &str) -> Result<(), String> {
    let b64 = |s: &str| {
        base64::engine::general_purpose::STANDARD
            .decode(s.trim())
            .ok()
            .and_then(|b| String::from_utf8(b).ok())
            .ok_or_else(|| "not base64".to_owned())
    };
    let key = minisign_verify::PublicKey::decode(&b64(pubkey)?).map_err(|e| e.to_string())?;
    let sig = minisign_verify::Signature::decode(&b64(sig)?).map_err(|e| e.to_string())?;
    key.verify(data, &sig, false).map_err(|e| e.to_string())
}

/// A signed, valid file newer than `current`; Ok(None) when it is valid but not newer.
fn accept(text: &str, sig: &str, pubkey: &str, current: u64) -> Result<Option<Valid>, String> {
    verify(text.as_bytes(), sig, pubkey)?;
    let v = parse(text)?;
    Ok((v.version > current).then_some(v))
}

fn log_once(what: &str) {
    if !LOGGED.swap(true, Ordering::Relaxed) {
        log::warn!("model notes ignored: {what}");
    }
}

struct Paths {
    json: PathBuf,
    sig: PathBuf,
    marker: PathBuf,
}

impl Paths {
    fn in_dir(dir: &Path) -> Self {
        Self {
            json: dir.join("model-notes.json"),
            sig: dir.join("model-notes.json.sig"),
            marker: dir.join("model-notes.checked"),
        }
    }
}

fn paths(app: &AppHandle) -> Option<Paths> {
    app.path().app_data_dir().ok().map(|d| Paths::in_dir(&d))
}

fn pubkey(app: &AppHandle) -> String {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u["pubkey"].as_str())
        .unwrap_or_default()
        .to_owned()
}

fn bundled() -> Valid {
    parse(BUNDLED).expect("bundled model-notes.json is valid")
}

/// The newest usable file: the cache when it is still signed, valid and newer than the bundle.
fn current(paths: Option<&Paths>, pubkey: &str) -> (Valid, bool) {
    let bundled = bundled();
    let cached = paths.and_then(|p| {
        let text = std::fs::read_to_string(&p.json).ok()?;
        let sig = std::fs::read_to_string(&p.sig).ok()?;
        accept(&text, &sig, pubkey, bundled.version)
            .inspect_err(|e| log_once(&format!("cache: {e}")))
            .ok()
            .flatten()
    });
    match cached {
        Some(c) => (c, true),
        None => (bundled, false),
    }
}

fn checked_ms(marker: &Path) -> Option<u64> {
    let t = std::fs::metadata(marker).and_then(|m| m.modified()).ok()?;
    t.duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}

fn state(app: &AppHandle) -> Value {
    let p = paths(app);
    let (v, updated) = current(p.as_ref(), &pubkey(app));
    json!({
        "source": if updated { "updated" } else { "builtin" },
        "version": v.version,
        "updated": v.updated,
        "checkedAt": p.as_ref().and_then(|p| checked_ms(&p.marker)),
        "repo": repo(),
        "notes": v.json,
    })
}

async fn fetch(client: &reqwest::Client, url: &str) -> Option<String> {
    let res = client.get(url).send().await.ok()?.error_for_status().ok()?;
    let text = res.text().await.ok()?;
    (text.len() <= MAX_BYTES).then_some(text)
}

/// One check against the repo; true when a newer file was stored. Offline, 404 or a timeout stay silent.
async fn check(app: &AppHandle) -> bool {
    let Some(p) = paths(app) else { return false };
    if let Some(dir) = p.json.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(&p.marker, "");
    let Ok(client) = reqwest::Client::builder().timeout(TIMEOUT).build() else {
        return false;
    };
    let url = meta("notes");
    let Some(text) = fetch(&client, &url).await else {
        return false;
    };
    let Some(sig) = fetch(&client, &format!("{url}.sig")).await else {
        log_once("no signature");
        return false;
    };
    let key = pubkey(app);
    let (now, _) = current(Some(&p), &key);
    match accept(&text, &sig, &key, now.version) {
        Ok(Some(_)) => {
            let stored =
                std::fs::write(&p.json, &text).is_ok() && std::fs::write(&p.sig, &sig).is_ok();
            if stored {
                let _ = app.emit("model-notes", state(app));
            }
            stored
        }
        Ok(None) => false,
        Err(e) => {
            log_once(&e);
            false
        }
    }
}

/// The model notes in use and where they come from; the first call starts the background checks.
#[tauri::command]
pub fn model_notes(app: AppHandle) -> Value {
    if !STARTED.swap(true, Ordering::Relaxed) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                check(&app).await;
                tokio::time::sleep(EVERY).await;
            }
        });
    }
    state(&app)
}

/// "Check now" in Settings: `newer` tells whether this check found a newer file.
#[tauri::command]
pub async fn model_notes_check(app: AppHandle) -> Value {
    let newer = check(&app).await;
    json!({ "newer": newer, "state": state(&app) })
}

#[cfg(test)]
mod tests {
    use super::*;

    const FX: &str = include_str!("../tests/fixtures/model-notes/model-notes.json");
    const FX_SIG: &str = include_str!("../tests/fixtures/model-notes/model-notes.json.sig");
    const FX_PUB: &str = include_str!("../tests/fixtures/model-notes/test.pub");

    fn file(note: Value) -> String {
        json!({"schema": 1, "version": 4, "updated": "2026-12-16", "families": [], "notes": [note]})
            .to_string()
    }
    fn note() -> Value {
        json!({"kind": "media", "name": "Seedream 5.5", "text": "A note.", "content": "open"})
    }

    #[test]
    fn bundled_file_is_valid() {
        assert!(bundled().version >= 1);
    }

    #[test]
    fn validation_accepts_known_fields_only() {
        assert!(parse(&file(note())).is_ok());
        let mut n = note();
        n["extra"] = json!(1);
        assert!(parse(&file(n)).is_err());
        for (k, v) in [
            ("kind", json!("audio")),
            ("content", json!("explicit")),
            ("text", json!("x".repeat(401))),
            ("name", json!("x".repeat(121))),
            ("name", json!(" ")),
            ("maker", json!("x".repeat(121))),
            ("recommended", json!("yes")),
        ] {
            let mut n = note();
            n[k] = v;
            assert!(parse(&file(n)).is_err(), "{k}");
        }
        let mut n = note();
        n["text"] = json!("x".repeat(400));
        assert!(parse(&file(n)).is_ok());
    }

    #[test]
    fn validation_checks_the_file() {
        let base = || serde_json::from_str::<Value>(&file(note())).unwrap();
        let bad = |f: &dyn Fn(&mut Value)| {
            let mut v = base();
            f(&mut v);
            parse(&v.to_string()).is_err()
        };
        assert!(bad(&|v| v["schema"] = json!(2)));
        assert!(bad(&|v| {
            v.as_object_mut().unwrap().remove("schema");
        }));
        assert!(bad(&|v| v["top"] = json!(true)));
        assert!(bad(&|v| v["updated"] = json!("15.12.2026")));
        assert!(bad(&|v| v["notes"] = json!(vec![note(); MAX_NOTES + 1])));
        for p in ["Claude", "gpt-5", "", "two  spaces", " lead"] {
            assert!(
                bad(&|v| v["families"] =
                    json!([{"kind": "text", "prefix": p, "content": "strict"}])),
                "{p}"
            );
        }
        assert!(!bad(
            &|v| v["families"] =
                json!([{"kind": "text", "prefix": "nano banana 3", "content": "mixed"}])
        ));
        let big = format!("{}{}", file(note()), " ".repeat(MAX_BYTES));
        assert!(parse(&big).is_err());
    }

    #[test]
    fn signature_accept_and_reject() {
        assert!(verify(FX.as_bytes(), FX_SIG, FX_PUB).is_ok());
        let tampered = FX.replace("999999", "999998");
        assert!(verify(tampered.as_bytes(), FX_SIG, FX_PUB).is_err());
        let real: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let other = real["plugins"]["updater"]["pubkey"].as_str().unwrap();
        assert!(verify(FX.as_bytes(), FX_SIG, other).is_err());
        assert!(verify(FX.as_bytes(), "", FX_PUB).is_err());
        assert!(verify(FX.as_bytes(), "garbage", FX_PUB).is_err());
    }

    #[test]
    fn only_newer_versions_are_taken() {
        assert_eq!(
            accept(FX, FX_SIG, FX_PUB, 3).unwrap().unwrap().version,
            999999
        );
        assert!(accept(FX, FX_SIG, FX_PUB, 999999).unwrap().is_none());
        assert!(accept(FX, FX_SIG, FX_PUB, 1_000_000).unwrap().is_none());
        assert!(accept(FX, "", FX_PUB, 3).is_err());
    }

    #[test]
    fn cache_wins_only_when_signed_and_newer() {
        let dir = tempfile::tempdir().unwrap();
        let p = Paths::in_dir(dir.path());
        let (v, cached) = current(Some(&p), FX_PUB);
        assert!(!cached, "no cache → bundled");
        assert_eq!(v.version, bundled().version);

        std::fs::write(&p.json, FX).unwrap();
        std::fs::write(&p.sig, FX_SIG).unwrap();
        let (v, cached) = current(Some(&p), FX_PUB);
        assert!(cached);
        assert_eq!(v.version, 999999);
        assert_eq!(v.json["notes"][0]["name"], "Fixture Model 1");

        std::fs::write(&p.json, FX.replace("Fixture", "Evil")).unwrap();
        let (v, cached) = current(Some(&p), FX_PUB);
        assert!(!cached, "bad signature → bundled");
        assert_eq!(v.version, bundled().version);

        std::fs::write(&p.json, "{not json").unwrap();
        assert!(!current(Some(&p), FX_PUB).1);
        assert!(!current(None, FX_PUB).1);
    }
}
