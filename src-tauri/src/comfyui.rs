//! ComfyUI servers the user runs (provider.yaml `local.api: comfyui`): workflow templates
//! (`workflows/<id>.yaml` + API-format JSON) become catalog entries whose choice lists, defaults and
//! ranges come from the server's `/object_info`; Settings › Local stores the URL (passed to the router
//! as `local.url_env`, which the router reads only at startup, so a change restarts it), the optional
//! token lives in the key store. Rendering a template into the workflow happens in the frontend
//! (`src/catalog/workflow.ts`) so the job input, the Inspector and retries all see the same graph.
//! The core adds what the router cannot: cancelling at the server, queue position as progress, and
//! LoRA files (server list, copy into the configured `models/loras` folder).

use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use serde::Serialize;
use serde_json::{Value, json};

use crate::catalog::Entry;

const WORKFLOW_SCHEMA: &str = include_str!("../../config/schemas/workflow.schema.json");
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// `/object_info` with many custom nodes is several MB.
const FETCH_TIMEOUT: Duration = Duration::from_secs(30);
/// Node classes the LoRA chain inserts.
const LORA_LOADER: &str = "LoraLoader";
const LORA_LOADER_MODEL: &str = "LoraLoaderModelOnly";

/// One workflow template of a package.
#[derive(Debug, Clone)]
pub struct Template {
    pub id: String,
    /// The validated `<id>.yaml`.
    pub def: Value,
    /// The API-format workflow.
    pub graph: Value,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Format {
    Api,
    /// The editor's graph format (`nodes` + `links`), which `/prompt` does not take.
    Ui,
    Invalid(String),
}

/// API format = an object of node ids whose values carry `class_type` and `inputs`.
pub fn format_of(v: &Value) -> Format {
    let Some(map) = v.as_object() else {
        return Format::Invalid("the file is not a JSON object".into());
    };
    if map.contains_key("nodes") && map.contains_key("links") {
        return Format::Ui;
    }
    if map.is_empty() {
        return Format::Invalid("the workflow has no nodes".into());
    }
    for (id, node) in map {
        if node["class_type"].as_str().is_none() || !node["inputs"].is_object() {
            return Format::Invalid(format!("node {id} has no class_type or inputs"));
        }
    }
    Format::Api
}

/// `"6.inputs.text"` → `("6", "text")`.
pub fn split_target(t: &str) -> Option<(&str, &str)> {
    let (node, rest) = t.split_once(".inputs.")?;
    (!node.is_empty() && !rest.is_empty() && !rest.contains('.')).then_some((node, rest))
}

fn targets(v: &Value) -> Vec<&str> {
    match v {
        Value::String(s) => vec![s.as_str()],
        Value::Array(l) => l.iter().filter_map(Value::as_str).collect(),
        _ => Vec::new(),
    }
}

/// Problems of one template: every target names an existing node input, LoRA outputs exist, the
/// graph is API format.
pub fn check_template(def: &Value, graph: &Value) -> Vec<String> {
    let mut errs = Vec::new();
    match format_of(graph) {
        Format::Api => {}
        Format::Ui => {
            errs.push("graph is the editor format; export it with File → Export (API)".to_owned())
        }
        Format::Invalid(e) => errs.push(format!("graph: {e}")),
    }
    if !errs.is_empty() {
        return errs;
    }
    let mut check = |field: &str, t: &str| match split_target(t) {
        Some((node, input)) if graph[node]["inputs"].get(input).is_some() => {}
        Some((node, input)) => errs.push(format!("{field}: node {node} has no input `{input}`")),
        None => errs.push(format!("{field}: `{t}` is not <node>.inputs.<name>")),
    };
    for section in ["inputs", "media"] {
        for (field, spec) in def[section].as_object().into_iter().flatten() {
            for t in targets(&spec["to"]) {
                check(field, t);
            }
        }
    }
    if let Some(opts) = def["inputs"]["aspect_ratio"]["options"].as_object()
        && targets(&def["inputs"]["aspect_ratio"]["to"]).len() != 2
        && !opts.is_empty()
    {
        errs.push("aspect_ratio: `to` needs the width target and the height target".into());
    }
    for out in ["model", "clip"] {
        if let Some(node) = def["lora"][out][0].as_str()
            && graph.get(node).is_none()
        {
            errs.push(format!("lora.{out}: node {node} does not exist"));
        }
    }
    for m in def["models"].as_array().into_iter().flatten() {
        if let Some(input) = m["input"].as_str()
            && def["inputs"].get(input).is_none()
        {
            errs.push(format!("models: `{input}` is not one of the inputs"));
        }
    }
    errs
}

/// Same file name, ignoring case and a subfolder on the server (`sub/x.safetensors`, `sub\\x…`).
fn same_file(listed: &str, file: &str) -> bool {
    listed
        .rsplit(['/', '\\'])
        .next()
        .is_some_and(|b| b.eq_ignore_ascii_case(file))
}

/// The template's model files with `missing` = the server lists none of the template's files for
/// that input (several files for one input are alternatives, e.g. an SD 1.5 or an SDXL checkpoint).
/// Files without an input are only listed, never reported missing.
pub fn downloads(def: &Value, graph: &Value, info: &Value) -> Vec<Value> {
    let models: Vec<&Value> = def["models"].as_array().into_iter().flatten().collect();
    let installed = |m: &Value| -> Option<bool> {
        let input = m["input"].as_str()?;
        let first = targets(&def["inputs"][input]["to"]).first().copied()?;
        let (node, name) = split_target(first)?;
        let listed = combo(info, graph[node]["class_type"].as_str()?, name)?;
        let file = m["file"].as_str().unwrap_or_default();
        Some(listed.iter().any(|x| same_file(x, file)))
    };
    let satisfied: Vec<&str> = models
        .iter()
        .filter(|m| installed(m) == Some(true))
        .filter_map(|m| m["input"].as_str())
        .collect();
    models
        .iter()
        .map(|m| {
            let mut out = (*m).clone();
            let missing = installed(m) == Some(false)
                && !m["input"].as_str().is_some_and(|i| satisfied.contains(&i));
            out["missing"] = json!(missing);
            out
        })
        .collect()
}

static VALIDATOR: std::sync::LazyLock<jsonschema::Validator> = std::sync::LazyLock::new(|| {
    jsonschema::draft202012::new(&serde_json::from_str(WORKFLOW_SCHEMA).expect("schema is JSON"))
        .expect("schema compiles")
});

/// Reads `workflows/*.yaml` of a package; broken templates are reported and skipped.
pub fn load_templates(dir: &Path) -> (Vec<Template>, Vec<String>) {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir.join("workflows"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "yaml" || e == "yml"))
        .collect();
    files.sort();
    let mut out = Vec::new();
    let mut errors = Vec::new();
    for path in files {
        let id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_owned();
        let name = format!("workflows/{id}");
        match read_template(&path, &id) {
            Ok(t) => out.push(t),
            Err(e) => errors.extend(e.into_iter().map(|e| format!("{name}: {e}"))),
        }
    }
    (out, errors)
}

fn read_template(path: &Path, id: &str) -> Result<Template, Vec<String>> {
    let text = std::fs::read_to_string(path).map_err(|e| vec![e.to_string()])?;
    let def: Value = serde_yaml_ng::from_str(&text).map_err(|e| vec![e.to_string()])?;
    let errs: Vec<String> = VALIDATOR
        .iter_errors(&def)
        .take(5)
        .map(|e| format!("{}: {e}", e.instance_path()))
        .collect();
    if !errs.is_empty() {
        return Err(errs);
    }
    let graph_file = def["graph"]
        .as_str()
        .map_or_else(|| format!("{id}.json"), str::to_owned);
    let graph_path = path.with_file_name(&graph_file);
    let graph: Value = std::fs::read_to_string(&graph_path)
        .map_err(|e| e.to_string())
        .and_then(|t| serde_json::from_str(&t).map_err(|e| e.to_string()))
        .map_err(|e| vec![format!("{graph_file}: {e}")])?;
    let errs = check_template(&def, &graph);
    if !errs.is_empty() {
        return Err(errs);
    }
    Ok(Template {
        id: id.to_owned(),
        def,
        graph,
    })
}

/* /object_info */

/// A node input's spec in `/object_info` (`required`, then `optional`).
fn spec_of<'a>(info: &'a Value, class: &str, input: &str) -> Option<&'a Value> {
    let inputs = &info[class]["input"];
    inputs["required"]
        .get(input)
        .or_else(|| inputs["optional"].get(input))
}

/// Choice list of a combo input, in both forms ComfyUI uses: `[[…], {…}]` and `["COMBO", {options}]`.
pub fn combo(info: &Value, class: &str, input: &str) -> Option<Vec<String>> {
    let spec = spec_of(info, class, input)?;
    let list = match &spec[0] {
        Value::Array(l) => l,
        Value::String(s) if s == "COMBO" => spec[1]["options"].as_array()?,
        _ => return None,
    };
    Some(
        list.iter()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .collect(),
    )
}

/// LoRA files the server lists (LoraLoader's `lora_name`), exactly as written there: validation
/// compares the string, and a Windows server separates subfolders with `\\`.
pub fn lora_files(info: &Value) -> Vec<String> {
    combo(info, LORA_LOADER, "lora_name")
        .or_else(|| combo(info, LORA_LOADER_MODEL, "lora_name"))
        .unwrap_or_default()
}

/// How many model files of each loader kind the server has (Settings › Local).
pub fn model_counts(info: &Value) -> BTreeMap<&'static str, usize> {
    let n = |class: &str, input: &str| combo(info, class, input).map_or(0, |l| l.len());
    BTreeMap::from([
        ("checkpoints", n("CheckpointLoaderSimple", "ckpt_name")),
        ("diffusionModels", n("UNETLoader", "unet_name")),
        ("vae", n("VAELoader", "vae_name")),
        ("textEncoders", n("CLIPLoader", "clip_name")),
        ("loras", lora_files(info).len()),
    ])
}

/// Field order in the Composer for well-known names; the rest follows alphabetically.
const ORDER: [&str; 12] = [
    "prompt",
    "negative_prompt",
    "aspect_ratio",
    "duration",
    "seed",
    "ckpt_name",
    "unet_name",
    "steps",
    "cfg",
    "denoise",
    "sampler_name",
    "scheduler",
];
const RATIOS: [&str; 9] = [
    "1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9", "9:21",
];

fn rank(name: &str) -> i64 {
    ORDER
        .iter()
        .position(|n| *n == name)
        .map_or(0, |i| 100 - i as i64)
}

/// JSON Schema property for one flat input of a template, typed by `/object_info` (choices,
/// defaults, ranges) and the graph's own value; manifest values win.
fn property(name: &str, spec: &Value, graph: &Value, info: &Value) -> (Value, Option<String>) {
    let mut p = serde_json::Map::new();
    let mut missing = None;
    let first = targets(&spec["to"]).first().copied().unwrap_or_default();
    let (node, input) = split_target(first).unwrap_or_default();
    let class = graph[node]["class_type"].as_str().unwrap_or_default();
    let current = &graph[node]["inputs"][input];
    if let Some(opts) = spec["options"].as_object() {
        let mut keys: Vec<&String> = opts.keys().collect();
        keys.sort_by_key(|k| {
            (
                RATIOS.iter().position(|r| r == k).unwrap_or(RATIOS.len()),
                (*k).clone(),
            )
        });
        p.insert("type".into(), json!("string"));
        p.insert(
            "default".into(),
            spec["default"].clone().as_str().map_or_else(
                || json!(keys.first().map(|k| k.as_str()).unwrap_or("1:1")),
                |d| json!(d),
            ),
        );
        p.insert("enum".into(), json!(keys));
    } else if let Some(list) = combo(info, class, input) {
        if list.is_empty() {
            missing = Some(name.to_owned());
        }
        let def = spec["default"]
            .as_str()
            .or_else(|| current.as_str())
            .filter(|d| list.iter().any(|x| x == d))
            .map(str::to_owned)
            .or_else(|| list.first().cloned());
        p.insert("type".into(), json!("string"));
        if let Some(d) = def {
            p.insert("default".into(), json!(d));
        }
        p.insert("enum".into(), json!(list));
    } else {
        let ospec = spec_of(info, class, input);
        let kind = ospec.and_then(|s| s[0].as_str()).unwrap_or_default();
        let scaled = spec.get("scale").is_some();
        let ty = match (kind, current) {
            _ if name == "seed" => "integer",
            ("INT", _) => "integer",
            ("FLOAT", _) => "number",
            ("BOOLEAN", _) => "boolean",
            ("STRING", _) => "string",
            (_, Value::Number(n)) if n.is_i64() || n.is_u64() => "integer",
            (_, Value::Number(_)) => "number",
            (_, Value::Bool(_)) => "boolean",
            _ => "string",
        };
        p.insert("type".into(), json!(if scaled { "integer" } else { ty }));
        let opt = |k: &str| ospec.and_then(|s| s[1].get(k)).filter(|v| v.is_number());
        for k in ["minimum", "maximum"] {
            let from_info = if scaled || name == "seed" {
                None
            } else {
                opt(if k == "minimum" { "min" } else { "max" })
            };
            if let Some(v) = spec.get(k).or(from_info) {
                p.insert(k.into(), v.clone());
            }
        }
        let def = spec
            .get("default")
            .cloned()
            .or_else(|| {
                (!scaled && !current.is_null() && !current.is_array()).then(|| current.clone())
            })
            .filter(|_| name != "seed" && name != "prompt" && name != "negative_prompt");
        if let Some(d) = def {
            p.insert("default".into(), d);
        }
    }
    for k in ["title", "description"] {
        if let Some(v) = spec.get(k) {
            p.insert(k.into(), v.clone());
        }
    }
    p.insert("x-ui".into(), json!({ "order": rank(name) }));
    (Value::Object(p), missing)
}

/// Writes a field's default into its targets the way the frontend renders a value
/// (`src/catalog/workflow.ts`): ratio → width and height, `scale`/`offset` for numbers.
fn put_default(graph: &mut Value, spec: &Value, d: &Value) {
    let tg: Vec<String> = targets(&spec["to"])
        .into_iter()
        .map(str::to_owned)
        .collect();
    let values: Vec<Value> = match (spec["options"].as_object(), d.as_str()) {
        (Some(opts), Some(k)) => match opts.get(k).and_then(Value::as_array) {
            Some(wh) => wh.clone(),
            None => return,
        },
        (Some(_), None) => return,
        _ => {
            let v = match (spec["scale"].as_f64(), d.as_f64()) {
                (Some(scale), Some(n)) => {
                    json!((n * scale + spec["offset"].as_f64().unwrap_or(0.0)).round() as i64)
                }
                _ => d.clone(),
            };
            vec![v; tg.len()]
        }
    };
    for (t, v) in tg.iter().zip(values) {
        if let Some((node, input)) = split_target(t)
            && let Some(slot) = graph.get_mut(node).and_then(|n| n["inputs"].get_mut(input))
        {
            *slot = v;
        }
    }
}

/// One template as a catalog entry for the server described by `info`.
pub fn entry(t: &Template, info: &Value) -> Entry {
    let def = &t.def;
    let mut props = serde_json::Map::new();
    let mut required = Vec::new();
    let mut missing_models = Vec::new();
    // The graph carries the defaults the Composer shows, so a value the user leaves alone is one the
    // server has (e.g. the first installed checkpoint instead of the template's example file).
    let mut graph = t.graph.clone();
    for (name, spec) in def["inputs"].as_object().into_iter().flatten() {
        let (p, missing) = property(name, spec, &t.graph, info);
        if let Some(d) = p.get("default") {
            put_default(&mut graph, spec, d);
        }
        props.insert(name.clone(), p);
        missing_models.extend(missing);
        if name == "prompt" {
            required.push(json!("prompt"));
        }
    }
    for (name, spec) in def["media"].as_object().into_iter().flatten() {
        if name == "mask" {
            props.insert(name.clone(), json!({ "type": "string", "format": "uri" }));
            if spec["required"].as_bool() != Some(false) {
                required.push(json!(name));
            }
            continue;
        }
        let role = spec["role"]
            .as_str()
            .unwrap_or(if def["modality"] == "video" {
                "first"
            } else {
                "reference"
            });
        props.insert(
            name.clone(),
            json!({ "type": "string", "format": "uri", "x-ecru": { "roles": [role] } }),
        );
        if spec["required"].as_bool() != Some(false) {
            required.push(json!(name));
        }
    }
    let family = def["family"].as_str().map(str::to_owned);
    let lora = def["lora"].is_object().then(|| {
        let max = def["lora"]["max"].as_u64().unwrap_or(4);
        props.insert(
            "loras".into(),
            json!({
                "type": "array",
                "maxItems": max,
                "items": { "type": "object", "properties": {
                    "path": { "type": "string" },
                    "strength": { "type": "number", "minimum": 0, "maximum": 2, "default": 1 }
                } }
            }),
        );
        let families = def["lora"]["families"]
            .as_array()
            .cloned()
            .unwrap_or_else(|| family.iter().map(|f| json!(f)).collect());
        json!({
            "model": def["lora"]["model"],
            "clip": def["lora"]["clip"],
            "max": max,
            "families": families,
        })
    });
    let mut classes: Vec<&str> = t
        .graph
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(_, n)| n["class_type"].as_str())
        .collect();
    if let Some(l) = &lora {
        classes.push(if l["clip"].is_null() {
            LORA_LOADER_MODEL
        } else {
            LORA_LOADER
        });
    }
    classes.sort_unstable();
    classes.dedup();
    let missing_nodes: Vec<&str> = classes
        .into_iter()
        .filter(|c| info.get(*c).is_none())
        .collect();
    Entry {
        id: t.id.clone(),
        name: def["name"].as_str().unwrap_or(&t.id).to_owned(),
        family,
        description: def["description"].as_str().map(str::to_owned),
        modality: def["modality"].as_str().unwrap_or("image").to_owned(),
        tasks: def["tasks"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .collect(),
        schema: Some(json!({ "type": "object", "properties": props, "required": required })),
        pricing: Some(json!([{ "unit": "per_request", "price": 0 }])),
        workflow: Some(json!({
            "graph": graph,
            "inputs": def["inputs"],
            "media": def.get("media").cloned().unwrap_or(json!({})),
            "lora": lora,
            "missingNodes": missing_nodes,
            "missingModels": missing_models,
            "downloads": downloads(def, &t.graph, info),
            "loraFiles": lora_files(info),
        })),
        ..Entry::default()
    }
}

/* Connection: settings, router env, HTTP */

pub fn url_key(provider: &str) -> String {
    format!("local.{provider}.url")
}

pub fn loras_key(provider: &str) -> String {
    format!("local.{provider}.lorasDir")
}

/// `local.api: command`: the tool's folder and program.
pub fn dir_key(provider: &str) -> String {
    format!("local.{provider}.dir")
}

pub fn program_key(provider: &str) -> String {
    format!("local.{provider}.program")
}

/// `command` tools: the GPU's memory in GB (entered or detected), for the trainer presets.
pub fn vram_key(provider: &str) -> String {
    format!("local.{provider}.vramGb")
}

/// Trailing slashes off; only http(s) with a host; no credentials in the URL (the token goes into
/// the key store, so it never shows up in logs or job traces).
pub fn normalize_url(raw: &str) -> Result<String, String> {
    let s = raw.trim().trim_end_matches('/');
    if s.is_empty() {
        return Ok(String::new());
    }
    let u = reqwest::Url::parse(s).map_err(|_| format!("`{s}` is not a URL"))?;
    if !matches!(u.scheme(), "http" | "https") || u.host_str().is_none() {
        return Err("use an http:// or https:// URL, e.g. http://127.0.0.1:8188".into());
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err("put the token into the token field, not into the URL".into());
    }
    Ok(s.to_owned())
}

/// What the router gets: `url_env` = the stored URL for every valid package with `local`.
pub fn router_env(
    reg: &crate::providers::Registry,
    settings: &BTreeMap<String, String>,
) -> LocalEnv {
    let mut env = LocalEnv::default();
    for p in reg.packages.iter().filter(|p| p.is_valid()) {
        let local = p.manifest.as_ref().and_then(|m| m.local.as_ref());
        if let Some(name) = local.and_then(|l| l.client_env.clone()) {
            env.names.push(name.clone());
            env.vars.push((name, client_id(settings)));
        }
        let Some(name) = local.and_then(|l| l.url_env.clone()) else {
            continue;
        };
        env.names.push(name.clone());
        if let Some(url) = settings.get(&url_key(&p.id)).filter(|u| !u.is_empty()) {
            env.vars.push((name, url.clone()));
        }
    }
    env
}

/// Setting with this install's websocket client id (created once at startup).
pub const CLIENT_ID_KEY: &str = "local.clientId";

/// The client id the router sends with every prompt and the websocket listens as.
pub fn client_id(settings: &BTreeMap<String, String>) -> String {
    settings
        .get(CLIENT_ID_KEY)
        .filter(|s| !s.is_empty())
        .cloned()
        .unwrap_or_else(|| "ecru".into())
}

/// Env names Ecru owns (removed from the inherited environment) and the values it sets.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct LocalEnv {
    pub names: Vec<String>,
    pub vars: Vec<(String, String)>,
}

/// Connection of one package as the core uses it.
#[derive(Debug, Clone)]
pub struct Conn {
    pub url: String,
    pub token: Option<String>,
}

impl Conn {
    fn req(
        &self,
        http: &reqwest::Client,
        method: reqwest::Method,
        path: &str,
    ) -> reqwest::RequestBuilder {
        let mut r = http
            .request(method, format!("{}{path}", self.url))
            .timeout(FETCH_TIMEOUT);
        if let Some(t) = &self.token {
            r = r.bearer_auth(t);
        }
        r
    }

    /// GET a JSON route; errors never contain the token (it is a header) or the URL's query.
    pub async fn get(&self, http: &reqwest::Client, path: &str) -> Result<Value, String> {
        let res = self
            .req(http, reqwest::Method::GET, path)
            .send()
            .await
            .map_err(|e| unreachable(&self.url, &e))?;
        let status = res.status();
        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            return Err(format!(
                "ComfyUI at {} refused the request (HTTP {}): check the token",
                self.url,
                status.as_u16()
            ));
        }
        if !status.is_success() {
            return Err(format!("ComfyUI {path}: HTTP {}", status.as_u16()));
        }
        res.json()
            .await
            .map_err(|e| format!("ComfyUI {path}: {}", e.without_url()))
    }

    pub async fn post(
        &self,
        http: &reqwest::Client,
        path: &str,
        body: &Value,
    ) -> Result<(), String> {
        let res = self
            .req(http, reqwest::Method::POST, path)
            .json(body)
            .send()
            .await
            .map_err(|e| unreachable(&self.url, &e))?;
        if !res.status().is_success() {
            return Err(format!("ComfyUI {path}: HTTP {}", res.status().as_u16()));
        }
        Ok(())
    }
}

fn unreachable(url: &str, e: &reqwest::Error) -> String {
    let why = if e.is_timeout() {
        "no answer in time"
    } else if e.is_connect() {
        "connection refused or host not found"
    } else {
        "request failed"
    };
    format!(
        "ComfyUI at {url} is not reachable ({why}); start it or check the URL in Settings › Local"
    )
}

/// HTTP client for ComfyUI: short connect timeout, no redirects (the token must not travel on).
pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap_or_default()
}

/// `/object_info` per package, kept in memory until a refresh or a URL change.
#[derive(Default)]
pub struct InfoCache(Mutex<HashMap<String, (String, Arc<Value>)>>);

impl InfoCache {
    pub fn get(&self, provider: &str, url: &str) -> Option<Arc<Value>> {
        self.0
            .lock()
            .unwrap()
            .get(provider)
            .filter(|(u, _)| u == url)
            .map(|(_, v)| v.clone())
    }

    pub fn put(&self, provider: &str, url: &str, info: Value) -> Arc<Value> {
        let v = Arc::new(info);
        self.0
            .lock()
            .unwrap()
            .insert(provider.to_owned(), (url.to_owned(), v.clone()));
        v
    }

    pub fn forget(&self, provider: &str) {
        self.0.lock().unwrap().remove(provider);
    }
}

/// `/object_info`, from memory unless `force`.
pub async fn object_info(
    http: &reqwest::Client,
    cache: &InfoCache,
    provider: &str,
    conn: &Conn,
    force: bool,
) -> Result<Arc<Value>, String> {
    if !force && let Some(v) = cache.get(provider, &conn.url) {
        return Ok(v);
    }
    let info = conn.get(http, "/object_info").await?;
    if !info.is_object() {
        return Err("ComfyUI /object_info: not a JSON object".into());
    }
    Ok(cache.put(provider, &conn.url, info))
}

/// "Open download page" of a missing model file: the URL comes from the bundled or imported
/// template (schema: an official Hugging Face page), never from the frontend.
#[tauri::command]
pub fn model_page_open(
    app: AppHandle,
    provider: String,
    model: String,
    file: String,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let core = app.state::<Core>();
    let pkg = core.package(&provider)?;
    let url = pkg
        .workflows
        .iter()
        .find(|t| t.id == model)
        .and_then(|t| {
            t.def["models"]
                .as_array()?
                .iter()
                .find(|m| m["file"] == file.as_str())?["url"]
                .as_str()
                .map(str::to_owned)
        })
        .filter(|u| u.starts_with("https://huggingface.co/"))
        .ok_or_else(|| format!("{model} lists no download page for {file}"))?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

/// Settings › Local "Test connection".
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestResult {
    pub version: Option<String>,
    pub os: Option<String>,
    pub devices: Vec<Device>,
    pub models: BTreeMap<&'static str, usize>,
    pub templates: usize,
    /// Templates whose node classes the server lacks: id → classes.
    pub missing: BTreeMap<String, Vec<String>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub name: String,
    pub kind: String,
    pub vram_total: u64,
    pub vram_free: u64,
}

pub fn summarize(stats: &Value, info: &Value, templates: &[Template]) -> TestResult {
    let s = |p: &str| stats.pointer(p).and_then(Value::as_str).map(str::to_owned);
    let missing = templates
        .iter()
        .filter_map(|t| {
            let e = entry(t, info);
            let m: Vec<String> = e.workflow.as_ref()?["missingNodes"]
                .as_array()?
                .iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect();
            (!m.is_empty()).then(|| (t.id.clone(), m))
        })
        .collect();
    TestResult {
        version: s("/system/comfyui_version"),
        os: s("/system/os"),
        devices: stats["devices"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|d| Device {
                name: d["name"].as_str().unwrap_or_default().to_owned(),
                kind: d["type"].as_str().unwrap_or_default().to_owned(),
                vram_total: d["vram_total"].as_u64().unwrap_or(0),
                vram_free: d["vram_free"].as_u64().unwrap_or(0),
            })
            .collect(),
        models: model_counts(info),
        templates: templates.len(),
        missing,
    }
}

/// The server's prompt id of a router job (its submit response in the debug trace).
pub fn prompt_id(job: &Value) -> Option<String> {
    job["trace"]
        .as_array()?
        .iter()
        .find(|t| t["step"] == "submit")
        .and_then(|t| t["response"]["body"]["prompt_id"].as_str())
        .map(str::to_owned)
}

/// Where a prompt is in `/queue`: `Some(0)` running, `Some(n)` waiting at position n of the line
/// (the running prompt counts as position 1), `None` not queued.
pub fn queue_position(queue: &Value, prompt_id: &str) -> Option<usize> {
    let id_of = |item: &Value| item[1].as_str().map(str::to_owned);
    if queue["queue_running"]
        .as_array()?
        .iter()
        .any(|i| id_of(i).as_deref() == Some(prompt_id))
    {
        return Some(0);
    }
    let mut pending: Vec<&Value> = queue["queue_pending"].as_array()?.iter().collect();
    pending.sort_by_key(|i| i[0].as_i64().unwrap_or(0));
    let running = queue["queue_running"].as_array().map_or(0, Vec::len);
    pending
        .iter()
        .position(|i| id_of(i).as_deref() == Some(prompt_id))
        .map(|p| p + running + 1)
}

/// Stops a prompt at the server: removes it from the queue, interrupts it when it runs. ComfyUI ≥
/// 0.3.57 interrupts only the given prompt; older servers ignore the body and stop the running one,
/// so the interrupt is only sent while this prompt is the running one.
pub async fn cancel(http: &reqwest::Client, conn: &Conn, prompt_id: &str) -> Result<(), String> {
    let queue = conn.get(http, "/queue").await?;
    match queue_position(&queue, prompt_id) {
        Some(0) => {
            conn.post(http, "/interrupt", &json!({ "prompt_id": prompt_id }))
                .await
        }
        Some(_) => {
            conn.post(http, "/queue", &json!({ "delete": [prompt_id] }))
                .await
        }
        None => Ok(()),
    }
}

/* LoRA files */

/// The server file name for a library LoRA without copying: its file name (case-insensitive, also
/// inside a subfolder of `models/loras`).
pub fn match_lora(files: &[String], file_name: &str) -> Option<String> {
    let base = |s: &str| {
        s.rsplit(['/', '\\'])
            .next()
            .unwrap_or(s)
            .to_ascii_lowercase()
    };
    let want = base(file_name);
    if want.is_empty() {
        return None;
    }
    files
        .iter()
        .find(|f| f.to_ascii_lowercase() == want)
        .or_else(|| files.iter().find(|f| base(f) == want))
        .cloned()
}

/// File name a library LoRA gets in the configured LoRA folder: readable, unique per library entry.
pub fn copy_name(lora_id: &str, file_name: &str) -> String {
    let stem: String = file_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(file_name)
        .trim_end_matches(".safetensors")
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(60)
        .collect();
    let short: String = lora_id
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .take(8)
        .collect();
    format!("ecru-{stem}-{short}.safetensors")
}

/// Copies a library file into `dir` once (same size = already there); returns the server name.
pub fn copy_lora(dir: &Path, src: &Path, name: &str) -> Result<String, String> {
    if !dir.is_dir() {
        return Err(format!(
            "the LoRA folder {} does not exist; check Settings › Local",
            dir.display()
        ));
    }
    let dest = dir.join(name);
    let size = std::fs::metadata(src)
        .map_err(|e| format!("the LoRA file is missing: {e}"))?
        .len();
    if std::fs::metadata(&dest).is_ok_and(|m| m.len() == size) {
        return Ok(name.to_owned());
    }
    let tmp = dest.with_extension("part");
    std::fs::copy(src, &tmp)
        .and_then(|_| std::fs::rename(&tmp, &dest))
        .map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            format!("cannot copy the LoRA into {}: {e}", dir.display())
        })?;
    Ok(name.to_owned())
}

/* Core: connection per package, catalog, Settings › Local commands */

/// The `loras` entry of `/internal/folder_paths`: the folders ComfyUI reads LoRAs from. Servers send
/// the paths (`[p…]`); the raw `[[p…], [ext…]]` tuple is read too.
pub fn lora_folders(v: &Value) -> Vec<String> {
    let list = match &v["loras"] {
        Value::Array(a) if a.first().is_some_and(Value::is_array) => &a[0],
        x => x,
    };
    list.as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| p.as_str().map(str::to_owned))
        .collect()
}

/// The server's LoRA folders; empty when it does not tell (older servers answer 404).
pub async fn folder_paths(http: &reqwest::Client, conn: &Conn) -> Vec<String> {
    conn.get(http, "/internal/folder_paths")
        .await
        .map(|v| lora_folders(&v))
        .unwrap_or_default()
}

/// Why a LoRA copied into `dir` cannot be used: ComfyUI does not read that folder.
pub fn unlisted(name: &str, dir: &Path, folders: &[String]) -> String {
    format!(
        "lora:Copied {name} to {}, but ComfyUI does not list it. ComfyUI reads LoRAs from: {}. Set that folder in Settings › Local.",
        dir.display(),
        if folders.is_empty() {
            "its models/loras folder".to_owned()
        } else {
            folders.join(", ")
        }
    )
}

/// The server's name of a LoRA just copied into `dir`, from a fresh `/object_info` (the cached list
/// predates the copy); an error before the job is submitted when ComfyUI does not list it.
pub async fn listed_copy(
    core: &Core,
    provider: &str,
    name: &str,
    dir: &Path,
) -> Result<String, String> {
    let Some(conn) = conn(core, &core.package(provider)?)? else {
        return Ok(name.to_owned());
    };
    let info = object_info(&core.comfy_http, &core.comfy_info, provider, &conn, true).await?;
    match match_lora(&lora_files(&info), name) {
        Some(found) => Ok(found),
        None => Err(unlisted(
            name,
            dir,
            &folder_paths(&core.comfy_http, &conn).await,
        )),
    }
}

/// `dir` is `root` or below it (symlinks and `..` resolved where the paths exist).
pub fn is_inside(dir: &Path, root: &Path) -> bool {
    let c = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    c(dir).starts_with(c(root))
}

/// The LoRA folder must be ComfyUI's; Ecru's own data folder (library LoRAs live in `loras/`) is a
/// common mix-up, and copying into it only duplicates files ComfyUI never sees.
pub fn check_loras_dir(dir: &Path, data: &Path) -> Result<(), String> {
    if is_inside(dir, data) {
        return Err(format!(
            "{} is Ecru's own data folder, where it keeps library LoRAs. Set ComfyUI's models/loras folder instead; Ecru copies library LoRAs into it.",
            dir.display()
        ));
    }
    Ok(())
}

/// A server on this computer, whose folder paths are paths here too.
pub fn is_local_url(url: &str) -> bool {
    reqwest::Url::parse(url)
        .ok()
        .is_some_and(|u| matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoraFolder {
    pub path: String,
    pub exists: bool,
}

/// Settings › Local: the LoRA folders a ComfyUI on this computer reads; empty for other servers or
/// when the server does not tell. The URL may be a not yet saved one from the form.
#[tauri::command]
pub async fn local_lora_folders(
    app: AppHandle,
    provider: String,
    url: Option<String>,
) -> Result<Vec<LoraFolder>, String> {
    let core = app.state::<Core>();
    let pkg = core.package(&provider)?;
    let conn = match url.map(|u| normalize_url(&u)).transpose()? {
        Some(u) if !u.is_empty() => Conn {
            url: u,
            token: core.key_for(&pkg)?,
        },
        _ => match conn(&core, &pkg)? {
            Some(c) => c,
            None => return Ok(Vec::new()),
        },
    };
    if !is_local_url(&conn.url) {
        return Ok(Vec::new());
    }
    Ok(folder_paths(&core.comfy_http, &conn)
        .await
        .into_iter()
        .map(|path| LoraFolder {
            exists: Path::new(&path).is_dir(),
            path,
        })
        .collect())
}

use crate::{Core, catalog::CatalogState, db, providers::Package};
use tauri::{AppHandle, Manager, State};

/// The package's `local` section when it is a valid ComfyUI package.
fn local_of(pkg: &Package) -> Option<&crate::providers::LocalSpec> {
    pkg.manifest
        .as_ref()
        .and_then(|m| m.local.as_ref())
        .filter(|l| l.api == "comfyui" && pkg.is_valid())
}

/// The stored URL (none = not configured) and token of a package.
pub fn conn(core: &Core, pkg: &Package) -> Result<Option<Conn>, String> {
    if local_of(pkg).is_none() {
        return Ok(None);
    }
    let settings = db::settings(&core.db.lock().unwrap()).map_err(|e| e.to_string())?;
    let Some(url) = settings.get(&url_key(&pkg.id)).filter(|u| !u.is_empty()) else {
        return Ok(None);
    };
    Ok(Some(Conn {
        url: url.clone(),
        token: core.key_for(pkg)?,
    }))
}

/// The configured LoRA folder of a package (same machine as ComfyUI).
pub fn loras_dir(core: &Core, provider: &str) -> Option<PathBuf> {
    db::settings(&core.db.lock().unwrap())
        .ok()?
        .get(&loras_key(provider))
        .filter(|d| !d.trim().is_empty())
        .map(PathBuf::from)
}

/// Catalog of a workflow package: nothing without a URL (no error: ComfyUI is optional), the
/// templates typed by /object_info when the server answers, nothing plus the reason when it does not.
pub async fn catalog(core: &Core, pkg: &Package, force: bool) -> CatalogState {
    let state = |entries: Vec<Entry>, error: Option<String>| CatalogState {
        provider: pkg.id.clone(),
        kind: crate::providers::CatalogKind::Workflows,
        entries,
        fetched_at: None,
        stale: false,
        error,
    };
    let conn = match conn(core, pkg) {
        Ok(Some(c)) => c,
        Ok(None) => return state(Vec::new(), None),
        Err(e) => return state(Vec::new(), Some(e)),
    };
    let copy = loras_dir(core, &pkg.id).is_some();
    match object_info(&core.comfy_http, &core.comfy_info, &pkg.id, &conn, force).await {
        Ok(info) => {
            let mut list: Vec<Entry> = pkg.workflows.iter().map(|t| entry(t, &info)).collect();
            for e in &mut list {
                if let Some(wf) = &mut e.workflow {
                    wf["loraCopy"] = json!(copy);
                }
            }
            state(list, None)
        }
        Err(e) => {
            core.comfy_info.forget(&pkg.id);
            state(Vec::new(), Some(crate::keys::redact(&e)))
        }
    }
}

/// Recomputes the router env from the stored URLs; restarts the router when it changed.
pub fn apply_env(core: &Core) -> Result<bool, String> {
    let settings = db::settings(&core.db.lock().unwrap()).map_err(|e| e.to_string())?;
    let next = router_env(&core.registry(), &settings);
    let mut cur = core.local_env.lock().unwrap();
    if *cur == next {
        return Ok(false);
    }
    *cur = next;
    drop(cur);
    log::info!("local server URLs changed; restarting router");
    core.sidecar.restart();
    Ok(true)
}

/// One row of Settings › Local.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalInfo {
    pub provider: String,
    pub name: String,
    pub api: String,
    pub url: String,
    pub default_url: Option<String>,
    pub loras_dir: String,
    /// Env name of the optional token (key store) and whether one is stored.
    pub token: Option<String>,
    pub token_set: bool,
    pub templates: usize,
    pub warnings: Vec<String>,
    /// `command` tools: folder, program (default from provider.yaml), number of trainers.
    pub dir: String,
    pub program: String,
    pub default_program: Option<String>,
    pub trainers: usize,
    pub vram_gb: Option<u64>,
    /// Ecru's data folder: the LoRA folder must not be in it.
    pub data_dir: String,
}

/// A bundled `local.api: command` package (user packages never run programs).
fn command_of(pkg: &Package) -> Option<&crate::providers::LocalSpec> {
    pkg.manifest
        .as_ref()
        .and_then(|m| m.local.as_ref())
        .filter(|l| {
            l.api == "command" && pkg.is_valid() && pkg.origin == crate::providers::Origin::Builtin
        })
}

#[tauri::command]
pub fn local_list(core: State<Core>) -> Result<Vec<LocalInfo>, String> {
    let settings = db::settings(&core.db.lock().unwrap()).map_err(|e| e.to_string())?;
    let stored: Vec<String> = core.keys.env()?.into_iter().map(|(k, _)| k).collect();
    Ok(core
        .registry()
        .packages
        .iter()
        .filter_map(|p| {
            let l = local_of(p).or_else(|| command_of(p))?;
            let token = p.key_names().first().cloned();
            Some(LocalInfo {
                provider: p.id.clone(),
                name: p.manifest.as_ref()?.name.clone(),
                api: l.api.clone(),
                url: settings.get(&url_key(&p.id)).cloned().unwrap_or_default(),
                default_url: l.default_url.clone(),
                loras_dir: settings.get(&loras_key(&p.id)).cloned().unwrap_or_default(),
                token_set: token.as_ref().is_some_and(|t| stored.contains(t)),
                token,
                templates: p.workflows.len(),
                warnings: p.template_errors.clone(),
                dir: settings.get(&dir_key(&p.id)).cloned().unwrap_or_default(),
                program: settings
                    .get(&program_key(&p.id))
                    .cloned()
                    .unwrap_or_default(),
                default_program: l.program.clone(),
                trainers: p
                    .training
                    .as_ref()
                    .map_or(0, |t| t["trainers"].as_array().map_or(0, Vec::len)),
                vram_gb: settings.get(&vram_key(&p.id)).and_then(|v| v.parse().ok()),
                data_dir: core.data.to_string_lossy().into_owned(),
            })
        })
        .collect())
}

/// Saves a ComfyUI package's URL and LoRA folder (the router restarts only when the URL changed), or
/// a command tool's folder and program.
#[tauri::command]
pub fn local_set(
    core: State<Core>,
    provider: String,
    url: Option<String>,
    loras_dir: Option<String>,
    dir: Option<String>,
    program: Option<String>,
    vram_gb: Option<u64>,
) -> Result<bool, String> {
    let pkg = core.package(&provider)?;
    if command_of(&pkg).is_some() {
        if vram_gb.is_some_and(|g| g == 0 || g > 1024) {
            return Err("enter the GPU memory in GB, e.g. 12".into());
        }
        let dir = dir.unwrap_or_default();
        let dir = dir.trim();
        if !dir.is_empty() && !Path::new(dir).is_dir() {
            return Err(format!("the folder {dir} does not exist on this computer"));
        }
        let conn = core.db.lock().unwrap();
        db::set_setting(&conn, &dir_key(&provider), dir).map_err(|e| e.to_string())?;
        db::set_setting(
            &conn,
            &program_key(&provider),
            program.unwrap_or_default().trim(),
        )
        .map_err(|e| e.to_string())?;
        db::set_setting(
            &conn,
            &vram_key(&provider),
            &vram_gb.map(|g| g.to_string()).unwrap_or_default(),
        )
        .map_err(|e| e.to_string())?;
        return Ok(false);
    }
    local_of(&pkg).ok_or_else(|| format!("{provider} is not a local server package"))?;
    let url = normalize_url(&url.unwrap_or_default())?;
    let loras = loras_dir.unwrap_or_default();
    let loras = loras.trim();
    if !loras.is_empty() && !Path::new(loras).is_dir() {
        return Err(format!(
            "the folder {loras} does not exist on this computer"
        ));
    }
    if !loras.is_empty() {
        check_loras_dir(Path::new(loras), &core.data)?;
    }
    {
        let conn = core.db.lock().unwrap();
        db::set_setting(&conn, &url_key(&provider), &url).map_err(|e| e.to_string())?;
        db::set_setting(&conn, &loras_key(&provider), loras).map_err(|e| e.to_string())?;
    }
    core.comfy_info.forget(&provider);
    apply_env(&core)
}

/// GPU name and memory (GB, rounded) from `nvidia-smi --query-gpu=name,memory.total
/// --format=csv,noheader,nounits` (memory in MiB); the largest card when there are several.
pub fn parse_nvidia_smi(text: &str) -> Option<(String, u64)> {
    text.lines()
        .filter_map(|l| {
            let (name, mib) = l.rsplit_once(',')?;
            let mib: f64 = mib.trim().parse().ok()?;
            Some((name.trim().to_owned(), (mib / 1024.0).round() as u64))
        })
        .max_by_key(|(_, gb)| *gb)
}

/// Settings › Local "Detect": the NVIDIA GPU of this computer, if `nvidia-smi` answers.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Gpu {
    pub name: String,
    pub vram_gb: u64,
}

#[tauri::command]
pub async fn local_vram_detect() -> Result<Option<Gpu>, String> {
    let mut cmd = tokio::process::Command::new("nvidia-smi");
    cmd.args([
        "--query-gpu=name,memory.total",
        "--format=csv,noheader,nounits",
    ]);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let Ok(out) = cmd.output().await else {
        return Ok(None);
    };
    Ok(out
        .status
        .success()
        .then(|| parse_nvidia_smi(&String::from_utf8_lossy(&out.stdout)))
        .flatten()
        .map(|(name, vram_gb)| Gpu { name, vram_gb }))
}

/// Checks a command tool: the folder holds `entry`, the program starts (`--version`). Returns its
/// version line.
#[tauri::command]
pub async fn local_check(
    app: AppHandle,
    provider: String,
    dir: String,
    program: String,
) -> Result<String, String> {
    let core = app.state::<Core>();
    let pkg = core.package(&provider)?;
    let l = command_of(&pkg).ok_or_else(|| format!("{provider} is not a local tool package"))?;
    let dir = PathBuf::from(dir.trim());
    if let Some(entry) = &l.entry
        && !dir.join(entry).is_file()
    {
        return Err(format!(
            "{} has no {entry}; pick the tool's folder",
            dir.display()
        ));
    }
    let program = Some(program.trim().to_owned())
        .filter(|p| !p.is_empty())
        .or_else(|| l.program.clone())
        .unwrap_or_else(|| "python".into());
    let out = tokio::process::Command::new(&program)
        .arg("--version")
        .current_dir(&dir)
        .output()
        .await
        .map_err(|e| format!("cannot start {program}: {e}"))?;
    let text = String::from_utf8_lossy(if out.stdout.is_empty() {
        &out.stderr
    } else {
        &out.stdout
    })
    .trim()
    .to_owned();
    if !out.status.success() {
        return Err(format!("{program} --version failed: {text}"));
    }
    Ok(text)
}

/// "Test connection": version, GPUs, model counts; also refreshes /object_info. The URL may be a
/// not yet saved one from the form.
#[tauri::command]
pub async fn local_test(
    app: AppHandle,
    provider: String,
    url: Option<String>,
) -> Result<TestResult, String> {
    let core = app.state::<Core>();
    let pkg = core.package(&provider)?;
    local_of(&pkg).ok_or_else(|| format!("{provider} is not a local server package"))?;
    let conn = match url.map(|u| normalize_url(&u)).transpose()? {
        Some(u) if !u.is_empty() => Conn {
            url: u,
            token: core.key_for(&pkg)?,
        },
        _ => conn(&core, &pkg)?.ok_or("enter the server URL first")?,
    };
    let run = async {
        let stats = conn.get(&core.comfy_http, "/system_stats").await?;
        let info = object_info(&core.comfy_http, &core.comfy_info, &pkg.id, &conn, true).await?;
        Ok::<_, String>(summarize(&stats, &info, &pkg.workflows))
    };
    run.await.map_err(|e| crate::keys::redact(&e))
}

/* Workflow import */

/// A file-system safe template id from a name: `my-portrait-flow`, unique among `taken`.
pub fn template_id(name: &str, taken: &[String]) -> String {
    let mut base = String::new();
    for c in name.trim().to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            base.push(c);
        } else if !base.ends_with('-') && !base.is_empty() {
            base.push('-');
        }
    }
    let base = base
        .trim_end_matches('-')
        .chars()
        .take(48)
        .collect::<String>();
    let base = if base.is_empty() {
        "workflow".to_owned()
    } else {
        base
    };
    let mut id = base.clone();
    let mut n = 2;
    while taken.contains(&id) {
        id = format!("{base}-{n}");
        n += 1;
    }
    id
}

/// Validates an imported template (schema, API format, every target) and writes `<id>.yaml` plus
/// `<id>.json` into `dir` (the package's user `workflows/` folder). Returns the id.
pub fn save_template(
    dir: &Path,
    taken: &[String],
    mut def: Value,
    graph: &Value,
) -> Result<String, String> {
    match format_of(graph) {
        Format::Api => {}
        Format::Ui => {
            return Err(
                "this is the editor format; in ComfyUI use File → Export (API) and import that file"
                    .into(),
            );
        }
        Format::Invalid(e) => return Err(format!("not a ComfyUI workflow: {e}")),
    }
    let name = def["name"].as_str().unwrap_or_default().trim().to_owned();
    if name.is_empty() {
        return Err("give the template a name".into());
    }
    let id = template_id(&name, taken);
    def["graph"] = json!(format!("{id}.json"));
    let errs: Vec<String> = VALIDATOR
        .iter_errors(&def)
        .take(3)
        .map(|e| format!("{}: {e}", e.instance_path()))
        .chain(check_template(&def, graph))
        .collect();
    if !errs.is_empty() {
        return Err(errs.join("; "));
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let yaml = serde_yaml_ng::to_string(&def).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(graph).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(format!("{id}.json")), json + "\n")
        .and_then(|()| {
            std::fs::write(
                dir.join(format!("{id}.yaml")),
                format!("# Imported in Ecru (Settings › Local › Import workflow).\n{yaml}"),
            )
        })
        .map_err(|e| format!("cannot write the template: {e}"))?;
    Ok(id)
}

/// Saves an imported workflow as a template of `provider` (user packages folder) and rescans.
#[tauri::command]
pub async fn workflow_save(
    app: AppHandle,
    provider: String,
    manifest: Value,
    graph: Value,
) -> Result<String, String> {
    let core = app.state::<Core>();
    let pkg = core.package(&provider)?;
    local_of(&pkg).ok_or_else(|| format!("{provider} is not a ComfyUI package"))?;
    let taken: Vec<String> = pkg.workflows.iter().map(|t| t.id.clone()).collect();
    let dir = core.paths.user.join(&provider).join("workflows");
    let id = save_template(&dir, &taken, manifest, &graph)?;
    log::info!("workflow template {id} imported into {provider}");
    crate::rescan(&app).await?;
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../providers/comfyui-local")
    }

    fn mock_info() -> Value {
        let text = std::fs::read_to_string(repo().join("fixtures/raw/object_info.json")).unwrap();
        serde_json::from_str(&text).unwrap()
    }

    #[test]
    fn detects_api_and_editor_formats() {
        assert_eq!(
            format_of(&json!({ "3": { "class_type": "KSampler", "inputs": {} } })),
            Format::Api
        );
        assert_eq!(
            format_of(&json!({ "nodes": [], "links": [], "version": 0.4 })),
            Format::Ui
        );
        assert!(matches!(format_of(&json!([])), Format::Invalid(_)));
        assert!(matches!(
            format_of(&json!({ "3": { "inputs": {} } })),
            Format::Invalid(_)
        ));
    }

    #[test]
    fn reads_both_combo_forms_and_lora_files() {
        let info = json!({
            "CheckpointLoaderSimple": { "input": { "required": { "ckpt_name": [["a.safetensors", "b.ckpt"], {}] } } },
            "UNETLoader": { "input": { "required": { "unet_name": ["COMBO", { "options": ["flux.safetensors"] }] } } },
            "LoraLoader": { "input": { "required": { "lora_name": [["x.safetensors", "sub\\y.safetensors"], {}] } } },
            "KSampler": { "input": { "required": { "steps": ["INT", { "default": 20 }] } } }
        });
        assert_eq!(
            combo(&info, "CheckpointLoaderSimple", "ckpt_name").unwrap(),
            ["a.safetensors", "b.ckpt"]
        );
        assert_eq!(
            combo(&info, "UNETLoader", "unet_name").unwrap(),
            ["flux.safetensors"]
        );
        assert_eq!(combo(&info, "KSampler", "steps"), None);
        assert_eq!(lora_files(&info), ["x.safetensors", "sub\\y.safetensors"]);
        assert_eq!(model_counts(&info)["checkpoints"], 2);
        assert_eq!(model_counts(&info)["vae"], 0);
    }

    #[test]
    fn template_checks_name_missing_nodes_and_inputs() {
        let graph = json!({ "6": { "class_type": "CLIPTextEncode", "inputs": { "text": "" } } });
        let ok = json!({ "inputs": { "prompt": { "to": "6.inputs.text" } } });
        assert!(check_template(&ok, &graph).is_empty());
        let bad = json!({
            "inputs": { "prompt": { "to": "6.inputs.txt" }, "seed": { "to": "9.inputs.seed" } },
            "media": { "image": { "to": "6.text" } },
            "lora": { "model": ["4", 0] }
        });
        let errs = check_template(&bad, &graph);
        assert_eq!(errs.len(), 4, "{errs:?}");
        assert!(errs[0].contains("node 6 has no input `txt`"));
        let ui = check_template(&ok, &json!({ "nodes": [], "links": [] }));
        assert!(ui[0].contains("Export (API)"));
    }

    #[test]
    fn bundled_templates_load_without_errors() {
        let (list, errs) = load_templates(&repo());
        assert!(errs.is_empty(), "{errs:?}");
        assert!(list.len() >= 5, "{}", list.len());
    }

    #[test]
    fn template_entries_take_choices_and_ranges_from_object_info() {
        let (list, _) = load_templates(&repo());
        let info = mock_info();
        let t = list.iter().find(|t| t.id == "sd15-t2i").unwrap();
        let e = entry(t, &info);
        let props = &e.schema.as_ref().unwrap()["properties"];
        assert_eq!(
            props["ckpt_name"]["enum"][0],
            "v1-5-pruned-emaonly-fp16.safetensors"
        );
        assert_eq!(props["sampler_name"]["default"], "euler");
        assert_eq!(props["steps"]["type"], "integer");
        assert_eq!(props["aspect_ratio"]["enum"][0], "1:1");
        assert_eq!(props["seed"]["type"], "integer");
        assert!(props["seed"].get("default").is_none());
        assert_eq!(props["loras"]["maxItems"], 4);
        let wf = e.workflow.as_ref().unwrap();
        assert_eq!(wf["missingNodes"], json!([]));
        assert_eq!(wf["lora"]["families"], json!(["sd1.5"]));
        assert!(
            wf["loraFiles"]
                .as_array()
                .unwrap()
                .contains(&json!("characters/mock-face.safetensors"))
        );
        assert_eq!(e.pricing.as_ref().unwrap()[0]["price"], 0);
        let g = &wf["graph"];
        assert_eq!(g["5"]["inputs"]["width"], 512, "aspect default 1:1");
        assert_eq!(
            g["4"]["inputs"]["ckpt_name"],
            "v1-5-pruned-emaonly-fp16.safetensors"
        );
        let flux = list.iter().find(|t| t.id == "flux-dev-t2i").unwrap();
        let fg = entry(flux, &info).workflow.unwrap()["graph"].clone();
        assert_eq!(fg["48"]["inputs"]["width"], 1024);
        let wan = list.iter().find(|t| t.id == "wan22-5b-t2v").unwrap();
        let wg = entry(wan, &info).workflow.unwrap()["graph"].clone();
        assert_eq!(wg["55"]["inputs"]["length"], 73, "3 s × 24 fps + 1");
        assert_eq!(wg["55"]["inputs"]["width"], 1280);

        // A server without the video nodes: the template names them, a missing model list too.
        let mut bare = info.clone();
        bare.as_object_mut().unwrap().remove("SaveVideo");
        bare["UNETLoader"]["input"]["required"]["unet_name"] = json!([[], {}]);
        let video = list.iter().find(|t| t.id == "wan22-5b-i2v").unwrap();
        let wf = entry(video, &bare).workflow.unwrap();
        assert_eq!(wf["missingNodes"], json!(["SaveVideo"]));
        assert_eq!(wf["missingModels"], json!(["unet_name"]));
    }

    #[test]
    fn lora_folders_read_both_shapes() {
        let paths = json!({ "loras": ["C:\\ComfyUI\\models\\loras", "D:\\more"], "vae": ["x"] });
        assert_eq!(
            lora_folders(&paths),
            ["C:\\ComfyUI\\models\\loras", "D:\\more"]
        );
        let tuple = json!({ "loras": [["/srv/loras"], [".safetensors"]] });
        assert_eq!(lora_folders(&tuple), ["/srv/loras"]);
        assert!(lora_folders(&json!({})).is_empty());
        assert!(lora_folders(&Value::Null).is_empty());
    }

    #[test]
    fn copied_lora_must_be_listed() {
        let dir = Path::new("/tmp/loras");
        let name = "ecru-krea-abc12345.safetensors";
        let listed = vec![format!("ecru\\{name}")];
        assert_eq!(
            match_lora(&listed, name).as_deref(),
            Some(listed[0].as_str())
        );
        assert_eq!(match_lora(&[], name), None);
        let e = unlisted(name, dir, &["C:\\ComfyUI\\models\\loras".into()]);
        assert!(e.starts_with("lora:Copied ecru-krea-abc12345.safetensors to /tmp/loras, but"));
        assert!(e.contains("reads LoRAs from: C:\\ComfyUI\\models\\loras. Set that folder"));
        assert!(unlisted(name, dir, &[]).contains("from: its models/loras folder."));
    }

    #[test]
    fn loras_dir_must_not_be_ecrus_data_folder() {
        let data = std::env::temp_dir().join(format!("ecru-data-{}", std::process::id()));
        let own = data.join("loras");
        std::fs::create_dir_all(&own).unwrap();
        assert!(check_loras_dir(&data, &data).is_err());
        let e = check_loras_dir(&own, &data).unwrap_err();
        assert!(e.contains("Ecru's own data folder") && e.contains("models/loras"));
        assert!(check_loras_dir(&own.join("..").join("loras"), &data).is_err());
        assert!(check_loras_dir(Path::new("/opt/ComfyUI/models/loras"), &data).is_ok());
        let sibling = PathBuf::from(format!("{}-other", data.display()));
        assert!(!is_inside(&sibling, &data));
        std::fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn local_urls() {
        assert!(is_local_url("http://127.0.0.1:8188"));
        assert!(is_local_url("http://localhost:8000"));
        assert!(is_local_url("http://[::1]:8188"));
        assert!(!is_local_url("http://192.168.1.5:8188"));
        assert!(!is_local_url("https://comfy.example.com"));
    }

    #[test]
    fn nvidia_smi_lines_give_name_and_gigabytes() {
        assert_eq!(
            parse_nvidia_smi("NVIDIA GeForce RTX 3060, 12288\n"),
            Some(("NVIDIA GeForce RTX 3060".into(), 12))
        );
        assert_eq!(
            parse_nvidia_smi("NVIDIA GeForce RTX 4090, 24564\r\nNVIDIA GeForce GTX 1650, 4096\n"),
            Some(("NVIDIA GeForce RTX 4090".into(), 24)),
            "the largest card"
        );
        assert_eq!(parse_nvidia_smi("No devices were found"), None);
        assert_eq!(parse_nvidia_smi(""), None);
    }

    #[test]
    fn every_template_lists_its_model_files_with_a_download_page() {
        let (list, errors) = load_templates(&repo());
        assert!(errors.is_empty(), "{errors:?}");
        let file_inputs = ["ckpt_name", "unet_name", "clip_name", "vae_name"];
        for t in &list {
            let models = t.def["models"]
                .as_array()
                .unwrap_or_else(|| panic!("{}", t.id));
            for m in models {
                let url = m["url"].as_str().unwrap();
                assert!(url.starts_with("https://huggingface.co/"), "{url}");
                assert!(url.ends_with(m["file"].as_str().unwrap()), "{url}");
                assert!(m["bytes"].as_u64().unwrap() > 1_000_000, "{url}");
            }
            for (name, spec) in t.def["inputs"].as_object().unwrap() {
                let (node, input) = split_target(targets(&spec["to"])[0]).unwrap();
                if !file_inputs.iter().any(|f| input.starts_with(f)) {
                    continue;
                }
                let file = spec["default"]
                    .as_str()
                    .or_else(|| t.graph[node]["inputs"][input].as_str())
                    .unwrap();
                assert!(
                    models
                        .iter()
                        .any(|m| m["file"] == file && m["input"] == name.as_str()),
                    "{}: {name} = {file} has no download entry",
                    t.id
                );
            }
        }
    }

    #[test]
    fn missing_model_files_are_named_with_their_download() {
        let (list, _) = load_templates(&repo());
        let info = mock_info();
        let get = |id: &str| list.iter().find(|t| t.id == id).unwrap();
        let d = |id: &str| entry(get(id), &info).workflow.unwrap()["downloads"].clone();
        // The mock has the Wan 2.1 VAE and the text encoder, but neither 14B expert.
        let wan = d("wan22-14b-i2v");
        let missing: Vec<&str> = wan
            .as_array()
            .unwrap()
            .iter()
            .filter(|m| m["missing"] == true)
            .map(|m| m["file"].as_str().unwrap())
            .collect();
        assert_eq!(
            missing,
            [
                "wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors",
                "wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors"
            ]
        );
        assert_eq!(wan[0]["folder"], "diffusion_models");
        assert_eq!(wan[0]["bytes"], 14294742832u64);
        // Alternatives for one input: one installed checkpoint satisfies the inpaint template.
        let inpaint = d("checkpoint-inpaint");
        assert!(
            inpaint
                .as_array()
                .unwrap()
                .iter()
                .all(|m| m["missing"] == false),
            "{inpaint}"
        );
        // A server listing the file in a subfolder with another case still has it.
        let mut sub = info.clone();
        sub["CheckpointLoaderSimple"]["input"]["required"]["ckpt_name"] =
            json!([["SD\\V1-5-PRUNED-EMAONLY-FP16.safetensors"], {}]);
        let sd = entry(get("sd15-t2i"), &sub).workflow.unwrap()["downloads"].clone();
        assert_eq!(sd[0]["missing"], false);
        sub["CheckpointLoaderSimple"]["input"]["required"]["ckpt_name"] =
            json!([["other.safetensors"], {}]);
        let sd = entry(get("sd15-t2i"), &sub).workflow.unwrap()["downloads"].clone();
        assert_eq!(sd[0]["missing"], true);
        // The mask slot is a plain uri field (no image role), required.
        let e = entry(get("checkpoint-inpaint"), &info);
        let schema = e.schema.unwrap();
        assert_eq!(
            schema["properties"]["mask"],
            json!({ "type": "string", "format": "uri" })
        );
        assert!(
            schema["required"]
                .as_array()
                .unwrap()
                .contains(&json!("mask"))
        );
    }

    #[test]
    fn router_env_sets_the_url_only_when_stored() {
        let reg = crate::providers::Registry::discover(
            &crate::providers::tests::repo_providers(),
            Path::new("/none"),
            true,
            &|p: &Path| {
                Ok(p.parent()
                    .unwrap()
                    .file_name()
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .into())
            },
        );
        let mut settings = BTreeMap::new();
        settings.insert(CLIENT_ID_KEY.into(), "ecru-test".into());
        let env = router_env(&reg, &settings);
        assert_eq!(env.names, ["COMFYUI_CLIENT_ID", "COMFYUI_URL"]);
        let id = ("COMFYUI_CLIENT_ID".to_owned(), "ecru-test".to_owned());
        assert_eq!(
            env.vars,
            std::slice::from_ref(&id),
            "the client id is always set"
        );
        settings.insert(url_key("comfyui-local"), "http://terra-pc:8188".into());
        let changed = router_env(&reg, &settings);
        assert_eq!(
            changed.vars,
            [
                id,
                ("COMFYUI_URL".to_owned(), "http://terra-pc:8188".to_owned())
            ]
        );
        assert_ne!(env, changed, "a URL change restarts the router");
    }

    #[test]
    fn urls_are_normalized_and_never_carry_credentials() {
        assert_eq!(
            normalize_url(" http://127.0.0.1:8188/ ").unwrap(),
            "http://127.0.0.1:8188"
        );
        assert_eq!(normalize_url("").unwrap(), "");
        assert!(normalize_url("ftp://x").is_err());
        assert!(normalize_url("terra-pc:8188").is_err());
        assert!(normalize_url("http://user:secret@terra-pc:8188").is_err());
    }

    #[test]
    fn queue_positions_and_prompt_ids() {
        let q = json!({
            "queue_running": [[4, "run", {}, {}, []]],
            "queue_pending": [[6, "b", {}, {}, []], [5, "a", {}, {}, []]]
        });
        assert_eq!(queue_position(&q, "run"), Some(0));
        assert_eq!(queue_position(&q, "a"), Some(2));
        assert_eq!(queue_position(&q, "b"), Some(3));
        let idle = json!({ "queue_running": [], "queue_pending": [[1, "next", {}, {}, []]] });
        assert_eq!(
            queue_position(&idle, "next"),
            Some(1),
            "waiting, not running"
        );
        assert_eq!(queue_position(&q, "gone"), None);
        let job = json!({ "trace": [{ "step": "submit", "response": { "body": { "prompt_id": "p1" } } }] });
        assert_eq!(prompt_id(&job).as_deref(), Some("p1"));
        assert_eq!(prompt_id(&json!({})), None);
    }

    #[test]
    fn lora_files_match_by_name_or_get_a_stable_copy_name() {
        let files = vec![
            "mock-style.safetensors".to_owned(),
            "characters\\Mock-Face.safetensors".to_owned(),
        ];
        assert_eq!(
            match_lora(&files, "MOCK-STYLE.safetensors").as_deref(),
            Some("mock-style.safetensors")
        );
        assert_eq!(
            match_lora(&files, "C:\\x\\mock-face.safetensors").as_deref(),
            Some("characters\\Mock-Face.safetensors")
        );
        assert_eq!(match_lora(&files, "other.safetensors"), None);
        assert_eq!(
            copy_name("3f2a9c1e-0000", "My Face v2.safetensors"),
            "ecru-My_Face_v2-3f2a9c1e.safetensors"
        );

        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src.safetensors");
        std::fs::write(&src, b"abc").unwrap();
        let loras = dir.path().join("loras");
        assert!(copy_lora(&loras, &src, "x.safetensors").is_err());
        std::fs::create_dir(&loras).unwrap();
        assert_eq!(
            copy_lora(&loras, &src, "x.safetensors").unwrap(),
            "x.safetensors"
        );
        assert_eq!(std::fs::read(loras.join("x.safetensors")).unwrap(), b"abc");
        assert_eq!(
            copy_lora(&loras, &src, "x.safetensors").unwrap(),
            "x.safetensors"
        );
    }
    #[test]
    fn imported_templates_round_trip_through_the_user_folder() {
        let graph: Value = serde_json::from_str(
            &std::fs::read_to_string(repo().join("workflows/checkpoint-t2i.json")).unwrap(),
        )
        .unwrap();
        let def = json!({
            "name": "My portrait flow",
            "modality": "image",
            "tasks": ["t2i"],
            "family": "sd1.5",
            "inputs": {
                "prompt": { "to": "6.inputs.text" },
                "seed": { "to": "3.inputs.seed" },
                "width": { "to": "5.inputs.width" },
                "ckpt_name": { "to": "4.inputs.ckpt_name" }
            },
            "lora": { "model": ["4", 0], "clip": ["4", 1] }
        });
        let tmp = tempfile::tempdir().unwrap();
        let wf = tmp.path().join("comfyui-local/workflows");
        let id = save_template(&wf, &["my-portrait-flow".into()], def.clone(), &graph).unwrap();
        assert_eq!(id, "my-portrait-flow-2");
        let (list, errs) = load_templates(&tmp.path().join("comfyui-local"));
        assert!(errs.is_empty(), "{errs:?}");
        assert_eq!(list[0].id, id);
        assert_eq!(list[0].graph, graph);
        let e = entry(&list[0], &mock_info());
        let props = &e.schema.unwrap()["properties"];
        assert_eq!(props["width"]["type"], "integer");
        assert_eq!(props["ckpt_name"]["enum"][1], "sd_xl_base_1.0.safetensors");

        // Overlay: the user folder adds the template to the bundled package, it does not replace it.
        let reg = crate::providers::Registry::discover(
            &crate::providers::tests::repo_providers(),
            tmp.path(),
            true,
            &|p: &Path| {
                Ok(p.parent()
                    .unwrap()
                    .file_name()
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .into())
            },
        );
        let pkg = reg.get("comfyui-local").unwrap();
        assert!(pkg.is_valid(), "{:?}", pkg.errors);
        assert_eq!(pkg.workflows.len(), 27);
        assert!(pkg.workflows.iter().any(|t| t.id == id));

        let ui = save_template(&wf, &[], def.clone(), &json!({ "nodes": [], "links": [] }));
        assert!(ui.unwrap_err().contains("Export (API)"));
        let mut bad = def;
        bad["inputs"]["prompt"]["to"] = json!("99.inputs.text");
        assert!(
            save_template(&wf, &[], bad, &graph)
                .unwrap_err()
                .contains("node 99")
        );
    }
    #[test]
    fn a_real_comfyui_0_47_object_info_types_every_template() {
        // Trimmed /object_info of a real ComfyUI 0.47.0 (one SD 1.5 checkpoint installed).
        let text =
            std::fs::read_to_string(repo().join("fixtures/raw/object_info-comfyui-0.47.json"))
                .unwrap();
        let info: Value = serde_json::from_str(&text).unwrap();
        let (list, _) = load_templates(&repo());
        // The Phase 8 templates ran against that server; the fixture was trimmed to their classes.
        // Phase 8b templates (Wan 14B, Qwen-Image, inpaint) are checked against ComfyUI's source
        // (docs/providers/comfyui-local.md) and the mock, not a real server yet; so are the hires
        // templates (upscale model + tiled VAE nodes, SeedVR2).
        // Editor Pro P7 templates (inpaint, outpaint, BiRefNet, SAM 3, FLUX.1 Fill): source only too.
        const NEWER: [&str; 19] = [
            "wan22-14b-i2v",
            "qwen-image-t2i",
            "qwen-image-edit",
            "checkpoint-inpaint",
            "krea2-t2i",
            "chroma-t2i",
            "krea2-hires",
            "z-image-turbo-hires",
            "flux-dev-hires",
            "sdxl-hires",
            "qwen-image-hires",
            "seedvr2-upscale",
            "sdxl-inpaint",
            "sdxl-outpaint",
            "qwen-image-edit-inpaint",
            "flux2-klein-inpaint",
            "flux1-fill-dev-inpaint",
            "birefnet-remove-background",
            "sam3-select",
        ];
        for t in list.iter().filter(|t| !NEWER.contains(&t.id.as_str())) {
            let wf = entry(t, &info).workflow.unwrap();
            assert_eq!(wf["missingNodes"], json!([]), "{}", t.id);
        }
        assert_eq!(list.len(), 7 + NEWER.len());
        let sd = entry(list.iter().find(|t| t.id == "sd15-t2i").unwrap(), &info);
        let props = &sd.schema.unwrap()["properties"];
        assert_eq!(
            props["ckpt_name"]["enum"],
            json!(["v1-5-pruned-emaonly-fp16.safetensors"])
        );
        assert!(props["sampler_name"]["enum"].as_array().unwrap().len() > 10);
        assert_eq!(props["steps"]["maximum"], 100);
        let wan = entry(list.iter().find(|t| t.id == "wan22-5b-t2v").unwrap(), &info);
        assert_eq!(
            wan.workflow.unwrap()["missingModels"],
            json!(["clip_name", "unet_name"]),
            "no Wan files on that server"
        );
    }

    #[test]
    fn editor_templates_are_wired_and_their_overrides_name_real_inputs() {
        let (list, _) = load_templates(&repo());
        let get = |id: &str| list.iter().find(|t| t.id == id).unwrap();
        // Every link of the P7 graphs points at an existing node.
        for id in [
            "sdxl-inpaint",
            "sdxl-outpaint",
            "qwen-image-edit-inpaint",
            "flux2-klein-inpaint",
            "flux1-fill-dev-inpaint",
            "birefnet-remove-background",
            "sam3-select",
        ] {
            let g = &get(id).graph;
            for (nid, node) in g.as_object().unwrap() {
                for (name, v) in node["inputs"].as_object().unwrap() {
                    if let Some(target) = v.as_array().and_then(|l| l[0].as_str()) {
                        assert!(g.get(target).is_some(), "{id}: {nid}.{name} → {target}");
                    }
                }
            }
            let classes: Vec<&str> = g
                .as_object()
                .unwrap()
                .values()
                .filter_map(|n| n["class_type"].as_str())
                .collect();
            assert!(classes.contains(&"SaveImage"), "{id}");
            // The mock /object_info carries these classes as defined in ComfyUI's source.
            let wf = entry(get(id), &mock_info()).workflow.unwrap();
            assert_eq!(wf["missingNodes"], json!([]), "{id}");
            // Inpaint templates: white = repaint through LoadImageMask red, with differential diffusion.
            if get(id).def["media"].get("mask").is_some() {
                assert!(classes.contains(&"DifferentialDiffusion"), "{id}");
                assert_eq!(g["11"]["inputs"]["channel"], "red", "{id}");
            }
        }
        // Tasks the template schema cannot express come from the package's overrides.
        let reg = crate::providers::Registry::discover(
            &crate::providers::tests::repo_providers(),
            Path::new("/none"),
            true,
            &|p: &Path| {
                Ok(p.parent()
                    .unwrap()
                    .file_name()
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .into())
            },
        );
        let pkg = reg.get("comfyui-local").unwrap();
        assert!(pkg.is_valid(), "{:?}", pkg.errors);
        let over = |id: &str| {
            pkg.overrides
                .iter()
                .find(|o| o["match"] == id)
                .unwrap_or_else(|| panic!("{id}"))
        };
        assert_eq!(
            over("birefnet-remove-background")["tasks"],
            json!(["bg_remove"])
        );
        assert_eq!(over("sam3-select")["tasks"], json!(["segment"]));
        let out = over("sdxl-outpaint");
        assert_eq!(out["tasks"], json!(["outpaint"]));
        let def = &get("sdxl-outpaint").def;
        for side in ["left", "right", "top", "bottom"] {
            let field = out["expand"][side].as_str().unwrap();
            assert_eq!(def["inputs"][field]["to"], format!("30.inputs.{side}"));
        }
    }
}
