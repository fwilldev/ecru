//! Jobs: preflight, budgets, `POST /v1/jobs`, one long-poll watcher per job, events to the UI, tray count
//! and system notifications. The frontend sends what the Composer built; keys never pass through here.

use std::{collections::HashMap, sync::Mutex, time::Duration};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use crate::{
    Core,
    activity::{self, Step},
    db, library,
};

/// Router budget every job counts against when the global budget is set; the router enforces it too.
pub const GLOBAL_BUDGET: &str = "ecru-global";
const LIST_LIMIT: usize = 100_000;

/// Router v0.1.0 renders the video poll step in `preflight` for OpenRouter's synchronous image route and
/// fails ("template variable `id` is not available"), while `POST /v1/jobs` works. Those jobs skip the
/// preflight and rely on the catalog estimate (docs/providers/openrouter.md).
pub fn skip_preflight(provider: &str, model: &str) -> bool {
    provider == "openrouter" && model.starts_with("image:")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    /// Waiting for parent jobs (`{{job:…}}`).
    Waiting,
    Running,
    Done,
    Failed,
    Cancelled,
}

impl Phase {
    pub fn of(job: &Value) -> Phase {
        match job["status"].as_str() {
            Some("waiting") => Phase::Waiting,
            Some("done") => Phase::Done,
            Some("failed") if job["error"].as_str() == Some("cancelled") => Phase::Cancelled,
            Some("failed") => Phase::Failed,
            _ => Phase::Running,
        }
    }

    pub fn finished(self) -> bool {
        matches!(self, Phase::Done | Phase::Failed | Phase::Cancelled)
    }
}

/// What the Composer sends. `input` holds `{{asset:<id>}}` placeholders for references.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobRequest {
    pub provider: String,
    pub model: String,
    pub input: serde_json::Map<String, Value>,
    pub estimated_cost_usd: Option<f64>,
    pub project: Option<String>,
    #[serde(default)]
    pub threads: Vec<db::Thread>,
    /// LoRAs the input refers to as `{{lora:<id>}}`, with their strength (Inspector, "used in").
    #[serde(default)]
    pub loras: Vec<db::JobLora>,
    /// Activity entry the steps of preflight, submit and the watcher go to (docs/activity.md).
    #[serde(default)]
    pub activity_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetView {
    /// `global` or the project name.
    pub scope: String,
    pub limit_usd: f64,
    pub spent_usd: f64,
}

impl BudgetView {
    pub fn remaining(&self) -> f64 {
        self.limit_usd - self.spent_usd
    }
}

/// Refuses a job whose estimate does not fit a budget. Without an estimate a job passes while money is
/// left (the router then estimates from its history for the global budget).
pub fn check_budgets(estimate: Option<f64>, budgets: &[BudgetView]) -> Result<(), String> {
    for b in budgets {
        let left = b.remaining();
        let blocked = match estimate {
            Some(e) => e > left + 1e-9,
            None => left <= 0.0,
        };
        if blocked {
            return Err(format!(
                "budget:{}: {:.3} USD left of {:.2} USD, this job needs {}",
                b.scope,
                left.max(0.0),
                b.limit_usd,
                estimate.map_or("an unknown amount".into(), |e| format!("{e:.3} USD"))
            ));
        }
    }
    Ok(())
}

/// Spend of a project as the router counts budgets: reported USD cost of finished jobs, the estimate while
/// running or when no USD cost was reported, nothing for failed jobs.
pub fn project_spend(jobs: &[Value], project: &str) -> f64 {
    jobs.iter()
        .filter(|j| {
            j["save_to"]["collection"]
                .as_str()
                .is_some_and(|c| c.eq_ignore_ascii_case(project))
        })
        .map(|j| match j["status"].as_str() {
            Some("failed") => 0.0,
            _ if j["cost_unit"].as_str() == Some("USD") && j["cost"].is_number() => {
                j["cost"].as_f64().unwrap_or(0.0)
            }
            _ => j["estimate_usd"].as_f64().unwrap_or(0.0),
        })
        .sum()
}

/// Catalog ids `endpoint#variant` share one router model (specs whose `{{model}}` is an endpoint and
/// whose real model sits in the input, e.g. Runway): the router gets the part before `#`.
pub fn router_model(id: &str) -> &str {
    id.split_once('#').map_or(id, |(m, _)| m)
}

/// The request the router gets: our estimate always travels along (the router never sees provider quotes).
/// `reuse: false` because Generate always means a new variant: without it the router hands back the
/// running job of an identical request (Count 2 would make one image).
pub fn router_body(req: &JobRequest, global_budget: bool) -> Value {
    let mut body = json!({
        "provider": req.provider,
        "model": router_model(&req.model),
        "input": req.input,
        "reuse": false,
    });
    if let Some(e) = req.estimated_cost_usd {
        body["estimated_cost_usd"] = json!(e);
    }
    if let Some(p) = &req.project {
        body["save_to"] = json!({ "collection": p });
    }
    if global_budget {
        body["budget"] = json!(GLOBAL_BUDGET);
    }
    body
}

/// Replaces whole-string `{{asset:<id>}}` values by `data:` URIs from `uris`; returns how many.
pub fn inline_assets(v: &mut Value, uris: &HashMap<String, String>) -> usize {
    match v {
        Value::String(s) => {
            let id = s
                .strip_prefix("{{asset:")
                .and_then(|r| r.strip_suffix("}}"));
            match id.and_then(|id| uris.get(id)) {
                Some(uri) => {
                    *s = uri.clone();
                    1
                }
                None => 0,
            }
        }
        Value::Array(l) => l.iter_mut().map(|x| inline_assets(x, uris)).sum(),
        Value::Object(m) => m.values_mut().map(|x| inline_assets(x, uris)).sum(),
        _ => 0,
    }
}

/// Router v0.1.0 can only resolve `{{asset:…}}` for providers with an `[upload]` section. For the others
/// (OpenRouter's built-in spec), local references go in as `data:` URIs, which OpenRouter accepts.
/// Providers with an inline size limit (provider.yaml `references.max_inline_bytes`) get oversized
/// images as a downscaled JPEG instead (`ffmpeg::shrink`, else the router's 512 px preview).
async fn prepare(core: &Core, req: &JobRequest, act: Option<&str>) -> Result<JobRequest, String> {
    let mut input = Value::Object(req.input.clone());
    crate::loras::resolve(core, &req.provider, &mut input, act).await?;
    let req = &JobRequest {
        input: input.as_object().cloned().unwrap_or_default(),
        ..req.clone()
    };
    let ids = asset_ids(&input);
    if ids.is_empty() {
        return Ok(req.clone());
    }
    let limit = inline_limit(core, &req.provider);
    let info = router(
        core,
        reqwest::Method::GET,
        &format!("/v1/providers/{}", library::encode(&req.provider)),
        None,
    )
    .await?;
    let hosted = !info["upload"].is_null();
    if hosted && limit.is_none() {
        return Ok(req.clone());
    }
    use base64::Engine;
    let mut uris = HashMap::new();
    let share = ROUTER_INLINE_BUDGET / ids.len().max(1) as u64;
    activity::step(
        core,
        act,
        Step::new("refsPrepare").with(json!({ "n": ids.len() })),
    );
    for id in ids {
        let a = router(
            core,
            reqwest::Method::GET,
            &format!("/v1/assets/{}", library::encode(&id)),
            None,
        )
        .await?;
        let path = a["path"].as_str().ok_or("asset has no file")?;
        let size = tokio::fs::metadata(path)
            .await
            .map_err(|e| e.to_string())?
            .len();
        let mime = a["mime"].as_str().unwrap_or("application/octet-stream");
        let plan = inline_plan(size, mime, limit, hosted, share);
        if let Inline::Shrink(target) = plan {
            let name = a["prompt"]
                .as_str()
                .filter(|p| !p.is_empty())
                .unwrap_or(&id);
            activity::next(
                core,
                act,
                Step::new("refsShrink").with(json!({ "name": name })),
            );
            let jpeg = match &core.ffmpeg.ffmpeg {
                Some(ff) => {
                    crate::ffmpeg::shrink(&ff.path, std::path::Path::new(path), target)
                        .await?
                        .0
                }
                None => {
                    let preview = a["preview"].as_str().ok_or(
                        "the reference is larger than the provider accepts and ffmpeg is not installed",
                    )?;
                    tokio::fs::read(preview).await.map_err(|e| e.to_string())?
                }
            };
            let b64 = base64::engine::general_purpose::STANDARD.encode(jpeg);
            uris.insert(id, format!("data:image/jpeg;base64,{b64}"));
            continue;
        }
        if plan == Inline::Router {
            continue;
        }
        if size > share {
            return Err(format!(
                "router:{} takes references only inline; {id} is larger than the {} KB the router accepts in one request",
                req.provider,
                share / 1000
            ));
        }
        let bytes = tokio::fs::read(path).await.map_err(|e| e.to_string())?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
        uris.insert(id, format!("data:{mime};base64,{b64}"));
    }
    let mut out = req.clone();
    let mut v = Value::Object(std::mem::take(&mut out.input));
    inline_assets(&mut v, &uris);
    out.input = v.as_object().cloned().unwrap_or_default();
    Ok(out)
}

/// The router's REST API reads JSON bodies up to 2 MB (axum's default; v0.1.0 sets no other limit), and
/// a `data:` URI is base64 (4/3), so references the core inlines stay under this many file bytes together.
pub const ROUTER_INLINE_BUDGET: u64 = 1_400_000;

/// How one reference reaches the provider.
#[derive(Debug, PartialEq)]
pub enum Inline {
    /// The router uploads it (`[upload]`, incl. its own `data_uri`, built after it read the body).
    Router,
    /// The core inlines the file as a `data:` URI (no `[upload]`).
    Raw,
    /// The core inlines a JPEG of at most this many bytes: over the provider's inline limit, or an image
    /// the core must inline that is over its `share` of the router's body budget.
    Shrink(u64),
}

pub fn inline_plan(size: u64, mime: &str, limit: Option<u64>, hosted: bool, share: u64) -> Inline {
    match limit {
        Some(max) if crate::ffmpeg::needs_shrink(size, mime, max) => Inline::Shrink(max.min(share)),
        _ if hosted => Inline::Router,
        _ if crate::ffmpeg::needs_shrink(size, mime, share) => Inline::Shrink(share),
        _ => Inline::Raw,
    }
}

fn asset_ids(input: &Value) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    for (id, _) in library::placeholders(input) {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    ids
}

/// provider.yaml `references.max_inline_bytes` of a package.
fn inline_limit(core: &Core, provider: &str) -> Option<u64> {
    core.registry()
        .get(provider)?
        .manifest
        .as_ref()?
        .references
        .as_ref()
        .map(|r| r.max_inline_bytes)
}

/// A reference that goes to the provider as a downscaled JPEG; the Composer marks it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Downscaled {
    pub asset_id: String,
    /// The largest long side tried first; a very detailed image may go smaller.
    pub long_side: u32,
}

/// Which references of a job will be downscaled (metadata only, nothing converted).
async fn downscaled(core: &Core, req: &JobRequest) -> Vec<Downscaled> {
    let Some(max) = inline_limit(core, &req.provider) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for id in asset_ids(&Value::Object(req.input.clone())) {
        let Ok(a) = router(
            core,
            reqwest::Method::GET,
            &format!("/v1/assets/{}", library::encode(&id)),
            None,
        )
        .await
        else {
            continue;
        };
        let size = a["bytes"].as_u64().unwrap_or(0);
        if crate::ffmpeg::needs_shrink(size, a["mime"].as_str().unwrap_or(""), max) {
            let long_side = if core.ffmpeg.ffmpeg.is_some() {
                crate::ffmpeg::LONG_SIDES[0]
            } else {
                512
            };
            out.push(Downscaled {
                asset_id: id,
                long_side,
            });
        }
    }
    out
}

/// Running jobs, for the tray count and the job list after a reload.
#[derive(Default)]
pub struct Tracker(Mutex<HashMap<String, Phase>>);

impl Tracker {
    /// `true` when the job was not tracked yet.
    fn start(&self, id: &str) -> bool {
        self.0
            .lock()
            .unwrap()
            .insert(id.to_owned(), Phase::Running)
            .is_none()
    }
    fn set(&self, id: &str, phase: Phase) {
        let mut m = self.0.lock().unwrap();
        if phase.finished() {
            m.remove(id);
        } else {
            m.insert(id.to_owned(), phase);
        }
    }
    pub fn running(&self) -> usize {
        self.0.lock().unwrap().len()
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobEvent {
    pub id: String,
    pub phase: Phase,
    pub job: Value,
    /// Library items of the outputs once the job is done.
    pub items: Vec<library::Item>,
}

pub async fn router(
    core: &Core,
    method: reqwest::Method,
    path: &str,
    body: Option<&Value>,
) -> Result<Value, String> {
    let base = core
        .sidecar
        .base_url()
        .ok_or("router:the router is not running")?;
    router_at(&core.http, &base, method, path, body).await
}

/// One REST call to the router at `base`; errors read `router:<message> (HTTP <status>)`.
pub async fn router_at(
    http: &reqwest::Client,
    base: &str,
    method: reqwest::Method,
    path: &str,
    body: Option<&Value>,
) -> Result<Value, String> {
    let mut req = http.request(method, format!("{base}{path}"));
    if let Some(b) = body {
        req = req.json(b);
    }
    let res = req.send().await.map_err(|e| format!("router:{e}"))?;
    let status = res.status();
    let v: Value = res.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let msg = v["error"].as_str().unwrap_or("request failed");
        return Err(explain_lora_error(explain_upload_error(format!(
            "router:{msg} (HTTP {})",
            status.as_u16()
        ))));
    }
    Ok(v)
}

/// SpicyAPI refuses new upload tickets while unused ones add up to 128 files or 1 GiB. It sends no
/// Retry-After and has no endpoint to list or cancel them: they only free up by expiring.
pub fn explain_upload_error(e: String) -> String {
    if e.contains("Too many pending uploads") {
        "router:SpicyAPI still holds unfinished uploads from earlier attempts (at most 1 GiB or 128 files may be pending). They expire on their own, LoRA uploads after about 2 hours, other files after about 20 minutes; try again then.".into()
    } else {
        e
    }
}

const LORA_HINT: &str = " ComfyUI does not list this LoRA file: check the LoRA folder in Settings › Local, it must be a folder ComfyUI reads LoRAs from.";

/// ComfyUI rejects a `lora_name` it does not list with a generic validation error on the loader node.
pub fn explain_lora_error(e: String) -> String {
    let invalid = ["invalid_input", "validation", "not in list"]
        .iter()
        .any(|k| e.contains(k));
    if invalid && e.contains("LoraLoader") && !e.contains(LORA_HINT) {
        e + LORA_HINT
    } else {
        e
    }
}

pub async fn budgets(core: &Core, project: Option<&str>) -> Result<Vec<BudgetView>, String> {
    let mut out = Vec::new();
    let listed = router(core, reqwest::Method::GET, "/v1/budgets", None).await?;
    if let Some(b) = listed["budgets"]
        .as_array()
        .and_then(|l| l.iter().find(|b| b["name"] == GLOBAL_BUDGET))
    {
        out.push(BudgetView {
            scope: "global".into(),
            limit_usd: b["limit_usd"].as_f64().unwrap_or(0.0),
            spent_usd: b["spent_usd"].as_f64().unwrap_or(0.0),
        });
    }
    let Some(project) = project else {
        return Ok(out);
    };
    let limit = db::projects(&core.db.lock().unwrap())
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|p| p.name.eq_ignore_ascii_case(project))
        .and_then(|p| p.budget_usd);
    if let Some(limit_usd) = limit {
        let path = format!(
            "/v1/jobs?limit={LIST_LIMIT}&collection={}",
            library::encode(project)
        );
        let jobs = router(core, reqwest::Method::GET, &path, None).await?;
        let list = jobs["jobs"].as_array().cloned().unwrap_or_default();
        out.push(BudgetView {
            scope: project.to_owned(),
            limit_usd,
            spent_usd: project_spend(&list, project),
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn budgets_get(
    app: AppHandle,
    project: Option<String>,
) -> Result<Vec<BudgetView>, String> {
    budgets(&app.state::<Core>(), project.as_deref()).await
}

/// `scope`: `global` or a project name; `usd: None` removes the budget.
#[tauri::command]
pub async fn budget_set(app: AppHandle, scope: String, usd: Option<f64>) -> Result<(), String> {
    let core = app.state::<Core>();
    if usd.is_some_and(|u| !(u.is_finite() && u >= 0.0)) {
        return Err("a budget must be a positive amount".into());
    }
    if scope != "global" {
        return db::set_project_budget(&core.db.lock().unwrap(), &scope, usd)
            .map_err(|e| e.to_string());
    }
    budget_rule(&core, usd).await
}

/// Sets (or with `None` removes) the global router budget.
pub async fn budget_rule(core: &Core, usd: Option<f64>) -> Result<(), String> {
    match usd {
        Some(limit) => router(
            core,
            reqwest::Method::PUT,
            "/v1/budgets",
            Some(&json!({ "name": GLOBAL_BUDGET, "limit_usd": limit })),
        )
        .await
        .map(|_| ()),
        None => {
            let path = format!("/v1/budgets/{GLOBAL_BUDGET}");
            match router(core, reqwest::Method::DELETE, &path, None).await {
                Err(e) if e.contains("HTTP 404") => Ok(()),
                r => r.map(|_| ()),
            }
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreflightResult {
    pub skipped: bool,
    pub ready: bool,
    pub estimate_usd: Option<f64>,
    /// Failed checks as `name: detail`.
    pub problems: Vec<String>,
    /// References that go to the provider as a downscaled JPEG (provider inline size limit).
    pub downscaled: Vec<Downscaled>,
}

/// The input as the provider will see it, for a free price quote: `{{asset:…}}` placeholders become
/// what the router's upload returns for this provider (a URL, a provider id or a `data:` URI). The
/// router reuses that upload for the job, so nothing is uploaded twice. Local LoRAs are never uploaded
/// here (this runs on every Composer edit): only a cached upload is used, otherwise the LoRA is left
/// out. Fails for providers without `[upload]`; the caller then keeps the catalog estimate.
#[tauri::command]
pub async fn quote_input(
    app: AppHandle,
    provider: String,
    input: serde_json::Map<String, Value>,
) -> Result<serde_json::Map<String, Value>, String> {
    let core = app.state::<Core>();
    let mut v = Value::Object(input);
    crate::loras::resolve_for_quote(&core, &provider, &mut v).await?;
    let mut refs = HashMap::new();
    for (id, _) in library::placeholders(&v) {
        if refs.contains_key(&id) {
            continue;
        }
        let up = router(
            &core,
            reqwest::Method::POST,
            &format!("/v1/assets/{}/upload", library::encode(&id)),
            Some(&json!({ "provider": provider })),
        )
        .await?;
        let r = up["reference"]
            .as_str()
            .ok_or("upload returned no reference")?;
        refs.insert(id, r.to_owned());
    }
    inline_assets(&mut v, &refs);
    Ok(v.as_object().cloned().unwrap_or_default())
}

#[tauri::command]
pub async fn job_preflight(app: AppHandle, req: JobRequest) -> Result<PreflightResult, String> {
    preflight(&app.state::<Core>(), req).await
}

/// With an activity: LoRA steps, a `preflight` step that fails with the failed checks as detail; a
/// refused preflight ends an entry its jobs drive.
pub async fn preflight(core: &Core, req: JobRequest) -> Result<PreflightResult, String> {
    let id = req.activity_id.clone();
    let act = id.as_deref();
    let res = preflight_checks(core, req).await;
    match &res {
        Ok(p) if p.skipped => activity::step(core, act, Step::new("preflight").skipped()),
        Ok(p) if p.ready => activity::step(core, act, Step::new("preflight").done()),
        Ok(p) => activity::fail_before_job(core, act, "preflight", &p.problems.join("\n")),
        Err(e) => activity::fail_before_job(core, act, "preflight", e),
    }
    res
}

async fn preflight_checks(core: &Core, req: JobRequest) -> Result<PreflightResult, String> {
    let act = req.activity_id.as_deref();
    let downscaled = downscaled(core, &req).await;
    if skip_preflight(&req.provider, &req.model) {
        return Ok(PreflightResult {
            skipped: true,
            ready: true,
            estimate_usd: req.estimated_cost_usd,
            problems: Vec::new(),
            downscaled,
        });
    }
    let global = budgets(core, None)
        .await?
        .iter()
        .any(|b| b.scope == "global");
    let mut input = Value::Object(req.input.clone());
    crate::loras::resolve(core, &req.provider, &mut input, act).await?;
    activity::step(core, act, Step::new("preflight"));
    let req = JobRequest {
        input: input.as_object().cloned().unwrap_or_default(),
        ..req
    };
    let v = router(
        core,
        reqwest::Method::POST,
        "/v1/jobs/preflight",
        Some(&router_body(&req, global)),
    )
    .await?;
    let problems = v["checks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|c| c["level"] == "fail")
        .map(|c| {
            format!(
                "{}: {}",
                c["name"].as_str().unwrap_or("check"),
                c["detail"].as_str().unwrap_or("")
            )
        })
        .collect();
    Ok(PreflightResult {
        skipped: false,
        ready: v["ready"].as_bool().unwrap_or(false),
        estimate_usd: v["estimate_usd"].as_f64(),
        problems,
        downscaled,
    })
}

#[tauri::command]
pub async fn job_submit(app: AppHandle, req: JobRequest) -> Result<Value, String> {
    submit(&app, req).await
}

pub async fn submit(app: &AppHandle, req: JobRequest) -> Result<Value, String> {
    let job = send(&app.state::<Core>(), &req).await?;
    watch(
        app.clone(),
        job["id"].as_str().unwrap_or_default().to_owned(),
    );
    Ok(job)
}

/// Budgets, references, `POST /v1/jobs`, the job's threads and LoRAs in app.db; no watcher yet.
/// With an activity, the first submit shows its preparation steps, every one `submit` n of total; a
/// failure before the job exists fails the step and counts for the entry.
pub async fn send(core: &Core, req: &JobRequest) -> Result<Value, String> {
    let act = req.activity_id.as_deref();
    let (n, total) = activity::next_submit(core, act);
    let shown = act.filter(|_| n == 1);
    let fail = |key: &str, e: String| {
        activity::fail_before_job(core, act, key, &e);
        e
    };
    activity::step(core, shown, Step::new("budget"));
    let budgets = budgets(core, req.project.as_deref())
        .await
        .map_err(|e| fail("budget", e))?;
    check_budgets(req.estimated_cost_usd, &budgets).map_err(|e| fail("budget", e))?;
    let global = budgets.iter().any(|b| b.scope == "global");
    let sent = prepare(core, req, shown).await.map_err(|e| {
        let key = if e.starts_with("lora:") {
            "loraResolve"
        } else {
            "refsPrepare"
        };
        fail(key, e)
    })?;
    activity::step(
        core,
        act,
        Step::new("submit").with(json!({ "n": n, "total": total })),
    );
    let job = router(
        core,
        reqwest::Method::POST,
        "/v1/jobs",
        Some(&router_body(&sent, global)),
    )
    .await
    .map_err(|e| fail("submit", e))?;
    let id = job["id"]
        .as_str()
        .ok_or_else(|| fail("submit", "router:no job id".into()))?
        .to_owned();
    activity::link_job(core, act, &job, req.estimated_cost_usd);
    if let Some(p) = &req.project {
        db::add_project(&core.db.lock().unwrap(), p).map_err(|e| e.to_string())?;
    }
    db::add_job_threads(&core.db.lock().unwrap(), &id, &req.threads).map_err(|e| e.to_string())?;
    db::add_job_loras(&core.db.lock().unwrap(), &id, &req.loras).map_err(|e| e.to_string())?;
    log::info!("job {id} submitted: {} {}", req.provider, req.model);
    Ok(job)
}

/// The router does not tell the provider about a cancel; a ComfyUI server is told here (queue entry
/// removed or the running prompt interrupted), so the GPU stops working on it.
#[tauri::command]
pub async fn job_cancel(app: AppHandle, id: String) -> Result<Value, String> {
    let core = app.state::<Core>();
    let local = local_prompt(&core, &id).await;
    let path = format!("/v1/jobs/{}/cancel", library::encode(&id));
    let res = router(&core, reqwest::Method::POST, &path, None).await?;
    if let Some((conn, pid)) = local
        && let Err(e) = crate::comfyui::cancel(&core.comfy_http, &conn, &pid).await
    {
        log::warn!("job {id}: cancel at ComfyUI: {}", crate::keys::redact(&e));
    }
    Ok(res)
}

/// Connection and prompt id when the job runs on a configured ComfyUI server.
async fn local_prompt(core: &Core, id: &str) -> Option<(crate::comfyui::Conn, String)> {
    let path = format!("/v1/jobs/{}?debug=true", library::encode(id));
    let job = router(core, reqwest::Method::GET, &path, None).await.ok()?;
    let pkg = core.package(job["provider"].as_str()?).ok()?;
    let conn = crate::comfyui::conn(core, &pkg).ok()??;
    Some((conn, crate::comfyui::prompt_id(&job)?))
}

/// Starts the same request again: provider, model, input (placeholders kept), project, estimate, roles.
/// An activity of its own (source `retry`) unless the UI passes one.
#[tauri::command]
pub async fn job_retry(
    app: AppHandle,
    id: String,
    activity_id: Option<String>,
) -> Result<Value, String> {
    let core = app.state::<Core>();
    let job = match router(
        &core,
        reqwest::Method::GET,
        &format!("/v1/jobs/{}", library::encode(&id)),
        None,
    )
    .await
    {
        Ok(j) => j,
        Err(e) => {
            let act = activity_id.or_else(|| activity::begin(&core, retry_activity(&Value::Null)));
            activity::fail_before_job(&core, act.as_deref(), "submit", &e);
            return Err(e);
        }
    };
    let threads = db::roles(&core.db.lock().unwrap())
        .map_err(|e| e.to_string())?
        .1
        .remove(&id)
        .unwrap_or_default();
    let loras = db::job_loras(&core.db.lock().unwrap())
        .map_err(|e| e.to_string())?
        .remove(&id)
        .unwrap_or_default();
    let req = JobRequest {
        provider: job["provider"].as_str().unwrap_or_default().into(),
        model: job["model"].as_str().unwrap_or_default().into(),
        input: job["input"].as_object().cloned().unwrap_or_default(),
        estimated_cost_usd: job["estimate_usd"].as_f64(),
        project: job["save_to"]["collection"].as_str().map(Into::into),
        threads,
        loras,
        activity_id: activity_id.or_else(|| activity::begin(&core, retry_activity(&job))),
    };
    submit(&app, req).await
}

fn retry_activity(job: &Value) -> activity::New {
    let text = |k: &str| job[k].as_str().map(str::to_owned);
    activity::New {
        kind: activity::Kind::Generate,
        source: activity::Source::Retry,
        project: job["save_to"]["collection"].as_str().map(str::to_owned),
        provider: text("provider"),
        model: text("model"),
        request: Some(json!({ "retryOf": job["id"], "input": job["input"] })),
        ..Default::default()
    }
}

/// Router jobs still running (after a restart of Ecru) get a watcher again.
pub async fn resume(app: AppHandle) {
    let core = app.state::<Core>();
    let Ok(v) = router(&core, reqwest::Method::GET, "/v1/jobs?limit=200", None).await else {
        return;
    };
    for job in v["jobs"].as_array().into_iter().flatten() {
        if !Phase::of(job).finished()
            && let Some(id) = job["id"].as_str()
        {
            watch(app.clone(), id.to_owned());
        }
    }
    activity::recover(&core).await;
}

#[tauri::command]
pub fn jobs_running(app: AppHandle) -> usize {
    app.state::<Core>().jobs.running()
}

/// Long-polls one job until it finishes; emits `job-event` on every change. Survives router restarts.
pub fn watch(app: AppHandle, id: String) {
    let core = app.state::<Core>();
    if !core.jobs.start(&id) {
        return;
    }
    crate::tray::update(&app);
    tauri::async_runtime::spawn(async move {
        let core = app.state::<Core>();
        let act = activity::of_job(&core, &id);
        // The router's long poll answers only when the job finishes, so the first look is a plain
        // GET: jobs with a progress source are then polled briefly, the rest long-polled.
        let mut path = format!("/v1/jobs/{}", library::encode(&id));
        let mut last: Option<(Phase, Value)> = None;
        let mut errors = 0u32;
        // How progress is read, decided on the first running poll: ComfyUI (websocket steps, else
        // the queue position), a provider.yaml `progress` pointer into the router's poll trace, or
        // only the router's own status text.
        let mut source: Option<Source> = None;
        loop {
            let job = match router(&core, reqwest::Method::GET, &path, None).await {
                Ok(j) => {
                    errors = 0;
                    j
                }
                Err(e) if e.contains("HTTP 404") => {
                    json!({ "id": id, "status": "failed", "error": "job not found" })
                }
                Err(e) => {
                    errors += 1;
                    log::warn!("job {id}: {e}");
                    tokio::time::sleep(Duration::from_secs(u64::from(errors.min(15)))).await;
                    continue;
                }
            };
            let mut job = job;
            if let Some(e) = job["error"].as_str() {
                job["error"] = explain_lora_error(e.to_owned()).into();
            }
            let phase = Phase::of(&job);
            if phase == Phase::Running {
                if source.is_none() {
                    match progress_source(&core, &id, &job).await {
                        Some(s) => {
                            path = match &s {
                                Source::Local { .. } => {
                                    format!("/v1/jobs/{}?wait_secs=2", library::encode(&id))
                                }
                                Source::Trace(_) => format!(
                                    "/v1/jobs/{}?wait_secs=5&debug=true",
                                    library::encode(&id)
                                ),
                                Source::Router => {
                                    format!("/v1/jobs/{}?wait_secs=50", library::encode(&id))
                                }
                            };
                            log::info!(
                                "job {id}: progress from {}",
                                match &s {
                                    Source::Local { .. } => "the ComfyUI websocket",
                                    Source::Trace(_) => "the provider's status",
                                    Source::Router => "the router",
                                }
                            );
                            source = Some(s);
                        }
                        // A ComfyUI job before the router queued it: ask again shortly.
                        None => path = format!("/v1/jobs/{}?wait_secs=1", library::encode(&id)),
                    }
                }
                match &source {
                    Some(Source::Local { conn, pid, graph }) => {
                        let client = crate::comfyui::client_id(
                            &db::settings(&core.db.lock().unwrap()).unwrap_or_default(),
                        );
                        let live = core.comfy_ws.watch(conn, &client);
                        let steps = live
                            .progress(pid)
                            .and_then(|p| crate::comfy_ws::info(&p, graph));
                        let info = match steps {
                            Some(i) => i,
                            None => {
                                let pos = conn
                                    .get(&core.comfy_http, "/queue")
                                    .await
                                    .ok()
                                    .and_then(|q| crate::comfyui::queue_position(&q, pid));
                                json!({ "queue": pos })
                            }
                        };
                        // "provider returned an empty response" is how the router reports a busy server.
                        job["progress"] = Value::Null;
                        job["progressInfo"] = info;
                    }
                    Some(Source::Trace(spec)) => {
                        job["progressInfo"] = trace_progress(&job, spec);
                    }
                    _ => {}
                }
            }
            if let Some(o) = job.as_object_mut() {
                o.remove("trace");
            }
            crate::mcp::label(&core.db.lock().unwrap(), &mut job);
            let changed = last.as_ref().is_none_or(|(p, j)| {
                *p != phase
                    || j["progress"] != job["progress"]
                    || j["progressInfo"] != job["progressInfo"]
            });
            if changed && let Some(a) = &act {
                if phase.finished() {
                    activity::snapshot_trace(&core, a, &id, phase != Phase::Done).await;
                }
                activity::on_job(&core, a, &id, &job);
            }
            if changed {
                let items = if phase == Phase::Done {
                    finished_items(&core, &job)
                } else {
                    Vec::new()
                };
                core.jobs.set(&id, phase);
                let _ = app.emit(
                    "job-event",
                    JobEvent {
                        id: id.clone(),
                        phase,
                        job: job.clone(),
                        items,
                    },
                );
            }
            if phase.finished() {
                log::info!("job {id} {phase:?}");
                if let Some(e) = crate::spend::of_job(&job) {
                    crate::spend::add(&app, &e);
                }
                let (tagged, _) = crate::mcp::finished(&core, &job).await;
                if !tagged.is_empty() {
                    let _ = app.emit("assets-patched", tagged);
                }
                crate::tray::update(&app);
                crate::tray::notify_finished(&app, phase, &job);
                return;
            }
            if phase == Phase::Waiting {
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
            last = Some((phase, job));
        }
    });
}

/// Where a running job's progress comes from.
enum Source {
    Local {
        conn: crate::comfyui::Conn,
        pid: String,
        graph: Value,
    },
    /// provider.yaml `progress`: pointers into the last poll response of the router's trace.
    Trace(Value),
    Router,
}

/// `None` while a ComfyUI job has no prompt id yet (the router has not queued it at the server).
async fn progress_source(core: &Core, id: &str, job: &Value) -> Option<Source> {
    let Ok(pkg) = core.package(job["provider"].as_str().unwrap_or_default()) else {
        return Some(Source::Router);
    };
    if let Ok(Some(conn)) = crate::comfyui::conn(core, &pkg) {
        let path = format!("/v1/jobs/{}?debug=true", library::encode(id));
        let dbg = router(core, reqwest::Method::GET, &path, None).await.ok()?;
        return crate::comfyui::prompt_id(&dbg).map(|pid| Source::Local {
            conn,
            pid,
            graph: job["input"].clone(),
        });
    }
    Some(
        pkg.manifest
            .and_then(|m| m.progress)
            .map_or(Source::Router, Source::Trace),
    )
}

/// The shared progress shape from the provider's own status body (only real fields: a percent
/// the provider reports, its queue position); `null` when the last poll carried neither.
pub fn trace_progress(job: &Value, spec: &Value) -> Value {
    let Some(body) = job["trace"]
        .as_array()
        .and_then(|t| t.iter().rev().find(|s| s["step"] == "poll"))
        .map(|s| &s["response"]["body"])
    else {
        return Value::Null;
    };
    let first = |key: &str| {
        [&spec[key]]
            .into_iter()
            .flat_map(|v| match v {
                Value::String(p) => vec![p.as_str()],
                Value::Array(l) => l.iter().filter_map(Value::as_str).collect(),
                _ => Vec::new(),
            })
            .find_map(|p| body.pointer(p).and_then(Value::as_f64))
    };
    let max = spec["max"].as_f64().unwrap_or(100.0);
    let fraction = first("fraction")
        .filter(|_| max > 0.0)
        .map(|v| (v / max).clamp(0.0, 1.0));
    let queue = first("queue").map(|q| q.max(0.0) as u64);
    match (fraction, queue) {
        (None, None) => Value::Null,
        (f, q) => json!({ "fraction": f, "queue": q }),
    }
}

fn finished_items(core: &Core, job: &Value) -> Vec<library::Item> {
    let id = job["id"].as_str().unwrap_or_default();
    let conn = core.db.lock().unwrap();
    let threads = db::roles(&conn)
        .map(|(_, mut by_job)| by_job.remove(id).unwrap_or_default())
        .unwrap_or_default();
    for a in job["assets"].as_array().into_iter().flatten() {
        if let Some(aid) = a["id"].as_str()
            && let Err(e) = db::add_thread_roles(&conn, aid, &threads)
        {
            log::warn!("thread roles for {aid}: {e}");
        }
    }
    let used = db::job_loras(&conn).unwrap_or_default();
    drop(conn);
    let mut items = library::items_of_job(job, &threads);
    library::attach_loras(&mut items, &used);
    crate::svg::decorate_items(core, &mut items);
    core.library.upsert(&items);
    items
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lora_validation_error_points_to_settings() {
        let raw =
            "HTTP 400: Prompt outputs failed validation; LoraLoaderModelOnly 30: invalid_input";
        let once = explain_lora_error(raw.into());
        assert!(once.starts_with(raw) && once.contains("Settings › Local"));
        assert_eq!(explain_lora_error(once.clone()), once);
        assert_eq!(explain_lora_error("KSampler: oom".into()), "KSampler: oom");
    }

    #[test]
    fn pending_uploads_error_is_explained() {
        let raw = "router:spicyapi upload (override x/spicyapi.toml): HTTP 429: Too many pending uploads; finish existing uploads before requesting more (HTTP 400)";
        let e = explain_upload_error(raw.into());
        assert!(e.starts_with("router:SpicyAPI still holds unfinished uploads"));
        assert!(e.contains("2 hours"));
        assert_eq!(
            explain_upload_error("router:boom (HTTP 500)".into()),
            "router:boom (HTTP 500)"
        );
    }

    #[test]
    fn references_over_the_inline_limit_are_shrunk_others_untouched() {
        let mb = 1 << 20;
        let share = ROUTER_INLINE_BUDGET;
        assert_eq!(
            inline_plan(5 * mb, "image/png", Some(4 * mb), true, share),
            Inline::Shrink(share)
        );
        assert_eq!(
            inline_plan(5 * mb, "image/png", Some(4 * mb), false, 8 * mb),
            Inline::Shrink(4 * mb)
        );
        // Under the provider's limit the router inlines it itself (after reading the body).
        assert_eq!(
            inline_plan(3 * mb, "image/png", Some(4 * mb), true, share),
            Inline::Router
        );
        assert_eq!(
            inline_plan(9 * mb, "video/mp4", Some(4 * mb), true, share),
            Inline::Router
        );
        assert_eq!(
            inline_plan(5 * mb, "image/png", None, true, share),
            Inline::Router
        );
        // No [upload] (OpenRouter): the core inlines; large images shrink to fit the router's body.
        assert_eq!(
            inline_plan(5 * mb, "image/png", None, false, share),
            Inline::Shrink(share)
        );
        assert_eq!(
            inline_plan(mb, "image/png", None, false, share),
            Inline::Raw
        );
        assert_eq!(
            inline_plan(5 * mb, "video/mp4", None, false, share),
            Inline::Raw
        );
    }

    #[test]
    fn provider_progress_comes_only_from_real_fields() {
        let trace = |body: Value| {
            json!({ "trace": [
                { "step": "submit", "response": { "body": { "id": "x", "progress": 99 } } },
                { "step": "poll", "response": { "body": body } }
            ] })
        };
        let spec =
            json!({ "fraction": ["/progress", "/data/progress"], "queue": "/queue_position" });
        assert_eq!(
            trace_progress(
                &trace(json!({ "status": "generating", "progress": 42 })),
                &spec
            ),
            json!({ "fraction": 0.42, "queue": null })
        );
        assert_eq!(
            trace_progress(&trace(json!({ "data": { "progress": 150 } })), &spec)["fraction"],
            1.0
        );
        assert_eq!(
            trace_progress(
                &trace(json!({ "status": "IN_QUEUE", "queue_position": 3 })),
                &spec
            ),
            json!({ "fraction": null, "queue": 3 })
        );
        assert_eq!(
            trace_progress(&trace(json!({ "status": "running" })), &spec),
            Value::Null,
            "no field, no number"
        );
        assert_eq!(
            trace_progress(&json!({ "trace": [] }), &spec),
            Value::Null,
            "the submit answer is not a poll"
        );
        let unit = json!({ "fraction": "/done", "max": 1 });
        assert_eq!(
            trace_progress(&trace(json!({ "done": 0.5 })), &unit)["fraction"],
            0.5
        );
    }

    #[test]
    fn preflight_skip_rule() {
        assert!(skip_preflight(
            "openrouter",
            "image:recraft/recraft-v4.1-flash"
        ));
        assert!(!skip_preflight("openrouter", "video:tbc/mischief-1"));
        assert!(!skip_preflight("spicyapi", "image:anything"));
        assert!(!skip_preflight("mock", "mock/still-fast"));
    }

    #[test]
    fn inlines_asset_placeholders() {
        let mut input = json!({
            "prompt": "keep {{asset:aa}} inside text",
            "frame_images": [{ "type": "image_url", "image_url": { "url": "{{asset:aa}}" } }],
            "other": "{{asset:zz}}"
        });
        let uris = HashMap::from([("aa".to_string(), "data:image/png;base64,AAAA".to_string())]);
        assert_eq!(inline_assets(&mut input, &uris), 1);
        assert_eq!(
            input["frame_images"][0]["image_url"]["url"],
            "data:image/png;base64,AAAA"
        );
        assert_eq!(input["prompt"], "keep {{asset:aa}} inside text");
        assert_eq!(input["other"], "{{asset:zz}}");
    }

    #[test]
    fn job_phases() {
        let p = |v: Value| Phase::of(&v);
        assert_eq!(p(json!({ "status": "waiting" })), Phase::Waiting);
        assert_eq!(p(json!({ "status": "running" })), Phase::Running);
        assert_eq!(p(json!({ "status": "done" })), Phase::Done);
        assert_eq!(
            p(json!({ "status": "failed", "error": "provider_error" })),
            Phase::Failed
        );
        assert_eq!(
            p(json!({ "status": "failed", "error": "cancelled" })),
            Phase::Cancelled
        );
        assert_eq!(p(json!({})), Phase::Running);
        assert!(Phase::Done.finished() && Phase::Cancelled.finished());
        assert!(!Phase::Waiting.finished() && !Phase::Running.finished());

        let t = Tracker::default();
        assert!(t.start("a"));
        assert!(
            !t.start("a"),
            "a second watcher for the same job is refused"
        );
        t.start("b");
        t.set("a", Phase::Waiting);
        assert_eq!(t.running(), 2);
        t.set("a", Phase::Done);
        t.set("b", Phase::Cancelled);
        assert_eq!(t.running(), 0);
    }

    #[test]
    fn budgets_are_enforced_before_submit() {
        let global = BudgetView {
            scope: "global".into(),
            limit_usd: 1.0,
            spent_usd: 0.95,
        };
        let project = BudgetView {
            scope: "Night Shift".into(),
            limit_usd: 0.5,
            spent_usd: 0.0,
        };
        let both = [global.clone(), project.clone()];
        assert!(check_budgets(Some(0.05), &both).is_ok());
        let e = check_budgets(Some(0.06), &both).unwrap_err();
        assert!(e.starts_with("budget:global:"), "{e}");
        assert!(check_budgets(Some(0.6), std::slice::from_ref(&project)).is_err());
        assert!(check_budgets(None, &both).is_ok());
        let spent = BudgetView {
            spent_usd: 1.0,
            ..global
        };
        assert!(check_budgets(None, &[spent]).is_err());
        assert!(check_budgets(Some(100.0), &[]).is_ok());
    }

    #[test]
    fn project_spend_counts_like_the_router() {
        let jobs = [
            json!({ "status": "done", "cost": 0.007, "cost_unit": "USD", "save_to": { "collection": "night shift" } }),
            json!({ "status": "running", "estimate_usd": 0.05, "save_to": { "collection": "Night Shift" } }),
            json!({ "status": "done", "cost": 3, "cost_unit": "credits", "estimate_usd": 0.02, "save_to": { "collection": "Night Shift" } }),
            json!({ "status": "failed", "estimate_usd": 0.5, "save_to": { "collection": "Night Shift" } }),
            json!({ "status": "done", "cost": 9.0, "cost_unit": "USD", "save_to": { "collection": "Other" } }),
            json!({ "status": "done", "cost": 9.0, "cost_unit": "USD" }),
        ];
        let s = project_spend(&jobs, "Night Shift");
        assert!((s - 0.077).abs() < 1e-9, "{s}");
    }

    #[test]
    fn router_body_carries_estimate_project_and_budget() {
        let req = JobRequest {
            provider: "openrouter".into(),
            model: "image:recraft/recraft-v4.1-flash".into(),
            input: json!({ "prompt": "x" }).as_object().unwrap().clone(),
            estimated_cost_usd: Some(0.007),
            project: Some("Night Shift".into()),
            threads: vec![],
            loras: vec![],
            activity_id: Some("act_x".into()),
        };
        assert_eq!(
            router_body(&req, true),
            json!({
                "provider": "openrouter",
                "model": "image:recraft/recraft-v4.1-flash",
                "input": { "prompt": "x" },
                "reuse": false,
                "estimated_cost_usd": 0.007,
                "save_to": { "collection": "Night Shift" },
                "budget": GLOBAL_BUDGET,
            })
        );
        let bare = JobRequest {
            estimated_cost_usd: None,
            project: None,
            ..req
        };
        assert_eq!(router_body(&bare, false).as_object().unwrap().len(), 4);
        assert_eq!(router_model("image_to_video#gen4_turbo"), "image_to_video");
        assert_eq!(router_model("kling-v3"), "kling-v3");
    }
}
