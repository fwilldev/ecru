//! LoRA training at providers that declare trainers in `training.yaml` (no provider code here).
//!
//! ```text
//! training_start ── zip (images + .txt captions) ──> uploading ── POST dataset.upload.url (key)
//!                                                       │         PUT upload_url (signed, no key)
//!                                                       ▼
//!                                                    queued ── POST submit.url (key) → request id, status/result URLs
//!                                                       ▼
//!                                                    running ── GET status.url every poll_secs (key)
//!                                                       ▼
//!                                                  downloading ── GET result.url (key) → lora_url; GET it (no key)
//!                                                       ▼
//!                                                   succeeded → LoRA library entry (local file + link, character)
//! failed / cancelled from any non-final state; `training-event` carries the row on every change.
//! ```
//! A run is paid: it starts only when the frontend sends back exactly the estimate it showed.

use std::{
    collections::HashMap,
    io::{Cursor, Read, Seek, Write},
    path::PathBuf,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use crate::{Core, catalog, db, jobs::router, library::encode, loras};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Uploading,
    Queued,
    Running,
    Downloading,
    Succeeded,
    Failed,
    Cancelled,
}

impl State {
    pub fn parse(s: &str) -> Option<State> {
        serde_json::from_value(Value::String(s.to_owned())).ok()
    }

    pub fn as_str(self) -> &'static str {
        match self {
            State::Uploading => "uploading",
            State::Queued => "queued",
            State::Running => "running",
            State::Downloading => "downloading",
            State::Succeeded => "succeeded",
            State::Failed => "failed",
            State::Cancelled => "cancelled",
        }
    }

    pub fn finished(self) -> bool {
        matches!(self, State::Succeeded | State::Failed | State::Cancelled)
    }

    /// The allowed transitions; anything else is a bug or a late event for a finished run.
    pub fn can_go(self, to: State) -> bool {
        use State::*;
        match (self, to) {
            (a, _) if a.finished() => false,
            (_, Failed | Cancelled) => true,
            (Uploading, Queued) | (Queued, Running) | (Queued | Running, Downloading) => true,
            (Uploading, Uploading) | (Queued, Queued) | (Running, Running) => true,
            (Downloading, Succeeded) => true,
            _ => false,
        }
    }
}

/// One trainer from a package's `training.yaml`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrainerInfo {
    /// Runs on this computer (training.yaml `local`); `key_set` then means "folder configured".
    pub local: bool,
    pub provider: String,
    pub provider_name: String,
    pub key_set: bool,
    /// Local trainers: the GPU memory entered or detected in Settings › Local (GB).
    pub vram_gb: Option<u64>,
    /// Rented-GPU trainers: secrets the run needs that are not stored yet (e.g. HF_TOKEN).
    pub missing_env: Vec<String>,
    /// A Hugging Face token is stored (gated base models need it).
    pub hf_token: bool,
    /// A Civitai key is stored (Civitai checkpoints that need a login).
    pub civitai_key: bool,
    /// The trainer exactly as declared (id, name, base_family, price, steps, duration, …).
    pub spec: Value,
}

/// A local trainer on a GPU with `have` GB: refused when the preset needs more (`vram_gb`).
pub fn vram_fit(spec: &Value, have: Option<u64>) -> Result<(), String> {
    match (spec["vram_gb"].as_u64(), have) {
        (Some(need), Some(have)) if have < need => Err(format!(
            "{} needs at least {need} GB of GPU memory and this GPU has {have} GB; train it on a rented GPU (RunPod) or pick a smaller preset",
            spec["name"].as_str().unwrap_or("this trainer")
        )),
        _ => Ok(()),
    }
}

/// USD for one run with `steps` (rounded to 0.0001 like every Ecru estimate).
pub fn estimate(spec: &Value, steps: Option<u64>) -> Option<f64> {
    let price = &spec["price"];
    let usd = price["usd"].as_f64()?;
    let total = match price["per"].as_str()? {
        "step" => {
            let steps = steps.or(spec["steps"]["default"].as_u64())? as f64;
            (usd * steps).max(price["min_usd"].as_f64().unwrap_or(0.0))
        }
        _ => usd,
    };
    Some((total * 10_000.0).round() / 10_000.0)
}

/// The steps to send: the request's or the default, clamped to the trainer's range.
pub fn steps_for(spec: &Value, steps: Option<u64>) -> Option<u64> {
    let s = &spec["steps"];
    let want = steps.or(s["default"].as_u64())?;
    let lo = s["min"].as_u64().unwrap_or(1);
    let hi = s["max"].as_u64().unwrap_or(u64::MAX);
    Some(want.clamp(lo, hi))
}

/// Whole-string `{{name}}` values in `template` replaced from `vars`; other values stay as they are.
pub fn fill(template: &Value, vars: &HashMap<&str, Value>) -> Value {
    match template {
        Value::String(s) => s
            .strip_prefix("{{")
            .and_then(|r| r.strip_suffix("}}"))
            .and_then(|k| vars.get(k))
            .cloned()
            .unwrap_or_else(|| template.clone()),
        Value::Array(l) => Value::Array(l.iter().map(|x| fill(x, vars)).collect()),
        Value::Object(m) => {
            Value::Object(m.iter().map(|(k, x)| (k.clone(), fill(x, vars))).collect())
        }
        _ => template.clone(),
    }
}

/// `fill` for a provider request body: an object entry whose value is a placeholder without a value
/// (an optional field like `{{lr}}` the user left at the provider's default) is left out.
pub fn fill_optional(template: &Value, vars: &HashMap<&str, Value>) -> Value {
    let unset = |v: &Value| {
        v.as_str()
            .and_then(|s| s.strip_prefix("{{")?.strip_suffix("}}"))
            .is_some_and(|k| !vars.contains_key(k))
    };
    match template {
        Value::Object(m) => Value::Object(
            m.iter()
                .filter(|(_, x)| !unset(x))
                .map(|(k, x)| (k.clone(), fill_optional(x, vars)))
                .collect(),
        ),
        Value::Array(l) => Value::Array(l.iter().map(|x| fill_optional(x, vars)).collect()),
        _ => fill(template, vars),
    }
}

/// Sample prompts during an engine run: the trigger word in the run's caption style, adult and
/// clothed like the dataset.
pub fn sample_prompts(trigger: &str, style: &str) -> Vec<String> {
    let rest: [&str; 3] = if style == "tags" {
        [
            "portrait, looking at viewer, smile, soft lighting",
            "full body, walking, park, denim jacket",
            "upper body, sitting, cafe, evening",
        ]
    } else {
        [
            "portrait photo, looking at the camera, soft daylight",
            "full body photo, walking in a park, wearing a denim jacket",
            "upper body, sitting in a cafe, warm evening light",
        ]
    };
    rest.iter().map(|r| format!("{trigger}, {r}")).collect()
}

/// Steps between checkpoints and samples: about four per run, in steps of 50.
pub fn save_every(steps: u64) -> u64 {
    ((steps / 4).max(50) + 25) / 50 * 50
}

/// The placeholders an engine run takes from its row: steps, checkpoint and sample cadence, sample
/// prompts, and the wizard's Advanced values (rank, learning rate, resolution) over the defaults.
pub fn run_vars(row: &db::Training, vars: &mut HashMap<&str, Value>) {
    let steps = row.request["steps"].as_u64();
    if let Some(s) = steps {
        vars.insert("steps", json!(s));
    }
    vars.insert("save_every", json!(save_every(steps.unwrap_or(1000))));
    let style = row.request["captionStyle"].as_str().unwrap_or("natural");
    vars.insert(
        "sample_prompts",
        json!(sample_prompts(&row.trigger_word, style)),
    );
    let adv = &row.request["advanced"];
    for (k, key) in [("rank", "rank"), ("lr", "lr"), ("resolution", "resolution")] {
        if let Some(v) = adv.get(key).filter(|v| v.is_number()) {
            vars.insert(k, v.clone());
        }
    }
}

/// Advanced values from the wizard, checked: rank 1–256, learning rate above 0 up to 0.01,
/// resolution 256–2048 px.
pub fn check_advanced(a: &Value) -> Result<Value, String> {
    let mut out = json!({});
    if let Some(r) = a["rank"].as_u64() {
        if !(1..=256).contains(&r) {
            return Err("the rank must be between 1 and 256".into());
        }
        out["rank"] = json!(r);
    }
    if let Some(lr) = a["lr"].as_f64() {
        if !(lr > 0.0 && lr <= 0.01) {
            return Err("the learning rate must be above 0 and at most 0.01".into());
        }
        out["lr"] = json!(lr);
    }
    if let Some(px) = a["resolution"].as_u64() {
        if !(256..=2048).contains(&px) {
            return Err("the resolution must be between 256 and 2048 px".into());
        }
        out["resolution"] = json!(px);
    }
    Ok(out)
}

/// Whether a Civitai file can be downloaded with what is stored (one byte with a Range request; the
/// key goes only to civitai.com, reqwest drops it on the redirect to the file host).
pub async fn civitai_access(
    http: &reqwest::Client,
    url: &str,
    token: Option<&str>,
    name: &str,
) -> Result<(), String> {
    let mut r = http
        .get(url)
        .header("Range", "bytes=0-0")
        .timeout(Duration::from_secs(30));
    if let Some(t) = token.filter(|_| url.starts_with("https://civitai.com/")) {
        r = r.bearer_auth(t);
    }
    let Ok(res) = r.send().await else {
        return Ok(());
    };
    civitai_refused(res.status().as_u16(), token.is_some(), name)
}

/// The message for a Civitai download that was refused, or Ok.
pub fn civitai_refused(status: u16, has_key: bool, name: &str) -> Result<(), String> {
    match (status, has_key) {
        (401 | 403, false) => Err(format!(
            "{name} needs a Civitai login to download: add your Civitai API key (civitai.com › Account settings › API keys) under Civitai in Settings › Providers"
        )),
        (401 | 403, true) => Err(format!(
            "Civitai refused the download of {name} with your key (HTTP {status}): it may be Early Access, or its license must be accepted on the model page"
        )),
        _ => Ok(()),
    }
}

/// `{{status_url}}` etc. inside a URL template.
fn fill_url(template: &str, vars: &HashMap<&str, Value>) -> String {
    let mut out = template.to_owned();
    for (k, v) in vars {
        if let Some(s) = v.as_str() {
            out = out.replace(&format!("{{{{{k}}}}}"), s);
        }
    }
    out
}

/// The caption a trainer sees: it starts with the trigger word (added once, never twice).
pub fn caption_with_trigger(caption: &str, trigger: &str) -> String {
    let c = caption.trim();
    let t = trigger.trim();
    if t.is_empty() {
        return c.to_owned();
    }
    let has = c
        .split(|ch: char| !(ch.is_alphanumeric() || ch == '_' || ch == '-'))
        .any(|w| w.eq_ignore_ascii_case(t));
    match (has, c.is_empty()) {
        (true, _) => c.to_owned(),
        (false, true) => t.to_owned(),
        (false, false) => format!("{t}, {c}"),
    }
}

/// One image of a dataset with its caption.
pub struct DatasetItem {
    pub ext: String,
    pub bytes: Vec<u8>,
    pub caption: String,
}

/// `0001.png` + `0001.txt`, … : the layout fal, Replicate and kohya-style trainers read.
pub fn dataset_zip(items: &[DatasetItem], trigger: &str) -> Result<Vec<u8>, String> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let stored =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let text = zip::write::SimpleFileOptions::default();
    for (i, it) in items.iter().enumerate() {
        let stem = format!("{:04}", i + 1);
        zip.start_file(format!("{stem}.{}", it.ext), stored)
            .map_err(|e| e.to_string())?;
        zip.write_all(&it.bytes).map_err(|e| e.to_string())?;
        zip.start_file(format!("{stem}.txt"), text)
            .map_err(|e| e.to_string())?;
        zip.write_all(caption_with_trigger(&it.caption, trigger).as_bytes())
            .map_err(|e| e.to_string())?;
    }
    Ok(zip.finish().map_err(|e| e.to_string())?.into_inner())
}

fn ext_of(mime: Option<&str>, path: &str) -> String {
    match mime {
        Some("image/jpeg") => "jpg".into(),
        Some("image/png") => "png".into(),
        Some("image/webp") => "webp".into(),
        _ => std::path::Path::new(path)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("png")
            .to_ascii_lowercase(),
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptionedImage {
    pub asset_id: String,
    pub caption: String,
}

/// Reads each library image from the router's files.
async fn dataset(core: &Core, images: &[CaptionedImage]) -> Result<Vec<DatasetItem>, String> {
    let mut out = Vec::new();
    for img in images {
        let a = router(
            core,
            reqwest::Method::GET,
            &format!("/v1/assets/{}", encode(&img.asset_id)),
            None,
        )
        .await?;
        let path = a["path"].as_str().ok_or("asset has no file")?;
        if !a["mime"].as_str().is_some_and(|m| m.starts_with("image/")) {
            return Err(format!("{} is not an image", img.asset_id));
        }
        out.push(DatasetItem {
            ext: ext_of(a["mime"].as_str(), path),
            bytes: tokio::fs::read(path).await.map_err(|e| e.to_string())?,
            caption: img.caption.clone(),
        });
    }
    Ok(out)
}

/// "Export dataset": the zip in the Downloads folder; returns its path.
/// An activity entry (kind `dataset`, step `export`) unless `activity_id` names the UI's.
#[tauri::command]
pub async fn dataset_export(
    app: AppHandle,
    name: String,
    trigger_word: String,
    images: Vec<CaptionedImage>,
    activity_id: Option<String>,
) -> Result<String, String> {
    use crate::activity::{self, Kind, New, Source, State, Step};
    let core = app.state::<Core>();
    let new = New {
        kind: Kind::Dataset,
        source: Source::Loras,
        title: Some(name.clone()),
        ..Default::default()
    };
    let step = Step::new("export").with(json!({ "n": images.len() }));
    let work = export_dataset(&app, &core, &name, &trigger_word, &images);
    activity::track(&core, activity_id, new, step, work, |_| {
        (State::Done, Vec::new())
    })
    .await
}

async fn export_dataset(
    app: &AppHandle,
    core: &Core,
    name: &str,
    trigger_word: &str,
    images: &[CaptionedImage],
) -> Result<String, String> {
    if images.is_empty() {
        return Err("the dataset has no images".into());
    }
    let zip = dataset_zip(&dataset(core, images).await?, trigger_word)?;
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().app_data_dir())
        .map_err(|e| e.to_string())?;
    let safe: String = name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let out = dir.join(format!("{safe}-lora-dataset-{}.zip", loras::now()));
    tokio::fs::write(&out, zip)
        .await
        .map_err(|e| e.to_string())?;
    Ok(out.to_string_lossy().into_owned())
}

/// Limits of a dataset ZIP import.
pub struct ZipLimits {
    pub images: usize,
    pub image_bytes: u64,
    pub total_bytes: u64,
}
const ZIP_LIMITS: ZipLimits = ZipLimits {
    images: 300,
    image_bytes: 50 << 20,
    total_bytes: 2 << 30,
};
const CAPTION_MAX: u64 = 64 << 10;

/// An image entry of a dataset ZIP: its index, file name (no folders) and same-name `.txt` caption.
#[derive(Debug, PartialEq)]
pub struct ZipEntry {
    pub index: usize,
    pub name: String,
    pub caption: Option<String>,
}

fn zip_err(e: impl std::fmt::Display) -> String {
    format!("could not read the ZIP: {e}")
}

/// Lists a dataset ZIP: jpg/jpeg/png/webp images with their same-name `.txt` captions (the layout
/// `dataset_zip` writes); folders, `__MACOSX/` and dotfiles are skipped. Entry names are never used
/// as paths, so nothing can land outside the library (no zip-slip). Sizes are checked here from the
/// directory and again while reading (`read_zip_entry`).
pub fn scan_dataset_zip<R: Read + Seek>(r: R, lim: &ZipLimits) -> Result<Vec<ZipEntry>, String> {
    let mut zip = zip::ZipArchive::new(r).map_err(|_| "this is not a ZIP file".to_owned())?;
    let mut images: Vec<(String, String, usize)> = Vec::new();
    let mut captions = HashMap::new();
    let mut total = 0u64;
    for i in 0..zip.len() {
        let mut f = zip.by_index(i).map_err(zip_err)?;
        if f.is_dir() {
            continue;
        }
        let path = f.name().map_err(zip_err)?.replace('\\', "/");
        if path
            .split('/')
            .any(|c| c.starts_with('.') || c == "__MACOSX")
        {
            continue;
        }
        let Some((stem, ext)) = path.rsplit_once('.') else {
            continue;
        };
        let name = path.rsplit('/').next().unwrap_or(&path).to_owned();
        match ext.to_ascii_lowercase().as_str() {
            "jpg" | "jpeg" | "png" | "webp" => {
                if f.size() > lim.image_bytes {
                    return Err(format!(
                        "{name} is larger than {} MB",
                        lim.image_bytes >> 20
                    ));
                }
                total += f.size();
                if total > lim.total_bytes {
                    return Err(format!(
                        "the images add up to more than {} GB",
                        lim.total_bytes >> 30
                    ));
                }
                if images.len() == lim.images {
                    return Err(format!("the ZIP has more than {} images", lim.images));
                }
                images.push((stem.to_owned(), name, i));
            }
            "txt" => {
                let mut buf = Vec::new();
                (&mut f)
                    .take(CAPTION_MAX)
                    .read_to_end(&mut buf)
                    .map_err(zip_err)?;
                let text = String::from_utf8_lossy(&buf).trim().to_owned();
                if !text.is_empty() {
                    captions.insert(stem.to_owned(), text);
                }
            }
            _ => {}
        }
    }
    if images.is_empty() {
        return Err("the ZIP has no jpg, png or webp images".into());
    }
    images.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(images
        .into_iter()
        .map(|(stem, name, index)| ZipEntry {
            index,
            name,
            caption: captions.remove(&stem),
        })
        .collect())
}

/// One entry's bytes, at most `max` (a ZIP can claim a smaller size than it inflates to).
pub fn read_zip_entry<R: Read + Seek>(r: R, index: usize, max: u64) -> Result<Vec<u8>, String> {
    let mut zip = zip::ZipArchive::new(r).map_err(zip_err)?;
    let f = zip.by_index(index).map_err(zip_err)?;
    let mut buf = Vec::new();
    f.take(max + 1).read_to_end(&mut buf).map_err(zip_err)?;
    if buf.len() as u64 > max {
        return Err(format!("an image is larger than {} MB", max >> 20));
    }
    Ok(buf)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedImage {
    pub asset_id: String,
    pub name: String,
    pub caption: Option<String>,
}

/// "Import ZIP" in the LoRA wizard: the ZIP arrives through the chunked upload of the data import
/// (`data_import_begin` … `finish`); each image becomes a library asset, one at a time, so at
/// most one image sits in memory. The upload is removed afterwards.
#[tauri::command]
pub async fn dataset_zip_import(
    app: AppHandle,
    token: String,
    activity_id: Option<String>,
) -> Result<Vec<ImportedImage>, String> {
    use crate::activity::{self, Kind, New, Source, State, Step};
    let core = app.state::<Core>();
    let new = New {
        kind: Kind::Dataset,
        source: Source::Loras,
        ..Default::default()
    };
    let work = async {
        let path = crate::data_transfer::upload_path(&core, &token)?;
        let res = import_zip(&core, &path).await;
        let _ = tokio::fs::remove_file(&path).await;
        res
    };
    activity::track(&core, activity_id, new, Step::new("import"), work, |v| {
        (State::Done, v.iter().map(|i| i.asset_id.clone()).collect())
    })
    .await
}

async fn import_zip(core: &Core, path: &std::path::Path) -> Result<Vec<ImportedImage>, String> {
    let open = |p: PathBuf| {
        std::fs::File::open(p)
            .map(std::io::BufReader::new)
            .map_err(|e| e.to_string())
    };
    let p = path.to_owned();
    let entries = tokio::task::spawn_blocking(move || scan_dataset_zip(open(p)?, &ZIP_LIMITS))
        .await
        .map_err(|e| e.to_string())??;
    let mut out = Vec::with_capacity(entries.len());
    let mut total = 0u64;
    for e in entries {
        let p = path.to_owned();
        let bytes = tokio::task::spawn_blocking(move || {
            read_zip_entry(open(p)?, e.index, ZIP_LIMITS.image_bytes)
        })
        .await
        .map_err(|e| e.to_string())??;
        total += bytes.len() as u64;
        if total > ZIP_LIMITS.total_bytes {
            return Err("the images add up to more than 2 GB".into());
        }
        let item = crate::library::import_bytes(core, &bytes, &e.name).await?;
        out.push(ImportedImage {
            asset_id: item.id,
            name: e.name,
            caption: e.caption,
        });
    }
    Ok(out)
}

/// Trainers of all valid packages.
#[tauri::command]
pub fn trainers_list(app: AppHandle) -> Result<Vec<TrainerInfo>, String> {
    let core = app.state::<Core>();
    let mut out = Vec::new();
    for pkg in core.registry().packages.iter().filter(|p| p.is_valid()) {
        if pkg.training.is_none() {
            continue;
        }
        let key_set = core.key_for(pkg)?.is_some();
        let tool = local_tool(&core, pkg).is_some();
        let vram = local_vram(&core, &pkg.id);
        for spec in all_trainers(&core, pkg) {
            let spec = &spec;
            let local = spec.get("local").is_some();
            out.push(TrainerInfo {
                local,
                key_set: if local { tool } else { key_set },
                vram_gb: if local { vram } else { None },
                missing_env: spec["pod"]["needs_env"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .filter(|n| core.keys.get(n).ok().flatten().is_none())
                    .map(str::to_owned)
                    .collect(),
                hf_token: core.keys.get("HF_TOKEN").ok().flatten().is_some(),
                civitai_key: core.keys.get("CIVITAI_API_KEY").ok().flatten().is_some(),
                provider: pkg.id.clone(),
                provider_name: pkg
                    .manifest
                    .as_ref()
                    .map_or(pkg.id.clone(), |m| m.name.clone()),
                spec: spec.clone(),
            });
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn trainings_list(app: AppHandle) -> Result<Vec<db::Training>, String> {
    db::trainings(&app.state::<Core>().db.lock().unwrap()).map_err(|e| e.to_string())
}

/// The GPU memory stored for a local tool package (Settings › Local), in GB.
pub fn local_vram(core: &Core, provider: &str) -> Option<u64> {
    db::settings(&core.db.lock().unwrap())
        .ok()?
        .get(&crate::comfyui::vram_key(provider))?
        .parse()
        .ok()
}

/// Folder and program of a `local.api: command` package (bundled only), when the folder is set.
pub fn local_tool(core: &Core, pkg: &crate::providers::Package) -> Option<(PathBuf, String)> {
    let l = pkg.manifest.as_ref()?.local.as_ref()?;
    if l.api != "command" || pkg.origin != crate::providers::Origin::Builtin {
        return None;
    }
    let settings = db::settings(&core.db.lock().unwrap()).ok()?;
    let dir = settings
        .get(&crate::comfyui::dir_key(&pkg.id))
        .filter(|d| !d.trim().is_empty())?;
    let program = settings
        .get(&crate::comfyui::program_key(&pkg.id))
        .filter(|p| !p.trim().is_empty())
        .cloned()
        .or_else(|| l.program.clone())
        .unwrap_or_else(|| "python".into());
    Some((PathBuf::from(dir), program))
}

fn trainer(
    core: &Core,
    provider: &str,
    id: &str,
) -> Result<(crate::providers::Package, Value), String> {
    let pkg = core.package(provider)?;
    let spec = all_trainers(core, &pkg)
        .into_iter()
        .find(|x| x["id"] == id)
        .ok_or_else(|| format!("{provider} has no trainer `{id}`"))?;
    Ok((pkg, spec))
}

/// A package's declared trainers plus one per architecture of the engines it runs (training.yaml
/// `engines`: through its `pod_api`, or as a bundled local tool).
fn all_trainers(core: &Core, pkg: &crate::providers::Package) -> Vec<Value> {
    let Some(t) = &pkg.training else {
        return Vec::new();
    };
    let mut out: Vec<Value> = t["trainers"].as_array().cloned().unwrap_or_default();
    if t["engines"].is_array() {
        let pod = t.get("pod_api").is_some();
        if pod || local_tool_pkg(pkg) {
            out.extend(core.engines().trainers(t, pod));
        }
    }
    out
}

fn local_tool_pkg(pkg: &crate::providers::Package) -> bool {
    pkg.origin == crate::providers::Origin::Builtin
        && pkg
            .manifest
            .as_ref()
            .and_then(|m| m.local.as_ref())
            .is_some_and(|l| l.api == "command")
}

/// Whether a base model can feed an engine trainer: same architecture, a source form the
/// architecture takes, and where it runs (a pod cannot read a file on this computer).
pub fn base_fits(spec: &Value, base: &crate::engines::BaseModel, pod: bool) -> Result<(), String> {
    use crate::engines::Source;
    if spec["arch"].as_str() != Some(base.arch.as_str()) {
        return Err(format!(
            "{} is a {} model; this trainer trains {}",
            base.name,
            base.arch,
            spec["arch"].as_str().unwrap_or("another architecture")
        ));
    }
    let sources: Vec<&str> = spec["sources"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let kind = base.source.kind();
    let repo_file = matches!(base.source, Source::HfRepo { .. }) && spec["repo_file"].is_string();
    if !sources.contains(&kind) && !repo_file {
        return Err(format!(
            "{} takes {}; {} is {}",
            spec["name"].as_str().unwrap_or("this trainer"),
            if sources.contains(&"file") {
                "one model file"
            } else {
                "a Hugging Face repo in diffusers layout"
            },
            base.name,
            if kind == "file" {
                "a single file"
            } else {
                "a repo"
            }
        ));
    }
    // A local trainer downloads single files into the app cache first (trainer_local).
    match (&base.source, pod) {
        (Source::File { .. }, true) => Err("a rented pod cannot read a file on this computer: add the base model by its Hugging Face file or a download URL".into()),
        _ => Ok(()),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRequest {
    pub character_id: Option<String>,
    pub provider: String,
    pub trainer: String,
    pub name: String,
    pub trigger_word: String,
    pub steps: Option<u64>,
    pub images: Vec<CaptionedImage>,
    /// The estimate the user confirmed; the run starts only if it still matches.
    pub confirmed_usd: f64,
    /// Rented-GPU trainers: GPU, cloud tier and cost limit from the wizard.
    #[serde(default)]
    pub pod: Option<crate::trainer_pod::PodChoice>,
    /// Engine trainers: the base model entry (user entry or starter id).
    #[serde(default)]
    pub base_model: Option<String>,
    /// The wizard's Advanced values (`rank`, `lr`, `resolution`); unset ones keep the defaults.
    #[serde(default)]
    pub advanced: Option<Value>,
    /// `natural` or `tags`: the dataset's caption style, also used for the sample prompts.
    #[serde(default)]
    pub caption_style: Option<String>,
}

/// Starts a paid training run after the explicit confirm; returns the new row.
/// An activity entry (kind `training`, linked to the run) unless `activity_id` names the UI's; the
/// run's phases reach it through every `training-event` (`activity::on_training`).
#[tauri::command]
pub async fn training_start(
    app: AppHandle,
    req: StartRequest,
    activity_id: Option<String>,
) -> Result<db::Training, String> {
    use crate::activity::{self, Kind, New, Source, State, Step};
    let core = app.state::<Core>();
    let act = activity::claim(
        &core,
        activity_id,
        New {
            kind: Kind::Training,
            source: Source::Loras,
            title: Some(req.name.trim().to_owned()),
            provider: Some(req.provider.clone()),
            model: Some(req.trainer.clone()),
            request: Some(
                json!({ "steps": req.steps, "images": req.images.len(), "baseModel": req.base_model }),
            ),
            ..Default::default()
        },
    );
    activity::step(&core, act.as_deref(), Step::new("preflight"));
    let res = start(&app, req, act.as_deref()).await;
    if let Err(e) = &res {
        activity::finish(&core, act.as_deref(), State::Failed, Some(e), &[]);
    }
    res
}

async fn start(
    app: &AppHandle,
    req: StartRequest,
    act: Option<&str>,
) -> Result<db::Training, String> {
    let core = app.state::<Core>();
    let (pkg, spec) = trainer(&core, &req.provider, &req.trainer)?;
    let local = spec.get("local").is_some();
    let tool = if local {
        vram_fit(&spec, local_vram(&core, &pkg.id))?;
        Some(local_tool(&core, &pkg).ok_or("set the trainer folder in Settings › Local first")?)
    } else {
        None
    };
    let key = if local {
        String::new()
    } else {
        core.key_for(&pkg)?
            .ok_or_else(|| format!("add a key for {} first", req.provider))?
    };
    let trigger = req.trigger_word.trim();
    if trigger.is_empty() || trigger.contains(char::is_whitespace) {
        return Err("the trigger word must be one word without spaces".into());
    }
    let min = spec["min_images"].as_u64().unwrap_or(1) as usize;
    if req.images.len() < min {
        return Err(format!("this trainer needs at least {min} images"));
    }
    if let Some(max) = spec["max_images"].as_u64()
        && req.images.len() > max as usize
    {
        return Err(format!("this trainer takes at most {max} images"));
    }
    let steps = steps_for(&spec, req.steps);
    let pod = spec.get("pod").is_some();
    let mut pod_request = Value::Null;
    let base = match spec.get("engine") {
        None => None,
        Some(_) => {
            let id = req.base_model.as_deref().ok_or("pick a base model first")?;
            let base = crate::engines::find_base(&core, id)
                .ok_or_else(|| format!("the base model {id} is gone"))?;
            base_fits(&spec, &base, pod)?;
            if base.gated && core.keys.get("HF_TOKEN")?.is_none() {
                return Err(format!(
                    "{} is gated on Hugging Face: accept its license there and add HF_TOKEN under RunPod in Settings › Providers",
                    base.name
                ));
            }
            if let crate::engines::Source::Civitai { url, .. } = &base.source {
                let token = core.keys.get("CIVITAI_API_KEY")?;
                civitai_access(&core.http, url, token.as_deref(), &base.name).await?;
            }
            Some(base)
        }
    };
    let usd = if pod {
        let choice = req.pod.clone().ok_or("pick a GPU first")?;
        for name in spec["pod"]["needs_env"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            if core.keys.get(name)?.is_none() {
                return Err(format!(
                    "{} needs {name}: add it under {} in Settings › Providers",
                    spec["name"].as_str().unwrap_or("this trainer"),
                    req.provider
                ));
            }
        }
        let gpus = offers_for(&core, &pkg, &spec, &key).await;
        let gpu = gpus
            .iter()
            .find(|g| g.id == choice.gpu)
            .ok_or_else(|| format!("{} is not offered for this trainer", choice.gpu))?;
        let per_hr = *gpu
            .usd_per_hr
            .get(&choice.cloud)
            .ok_or_else(|| format!("{} has no {} price right now", gpu.name, choice.cloud))?;
        let (secs, usd) =
            crate::trainer_pod::estimate(&spec, gpu, &choice.cloud, steps.unwrap_or(1))
                .ok_or("this trainer has no speed figures")?;
        if choice.max_usd + 1e-9 < usd {
            return Err(format!(
                "the cost limit {:.2} USD is below the estimate {usd:.4} USD",
                choice.max_usd
            ));
        }
        pod_request = json!({
            "pod": choice,
            "gpuName": gpu.name,
            "usdPerHr": per_hr,
            "maxUsd": choice.max_usd,
            "estimateSecs": secs,
            "podFallbacks": crate::trainer_pod::fallbacks(&gpus, &spec, &choice, steps.unwrap_or(1)),
        });
        usd
    } else {
        estimate(&spec, steps).ok_or("this trainer has no price")?
    };
    if (usd - req.confirmed_usd).abs() > 1e-6 {
        return Err(format!(
            "the price is now {usd:.4} USD; confirm the new price to start"
        ));
    }
    let items = dataset(&core, &req.images).await?;
    let zip = if local || pod {
        Vec::new()
    } else {
        dataset_zip(&items, trigger)?
    };
    let mut request = json!({ "steps": steps, "images": req.images.len() });
    if let Some(b) = &base {
        request["baseModel"] = json!(b);
    }
    if let Some(a) = &req.advanced {
        request["advanced"] = check_advanced(a)?;
    }
    if let Some(s) = req
        .caption_style
        .as_deref()
        .filter(|s| ["natural", "tags"].contains(s))
    {
        request["captionStyle"] = json!(s);
    }
    if let Some(o) = pod_request.as_object() {
        for (k, v) in o {
            request[k] = v.clone();
        }
    }
    let row = db::Training {
        id: uuid::Uuid::new_v4().to_string(),
        character_id: req.character_id.clone(),
        provider: req.provider.clone(),
        trainer: req.trainer.clone(),
        name: req.name.trim().to_owned(),
        trigger_word: trigger.to_owned(),
        base_family: spec["base_family"].as_str().unwrap_or_default().to_owned(),
        state: State::Uploading.as_str().into(),
        request,
        estimate_usd: Some(usd),
        error: None,
        lora_id: None,
        created_at: String::new(),
        updated_at: String::new(),
    };
    db::save_training(&core.db.lock().unwrap(), &row).map_err(|e| e.to_string())?;
    let saved = db::training(&core.db.lock().unwrap(), &row.id)
        .map_err(|e| e.to_string())?
        .ok_or("training vanished")?;
    crate::activity::on_training_of(&core, act, &saved);
    log::info!(
        "training {} started at {} ({})",
        row.id,
        req.provider,
        req.trainer
    );
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let core = handle.state::<Core>();
        let cx = ctx(&handle, &core);
        let res = match tool {
            Some((dir, program)) => {
                let tool = crate::trainer_local::Tool {
                    package: pkg.dir.clone(),
                    dir,
                    program,
                    run_dir: core.data.join("training").join(&row.id),
                    cache: core.data.join("cache").join("base-models"),
                    secrets: ["HF_TOKEN", "CIVITAI_API_KEY"]
                        .iter()
                        .filter_map(|n| Some((n.to_string(), core.keys.get(n).ok()??)))
                        .collect(),
                    ffmpeg: core.ffmpeg.ffmpeg.as_ref().map(|t| t.path.clone()),
                };
                crate::trainer_local::run(&cx, &tool, &spec, &row.id, items).await
            }
            None if pod => {
                let secrets = pod_secrets(&core, &spec);
                let formats: Vec<String> = spec["pod"]["images"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect();
                let ffmpeg = core.ffmpeg.ffmpeg.as_ref().map(|t| t.path.clone());
                let items =
                    match crate::trainer_local::converted(items, &formats, ffmpeg.as_deref()) {
                        Ok(i) => i,
                        Err(e) => {
                            finish_failed(&cx, &row.id, &e);
                            return;
                        }
                    };
                crate::trainer_pod::run(&cx, &pkg, &spec, &key, &row.id, Some(items), &secrets)
                    .await
            }
            None => run(&cx, &pkg, &spec, &key, row.id.clone(), Some(zip)).await,
        };
        if let Err(e) = res {
            finish_failed(&cx, &row.id, &e);
        }
    });
    Ok(saved)
}

/// Marks the run cancelled; polling stops. The provider is not told (fal has no reliable cancel for
/// running trainings), so it may still finish and charge. A local trainer process is killed; a
/// rented pod is deleted right away (and again by its runner, which is harmless).
#[tauri::command]
pub fn training_cancel(app: AppHandle, id: String) -> Result<(), String> {
    let core = app.state::<Core>();
    let t = transition(&ctx(&app, &core), &id, State::Cancelled, |_| {})?;
    if t.request["podId"].is_string() {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            let core = handle.state::<Core>();
            if let Ok((pkg, _)) = trainer(&core, &t.provider, &t.trainer)
                && let Ok(Some(key)) = core.key_for(&pkg)
            {
                let api = pod_api(&pkg);
                crate::trainer_pod::finish(&ctx(&handle, &core), &pkg, &api, &key, &t.id).await;
            }
        });
    }
    Ok(())
}

fn pod_api(pkg: &crate::providers::Package) -> Value {
    pkg.training
        .as_ref()
        .map_or(Value::Null, |t| t["pod_api"].clone())
}

/// Optional secrets a pod trainer passes into its pod (`env_keys`), as stored.
fn pod_secrets(core: &Core, spec: &Value) -> Vec<(String, String)> {
    spec["pod"]["env_keys"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter_map(|n| Some((n.to_owned(), core.keys.get(n).ok()??)))
        .collect()
}

/// GPU offers with live prices when the provider answers, else the package's list prices.
async fn offers_for(
    core: &Core,
    pkg: &crate::providers::Package,
    spec: &Value,
    key: &str,
) -> Vec<crate::trainer_pod::GpuOffer> {
    let api = pod_api(pkg);
    let live = match api["gpus_live"]["url"].as_str() {
        Some(url) if !key.is_empty() => {
            match catalog::fetch(&core.provider_http, pkg, Some(key), "GET", url, None).await {
                Ok((200, text)) => serde_json::from_str::<Value>(&text).ok(),
                Ok((s, _)) => {
                    log::warn!("{}: live GPU prices: HTTP {s}", pkg.id);
                    None
                }
                Err(e) => {
                    log::warn!("{}: live GPU prices: {}", pkg.id, crate::keys::redact(&e));
                    None
                }
            }
        }
        _ => None,
    };
    crate::trainer_pod::offers(&api, spec, live.as_ref())
}

/// The wizard's GPU list for a rented-GPU trainer: offers, clouds, default GPU, defaults per GPU.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PodOffers {
    pub gpus: Vec<crate::trainer_pod::GpuOffer>,
    pub clouds: Vec<String>,
    pub default_gpu: Option<String>,
}

#[tauri::command]
pub async fn pod_offers(
    app: AppHandle,
    provider: String,
    trainer_id: String,
) -> Result<PodOffers, String> {
    let core = app.state::<Core>();
    let (pkg, spec) = trainer(&core, &provider, &trainer_id)?;
    let key = core.key_for(&pkg)?.unwrap_or_default();
    let api = pod_api(&pkg);
    Ok(PodOffers {
        gpus: offers_for(&core, &pkg, &spec, &key).await,
        clouds: api["clouds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .collect(),
        default_gpu: spec["pod"]["default_gpu"].as_str().map(str::to_owned),
    })
}

/// Pods named like Ecru's runs that no unfinished run owns (shown for cleanup).
#[tauri::command]
pub async fn pod_orphans(app: AppHandle, provider: String) -> Result<Vec<Value>, String> {
    let core = app.state::<Core>();
    let pkg = core.package(&provider)?;
    let api = pod_api(&pkg);
    let Some(url) = api["list"]["url"].as_str() else {
        return Ok(Vec::new());
    };
    let Some(key) = core.key_for(&pkg)? else {
        return Ok(Vec::new());
    };
    let (status, text) = catalog::fetch(&core.provider_http, &pkg, Some(&key), "GET", url, None)
        .await
        .map_err(|e| crate::keys::redact(&e))?;
    if status >= 300 {
        return Err(format!("{provider}: listing pods: HTTP {status}"));
    }
    let listed: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    let owned: Vec<String> = db::trainings(&core.db.lock().unwrap())
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter(|t| State::parse(&t.state).is_some_and(|s| !s.finished()))
        .filter_map(|t| t.request["podId"].as_str().map(str::to_owned))
        .collect();
    Ok(crate::trainer_pod::orphans(&api, &listed, &owned))
}

/// Deletes one of Ecru's pods (only names with the package's prefix).
#[tauri::command]
pub async fn pod_terminate(app: AppHandle, provider: String, pod_id: String) -> Result<(), String> {
    let core = app.state::<Core>();
    let pkg = core.package(&provider)?;
    let api = pod_api(&pkg);
    let key = core
        .key_for(&pkg)?
        .ok_or_else(|| format!("add a key for {provider} first"))?;
    let url = api["get"]["url"]
        .as_str()
        .unwrap_or_default()
        .replace("{{pod_id}}", &crate::library::encode(&pod_id));
    let (_, text) = catalog::fetch(&core.provider_http, &pkg, Some(&key), "GET", &url, None)
        .await
        .map_err(|e| crate::keys::redact(&e))?;
    let pod: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    let prefix = api["name_prefix"].as_str().unwrap_or("ecru-train-");
    if !pod["name"].as_str().is_some_and(|n| n.starts_with(prefix)) {
        return Err("only pods Ecru created can be deleted here".into());
    }
    let cx = ctx(&app, &core);
    if crate::trainer_pod::terminate(&cx, &pkg, &api, &key, &pod_id).await {
        Ok(())
    } else {
        Err(format!("the pod {pod_id} could not be deleted; try again"))
    }
}

/// A step number from an ai-toolkit file name: `<time>_<step 9 digits>_<n>.jpg` (sample) or
/// `<name>_<step 9 digits>.safetensors` (checkpoint).
pub fn file_step(name: &str) -> Option<u64> {
    let stem = name.rsplit_once('.')?.0;
    let mut parts = stem.rsplit('_');
    let last = parts.next()?;
    let digits = |s: &str| s.len() == 9 && s.chars().all(|c| c.is_ascii_digit());
    if digits(last) {
        return last.parse().ok();
    }
    parts.next().filter(|s| digits(s))?.parse().ok()
}

/// Files of a folder with one of the extensions, sorted by name (no folders, nothing hidden).
pub fn list_files(dir: &std::path::Path, exts: &[&str]) -> Vec<(String, u64)> {
    let mut out: Vec<(String, u64)> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let ext = name.rsplit_once('.')?.1.to_ascii_lowercase();
            (!name.starts_with('.') && exts.contains(&ext.as_str()) && e.path().is_file())
                .then(|| (name, e.metadata().map_or(0, |m| m.len())))
        })
        .collect();
    out.sort();
    out
}

pub const SAMPLE_EXTS: [&str; 4] = ["jpg", "jpeg", "png", "webp"];

/// Checkpoints of a run, step order; the final file (no step) is not one of them.
pub fn checkpoints(dir: &std::path::Path) -> Vec<(u64, String, u64)> {
    let mut out: Vec<(u64, String, u64)> = list_files(dir, &["safetensors"])
        .into_iter()
        .filter_map(|(n, b)| Some((file_step(&n)?, n, b)))
        .collect();
    out.sort();
    out
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleImage {
    pub step: Option<u64>,
    pub name: String,
    pub data_url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checkpoint {
    pub step: u64,
    pub name: String,
    pub bytes: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrainingFiles {
    pub samples: Vec<SampleImage>,
    pub checkpoints: Vec<Checkpoint>,
    /// The checkpoint the library LoRA holds now; `None`: the final file.
    pub chosen: Option<String>,
}

/// Sample images (newest 24, as data URLs) and step checkpoints of a run.
#[tauri::command]
pub fn training_files(app: AppHandle, id: String) -> Result<TrainingFiles, String> {
    use base64::Engine;
    let core = app.state::<Core>();
    let row = db::training(&core.db.lock().unwrap(), &id)
        .map_err(|e| e.to_string())?
        .ok_or("training not found")?;
    let dir = |k: &str| row.request[k].as_str().map(PathBuf::from);
    let mut samples: Vec<SampleImage> = dir("samplesDir")
        .map(|d| {
            list_files(&d, &SAMPLE_EXTS)
                .into_iter()
                .rev()
                .take(24)
                .filter_map(|(name, _)| {
                    let bytes = std::fs::read(d.join(&name)).ok()?;
                    let mime = match name.rsplit_once('.').map(|x| x.1.to_ascii_lowercase()) {
                        Some(e) if e == "png" => "image/png",
                        Some(e) if e == "webp" => "image/webp",
                        _ => "image/jpeg",
                    };
                    Some(SampleImage {
                        step: file_step(&name),
                        data_url: format!(
                            "data:{mime};base64,{}",
                            base64::engine::general_purpose::STANDARD.encode(bytes)
                        ),
                        name,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    samples.sort_by(|a, b| a.step.cmp(&b.step).then(a.name.cmp(&b.name)));
    Ok(TrainingFiles {
        samples,
        checkpoints: dir("checkpointsDir")
            .map(|d| {
                checkpoints(&d)
                    .into_iter()
                    .map(|(step, name, bytes)| Checkpoint { step, name, bytes })
                    .collect()
            })
            .unwrap_or_default(),
        chosen: row.request["checkpoint"].as_str().map(str::to_owned),
    })
}

/// Makes a step checkpoint (or `None`: the final file again) the run's library LoRA.
#[tauri::command]
pub fn training_use_checkpoint(
    app: AppHandle,
    id: String,
    name: Option<String>,
) -> Result<(), String> {
    let core = app.state::<Core>();
    let row = db::training(&core.db.lock().unwrap(), &id)
        .map_err(|e| e.to_string())?
        .ok_or("training not found")?;
    let lora_id = row.lora_id.clone().ok_or("the run has no LoRA yet")?;
    let dir = PathBuf::from(
        row.request["checkpointsDir"]
            .as_str()
            .ok_or("this run kept no checkpoints")?,
    );
    let file = match &name {
        Some(n) => {
            checkpoints(&dir)
                .into_iter()
                .find(|(_, x, _)| x == n)
                .ok_or_else(|| format!("no checkpoint {n}"))?
                .1
        }
        None => row.request["finalFile"]
            .as_str()
            .ok_or("the final file is not kept")?
            .to_owned(),
    };
    let bytes = std::fs::read(dir.join(&file)).map_err(|e| e.to_string())?;
    loras::check_safetensors(&file, bytes.len() as u64, &bytes)?;
    let conn = core.db.lock().unwrap();
    let lora = db::lora(&conn, &lora_id)
        .map_err(|e| e.to_string())?
        .ok_or("the LoRA was deleted")?;
    let path = lora.file_path.ok_or("the LoRA has no file")?;
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    let step = name.as_deref().and_then(file_step);
    let notes = match step {
        Some(s) => format!(
            "Trained at {} with {}; checkpoint at step {s}.",
            row.provider, row.trainer
        ),
        None => format!("Trained at {} with {}.", row.provider, row.trainer),
    };
    db::set_lora_file(&conn, &lora_id, bytes.len() as i64, &notes).map_err(|e| e.to_string())?;
    let mut t = row;
    match &name {
        Some(n) => t.request["checkpoint"] = json!(n),
        None => {
            t.request.as_object_mut().map(|o| o.remove("checkpoint"));
        }
    }
    db::save_training(&conn, &t).map_err(|e| e.to_string())?;
    drop(conn);
    let _ = app.emit("training-event", &t);
    Ok(())
}

/// What a run needs, without `Core`, so the e2e test can drive it against the mock provider.
pub struct Ctx<'a> {
    /// No redirects: requests with the key.
    pub provider_http: &'a reqwest::Client,
    /// Signed uploads and the download, without the key.
    pub http: &'a reqwest::Client,
    pub db: &'a std::sync::Mutex<rusqlite::Connection>,
    pub loras_dir: std::path::PathBuf,
    pub emit: Box<dyn Fn(&db::Training) + Send + Sync + 'a>,
}

impl Ctx<'_> {
    /// `<app data>/training/<id>`: a run's files on this computer (local runs, a pod's samples and
    /// checkpoints); the LoRA library sits next to it in `<app data>/loras`.
    pub fn run_dir(&self, id: &str) -> PathBuf {
        self.loras_dir.with_file_name("training").join(id)
    }
}

pub fn ctx<'a>(app: &AppHandle, core: &'a Core) -> Ctx<'a> {
    let app = app.clone();
    Ctx {
        provider_http: &core.provider_http,
        http: &core.http,
        db: &core.db,
        loras_dir: loras::dir(core),
        emit: Box::new(move |t| {
            crate::activity::on_training(&app.state::<Core>(), t);
            let _ = app.emit("training-event", t);
        }),
    }
}

/// Updates the row if the transition is allowed and emits `training-event`.
pub fn transition(
    cx: &Ctx<'_>,
    id: &str,
    to: State,
    edit: impl FnOnce(&mut db::Training),
) -> Result<db::Training, String> {
    let conn = cx.db.lock().unwrap();
    let mut t = db::training(&conn, id)
        .map_err(|e| e.to_string())?
        .ok_or("training not found")?;
    let from = State::parse(&t.state).unwrap_or(State::Failed);
    if !from.can_go(to) {
        return Err(format!("training is {}", from.as_str()));
    }
    t.state = to.as_str().into();
    edit(&mut t);
    db::save_training(&conn, &t).map_err(|e| e.to_string())?;
    let t = db::training(&conn, id)
        .map_err(|e| e.to_string())?
        .unwrap_or(t);
    drop(conn);
    (cx.emit)(&t);
    Ok(t)
}

pub fn finish_failed(cx: &Ctx<'_>, id: &str, e: &str) {
    let msg = crate::keys::redact(e);
    log::warn!("training {id} failed: {msg}");
    let _ = transition(cx, id, State::Failed, |t| t.error = Some(msg));
}

fn pointer<'a>(v: &'a Value, p: Option<&str>) -> Option<&'a Value> {
    p.and_then(|p| v.pointer(p)).filter(|x| !x.is_null())
}

fn error_text(v: &Value, p: Option<&str>, body: &str) -> String {
    pointer(v, p)
        .map(|e| e.as_str().map_or_else(|| e.to_string(), str::to_owned))
        .unwrap_or_else(|| body.chars().take(300).collect())
}

/// A provider request with the key (host allowlist, no redirects).
async fn send(
    cx: &Ctx<'_>,
    pkg: &crate::providers::Package,
    key: &str,
    method: &str,
    url: &str,
    body: Option<&Value>,
) -> Result<(u16, Value, String), String> {
    let (status, text) = catalog::fetch(cx.provider_http, pkg, Some(key), method, url, body)
        .await
        .map_err(|e| crate::keys::redact(&e))?;
    let v = serde_json::from_str(&text).unwrap_or(Value::Null);
    Ok((status, v, text))
}

/// Upload, submit, poll, download. `zip` is `None` when resuming a submitted run after a restart.
pub async fn run(
    cx: &Ctx<'_>,
    pkg: &crate::providers::Package,
    spec: &Value,
    key: &str,
    id: String,
    zip: Option<Vec<u8>>,
) -> Result<(), String> {
    let row = db::training(&cx.db.lock().unwrap(), &id)
        .map_err(|e| e.to_string())?
        .ok_or("training not found")?;
    let mut vars: HashMap<&str, Value> = HashMap::new();
    vars.insert("trigger_word", json!(row.trigger_word));
    vars.insert("name", json!(row.name));
    vars.insert(
        "file_name",
        json!(format!("{}-dataset.zip", row.trigger_word)),
    );
    if let Some(s) = row.request["steps"].as_u64() {
        vars.insert("steps", json!(s));
    }
    for k in ["lr", "resolution"] {
        if let Some(v) = row.request["advanced"].get(k).filter(|v| v.is_number()) {
            vars.insert(k, v.clone());
        }
    }
    for k in ["request_id", "status_url", "response_url"] {
        if let Some(v) = row.request[k].as_str() {
            vars.insert(k, json!(v));
        }
    }

    if let Some(zip) = zip {
        let up = &spec["dataset"]["upload"];
        let body = fill(up.get("body").unwrap_or(&json!({})), &vars);
        let (status, v, text) = send(
            cx,
            pkg,
            key,
            "POST",
            up["url"].as_str().unwrap_or_default(),
            Some(&body),
        )
        .await?;
        if status >= 300 {
            return Err(format!(
                "dataset upload: HTTP {status}: {}",
                error_text(&v, None, &text)
            ));
        }
        let put = pointer(&v, up["upload_url"].as_str())
            .and_then(Value::as_str)
            .ok_or("dataset upload: no upload URL")?;
        let file = pointer(&v, up["file_url"].as_str())
            .and_then(Value::as_str)
            .ok_or("dataset upload: no file URL")?;
        let res = cx
            .http
            .put(put)
            .header("Content-Type", "application/zip")
            .body(zip)
            .timeout(Duration::from_secs(600))
            .send()
            .await
            .map_err(|e| format!("dataset upload: {}", e.without_url()))?;
        if !res.status().is_success() {
            return Err(format!("dataset upload: HTTP {}", res.status().as_u16()));
        }
        vars.insert("dataset_url", json!(file));

        let sub = &spec["submit"];
        let body = fill_optional(&sub["body"], &vars);
        let (status, v, text) = send(
            cx,
            pkg,
            key,
            "POST",
            sub["url"].as_str().unwrap_or_default(),
            Some(&body),
        )
        .await?;
        if status >= 300 {
            return Err(format!(
                "submit: HTTP {status}: {}",
                error_text(&v, Some("/detail"), &text)
            ));
        }
        let mut request = row.request.clone();
        for (k, p) in [
            ("request_id", "request_id"),
            ("status_url", "status_url"),
            ("response_url", "response_url"),
        ] {
            if let Some(x) = pointer(&v, sub[p].as_str()).and_then(Value::as_str) {
                request[k] = json!(x);
                vars.insert(k, json!(x));
            }
        }
        if request["request_id"].is_null() {
            return Err("submit: no request id in the answer".into());
        }
        transition(cx, &id, State::Queued, |t| t.request = request)?;
    }

    let st = &spec["status"];
    let every = Duration::from_secs(spec["poll_secs"].as_u64().unwrap_or(15));
    let done: Vec<&str> = st["done"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let failed: Vec<&str> = st["failed"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let mut errors = 0;
    let mut last_queue = None;
    loop {
        let current = db::training(&cx.db.lock().unwrap(), &id)
            .map_err(|e| e.to_string())?
            .and_then(|t| State::parse(&t.state));
        if current.is_none_or(State::finished) {
            return Ok(());
        }
        let url = fill_url(st["url"].as_str().unwrap_or_default(), &vars);
        match send(cx, pkg, key, "GET", &url, None).await {
            Err(e) => {
                errors += 1;
                if errors > 20 {
                    return Err(format!("status: {e}"));
                }
            }
            Ok((status, v, text)) => {
                errors = 0;
                let state = pointer(&v, st["state"].as_str())
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if failed.contains(&state) || status >= 400 {
                    return Err(format!(
                        "training failed: {}",
                        error_text(&v, st["error"].as_str(), &text)
                    ));
                }
                if done.contains(&state) {
                    break;
                }
                let queue = pointer(&v, st["queue"].as_str()).and_then(Value::as_u64);
                if queue != last_queue || current == Some(State::Queued) && queue.is_none() {
                    let to = match (current, queue) {
                        (Some(State::Queued), Some(_)) => State::Queued,
                        _ => State::Running,
                    };
                    transition(cx, &id, to, |t| {
                        t.request["progress"] =
                            queue.map_or(Value::Null, |q| json!({ "queue": q }));
                    })?;
                    last_queue = queue;
                }
            }
        }
        tokio::time::sleep(every).await;
    }

    transition(cx, &id, State::Downloading, |_| {})?;
    let res = &spec["result"];
    let url = fill_url(res["url"].as_str().unwrap_or_default(), &vars);
    let (status, v, text) = send(cx, pkg, key, "GET", &url, None).await?;
    let link = pointer(&v, res["lora_url"].as_str()).and_then(Value::as_str);
    let Some(link) = link.filter(|_| status < 300) else {
        return Err(format!(
            "training failed: {}",
            error_text(&v, res["error"].as_str().or(Some("/detail")), &text)
        ));
    };
    let lora = download(cx, &row, link).await?;
    transition(cx, &id, State::Succeeded, |t| t.lora_id = Some(lora))?;
    log::info!("training {id} succeeded");
    Ok(())
}

/// Saves the trained weights as a local LoRA (the provider link is kept as its URL) for the character.
async fn download(cx: &Ctx<'_>, row: &db::Training, link: &str) -> Result<String, String> {
    let mut res = cx
        .http
        .get(link)
        .timeout(Duration::from_secs(1800))
        .send()
        .await
        .map_err(|e| format!("download: {}", e.without_url()))?;
    if !res.status().is_success() {
        return Err(format!("download: HTTP {}", res.status().as_u16()));
    }
    let mut bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|e| format!("download: {}", e.without_url()))?
    {
        bytes.extend_from_slice(&chunk);
        if bytes.len() as u64 > loras::MAX_BYTES {
            return Err("download: the file is larger than 2 GB".into());
        }
    }
    save_lora(cx, row, &bytes, Some(link))
}

/// Checks and stores trained weights as a library LoRA linked to the run's character.
pub fn save_lora(
    cx: &Ctx<'_>,
    row: &db::Training,
    bytes: &[u8],
    link: Option<&str>,
) -> Result<String, String> {
    let file_name = format!("{}.safetensors", row.trigger_word);
    loras::check_safetensors(&file_name, bytes.len() as u64, bytes)?;
    std::fs::create_dir_all(&cx.loras_dir).map_err(|e| e.to_string())?;
    let id = uuid::Uuid::new_v4().to_string();
    let path = cx.loras_dir.join(format!("{id}.safetensors"));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    let entry = db::Lora {
        id,
        name: row.name.clone(),
        base_family: row.base_family.clone(),
        source_kind: "localFile".into(),
        url: link.map(str::to_owned),
        file_name: Some(file_name),
        file_path: Some(path.to_string_lossy().into_owned()),
        file_size: Some(bytes.len() as i64),
        router_asset_id: None,
        provider: None,
        provider_ref: None,
        trigger_words: vec![row.trigger_word.clone()],
        default_scale: 1.0,
        preview_asset_id: None,
        notes: format!("Trained at {} with {}.", row.provider, row.trainer),
        character_id: row.character_id.clone(),
        created_at: String::new(),
        updated_at: String::new(),
    };
    db::insert_lora(&cx.db.lock().unwrap(), &entry).map_err(|e| e.to_string())
}

/// After a restart: submitted runs are polled again; a run that was still uploading cannot continue.
pub fn resume(app: AppHandle) {
    let core = app.state::<Core>();
    let Ok(list) = db::trainings(&core.db.lock().unwrap()) else {
        return;
    };
    let cx = ctx(&app, &core);
    for t in list {
        if t.request["podId"].is_string() || t.request["pod"].is_object() {
            resume_pod(&app, &core, t);
            continue;
        }
        match State::parse(&t.state) {
            Some(State::Uploading) => {
                finish_failed(&cx, &t.id, "Ecru closed during the upload; start again")
            }
            // A local trainer process ends with Ecru.
            Some(State::Queued | State::Running | State::Downloading)
                if t.request["runDir"].is_string() =>
            {
                finish_failed(
                    &cx,
                    &t.id,
                    "Ecru closed during the local training; start again",
                )
            }
            Some(State::Queued | State::Running | State::Downloading) => {
                let Ok((pkg, spec)) = trainer(&core, &t.provider, &t.trainer) else {
                    finish_failed(&cx, &t.id, "the trainer is no longer available");
                    continue;
                };
                let Ok(Some(key)) = core.key_for(&pkg) else {
                    continue;
                };
                let handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    let core = handle.state::<Core>();
                    let cx = ctx(&handle, &core);
                    if let Err(e) = run(&cx, &pkg, &spec, &key, t.id.clone(), None).await {
                        finish_failed(&cx, &t.id, &e);
                    }
                });
            }
            _ => {}
        }
    }
}

/// After a restart, a rented-GPU run: unfinished ones continue (the cost limit still counts the
/// time Ecru was closed), a run that never got its pod fails, finished ones whose pod was not
/// deleted yet get deleted now.
fn resume_pod(app: &AppHandle, core: &Core, t: db::Training) {
    let cx = ctx(app, core);
    let state = State::parse(&t.state).unwrap_or(State::Failed);
    if !state.finished() && t.request["podId"].is_null() {
        finish_failed(
            &cx,
            &t.id,
            "Ecru closed before the pod was created; start again",
        );
        return;
    }
    if state.finished() && (t.request["podId"].is_null() || t.request["podTerminated"] == true) {
        return;
    }
    let Ok((pkg, spec)) = trainer(core, &t.provider, &t.trainer) else {
        log::error!(
            "training {}: its trainer is gone; delete pod {} by hand",
            t.id,
            t.request["podId"]
        );
        return;
    };
    let Ok(Some(key)) = core.key_for(&pkg) else {
        log::error!(
            "training {}: no key to reach pod {}",
            t.id,
            t.request["podId"]
        );
        return;
    };
    let secrets = pod_secrets(core, &spec);
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let core = handle.state::<Core>();
        let cx = ctx(&handle, &core);
        if state.finished() {
            crate::trainer_pod::finish(&cx, &pkg, &pod_api(&pkg), &key, &t.id).await;
        } else if let Err(e) =
            crate::trainer_pod::run(&cx, &pkg, &spec, &key, &t.id, None, &secrets).await
        {
            finish_failed(&cx, &t.id, &e);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn state_machine_allows_only_forward_moves() {
        use State::*;
        assert!(Uploading.can_go(Queued));
        assert!(Queued.can_go(Running) && Running.can_go(Running));
        assert!(Queued.can_go(Queued), "queue position updates");
        assert!(Running.can_go(Downloading) && Queued.can_go(Downloading));
        assert!(Downloading.can_go(Succeeded));
        for s in [Uploading, Queued, Running, Downloading] {
            assert!(s.can_go(Failed) && s.can_go(Cancelled), "{s:?}");
        }
        assert!(!Uploading.can_go(Running), "no submit skipped");
        assert!(
            !Running.can_go(Succeeded),
            "nothing succeeds without the download"
        );
        assert!(!Running.can_go(Queued));
        for s in [Succeeded, Failed, Cancelled] {
            assert!(s.finished());
            assert!(
                !s.can_go(Failed) && !s.can_go(Running),
                "finished runs stay finished"
            );
        }
        assert_eq!(State::parse("downloading"), Some(Downloading));
        assert_eq!(State::parse(Downloading.as_str()), Some(Downloading));
        assert_eq!(State::parse("weird"), None);
    }

    #[test]
    fn local_presets_need_their_gpu_memory() {
        let flux = json!({ "name": "FLUX.1 dev LoRA (local)", "vram_gb": 24 });
        let e = vram_fit(&flux, Some(12)).unwrap_err();
        assert!(
            e.contains("24 GB") && e.contains("12 GB") && e.contains("RunPod"),
            "{e}"
        );
        assert!(vram_fit(&flux, Some(24)).is_ok());
        assert!(
            vram_fit(&flux, None).is_ok(),
            "unknown memory: the user decides"
        );
        assert!(vram_fit(&json!({}), Some(8)).is_ok(), "no minimum declared");
        // The bundled engine's local trainers: SDXL fits 12 GB, FLUX.1, Krea 2 and Z-Image do not.
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../engines");
        let local = crate::engines::Engines::load(&root, std::path::Path::new("/none"))
            .trainers(&json!({ "engines": ["ai-toolkit"] }), false);
        let fits = |id: &str| {
            let s = local.iter().find(|t| t["id"] == id).unwrap();
            vram_fit(s, Some(12)).is_ok()
        };
        assert!(fits("ai-toolkit:sdxl") && fits("ai-toolkit:sd1"));
        for id in [
            "ai-toolkit:flux",
            "ai-toolkit:krea2",
            "ai-toolkit:zimage_turbo",
            "ai-toolkit:wan22_14b",
        ] {
            assert!(!fits(id), "{id}");
        }
    }

    #[test]
    fn estimates_per_run_and_per_step() {
        let run = json!({ "price": { "usd": 2.0, "per": "run" } });
        assert_eq!(estimate(&run, Some(5000)), Some(2.0));
        let step = json!({ "price": { "usd": 0.00226, "per": "step", "min_usd": 0.226 }, "steps": { "default": 1000, "min": 100, "max": 10000 } });
        assert_eq!(estimate(&step, None), Some(2.26));
        assert_eq!(estimate(&step, Some(10)), Some(0.226), "minimum price");
        assert_eq!(steps_for(&step, Some(50_000)), Some(10_000));
        assert_eq!(steps_for(&step, Some(5)), Some(100));
        assert_eq!(steps_for(&step, None), Some(1000));
        assert_eq!(estimate(&json!({}), None), None);
    }

    #[test]
    fn fills_whole_placeholders() {
        let vars = HashMap::from([
            ("dataset_url", json!("https://x/d.zip")),
            ("steps", json!(1000)),
        ]);
        let body = json!({ "images_data_url": "{{dataset_url}}", "steps": "{{steps}}", "keep": "a {{steps}} b", "n": 3 });
        assert_eq!(
            fill(&body, &vars),
            json!({ "images_data_url": "https://x/d.zip", "steps": 1000, "keep": "a {{steps}} b", "n": 3 })
        );
        let u = HashMap::from([("status_url", json!("https://q/s"))]);
        assert_eq!(fill_url("{{status_url}}", &u), "https://q/s");
    }

    #[test]
    fn optional_placeholders_drop_out_of_provider_bodies() {
        let vars = HashMap::from([("steps", json!(1000)), ("lr", json!(0.0002))]);
        let body = json!({ "steps": "{{steps}}", "learning_rate": "{{lr}}", "resolution": "{{resolution}}", "fixed": "content" });
        assert_eq!(
            fill_optional(&body, &vars),
            json!({ "steps": 1000, "learning_rate": 0.0002, "fixed": "content" })
        );
    }

    #[test]
    fn run_vars_carry_cadence_samples_and_advanced_values() {
        assert_eq!(save_every(1500), 400);
        assert_eq!(save_every(2000), 500);
        assert_eq!(save_every(100), 50);
        assert!(
            sample_prompts("mara_tw", "tags")[0]
                .starts_with("mara_tw, portrait, looking at viewer")
        );
        assert!(sample_prompts("mara_tw", "natural")[0].contains("portrait photo"));
        let row = db::Training {
            id: "x".into(),
            character_id: None,
            provider: "runpod".into(),
            trainer: "ai-toolkit:sdxl".into(),
            name: "n".into(),
            trigger_word: "mara_tw".into(),
            base_family: "sdxl".into(),
            state: "uploading".into(),
            request: json!({ "steps": 1200, "captionStyle": "tags", "advanced": { "rank": 32, "lr": 0.0002 } }),
            estimate_usd: None,
            error: None,
            lora_id: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let mut vars = HashMap::new();
        run_vars(&row, &mut vars);
        assert_eq!(vars["steps"], 1200);
        assert_eq!(vars["save_every"], 300);
        assert_eq!(vars["rank"], 32);
        assert_eq!(vars["lr"], 0.0002);
        assert!(!vars.contains_key("resolution"), "unset: the defaults stay");
        assert!(
            vars["sample_prompts"][0]
                .as_str()
                .unwrap()
                .contains("looking at viewer")
        );
        assert_eq!(
            check_advanced(&json!({ "rank": 16, "resolution": 768 })).unwrap(),
            json!({ "rank": 16, "resolution": 768 })
        );
        assert!(check_advanced(&json!({ "rank": 0 })).is_err());
        assert!(check_advanced(&json!({ "lr": 0.5 })).is_err());
        assert!(check_advanced(&json!({ "resolution": 4096 })).is_err());
    }

    #[test]
    fn step_files_and_civitai_refusals() {
        assert_eq!(file_step("1733923000123_000000250_0.jpg"), Some(250));
        assert_eq!(file_step("mara_tw_000000500.safetensors"), Some(500));
        assert_eq!(file_step("mara_tw.safetensors"), None);
        assert_eq!(file_step("notes.txt"), None);
        assert!(civitai_refused(200, false, "X").is_ok());
        assert!(
            civitai_refused(401, false, "X")
                .unwrap_err()
                .contains("Civitai API key")
        );
        assert!(
            civitai_refused(403, true, "X")
                .unwrap_err()
                .contains("Early Access")
        );
    }

    #[test]
    fn captions_start_with_the_trigger_word_once() {
        assert_eq!(
            caption_with_trigger("a woman in a red coat", "mara_tw"),
            "mara_tw, a woman in a red coat"
        );
        assert_eq!(
            caption_with_trigger("mara_tw, a woman", "mara_tw"),
            "mara_tw, a woman"
        );
        assert_eq!(
            caption_with_trigger("photo of MARA_TW smiling", "mara_tw"),
            "photo of MARA_TW smiling"
        );
        assert_eq!(caption_with_trigger("  ", "mara_tw"), "mara_tw");
        assert_eq!(caption_with_trigger("x", " "), "x");
        let once = caption_with_trigger("a", "t");
        assert_eq!(caption_with_trigger(&once, "t"), once, "idempotent");
    }

    #[test]
    fn dataset_zip_pairs_images_with_captions() {
        let items = vec![
            DatasetItem {
                ext: "png".into(),
                bytes: b"\x89PNG one".to_vec(),
                caption: "standing, studio light".into(),
            },
            DatasetItem {
                ext: "jpg".into(),
                bytes: b"\xff\xd8 two".to_vec(),
                caption: "mara_tw smiling".into(),
            },
        ];
        let zip = dataset_zip(&items, "mara_tw").unwrap();
        let mut a = zip::ZipArchive::new(Cursor::new(zip)).unwrap();
        let names: Vec<String> = (0..a.len())
            .map(|i| a.by_index(i).unwrap().name().unwrap().to_string())
            .collect();
        assert_eq!(names, ["0001.png", "0001.txt", "0002.jpg", "0002.txt"]);
        let read = |a: &mut zip::ZipArchive<Cursor<Vec<u8>>>, n: &str| {
            let mut s = Vec::new();
            a.by_name(n).unwrap().read_to_end(&mut s).unwrap();
            s
        };
        assert_eq!(read(&mut a, "0001.txt"), b"mara_tw, standing, studio light");
        assert_eq!(read(&mut a, "0002.txt"), b"mara_tw smiling");
        assert_eq!(read(&mut a, "0002.jpg"), b"\xff\xd8 two");
        assert_eq!(ext_of(Some("image/webp"), "/x/a.bin"), "webp");
        assert_eq!(ext_of(None, "/x/a.PNG"), "png");
    }

    fn zip_of(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut z = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (n, b) in files {
            if n.ends_with('/') {
                z.add_directory(*n, zip::write::SimpleFileOptions::default())
                    .unwrap();
            } else {
                z.start_file(*n, zip::write::SimpleFileOptions::default())
                    .unwrap();
                z.write_all(b).unwrap();
            }
        }
        z.finish().unwrap().into_inner()
    }

    const BIG: ZipLimits = ZipLimits {
        images: 300,
        image_bytes: 50 << 20,
        total_bytes: 2 << 30,
    };

    #[test]
    fn dataset_zip_import_round_trips_the_export() {
        let items = vec![
            DatasetItem {
                ext: "png".into(),
                bytes: b"\x89PNG one".to_vec(),
                caption: "standing, studio light".into(),
            },
            DatasetItem {
                ext: "jpg".into(),
                bytes: b"\xff\xd8 two".to_vec(),
                caption: "smiling".into(),
            },
        ];
        let zip = dataset_zip(&items, "mara_tw").unwrap();
        let got = scan_dataset_zip(Cursor::new(zip.clone()), &BIG).unwrap();
        assert_eq!(
            got,
            [
                ZipEntry {
                    index: 0,
                    name: "0001.png".into(),
                    caption: Some("mara_tw, standing, studio light".into()),
                },
                ZipEntry {
                    index: 2,
                    name: "0002.jpg".into(),
                    caption: Some("mara_tw, smiling".into()),
                },
            ]
        );
        assert_eq!(
            read_zip_entry(Cursor::new(zip), 2, 1 << 20).unwrap(),
            b"\xff\xd8 two"
        );
    }

    #[test]
    fn dataset_zip_import_skips_junk_and_never_uses_paths() {
        let zip = zip_of(&[
            ("set/", b""),
            ("set/b.WEBP", b"w"),
            ("set/a.jpeg", b"j"),
            ("set/a.txt", b"  at the beach \n"),
            ("__MACOSX/set/._a.jpeg", b"x"),
            (".hidden.png", b"x"),
            ("set/.DS_Store", b"x"),
            ("../../evil.png", b"e"),
            ("notes.md", b"x"),
            ("set/empty.txt", b""),
            ("noext", b"x"),
        ]);
        let got = scan_dataset_zip(Cursor::new(zip), &BIG).unwrap();
        let names: Vec<_> = got.iter().map(|e| e.name.as_str()).collect();
        // `..` counts as a dot entry and is skipped; the library only ever gets bytes and a name.
        assert_eq!(names, ["a.jpeg", "b.WEBP"]);
        assert_eq!(got[0].caption.as_deref(), Some("at the beach"));
        assert_eq!(got[1].caption, None);
    }

    #[test]
    fn dataset_zip_import_limits() {
        let lim = ZipLimits {
            images: 2,
            image_bytes: 4,
            total_bytes: 6,
        };
        let three = zip_of(&[("a.png", b"1"), ("b.png", b"2"), ("c.png", b"3")]);
        assert!(
            scan_dataset_zip(Cursor::new(three), &lim)
                .unwrap_err()
                .contains("more than 2 images")
        );
        let big = zip_of(&[("a.png", b"12345")]);
        assert!(
            scan_dataset_zip(Cursor::new(big.clone()), &lim)
                .unwrap_err()
                .contains("larger than")
        );
        assert!(read_zip_entry(Cursor::new(big), 0, 4).is_err());
        let total = zip_of(&[("a.png", b"1234"), ("b.png", b"1234")]);
        assert!(
            scan_dataset_zip(Cursor::new(total), &lim)
                .unwrap_err()
                .contains("add up")
        );
        assert!(
            scan_dataset_zip(Cursor::new(zip_of(&[("a.txt", b"x")])), &lim)
                .unwrap_err()
                .contains("no jpg")
        );
        assert!(scan_dataset_zip(Cursor::new(b"nope".to_vec()), &lim).is_err());
    }
}
