//! LoRA training on a rented GPU: training.yaml `pod` trainers with the package's `pod_api` (RunPod
//! REST v2 shape). No provider code here: URLs, pointers, GPUs and prices come from the package.
//!
//! ```text
//! training_start ── POST create (key) ──> uploading: phase pod → boot (GET pod until RUNNING and the
//!                                          agent answers) → upload (PUT /dataset chunks, PUT /config)
//!                ── POST /start ─────────> queued → running (GET /status: step n of m)
//!                ── GET /result (Range) ─> downloading → succeeded (LoRA in the library)
//! every exit (done, error, Stop, cost limit) ──> DELETE the pod, retried; `podTerminated` recorded
//! after a restart: unfinished runs resume (or stop at the limit), finished ones not yet deleted are
//! deleted, Ecru-named pods without a run are offered for cleanup.
//! ```
//! The agent (the package's `agent.py`, sent base64 in the pod's env) only accepts the run's random
//! token, which lives in app.db settings, never in the training row the UI sees.

use std::{
    collections::{BTreeMap, HashMap},
    time::Duration,
};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog, db,
    training::{Ctx, DatasetItem, State, dataset_zip, save_lora, transition},
};

const CHUNK: usize = 8 * 1024 * 1024;
/// Failed dataset chunks retried (10 s apart, resuming at the agent's size) before the run fails.
const UPLOAD_RETRIES: u32 = 18;

/// The progress phase shown between the base-model download and the first training step: the run
/// script's `ECRU_PHASE` marker when it is a known one, else the generic "preparing".
fn prep_phase(marker: Option<&str>) -> &'static str {
    match marker {
        Some("install") => "install",
        Some("unpack") => "unpack",
        Some("latents") => "latents",
        Some("captions") => "captions",
        Some("train") => "train",
        _ => "prepare",
    }
}

/// Lowercase hex SHA-256, as the agent's `GET /dataset` reports it.
fn sha256_hex(data: &[u8]) -> String {
    use sha2::Digest;
    sha2::Sha256::digest(data)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// A failed chunk's error: the status plus a short reason, telling RunPod's proxy from the agent.
fn upload_error(status: u16, body: &str) -> String {
    let from_agent = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| v["error"].as_str().map(str::to_owned));
    match from_agent {
        Some(e) => format!("dataset upload: HTTP {status} from the pod agent ({e})"),
        None => format!(
            "dataset upload: HTTP {status} from RunPod's proxy (the pod's port was not reachable)"
        ),
    }
}
const DOWNLOAD_CHUNK: u64 = 16 * 1024 * 1024;
const BOOT_TIMEOUT: Duration = Duration::from_secs(25 * 60);
/// The agent's own deadline is the cost limit's runtime plus this slack (Ecru normally stops first).
const AGENT_SLACK_SECS: u64 = 600;
/// Without requests while nothing trains, the agent deletes its pod (Ecru gone for good).
const AGENT_IDLE_SECS: u64 = 2700;
const DATA_DIR: &str = "/workspace/ecru";

/// What the wizard confirmed for a pod run.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PodChoice {
    pub gpu: String,
    pub cloud: String,
    /// The cost limit: the pod is deleted when its hourly price × runtime reaches it.
    pub max_usd: f64,
}

/// One GPU the wizard offers for a trainer.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GpuOffer {
    pub id: String,
    pub name: String,
    pub vram_gb: u64,
    /// USD per hour per cloud tier.
    pub usd_per_hr: BTreeMap<String, f64>,
    pub speed: f64,
    /// Prices from the provider's live list (else the package's list prices).
    pub live: bool,
    /// Stock right now (NONE, LOW, MEDIUM, HIGH) when the live list says; per GPU, not per cloud.
    pub availability: Option<String>,
}

/// One GPU and cloud a run may fall back to when its choice has no capacity.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PodOption {
    pub gpu: String,
    pub gpu_name: String,
    pub cloud: String,
    pub usd_per_hr: f64,
    pub estimate_secs: u64,
    pub usd: f64,
}

/// Fallbacks for a capacity error, cheapest estimate first (ties: secure first): every other GPU of
/// the offers (all fit the trainer's memory) that is not out of stock. A secure choice stays secure
/// (the dataset holds a person's pictures); a community choice may also go secure. Options above the
/// cost limit are kept so the run can name the cheapest one when it gives up.
pub fn fallbacks(
    gpus: &[GpuOffer],
    spec: &Value,
    choice: &PodChoice,
    steps: u64,
) -> Vec<PodOption> {
    let clouds: &[&str] = if choice.cloud == "SECURE" {
        &["SECURE"]
    } else {
        &["COMMUNITY", "SECURE"]
    };
    let mut out: Vec<PodOption> = gpus
        .iter()
        .filter(|g| g.availability.as_deref() != Some("NONE"))
        .flat_map(|g| clouds.iter().map(move |c| (g, *c)))
        .filter(|(g, c)| !(g.id == choice.gpu && *c == choice.cloud))
        .filter_map(|(g, c)| {
            let (estimate_secs, usd) = estimate(spec, g, c, steps)?;
            Some(PodOption {
                gpu: g.id.clone(),
                gpu_name: g.name.clone(),
                cloud: c.to_owned(),
                usd_per_hr: g.usd_per_hr[c],
                estimate_secs,
                usd,
            })
        })
        .collect();
    out.sort_by(|a, b| {
        a.usd
            .total_cmp(&b.usd)
            .then((a.cloud != "SECURE").cmp(&(b.cloud != "SECURE")))
    });
    out
}

/// GPUs with enough memory for the trainer; `live` (the provider's price list) replaces list prices.
pub fn offers(api: &Value, spec: &Value, live: Option<&Value>) -> Vec<GpuOffer> {
    let min = spec["pod"]["min_vram_gb"].as_u64().unwrap_or(0);
    let gl = &api["gpus_live"];
    let live_items: Vec<&Value> = live
        .and_then(|v| {
            gl["items"]
                .as_str()
                .and_then(|p| v.pointer(p))
                .or(v.is_array().then_some(v))
        })
        .and_then(Value::as_array)
        .map(|l| l.iter().collect())
        .unwrap_or_default();
    api["gpus"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|g| g["vram_gb"].as_u64().unwrap_or(0) >= min)
        .map(|g| {
            let id = g["id"].as_str().unwrap_or_default().to_owned();
            let mut usd: BTreeMap<String, f64> = g["usd_per_hr"]
                .as_object()
                .into_iter()
                .flatten()
                .filter_map(|(k, v)| Some((k.clone(), v.as_f64()?)))
                .collect();
            let hit = live_items.iter().find(|x| {
                gl["id"]
                    .as_str()
                    .and_then(|p| x.pointer(p))
                    .and_then(Value::as_str)
                    == Some(id.as_str())
            });
            let at = |x: &Value, key: &str| gl[key].as_str().and_then(|p| x.pointer(p)).cloned();
            if let Some(x) = hit {
                for (cloud, key) in [("SECURE", "secure"), ("COMMUNITY", "community")] {
                    let offered =
                        at(x, &format!("{key}_ok")).and_then(|v| v.as_bool()) != Some(false);
                    match at(x, key).and_then(|v| v.as_f64()) {
                        Some(p) if p > 0.0 && offered => {
                            usd.insert(cloud.into(), p);
                        }
                        _ => {
                            usd.remove(cloud);
                        }
                    }
                }
            }
            GpuOffer {
                name: g["name"].as_str().unwrap_or(&id).to_owned(),
                id,
                vram_gb: g["vram_gb"].as_u64().unwrap_or(0),
                usd_per_hr: usd,
                speed: g["speed"].as_f64().unwrap_or(1.0),
                live: hit.is_some(),
                availability: hit
                    .and_then(|x| at(x, "availability"))
                    .and_then(|v| v.as_str().map(str::to_owned)),
            }
        })
        .collect()
}

/// Seconds and USD of one run (steps ÷ GPU speed + overhead, at $/h); USD rounded to 0.0001.
pub fn estimate(spec: &Value, gpu: &GpuOffer, cloud: &str, steps: u64) -> Option<(u64, f64)> {
    let pod = &spec["pod"];
    let per_hr = *gpu.usd_per_hr.get(cloud)?;
    let train = steps as f64 * pod["seconds_per_step"].as_f64()? / gpu.speed.max(0.01);
    let secs = train + pod["overhead_min"].as_f64().unwrap_or(0.0) * 60.0;
    let usd = (secs / 3600.0 * per_hr * 10_000.0).round() / 10_000.0;
    Some((secs.round() as u64, usd))
}

/// How long the pod may run within the cost limit.
pub fn max_seconds(usd_per_hr: f64, max_usd: f64) -> u64 {
    if usd_per_hr <= 0.0 {
        return 0;
    }
    (max_usd / usd_per_hr * 3600.0).floor() as u64
}

/// What the pod has cost so far (per-second billing).
pub fn spent(started: u64, now: u64, usd_per_hr: f64) -> f64 {
    now.saturating_sub(started) as f64 / 3600.0 * usd_per_hr
}

pub fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn fill(template: &str, pod_id: &str) -> String {
    template.replace("{{pod_id}}", pod_id)
}

/// The pod's command: decode the agent from the env and run it with the image's python.
pub const BOOTSTRAP: &str = "bash -c 'echo \"$ECRU_AGENT\" | base64 -d > /tmp/ecru_agent.py && exec \"$(command -v python3 || command -v python)\" /tmp/ecru_agent.py'";

/// POST body of the pod (RunPod REST v2 `POST /v2/pods`).
pub fn create_body(
    api: &Value,
    spec: &Value,
    choice: &PodChoice,
    name: &str,
    env: BTreeMap<String, String>,
) -> Value {
    let pod = &spec["pod"];
    json!({
        "name": name,
        "image": pod["image"],
        "gpu": { "id": choice.gpu, "count": 1 },
        "cloud": choice.cloud,
        "disk": pod["disk_gb"],
        "ports": [format!("{}/http", api["agent_port"].as_u64().unwrap_or(8000))],
        "env": env,
        "args": BOOTSTRAP,
    })
}

/// The pod's env: the agent, its token and guards, the paths, and the optional secrets the trainer
/// passes in (`env_keys`, e.g. HF_TOKEN).
/// Files the agent fetches before the trainer starts (`[{url, path}]`) and the placeholders they
/// fill: the base model (unless the trainer downloads a repo itself) and the companion files.
pub fn fetch_plan(
    spec: &Value,
    base: Option<&crate::engines::BaseModel>,
) -> (Vec<Value>, Vec<(String, String)>) {
    use crate::engines::Source;
    let mut fetch = Vec::new();
    let mut vars = Vec::new();
    let name = |p: &str| p.rsplit('/').next().unwrap_or(p).to_owned();
    if let Some(b) = base {
        let file = match &b.source {
            Source::HfRepo { repo } => match spec["repo_file"].as_str() {
                Some(f) => Some((
                    format!("https://huggingface.co/{repo}/resolve/main/{f}"),
                    name(f),
                )),
                None => {
                    vars.push(("base_model".into(), repo.clone()));
                    None
                }
            },
            s => s.url().zip(s.file_name()),
        };
        if let Some((url, file)) = file {
            let path = format!("{DATA_DIR}/work/base/{file}");
            fetch.push(json!({ "url": url, "path": path }));
            vars.push(("base_model".into(), path));
        }
    }
    for c in spec["pod"]["companions"].as_array().into_iter().flatten() {
        let (Some(var), Some(repo), Some(file)) =
            (c["var"].as_str(), c["repo"].as_str(), c["file"].as_str())
        else {
            continue;
        };
        let path = format!("{DATA_DIR}/work/models/{var}/{}", name(file));
        fetch.push(json!({
            "url": format!("https://huggingface.co/{repo}/resolve/main/{file}"),
            "path": path,
            "bytes": c["bytes"],
        }));
        vars.push((var.to_owned(), path));
    }
    (fetch, vars)
}

pub fn pod_env(
    api: &Value,
    spec: &Value,
    agent_py: &[u8],
    token: &str,
    max_secs: u64,
    secrets: &[(String, String)],
    fetch: &[Value],
) -> BTreeMap<String, String> {
    let pod = &spec["pod"];
    let mut env = BTreeMap::from([
        (
            "ECRU_AGENT".to_owned(),
            base64::engine::general_purpose::STANDARD.encode(agent_py),
        ),
        ("ECRU_AGENT_TOKEN".to_owned(), token.to_owned()),
        (
            "ECRU_PORT".to_owned(),
            api["agent_port"].as_u64().unwrap_or(8000).to_string(),
        ),
        (
            "ECRU_MAX_SECONDS".to_owned(),
            (max_secs + AGENT_SLACK_SECS).to_string(),
        ),
        ("ECRU_IDLE_SECONDS".to_owned(), AGENT_IDLE_SECS.to_string()),
        (
            "ECRU_WORKDIR".to_owned(),
            pod["workdir"].as_str().unwrap_or("/").to_owned(),
        ),
        ("ECRU_DATA".to_owned(), DATA_DIR.to_owned()),
        (
            "ECRU_TERMINATE_URL".to_owned(),
            api["terminate"]["url"]
                .as_str()
                .unwrap_or_default()
                .replace("{{pod_id}}", "{pod_id}"),
        ),
    ]);
    if let Some(cmd) = pod["command"].as_array() {
        env.insert(
            "ECRU_TRAIN_CMD".into(),
            Value::Array(cmd.clone()).to_string(),
        );
    }
    if let Some(m) = pod["progress_match"].as_str() {
        env.insert("ECRU_PROGRESS_MATCH".into(), m.to_owned());
    }
    if !fetch.is_empty() {
        env.insert(
            "ECRU_FETCH".into(),
            Value::Array(fetch.to_vec()).to_string(),
        );
    }
    let wanted: Vec<&str> = pod["env_keys"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    for (k, v) in secrets {
        if wanted.contains(&k.as_str()) {
            env.insert(k.clone(), v.clone());
        }
    }
    env
}

/// Settings key of a run's agent token (kept out of the training row the UI sees).
/// What to do when RunPod rejects the key (REST v2; RunPod: "authentication is unchanged" from v1).
/// 401 = the key itself was not accepted (incomplete copy, disabled, revoked); 403 = valid key without
/// access to pods.
fn key_hint(status: u16) -> &'static str {
    match status {
        403 => {
            "; the RunPod API key has no access to pods: give it permission All, or Restricted with read/write access"
        }
        401 => {
            "; RunPod did not accept the API key for creating a pod: in the RunPod console give the key permission All, or Restricted with read/write access to Pods, then save it again in Settings › Providers"
        }
        _ => "",
    }
}

fn token_key(id: &str) -> String {
    format!("training.{id}.agentToken")
}

fn cancelled(cx: &Ctx<'_>, id: &str) -> bool {
    db::training(&cx.db.lock().unwrap(), id)
        .ok()
        .flatten()
        .and_then(|t| State::parse(&t.state))
        .is_none_or(|s| s == State::Cancelled)
}

/// Changes the row's request without a state change (also on finished rows) and emits it.
fn update_request(cx: &Ctx<'_>, id: &str, edit: impl FnOnce(&mut Value)) {
    let conn = cx.db.lock().unwrap();
    let Ok(Some(mut t)) = db::training(&conn, id) else {
        return;
    };
    edit(&mut t.request);
    if db::save_training(&conn, &t).is_ok() {
        let t = db::training(&conn, id).ok().flatten().unwrap_or(t);
        drop(conn);
        (cx.emit)(&t);
    }
}

/// Moves the run on with a progress shape; a run stopped in the meantime ends the loop.
fn progress(cx: &Ctx<'_>, id: &str, to: State, p: Value) -> Result<(), String> {
    transition(cx, id, to, |t| t.request["progress"] = p).map(|_| ())
}

/// A provider API call with the key (allowlisted hosts, no redirects).
async fn api(
    cx: &Ctx<'_>,
    pkg: &crate::providers::Package,
    key: &str,
    method: &str,
    url: &str,
    body: Option<&Value>,
) -> Result<(u16, Value), String> {
    let (status, text) = catalog::fetch(cx.provider_http, pkg, Some(key), method, url, body)
        .await
        .map_err(|e| crate::keys::redact(&e))?;
    Ok((status, serde_json::from_str(&text).unwrap_or(Value::Null)))
}

/// Deletes the pod, retrying; true when it is gone (2xx or 404).
pub async fn terminate(
    cx: &Ctx<'_>,
    pkg: &crate::providers::Package,
    pod_api: &Value,
    key: &str,
    pod_id: &str,
) -> bool {
    let url = fill(
        pod_api["terminate"]["url"].as_str().unwrap_or_default(),
        pod_id,
    );
    for attempt in 0..5u32 {
        match api(cx, pkg, key, "DELETE", &url, None).await {
            Ok((s, _)) if s < 300 || s == 404 => return true,
            Ok((s, v)) => log::warn!("pod {pod_id}: delete answered HTTP {s}: {v}"),
            Err(e) => log::warn!("pod {pod_id}: delete failed: {e}"),
        }
        tokio::time::sleep(Duration::from_secs(2u64 << attempt)).await;
    }
    false
}

/// The pod part of a run, then always the delete. `items` is `None` when resuming after a restart.
#[allow(clippy::too_many_arguments)]
pub async fn run(
    cx: &Ctx<'_>,
    pkg: &crate::providers::Package,
    spec: &Value,
    key: &str,
    id: &str,
    items: Option<Vec<DatasetItem>>,
    secrets: &[(String, String)],
) -> Result<(), String> {
    let pod_api = pkg
        .training
        .as_ref()
        .map(|t| t["pod_api"].clone())
        .unwrap_or(Value::Null);
    let res = drive(cx, pkg, &pod_api, spec, key, id, items, secrets).await;
    finish(cx, pkg, &pod_api, key, id).await;
    res
}

/// Deletes the run's pod (if any and not yet gone), records it, forgets the agent token.
pub async fn finish(
    cx: &Ctx<'_>,
    pkg: &crate::providers::Package,
    pod_api: &Value,
    key: &str,
    id: &str,
) {
    let row = db::training(&cx.db.lock().unwrap(), id).ok().flatten();
    let Some(row) = row else { return };
    if let Some(pod) = row.request["podId"].as_str()
        && row.request["podTerminated"] != true
    {
        let gone = terminate(cx, pkg, pod_api, key, pod).await;
        let cost = row.request["startedAt"].as_u64().map(|s| {
            let usd = spent(s, now(), row.request["usdPerHr"].as_f64().unwrap_or(0.0));
            (usd * 10_000.0).round() / 10_000.0
        });
        update_request(cx, id, |r| {
            r["podTerminated"] = json!(gone);
            if let Some(c) = cost {
                r["costUsd"] = json!(c);
            }
        });
        if gone {
            log::info!("training {id}: pod {pod} deleted");
        } else {
            log::error!("training {id}: pod {pod} could not be deleted; retried at the next start");
        }
    }
    if State::parse(&row.state).is_some_and(State::finished) || row.request["podTerminated"] == true
    {
        let _ = db::set_setting(&cx.db.lock().unwrap(), &token_key(id), "");
    }
}

#[allow(clippy::too_many_arguments)]
async fn drive(
    cx: &Ctx<'_>,
    pkg: &crate::providers::Package,
    pod_api: &Value,
    spec: &Value,
    key: &str,
    id: &str,
    items: Option<Vec<DatasetItem>>,
    secrets: &[(String, String)],
) -> Result<(), String> {
    let row = db::training(&cx.db.lock().unwrap(), id)
        .map_err(|e| e.to_string())?
        .ok_or("training not found")?;
    let mut per_hr = row.request["usdPerHr"].as_f64().ok_or("no GPU price")?;
    let max_usd = row.request["maxUsd"].as_f64().ok_or("no cost limit")?;
    let mut token = db::settings(&cx.db.lock().unwrap())
        .ok()
        .and_then(|s| s.get(&token_key(id)).cloned())
        .unwrap_or_default();

    // 1. The pod.
    let pod_id = match row.request["podId"].as_str() {
        Some(p) => p.to_owned(),
        None => {
            let choice: PodChoice = serde_json::from_value(row.request["pod"].clone())
                .map_err(|_| "the run has no GPU choice")?;
            token = format!(
                "{}{}",
                uuid::Uuid::new_v4().simple(),
                uuid::Uuid::new_v4().simple()
            );
            db::set_setting(&cx.db.lock().unwrap(), &token_key(id), &token)
                .map_err(|e| e.to_string())?;
            let agent = std::fs::read(pkg.dir.join("agent.py"))
                .map_err(|e| format!("the package has no agent.py: {e}"))?;
            let base: Option<crate::engines::BaseModel> =
                serde_json::from_value(row.request["baseModel"].clone()).ok();
            let (fetch, _) = fetch_plan(spec, base.as_ref());
            // Engine runs: the Hugging Face token travels only for a gated base model, the Civitai
            // key only for a Civitai checkpoint.
            let civitai = base
                .as_ref()
                .is_some_and(|b| matches!(b.source, crate::engines::Source::Civitai { .. }));
            let secrets: Vec<(String, String)> = secrets
                .iter()
                .filter(|(k, _)| {
                    spec.get("engine").is_none()
                        || match k.as_str() {
                            "HF_TOKEN" => base.as_ref().is_some_and(|b| b.gated),
                            "CIVITAI_API_KEY" => civitai,
                            _ => true,
                        }
                })
                .cloned()
                .collect();
            let secrets = secrets.as_slice();
            let prefix = pod_api["name_prefix"].as_str().unwrap_or("ecru-train-");
            let name = format!("{prefix}{}", &id[..id.len().min(8)]);
            let url = pod_api["create"]["url"].as_str().unwrap_or_default();
            let capacity = pod_api["create"]["capacity_error"].as_str();
            let first = PodOption {
                gpu: choice.gpu.clone(),
                gpu_name: row.request["gpuName"]
                    .as_str()
                    .unwrap_or(&choice.gpu)
                    .to_owned(),
                cloud: choice.cloud.clone(),
                usd_per_hr: per_hr,
                estimate_secs: row.request["estimateSecs"].as_u64().unwrap_or(0),
                usd: 0.0,
            };
            let rest: Vec<PodOption> =
                serde_json::from_value(row.request["podFallbacks"].clone()).unwrap_or_default();
            let mut over: Option<PodOption> = None;
            let mut created = None;
            for opt in std::iter::once(first.clone()).chain(rest) {
                if cancelled(cx, id) {
                    return Ok(());
                }
                if opt.usd > max_usd + 1e-9 {
                    over.get_or_insert(opt);
                    continue;
                }
                let env = pod_env(
                    pod_api,
                    spec,
                    &agent,
                    &token,
                    max_seconds(opt.usd_per_hr, max_usd),
                    secrets,
                    &fetch,
                );
                let c = PodChoice {
                    gpu: opt.gpu.clone(),
                    cloud: opt.cloud.clone(),
                    max_usd,
                };
                let body = create_body(pod_api, spec, &c, &name, env);
                let (status, v) = api(cx, pkg, key, "POST", url, Some(&body)).await?;
                let pod = v
                    .pointer(pod_api["create"]["id"].as_str().unwrap_or("/id"))
                    .and_then(Value::as_str)
                    .filter(|_| status < 300);
                if let Some(pod) = pod {
                    created = Some((pod.to_owned(), opt));
                    break;
                }
                if status >= 400 && capacity.is_some_and(|m| v.to_string().contains(m)) {
                    log::warn!("training {id}: no {} {} free right now", opt.gpu, opt.cloud);
                    continue;
                }
                let reason = v["detail"]
                    .as_str()
                    .or(v["error"].as_str())
                    .or(v["title"].as_str())
                    .unwrap_or("no reason given");
                return Err(format!(
                    "the pod was not created (HTTP {status}): {reason}{}",
                    key_hint(status)
                ));
            }
            let Some((pod, used)) = created else {
                return Err(match over {
                    Some(o) => format!(
                        "no GPU is free right now within the cost limit of {max_usd:.2} USD; the next free one, {} ({}), would cost about {:.2} USD: raise the limit or try again later",
                        o.gpu_name,
                        o.cloud.to_lowercase(),
                        o.usd
                    ),
                    None => "no GPU with enough memory is free right now; try again later".into(),
                });
            };
            if used != first {
                per_hr = used.usd_per_hr;
                update_request(cx, id, |r| {
                    r["podFallback"] = json!({
                        "from": first.gpu_name,
                        "fromCloud": first.cloud,
                        "to": used.gpu_name,
                        "cloud": used.cloud,
                        "usdPerHr": used.usd_per_hr,
                        "usd": used.usd,
                    });
                    r["pod"]["gpu"] = json!(used.gpu);
                    r["pod"]["cloud"] = json!(used.cloud);
                    r["gpuName"] = json!(used.gpu_name);
                    r["usdPerHr"] = json!(used.usd_per_hr);
                    r["estimateSecs"] = json!(used.estimate_secs);
                });
            }
            log::info!(
                "training {id}: pod {pod} created ({} {})",
                used.gpu,
                used.cloud
            );
            let started = now();
            update_request(cx, id, |r| {
                r["podId"] = json!(pod);
                r["startedAt"] = json!(started);
                r["progress"] = json!({ "phase": "pod" });
            });
            pod
        }
    };
    let agent = fill(pod_api["agent_url"].as_str().unwrap_or_default(), &pod_id);
    let started = db::training(&cx.db.lock().unwrap(), id)
        .ok()
        .flatten()
        .and_then(|t| t.request["startedAt"].as_u64())
        .unwrap_or_else(now);
    let over_limit = || spent(started, now(), per_hr) >= max_usd;
    let limit_error =
        || format!("stopped at the cost limit of {max_usd:.2} USD; the pod was deleted");

    // 2. Boot: the pod runs and its agent answers.
    let boot = tokio::time::Instant::now();
    let get_url = fill(pod_api["get"]["url"].as_str().unwrap_or_default(), &pod_id);
    let list = |k: &str| -> Vec<String> {
        pod_api["get"][k]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .collect()
    };
    let (running, dead) = (list("running"), list("dead"));
    let _ = progress(cx, id, State::Uploading, json!({ "phase": "boot" }));
    let mut status = loop {
        if cancelled(cx, id) {
            return Ok(());
        }
        if over_limit() {
            return Err(limit_error());
        }
        if boot.elapsed() > BOOT_TIMEOUT {
            return Err("the pod did not start within 25 minutes; it was deleted".into());
        }
        let (code, pod) = api(cx, pkg, key, "GET", &get_url, None).await?;
        let state = pod
            .pointer(pod_api["get"]["status"].as_str().unwrap_or("/status"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        if code == 404 || dead.contains(&state) {
            return Err(format!(
                "the pod stopped ({}) before the training finished",
                if code == 404 { "gone" } else { &state }
            ));
        }
        if running.contains(&state)
            && let Ok(s) = agent_get(cx, &agent, &token, "/status").await
        {
            break s;
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    };

    // 3. Dataset and config, unless the agent already has them (resumed run).
    let fresh = matches!(status["state"].as_str(), Some("idle" | "uploading"));
    if fresh {
        let items = items.ok_or("Ecru closed before the dataset reached the pod; start again")?;
        let row = db::training(&cx.db.lock().unwrap(), id)
            .map_err(|e| e.to_string())?
            .ok_or("training not found")?;
        let zip = dataset_zip(&items, &row.trigger_word)?;
        let mut offset = 0usize;
        let mut misses = 0u32;
        while offset < zip.len() {
            if cancelled(cx, id) {
                return Ok(());
            }
            if over_limit() {
                return Err(limit_error());
            }
            let end = (offset + CHUNK).min(zip.len());
            let sent = cx
                .http
                .put(format!("{agent}/dataset?offset={offset}"))
                .bearer_auth(&token)
                .body(zip[offset..end].to_vec())
                .timeout(Duration::from_secs(90))
                .send()
                .await;
            let failure = match sent {
                Ok(res) => match res.status().as_u16() {
                    200 => {
                        let v: Value = res.json().await.unwrap_or(Value::Null);
                        offset = v["have"].as_u64().map_or(end, |h| h as usize);
                        misses = 0;
                        None
                    }
                    409 => {
                        let v: Value = res.json().await.unwrap_or(Value::Null);
                        offset = v["have"].as_u64().unwrap_or(0) as usize;
                        None
                    }
                    s => {
                        let text = res.text().await.unwrap_or_default();
                        Some(upload_error(s, &text))
                    }
                },
                Err(e) => Some(format!("dataset upload: {}", e.without_url())),
            };
            if let Some(err) = failure {
                // RunPod's proxy answers 404/5xx for a while after the pod's port first
                // responds (routing still settling) and drops connections now and then: wait,
                // ask the agent how much it has and go on from there.
                misses += 1;
                if misses > UPLOAD_RETRIES {
                    return Err(err);
                }
                log::warn!("training {id}: {err}; retry {misses}/{UPLOAD_RETRIES}");
                tokio::time::sleep(Duration::from_secs(10)).await;
                if let Ok(s) = agent_get(cx, &agent, &token, "/status").await {
                    offset = s["dataset_bytes"].as_u64().unwrap_or(0) as usize;
                }
                if offset >= zip.len() {
                    // Complete but unconfirmed: send it again so the check below runs.
                    offset = 0;
                }
                continue;
            }
            let _ = progress(
                cx,
                id,
                State::Uploading,
                json!({ "phase": "upload", "fraction": offset as f64 / zip.len().max(1) as f64 }),
            );
            if offset >= zip.len() {
                // The whole zip must arrive byte for byte; else start over.
                let want = sha256_hex(&zip);
                match agent_get(cx, &agent, &token, "/dataset").await {
                    Ok(v) if v["sha256"].as_str() == Some(want.as_str()) => {}
                    got => {
                        misses += 1;
                        if misses > UPLOAD_RETRIES {
                            return Err(
                                "dataset upload: the dataset arrived damaged on the pod several times".into(),
                            );
                        }
                        log::warn!(
                            "training {id}: dataset on the pod does not match ({:?}); uploading again",
                            got.map(|v| v["bytes"].clone())
                        );
                        offset = 0;
                    }
                }
            }
        }
        let config = config_text(pkg, spec, &row)?;
        let mut tries = 0;
        while let Err(e) = agent_send(
            cx,
            &agent,
            &token,
            "PUT",
            "/config",
            config.clone().into_bytes(),
        )
        .await
        {
            tries += 1;
            if tries > 6 {
                return Err(e);
            }
            log::warn!("training {id}: {e}; retry {tries}/6");
            tokio::time::sleep(Duration::from_secs(10)).await;
        }
        let output = output_path(spec, &row);
        let body = json!({
            "output": output,
            "samples": pod_dir(spec, "samples", &row),
            "checkpoints": pod_dir(spec, "checkpoints", &row),
        })
        .to_string()
        .into_bytes();
        agent_send(cx, &agent, &token, "POST", "/start", body).await?;
        transition(cx, id, State::Queued, |t| {
            t.request["progress"] = json!({ "phase": "start" });
        })?;
        status = json!({ "state": "running" });
    }

    // 4. Training; sample images come along while it runs.
    let every = Duration::from_secs(spec["poll_secs"].as_u64().unwrap_or(10));
    let mut errors = 0u32;
    let mut last_step = None;
    let run_dir = cx.run_dir(id);
    let samples_dir = run_dir.join("samples");
    let wants_files = spec["pod"]["samples"].is_string();
    loop {
        if wants_files && status["state"] == "running" {
            fetch_samples(cx, &agent, &token, id, &samples_dir).await;
        }
        if cancelled(cx, id) {
            let _ = agent_send(cx, &agent, &token, "POST", "/stop", Vec::new()).await;
            return Ok(());
        }
        if over_limit() {
            let _ = agent_send(cx, &agent, &token, "POST", "/stop", Vec::new()).await;
            return Err(limit_error());
        }
        match status["state"].as_str() {
            Some("done") => break,
            Some("fetching") => {
                let f = match (status["fetched"].as_f64(), status["fetch_total"].as_f64()) {
                    (Some(d), Some(t)) if t > 0.0 => json!((d / t).min(1.0)),
                    _ => Value::Null,
                };
                // The pod is working (the GPU is paid): shown as running, not queued.
                let _ = progress(
                    cx,
                    id,
                    State::Running,
                    json!({ "phase": "fetch", "fraction": f }),
                );
            }
            Some("failed" | "stopped") => {
                let tail: Vec<&str> = status["tail"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .collect();
                let last = tail[tail.len().saturating_sub(4)..].join(" / ");
                return Err(crate::keys::redact(&format!(
                    "training failed on the pod: {}{}",
                    status["error"].as_str().unwrap_or("stopped"),
                    if last.is_empty() {
                        String::new()
                    } else {
                        format!(" ({last})")
                    }
                ))
                .chars()
                .take(700)
                .collect());
            }
            _ => {
                let (step, total) = (status["step"].as_u64(), status["total"].as_u64());
                if last_step.is_none() && step.is_none() {
                    // Before the first step: install, unpack, caching (no bar of their own).
                    let phase = prep_phase(status["phase"].as_str());
                    let _ = progress(cx, id, State::Running, json!({ "phase": phase }));
                }
                if let (Some(s), Some(t)) = (step, total)
                    && Some(s) != last_step
                    && t > 0
                {
                    last_step = Some(s);
                    progress(
                        cx,
                        id,
                        State::Running,
                        json!({ "step": s, "total": t, "fraction": s as f64 / t as f64 }),
                    )?;
                }
            }
        }
        tokio::time::sleep(every).await;
        match agent_get(cx, &agent, &token, "/status").await {
            Ok(s) => {
                errors = 0;
                status = s;
            }
            Err(e) => {
                errors += 1;
                let (code, pod) = api(cx, pkg, key, "GET", &get_url, None).await?;
                let state = pod
                    .pointer(pod_api["get"]["status"].as_str().unwrap_or("/status"))
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if code == 404 || dead.iter().any(|d| d == state) {
                    return Err("the pod stopped before the training finished".into());
                }
                if errors > 30 {
                    return Err(format!("the pod's agent stopped answering: {e}"));
                }
            }
        }
    }

    // 5. The LoRA, the last samples and the step checkpoints (kept for the checkpoint choice).
    transition(cx, id, State::Downloading, |t| {
        t.request["progress"] = Value::Null;
    })?;
    if wants_files {
        fetch_samples(cx, &agent, &token, id, &samples_dir).await;
    }
    let bytes = download(
        cx,
        &agent,
        &token,
        "/result",
        status["output_bytes"].as_u64(),
    )
    .await?;
    let row = db::training(&cx.db.lock().unwrap(), id)
        .map_err(|e| e.to_string())?
        .ok_or("training not found")?;
    if wants_files && let Err(e) = keep_checkpoints(cx, &agent, &token, id, &row, &bytes).await {
        log::warn!("training {id}: checkpoints not kept: {e}");
    }
    let lora = save_lora(cx, &row, &bytes, None)?;
    transition(cx, id, State::Succeeded, |t| t.lora_id = Some(lora))?;
    log::info!("training {id} succeeded on pod {pod_id}");
    Ok(())
}

/// The trainer config filled with the pod's paths.
fn config_text(
    pkg: &crate::providers::Package,
    spec: &Value,
    row: &db::Training,
) -> Result<String, String> {
    let mut vars: HashMap<&str, Value> = HashMap::new();
    vars.insert("name", json!(safe_name(&row.trigger_word)));
    vars.insert("trigger_word", json!(row.trigger_word));
    vars.insert("dataset_dir", json!(format!("{DATA_DIR}/dataset")));
    vars.insert("output_dir", json!(format!("{DATA_DIR}/output")));
    vars.insert("work_dir", json!(format!("{DATA_DIR}/work")));
    vars.insert("device", json!("cuda:0"));
    crate::training::run_vars(row, &mut vars);
    let base: Option<crate::engines::BaseModel> =
        serde_json::from_value(row.request["baseModel"].clone()).ok();
    let (_, planned) = fetch_plan(spec, base.as_ref());
    for (k, v) in &planned {
        vars.insert(k.as_str(), json!(v));
    }
    crate::engines::section_vars(&spec["pod"], &mut vars);
    if spec.get("engine").is_some() {
        return crate::engines::render_config(&spec["pod"], &vars);
    }
    let template = spec["pod"]["config"].as_str().unwrap_or_default();
    let text = std::fs::read_to_string(pkg.dir.join(template))
        .map_err(|e| format!("config template {template}: {e}"))?;
    Ok(crate::trainer_local::fill_config(
        &crate::engines::lf(&text),
        &vars,
    ))
}

/// An engine folder template (`samples`, `checkpoints`) with the pod's paths.
fn pod_dir(spec: &Value, key: &str, row: &db::Training) -> Option<String> {
    spec["pod"][key].as_str().map(|d| {
        d.replace("{{output_dir}}", &format!("{DATA_DIR}/output"))
            .replace("{{name}}", &safe_name(&row.trigger_word))
    })
}

/// Sample images the agent has and this computer has not (each a small file, one GET), into the
/// run folder; the row learns the folder and the count. Errors only skip this round.
async fn fetch_samples(cx: &Ctx<'_>, agent: &str, token: &str, id: &str, dir: &std::path::Path) {
    let Ok(list) = agent_get(cx, agent, token, "/files").await else {
        return;
    };
    let names: Vec<&str> = list["samples"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| s["name"].as_str())
        .filter(|n| !n.contains(['/', '\\']) && !dir.join(n).exists())
        .collect();
    if names.is_empty() {
        return;
    }
    let _ = std::fs::create_dir_all(dir);
    for name in names {
        let url = format!(
            "{agent}/file?kind=sample&name={}",
            crate::library::encode(name)
        );
        let res = cx
            .http
            .get(url)
            .bearer_auth(token)
            .timeout(Duration::from_secs(60))
            .send()
            .await;
        if let Ok(r) = res.and_then(|r| r.error_for_status())
            && let Ok(bytes) = r.bytes().await
        {
            let _ = std::fs::write(dir.join(name), &bytes);
        }
    }
    let count = crate::training::list_files(dir, &crate::training::SAMPLE_EXTS).len();
    let path = dir.to_string_lossy().into_owned();
    update_request(cx, id, |r| {
        r["samplesDir"] = json!(path);
        r["samplesCount"] = json!(count);
    });
}

/// The step checkpoints from the pod and the final file next to them, so the user can pick one later.
async fn keep_checkpoints(
    cx: &Ctx<'_>,
    agent: &str,
    token: &str,
    id: &str,
    row: &db::Training,
    final_bytes: &[u8],
) -> Result<(), String> {
    let dir = cx.run_dir(id).join("checkpoints");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let list = agent_get(cx, agent, token, "/files").await?;
    for c in list["checkpoints"].as_array().into_iter().flatten() {
        let Some(name) = c["name"]
            .as_str()
            .filter(|n| crate::training::file_step(n).is_some() && !n.contains(['/', '\\']))
        else {
            continue;
        };
        let path = format!(
            "/file?kind=checkpoint&name={}",
            crate::library::encode(name)
        );
        let bytes = download(cx, agent, token, &path, c["bytes"].as_u64()).await?;
        std::fs::write(dir.join(name), bytes).map_err(|e| e.to_string())?;
    }
    let final_name = format!("{}.safetensors", safe_name(&row.trigger_word));
    std::fs::write(dir.join(&final_name), final_bytes).map_err(|e| e.to_string())?;
    let path = dir.to_string_lossy().into_owned();
    update_request(cx, id, |r| {
        r["checkpointsDir"] = json!(path);
        r["finalFile"] = json!(final_name);
    });
    Ok(())
}

fn output_path(spec: &Value, row: &db::Training) -> String {
    spec["pod"]["output"]
        .as_str()
        .unwrap_or_default()
        .replace("{{output_dir}}", &format!("{DATA_DIR}/output"))
        .replace("{{name}}", &safe_name(&row.trigger_word))
}

fn safe_name(trigger: &str) -> String {
    let s: String = trigger
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if s.is_empty() { "lora".into() } else { s }
}

async fn agent_get(cx: &Ctx<'_>, base: &str, token: &str, path: &str) -> Result<Value, String> {
    let res = cx
        .http
        .get(format!("{base}{path}"))
        .bearer_auth(token)
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|e| e.without_url().to_string())?;
    if !res.status().is_success() {
        return Err(format!("agent {path}: HTTP {}", res.status().as_u16()));
    }
    res.json()
        .await
        .map_err(|e| format!("agent {path}: {}", e.without_url()))
}

async fn agent_send(
    cx: &Ctx<'_>,
    base: &str,
    token: &str,
    method: &str,
    path: &str,
    body: Vec<u8>,
) -> Result<(), String> {
    let m = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
    let res = cx
        .http
        .request(m, format!("{base}{path}"))
        .bearer_auth(token)
        .body(body)
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .map_err(|e| format!("agent {path}: {}", e.without_url()))?;
    if !res.status().is_success() {
        let text = res.text().await.unwrap_or_default();
        return Err(format!(
            "agent {path}: {}",
            text.chars().take(300).collect::<String>()
        ));
    }
    Ok(())
}

/// A file of the agent (`/result`, `/file?…`) in Range chunks (each request well under the proxy's
/// 100 s), retried per chunk.
async fn download(
    cx: &Ctx<'_>,
    base: &str,
    token: &str,
    path: &str,
    size: Option<u64>,
) -> Result<Vec<u8>, String> {
    let mut out: Vec<u8> = Vec::new();
    let mut total = size;
    let mut tries = 0u32;
    loop {
        let start = out.len() as u64;
        if total.is_some_and(|t| start >= t) {
            return Ok(out);
        }
        let end = start + DOWNLOAD_CHUNK - 1;
        let res = cx
            .http
            .get(format!("{base}{path}"))
            .bearer_auth(token)
            .header("Range", format!("bytes={start}-{end}"))
            .timeout(Duration::from_secs(90))
            .send()
            .await;
        let res = match res {
            Ok(r) if r.status().is_success() => r,
            Ok(r) if tries < 5 => {
                log::warn!("LoRA download: HTTP {}", r.status().as_u16());
                tries += 1;
                tokio::time::sleep(Duration::from_secs(3)).await;
                continue;
            }
            Err(e) if tries < 5 => {
                log::warn!("LoRA download: {}", e.without_url());
                tries += 1;
                tokio::time::sleep(Duration::from_secs(3)).await;
                continue;
            }
            Ok(r) => return Err(format!("LoRA download: HTTP {}", r.status().as_u16())),
            Err(e) => return Err(format!("LoRA download: {}", e.without_url())),
        };
        if total.is_none() {
            total = res
                .headers()
                .get("content-range")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.rsplit('/').next())
                .and_then(|v| v.parse().ok());
        }
        let bytes = res
            .bytes()
            .await
            .map_err(|e| format!("LoRA download: {}", e.without_url()))?;
        if bytes.is_empty() {
            return Ok(out);
        }
        out.extend_from_slice(&bytes);
        if out.len() as u64 > crate::loras::MAX_BYTES {
            return Err("LoRA download: the file is larger than 2 GB".into());
        }
        tries = 0;
        if total.is_none() {
            return Ok(out);
        }
    }
}

/// Pods named like Ecru's that no unfinished run owns (after a crash, or a create whose answer got
/// lost): id, name, hourly price.
pub fn orphans(pod_api: &Value, listed: &Value, owned: &[String]) -> Vec<Value> {
    let list = &pod_api["list"];
    let items = match list["items"].as_str() {
        Some(p) => listed.pointer(p).or(Some(listed)),
        None => Some(listed),
    }
    .and_then(Value::as_array)
    .cloned()
    .unwrap_or_default();
    let prefix = pod_api["name_prefix"].as_str().unwrap_or("ecru-train-");
    let get = |x: &Value, k: &str| list[k].as_str().and_then(|p| x.pointer(p)).cloned();
    items
        .iter()
        .filter_map(|x| {
            let id = get(x, "id")?.as_str()?.to_owned();
            let name = get(x, "name")?.as_str()?.to_owned();
            (name.starts_with(prefix) && !owned.contains(&id))
                .then(|| json!({ "id": id, "name": name, "usdPerHr": get(x, "cost_per_hr") }))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prep_phases_fall_back_to_preparing() {
        assert_eq!(prep_phase(Some("latents")), "latents");
        assert_eq!(prep_phase(Some("whatever")), "prepare");
        assert_eq!(prep_phase(None), "prepare");
    }

    #[test]
    fn dataset_hash_matches_the_agent_format() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn upload_errors_tell_proxy_from_agent() {
        assert!(upload_error(404, "<html>404</html>").contains("RunPod's proxy"));
        assert!(upload_error(404, r#"{"error":"not found"}"#).contains("pod agent (not found)"));
    }

    #[test]
    fn auth_errors_say_which_key_is_needed() {
        assert!(key_hint(401).contains("read/write access to Pods"));
        assert!(key_hint(403).contains("permission All"));
        assert_eq!(key_hint(422), "");
    }

    fn package_training() -> Value {
        let text = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../providers/runpod/training.yaml"),
        )
        .unwrap();
        serde_yaml_ng::from_str(&text).unwrap()
    }

    /// The pod trainers the runpod package gets from the bundled engines.
    fn trainer(t: &Value, id: &str) -> Value {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../engines");
        crate::engines::Engines::load(&root, std::path::Path::new("/none"))
            .trainers(t, true)
            .into_iter()
            .find(|x| x["id"] == id)
            .unwrap_or_else(|| panic!("no trainer {id}"))
    }

    #[test]
    fn estimates_scale_steps_by_gpu_speed_and_add_the_overhead() {
        let t = package_training();
        let sdxl = &trainer(&t, "ai-toolkit:sdxl");
        let gpus = offers(&t["pod_api"], sdxl, None);
        assert!(gpus.iter().all(|g| g.vram_gb >= 12 && !g.live));
        assert_eq!(sdxl["pod"]["default_gpu"], "NVIDIA GeForce RTX 4090");
        let g4090 = gpus
            .iter()
            .find(|g| g.id == "NVIDIA GeForce RTX 4090")
            .unwrap();
        // 2000 × 0.7 s / 1.0 + 15 min = 2300 s at 0.34 USD/h community.
        assert_eq!(
            estimate(sdxl, g4090, "COMMUNITY", 2000),
            Some((2300, 0.2172))
        );
        let a5000 = gpus.iter().find(|g| g.id == "NVIDIA RTX A5000").unwrap();
        let (secs, usd) = estimate(sdxl, a5000, "COMMUNITY", 2000).unwrap();
        assert_eq!(secs, 3445, "2000 × 0.7 / 0.55 + 900");
        assert_eq!(usd, 0.1531);
        assert_eq!(estimate(sdxl, g4090, "MOON", 2000), None);
        let flux = &trainer(&t, "ai-toolkit:flux");
        assert_eq!(
            estimate(flux, g4090, "SECURE", 1500),
            Some((6000, 1.4833)),
            "1500 × 3 s + 25 min at 0.89 USD/h"
        );
    }

    #[test]
    fn live_prices_replace_list_prices_per_gpu_and_cloud() {
        let t = package_training();
        let live = json!({ "gpus": [
            { "id": "NVIDIA GeForce RTX 4090", "price": { "secure": 0.69, "community": 0.31 } },
            { "id": "NVIDIA RTX A5000", "price": { "secure": 0.29, "community": null } }
        ] });
        let gpus = offers(&t["pod_api"], &trainer(&t, "ai-toolkit:sdxl"), Some(&live));
        let g = gpus
            .iter()
            .find(|g| g.id == "NVIDIA GeForce RTX 4090")
            .unwrap();
        assert!(g.live);
        assert_eq!(g.usd_per_hr["SECURE"], 0.69);
        assert_eq!(g.usd_per_hr["COMMUNITY"], 0.31);
        let a = gpus.iter().find(|g| g.id == "NVIDIA RTX A5000").unwrap();
        assert!(
            !a.usd_per_hr.contains_key("COMMUNITY"),
            "not offered there now"
        );
        let l = gpus.iter().find(|g| g.id == "NVIDIA L40S").unwrap();
        assert!(!l.live && l.usd_per_hr["SECURE"] > 0.0, "list price kept");
    }

    fn real_catalog() -> Value {
        let text = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../providers/runpod/fixtures/raw/catalog-gpus-availability.json"),
        )
        .unwrap();
        serde_json::from_str(&text).unwrap()
    }

    #[test]
    fn the_real_catalog_gives_availability_and_drops_clouds_not_offered() {
        let t = package_training();
        let sdxl = trainer(&t, "ai-toolkit:sdxl");
        let live = real_catalog();
        let gpus = offers(&t["pod_api"], &sdxl, Some(&live));
        let a40 = gpus.iter().find(|g| g.id == "NVIDIA A40").unwrap();
        assert!(a40.live);
        assert_eq!(a40.availability.as_deref(), Some("MEDIUM"));
        assert_eq!(a40.usd_per_hr["SECURE"], 0.59);
        assert!(
            !a40.usd_per_hr.contains_key("COMMUNITY"),
            "community: false despite a price"
        );
        let g3090 = gpus
            .iter()
            .find(|g| g.id == "NVIDIA GeForce RTX 3090")
            .unwrap();
        assert_eq!(g3090.availability.as_deref(), Some("NONE"));
        // A top-level array (seen once in the wild) reads the same.
        let bare = live["gpus"].clone();
        assert_eq!(offers(&t["pod_api"], &sdxl, Some(&bare)), gpus);
        // GPUs added after this fixture was taken (2026-12-06) keep their list prices.
        assert!(gpus.iter().filter(|g| g.vram_gb <= 48).all(|g| g.live));
        let h200 = gpus.iter().find(|g| g.id == "NVIDIA H200").unwrap();
        assert!(h200.usd_per_hr["SECURE"] > 5.0);
    }

    fn names(l: &[PodOption]) -> Vec<String> {
        l.iter()
            .map(|o| format!("{} {}", o.gpu_name, o.cloud))
            .collect()
    }

    #[test]
    fn fallbacks_go_cheapest_first_skip_sold_out_and_keep_a_secure_choice_secure() {
        let t = package_training();
        let sdxl = trainer(&t, "ai-toolkit:sdxl");
        let gpus = offers(&t["pod_api"], &sdxl, Some(&real_catalog()));
        let pick = |gpu: &str, cloud: &str| PodChoice {
            gpu: gpu.into(),
            cloud: cloud.into(),
            max_usd: 5.0,
        };
        let secure = fallbacks(&gpus, &sdxl, &pick("NVIDIA RTX A5000", "SECURE"), 2000);
        assert_eq!(
            names(&secure),
            [
                "A40 SECURE",
                "RTX 4090 SECURE",
                "RTX A6000 SECURE",
                "L40S SECURE",
                "RTX 5090 SECURE",
                "A100 PCIe SECURE",
                "A100 SXM SECURE",
                "RTX PRO 6000 SECURE",
                "H100 PCIe SECURE",
                "H100 SXM SECURE",
                "H200 SXM SECURE"
            ]
        );
        assert_eq!(secure[0].usd, 0.5299, "3233 s at 0.59 USD/h");
        let community = fallbacks(
            &gpus,
            &sdxl,
            &pick("NVIDIA GeForce RTX 4090", "COMMUNITY"),
            2000,
        );
        assert_eq!(
            names(&community)[..3],
            [
                "RTX A5000 COMMUNITY",
                "RTX A5000 SECURE",
                "RTX A6000 COMMUNITY"
            ]
        );
        assert!(names(&community).contains(&"RTX 4090 SECURE".to_owned()));
        assert!(!names(&community).iter().any(|n| n.starts_with("RTX 3090")));
        assert!(!names(&community).contains(&"A40 COMMUNITY".to_owned()));
        // Same estimate in both clouds: secure first.
        let mut tie = gpus[0].clone();
        tie.usd_per_hr = BTreeMap::from([("SECURE".into(), 0.3), ("COMMUNITY".into(), 0.3)]);
        let l = fallbacks(&[tie], &sdxl, &pick("other", "COMMUNITY"), 2000);
        assert_eq!(l[0].cloud, "SECURE");
    }

    #[test]
    fn cost_limit_runtime_guard() {
        assert_eq!(max_seconds(0.34, 1.5), 15882);
        assert_eq!(max_seconds(0.0, 1.5), 0);
        assert!((spent(1000, 1000 + 3600, 0.34) - 0.34).abs() < 1e-9);
        assert_eq!(
            spent(2000, 1000, 0.34),
            0.0,
            "clock skew never goes negative"
        );
    }

    #[test]
    fn the_pod_body_carries_agent_guards_and_only_wanted_secrets() {
        let t = package_training();
        let api = &t["pod_api"];
        let flux = &trainer(&t, "ai-toolkit:flux");
        let choice = PodChoice {
            gpu: "NVIDIA GeForce RTX 4090".into(),
            cloud: "SECURE".into(),
            max_usd: 3.0,
        };
        let secrets = vec![
            ("HF_TOKEN".to_owned(), "hf_secret".to_owned()),
            ("RUNPOD_API_KEY".to_owned(), "rp_secret".to_owned()),
        ];
        let env = pod_env(api, flux, b"print(1)", "tok", 12000, &secrets, &[]);
        assert_eq!(env["HF_TOKEN"], "hf_secret");
        assert!(
            !env.contains_key("RUNPOD_API_KEY"),
            "the account key stays home"
        );
        assert_eq!(env["ECRU_MAX_SECONDS"], "12600");
        assert_eq!(env["ECRU_AGENT"], "cHJpbnQoMSk=");
        assert_eq!(
            env["ECRU_TERMINATE_URL"],
            "https://api.runpod.io/v2/pods/{pod_id}"
        );
        let body = create_body(api, flux, &choice, "ecru-train-12345678", env);
        assert_eq!(
            body["gpu"],
            json!({ "id": "NVIDIA GeForce RTX 4090", "count": 1 })
        );
        assert_eq!(body["ports"], json!(["8000/http"]));
        assert_eq!(body["image"], "ostris/aitoolkit:latest");
        assert_eq!(body["cloud"], "SECURE");
        assert!(body["args"].as_str().unwrap().contains("base64 -d"));
        // A musubi trainer: its own image and command, only training bars count, files fetched first.
        let krea = &trainer(&t, "musubi-tuner:krea2");
        let base: crate::engines::BaseModel = serde_json::from_value(json!({
            "id": "b", "name": "Krea 2 Raw", "arch": "krea-2",
            "source": { "kind": "hf_repo", "repo": "krea/Krea-2-Raw" }
        }))
        .unwrap();
        let (fetch, vars) = fetch_plan(krea, Some(&base));
        assert_eq!(
            fetch[0]["url"],
            "https://huggingface.co/krea/Krea-2-Raw/resolve/main/raw.safetensors"
        );
        assert_eq!(
            vars[0],
            (
                "base_model".to_owned(),
                "/workspace/ecru/work/base/raw.safetensors".to_owned()
            )
        );
        assert!(
            vars.iter()
                .any(|(k, v)| k == "vae" && v.ends_with("/vae/qwen_image_vae.safetensors"))
        );
        let env = pod_env(api, krea, b"x", "tok", 1, &secrets, &fetch);
        assert_eq!(env["ECRU_PROGRESS_MATCH"], "steps:");
        assert_eq!(env["ECRU_TRAIN_CMD"], r#"["bash","{config}"]"#);
        assert!(env["ECRU_FETCH"].contains("qwen3vl_4b_bf16.safetensors"));
        let body = create_body(api, krea, &choice, "ecru-train-1", env);
        assert!(
            body["image"]
                .as_str()
                .unwrap()
                .starts_with("runpod/pytorch:")
        );
        assert_eq!(body["disk"], 150);
        // An ai-toolkit repo base is downloaded by ai-toolkit itself: nothing to fetch.
        let repo: crate::engines::BaseModel = serde_json::from_value(json!({
            "id": "f", "name": "FLUX.1 dev", "arch": "flux.1",
            "source": { "kind": "hf_repo", "repo": "black-forest-labs/FLUX.1-dev" }
        }))
        .unwrap();
        let (fetch, vars) = fetch_plan(flux, Some(&repo));
        assert!(fetch.is_empty());
        assert_eq!(
            vars,
            [(
                "base_model".to_owned(),
                "black-forest-labs/FLUX.1-dev".to_owned()
            )]
        );
        // A Civitai checkpoint: the agent fetches its download link into the base folder.
        let sdxl = &trainer(&t, "ai-toolkit:sdxl");
        let civ: crate::engines::BaseModel = serde_json::from_value(json!({
            "id": "c", "name": "NoobAI", "arch": "sdxl",
            "source": { "kind": "civitai", "model_id": 833294, "version_id": 1116447,
                "file": "NoobAI-XL-v1.1.safetensors",
                "url": "https://civitai.com/api/download/models/1116447" }
        }))
        .unwrap();
        let (fetch, vars) = fetch_plan(sdxl, Some(&civ));
        assert_eq!(
            fetch,
            [json!({
                "url": "https://civitai.com/api/download/models/1116447",
                "path": "/workspace/ecru/work/base/NoobAI-XL-v1.1.safetensors"
            })]
        );
        assert_eq!(
            vars[0].1,
            "/workspace/ecru/work/base/NoobAI-XL-v1.1.safetensors"
        );
        assert_eq!(
            sdxl["pod"]["env_keys"],
            json!(["HF_TOKEN", "CIVITAI_API_KEY"])
        );
    }

    #[test]
    fn orphans_are_ecru_named_pods_without_a_running_run() {
        let t = package_training();
        let listed = json!({ "pods": [
            { "id": "a", "name": "ecru-train-1111", "cost": 0.34 },
            { "id": "b", "name": "ecru-train-2222", "cost": 0.89 },
            { "id": "c", "name": "my-own-pod", "cost": 1.0 }
        ] });
        let o = orphans(&t["pod_api"], &listed, &["a".to_owned()]);
        assert_eq!(
            o,
            vec![json!({ "id": "b", "name": "ecru-train-2222", "usdPerHr": 0.89 })]
        );
        assert_eq!(orphans(&t["pod_api"], &json!([]), &[]), Vec::<Value>::new());
    }
}
