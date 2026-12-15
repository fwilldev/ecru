//! Training engines and user base models: no per-model trainer list.
//!
//! - **Engines** (`engines/<id>/engine.yaml`, bundled and in `<app data>/engines/`): a trainer program
//!   (ai-toolkit, musubi-tuner) with the architectures it can train, each with a config/CLI template,
//!   companion files, defaults, VRAM and speed figures, and how it runs in a pod or on this computer.
//!   A user folder with only `architectures` adds to the bundled engine of the same id.
//! - **Architectures** (`engines/architectures.yaml`): Ecru's vocabulary (`flux.1`, `krea-2`, `sdxl`, …)
//!   with the LoRA base family and the signals that detect it (diffusers pipeline class, safetensors
//!   key names and shapes, names).
//! - **Base models**: entries the user adds by Hugging Face repo / file, URL, local file or Civitai
//!   checkpoint; Ecru detects the architecture and the user confirms. Starters (`engines/starters.yaml`)
//!   are pre-filled entries; `engines/base-models.yaml` maps Civitai's base-model names to architectures
//!   and default starters (the wizard's first step, and a Civitai checkpoint's `baseModel`).
//!
//! A training package lists the engines it runs (`training.yaml` `engines`); its trainers are
//! synthesized per engine architecture (`<engine>:<arch key>`) and the run gets the base model.

use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const ENGINE_SCHEMA: &str = include_str!("../../config/schemas/engine.schema.json");

static VALIDATOR: std::sync::LazyLock<jsonschema::Validator> = std::sync::LazyLock::new(|| {
    jsonschema::draft202012::new(&serde_json::from_str(ENGINE_SCHEMA).expect("schema is JSON"))
        .expect("schema compiles")
});

#[derive(Debug, Default, Clone)]
pub struct Engines {
    /// engine id → definition, every architecture carrying `_dir` (where its template lives).
    pub engines: BTreeMap<String, Value>,
    pub archs: BTreeMap<String, Value>,
    pub starters: Vec<Value>,
    /// base-models.yaml: Civitai base-model name → architecture, group, starter, caption style.
    pub base_models: Vec<Value>,
    pub errors: Vec<String>,
}

fn read_yaml(path: &Path) -> Result<Option<Value>, String> {
    match std::fs::read_to_string(path) {
        Ok(t) => serde_yaml_ng::from_str(&t)
            .map(Some)
            .map_err(|e| format!("{}: {e}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{}: {e}", path.display())),
    }
}

impl Engines {
    /// Bundled engines, then the user's: a user `engine.yaml` with `pod` or `local` replaces the
    /// bundled engine; one with only `architectures` adds to (or overrides archs of) it.
    pub fn load(builtin: &Path, user: &Path) -> Engines {
        let mut out = Engines::default();
        for root in [builtin, user] {
            match read_yaml(&root.join("architectures.yaml")) {
                Ok(Some(v)) => {
                    for (k, a) in v["architectures"].as_object().into_iter().flatten() {
                        out.archs.insert(k.clone(), a.clone());
                    }
                }
                Ok(None) => {}
                Err(e) => out.errors.push(e),
            }
            match read_yaml(&root.join("base-models.yaml")) {
                Ok(Some(v)) => {
                    for s in v["base_models"].as_array().into_iter().flatten() {
                        match out.base_models.iter_mut().find(|x| x["name"] == s["name"]) {
                            Some(x) => *x = s.clone(),
                            None => out.base_models.push(s.clone()),
                        }
                    }
                }
                Ok(None) => {}
                Err(e) => out.errors.push(e),
            }
            match read_yaml(&root.join("starters.yaml")) {
                Ok(Some(v)) => {
                    for s in v["base_models"].as_array().into_iter().flatten() {
                        out.starters.retain(|x| x["id"] != s["id"]);
                        out.starters.push(s.clone());
                    }
                }
                Ok(None) => {}
                Err(e) => out.errors.push(e),
            }
            let mut dirs: Vec<PathBuf> = std::fs::read_dir(root)
                .into_iter()
                .flatten()
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.join("engine.yaml").is_file())
                .collect();
            dirs.sort();
            for dir in dirs {
                let file = dir.join("engine.yaml");
                let def = match read_yaml(&file) {
                    Ok(Some(v)) => v,
                    Ok(None) => continue,
                    Err(e) => {
                        out.errors.push(e);
                        continue;
                    }
                };
                let errs: Vec<String> = VALIDATOR
                    .iter_errors(&def)
                    .take(5)
                    .map(|e| format!("{}: {}: {e}", file.display(), e.instance_path()))
                    .collect();
                if !errs.is_empty() {
                    out.errors.extend(errs);
                    continue;
                }
                out.add(def, &dir);
            }
        }
        out
    }

    fn add(&mut self, mut def: Value, dir: &Path) {
        let id = def["id"].as_str().unwrap_or_default().to_owned();
        let d = json!(dir.to_string_lossy());
        for (_, a) in def["architectures"].as_object_mut().into_iter().flatten() {
            a["_dir"] = d.clone();
        }
        let full = def.get("pod").is_some() || def.get("local").is_some();
        match self.engines.get_mut(&id) {
            Some(base) if !full => {
                for (k, a) in def["architectures"].as_object().into_iter().flatten() {
                    base["architectures"][k] = a.clone();
                }
            }
            _ => {
                def["_dir"] = d;
                self.engines.insert(id, def);
            }
        }
    }

    /// The trainers a package offers: one per architecture of each engine it lists (`pod` packages
    /// use the engine's `pod` section, `local` ones its `local` section). Unknown architectures are
    /// skipped (the engine names an arch Ecru has no vocabulary entry for).
    pub fn trainers(&self, training: &Value, pod: bool) -> Vec<Value> {
        let mut out = Vec::new();
        for id in training["engines"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            let Some(engine) = self.engines.get(id) else {
                continue;
            };
            let section = if pod { "pod" } else { "local" };
            if engine.get(section).is_none() {
                continue;
            }
            for (key, a) in engine["architectures"].as_object().into_iter().flatten() {
                let Some(arch) = a["arch"].as_str().and_then(|x| self.archs.get(x)) else {
                    continue;
                };
                out.push(trainer_spec(training, engine, key, a, arch, pod));
            }
        }
        out
    }

    /// Engines that train an architecture, or the message the wizard shows when none does.
    pub fn engines_for(&self, arch: &str) -> Result<Vec<String>, String> {
        let Some(a) = self.archs.get(arch) else {
            return Err(format!(
                "Ecru does not know the architecture `{arch}`; describe it in engines/architectures.yaml of your engines folder"
            ));
        };
        let list: Vec<String> = self
            .engines
            .iter()
            .filter(|(_, e)| {
                e["architectures"]
                    .as_object()
                    .into_iter()
                    .flatten()
                    .any(|(_, x)| x["arch"] == arch)
            })
            .map(|(id, _)| id.clone())
            .collect();
        if list.is_empty() {
            return Err(format!(
                "No training engine trains {} yet; add it to an engine in your engines folder (docs/training.md)",
                a["name"].as_str().unwrap_or(arch)
            ));
        }
        Ok(list)
    }

    /// The base-models.yaml entry of a Civitai base-model name (`Pony`, `SDXL 1.0`, …).
    pub fn civitai_base(&self, name: &str) -> Option<&Value> {
        self.base_models.iter().find(|b| {
            b["name"]
                .as_str()
                .is_some_and(|n| n.eq_ignore_ascii_case(name.trim()))
        })
    }
}

/// One synthesized trainer (the shape training.yaml trainers have, plus `engine`, `arch`, `sources`).
fn trainer_spec(
    training: &Value,
    engine: &Value,
    key: &str,
    a: &Value,
    arch: &Value,
    pod: bool,
) -> Value {
    // An architecture's own template sits next to its definition, the engine default next to the engine.
    let (dir, template) = match a["template"].as_str() {
        Some(t) => (a["_dir"].as_str(), t),
        None => (
            engine["_dir"].as_str(),
            engine["template"].as_str().unwrap_or_default(),
        ),
    };
    let dir = PathBuf::from(dir.unwrap_or_default());
    let mut vars = engine["defaults"].clone();
    if !vars.is_object() {
        vars = json!({});
    }
    if let Some(r) = arch.get("resolution") {
        vars["resolution"] = r.clone();
    }
    for (k, v) in a["vars"].as_object().into_iter().flatten() {
        vars[k] = v.clone();
    }
    let engine_name = engine["name"].as_str().unwrap_or_default();
    let arch_name = arch["name"].as_str().unwrap_or_default();
    let images = a
        .get("images")
        .or(engine.get("images"))
        .cloned()
        .unwrap_or(json!([]));
    let output = a
        .get("output")
        .or(engine.get("output"))
        .cloned()
        .unwrap_or(Value::Null);
    let common = json!({
        "config": dir.join(template).to_string_lossy(),
        "set": a.get("set").cloned().unwrap_or(Value::Null),
        "vars": vars,
        "output": output,
        "images": images,
        "companions": a.get("companions").cloned().unwrap_or(json!([])),
        "samples": engine.get("samples").cloned().unwrap_or(Value::Null),
        "checkpoints": engine.get("checkpoints").cloned().unwrap_or(Value::Null),
    });
    let mut spec = json!({
        "id": format!("{}:{key}", engine["id"].as_str().unwrap_or_default()),
        "name": format!("{arch_name} LoRA · {engine_name}"),
        "engine": engine["id"],
        "engine_arch": key,
        "arch": a["arch"],
        "variant": a.get("variant").cloned().unwrap_or(Value::Null),
        "base_family": arch["base_family"],
        "sources": a.get("sources").cloned().unwrap_or(json!(["hf_repo"])),
        "repo_file": a.get("repo_file").cloned().unwrap_or(Value::Null),
        "docs": engine["docs"],
        "min_images": a["min_images"].as_u64().unwrap_or(4),
        "steps": a["steps"],
        "vram_gb": a["vram_gb"],
        "vram_note": a.get("vram_note").cloned().unwrap_or(Value::Null),
        "dataset_note": a.get("dataset_note").cloned().unwrap_or(Value::Null),
    });
    if pod {
        let mut p = engine["pod"].clone();
        for (k, v) in common.as_object().into_iter().flatten() {
            p[k] = v.clone();
        }
        for (k, v) in a["pod"].as_object().into_iter().flatten() {
            p[k] = v.clone();
        }
        let need = a["vram_gb"].as_u64().unwrap_or(24);
        p["min_vram_gb"] = json!(need);
        p["default_gpu"] = json!(default_gpu(&training["pod_api"], need));
        p["env_keys"] = json!(["HF_TOKEN", "CIVITAI_API_KEY"]);
        spec["pod"] = p;
        spec["poll_secs"] = training["pod_api"]["poll_secs"].clone();
    } else {
        let mut l = engine["local"].clone();
        for (k, v) in common.as_object().into_iter().flatten() {
            l[k] = v.clone();
        }
        spec["local"] = l;
        spec["price"] = json!({ "usd": 0, "per": "run" });
    }
    spec
}

/// The package's GPU for a memory need: `default_gpus` is a list of [GB, GPU id], first that fits.
fn default_gpu(pod_api: &Value, need: u64) -> Value {
    pod_api["default_gpus"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|e| e[0].as_u64().unwrap_or(0) >= need)
        .map(|e| e[1].clone())
        .unwrap_or(Value::Null)
}

/// Objects merge by key, lists of objects by index, everything else is replaced.
pub fn deep_merge(base: &mut Value, over: &Value) {
    match (base, over) {
        (Value::Object(b), Value::Object(o)) => {
            for (k, v) in o {
                match b.get_mut(k) {
                    Some(slot) => deep_merge(slot, v),
                    None => {
                        b.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        (Value::Array(b), Value::Array(o)) if o.iter().all(Value::is_object) && !o.is_empty() => {
            for (i, v) in o.iter().enumerate() {
                match b.get_mut(i) {
                    Some(slot) => deep_merge(slot, v),
                    None => b.push(v.clone()),
                }
            }
        }
        (b, o) => *b = o.clone(),
    }
}

/// The config file a run writes: a YAML template gets the architecture's `set` merged in and every
/// whole-string placeholder replaced; a script template (`.sh`) gets plain `{{name}}` replacement.
pub fn render_config(section: &Value, vars: &HashMap<&str, Value>) -> Result<String, String> {
    let template = section["config"].as_str().unwrap_or_default();
    let text = std::fs::read_to_string(template)
        .map_err(|e| format!("config template {template}: {e}"))?;
    // Configs run on a Linux pod: a Windows checkout (CRLF) breaks bash (`set: pipefail\r`).
    let text = lf(&text);
    if template.ends_with(".sh") {
        // Twice: a placeholder's value may itself hold placeholders (`--dit "{{base_model}}"`).
        let once = crate::trainer_local::fill_text(&text, vars);
        return Ok(crate::trainer_local::fill_text(&once, vars));
    }
    let mut v: Value = serde_yaml_ng::from_str(&text).map_err(|e| format!("{template}: {e}"))?;
    if section["set"].is_object() {
        deep_merge(&mut v, &section["set"]);
    }
    let v = crate::training::fill(&v, vars);
    serde_yaml_ng::to_string(&v).map_err(|e| e.to_string())
}

/// Unix line endings for text that runs on a Linux pod, whatever the checkout or user editor wrote.
pub fn lf(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

/// The run's placeholders from the section's `vars` (rank, lr, …) under the fixed ones.
pub fn section_vars<'a>(section: &'a Value, vars: &mut HashMap<&'a str, Value>) {
    for (k, v) in section["vars"].as_object().into_iter().flatten() {
        vars.entry(k.as_str()).or_insert_with(|| v.clone());
    }
}

/* Base models */

/// Where a base model comes from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Source {
    /// A Hugging Face repo in diffusers layout (trainers download it themselves).
    HfRepo {
        repo: String,
    },
    /// One file of a Hugging Face repo (a checkpoint or a DiT file).
    HfFile {
        repo: String,
        file: String,
    },
    Url {
        url: String,
    },
    /// A file on this computer (local trainers only).
    File {
        path: String,
    },
    /// A Civitai model version's file (downloaded with the Civitai key when it needs a login).
    Civitai {
        #[serde(default)]
        model_id: Option<u64>,
        version_id: u64,
        file: String,
        url: String,
    },
}

impl Source {
    pub fn kind(&self) -> &'static str {
        match self {
            Source::HfRepo { .. } => "hf_repo",
            // Single files reach a trainer as a local file (prefetched into the pod or local).
            Source::HfFile { .. }
            | Source::Url { .. }
            | Source::File { .. }
            | Source::Civitai { .. } => "file",
        }
    }

    pub fn file_name(&self) -> Option<String> {
        let s = match self {
            Source::HfRepo { .. } => return None,
            Source::HfFile { file, .. } => file.as_str(),
            Source::Url { url } => url.split(['?', '#']).next().unwrap_or(url),
            Source::File { path } => path.as_str(),
            Source::Civitai { file, .. } => file.as_str(),
        };
        s.rsplit(['/', '\\'])
            .next()
            .filter(|n| !n.is_empty())
            .map(str::to_owned)
    }

    /// The download URL of a single file.
    pub fn url(&self) -> Option<String> {
        match self {
            Source::HfFile { repo, file } => {
                Some(format!("https://huggingface.co/{repo}/resolve/main/{file}"))
            }
            Source::Url { url } | Source::Civitai { url, .. } => Some(url.clone()),
            _ => None,
        }
    }
}

/// A Civitai checkpoint reference: a model page (`civitai.com/models/<id>[?modelVersionId=<v>]`), an
/// AIR URN (`urn:air:<eco>:checkpoint:civitai:<model>@<version>`), a download link
/// (`civitai.com/api/download/models/<version>`), `civitai:<version>` or a bare version id. Returns
/// (model id, version id); `None` when it is not Civitai.
pub fn parse_civitai(raw: &str) -> Option<(Option<u64>, Option<u64>)> {
    let s = raw.trim();
    let num = |x: &str| x.parse::<u64>().ok();
    if let Some(rest) = s.strip_prefix("urn:air:") {
        let tail = rest.split(":civitai:").nth(1)?;
        let (m, v) = tail
            .split_once('@')
            .map_or((tail, None), |(m, v)| (m, Some(v)));
        return Some((num(m), v.and_then(num)));
    }
    if let Some(v) = s.strip_prefix("civitai:") {
        return num(v.trim()).map(|v| (None, Some(v)));
    }
    if !s.is_empty() && s.len() <= 12 && s.chars().all(|c| c.is_ascii_digit()) {
        return Some((None, num(s)));
    }
    let rest = s
        .strip_prefix("https://")
        .or_else(|| s.strip_prefix("http://"))?
        .trim_start_matches("www.");
    let rest = rest
        .strip_prefix("civitai.com/")
        .or_else(|| rest.strip_prefix("civitai.red/"))?;
    let (path, query) = rest.split_once('?').unwrap_or((rest, ""));
    let query_version = query
        .split('&')
        .find_map(|kv| kv.strip_prefix("modelVersionId="))
        .and_then(num);
    let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
    match parts.as_slice() {
        ["api", "download", "models", v, ..] => Some((None, num(v))),
        ["models", m, ..] => Some((num(m), query_version)),
        _ => None,
    }
}

/// `org/repo`, `org/repo/path/file.safetensors`, a huggingface.co page or resolve URL, another
/// http(s) URL, or a local path.
pub fn parse_source(raw: &str) -> Result<Source, String> {
    let s = raw.trim().trim_end_matches('/');
    if s.is_empty() {
        return Err("enter a Hugging Face repo (org/name), a file URL or a local file".into());
    }
    if let Some(rest) = s
        .strip_prefix("https://huggingface.co/")
        .or_else(|| s.strip_prefix("http://huggingface.co/"))
    {
        let parts: Vec<&str> = rest.split('/').collect();
        if parts.len() < 2 {
            return Err(format!("`{s}` is not a Hugging Face model page"));
        }
        let repo = format!("{}/{}", parts[0], parts[1]);
        return match parts.get(2) {
            Some(&"blob" | &"resolve") if parts.len() > 4 => Ok(Source::HfFile {
                repo,
                file: parts[4..]
                    .join("/")
                    .split('?')
                    .next()
                    .unwrap_or("")
                    .to_owned(),
            }),
            Some(&"tree") | None => Ok(Source::HfRepo { repo }),
            _ => Err(format!("`{s}` is not a Hugging Face model or file page")),
        };
    }
    if s.starts_with("https://") || s.starts_with("http://") {
        return Ok(Source::Url { url: s.to_owned() });
    }
    let local = Path::new(s);
    if local.is_absolute() || s.starts_with('~') || s.contains('\\') {
        return Ok(Source::File { path: s.to_owned() });
    }
    let parts: Vec<&str> = s.split('/').collect();
    let ok = |p: &str| {
        !p.is_empty()
            && p.chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
    };
    match parts.as_slice() {
        [o, r] if ok(o) && ok(r) => Ok(Source::HfRepo {
            repo: format!("{o}/{r}"),
        }),
        [o, r, rest @ ..] if ok(o) && ok(r) => Ok(Source::HfFile {
            repo: format!("{o}/{r}"),
            file: rest.join("/"),
        }),
        _ => Err(format!(
            "`{s}` is neither org/repo, a URL nor an absolute file path"
        )),
    }
}

/// Tensor names and shapes plus `__metadata__` from a safetensors header (the JSON after the
/// 8-byte length).
pub fn parse_header(json_bytes: &[u8]) -> Result<(BTreeMap<String, Vec<u64>>, Value), String> {
    let v: Value =
        serde_json::from_slice(json_bytes).map_err(|e| format!("not a safetensors header: {e}"))?;
    let obj = v.as_object().ok_or("not a safetensors header")?;
    let mut keys = BTreeMap::new();
    for (k, t) in obj {
        if k == "__metadata__" {
            continue;
        }
        let shape = t["shape"]
            .as_array()
            .map(|s| s.iter().filter_map(Value::as_u64).collect())
            .unwrap_or_default();
        keys.insert(k.clone(), shape);
    }
    Ok((keys, v.get("__metadata__").cloned().unwrap_or(Value::Null)))
}

/// Key prefixes of full checkpoints and wrappers, removed before matching.
const PREFIXES: [&str; 5] = [
    "model.diffusion_model.",
    "model.model.",
    "diffusion_model.",
    "transformer.",
    "model.",
];

fn strip(key: &str) -> &str {
    PREFIXES
        .iter()
        .find_map(|p| key.strip_prefix(p))
        .unwrap_or(key)
}

/// What detection looks at.
#[derive(Debug, Default, Clone, Serialize)]
pub struct Evidence {
    /// Repo id, file name, `base_model` entries, tags: matched by `names`.
    pub names: Vec<String>,
    /// diffusers pipeline / transformer class names (model_index.json, config.json).
    pub classes: Vec<String>,
    #[serde(skip)]
    pub keys: BTreeMap<String, Vec<u64>>,
    /// Hugging Face `base_model` entries (stronger than plain names).
    pub base_models: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub arch: String,
    pub name: String,
    pub base_family: String,
    pub score: u32,
    pub reasons: Vec<String>,
    /// e.g. `turbo` from a name, so an engine can pick its matching variant.
    pub variant: Option<String>,
}

/// Lowercase without separators, so `FLUX.1-Krea-dev`, `flux1_krea_dev` and `flux 1 krea dev` match
/// the same pattern.
pub fn norm(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn name_hit(patterns: &[String], name: &str, excluded: &[String]) -> bool {
    let n = norm(name);
    patterns.iter().any(|p| n.contains(p.as_str()))
        && !excluded.iter().any(|x| n.contains(x.as_str()))
}

/// One `keys` rule: every `all` key, at least one `any` key (if given), no `none` key, and the
/// `shape` conditions ({key, dim, eq}) on the stripped key set.
fn keys_match(rule: &Value, keys: &BTreeMap<&str, &Vec<u64>>) -> bool {
    let list = |k: &str| -> Vec<&str> {
        rule[k]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect()
    };
    let has = |k: &str| keys.contains_key(k);
    let all = list("all");
    let any = list("any");
    if all.is_empty() && any.is_empty() {
        return false;
    }
    all.iter().all(|k| has(k))
        && (any.is_empty() || any.iter().any(|k| has(k)))
        && !list("none").iter().any(|k| has(k))
        && rule["shape"].as_array().into_iter().flatten().all(|s| {
            let dim = s["dim"].as_u64().unwrap_or(0) as usize;
            keys.get(s["key"].as_str().unwrap_or_default())
                .and_then(|sh| sh.get(dim))
                .is_some_and(|d| {
                    s["eq"].as_u64().is_none_or(|e| *d == e)
                        && s["min"].as_u64().is_none_or(|m| *d >= m)
                        && s["max"].as_u64().is_none_or(|m| *d <= m)
                })
        })
}

/// Architecture candidates, best first: diffusers classes and key rules count 3, a `base_model`
/// that names the architecture 2, a plain name 1. Only architectures with some evidence are listed.
pub fn detect(archs: &BTreeMap<String, Value>, ev: &Evidence) -> Vec<Candidate> {
    let keys: BTreeMap<&str, &Vec<u64>> = ev.keys.iter().map(|(k, v)| (strip(k), v)).collect();
    let mut out: Vec<Candidate> = archs
        .iter()
        .filter_map(|(id, a)| {
            let d = &a["detect"];
            let mut score = 0;
            let mut reasons = Vec::new();
            if let Some(c) = ev.classes.iter().find(|c| {
                d["classes"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|x| x.as_str() == Some(c.as_str()))
            }) {
                score += 3;
                reasons.push(format!("diffusers class {c}"));
            }
            if !keys.is_empty()
                && d["keys"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|r| keys_match(r, &keys))
            {
                score += 3;
                reasons.push("weight names".into());
            }
            let pats = |k: &str| -> Vec<String> {
                d[k].as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|x| x.as_str().map(norm))
                    .collect()
            };
            let (names, not) = (pats("names"), pats("not_names"));
            if let Some(b) = ev.base_models.iter().find(|b| name_hit(&names, b, &not)) {
                score += 2;
                reasons.push(format!("base model {b}"));
            } else if let Some(n) = ev.names.iter().find(|n| name_hit(&names, n, &not)) {
                score += 1;
                reasons.push(format!("name {n}"));
            }
            (score > 0).then(|| Candidate {
                arch: id.clone(),
                name: a["name"].as_str().unwrap_or(id).to_owned(),
                base_family: a["base_family"].as_str().unwrap_or(id).to_owned(),
                score,
                reasons,
                variant: a["variants"].as_object().and_then(|vs| {
                    vs.iter()
                        .find(|(_, p)| {
                            p.as_str().is_some_and(|p| {
                                ev.names.iter().any(|n| norm(n).contains(&norm(p)))
                            })
                        })
                        .map(|(k, _)| k.clone())
                }),
            })
        })
        .collect();
    out.sort_by(|a, b| b.score.cmp(&a.score).then(a.arch.cmp(&b.arch)));
    out
}

/// Detection evidence from a Hugging Face model record (`/api/models/<repo>`): `diffusers:<Class>`
/// tags, `base_model` (card and `base_model:` tags), the repo id and an optional file name.
pub fn evidence_from_hf(v: &Value, file: Option<&str>) -> Evidence {
    let mut ev = Evidence::default();
    if let Some(id) = v["id"].as_str() {
        ev.names.push(id.to_owned());
    }
    if let Some(f) = file {
        ev.names.push(f.to_owned());
    }
    for t in v["tags"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        if let Some(c) = t.strip_prefix("diffusers:") {
            ev.classes.push(c.to_owned());
        } else if let Some(b) = t.strip_prefix("base_model:") {
            let b = b.rsplit(':').next().unwrap_or(b);
            if !ev.base_models.iter().any(|x| x == b) {
                ev.base_models.push(b.to_owned());
            }
        }
    }
    let card = &v["cardData"]["base_model"];
    for b in card
        .as_array()
        .cloned()
        .unwrap_or_else(|| card.as_str().map(|s| vec![json!(s)]).unwrap_or_default())
        .iter()
        .filter_map(Value::as_str)
    {
        if !ev.base_models.iter().any(|x| x == b) {
            ev.base_models.push(b.to_owned());
        }
    }
    for k in ["model_index", "transformer_config"] {
        if let Some(c) = v[k]["_class_name"].as_str() {
            ev.classes.push(c.to_owned());
        }
    }
    ev
}

/// License label from a Hugging Face record (`license_name` for `other`).
pub fn hf_license(v: &Value) -> Option<String> {
    let c = &v["cardData"];
    match c["license"].as_str() {
        Some("other") => c["license_name"]
            .as_str()
            .or(Some("other"))
            .map(str::to_owned),
        Some(l) => Some(l.to_owned()),
        None => None,
    }
}

/* Base model entries, detection over the network, commands */

/// A trainable base model (user entry or starter).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BaseModel {
    pub id: String,
    pub name: String,
    pub source: Source,
    pub arch: String,
    #[serde(default)]
    pub variant: Option<String>,
    #[serde(default)]
    pub base_family: String,
    #[serde(default)]
    pub gated: bool,
    #[serde(default)]
    pub license: Option<String>,
    #[serde(default)]
    pub bytes: Option<u64>,
    /// A starter from engines/starters.yaml (not stored, cannot be deleted).
    #[serde(default)]
    pub suggested: bool,
    /// The Civitai base-model name it was added as (`Pony`, …): picks the caption style.
    #[serde(default)]
    pub civitai_base: Option<String>,
}

const STORE_KEY: &str = "training.baseModels";

pub fn stored(conn: &rusqlite::Connection) -> Vec<BaseModel> {
    crate::db::settings(conn)
        .ok()
        .and_then(|s| s.get(STORE_KEY).cloned())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn store(conn: &rusqlite::Connection, list: &[BaseModel]) -> Result<(), String> {
    let text = serde_json::to_string(list).map_err(|e| e.to_string())?;
    crate::db::set_setting(conn, STORE_KEY, &text).map_err(|e| e.to_string())
}

impl Engines {
    /// Starters with their base family filled in.
    pub fn starter_models(&self) -> Vec<BaseModel> {
        self.starters
            .iter()
            .filter_map(|s| {
                let mut m: BaseModel = serde_json::from_value(json!({
                    "id": s["id"], "name": s["name"], "source": s["source"], "arch": s["arch"],
                    "variant": s.get("variant"), "gated": s["gated"].as_bool().unwrap_or(false),
                    "license": s.get("license"), "suggested": true,
                }))
                .ok()?;
                m.base_family = self.family_of(&m.arch);
                m.civitai_base = self
                    .base_models
                    .iter()
                    .find(|b| b["starter"] == s["id"])
                    .and_then(|b| b["name"].as_str().map(str::to_owned));
                Some(m)
            })
            .collect()
    }

    pub fn family_of(&self, arch: &str) -> String {
        self.archs
            .get(arch)
            .and_then(|a| a["base_family"].as_str())
            .unwrap_or(arch)
            .to_owned()
    }
}

/// What "Detect" found for a source.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detected {
    pub source: Source,
    pub name: String,
    pub candidates: Vec<Candidate>,
    pub gated: bool,
    pub license: Option<String>,
    pub bytes: Option<u64>,
    /// What was read (Hub record, header of which file), for the user and the docs.
    pub notes: Vec<String>,
    /// Civitai: the version's model files (primary first) the user may pick from.
    #[serde(default)]
    pub files: Vec<CivitaiFile>,
    /// Civitai: the version's `baseModel`.
    pub civitai_base: Option<String>,
}

/// One downloadable model file of a Civitai version.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CivitaiFile {
    pub name: String,
    pub url: String,
    pub bytes: Option<u64>,
    pub primary: bool,
    /// `fp16`, `bf16`, `pruned`, … from the file's metadata.
    pub label: String,
}

/// What a Civitai model-version record says, mapped through base-models.yaml (no guessing: an unknown
/// `baseModel` gives no candidate). Only safetensors model files, primary first.
pub fn civitai_detected(engines: &Engines, v: &Value) -> Result<Detected, String> {
    let version_id = v["id"]
        .as_u64()
        .ok_or("Civitai answered without a model version")?;
    let mut files: Vec<CivitaiFile> = v["files"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|f| f["type"] == "Model" && f["metadata"]["format"] == "SafeTensor")
        .filter_map(|f| {
            let meta = &f["metadata"];
            Some(CivitaiFile {
                name: f["name"].as_str()?.to_owned(),
                url: f["downloadUrl"].as_str()?.to_owned(),
                bytes: f["sizeKB"].as_f64().map(|kb| (kb * 1024.0).round() as u64),
                primary: f["primary"].as_bool().unwrap_or(false),
                label: [meta["fp"].as_str(), meta["size"].as_str()]
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>()
                    .join(" "),
            })
        })
        .collect();
    files.sort_by_key(|f| !f.primary);
    let first = files
        .first()
        .ok_or("this Civitai version has no safetensors model file")?;
    let base = v["baseModel"].as_str().map(str::to_owned);
    let mut out = Detected {
        source: Source::Civitai {
            model_id: v["modelId"].as_u64(),
            version_id,
            file: first.name.clone(),
            url: first.url.clone(),
        },
        name: format!(
            "{} {}",
            v["model"]["name"].as_str().unwrap_or("Civitai model"),
            v["name"].as_str().unwrap_or_default()
        )
        .trim()
        .to_owned(),
        candidates: Vec::new(),
        gated: false,
        license: None,
        bytes: first.bytes,
        notes: vec![format!("Civitai model version {version_id}")],
        files: files.clone(),
        civitai_base: base.clone(),
    };
    if v["model"]["type"]
        .as_str()
        .is_some_and(|t| t != "Checkpoint")
    {
        out.notes.push(format!(
            "this is a {} on Civitai, not a checkpoint: a LoRA trains on a base checkpoint",
            v["model"]["type"].as_str().unwrap_or("file")
        ));
    }
    let Some(name) = base else {
        out.notes
            .push("Civitai names no base model for this version".into());
        return Ok(out);
    };
    match engines.civitai_base(&name) {
        Some(entry) => match entry["arch"].as_str() {
            Some(arch) => {
                let a = engines.archs.get(arch);
                out.candidates.push(Candidate {
                    arch: arch.to_owned(),
                    name: a.and_then(|a| a["name"].as_str()).unwrap_or(arch).to_owned(),
                    base_family: engines.family_of(arch),
                    score: 3,
                    reasons: vec![format!("Civitai base model {name}")],
                    variant: entry["variant"].as_str().map(str::to_owned),
                });
            }
            None => out.notes.push(format!(
                "{name} is not trainable here yet{}",
                entry["note"]
                    .as_str()
                    .map(|n| format!(": {n}"))
                    .unwrap_or_default()
            )),
        },
        None => out.notes.push(format!(
            "Ecru does not know Civitai's base model `{name}`: pick the architecture by hand, or it is not trainable here"
        )),
    }
    Ok(out)
}

/// Looks a Civitai checkpoint up (public API; the key, if any, only to civitai.com): the version, or
/// the model's newest version when only the model is known.
pub async fn civitai_lookup(
    http: &reqwest::Client,
    engines: &Engines,
    token: Option<&str>,
    model: Option<u64>,
    version: Option<u64>,
) -> Result<Detected, String> {
    let get = |url: String| {
        let mut r = http.get(url).timeout(std::time::Duration::from_secs(30));
        if let Some(t) = token {
            r = r.bearer_auth(t);
        }
        r.send()
    };
    let version = match (version, model) {
        (Some(v), _) => v,
        (None, Some(m)) => {
            let res = get(format!("https://civitai.com/api/v1/models/{m}"))
                .await
                .map_err(|e| format!("Civitai: {}", e.without_url()))?;
            if !res.status().is_success() {
                return Err(format!(
                    "Civitai answered HTTP {} for model {m}",
                    res.status().as_u16()
                ));
            }
            let v: Value = res.json().await.map_err(|e| e.without_url().to_string())?;
            v["modelVersions"][0]["id"]
                .as_u64()
                .ok_or_else(|| format!("Civitai model {m} has no version"))?
        }
        (None, None) => return Err("give a Civitai model or version".into()),
    };
    let res = get(format!(
        "https://civitai.com/api/v1/model-versions/{version}"
    ))
    .await
    .map_err(|e| format!("Civitai: {}", e.without_url()))?;
    match res.status().as_u16() {
        200 => {}
        404 => return Err(format!("Civitai has no model version {version}")),
        s => return Err(format!("Civitai answered HTTP {s} for version {version}")),
    }
    let v: Value = res.json().await.map_err(|e| e.without_url().to_string())?;
    civitai_detected(engines, &v)
}

const MAX_HEADER: u64 = 64 * 1024 * 1024;

/// Tensor names with shapes, and the file size when the server or the file system tells it.
type Header = (BTreeMap<String, Vec<u64>>, Option<u64>);

/// The safetensors header of a remote file: 8 bytes, then the JSON (Range requests; the token, if
/// any, goes only to huggingface.co and is dropped on the redirect to its CDN).
async fn remote_header(
    http: &reqwest::Client,
    url: &str,
    token: Option<&str>,
) -> Result<Header, String> {
    let get = |range: String| {
        let mut r = http
            .get(url)
            .header("Range", range)
            .timeout(std::time::Duration::from_secs(60));
        if let Some(t) = token.filter(|_| url.starts_with("https://huggingface.co/")) {
            r = r.bearer_auth(t);
        }
        r.send()
    };
    let res = get("bytes=0-7".into())
        .await
        .map_err(|e| format!("reading the file header: {}", e.without_url()))?;
    if res.status().as_u16() == 401 || res.status().as_u16() == 403 {
        return Err("the file is gated: accept its license on Hugging Face and add HF_TOKEN under RunPod in Settings › Providers".into());
    }
    if !res.status().is_success() {
        return Err(format!(
            "reading the file header: HTTP {}",
            res.status().as_u16()
        ));
    }
    let total = res
        .headers()
        .get("content-range")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.rsplit('/').next())
        .and_then(|v| v.parse().ok());
    let head = res.bytes().await.map_err(|e| e.without_url().to_string())?;
    let n = u64::from_le_bytes(
        head.get(..8)
            .and_then(|b| b.try_into().ok())
            .ok_or("not a safetensors file")?,
    );
    if n == 0 || n > MAX_HEADER {
        return Err("not a safetensors file (header length out of range)".into());
    }
    let body = get(format!("bytes=8-{}", 8 + n - 1))
        .await
        .map_err(|e| e.without_url().to_string())?
        .bytes()
        .await
        .map_err(|e| e.without_url().to_string())?;
    let (keys, _) = parse_header(&body)?;
    Ok((keys, total))
}

fn local_header(path: &str) -> Result<Header, String> {
    use std::io::Read;
    let mut f = std::fs::File::open(path).map_err(|e| format!("{path}: {e}"))?;
    let size = f.metadata().map(|m| m.len()).ok();
    let mut len = [0u8; 8];
    f.read_exact(&mut len)
        .map_err(|_| "not a safetensors file")?;
    let n = u64::from_le_bytes(len);
    if n == 0 || n > MAX_HEADER {
        return Err("not a safetensors file (header length out of range)".into());
    }
    let mut body = vec![0u8; n as usize];
    f.read_exact(&mut body)
        .map_err(|_| "the header is cut off")?;
    let (keys, _) = parse_header(&body)?;
    Ok((keys, size))
}

/// Reads what is cheap to read (Hub record, one safetensors header) and ranks architectures.
pub async fn detect_source(
    http: &reqwest::Client,
    archs: &BTreeMap<String, Value>,
    token: Option<&str>,
    source: Source,
) -> Result<Detected, String> {
    let mut ev = Evidence::default();
    let mut out = Detected {
        name: String::new(),
        candidates: Vec::new(),
        gated: false,
        license: None,
        bytes: None,
        notes: Vec::new(),
        files: Vec::new(),
        civitai_base: None,
        source: source.clone(),
    };
    let repo = match &source {
        Source::HfRepo { repo } | Source::HfFile { repo, .. } => Some(repo.clone()),
        _ => None,
    };
    let mut header_url = source.url();
    if let Some(repo) = &repo {
        let mut r = http
            .get(format!(
                "https://huggingface.co/api/models/{repo}?blobs=true"
            ))
            .timeout(std::time::Duration::from_secs(30));
        if let Some(t) = token {
            r = r.bearer_auth(t);
        }
        let res = r
            .send()
            .await
            .map_err(|e| format!("Hugging Face: {}", e.without_url()))?;
        match res.status().as_u16() {
            200 => {}
            401 | 404 => {
                return Err(format!(
                    "{repo} was not found on Hugging Face (or is private)"
                ));
            }
            s => return Err(format!("Hugging Face answered HTTP {s} for {repo}")),
        }
        let v: Value = res.json().await.map_err(|e| e.without_url().to_string())?;
        let file = match &source {
            Source::HfFile { file, .. } => Some(file.as_str()),
            _ => None,
        };
        ev = evidence_from_hf(&v, file);
        out.gated = v["gated"].as_bool() != Some(false) && !v["gated"].is_null();
        out.license = hf_license(&v);
        let files: Vec<(String, u64)> = v["siblings"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|s| {
                Some((
                    s["rfilename"].as_str()?.to_owned(),
                    s["size"].as_u64().unwrap_or(0),
                ))
            })
            .collect();
        out.bytes = match file {
            Some(f) => files.iter().find(|(n, _)| n == f).map(|(_, b)| *b),
            None => Some(
                files
                    .iter()
                    .filter(|(n, _)| n.ends_with(".safetensors"))
                    .map(|(_, b)| b)
                    .sum(),
            )
            .filter(|b| *b > 0),
        };
        out.notes.push(format!("Hugging Face record of {repo}"));
        // A repo without a diffusers class: read its largest single file at the root.
        if file.is_none() && ev.classes.is_empty() {
            header_url = files
                .iter()
                .filter(|(n, _)| n.ends_with(".safetensors") && !n.contains('/'))
                .max_by_key(|(_, b)| *b)
                .map(|(n, _)| format!("https://huggingface.co/{repo}/resolve/main/{n}"));
        }
        out.name = repo.rsplit('/').next().unwrap_or(repo).to_owned();
    }
    let header = match (&source, &header_url) {
        (Source::File { path }, _) => Some(local_header(path).map(|h| (h, path.clone()))),
        (_, Some(url))
            if ev.classes.is_empty()
                || matches!(source, Source::HfFile { .. } | Source::Url { .. }) =>
        {
            Some(
                remote_header(http, url, token)
                    .await
                    .map(|h| (h, url.clone())),
            )
        }
        _ => None,
    };
    match header {
        Some(Ok(((keys, size), from))) => {
            out.notes.push(format!(
                "weight names from the header of {} ({} tensors)",
                from.rsplit(['/', '\\']).next().unwrap_or(&from),
                keys.len()
            ));
            ev.keys = keys;
            out.bytes = out.bytes.or(size);
        }
        Some(Err(e)) if ev.classes.is_empty() && ev.base_models.is_empty() => return Err(e),
        Some(Err(e)) => out.notes.push(e),
        None => {}
    }
    if let Some(f) = source.file_name() {
        if !ev.names.contains(&f) {
            ev.names.push(f.clone());
        }
        if out.name.is_empty() {
            out.name = f.trim_end_matches(".safetensors").to_owned();
        }
    }
    out.candidates = detect(archs, &ev);
    Ok(out)
}

use tauri::{AppHandle, Manager};

/// Engines with their architectures (Settings, docs, wizard notes), plus loading errors.
#[tauri::command]
pub fn engines_list(app: AppHandle) -> Value {
    let e = app.state::<crate::Core>().engines();
    let engines: Vec<Value> = e
        .engines
        .values()
        .map(|d| {
            json!({
                "id": d["id"], "name": d["name"], "docs": d["docs"],
                "pod": d.get("pod").is_some(), "local": d.get("local").is_some(),
                "architectures": d["architectures"].as_object().into_iter().flatten().map(|(k, a)| json!({
                    "key": k, "arch": a["arch"], "variant": a.get("variant"), "vramGb": a["vram_gb"],
                    "vramNote": a.get("vram_note"), "sources": a.get("sources"), "datasetNote": a.get("dataset_note"),
                })).collect::<Vec<_>>(),
            })
        })
        .collect();
    let archs: Vec<Value> = e
        .archs
        .iter()
        .map(|(id, a)| {
            json!({
                "id": id, "name": a["name"], "baseFamily": a["base_family"],
                "captionStyle": a.get("caption_style").cloned().unwrap_or(json!("natural")),
                "resolution": a.get("resolution").cloned().unwrap_or(json!(1024)),
            })
        })
        .collect();
    let bases: Vec<Value> = e
        .base_models
        .iter()
        .map(|b| {
            json!({
                "name": b["name"], "group": b.get("group").cloned().unwrap_or(json!("image")),
                "arch": b.get("arch"), "variant": b.get("variant"), "starter": b.get("starter"),
                "captionStyle": b.get("caption_style"), "note": b.get("note"),
            })
        })
        .collect();
    json!({ "engines": engines, "architectures": archs, "baseModels": bases, "errors": e.errors })
}

/// The user's base models, then the starters not shadowed by an entry of the same id.
#[tauri::command]
pub fn base_models_list(app: AppHandle) -> Vec<BaseModel> {
    let core = app.state::<crate::Core>();
    let mut out = stored(&core.db.lock().unwrap());
    for s in core.engines().starter_models() {
        if !out.iter().any(|m| m.id == s.id) {
            out.push(s);
        }
    }
    out
}

/// Detects a source's architecture (Hub record, one safetensors header; HF_TOKEN only to huggingface.co).
#[tauri::command]
pub async fn base_model_detect(app: AppHandle, source: String) -> Result<Detected, String> {
    let core = app.state::<crate::Core>();
    let engines = core.engines();
    if let Some((model, version)) = parse_civitai(&source) {
        let token = core.keys.get("CIVITAI_API_KEY").ok().flatten();
        let mut found = civitai_lookup(&core.http, &engines, token.as_deref(), model, version)
            .await
            .map_err(|e| crate::keys::redact(&e))?;
        if let Some(Err(e)) = found
            .candidates
            .first()
            .map(|c| engines.engines_for(&c.arch))
        {
            found.notes.push(e);
        }
        return Ok(found);
    }
    let src = parse_source(&source)?;
    let token = core.keys.get("HF_TOKEN").ok().flatten();
    let mut found = detect_source(&core.http, &engines.archs, token.as_deref(), src)
        .await
        .map_err(|e| crate::keys::redact(&e))?;
    if let Some(Err(e)) = found
        .candidates
        .first()
        .map(|c| engines.engines_for(&c.arch))
    {
        found.notes.push(e);
    }
    Ok(found)
}

/// Saves a confirmed base model (new id unless it replaces one of the user's entries).
#[tauri::command]
pub fn base_model_save(app: AppHandle, mut model: BaseModel) -> Result<BaseModel, String> {
    let core = app.state::<crate::Core>();
    let engines = core.engines();
    if !engines.archs.contains_key(&model.arch) {
        return Err(format!("unknown architecture `{}`", model.arch));
    }
    if model.name.trim().is_empty() {
        return Err("give the base model a name".into());
    }
    model.name = model.name.trim().to_owned();
    model.base_family = engines.family_of(&model.arch);
    model.suggested = false;
    let conn = core.db.lock().unwrap();
    let mut list = stored(&conn);
    if model.id.is_empty() || !list.iter().any(|m| m.id == model.id) {
        model.id = uuid::Uuid::new_v4().to_string();
    }
    list.retain(|m| m.id != model.id);
    list.push(model.clone());
    store(&conn, &list)?;
    Ok(model)
}

#[tauri::command]
pub fn base_model_delete(app: AppHandle, id: String) -> Result<(), String> {
    let core = app.state::<crate::Core>();
    let conn = core.db.lock().unwrap();
    let mut list = stored(&conn);
    list.retain(|m| m.id != id);
    store(&conn, &list)
}

/// A base model by id: the user's entries first, then the starters.
pub fn find_base(core: &crate::Core, id: &str) -> Option<BaseModel> {
    stored(&core.db.lock().unwrap())
        .into_iter()
        .chain(core.engines().starter_models())
        .find(|m| m.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn bundled() -> Engines {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../engines");
        Engines::load(&root, Path::new("/nonexistent"))
    }

    /// A Windows checkout gives the pod script CRLF; bash on the pod then fails on `pipefail\r`.
    #[test]
    fn pod_scripts_render_with_unix_line_endings() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("run.sh");
        std::fs::write(
            &path,
            "#!/bin/bash\r\nset -euo pipefail\r\nW=\"{{work_dir}}\"\r\n",
        )
        .unwrap();
        let section = json!({ "config": path.to_str().unwrap() });
        let vars = HashMap::from([("work_dir", json!("/workspace/ecru"))]);
        let text = render_config(&section, &vars).unwrap();
        assert!(!text.contains('\r'), "{text:?}");
        assert!(text.contains("set -euo pipefail\nW=\"/workspace/ecru\""));
    }

    /// RunPod deletes release-candidate tags; a pod with such an image fails with HTTP 422.
    #[test]
    fn pod_images_use_release_tags() {
        let e = bundled();
        assert!(e.errors.is_empty(), "{:?}", e.errors);
        for (id, engine) in &e.engines {
            let image = engine["pod"]["image"].as_str().unwrap_or_default();
            assert!(!image.contains("-rc."), "{id}: {image}");
        }
    }

    #[test]
    fn sources_parse_from_ids_pages_urls_and_paths() {
        assert_eq!(
            parse_source("krea/Krea-2-Raw").unwrap(),
            Source::HfRepo {
                repo: "krea/Krea-2-Raw".into()
            }
        );
        assert_eq!(
            parse_source("https://huggingface.co/black-forest-labs/FLUX.1-Krea-dev/tree/main")
                .unwrap(),
            Source::HfRepo {
                repo: "black-forest-labs/FLUX.1-Krea-dev".into()
            }
        );
        assert_eq!(
            parse_source("https://huggingface.co/Comfy-Org/Krea-2/blob/main/split_files/diffusion_models/krea2.safetensors").unwrap(),
            Source::HfFile {
                repo: "Comfy-Org/Krea-2".into(),
                file: "split_files/diffusion_models/krea2.safetensors".into()
            }
        );
        assert_eq!(
            parse_source("Comfy-Org/stable-diffusion-1.5/v1-5-pruned-emaonly-fp16.safetensors")
                .unwrap(),
            Source::HfFile {
                repo: "Comfy-Org/stable-diffusion-1.5".into(),
                file: "v1-5-pruned-emaonly-fp16.safetensors".into()
            }
        );
        assert!(matches!(
            parse_source("https://civitai.com/api/download/models/12345").unwrap(),
            Source::Url { .. }
        ));
        assert!(matches!(
            parse_source("/Users/me/models/pony.safetensors").unwrap(),
            Source::File { .. }
        ));
        assert!(matches!(
            parse_source("C:\\models\\pony.safetensors").unwrap(),
            Source::File { .. }
        ));
        assert!(parse_source("").is_err());
        assert!(parse_source("not a repo").is_err());
        assert_eq!(
            Source::HfFile {
                repo: "a/b".into(),
                file: "x/y.safetensors".into()
            }
            .url()
            .unwrap(),
            "https://huggingface.co/a/b/resolve/main/x/y.safetensors"
        );
    }

    fn header_fixture(name: &str) -> Evidence {
        let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join(format!("../engines/fixtures/headers/{name}.json"));
        let v: Value = serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap();
        let keys = v["keys"]
            .as_object()
            .unwrap()
            .iter()
            .map(|(k, t)| {
                let shape = t[1]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(Value::as_u64)
                    .collect();
                (k.clone(), shape)
            })
            .collect();
        let file = v["source"]
            .as_str()
            .unwrap()
            .rsplit('/')
            .next()
            .unwrap()
            .to_owned();
        Evidence {
            names: vec![file],
            keys,
            ..Evidence::default()
        }
    }

    fn hf_fixture(name: &str) -> Value {
        let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join(format!("../engines/fixtures/hf/{name}.json"));
        serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
    }

    #[test]
    fn safetensors_headers_of_real_files_detect_their_architecture() {
        let e = bundled();
        assert!(e.errors.is_empty(), "{:?}", e.errors);
        for (fixture, want) in [
            ("flux1", "flux.1"),
            ("flux1-krea", "flux.1"),
            ("chroma", "chroma"),
            ("chroma-hd", "chroma"),
            ("krea2", "krea-2"),
            ("krea2-turbo", "krea-2"),
            ("sdxl", "sdxl"),
            ("pony-v6", "sdxl"),
            ("illustrious-v0", "sdxl"),
            ("sd15", "sd1.5"),
            ("sd35", "sd3.5"),
            ("qwen-image", "qwen-image"),
            ("zimage", "z-image"),
            ("lumina2", "lumina2"),
            ("wan22-14b", "wan2.2"),
            ("wan22-14b-i2v", "wan2.2-i2v"),
            ("wan22-5b", "wan2.2-5b"),
            ("wan21", "wan2.1"),
            ("hunyuan-video", "hunyuan-video"),
            ("hidream", "hidream"),
            ("ltx2", "ltx-2"),
            ("flux2-klein-4b", "flux.2-klein-4b"),
        ] {
            let c = detect(&e.archs, &header_fixture(fixture));
            assert_eq!(
                c.first().map(|c| c.arch.as_str()),
                Some(want),
                "{fixture}: {c:?}"
            );
            assert!(
                c[0].reasons.iter().any(|r| r == "weight names"),
                "{fixture}: {c:?}"
            );
            if c.len() > 1 {
                assert!(c[0].score > c[1].score, "{fixture} is ambiguous: {c:?}");
            }
        }
        let t = detect(&e.archs, &header_fixture("krea2-turbo"));
        assert_eq!(
            t[0].variant.as_deref(),
            Some("turbo"),
            "only the name tells Turbo from Raw"
        );
        assert_eq!(detect(&e.archs, &header_fixture("krea2"))[0].variant, None);
    }

    #[test]
    fn hub_metadata_detects_repos_without_downloading_weights() {
        let e = bundled();
        for (fixture, want) in [
            ("flux1-dev", "flux.1"),
            ("flux1-krea-dev", "flux.1"),
            ("krea2-raw", "krea-2"),
            ("comfy-krea2", "krea-2"),
            ("sdxl", "sdxl"),
            ("illustrious-v0", "sdxl"),
            ("pony-v6", "sdxl"),
            ("qwen-image", "qwen-image"),
            ("qwen-image-2512", "qwen-image"),
            ("wan22-t2v-a14b", "wan2.2"),
            ("wan22-ti2v-5b", "wan2.2-5b"),
            ("zimage-turbo", "z-image"),
            ("chroma1-base", "chroma"),
            ("hunyuan-video", "hunyuan-video"),
            ("ltx2", "ltx-2"),
            ("flux2-klein-base-4b", "flux.2-klein-4b"),
        ] {
            let v = hf_fixture(fixture);
            let c = detect(&e.archs, &evidence_from_hf(&v, None));
            assert_eq!(
                c.first().map(|c| c.arch.as_str()),
                Some(want),
                "{fixture}: {c:?}"
            );
            if c.len() > 1 {
                assert!(c[0].score > c[1].score, "{fixture} is ambiguous: {c:?}");
            }
        }
        let k = hf_fixture("krea2-raw");
        assert_eq!(k["gated"], "auto");
        assert_eq!(hf_license(&k).as_deref(), Some("krea-2-community-license"));
        assert_eq!(
            hf_license(&hf_fixture("sdxl")).as_deref(),
            Some("openrail++")
        );
        assert_eq!(
            detect(
                &e.archs,
                &evidence_from_hf(&hf_fixture("zimage-turbo"), None)
            )[0]
            .variant
            .as_deref(),
            Some("turbo")
        );
        assert!(
            detect(
                &e.archs,
                &Evidence {
                    names: vec!["my-cat-photos".into()],
                    ..Evidence::default()
                }
            )
            .is_empty()
        );
    }

    fn run_vars<'a>(spec: &'a Value, section: &str) -> HashMap<&'a str, Value> {
        let mut vars: HashMap<&str, Value> = HashMap::from([
            ("name", json!("anna_ecru")),
            ("trigger_word", json!("anna_ecru")),
            ("dataset_dir", json!("/w/dataset")),
            ("output_dir", json!("/w/output")),
            ("work_dir", json!("/w/work")),
            ("device", json!("cuda:0")),
            ("steps", json!(1200)),
            ("base_model", json!("/w/work/base/model.safetensors")),
            ("vae", json!("/w/work/models/vae/vae.safetensors")),
            (
                "text_encoder",
                json!("/w/work/models/text_encoder/te.safetensors"),
            ),
            ("text_encoder1", json!("/w/te1")),
            ("text_encoder2", json!("/w/te2")),
            ("t5", json!("/w/t5.pth")),
            ("dit_high", json!("/w/high.safetensors")),
            ("save_every", json!(300)),
            ("sample_prompts", json!(["anna_ecru, portrait photo"])),
        ]);
        section_vars(&spec[section], &mut vars);
        vars
    }

    #[test]
    fn every_engine_architecture_renders_a_complete_config() {
        let e = bundled();
        let runpod: Value = serde_yaml_ng::from_str(
            &std::fs::read_to_string(
                PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../providers/runpod/training.yaml"),
            )
            .unwrap(),
        )
        .unwrap();
        let pod = e.trainers(&runpod, true);
        assert!(pod.len() >= 20, "{}", pod.len());
        for spec in &pod {
            let id = spec["id"].as_str().unwrap();
            assert!(e.archs.contains_key(spec["arch"].as_str().unwrap()), "{id}");
            assert!(
                spec["pod"]["default_gpu"].is_string(),
                "{id}: no GPU fits its VRAM figure"
            );
            assert!(
                spec["pod"]["seconds_per_step"].as_f64().unwrap() > 0.0,
                "{id}"
            );
            let text = render_config(&spec["pod"], &run_vars(spec, "pod")).unwrap();
            assert!(!text.contains("{{"), "{id}: {text}");
            if spec["engine"] == "ai-toolkit" {
                let v: Value = serde_yaml_ng::from_str(&text).unwrap();
                let p = &v["config"]["process"][0];
                let key = spec["engine_arch"].as_str().unwrap();
                let want = e.engines["ai-toolkit"]["architectures"][key]["set"]["config"]["process"][0]["model"]["arch"].clone();
                assert_eq!(p["model"]["arch"], want, "{id}");
                assert_eq!(
                    p["model"]["name_or_path"], "/w/work/base/model.safetensors",
                    "{id}"
                );
                assert_eq!(p["train"]["steps"], 1200, "{id}");
                assert_eq!(p["network"]["linear"], 16, "{id}");
                assert_eq!(p["datasets"][0]["folder_path"], "/w/dataset", "{id}");
                assert_eq!(p["train"]["disable_sampling"], false, "{id}");
                assert_eq!(p["sample"]["sample_every"], 300, "{id}");
                assert_eq!(p["save"]["save_every"], 300, "{id}");
                assert_eq!(
                    p["sample"]["prompts"],
                    json!(["anna_ecru, portrait photo"]),
                    "{id}"
                );
                let px = e.archs[spec["arch"].as_str().unwrap()]["resolution"].clone();
                if key != "wan21_14b" {
                    assert_eq!(p["datasets"][0]["resolution"], json!([px]), "{id}");
                }
            } else {
                assert!(text.contains("--max_train_steps 1200"), "{id}");
                assert!(text.contains("--output_name \"anna_ecru\""), "{id}");
                assert!(text.contains("--network_module networks."), "{id}");
                assert!(text.contains("git checkout -q f8a1b03"), "{id}");
                assert!(
                    text.contains("--dit \"/w/work/base/model.safetensors\""),
                    "{id}: {text}"
                );
            }
        }
        let krea = pod
            .iter()
            .find(|t| t["id"] == "musubi-tuner:krea2")
            .unwrap();
        let text = render_config(&krea["pod"], &run_vars(krea, "pod")).unwrap();
        assert!(
            text.contains("krea2_train_network.py")
                && text.contains("--timestep_sampling krea2_shift")
        );
        assert!(text.contains("--network_dim 32"));
        let sdxl = pod.iter().find(|t| t["id"] == "ai-toolkit:sdxl").unwrap();
        let v: Value =
            serde_yaml_ng::from_str(&render_config(&sdxl["pod"], &run_vars(sdxl, "pod")).unwrap())
                .unwrap();
        assert_eq!(
            v["config"]["process"][0]["datasets"][0]["resolution"],
            json!([1024])
        );
        assert_eq!(
            v["config"]["process"][0]["train"]["noise_scheduler"],
            "ddpm"
        );
        assert_eq!(v["config"]["process"][0]["sample"]["sampler"], "ddpm");
        let sd1 = pod.iter().find(|t| t["id"] == "ai-toolkit:sd1").unwrap();
        let v: Value =
            serde_yaml_ng::from_str(&render_config(&sd1["pod"], &run_vars(sd1, "pod")).unwrap())
                .unwrap();
        assert_eq!(
            v["config"]["process"][0]["datasets"][0]["resolution"],
            json!([768])
        );
        let wan = pod
            .iter()
            .find(|t| t["id"] == "ai-toolkit:wan21_14b")
            .unwrap();
        let v: Value =
            serde_yaml_ng::from_str(&render_config(&wan["pod"], &run_vars(wan, "pod")).unwrap())
                .unwrap();
        assert_eq!(
            v["config"]["process"][0]["datasets"][0]["resolution"],
            json!([632]),
            "the engine's own value beats the architecture's"
        );
        // A run's Advanced resolution beats both.
        let mut vars = run_vars(wan, "pod");
        vars.insert("resolution", json!(512));
        section_vars(&wan["pod"], &mut vars);
        let v: Value =
            serde_yaml_ng::from_str(&render_config(&wan["pod"], &vars).unwrap()).unwrap();
        assert_eq!(
            v["config"]["process"][0]["datasets"][0]["resolution"],
            json!([512])
        );

        // Local: only engines with a `local` section, i.e. ai-toolkit.
        let local = e.trainers(&json!({ "engines": ["ai-toolkit", "musubi-tuner"] }), false);
        assert!(
            local
                .iter()
                .all(|t| t["engine"] == "ai-toolkit" && t["local"]["args"][0] == "run.py")
        );
        assert!(local.iter().any(|t| t["arch"] == "krea-2"));
    }

    #[test]
    fn a_user_engine_folder_adds_architectures_without_code() {
        let tmp = tempfile::tempdir().unwrap();
        let user = tmp.path();
        std::fs::create_dir_all(user.join("ai-toolkit")).unwrap();
        std::fs::write(
            user.join("ai-toolkit/engine.yaml"),
            "id: ai-toolkit\narchitectures:\n  lumina2:\n    arch: lumina2\n    steps: { default: 1000 }\n    vram_gb: 24\n    set: { config: { process: [ { model: { arch: lumina2 } } ] } }\n",
        )
        .unwrap();
        std::fs::write(
            user.join("architectures.yaml"),
            "architectures:\n  my-arch:\n    name: My arch\n    base_family: my-arch\n    detect: { names: [mything] }\n",
        )
        .unwrap();
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../engines");
        let e = Engines::load(&root, user);
        assert!(e.errors.is_empty(), "{:?}", e.errors);
        let ai = &e.engines["ai-toolkit"];
        assert!(ai["architectures"]["lumina2"].is_object(), "added");
        assert!(ai["architectures"]["flux"].is_object(), "bundled ones stay");
        assert!(
            ai["pod"]["image"].is_string(),
            "the bundled engine's pod section stays"
        );
        let t = e.trainers(&json!({ "engines": ["ai-toolkit"], "pod_api": {} }), true);
        let l = t.iter().find(|x| x["id"] == "ai-toolkit:lumina2").unwrap();
        // The template is the bundled one; the user's `set` goes into it.
        let text = render_config(&l["pod"], &run_vars(l, "pod")).unwrap();
        assert!(text.contains("arch: lumina2"), "{text}");
        assert!(e.archs.contains_key("my-arch") && e.archs.contains_key("flux.1"));
        // A broken user engine is reported, the rest still loads.
        std::fs::create_dir_all(user.join("broken")).unwrap();
        std::fs::write(user.join("broken/engine.yaml"), "id: broken\n").unwrap();
        let e = Engines::load(&root, user);
        assert!(
            e.errors.iter().any(|x| x.contains("broken")),
            "{:?}",
            e.errors
        );
        assert!(e.engines.contains_key("musubi-tuner"));
    }

    #[test]
    fn unknown_or_untrained_architectures_get_a_clear_message() {
        let e = bundled();
        assert_eq!(
            e.engines_for("krea-2").unwrap(),
            ["ai-toolkit", "musubi-tuner"]
        );
        assert_eq!(e.engines_for("hunyuan-video").unwrap(), ["musubi-tuner"]);
        let none = e.engines_for("lumina2").unwrap_err();
        assert!(
            none.contains("No training engine trains Lumina Image 2.0"),
            "{none}"
        );
        let unknown = e.engines_for("dalle-9").unwrap_err();
        assert!(
            unknown.contains("does not know the architecture `dalle-9`"),
            "{unknown}"
        );
        // A file with no known weight names and no hints: nothing is guessed.
        let mut keys = BTreeMap::new();
        keys.insert("encoder.layers.0.weight".to_owned(), vec![10, 10]);
        let ev = Evidence {
            names: vec!["mystery.safetensors".into()],
            keys,
            ..Evidence::default()
        };
        assert!(detect(&e.archs, &ev).is_empty());
    }

    #[test]
    fn base_model_names_follow_civitai_and_map_to_known_architectures() {
        let e = bundled();
        assert!(e.errors.is_empty(), "{:?}", e.errors);
        let enums: Value = serde_json::from_str(
            &std::fs::read_to_string(
                PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .join("../engines/fixtures/civitai/enums.json"),
            )
            .unwrap(),
        )
        .unwrap();
        let civitai: Vec<&str> = enums["BaseModel"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        let starters = e.starter_models();
        let mut seen_video = false;
        for b in &e.base_models {
            let name = b["name"].as_str().unwrap();
            assert!(
                civitai.contains(&name),
                "{name} is not a Civitai base model name"
            );
            let video = b["group"] == "video";
            assert!(!(seen_video && !video), "{name}: images come before videos");
            seen_video |= video;
            if let Some(arch) = b["arch"].as_str() {
                assert!(e.archs.contains_key(arch), "{name}: unknown arch {arch}");
            } else {
                assert!(
                    b["note"].is_string(),
                    "{name}: says why it is not trainable"
                );
            }
            if let Some(s) = b["starter"].as_str() {
                let st = starters
                    .iter()
                    .find(|m| m.id == s)
                    .unwrap_or_else(|| panic!("{s}"));
                assert_eq!(Some(st.arch.as_str()), b["arch"].as_str(), "{name}");
            }
        }
        let names: Vec<&str> = e.base_models[..4]
            .iter()
            .map(|b| b["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["Flux.1 D", "SDXL 1.0", "Pony", "Illustrious"]);
        for n in ["Pony", "illustrious", "NoobAI"] {
            assert_eq!(e.civitai_base(n).unwrap()["caption_style"], "tags", "{n}");
        }
        assert_eq!(e.archs["sdxl"]["caption_style"], "natural");
        assert_eq!(e.archs["sd1.5"]["resolution"], 768);
        assert!(e.civitai_base("Pony V7").unwrap()["arch"].is_null());
        let pony = starters.iter().find(|m| m.id == "pony-v6").unwrap();
        assert_eq!(pony.civitai_base.as_deref(), Some("Pony"));
    }

    #[test]
    fn civitai_links_air_urns_and_ids_parse() {
        for (raw, want) in [
            (
                "https://civitai.com/models/257749/pony-diffusion-v6-xl?modelVersionId=290640",
                Some((Some(257749), Some(290640))),
            ),
            (
                "https://civitai.com/models/257749",
                Some((Some(257749), None)),
            ),
            (
                "urn:air:sdxl:checkpoint:civitai:257749@290640",
                Some((Some(257749), Some(290640))),
            ),
            (
                "urn:air:flux1:checkpoint:civitai:618692",
                Some((Some(618692), None)),
            ),
            (
                "https://civitai.com/api/download/models/290640?type=Model",
                Some((None, Some(290640))),
            ),
            ("civitai:290640", Some((None, Some(290640)))),
            ("290640", Some((None, Some(290640)))),
            ("krea/Krea-2-Raw", None),
            ("https://huggingface.co/a/b", None),
            ("/Users/me/290640.safetensors", None),
        ] {
            assert_eq!(parse_civitai(raw), want, "{raw}");
        }
    }

    #[test]
    fn civitai_versions_map_through_the_base_model_names() {
        let e = bundled();
        let read = |v: &str| -> Value {
            serde_json::from_str(
                &std::fs::read_to_string(
                    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                        .join(format!("../engines/fixtures/civitai/version-{v}.json")),
                )
                .unwrap(),
            )
            .unwrap()
        };
        let pony = civitai_detected(&e, &read("290640")).unwrap();
        assert_eq!(pony.candidates[0].arch, "sdxl");
        assert_eq!(pony.civitai_base.as_deref(), Some("Pony"));
        assert_eq!(pony.files.len(), 1, "the VAE is not a model file");
        assert!(pony.files[0].primary && pony.files[0].name == "v6.safetensors");
        assert_eq!(
            pony.source,
            Source::Civitai {
                model_id: Some(257749),
                version_id: 290640,
                file: "v6.safetensors".into(),
                url: "https://civitai.com/api/download/models/290640?fileId=228616".into(),
            }
        );
        assert!(pony.bytes.unwrap() > 6_000_000_000);
        assert_eq!(pony.source.kind(), "file");
        let mut odd = read("290640");
        odd["baseModel"] = json!("Some Future Model");
        let none = civitai_detected(&e, &odd).unwrap();
        assert!(none.candidates.is_empty(), "no guess: {none:?}");
        assert!(none.notes.iter().any(|n| n.contains("Some Future Model")));
        odd["baseModel"] = json!("Pony V7");
        let v7 = civitai_detected(&e, &odd).unwrap();
        assert!(v7.candidates.is_empty());
        assert!(
            v7.notes
                .iter()
                .any(|n| n.contains("not trainable here yet"))
        );
    }

    #[test]
    fn merge_replaces_scalar_lists_and_merges_object_lists() {
        let mut base =
            json!({ "p": [{ "res": [512, 768, 1024], "m": { "arch": "flux", "q": true } }] });
        deep_merge(
            &mut base,
            &json!({ "p": [{ "res": [1024], "m": { "arch": "sdxl" } }] }),
        );
        assert_eq!(
            base,
            json!({ "p": [{ "res": [1024], "m": { "arch": "sdxl", "q": true } }] })
        );
    }
}
