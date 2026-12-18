//! Activity log (docs/activity.md): every user-triggered action as a persistent entry with steps, from
//! the first click on, so the UI shows what happens before a router job exists and why something
//! failed. Entries live in app.db (`activities`, `activity_steps`); every change goes out as
//! `activity-event` (the full `Activity`, at most 4 a second per entry, the final state always).
//!
//! Two kinds of lifecycle: an entry the UI begins for a generation is finished by its jobs (the
//! multi-job rules in `settle`); an entry a Rust caller owns (chain, training, a tool) is finished by
//! that caller, and job events only add their steps to it.

use std::{
    collections::{BTreeMap, HashMap},
    future::Future,
    sync::Mutex,
    time::{Duration, Instant},
};

use rusqlite::{Connection, OptionalExtension, types::Value as Sql};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Emitter, Manager};

use crate::{Core, db, jobs, keys, library};

pub const EVENT: &str = "activity-event";
pub const RETENTION_KEY: &str = "activity.retentionDays";
const RETENTION_DAYS: i64 = 30;
const MAX_ENTRIES: i64 = 5000;
pub const PRUNE_EVERY: Duration = Duration::from_secs(6 * 3600);
const THROTTLE: Duration = Duration::from_millis(250);
const TRACE_FAILED_CAP: usize = 256 * 1024;
const TRACE_DONE_CAP: usize = 64 * 1024;
const REQUEST_CAP: usize = 64 * 1024;
/// Longer strings that look like base64 (or are `data:` URIs) are replaced by their size.
const BASE64_MAX: usize = 2048;
const LIST_LIMIT: u32 = 200;
/// Steps before any router job exists; any other step means the work itself started.
const PREP_STEPS: [&str; 7] = [
    "budget",
    "preflight",
    "loraResolve",
    "loraUpload",
    "refsPrepare",
    "refsShrink",
    "submit",
];
const INTERRUPTED: &str = "Ecru was closed while this was running";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Generate,
    Chain,
    Upscale,
    MediaTool,
    Training,
    Import,
    Export,
    Dataset,
    AutoTag,
    Chat,
    Edit,
    #[default]
    Other,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Composer,
    Chat,
    Mcp,
    Chain,
    Tools,
    Library,
    Loras,
    Editor,
    Retry,
    #[default]
    System,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    #[default]
    Preparing,
    Queued,
    Running,
    Done,
    Failed,
    Cancelled,
}

impl State {
    pub fn terminal(self) -> bool {
        matches!(self, State::Done | State::Failed | State::Cancelled)
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StepState {
    #[default]
    Running,
    Done,
    Failed,
    Skipped,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Links {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub training_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chain_run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lora_id: Option<String>,
}

/// One step; `key` is an i18n key suffix in the UI, free text goes to `detail`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub key: String,
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    pub params: Map<String, Value>,
    pub state: StepState,
    #[serde(default)]
    pub started_at: i64,
    #[serde(default)]
    pub ended_at: Option<i64>,
    #[serde(default)]
    pub fraction: Option<f64>,
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub job_id: Option<String>,
}

impl Step {
    pub fn new(key: &str) -> Self {
        Step {
            key: key.into(),
            ..Default::default()
        }
    }
    pub fn with(mut self, params: Value) -> Self {
        if let Value::Object(m) = params {
            self.params = m;
        }
        self
    }
    pub fn done(mut self) -> Self {
        self.state = StepState::Done;
        self
    }
    pub fn skipped(mut self) -> Self {
        self.state = StepState::Skipped;
        self
    }
    pub fn failed(mut self, detail: &str) -> Self {
        self.state = StepState::Failed;
        self.detail = Some(detail.into());
        self
    }
    pub fn job(mut self, id: &str) -> Self {
        self.job_id = Some(id.into());
        self
    }
    pub fn fraction(mut self, f: Option<f64>) -> Self {
        self.fraction = f.map(|f| f.clamp(0.0, 1.0));
        self
    }
    pub fn detail(mut self, d: Option<&str>) -> Self {
        self.detail = d.map(str::to_owned);
        self
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    pub id: String,
    pub kind: Kind,
    pub source: Source,
    pub title: Option<String>,
    pub state: State,
    pub project: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub count: u32,
    pub job_ids: Vec<String>,
    pub outputs: Vec<String>,
    pub cost_usd: Option<f64>,
    pub cost_estimated: bool,
    pub error: Option<String>,
    pub error_step: Option<String>,
    pub links: Option<Links>,
    pub dismissed: bool,
    pub created_at: i64,
    pub updated_at: i64,
    pub finished_at: Option<i64>,
    pub steps: Vec<Step>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityDetail {
    #[serde(flatten)]
    pub activity: Activity,
    pub request: Option<Value>,
    pub trace: Option<Vec<Value>>,
}

/// Bookkeeping the UI does not see (column `meta`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Meta {
    /// Finished by the Rust caller that began it (chain, training, tools), never by its jobs.
    owned: bool,
    jobs: BTreeMap<String, JobMeta>,
    /// One message per failure before a job existed (preflight, budget, upload, router POST).
    failures: Vec<String>,
    /// The job whose debug trace is stored, and whether it failed.
    trace_job: Option<String>,
    trace_failed: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct JobMeta {
    state: State,
    error: Option<String>,
    outputs: usize,
    cost: Option<f64>,
    estimated: bool,
}

/// `activity_begin`; `links` and `owned` are set by Rust callers only.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct New {
    pub kind: Kind,
    pub source: Source,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub project: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub count: Option<u32>,
    #[serde(default)]
    pub request: Option<Value>,
    #[serde(skip)]
    pub links: Option<Links>,
}

/// Emits with a per-entry throttle; without an app (tests) nothing is emitted.
pub struct Hub {
    app: Option<AppHandle>,
    /// Entries begun before this are left over from an earlier run (startup recovery).
    started: i64,
    /// Last emit per entry and whether a delayed emit is pending.
    last: Mutex<HashMap<String, (Instant, bool)>>,
}

impl Hub {
    pub fn new(app: Option<AppHandle>) -> Self {
        Hub {
            app,
            started: now_ms(),
            last: Mutex::default(),
        }
    }
}

impl Default for Hub {
    fn default() -> Self {
        Hub::new(None)
    }
}

pub fn now_ms() -> i64 {
    crate::templates::now_ms()
}

/* Pure rules (unit-tested) */

/// Error text as the user reads it: no `router:`/`budget:` prefix, keys redacted.
fn clean(e: &str) -> String {
    let e = e
        .strip_prefix("router:")
        .or_else(|| e.strip_prefix("budget:"))
        .unwrap_or(e);
    keys::redact(e.trim())
}

/// Same key and job while running: updated in place. Otherwise appended, and the running steps of
/// the same job (or of none) without an explicit end are closed as done.
pub fn apply_step(a: &mut Activity, mut s: Step, now: i64) {
    let ended = s.state != StepState::Running;
    s.detail = s.detail.map(|d| keys::redact(&d));
    let key = s.key.clone();
    let open = a
        .steps
        .iter_mut()
        .rev()
        .find(|x| x.key == s.key && x.job_id == s.job_id && x.state == StepState::Running);
    match open {
        Some(cur) => {
            if !s.params.is_empty() {
                cur.params = s.params;
            }
            if s.fraction.is_some() {
                cur.fraction = s.fraction;
            }
            if s.detail.is_some() {
                cur.detail = s.detail;
            }
            cur.state = s.state;
            if ended {
                cur.ended_at = Some(now);
            }
        }
        None => {
            for x in a
                .steps
                .iter_mut()
                .filter(|x| x.state == StepState::Running && x.job_id == s.job_id)
            {
                x.state = StepState::Done;
                x.ended_at = Some(now);
            }
            s.started_at = now;
            s.ended_at = ended.then_some(now);
            a.steps.push(s);
        }
    }
    if a.state == State::Preparing && a.job_ids.is_empty() && !PREP_STEPS.contains(&key.as_str()) {
        a.state = State::Running;
    }
}

/// Like `apply_step`, but a running step of the same key with other params (the next chain step,
/// pod phase or LoRA) is closed first, so each gets its own row.
fn advance(a: &mut Activity, s: Step, now: i64) {
    if let Some(cur) = a
        .steps
        .iter_mut()
        .rev()
        .find(|x| x.key == s.key && x.job_id == s.job_id && x.state == StepState::Running)
        && cur.params != s.params
    {
        cur.state = StepState::Done;
        cur.ended_at = Some(now);
    }
    apply_step(a, s, now);
}

/// Ends the entry once. `failed` marks the failing step (the last running one, else a `failed` step
/// is added); `errorStep` defaults to the last failed step. Running steps end as done or skipped.
pub fn finish_in(
    a: &mut Activity,
    state: State,
    error: Option<&str>,
    error_step: Option<&str>,
    now: i64,
) -> bool {
    if a.state.terminal() || !state.terminal() {
        return false;
    }
    let error = error.map(clean).filter(|e| !e.is_empty());
    match state {
        State::Failed if !a.steps.iter().any(|s| s.state == StepState::Failed) => {
            match a.steps.iter().rposition(|s| s.state == StepState::Running) {
                Some(i) => {
                    let s = &mut a.steps[i];
                    s.state = StepState::Failed;
                    s.ended_at = Some(now);
                    if s.detail.is_none() {
                        s.detail = error.clone();
                    }
                }
                None => apply_step(
                    a,
                    Step::new(error_step.unwrap_or("failed"))
                        .failed(error.as_deref().unwrap_or("")),
                    now,
                ),
            }
        }
        State::Cancelled if a.steps.last().is_none_or(|s| s.key != "cancelled") => {
            for s in a.steps.iter_mut().filter(|s| s.state == StepState::Running) {
                s.state = StepState::Skipped;
                s.ended_at = Some(now);
            }
            apply_step(a, Step::new("cancelled").done(), now);
        }
        _ => {}
    }
    for s in a.steps.iter_mut().filter(|s| s.state == StepState::Running) {
        s.state = if state == State::Done {
            StepState::Done
        } else {
            StepState::Skipped
        };
        s.ended_at = Some(now);
    }
    a.error_step = error_step.map(str::to_owned).or_else(|| {
        a.steps
            .iter()
            .rev()
            .find(|s| s.state == StepState::Failed)
            .map(|s| s.key.clone())
    });
    a.state = state;
    a.error = error;
    a.finished_at = Some(now);
    true
}

/// State, cost and end of an entry its jobs drive. Expected are `count` jobs; after a failure before
/// a job existed no more submits come, so then only the jobs that exist plus the failures count.
/// Done once ≥ 1 job made output (`error` sums up the others), cancelled if all were, else failed.
pub fn settle(a: &mut Activity, m: &Meta, now: i64) {
    if m.owned || a.state.terminal() {
        return;
    }
    let jobs: Vec<&JobMeta> = a.job_ids.iter().filter_map(|id| m.jobs.get(id)).collect();
    let costs: Vec<(f64, bool)> = jobs
        .iter()
        .filter_map(|j| j.cost.map(|c| (c, j.estimated)))
        .collect();
    if !costs.is_empty() {
        a.cost_usd = Some(costs.iter().map(|c| c.0).sum());
        a.cost_estimated = costs.iter().any(|c| c.1);
    }
    let fails = m.failures.len();
    let expected = if fails > 0 {
        jobs.len() + fails
    } else {
        jobs.len().max(a.count as usize)
    };
    let ended = jobs.iter().filter(|j| j.state.terminal()).count();
    if expected == 0 || ended + fails < expected {
        let any = |s: State| jobs.iter().any(|j| j.state == s);
        a.state = if any(State::Running) {
            State::Running
        } else if any(State::Queued) {
            State::Queued
        } else if jobs.is_empty() {
            State::Preparing
        } else {
            State::Running
        };
        return;
    }
    let made = jobs
        .iter()
        .filter(|j| j.state == State::Done && j.outputs > 0)
        .count();
    let cancelled = jobs.iter().filter(|j| j.state == State::Cancelled).count();
    let mut errors = m.failures.clone();
    errors.extend(
        jobs.iter()
            .filter(|j| j.state == State::Failed || j.state == State::Done && j.outputs == 0)
            .map(|j| {
                j.error
                    .clone()
                    .unwrap_or_else(|| "the job finished without a result".into())
            }),
    );
    let state = if made > 0 {
        State::Done
    } else if cancelled == expected {
        State::Cancelled
    } else {
        State::Failed
    };
    let error = match errors.first() {
        None => None,
        Some(e) if expected == 1 => Some(e.clone()),
        Some(e) => Some(format!("{} of {expected} failed: {e}", errors.len())),
    };
    let first_failed = a
        .steps
        .iter()
        .find(|s| s.state == StepState::Failed)
        .map(|s| s.key.clone());
    finish_in(
        a,
        state,
        error.as_deref(),
        first_failed.as_deref().filter(|_| error.is_some()),
        now,
    );
}

/// A failure before the router job existed: the running step (or a new `key` step) fails; an entry
/// its jobs drive counts it and may end.
pub fn fail_prejob(a: &mut Activity, m: &mut Meta, key: &str, err: &str, now: i64) {
    if a.state.terminal() {
        return;
    }
    let detail = clean(err);
    match a
        .steps
        .iter()
        .rposition(|s| s.state == StepState::Running && s.job_id.is_none())
    {
        Some(i) => {
            let s = &mut a.steps[i];
            s.state = StepState::Failed;
            s.ended_at = Some(now);
            s.detail = Some(detail.clone());
        }
        None => apply_step(a, Step::new(key).failed(&detail), now),
    }
    if !m.owned {
        m.failures.push(detail);
        settle(a, m, now);
    }
}

/// A router job of this entry exists (answer of `POST /v1/jobs`): the running `submit` step ends.
pub fn link(a: &mut Activity, m: &mut Meta, job: &Value, estimate: Option<f64>, now: i64) {
    let Some(id) = job["id"].as_str() else {
        return;
    };
    if !a.job_ids.iter().any(|j| j == id) {
        a.job_ids.push(id.to_owned());
    }
    if let Some(s) = a
        .steps
        .iter_mut()
        .rev()
        .find(|s| s.key == "submit" && s.job_id.is_none() && s.state == StepState::Running)
    {
        s.state = StepState::Done;
        s.ended_at = Some(now);
        s.job_id = Some(id.to_owned());
    }
    m.jobs.entry(id.to_owned()).or_insert(JobMeta {
        state: if jobs::Phase::of(job) == jobs::Phase::Waiting {
            State::Queued
        } else {
            State::Running
        },
        cost: estimate.or(job["estimate_usd"].as_f64()),
        estimated: true,
        ..Default::default()
    });
    if m.owned && a.state == State::Preparing {
        a.state = State::Running;
    }
    settle(a, m, now);
}

/// One watcher observation of a router job (with `progressInfo` when the core read progress).
pub fn job_event(a: &mut Activity, m: &mut Meta, job_id: &str, job: &Value, now: i64) {
    if !a.job_ids.iter().any(|j| j == job_id) {
        a.job_ids.push(job_id.to_owned());
    }
    let jm = m.jobs.entry(job_id.to_owned()).or_insert(JobMeta {
        cost: job["estimate_usd"].as_f64(),
        estimated: true,
        ..Default::default()
    });
    let info = &job["progressInfo"];
    let scoped = |key: &str| Step::new(key).job(job_id);
    let status = job["progress"].as_str();
    let step = match jobs::Phase::of(job) {
        jobs::Phase::Waiting => {
            jm.state = State::Queued;
            Some(scoped("queued").detail(status))
        }
        jobs::Phase::Running => match info["queue"].as_u64().filter(|q| *q > 0) {
            Some(q) => {
                jm.state = State::Queued;
                Some(scoped("queued").with(json!({ "position": q })))
            }
            None => {
                jm.state = State::Running;
                let fraction = info["fraction"]
                    .as_f64()
                    .or(job["progress"].as_f64().filter(|p| (0.0..=1.0).contains(p)));
                let counted = info["step"].is_number() && info["total"].is_number();
                if fraction.is_some() || counted {
                    let params = if counted {
                        json!({ "step": info["step"], "total": info["total"] })
                    } else {
                        Value::Null
                    };
                    Some(scoped("progress").with(params).fraction(fraction))
                } else {
                    let busy = a.steps.iter().any(|s| {
                        s.job_id.as_deref() == Some(job_id)
                            && s.state == StepState::Running
                            && (s.key == "running" || s.key == "progress")
                    });
                    (!busy).then(|| scoped("running").detail(status))
                }
            }
        },
        jobs::Phase::Done => {
            let ids: Vec<String> = job["assets"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|x| x["id"].as_str().map(str::to_owned))
                .collect();
            jm.state = State::Done;
            jm.outputs = ids.len();
            if let Some(e) = crate::spend::of_job(job) {
                jm.cost = Some(e.usd);
                jm.estimated = e.estimated;
            }
            for id in &ids {
                if !a.outputs.contains(id) {
                    a.outputs.push(id.clone());
                }
            }
            Some(scoped("saved").with(json!({ "n": ids.len() })).done())
        }
        jobs::Phase::Failed => {
            let e = clean(job["error"].as_str().unwrap_or("the job failed"));
            jm.state = State::Failed;
            jm.error = Some(e.clone());
            jm.cost = Some(crate::spend::of_job(job).map_or(0.0, |e| e.usd));
            jm.estimated = false;
            Some(scoped("failed").failed(&e))
        }
        jobs::Phase::Cancelled => {
            jm.state = State::Cancelled;
            jm.cost = Some(0.0);
            jm.estimated = false;
            Some(scoped("cancelled").done())
        }
    };
    if let Some(s) = step {
        apply_step(a, s, now);
    }
    settle(a, m, now);
}

/// A training row (`training-event`) as steps; phases from `request.progress`.
pub fn training_event(a: &mut Activity, t: &db::Training, now: i64) {
    let p = &t.request["progress"];
    let links = a.links.get_or_insert_with(Links::default);
    links.training_id = Some(t.id.clone());
    if let Some(l) = &t.lora_id {
        links.lora_id = Some(l.clone());
    }
    if let Some(e) = t.estimate_usd {
        a.cost_usd = Some(e);
        a.cost_estimated = true;
    }
    let fraction = p["fraction"].as_f64();
    let step = match (t.state.as_str(), p["phase"].as_str()) {
        ("succeeded", _) => {
            apply_step(a, Step::new("saved").with(json!({ "n": 1 })).done(), now);
            finish_in(a, State::Done, None, None, now);
            return;
        }
        ("failed", _) => {
            finish_in(a, State::Failed, t.error.as_deref(), None, now);
            return;
        }
        ("cancelled", _) => {
            finish_in(a, State::Cancelled, None, None, now);
            return;
        }
        ("downloading", _) => Step::new("download"),
        ("uploading", None) if t.request["pod"].is_object() => {
            Step::new("podPhase").with(json!({ "phase": "pod" }))
        }
        (_, Some("upload")) | ("uploading", None) => Step::new("upload").fraction(fraction),
        (_, Some(phase)) => Step::new("podPhase")
            .with(json!({ "phase": phase }))
            .fraction(fraction),
        (_, None) if p["step"].is_number() => {
            let (step, total) = (p["step"].as_f64(), p["total"].as_f64());
            Step::new("trainStep")
                .with(json!({ "step": p["step"], "total": p["total"] }))
                .fraction(
                    step.zip(total)
                        .filter(|(_, t)| *t > 0.0)
                        .map(|(s, t)| s / t),
                )
        }
        (_, None) if p["queue"].is_number() || t.state == "queued" => {
            Step::new("queued").with(json!({ "position": p["queue"].as_u64().unwrap_or(0) }))
        }
        _ => Step::new("running"),
    };
    // Pod phases get a row each; upload, queue and train steps update in place.
    if step.key == "podPhase" {
        advance(a, step, now);
    } else {
        apply_step(a, step, now);
    }
    a.state = if t.state == "queued" {
        State::Queued
    } else {
        State::Running
    };
}

/// A chain run (`chain-event`) as steps: one `chainStep` per started step; the end of the run ends
/// the entry with its outputs and cost.
pub fn chain_event(a: &mut Activity, run: &crate::chains::Run, now: i64) {
    let total = run.steps.len();
    if let Some(i) = run.states.iter().position(|s| s.state == "running")
        && !a
            .steps
            .iter()
            .any(|s| s.key == "chainStep" && s.params.get("n") == Some(&json!(i + 1)))
    {
        advance(
            a,
            Step::new("chainStep")
                .with(json!({ "n": i + 1, "total": total, "name": run.steps[i].label })),
            now,
        );
    }
    let state = match run.state.as_str() {
        "done" => State::Done,
        "failed" => State::Failed,
        "cancelled" => State::Cancelled,
        _ => return,
    };
    for id in run.states.iter().flat_map(|s| &s.asset_ids) {
        if !a.outputs.contains(id) {
            a.outputs.push(id.clone());
        }
    }
    a.cost_usd = Some(run.states.iter().filter_map(|s| s.cost_usd).sum());
    a.cost_estimated = false;
    let error = run.states.iter().find_map(|s| s.error.clone());
    finish_in(a, state, error.as_deref(), None, now);
}

/* Redaction */

fn secret_field(k: &str) -> bool {
    let k = k.to_ascii_lowercase().replace('-', "_");
    matches!(
        k.as_str(),
        "authorization"
            | "proxy_authorization"
            | "cookie"
            | "set_cookie"
            | "key"
            | "token"
            | "password"
            | "secret"
    ) || ["api_key", "apikey", "_token", "_secret", "password"]
        .iter()
        .any(|s| k.ends_with(s))
}

fn looks_base64(s: &str) -> bool {
    s.starts_with("data:")
        || s.bytes()
            .take(4096)
            .all(|b| b.is_ascii_alphanumeric() || b"+/=_-\r\n".contains(&b))
}

fn scrub_str(s: &str, max: usize) -> String {
    let s = keys::redact(s);
    let lower = s.get(..7).unwrap_or("").to_ascii_lowercase();
    if lower.starts_with("bearer ") || lower.starts_with("basic ") {
        return "[REDACTED]".into();
    }
    if s.len() > BASE64_MAX && looks_base64(&s) {
        return format!("[{} bytes of base64]", s.len());
    }
    if s.len() > max {
        let mut cut = max;
        while !s.is_char_boundary(cut) {
            cut -= 1;
        }
        return format!("{}… [{} bytes]", &s[..cut], s.len());
    }
    s
}

/// Secret fields and stored keys redacted, base64 over 2 KB dropped, strings cut at `max` bytes.
pub fn scrub(v: &Value, max: usize) -> Value {
    match v {
        Value::String(s) => Value::String(scrub_str(s, max)),
        Value::Array(l) => Value::Array(l.iter().map(|x| scrub(x, max)).collect()),
        Value::Object(o) => Value::Object(
            o.iter()
                .map(|(k, x)| {
                    let x = if secret_field(k) && !x.is_null() && !x.is_object() {
                        json!("[REDACTED]")
                    } else {
                        scrub(x, max)
                    };
                    (k.clone(), x)
                })
                .collect(),
        ),
        _ => v.clone(),
    }
}

fn size(v: &impl Serialize) -> usize {
    serde_json::to_vec(v).map_or(0, |b| b.len())
}

/// A redacted trace of at most `cap` bytes: shorter strings first, then the first step and as many
/// of the last ones as fit.
pub fn cap_trace(trace: &[Value], cap: usize) -> Vec<Value> {
    for max in [16 * 1024, 2048] {
        let steps: Vec<Value> = trace.iter().map(|s| scrub(s, max)).collect();
        if size(&steps) <= cap {
            return steps;
        }
    }
    let steps: Vec<Value> = trace.iter().map(|s| scrub(s, 256)).collect();
    let Some((first, rest)) = steps.split_first() else {
        return steps;
    };
    let mut budget = cap.saturating_sub(size(first) + 64);
    let mut tail = Vec::new();
    for s in rest.iter().rev() {
        let n = size(s);
        if n > budget {
            break;
        }
        budget -= n;
        tail.push(s.clone());
    }
    let omitted = rest.len() - tail.len();
    let mut out = vec![first.clone()];
    if omitted > 0 {
        out.push(json!({ "omitted": omitted }));
    }
    out.extend(tail.into_iter().rev());
    out
}

fn scrub_request(v: &Value) -> Value {
    let r = scrub(v, 2048);
    if size(&r) > REQUEST_CAP {
        json!({ "omitted": format!("request of {} bytes", size(&r)) })
    } else {
        r
    }
}

/* app.db */

const COLS: &str = "id, kind, source, title, state, project, provider, model, count, job_ids, outputs, cost_usd, cost_estimated, error, error_step, links, dismissed, created_at, updated_at, finished_at, meta";

fn enc<T: Serialize>(v: &T) -> String {
    match serde_json::to_value(v) {
        Ok(Value::String(s)) => s,
        Ok(v) => v.to_string(),
        Err(_) => String::new(),
    }
}

fn dec<T: DeserializeOwned>(s: &str) -> rusqlite::Result<T> {
    serde_json::from_value(Value::String(s.to_owned()))
        .or_else(|_| serde_json::from_str(s))
        .map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
        })
}

fn row(r: &rusqlite::Row) -> rusqlite::Result<(Activity, Meta)> {
    let json = |i: usize| -> rusqlite::Result<Option<String>> { r.get(i) };
    let list = |i: usize| -> rusqlite::Result<Vec<String>> {
        Ok(json(i)?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default())
    };
    let a = Activity {
        id: r.get(0)?,
        kind: dec(&r.get::<_, String>(1)?)?,
        source: dec(&r.get::<_, String>(2)?)?,
        title: r.get(3)?,
        state: dec(&r.get::<_, String>(4)?)?,
        project: r.get(5)?,
        provider: r.get(6)?,
        model: r.get(7)?,
        count: r.get(8)?,
        job_ids: list(9)?,
        outputs: list(10)?,
        cost_usd: r.get(11)?,
        cost_estimated: r.get(12)?,
        error: r.get(13)?,
        error_step: r.get(14)?,
        links: json(15)?.and_then(|s| serde_json::from_str(&s).ok()),
        dismissed: r.get(16)?,
        created_at: r.get(17)?,
        updated_at: r.get(18)?,
        finished_at: r.get(19)?,
        steps: Vec::new(),
    };
    let meta = json(20)?
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    Ok((a, meta))
}

fn steps_of(conn: &Connection, id: &str) -> rusqlite::Result<Vec<Step>> {
    let mut stmt = conn.prepare_cached(
        "SELECT key, params, state, started_at, ended_at, fraction, detail, job_id
         FROM activity_steps WHERE activity_id = ?1 ORDER BY seq",
    )?;
    stmt.query_map([id], |r| {
        Ok(Step {
            key: r.get(0)?,
            params: r
                .get::<_, Option<String>>(1)?
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default(),
            state: dec(&r.get::<_, String>(2)?)?,
            started_at: r.get(3)?,
            ended_at: r.get(4)?,
            fraction: r.get(5)?,
            detail: r.get(6)?,
            job_id: r.get(7)?,
        })
    })?
    .collect()
}

pub fn load(conn: &Connection, id: &str) -> rusqlite::Result<Option<(Activity, Meta)>> {
    let found = conn
        .query_row(
            &format!("SELECT {COLS} FROM activities WHERE id = ?1"),
            [id],
            row,
        )
        .optional()?;
    let Some((mut a, m)) = found else {
        return Ok(None);
    };
    a.steps = steps_of(conn, id)?;
    Ok(Some((a, m)))
}

fn json_col<T: Serialize>(v: &T) -> String {
    serde_json::to_string(v).unwrap_or_default()
}

pub fn insert(
    conn: &Connection,
    a: &Activity,
    m: &Meta,
    request: Option<&Value>,
) -> rusqlite::Result<()> {
    conn.execute(
        &format!(
            "INSERT INTO activities ({COLS}, request) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)"
        ),
        rusqlite::params![
            a.id,
            enc(&a.kind),
            enc(&a.source),
            a.title,
            enc(&a.state),
            a.project,
            a.provider,
            a.model,
            a.count,
            json_col(&a.job_ids),
            json_col(&a.outputs),
            a.cost_usd,
            a.cost_estimated,
            a.error,
            a.error_step,
            a.links.as_ref().map(json_col),
            a.dismissed,
            a.created_at,
            a.updated_at,
            a.finished_at,
            json_col(m),
            request.map(|r| json_col(&scrub_request(r))),
        ],
    )?;
    save_steps(conn, &a.id, &a.steps)
}

fn save_steps(conn: &Connection, id: &str, steps: &[Step]) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM activity_steps WHERE activity_id = ?1", [id])?;
    let mut stmt = conn.prepare_cached(
        "INSERT INTO activity_steps (activity_id, seq, key, params, state, started_at, ended_at, fraction, detail, job_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
    )?;
    for (i, s) in steps.iter().enumerate() {
        stmt.execute(rusqlite::params![
            id,
            i as i64,
            s.key,
            (!s.params.is_empty()).then(|| json_col(&s.params)),
            enc(&s.state),
            s.started_at,
            s.ended_at,
            s.fraction,
            s.detail,
            s.job_id,
        ])?;
    }
    Ok(())
}

pub fn save(conn: &Connection, a: &Activity, m: &Meta) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE activities SET state = ?2, title = ?3, provider = ?4, model = ?5, count = ?6, job_ids = ?7,
           outputs = ?8, cost_usd = ?9, cost_estimated = ?10, error = ?11, error_step = ?12, links = ?13,
           dismissed = ?14, updated_at = ?15, finished_at = ?16, meta = ?17
         WHERE id = ?1",
        rusqlite::params![
            a.id,
            enc(&a.state),
            a.title,
            a.provider,
            a.model,
            a.count,
            json_col(&a.job_ids),
            json_col(&a.outputs),
            a.cost_usd,
            a.cost_estimated,
            a.error,
            a.error_step,
            a.links.as_ref().map(json_col),
            a.dismissed,
            a.updated_at,
            a.finished_at,
            json_col(m),
        ],
    )?;
    save_steps(conn, &a.id, &a.steps)
}

/// Loads, changes and stores one entry; `None` when it is unknown or nothing changed.
pub fn change(
    conn: &Connection,
    id: &str,
    f: impl FnOnce(&mut Activity, &mut Meta),
) -> rusqlite::Result<Option<Activity>> {
    let Some((mut a, mut m)) = load(conn, id)? else {
        return Ok(None);
    };
    let before = (a.clone(), m.clone());
    f(&mut a, &mut m);
    if a == before.0 && m == before.1 {
        return Ok(None);
    }
    a.updated_at = now_ms();
    save(conn, &a, &m)?;
    Ok(Some(a))
}

pub fn create(conn: &Connection, new: New, owned: bool, now: i64) -> rusqlite::Result<Activity> {
    let a = Activity {
        id: format!("act_{}", uuid::Uuid::new_v4().simple()),
        kind: new.kind,
        source: new.source,
        title: new.title,
        project: new.project,
        provider: new.provider,
        model: new.model,
        count: new.count.unwrap_or(1).max(1),
        links: new.links,
        created_at: now,
        updated_at: now,
        ..Default::default()
    };
    let m = Meta {
        owned,
        ..Default::default()
    };
    insert(conn, &a, &m, new.request.as_ref())?;
    Ok(a)
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Query {
    pub limit: Option<u32>,
    pub before: Option<i64>,
    pub state: Vec<State>,
    pub kind: Vec<Kind>,
    pub project: Option<String>,
    pub search: Option<String>,
    pub include_dismissed: bool,
}

/// Newest first.
pub fn list(conn: &Connection, q: &Query) -> rusqlite::Result<Vec<Activity>> {
    let mut sql = format!("SELECT {COLS} FROM activities WHERE 1 = 1");
    let mut args: Vec<Sql> = Vec::new();
    if !q.include_dismissed {
        sql += " AND dismissed = 0";
    }
    if let Some(b) = q.before {
        sql += " AND created_at < ?";
        args.push(Sql::Integer(b));
    }
    let mut any_of = |col: &str, vals: Vec<String>| {
        if !vals.is_empty() {
            sql += &format!(" AND {col} IN ({})", vec!["?"; vals.len()].join(", "));
            args.extend(vals.into_iter().map(Sql::Text));
        }
    };
    any_of("state", q.state.iter().map(enc).collect());
    any_of("kind", q.kind.iter().map(enc).collect());
    if let Some(p) = &q.project {
        sql += " AND project = ? COLLATE NOCASE";
        args.push(Sql::Text(p.clone()));
    }
    if let Some(s) = q.search.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let like = format!(
            "%{}%",
            s.replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        );
        sql += " AND (title LIKE ?1x OR model LIKE ?1x OR provider LIKE ?1x OR project LIKE ?1x OR error LIKE ?1x OR kind LIKE ?1x)"
            .replace("?1x", "? ESCAPE '\\'")
            .as_str();
        args.extend(std::iter::repeat_n(Sql::Text(like), 6));
    }
    sql += " ORDER BY created_at DESC, rowid DESC LIMIT ?";
    args.push(Sql::Integer(i64::from(
        q.limit.unwrap_or(LIST_LIMIT).min(5000),
    )));
    let mut stmt = conn.prepare(&sql)?;
    let rows: Vec<(Activity, Meta)> = stmt
        .query_map(rusqlite::params_from_iter(args), row)?
        .collect::<rusqlite::Result<_>>()?;
    rows.into_iter()
        .map(|(mut a, _)| {
            a.steps = steps_of(conn, &a.id)?;
            Ok(a)
        })
        .collect()
}

/// The newest entry a router job belongs to.
pub fn of_job_in(conn: &Connection, job_id: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT a.id FROM activities a, json_each(a.job_ids) j WHERE j.value = ?1
         ORDER BY a.created_at DESC LIMIT 1",
        [job_id],
        |r| r.get(0),
    )
    .optional()
}

fn of_training_in(conn: &Connection, training_id: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT id FROM activities WHERE json_extract(links, '$.trainingId') = ?1
         ORDER BY created_at DESC LIMIT 1",
        [training_id],
        |r| r.get(0),
    )
    .optional()
}

/// Entries not finished that were begun before `before` (an earlier run of the app).
pub fn open_before(conn: &Connection, before: i64) -> rusqlite::Result<Vec<(Activity, Meta)>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLS} FROM activities WHERE finished_at IS NULL AND created_at < ?1"
    ))?;
    let rows: Vec<(Activity, Meta)> = stmt
        .query_map([before], row)?
        .collect::<rusqlite::Result<_>>()?;
    rows.into_iter()
        .map(|(mut a, m)| {
            a.steps = steps_of(conn, &a.id)?;
            Ok((a, m))
        })
        .collect()
}

pub fn retention_days(settings: &BTreeMap<String, String>) -> i64 {
    settings
        .get(RETENTION_KEY)
        .and_then(|v| v.trim().parse::<i64>().ok())
        .filter(|d| *d >= 0)
        .unwrap_or(RETENTION_DAYS)
}

/// Removes finished entries older than `days` (0 keeps them) and all finished ones beyond the newest
/// 5000. Running entries are never pruned.
pub fn prune(conn: &Connection, days: i64, now: i64) -> rusqlite::Result<usize> {
    let mut n = 0;
    if days > 0 {
        n += conn.execute(
            "DELETE FROM activities WHERE finished_at IS NOT NULL AND finished_at < ?1",
            [now - days * 86_400_000],
        )?;
    }
    n += conn.execute(
        "DELETE FROM activities WHERE finished_at IS NOT NULL AND id IN
           (SELECT id FROM activities ORDER BY created_at DESC LIMIT -1 OFFSET ?1)",
        [MAX_ENTRIES],
    )?;
    Ok(n)
}

/* The API the core uses */

fn publish(core: &Core, a: &Activity) {
    let Some(app) = &core.activity.app else {
        return;
    };
    let now = Instant::now();
    let mut last = core.activity.last.lock().unwrap();
    if a.state.terminal() {
        last.remove(&a.id);
        let _ = app.emit(EVENT, a);
        return;
    }
    match last.get_mut(&a.id) {
        None => {
            last.insert(a.id.clone(), (now, false));
            let _ = app.emit(EVENT, a);
        }
        Some((_, true)) => {}
        Some((t, pending)) if now.duration_since(*t) >= THROTTLE => {
            *t = now;
            *pending = false;
            let _ = app.emit(EVENT, a);
        }
        Some((t, pending)) => {
            *pending = true;
            let wait = THROTTLE.saturating_sub(now.duration_since(*t));
            let (app, id) = (app.clone(), a.id.clone());
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(wait).await;
                let core = app.state::<Core>();
                let latest = load(&core.db.lock().unwrap(), &id).ok().flatten();
                if let Some(e) = core.activity.last.lock().unwrap().get_mut(&id) {
                    *e = (Instant::now(), false);
                }
                if let Some((a, _)) = latest {
                    let _ = app.emit(EVENT, a);
                }
            });
        }
    }
}

fn update(core: &Core, id: Option<&str>, f: impl FnOnce(&mut Activity, &mut Meta)) {
    let Some(id) = id else {
        return;
    };
    let changed = change(&core.db.lock().unwrap(), id, f);
    match changed {
        Ok(Some(a)) => publish(core, &a),
        Ok(None) => {}
        Err(e) => log::warn!("activity {id}: {e}"),
    }
}

/// Begins an entry its jobs finish (`activity_begin`, MCP, retry); `None` when app.db refuses.
pub fn begin(core: &Core, new: New) -> Option<String> {
    let made = create(&core.db.lock().unwrap(), new, false, now_ms());
    match made {
        Ok(a) => {
            publish(core, &a);
            Some(a.id)
        }
        Err(e) => {
            log::warn!("activity: {e}");
            None
        }
    }
}

/// An entry the caller finishes itself: `existing` (the UI's, taken over) or a new one.
pub fn claim(core: &Core, existing: Option<String>, new: New) -> Option<String> {
    if let Some(id) = existing {
        let links = new.links.clone();
        let found = change(&core.db.lock().unwrap(), &id, |a, m| {
            m.owned = true;
            if links.is_some() {
                a.links = links;
            }
        });
        match found {
            Ok(Some(a)) => {
                publish(core, &a);
                return Some(id);
            }
            Ok(None) if load(&core.db.lock().unwrap(), &id).ok().flatten().is_some() => {
                return Some(id);
            }
            _ => {}
        }
    }
    let made = create(&core.db.lock().unwrap(), new, true, now_ms());
    match made {
        Ok(a) => {
            publish(core, &a);
            Some(a.id)
        }
        Err(e) => {
            log::warn!("activity: {e}");
            None
        }
    }
}

pub fn step(core: &Core, id: Option<&str>, s: Step) {
    update(core, id, |a, _| {
        if !a.state.terminal() {
            apply_step(a, s, now_ms());
        }
    });
}

/// A step that ends a running one of the same key with other params (next LoRA, next reference).
pub fn next(core: &Core, id: Option<&str>, s: Step) {
    update(core, id, |a, _| {
        if !a.state.terminal() {
            advance(a, s, now_ms());
        }
    });
}

pub fn finish(
    core: &Core,
    id: Option<&str>,
    state: State,
    error: Option<&str>,
    outputs: &[String],
) {
    update(core, id, |a, _| {
        if a.state.terminal() {
            return;
        }
        for o in outputs {
            if !a.outputs.contains(o) {
                a.outputs.push(o.clone());
            }
        }
        finish_in(a, state, error, None, now_ms());
    });
}

pub fn fail_before_job(core: &Core, id: Option<&str>, key: &str, err: &str) {
    update(core, id, |a, m| fail_prejob(a, m, key, err, now_ms()));
}

pub fn link_job(core: &Core, id: Option<&str>, job: &Value, estimate: Option<f64>) {
    update(core, id, |a, m| link(a, m, job, estimate, now_ms()));
}

/// Submit `n` of `total` for an entry (1 of 1 without one).
pub fn next_submit(core: &Core, id: Option<&str>) -> (u32, u32) {
    let Some((a, _)) = id.and_then(|id| load(&core.db.lock().unwrap(), id).ok().flatten()) else {
        return (1, 1);
    };
    let n = a
        .steps
        .iter()
        .filter(|s| s.key == "submit" && s.state != StepState::Failed)
        .count() as u32
        + 1;
    (n, a.count.max(n))
}

pub fn of_job(core: &Core, job_id: &str) -> Option<String> {
    of_job_in(&core.db.lock().unwrap(), job_id).ok().flatten()
}

/// Watcher hook: one observation of a router job.
pub fn on_job(core: &Core, id: &str, job_id: &str, job: &Value) {
    update(core, Some(id), |a, m| {
        if !a.state.terminal() {
            job_event(a, m, job_id, job, now_ms());
        }
    });
}

/// The training emit hook (every `training-event`).
pub fn on_training(core: &Core, t: &db::Training) {
    let id = of_training_in(&core.db.lock().unwrap(), &t.id)
        .ok()
        .flatten();
    update(core, id.as_deref(), |a, _| {
        if !a.state.terminal() {
            training_event(a, t, now_ms());
        }
    });
}

/// A training just stored for `id` (links the run before its first event).
pub fn on_training_of(core: &Core, id: Option<&str>, t: &db::Training) {
    update(core, id, |a, _| {
        if !a.state.terminal() {
            training_event(a, t, now_ms());
        }
    });
}

/// The chain publish hook (every `chain-event`).
pub fn on_chain(core: &Core, id: Option<&str>, run: &crate::chains::Run) {
    update(core, id, |a, _| {
        if !a.state.terminal() {
            chain_event(a, run, now_ms());
        }
    });
}

/// Keeps the router's debug trace of a finished job: always the first failed one, else the first
/// done one (smaller cap).
pub async fn snapshot_trace(core: &Core, id: &str, job_id: &str, failed: bool) {
    let keep = load(&core.db.lock().unwrap(), id)
        .ok()
        .flatten()
        .is_some_and(|(_, m)| m.trace_job.is_none() || failed && !m.trace_failed);
    if !keep {
        return;
    }
    let path = format!("/v1/jobs/{}?debug=true", library::encode(job_id));
    let Ok(job) = jobs::router(core, reqwest::Method::GET, &path, None).await else {
        return;
    };
    let Some(trace) = job["trace"].as_array() else {
        return;
    };
    let cap = if failed {
        TRACE_FAILED_CAP
    } else {
        TRACE_DONE_CAP
    };
    let trace = cap_trace(trace, cap);
    let conn = core.db.lock().unwrap();
    let res = change(&conn, id, |_, m| {
        m.trace_job = Some(job_id.to_owned());
        m.trace_failed = failed;
    })
    .and_then(|_| {
        conn.execute(
            "UPDATE activities SET trace = ?2 WHERE id = ?1",
            (id, json_col(&trace)),
        )
    });
    if let Err(e) = res {
        log::warn!("activity {id}: trace: {e}");
    }
}

/// Runs a self-contained action as an entry: begins (or takes over `existing`), adds `first`, ends it
/// with the outcome. `outcome` names the end state and outputs of a success.
pub async fn track<T>(
    core: &Core,
    existing: Option<String>,
    new: New,
    first: Step,
    work: impl Future<Output = Result<T, String>>,
    outcome: impl FnOnce(&T) -> (State, Vec<String>),
) -> Result<T, String> {
    let id = claim(core, existing, new);
    let act = id.as_deref();
    step(core, act, first);
    let res = work.await;
    match &res {
        Ok(v) => {
            let (state, outputs) = outcome(v);
            finish(core, act, state, None, &outputs);
        }
        Err(e) if e == "cancelled" => finish(core, act, State::Cancelled, None, &[]),
        Err(e) => finish(core, act, State::Failed, Some(e), &[]),
    }
    res
}

/// `(Done, [item id])` for actions that make one library item.
pub fn made(item: &library::Item) -> (State, Vec<String>) {
    (State::Done, vec![item.id.clone()])
}

/// `x-activity-id` of a raw-body command (editor, video layers, file import).
pub fn header(request: &tauri::ipc::Request<'_>) -> Option<String> {
    request
        .headers()
        .get("x-activity-id")
        .and_then(|v| v.to_str().ok())
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
}

/// Startup: entries of an earlier run whose work is gone end as failed (`interrupted`). Jobs that
/// finished meanwhile are applied; jobs still running keep their watcher; running trainings resume.
pub async fn recover(core: &Core) {
    let open = open_before(&core.db.lock().unwrap(), core.activity.started).unwrap_or_default();
    for (a, m) in open {
        if let Some(tid) = a.links.as_ref().and_then(|l| l.training_id.clone()) {
            let t = db::training(&core.db.lock().unwrap(), &tid).ok().flatten();
            if let Some(t) = t {
                on_training(core, &t);
                continue;
            }
        }
        // Nothing drives an owned entry after a restart (a chain resumes as a new entry).
        let mut alive = false;
        for jid in a.job_ids.iter().filter(|_| !m.owned) {
            if m.jobs.get(jid).is_some_and(|j| j.state.terminal()) {
                continue;
            }
            let path = format!("/v1/jobs/{}", library::encode(jid));
            match jobs::router(core, reqwest::Method::GET, &path, None).await {
                Ok(job) if !jobs::Phase::of(&job).finished() => alive = true,
                Ok(job) => on_job(core, &a.id, jid, &job),
                Err(e) if e.contains("HTTP 404") => on_job(
                    core,
                    &a.id,
                    jid,
                    &json!({ "id": jid, "status": "failed", "error": "job not found" }),
                ),
                Err(_) => alive = true,
            }
        }
        if !alive {
            interrupt(core, &a.id);
        }
    }
}

fn interrupt(core: &Core, id: &str) {
    update(core, Some(id), |a, _| interrupt_in(a, now_ms()));
}

pub fn interrupt_in(a: &mut Activity, now: i64) {
    if a.state.terminal() {
        return;
    }
    for s in a.steps.iter_mut().filter(|s| s.state == StepState::Running) {
        s.state = StepState::Skipped;
        s.ended_at = Some(now);
    }
    apply_step(a, Step::new("interrupted").failed(INTERRUPTED), now);
    finish_in(
        a,
        State::Failed,
        Some(INTERRUPTED),
        Some("interrupted"),
        now,
    );
}

pub fn prune_now(core: &Core) {
    let conn = core.db.lock().unwrap();
    let days = retention_days(&db::settings(&conn).unwrap_or_default());
    match prune(&conn, days, now_ms()) {
        Ok(0) => {}
        Ok(n) => log::info!("activity log: pruned {n} entries"),
        Err(e) => log::warn!("activity log prune: {e}"),
    }
}

/* Commands */

#[tauri::command]
pub fn activity_list(app: AppHandle, query: Option<Query>) -> Result<Vec<Activity>, String> {
    list(
        &app.state::<Core>().db.lock().unwrap(),
        &query.unwrap_or_default(),
    )
    .map_err(|e| e.to_string())
}

/// With the stored request and the debug trace: live from the router for the first failed (else
/// first) job while it still exists, otherwise the stored snapshot.
#[tauri::command]
pub async fn activity_get(app: AppHandle, id: String) -> Result<ActivityDetail, String> {
    let core = app.state::<Core>();
    let (activity, m, request, stored) = {
        let conn = core.db.lock().unwrap();
        let (a, m) = load(&conn, &id)
            .map_err(|e| e.to_string())?
            .ok_or("activity not found")?;
        let (request, trace): (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT request, trace FROM activities WHERE id = ?1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;
        let parse = |s: Option<String>| s.and_then(|s| serde_json::from_str::<Value>(&s).ok());
        (a, m, parse(request), parse(trace))
    };
    let job = activity
        .job_ids
        .iter()
        .find(|j| m.jobs.get(*j).is_some_and(|x| x.state == State::Failed))
        .or(activity.job_ids.first());
    let mut trace = None;
    if let Some(j) = job {
        let path = format!("/v1/jobs/{}?debug=true", library::encode(j));
        if let Ok(v) = jobs::router(&core, reqwest::Method::GET, &path, None).await
            && let Some(t) = v["trace"].as_array()
        {
            trace = Some(cap_trace(t, TRACE_FAILED_CAP));
        }
    }
    let trace = trace.or_else(|| stored.and_then(|v| v.as_array().cloned()));
    Ok(ActivityDetail {
        activity,
        request,
        trace,
    })
}

#[tauri::command]
pub fn activity_begin(app: AppHandle, req: New) -> Result<String, String> {
    begin(&app.state::<Core>(), New { links: None, ..req })
        .ok_or_else(|| "the activity could not be stored".into())
}

#[derive(Debug, Deserialize)]
pub struct StepReq {
    id: String,
    #[serde(flatten)]
    step: Step,
}

#[tauri::command]
pub fn activity_step(app: AppHandle, req: StepReq) {
    let core = app.state::<Core>();
    // The UI's submit loop stopped after some jobs (a later submit failed, or a cancel came while it
    // was still submitting): no more jobs come, so the entry settles on the ones that exist.
    if req.step.key == "submit" && req.step.state == StepState::Failed && req.step.job_id.is_none()
    {
        let s = req.step;
        update(&core, Some(&req.id), |a, m| stop_submits(a, m, s, now_ms()));
        return;
    }
    step(&core, Some(&req.id), req.step);
}

/// The UI's submit loop ended early: expect only the jobs that exist; a real failure (not a cancel)
/// counts like one before a job existed, unless the core already recorded it.
pub fn stop_submits(a: &mut Activity, m: &mut Meta, s: Step, now: i64) {
    if a.state.terminal() {
        return;
    }
    let detail = clean(s.detail.as_deref().unwrap_or_default());
    a.count = a.job_ids.len() as u32;
    if !m.failures.contains(&detail) {
        apply_step(a, s, now);
        if detail != "cancelled" && !m.owned {
            m.failures.push(detail);
        }
    }
    settle(a, m, now);
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FinishReq {
    id: String,
    state: State,
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    error_step: Option<String>,
    #[serde(default)]
    outputs: Vec<String>,
}

#[tauri::command]
pub fn activity_finish(app: AppHandle, req: FinishReq) -> Result<(), String> {
    if !req.state.terminal() {
        return Err("an activity ends as done, failed or cancelled".into());
    }
    update(&app.state::<Core>(), Some(&req.id), |a, _| {
        for o in req.outputs {
            if !a.outputs.contains(&o) {
                a.outputs.push(o);
            }
        }
        finish_in(
            a,
            req.state,
            req.error.as_deref(),
            req.error_step.as_deref(),
            now_ms(),
        );
    });
    Ok(())
}

#[tauri::command]
pub fn activity_dismiss(app: AppHandle, ids: Vec<String>) {
    let core = app.state::<Core>();
    for id in ids {
        update(&core, Some(&id), |a, _| a.dismissed = true);
    }
}

#[tauri::command]
pub fn activity_delete(app: AppHandle, ids: Vec<String>) -> Result<(), String> {
    let core = app.state::<Core>();
    let conn = core.db.lock().unwrap();
    for id in ids {
        conn.execute("DELETE FROM activities WHERE id = ?1", [id])
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearReq {
    finished_only: bool,
}

#[tauri::command]
pub fn activity_clear(app: AppHandle, req: ClearReq) -> Result<(), String> {
    let sql = if req.finished_only {
        "DELETE FROM activities WHERE finished_at IS NOT NULL"
    } else {
        "DELETE FROM activities"
    };
    app.state::<Core>()
        .db
        .lock()
        .unwrap()
        .execute(sql, [])
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let c = db::open(&dir.path().join("app.db")).unwrap();
        (dir, c)
    }

    fn generate(count: u32) -> Activity {
        Activity {
            id: "act_1".into(),
            kind: Kind::Generate,
            source: Source::Composer,
            count,
            ..Default::default()
        }
    }

    fn keys_of(a: &Activity) -> Vec<(&str, StepState)> {
        a.steps.iter().map(|s| (s.key.as_str(), s.state)).collect()
    }

    #[test]
    fn steps_update_in_place_and_close_the_previous_one() {
        let mut a = generate(1);
        apply_step(&mut a, Step::new("budget"), 1);
        apply_step(&mut a, Step::new("preflight"), 2);
        assert_eq!(
            keys_of(&a),
            [
                ("budget", StepState::Done),
                ("preflight", StepState::Running)
            ]
        );
        assert_eq!(a.steps[0].ended_at, Some(2));
        apply_step(&mut a, Step::new("preflight").fraction(Some(0.5)), 3);
        apply_step(&mut a, Step::new("preflight").done(), 4);
        assert_eq!(a.steps.len(), 2);
        assert_eq!(
            (a.steps[1].state, a.steps[1].fraction, a.steps[1].ended_at),
            (StepState::Done, Some(0.5), Some(4))
        );
        assert_eq!(a.state, State::Preparing, "preparation keeps it preparing");

        // Job-scoped steps do not close each other across jobs.
        apply_step(&mut a, Step::new("running").job("j1"), 5);
        apply_step(&mut a, Step::new("queued").job("j2"), 6);
        assert_eq!(a.steps[2].state, StepState::Running);
        apply_step(
            &mut a,
            Step::new("progress")
                .job("j1")
                .with(json!({ "step": 3, "total": 20 })),
            7,
        );
        apply_step(
            &mut a,
            Step::new("progress")
                .job("j1")
                .with(json!({ "step": 4, "total": 20 })),
            8,
        );
        assert_eq!(a.steps.len(), 5);
        assert_eq!(a.steps[4].params["step"], 4);
        assert_eq!(a.steps[2].state, StepState::Done);

        // A local tool's own step starts the work.
        let mut t = generate(1);
        apply_step(&mut t, Step::new("render"), 1);
        assert_eq!(t.state, State::Running);

        // `advance` gives the next chain step its own row.
        advance(&mut t, Step::new("chainStep").with(json!({ "n": 1 })), 2);
        advance(&mut t, Step::new("chainStep").with(json!({ "n": 1 })), 3);
        advance(&mut t, Step::new("chainStep").with(json!({ "n": 2 })), 4);
        assert_eq!(
            keys_of(&t),
            [
                ("render", StepState::Done),
                ("chainStep", StepState::Done),
                ("chainStep", StepState::Running)
            ]
        );
    }

    fn job(id: &str, status: &str) -> Value {
        json!({ "id": id, "status": status, "estimate_usd": 0.01 })
    }

    #[test]
    fn single_job_goes_queued_running_saved() {
        let (mut a, mut m) = (generate(1), Meta::default());
        apply_step(
            &mut a,
            Step::new("submit").with(json!({ "n": 1, "total": 1 })),
            1,
        );
        link(&mut a, &mut m, &job("j1", "waiting"), Some(0.01), 2);
        assert_eq!(a.state, State::Queued);
        assert_eq!(a.steps[0].job_id.as_deref(), Some("j1"));
        assert_eq!((a.cost_usd, a.cost_estimated), (Some(0.01), true));
        job_event(&mut a, &mut m, "j1", &job("j1", "waiting"), 3);
        let mut running = job("j1", "running");
        running["progressInfo"] = json!({ "queue": 2 });
        job_event(&mut a, &mut m, "j1", &running, 4);
        assert_eq!(a.steps.last().unwrap().params["position"], 2);
        running["progressInfo"] = Value::Null;
        job_event(&mut a, &mut m, "j1", &running, 5);
        assert_eq!(a.state, State::Running);
        running["progressInfo"] = json!({ "fraction": 0.25, "step": 5, "total": 20 });
        job_event(&mut a, &mut m, "j1", &running, 6);
        running["progressInfo"] = json!({ "fraction": 0.5, "step": 10, "total": 20 });
        job_event(&mut a, &mut m, "j1", &running, 7);
        let mut done = job("j1", "done");
        done["cost"] = json!(0.008);
        done["cost_unit"] = json!("USD");
        done["assets"] = json!([{ "id": "a1" }]);
        job_event(&mut a, &mut m, "j1", &done, 8);
        assert_eq!(
            keys_of(&a),
            [
                ("submit", StepState::Done),
                ("queued", StepState::Done),
                ("running", StepState::Done),
                ("progress", StepState::Done),
                ("saved", StepState::Done)
            ]
        );
        assert_eq!(a.steps[3].fraction, Some(0.5));
        assert_eq!(a.state, State::Done);
        assert_eq!(a.outputs, ["a1"]);
        assert_eq!((a.cost_usd, a.cost_estimated), (Some(0.008), false));
        assert_eq!((a.error.as_deref(), a.finished_at), (None, Some(8)));
    }

    #[test]
    fn multi_job_aggregation() {
        let out = |id: &str, asset: &str| {
            let mut j = job(id, "done");
            j["assets"] = json!([{ "id": asset }]);
            j
        };
        let failed = |id: &str, e: &str| {
            let mut j = job(id, "failed");
            j["error"] = json!(e);
            j
        };
        // Running while any job runs; done with a summary when one of three failed.
        let (mut a, mut m) = (generate(3), Meta::default());
        for id in ["j1", "j2", "j3"] {
            link(&mut a, &mut m, &job(id, "running"), Some(0.01), 1);
        }
        job_event(&mut a, &mut m, "j1", &out("j1", "a1"), 2);
        job_event(&mut a, &mut m, "j2", &failed("j2", "NSFW filter"), 3);
        assert_eq!(a.state, State::Running);
        job_event(&mut a, &mut m, "j3", &out("j3", "a3"), 4);
        assert_eq!(a.state, State::Done);
        assert_eq!(a.error.as_deref(), Some("1 of 3 failed: NSFW filter"));
        assert_eq!(a.error_step.as_deref(), Some("failed"));
        assert_eq!(a.outputs, ["a1", "a3"]);

        // A job finishing before the others were submitted does not end the entry.
        let (mut a, mut m) = (generate(2), Meta::default());
        link(&mut a, &mut m, &job("j1", "running"), None, 1);
        job_event(&mut a, &mut m, "j1", &out("j1", "a1"), 2);
        assert_eq!(a.state, State::Running);

        // All failed: failed. All cancelled: cancelled.
        let (mut a, mut m) = (generate(2), Meta::default());
        link(&mut a, &mut m, &job("j1", "running"), None, 1);
        link(&mut a, &mut m, &job("j2", "running"), None, 1);
        job_event(&mut a, &mut m, "j1", &failed("j1", "boom"), 2);
        job_event(&mut a, &mut m, "j2", &failed("j2", "boom"), 3);
        assert_eq!(a.state, State::Failed);
        assert_eq!(a.error.as_deref(), Some("2 of 2 failed: boom"));
        let (mut a, mut m) = (generate(2), Meta::default());
        link(&mut a, &mut m, &job("j1", "running"), None, 1);
        link(&mut a, &mut m, &job("j2", "running"), None, 1);
        let cancel = |id: &str| json!({ "id": id, "status": "failed", "error": "cancelled" });
        job_event(&mut a, &mut m, "j1", &cancel("j1"), 2);
        job_event(&mut a, &mut m, "j2", &cancel("j2"), 3);
        assert_eq!(a.state, State::Cancelled);
        assert_eq!(a.cost_usd, Some(0.0));

        // The UI cancels while still submitting (1 of 3 sent): the sent job decides, no failure.
        let (mut a, mut m) = (generate(3), Meta::default());
        link(&mut a, &mut m, &job("j1", "running"), None, 1);
        stop_submits(&mut a, &mut m, Step::new("submit").failed("cancelled"), 2);
        assert_eq!(a.state, State::Running);
        job_event(&mut a, &mut m, "j1", &cancel("j1"), 3);
        assert_eq!(a.state, State::Cancelled);

        // The UI reports a later submit failure: the entry settles on the existing job plus it.
        let (mut a, mut m) = (generate(3), Meta::default());
        link(&mut a, &mut m, &job("j1", "running"), None, 1);
        stop_submits(&mut a, &mut m, Step::new("submit").failed("offline"), 2);
        job_event(&mut a, &mut m, "j1", &out("j1", "a1"), 3);
        assert_eq!(a.state, State::Done);
        assert_eq!(a.error.as_deref(), Some("1 of 2 failed: offline"));

        // The second submit fails before its job exists: no third submit comes; the first job decides.
        let (mut a, mut m) = (generate(3), Meta::default());
        apply_step(&mut a, Step::new("submit"), 1);
        link(&mut a, &mut m, &job("j1", "running"), None, 2);
        apply_step(&mut a, Step::new("submit"), 3);
        fail_prejob(
            &mut a,
            &mut m,
            "submit",
            "router:provider down (HTTP 502)",
            4,
        );
        assert_eq!(a.state, State::Running);
        job_event(&mut a, &mut m, "j1", &out("j1", "a1"), 5);
        assert_eq!(a.state, State::Done);
        assert_eq!(
            a.error.as_deref(),
            Some("1 of 2 failed: provider down (HTTP 502)")
        );
        assert_eq!(a.error_step.as_deref(), Some("submit"));
    }

    #[test]
    fn failure_before_any_job_ends_the_entry() {
        let (mut a, mut m) = (generate(2), Meta::default());
        apply_step(
            &mut a,
            Step::new("loraResolve").with(json!({ "name": "Mila" })),
            1,
        );
        apply_step(&mut a, Step::new("preflight"), 2);
        fail_prejob(&mut a, &mut m, "preflight", "prompt: is required", 3);
        assert_eq!(a.state, State::Failed);
        assert_eq!(a.error_step.as_deref(), Some("preflight"));
        assert_eq!(a.error.as_deref(), Some("prompt: is required"));
        assert_eq!(a.steps[1].detail.as_deref(), Some("prompt: is required"));
        assert_eq!(a.finished_at, Some(3));

        // An owned entry (a chain) only records the failed step; its caller ends it.
        let (mut c, mut m) = (
            generate(1),
            Meta {
                owned: true,
                ..Default::default()
            },
        );
        apply_step(&mut c, Step::new("budget"), 1);
        fail_prejob(&mut c, &mut m, "budget", "budget:global: 0.001 USD left", 2);
        assert_eq!(c.state, State::Preparing);
        assert!(finish_in(
            &mut c,
            State::Failed,
            Some("budget:global: 0.001 USD left"),
            None,
            3
        ));
        assert_eq!(c.error_step.as_deref(), Some("budget"));
        assert_eq!(c.error.as_deref(), Some("global: 0.001 USD left"));
        assert!(!finish_in(&mut c, State::Done, None, None, 4), "ends once");

        // Without a step to blame, a `failed` step is added.
        let mut t = generate(1);
        finish_in(&mut t, State::Failed, Some("no ffmpeg"), None, 1);
        assert_eq!(keys_of(&t), [("failed", StepState::Failed)]);
        let mut t = generate(1);
        apply_step(&mut t, Step::new("render"), 1);
        finish_in(&mut t, State::Cancelled, None, None, 2);
        assert_eq!(
            keys_of(&t),
            [
                ("render", StepState::Skipped),
                ("cancelled", StepState::Done)
            ]
        );
    }

    #[test]
    fn training_rows_become_phases() {
        let mut a = Activity {
            kind: Kind::Training,
            ..generate(1)
        };
        let mut t = db::Training {
            id: "t1".into(),
            character_id: None,
            provider: "runpod".into(),
            trainer: "ai-toolkit".into(),
            name: "Mila".into(),
            trigger_word: "mila".into(),
            base_family: "flux".into(),
            state: "uploading".into(),
            request: json!({ "progress": { "phase": "pod" } }),
            estimate_usd: Some(1.2),
            error: None,
            lora_id: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let at = |t: &db::Training, a: &mut Activity, n| training_event(a, t, n);
        at(&t, &mut a, 1);
        t.request["progress"] = json!({ "phase": "boot" });
        at(&t, &mut a, 2);
        t.request["progress"] = json!({ "phase": "upload", "fraction": 0.4 });
        at(&t, &mut a, 3);
        t.state = "running".into();
        for s in [10, 20] {
            t.request["progress"] = json!({ "step": s, "total": 100 });
            at(&t, &mut a, 4);
        }
        assert_eq!(a.state, State::Running);
        t.state = "succeeded".into();
        t.lora_id = Some("l1".into());
        at(&t, &mut a, 5);
        assert_eq!(
            keys_of(&a),
            [
                ("podPhase", StepState::Done),
                ("podPhase", StepState::Done),
                ("upload", StepState::Done),
                ("trainStep", StepState::Done),
                ("saved", StepState::Done)
            ]
        );
        assert_eq!(a.steps[3].fraction, Some(0.2));
        assert_eq!(a.state, State::Done);
        let links = a.links.clone().unwrap();
        assert_eq!(
            (links.training_id.as_deref(), links.lora_id.as_deref()),
            (Some("t1"), Some("l1"))
        );
        assert_eq!((a.cost_usd, a.cost_estimated), (Some(1.2), true));
    }

    #[test]
    fn stored_entries_round_trip_and_find_their_jobs() {
        let (_d, c) = conn();
        let new = New {
            kind: Kind::Generate,
            source: Source::Composer,
            model: Some("mock/still-fast".into()),
            count: Some(2),
            request: Some(
                json!({ "input": { "prompt": "x", "image": format!("data:image/png;base64,{}", "A".repeat(5000)) }, "headers": { "Authorization": "Bearer sk-1" } }),
            ),
            ..Default::default()
        };
        let a = create(&c, new, false, 10).unwrap();
        assert!(a.id.starts_with("act_"));
        let changed = change(&c, &a.id, |a, m| {
            apply_step(a, Step::new("submit"), 11);
            link(a, m, &job("j1", "running"), Some(0.01), 12);
        })
        .unwrap()
        .unwrap();
        assert_eq!(changed.state, State::Running);
        assert!(
            change(&c, &a.id, |_, _| {}).unwrap().is_none(),
            "no change, no write"
        );
        let (back, m) = load(&c, &a.id).unwrap().unwrap();
        assert_eq!(back, changed);
        assert!(m.jobs.contains_key("j1"));
        assert_eq!(of_job_in(&c, "j1").unwrap().as_deref(), Some(a.id.as_str()));
        assert_eq!(of_job_in(&c, "nope").unwrap(), None);
        let req: String = c
            .query_row(
                "SELECT request FROM activities WHERE id = ?1",
                [&a.id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            req.contains("[5022 bytes of base64]") && req.contains("[REDACTED]"),
            "{req}"
        );
        assert!(!req.contains("sk-1"));

        let mut q = Query {
            search: Some("still".into()),
            ..Default::default()
        };
        assert_eq!(list(&c, &q).unwrap().len(), 1);
        q.search = Some("100%".into());
        assert!(list(&c, &q).unwrap().is_empty());
        q.search = None;
        q.state = vec![State::Done];
        assert!(list(&c, &q).unwrap().is_empty());
        q.state = vec![State::Running, State::Queued];
        q.kind = vec![Kind::Generate];
        assert_eq!(list(&c, &q).unwrap()[0].steps.len(), 1);
        change(&c, &a.id, |a, _| a.dismissed = true).unwrap();
        assert!(list(&c, &q).unwrap().is_empty());
        q.include_dismissed = true;
        assert_eq!(list(&c, &q).unwrap().len(), 1);
    }

    #[test]
    fn prune_keeps_running_entries_and_honours_retention() {
        let (_d, c) = conn();
        let day = 86_400_000;
        let now = 100 * day;
        let mut ids = Vec::new();
        for (created, finished) in [
            (now - 40 * day, true),
            (now - 40 * day, false),
            (now - day, true),
        ] {
            let a = create(&c, New::default(), false, created).unwrap();
            if finished {
                change(&c, &a.id, |a, _| {
                    apply_step(a, Step::new("export"), created);
                    finish_in(a, State::Done, None, None, created + 1);
                })
                .unwrap();
            }
            ids.push(a.id);
        }
        assert_eq!(prune(&c, 0, now).unwrap(), 0, "0 keeps everything");
        assert_eq!(prune(&c, 30, now).unwrap(), 1);
        assert!(load(&c, &ids[0]).unwrap().is_none());
        assert!(load(&c, &ids[1]).unwrap().is_some(), "running ones stay");
        let steps: i64 = c
            .query_row(
                "SELECT count(*) FROM activity_steps WHERE activity_id = ?1",
                [&ids[0]],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(steps, 0, "steps go with their entry");
        let s = |v: &str| BTreeMap::from([(RETENTION_KEY.to_owned(), v.to_owned())]);
        assert_eq!(retention_days(&BTreeMap::new()), 30);
        assert_eq!(retention_days(&s("0")), 0);
        assert_eq!(retention_days(&s("7")), 7);
        assert_eq!(retention_days(&s("-3")), 30);
        assert_eq!(retention_days(&s("soon")), 30);
    }

    #[test]
    fn recovery_marks_leftovers_interrupted() {
        let (_d, c) = conn();
        let old = create(&c, New::default(), false, 5).unwrap();
        change(&c, &old.id, |a, _| apply_step(a, Step::new("preflight"), 6)).unwrap();
        let fresh = create(&c, New::default(), false, 50).unwrap();
        let open = open_before(&c, 20).unwrap();
        assert_eq!(open.len(), 1);
        assert_eq!(open[0].0.id, old.id);
        let a = change(&c, &old.id, |a, _| interrupt_in(a, 30))
            .unwrap()
            .unwrap();
        assert_eq!(a.state, State::Failed);
        assert_eq!(a.error_step.as_deref(), Some("interrupted"));
        assert_eq!(
            keys_of(&a),
            [
                ("preflight", StepState::Skipped),
                ("interrupted", StepState::Failed)
            ]
        );
        assert!(
            open_before(&c, 100)
                .unwrap()
                .iter()
                .all(|(a, _)| a.id == fresh.id)
        );
    }

    #[test]
    fn redaction_and_trace_caps() {
        let step = json!({
            "step": "submit",
            "request": {
                "headers": { "Authorization": "Bearer abc", "x-api-key": "k", "Content-Type": "application/json" },
                "body": { "prompt": "hi", "max_tokens": 5, "image": "data:image/png;base64,AAAA", "big": "Q".repeat(3000) }
            },
            "response": { "status": 200, "body": { "access_token": "t", "nested": { "secret": "s" }, "note": "n ".repeat(10_000) } }
        });
        let r = scrub(&step, 16 * 1024);
        assert_eq!(r["request"]["headers"]["Authorization"], "[REDACTED]");
        assert_eq!(r["request"]["headers"]["x-api-key"], "[REDACTED]");
        assert_eq!(r["request"]["headers"]["Content-Type"], "application/json");
        assert_eq!(r["request"]["body"]["max_tokens"], 5);
        assert_eq!(
            r["request"]["body"]["image"], "data:image/png;base64,AAAA",
            "short stays"
        );
        assert_eq!(r["request"]["body"]["big"], "[3000 bytes of base64]");
        assert_eq!(r["response"]["body"]["access_token"], "[REDACTED]");
        assert_eq!(r["response"]["body"]["nested"]["secret"], "[REDACTED]");
        assert!(
            r["response"]["body"]["note"]
                .as_str()
                .unwrap()
                .ends_with("[20000 bytes]")
        );

        let trace: Vec<Value> = (0..40)
            .map(|i| json!({ "step": format!("poll{i}"), "body": "x ".repeat(4000) }))
            .collect();
        let capped = cap_trace(&trace, 64 * 1024);
        assert!(size(&capped) <= 64 * 1024, "{}", size(&capped));
        assert_eq!(capped[0]["step"], "poll0");
        assert_eq!(capped.last().unwrap()["step"], "poll39");
        let small = cap_trace(&trace[..2], 64 * 1024);
        assert_eq!(small.len(), 2);
        assert_eq!(clean("router:boom (HTTP 500)"), "boom (HTTP 500)");
    }
}
