//! Chains (Phase 9): N steps run one after another by the core, e.g. text to image → image to video →
//! image to video from its last frame → concat. A step is a generation (provider, model, input) or a
//! media tool (`op` + parameters). Later steps use earlier results as whole-string placeholders:
//!
//! - `{{step:N}}`: the first output of step N (1-based),
//! - `{{step:N:all}}`: all its outputs (spread into an array),
//! - `{{step:N:last_frame}}`: the last frame of its first video (extracted with the media tool, so the
//!   frame is an asset with a thread of its own).
//!
//! In a generation they become `{{asset:<id>}}` (the router uploads them), in a tool the plain id.
//! Router recipes (`/v1/recipes` with `steps`) submit every step at once in one batch and cannot resume
//! after a failure, so chains live in app.db (`chains`, `chain_runs`) and each step goes through the
//! normal preflight, budget and submit path, with per-step state, cost, cancel and resume.

use std::{
    collections::HashSet,
    sync::{LazyLock, Mutex},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Emitter, Manager};

use crate::{
    Core,
    activity::Source,
    db,
    jobs::{self, JobRequest, router},
    library, tools,
};

pub const MAX_STEPS: usize = 20;
/// An `edit` op besides the router's media tools: raster to SVG in the core (`svg::vectorize_asset`,
/// parameters `asset_id`, `preset`, `colors`).
pub const VECTORIZE: &str = "vectorize";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    /// Shown in the builder and the run list.
    pub label: String,
    /// `generate` or `edit`.
    pub kind: String,
    pub provider: Option<String>,
    pub model: Option<String>,
    /// Media tool for `edit` steps (`tools::OPS`).
    pub op: Option<String>,
    /// Generation input or tool parameters, with `{{step:…}}` placeholders.
    pub input: Map<String, Value>,
    /// Ecru's estimate for this step (generations).
    pub estimated_cost_usd: Option<f64>,
    /// Thread role per input field (e.g. `start_image` → `first`); others are references.
    #[serde(default)]
    pub roles: Map<String, Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StepState {
    /// `pending`, `running`, `done`, `failed` or `cancelled`.
    pub state: String,
    pub job_id: Option<String>,
    pub asset_ids: Vec<String>,
    /// Last frame extracted from this step's video for a later step.
    pub frame_id: Option<String>,
    pub cost_usd: Option<f64>,
    pub error: Option<String>,
}

impl StepState {
    fn pending() -> Self {
        Self {
            state: "pending".into(),
            ..Default::default()
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Chain {
    pub id: String,
    pub name: String,
    pub steps: Vec<Step>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub chain_id: Option<String>,
    pub name: String,
    pub project: Option<String>,
    /// `running`, `done`, `failed`, `cancelled` or `interrupted` (app closed while it ran).
    pub state: String,
    pub steps: Vec<Step>,
    pub states: Vec<StepState>,
    pub created_at: String,
}

#[derive(Debug, PartialEq)]
enum Ref {
    First(usize),
    All(usize),
    LastFrame(usize),
}

fn parse(s: &str) -> Option<Result<Ref, String>> {
    let inner = s.trim().strip_prefix("{{step:")?.strip_suffix("}}")?;
    let (n, tail) = inner.split_once(':').unwrap_or((inner, ""));
    let Ok(n) = n.trim().parse::<usize>() else {
        return Some(Err(format!("`{s}`: the step number must be 1 or more")));
    };
    Some(match tail.trim() {
        "" if n > 0 => Ok(Ref::First(n)),
        "all" if n > 0 => Ok(Ref::All(n)),
        "last_frame" if n > 0 => Ok(Ref::LastFrame(n)),
        _ => Err(format!("`{s}` is not a step placeholder")),
    })
}

fn walk_refs(v: &Value, out: &mut Vec<Result<Ref, String>>) {
    match v {
        Value::String(s) => out.extend(parse(s)),
        Value::Array(l) => l.iter().for_each(|x| walk_refs(x, out)),
        Value::Object(m) => m.values().for_each(|x| walk_refs(x, out)),
        _ => {}
    }
}

/// Every step must be complete and refer only to earlier steps.
pub fn check_steps(steps: &[Step]) -> Result<(), String> {
    if steps.is_empty() || steps.len() > MAX_STEPS {
        return Err(format!("a chain has 1 to {MAX_STEPS} steps"));
    }
    for (i, s) in steps.iter().enumerate() {
        let at = i + 1;
        match s.kind.as_str() {
            "generate" if s.provider.is_some() && s.model.is_some() => {}
            "edit"
                if s.op.as_deref().is_some_and(|op| {
                    tools::OPS.contains(&op)
                        || [
                            VECTORIZE,
                            crate::upscale_local::OP,
                            crate::local_edit::OP,
                            crate::editor_step::OP,
                            crate::character_step::OP,
                            crate::templates::TEMPLATE_STEP,
                            crate::templates::BRAND_STEP,
                        ]
                        .contains(&op)
                }) => {}
            _ => return Err(format!("step {at} needs a model or a tool")),
        }
        let mut refs = Vec::new();
        walk_refs(&Value::Object(s.input.clone()), &mut refs);
        for r in refs {
            let n = match r? {
                Ref::First(n) | Ref::All(n) | Ref::LastFrame(n) => n,
            };
            if n >= at {
                return Err(format!(
                    "step {at} can only use earlier steps, not step {n}"
                ));
            }
        }
    }
    Ok(())
}

/// Steps whose last frame `input` needs (1-based, without duplicates).
pub fn frames_needed(input: &Value) -> Vec<usize> {
    let mut refs = Vec::new();
    walk_refs(input, &mut refs);
    let mut out = Vec::new();
    for r in refs.into_iter().flatten() {
        if let Ref::LastFrame(n) = r
            && !out.contains(&n)
        {
            out.push(n);
        }
    }
    out
}

/// `input` with step placeholders replaced by asset ids (`edit`) or `{{asset:<id>}}` (generations).
pub fn fill(input: &Value, states: &[StepState], edit: bool) -> Result<Value, String> {
    let wrap = |id: &str| {
        Value::String(if edit {
            id.to_owned()
        } else {
            format!("{{{{asset:{id}}}}}")
        })
    };
    let outputs = |n: usize| -> Result<&StepState, String> {
        let s = states
            .get(n - 1)
            .filter(|s| s.state == "done" && !s.asset_ids.is_empty())
            .ok_or_else(|| format!("step {n} has no result yet"))?;
        Ok(s)
    };
    let one = |r: Ref| -> Result<Vec<Value>, String> {
        Ok(match r {
            Ref::First(n) => vec![wrap(&outputs(n)?.asset_ids[0])],
            Ref::All(n) => outputs(n)?.asset_ids.iter().map(|id| wrap(id)).collect(),
            Ref::LastFrame(n) => {
                let id = outputs(n)?
                    .frame_id
                    .clone()
                    .ok_or_else(|| format!("the last frame of step {n} was not extracted"))?;
                vec![wrap(&id)]
            }
        })
    };
    Ok(match input {
        Value::String(s) => match parse(s) {
            Some(r) => {
                let r = r?;
                let all = matches!(r, Ref::All(_));
                let vals = one(r)?;
                if all {
                    Value::Array(vals)
                } else {
                    vals.into_iter().next().unwrap_or(Value::Null)
                }
            }
            None => input.clone(),
        },
        Value::Array(l) => {
            let mut out = Vec::new();
            for x in l {
                match x.as_str().and_then(parse) {
                    Some(r) => out.extend(one(r?)?),
                    None => out.push(fill(x, states, edit)?),
                }
            }
            Value::Array(out)
        }
        Value::Object(m) => {
            let mut out = Map::new();
            for (k, v) in m {
                out.insert(k.clone(), fill(v, states, edit)?);
            }
            Value::Object(out)
        }
        _ => input.clone(),
    })
}

/// Threads of a generation step: each `{{asset:…}}` with the role its field has in the step.
pub fn threads_for(filled: &Value, roles: &Map<String, Value>) -> Vec<db::Thread> {
    let mut out: Vec<db::Thread> = Vec::new();
    for (id, field) in library::placeholders(filled) {
        let role = roles.get(&field).and_then(Value::as_str);
        if let Some(t) = out.iter_mut().find(|t| t.source_asset_id == id) {
            // A field with its own role (start frame) wins over a plain reference elsewhere.
            if let Some(r) = role
                && t.role == "reference"
            {
                t.role = r.to_owned();
                t.slot_field = Some(field);
            }
            continue;
        }
        out.push(db::Thread {
            source_asset_id: id,
            role: role.unwrap_or("reference").to_owned(),
            slot_field: Some(field),
        });
    }
    out
}

/// Before a resume: failed and cancelled steps start over; an interrupted running step keeps its job,
/// which is awaited instead of submitted again.
pub fn resume_states(states: &mut [StepState]) {
    for s in states {
        if s.state == "failed" || s.state == "cancelled" {
            *s = StepState::pending();
        }
    }
}

/// First step that is not done.
pub fn next_step(states: &[StepState]) -> Option<usize> {
    states.iter().position(|s| s.state != "done")
}

/// A finished router job's cost: the provider's USD cost, else Ecru's estimate.
pub fn job_cost(job: &Value) -> Option<f64> {
    if job["cost_unit"] == "USD"
        && let Some(c) = job["cost"].as_f64()
    {
        return Some(c);
    }
    job["estimate_usd"].as_f64()
}

static RUNNING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);
static CANCELLED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

fn cancelled(id: &str) -> bool {
    CANCELLED.lock().unwrap().contains(id)
}

fn row_run(r: &rusqlite::Row) -> rusqlite::Result<Run> {
    let json_col = |i: usize| -> rusqlite::Result<String> { r.get(i) };
    Ok(Run {
        id: r.get(0)?,
        chain_id: r.get(1)?,
        name: r.get(2)?,
        project: r.get(3)?,
        state: r.get(4)?,
        steps: serde_json::from_str(&json_col(5)?).unwrap_or_default(),
        states: serde_json::from_str(&json_col(6)?).unwrap_or_default(),
        created_at: r.get(7)?,
    })
}

const RUN_COLS: &str = "id, chain_id, name, project, state, steps, states, created_at";

pub(crate) fn load_run(conn: &rusqlite::Connection, id: &str) -> Result<Run, String> {
    conn.query_row(
        &format!("SELECT {RUN_COLS} FROM chain_runs WHERE id = ?1"),
        [id],
        row_run,
    )
    .map_err(|_| format!("no chain run `{id}`"))
}

fn save_run(conn: &rusqlite::Connection, run: &Run) -> Result<(), String> {
    conn.execute(
        "INSERT INTO chain_runs (id, chain_id, name, project, state, steps, states) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT (id) DO UPDATE SET state = excluded.state, states = excluded.states,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
        (
            &run.id,
            &run.chain_id,
            &run.name,
            &run.project,
            &run.state,
            serde_json::to_string(&run.steps).unwrap_or_default(),
            serde_json::to_string(&run.states).unwrap_or_default(),
        ),
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

type BoxFut<'a, T> = std::pin::Pin<Box<dyn std::future::Future<Output = T> + Send + 'a>>;

/// What the chain runner needs from the outside: the app (core: preflight, budgets, submit with a
/// watcher, events, app.db) or, in tests, a bare router (`RouterEngine`).
pub trait Engine: Send + Sync {
    /// Preflight and submit one generation; returns the router job id.
    fn submit(&self, req: JobRequest) -> BoxFut<'_, Result<String, String>>;
    /// `GET /v1/jobs/{id}?wait_secs=`.
    fn job(&self, id: &str) -> BoxFut<'_, Result<Value, String>>;
    fn cancel(&self, id: &str) -> BoxFut<'_, ()>;
    /// A media tool; returns the new asset id and the local job id.
    fn edit(
        &self,
        op: &str,
        params: Map<String, Value>,
        project: Option<String>,
    ) -> BoxFut<'_, Result<(String, Option<String>), String>>;
    /// The run changed (saved and sent to the UI by the app).
    fn publish(&self, run: &Run);
    /// Called after each finished step; an error stops the run (tests: cost guard).
    fn after_step(&self, _run: &Run, _i: usize) -> Result<(), String> {
        Ok(())
    }
    fn cancelled(&self, run_id: &str) -> bool {
        cancelled(run_id)
    }
}

/// The app and the run's activity entry (its steps' preflight, submit and job steps go there).
struct AppEngine(AppHandle, Option<String>);

impl Engine for AppEngine {
    fn submit(&self, req: JobRequest) -> BoxFut<'_, Result<String, String>> {
        let req = JobRequest {
            activity_id: self.1.clone(),
            ..req
        };
        Box::pin(async move {
            let core = self.0.state::<Core>();
            let pf = jobs::preflight(&core, req.clone()).await?;
            if !pf.ready {
                return Err(pf.problems.join(" · "));
            }
            let job = jobs::submit(&self.0, req).await?;
            Ok(job["id"].as_str().ok_or("router:no job id")?.to_owned())
        })
    }
    fn job(&self, id: &str) -> BoxFut<'_, Result<Value, String>> {
        let path = format!("/v1/jobs/{}?wait_secs=10", library::encode(id));
        Box::pin(
            async move { router(&self.0.state::<Core>(), reqwest::Method::GET, &path, None).await },
        )
    }
    fn cancel(&self, id: &str) -> BoxFut<'_, ()> {
        let path = format!("/v1/jobs/{}/cancel", library::encode(id));
        Box::pin(async move {
            let _ = router(&self.0.state::<Core>(), reqwest::Method::POST, &path, None).await;
        })
    }
    fn edit(
        &self,
        op: &str,
        params: Map<String, Value>,
        project: Option<String>,
    ) -> BoxFut<'_, Result<(String, Option<String>), String>> {
        let op = op.to_owned();
        Box::pin(async move {
            let core = self.0.state::<Core>();
            if op == crate::local_edit::OP {
                let host = crate::mcp::Host::App(self.0.clone());
                let shared = self.0.state::<crate::mcp::Mcp>().shared.clone();
                let id = crate::local_edit::run(
                    &host,
                    &shared,
                    params.get("source").and_then(Value::as_str).unwrap_or(""),
                    params.get("ops").unwrap_or(&Value::Null),
                    project.as_deref(),
                    "Local edit",
                    params.get("revision_of").and_then(Value::as_str),
                )
                .await?;
                return Ok((id, None));
            }
            if op == crate::editor_step::OP {
                let host = crate::mcp::Host::App(self.0.clone());
                let shared = self.0.state::<crate::mcp::Mcp>().shared.clone();
                let id = crate::editor_step::run(
                    &host,
                    &shared,
                    params.get("source").and_then(Value::as_str).unwrap_or(""),
                    params.get("ops").unwrap_or(&Value::Null),
                    project.as_deref(),
                    "Editor",
                )
                .await?;
                return Ok((id, None));
            }
            if op == crate::upscale_local::OP {
                let id = params.get("asset_id").and_then(Value::as_str).unwrap_or("");
                let height = params
                    .get("height")
                    .and_then(Value::as_u64)
                    .and_then(|h| u32::try_from(h).ok())
                    .ok_or("local upscale needs a target `height`")?;
                let item =
                    crate::upscale_local::run(&self.0, id, height, project.as_deref()).await?;
                return Ok((item.id, None));
            }
            if op == crate::character_step::OP {
                let host = crate::mcp::Host::App(self.0.clone());
                let shared = self.0.state::<crate::mcp::Mcp>().shared.clone();
                crate::character_step::run(&host, &shared, &params).await?;
                // A character makes no asset; the step ends without a result.
                return Ok((String::new(), None));
            }
            if op == crate::templates::TEMPLATE_STEP || op == crate::templates::BRAND_STEP {
                crate::chat::apply_data_step(&core, &params)?;
                let _ = self.0.emit("templates-changed", ());
                return Ok((String::new(), None));
            }
            let item = if op == VECTORIZE {
                let trace = crate::svg::Trace {
                    preset: params
                        .get("preset")
                        .and_then(Value::as_str)
                        .unwrap_or("logo")
                        .to_owned(),
                    colors: params
                        .get("colors")
                        .and_then(Value::as_u64)
                        .map(|c| c as usize),
                    speckle: None,
                    mode: None,
                };
                let id = params
                    .get("asset_id")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                crate::svg::vectorize_asset(&core, id, trace, project.as_deref()).await?
            } else {
                tools::run_edit(&core, &op, &params, project.as_deref()).await?
            };
            let job = item
                .job
                .as_ref()
                .and_then(|j| j["id"].as_str())
                .map(str::to_owned);
            Ok((item.id, job))
        })
    }
    fn publish(&self, run: &Run) {
        let core = self.0.state::<Core>();
        if let Err(e) = save_run(&core.db.lock().unwrap(), run) {
            log::warn!("chain run {}: {e}", run.id);
        }
        let _ = self.0.emit("chain-event", run);
        crate::activity::on_chain(&core, self.1.as_deref(), run);
    }
}

/// The router alone (tests, real runs from `cargo test`): router preflight and submit, media tools,
/// no budgets, app.db or events.
#[cfg(test)]
pub struct RouterEngine {
    pub http: reqwest::Client,
    pub base: String,
}

#[cfg(test)]
impl Engine for RouterEngine {
    fn submit(&self, req: JobRequest) -> BoxFut<'_, Result<String, String>> {
        Box::pin(async move {
            let body = jobs::router_body(&req, false);
            if !jobs::skip_preflight(&req.provider, &req.model) {
                let pf = jobs::router_at(
                    &self.http,
                    &self.base,
                    reqwest::Method::POST,
                    "/v1/jobs/preflight",
                    Some(&body),
                )
                .await?;
                if pf["ready"] != true {
                    return Err(format!("preflight: {}", pf["checks"]));
                }
            }
            let job = jobs::router_at(
                &self.http,
                &self.base,
                reqwest::Method::POST,
                "/v1/jobs",
                Some(&body),
            )
            .await?;
            Ok(job["id"].as_str().ok_or("router:no job id")?.to_owned())
        })
    }
    fn job(&self, id: &str) -> BoxFut<'_, Result<Value, String>> {
        let path = format!("/v1/jobs/{}?wait_secs=10", library::encode(id));
        Box::pin(async move {
            jobs::router_at(&self.http, &self.base, reqwest::Method::GET, &path, None).await
        })
    }
    fn cancel(&self, id: &str) -> BoxFut<'_, ()> {
        let path = format!("/v1/jobs/{}/cancel", library::encode(id));
        Box::pin(async move {
            let _ =
                jobs::router_at(&self.http, &self.base, reqwest::Method::POST, &path, None).await;
        })
    }
    fn edit(
        &self,
        op: &str,
        params: Map<String, Value>,
        project: Option<String>,
    ) -> BoxFut<'_, Result<(String, Option<String>), String>> {
        let op = op.to_owned();
        Box::pin(async move {
            let body = tools::media_body(&op, &params, project.as_deref())?;
            let e = jobs::router_at(
                &self.http,
                &self.base,
                reqwest::Method::POST,
                &format!("/v1/media/{op}"),
                Some(&body),
            )
            .await?;
            let id = e["asset"]["id"]
                .as_str()
                .ok_or("router:no asset in the answer")?
                .to_owned();
            Ok((id, e["job_id"].as_str().map(str::to_owned)))
        })
    }
    fn publish(&self, _run: &Run) {}
}

/// Long-polls a job until it is done or failed; cancels it at the router when the run is cancelled.
async fn await_job(engine: &impl Engine, run_id: &str, job_id: &str) -> Result<Value, String> {
    loop {
        if engine.cancelled(run_id) {
            engine.cancel(job_id).await;
            return Err("cancelled".into());
        }
        match engine.job(job_id).await {
            Ok(job) => match jobs::Phase::of(&job) {
                jobs::Phase::Done => return Ok(job),
                jobs::Phase::Failed => {
                    return Err(job["error"].as_str().unwrap_or("the job failed").to_owned());
                }
                _ => {}
            },
            Err(e) if e.contains("HTTP 404") => {
                return Err("the job is gone from the router".into());
            }
            Err(e) => {
                log::warn!("chain {run_id}: {e}");
                tokio::time::sleep(Duration::from_secs(3)).await;
            }
        }
    }
}

async fn run_step(engine: &impl Engine, run: &mut Run, i: usize) -> Result<(), String> {
    let step = run.steps[i].clone();
    let input = Value::Object(step.input.clone());
    for n in frames_needed(&input) {
        if run.states[n - 1].frame_id.is_some() {
            continue;
        }
        let video = run.states[n - 1]
            .asset_ids
            .first()
            .cloned()
            .ok_or_else(|| format!("step {n} has no result yet"))?;
        let params = json!({ "asset_id": video, "at": "last" });
        let (frame, _) = engine
            .edit(
                "extract_frame",
                params.as_object().cloned().unwrap_or_default(),
                run.project.clone(),
            )
            .await?;
        run.states[n - 1].frame_id = Some(frame);
        engine.publish(run);
    }
    if step.kind == "edit" {
        let op = step.op.clone().unwrap_or_default();
        let params = fill(&input, &run.states, true)?;
        let (asset, job) = engine
            .edit(
                &op,
                params
                    .as_object()
                    .cloned()
                    .ok_or("tool parameters must be an object")?,
                run.project.clone(),
            )
            .await?;
        let s = &mut run.states[i];
        s.job_id = job;
        s.asset_ids = if asset.is_empty() {
            Vec::new()
        } else {
            vec![asset]
        };
        s.cost_usd = Some(0.0);
        return Ok(());
    }
    let job_id = match run.states[i].job_id.clone() {
        // Interrupted while running: wait for the job that is already there.
        Some(id) => id,
        None => {
            let filled = fill(&input, &run.states, false)?;
            let req = JobRequest {
                provider: step.provider.clone().unwrap_or_default(),
                model: step.model.clone().unwrap_or_default(),
                threads: threads_for(&filled, &step.roles),
                input: filled.as_object().cloned().unwrap_or_default(),
                estimated_cost_usd: step.estimated_cost_usd,
                project: run.project.clone(),
                loras: Vec::new(),
                activity_id: None,
            };
            let id = engine.submit(req).await?;
            run.states[i].job_id = Some(id.clone());
            engine.publish(run);
            id
        }
    };
    let job = await_job(engine, &run.id, &job_id).await?;
    let s = &mut run.states[i];
    s.asset_ids = job["assets"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|a| a["id"].as_str().map(str::to_owned))
        .collect();
    s.cost_usd = job_cost(&job);
    if s.asset_ids.is_empty() {
        return Err("the job finished without a result".into());
    }
    Ok(())
}

/// Runs the remaining steps in order; stops at the first failure, a cancel or an `after_step` error.
pub async fn drive(engine: &impl Engine, run: &mut Run) {
    run.state = "running".into();
    engine.publish(run);
    while let Some(i) = next_step(&run.states) {
        if engine.cancelled(&run.id) {
            run.states[i].state = "cancelled".into();
            run.state = "cancelled".into();
            break;
        }
        run.states[i].state = "running".into();
        run.states[i].error = None;
        engine.publish(run);
        let result = match run_step(engine, run, i).await {
            Ok(()) => {
                run.states[i].state = "done".into();
                engine.after_step(run, i)
            }
            Err(e) => Err(e),
        };
        if let Err(e) = result {
            let stopped = e == "cancelled" || engine.cancelled(&run.id);
            let s = &mut run.states[i];
            if s.state != "done" {
                s.state = if stopped { "cancelled" } else { "failed" }.into();
                if !stopped {
                    s.job_id = None;
                }
            }
            if !stopped {
                s.error = Some(e.trim_start_matches("router:").to_owned());
            }
            run.state = if stopped { "cancelled" } else { "failed" }.into();
            break;
        }
        engine.publish(run);
    }
    if next_step(&run.states).is_none() && run.state == "running" {
        run.state = "done".into();
    }
    engine.publish(run);
}

/// A new run of `steps`, all pending.
pub fn new_run(
    name: &str,
    chain_id: Option<String>,
    steps: Vec<Step>,
    project: Option<String>,
) -> Run {
    Run {
        id: uuid::Uuid::new_v4().to_string(),
        chain_id,
        name: name.to_owned(),
        project,
        state: "running".into(),
        states: vec![StepState::pending(); steps.len()],
        steps,
        created_at: String::new(),
    }
}

/// `existing`: the UI's activity entry for this run; otherwise one is begun (`source`).
fn spawn(app: AppHandle, mut run: Run, source: Source, existing: Option<String>) {
    if !RUNNING.lock().unwrap().insert(run.id.clone()) {
        return;
    }
    CANCELLED.lock().unwrap().remove(&run.id);
    let act = crate::activity::claim(
        &app.state::<Core>(),
        existing,
        crate::activity::New {
            kind: crate::activity::Kind::Chain,
            source,
            title: Some(run.name.clone()),
            project: run.project.clone(),
            count: Some(run.steps.len() as u32),
            request: serde_json::to_value(&run.steps).ok(),
            links: Some(crate::activity::Links {
                chain_run_id: Some(run.id.clone()),
                ..Default::default()
            }),
            ..Default::default()
        },
    );
    tauri::async_runtime::spawn(async move {
        let id = run.id.clone();
        drive(&AppEngine(app, act), &mut run).await;
        RUNNING.lock().unwrap().remove(&id);
        CANCELLED.lock().unwrap().remove(&id);
    });
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChainIn {
    id: Option<String>,
    name: String,
    steps: Vec<Step>,
}

#[tauri::command]
pub fn chains_list(app: AppHandle) -> Result<Vec<Chain>, String> {
    let core = app.state::<Core>();
    let conn = core.db.lock().unwrap();
    let mut stmt = conn
        .prepare("SELECT id, name, steps, updated_at FROM chains ORDER BY updated_at DESC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(Chain {
                id: r.get(0)?,
                name: r.get(1)?,
                steps: serde_json::from_str(&r.get::<_, String>(2)?).unwrap_or_default(),
                updated_at: r.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn chain_save(app: AppHandle, chain: ChainIn) -> Result<String, String> {
    check_steps(&chain.steps)?;
    let name = chain.name.trim();
    if name.is_empty() || name.len() > 80 {
        return Err("a chain name needs 1 to 80 characters".into());
    }
    let id = chain.id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let core = app.state::<Core>();
    core.db
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO chains (id, name, steps) VALUES (?1, ?2, ?3)
             ON CONFLICT (id) DO UPDATE SET name = excluded.name, steps = excluded.steps,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
            (
                &id,
                name,
                serde_json::to_string(&chain.steps).unwrap_or_default(),
            ),
        )
        .map_err(|e| e.to_string())?;
    Ok(id)
}

#[tauri::command]
pub fn chain_delete(app: AppHandle, id: String) -> Result<(), String> {
    let core = app.state::<Core>();
    core.db
        .lock()
        .unwrap()
        .execute("DELETE FROM chains WHERE id = ?1", [&id])
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Recent runs, newest first; a run marked running that no task drives was cut off by a restart.
#[tauri::command]
pub fn chain_runs(app: AppHandle) -> Result<Vec<Run>, String> {
    let core = app.state::<Core>();
    let conn = core.db.lock().unwrap();
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {RUN_COLS} FROM chain_runs ORDER BY created_at DESC LIMIT 50"
        ))
        .map_err(|e| e.to_string())?;
    let mut runs: Vec<Run> = stmt
        .query_map([], row_run)
        .map_err(|e| e.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    let running = RUNNING.lock().unwrap();
    for r in &mut runs {
        if r.state == "running" && !running.contains(&r.id) {
            r.state = "interrupted".into();
        }
    }
    Ok(runs)
}

/// Saves and starts a run of `steps` (the chat's multi-step plans, templates).
pub fn start(
    app: &AppHandle,
    name: &str,
    steps: Vec<Step>,
    project: Option<String>,
    source: Source,
) -> Result<Run, String> {
    check_steps(&steps)?;
    let run = new_run(name, None, steps, project);
    save_run(&app.state::<Core>().db.lock().unwrap(), &run)?;
    spawn(app.clone(), run.clone(), source, None);
    Ok(run)
}

pub fn is_running(id: &str) -> bool {
    RUNNING.lock().unwrap().contains(id)
}

/// Starts a saved chain (or the given steps) in a project.
#[tauri::command]
pub fn chain_start(
    app: AppHandle,
    chain: ChainIn,
    project: Option<String>,
    activity_id: Option<String>,
) -> Result<Run, String> {
    check_steps(&chain.steps)?;
    let run = new_run(&chain.name, chain.id, chain.steps, project);
    save_run(&app.state::<Core>().db.lock().unwrap(), &run)?;
    spawn(app, run.clone(), Source::Chain, activity_id);
    Ok(run)
}

#[tauri::command]
pub fn chain_cancel(id: String) {
    if RUNNING.lock().unwrap().contains(&id) {
        CANCELLED.lock().unwrap().insert(id);
    }
}

#[tauri::command]
pub fn chain_resume(
    app: AppHandle,
    id: String,
    activity_id: Option<String>,
) -> Result<Run, String> {
    let mut run = load_run(&app.state::<Core>().db.lock().unwrap(), &id)?;
    if RUNNING.lock().unwrap().contains(&id) {
        return Ok(run);
    }
    resume_states(&mut run.states);
    spawn(app, run.clone(), Source::Chain, activity_id);
    Ok(run)
}

#[tauri::command]
pub fn chain_run_delete(app: AppHandle, id: String) -> Result<(), String> {
    if RUNNING.lock().unwrap().contains(&id) {
        return Err("cancel the run first".into());
    }
    let core = app.state::<Core>();
    core.db
        .lock()
        .unwrap()
        .execute("DELETE FROM chain_runs WHERE id = ?1", [&id])
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step_gen(input: Value) -> Step {
        Step {
            label: "g".into(),
            kind: "generate".into(),
            provider: Some("mock".into()),
            model: Some("m".into()),
            op: None,
            input: input.as_object().cloned().unwrap(),
            estimated_cost_usd: Some(0.01),
            roles: Map::new(),
        }
    }

    fn done(ids: &[&str], frame: Option<&str>) -> StepState {
        StepState {
            state: "done".into(),
            asset_ids: ids.iter().map(|s| s.to_string()).collect(),
            frame_id: frame.map(str::to_owned),
            ..Default::default()
        }
    }

    #[test]
    fn checks_order_and_completeness() {
        let t2i = step_gen(json!({ "prompt": "a" }));
        let i2v = step_gen(json!({ "prompt": "b", "start_image": "{{step:1}}" }));
        let concat = Step {
            kind: "edit".into(),
            op: Some("concat".into()),
            provider: None,
            model: None,
            ..step_gen(json!({ "asset_ids": ["{{step:2}}", "{{step:3}}"] }))
        };
        let i2v2 = step_gen(json!({ "start_image": "{{step:2:last_frame}}" }));
        check_steps(&[t2i.clone(), i2v.clone(), i2v2, concat]).unwrap();
        assert!(check_steps(&[]).is_err());
        assert!(check_steps(&[i2v]).unwrap_err().contains("earlier"));
        let bad = Step {
            op: Some("rm".into()),
            kind: "edit".into(),
            ..t2i.clone()
        };
        assert!(check_steps(&[bad]).is_err());
        assert!(check_steps(&[step_gen(json!({ "x": "{{step:0}}" }))]).is_err());
        assert!(
            check_steps(&[t2i.clone(), step_gen(json!({ "x": "{{step:1:middle}}" }))]).is_err()
        );
    }

    #[test]
    fn fills_placeholders_for_jobs_and_tools() {
        let states = vec![
            done(&["img1"], None),
            done(&["vid1", "vid1b"], Some("frame1")),
        ];
        let input = json!({
            "prompt": "keep {{step:1}} as text",
            "start_image": "{{step:2:last_frame}}",
            "refs": ["{{step:1}}", "{{step:2:all}}", "x"],
            "nested": { "image": "{{step:1}}" },
            "all": "{{step:2:all}}"
        });
        let job = fill(&input, &states, false).unwrap();
        assert_eq!(
            job,
            json!({
                "prompt": "keep {{step:1}} as text",
                "start_image": "{{asset:frame1}}",
                "refs": ["{{asset:img1}}", "{{asset:vid1}}", "{{asset:vid1b}}", "x"],
                "nested": { "image": "{{asset:img1}}" },
                "all": ["{{asset:vid1}}", "{{asset:vid1b}}"]
            })
        );
        let tool = fill(
            &json!({ "asset_ids": ["{{step:2}}", "{{step:1}}"] }),
            &states,
            true,
        )
        .unwrap();
        assert_eq!(tool, json!({ "asset_ids": ["vid1", "img1"] }));
        assert_eq!(frames_needed(&input), vec![2]);

        let waiting = vec![done(&["img1"], None), StepState::pending()];
        assert!(
            fill(&json!({ "a": "{{step:2}}" }), &waiting, false)
                .unwrap_err()
                .contains("step 2")
        );
        assert!(fill(&json!({ "a": "{{step:1:last_frame}}" }), &waiting, false).is_err());
    }

    #[test]
    fn threads_carry_the_field_role() {
        let filled =
            json!({ "start_image": "{{asset:f1}}", "refs": ["{{asset:a}}", "{{asset:f1}}"] });
        let roles = json!({ "start_image": "first" })
            .as_object()
            .cloned()
            .unwrap();
        let t = threads_for(&filled, &roles);
        let got: Vec<(&str, &str)> = t
            .iter()
            .map(|t| (t.source_asset_id.as_str(), t.role.as_str()))
            .collect();
        assert!(got.contains(&("f1", "first")) && got.contains(&("a", "reference")));
        assert_eq!(got.len(), 2);
    }

    #[test]
    fn resume_restarts_failed_steps_and_keeps_done_ones() {
        let mut states = vec![
            done(&["a"], None),
            StepState {
                state: "failed".into(),
                error: Some("x".into()),
                job_id: Some("j".into()),
                ..Default::default()
            },
            StepState::pending(),
        ];
        assert_eq!(next_step(&states), Some(1));
        resume_states(&mut states);
        assert_eq!(states[1], StepState::pending());
        assert_eq!(states[0].asset_ids, ["a"]);
        let mut interrupted = vec![StepState {
            state: "running".into(),
            job_id: Some("j9".into()),
            ..Default::default()
        }];
        resume_states(&mut interrupted);
        assert_eq!(interrupted[0].job_id.as_deref(), Some("j9"));
        assert_eq!(next_step(&[done(&["a"], None)]), None);
        assert_eq!(
            job_cost(&json!({ "cost": 0.02, "cost_unit": "USD", "estimate_usd": 0.05 })),
            Some(0.02)
        );
        assert_eq!(
            job_cost(&json!({ "cost": 3, "cost_unit": "credits", "estimate_usd": 0.05 })),
            Some(0.05)
        );
    }
}
