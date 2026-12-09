//! Spend ledger (`spend` in app.db): one row per paid action, keyed `job:<router id>`, `llm:<uuid>` or
//! `training:<id>`. "Today" in the top bar sums it, so deleting an asset changes nothing and prompt AI
//! and trainings count too. A provider's final price replaces an estimate, never the other way round.

use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use crate::{Core, db, jobs, library};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub key: String,
    /// Unix seconds.
    pub at: i64,
    pub provider: String,
    pub model: String,
    /// `image`, `video`, `audio`, `text`, `training`, `upload` or `tool`.
    pub category: String,
    pub usd: f64,
    pub estimated: bool,
    /// The MCP client that started the job (`mcp_jobs`); none for the app's own actions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

/// Inserts or updates by key; `at` keeps its first value. Returns whether the row changed.
pub fn record(conn: &Connection, e: &Entry) -> rusqlite::Result<bool> {
    let n = conn.execute(
        "INSERT INTO spend (key, at, provider, model, category, usd, estimated)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT (key) DO UPDATE SET usd = excluded.usd, estimated = excluded.estimated,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE (spend.estimated = 1 OR excluded.estimated = 0)
           AND (spend.usd != excluded.usd OR spend.estimated != excluded.estimated)",
        rusqlite::params![
            e.key,
            e.at,
            e.provider,
            e.model,
            e.category,
            e.usd,
            e.estimated
        ],
    )?;
    Ok(n > 0)
}

pub fn since(conn: &Connection, at: i64) -> rusqlite::Result<Vec<Entry>> {
    conn.prepare(
        "SELECT s.key, s.at, s.provider, s.model, s.category, s.usd, s.estimated, m.client
         FROM spend s LEFT JOIN mcp_jobs m ON s.key = 'job:' || m.job_id
         WHERE s.at >= ?1 ORDER BY s.at",
    )?
    .query_map([at], |r| {
        Ok(Entry {
            key: r.get(0)?,
            at: r.get(1)?,
            provider: r.get(2)?,
            model: r.get(3)?,
            category: r.get(4)?,
            usd: r.get(5)?,
            estimated: r.get(6)?,
            source: r.get(7)?,
        })
    })?
    .collect()
}

/// A finished router job's entry, once per job however many outputs it has. Reported USD cost is
/// final; without it the estimate counts. Router v0.1.0 clears `cost` on failure, so a failed job only
/// counts if a later router reports what the provider still charged.
pub fn of_job(job: &Value) -> Option<Entry> {
    let id = job["id"].as_str()?;
    let reported = if job["cost_unit"] == "USD" {
        job["cost"].as_f64()
    } else {
        None
    };
    let (usd, estimated) = match (job["status"].as_str()?, reported) {
        ("done", Some(c)) => (c, false),
        ("done", None) => (job["estimate_usd"].as_f64().unwrap_or(0.0), true),
        ("failed", Some(c)) if c > 0.0 => (c, false),
        _ => return None,
    };
    Some(Entry {
        key: format!("job:{id}"),
        at: job["created_at"].as_i64().unwrap_or_else(crate::loras::now),
        provider: job["provider"].as_str().unwrap_or_default().to_owned(),
        model: job["model"].as_str().unwrap_or_default().to_owned(),
        category: job_category(job).into(),
        usd,
        estimated,
        source: None,
    })
}

/// Media of the first output, else the model id's `video:`/`image:`/`audio:` prefix (OpenRouter's built-in
/// spec), else `image`. Router media operations (provider `local`) are tools.
fn job_category(job: &Value) -> &'static str {
    if job["provider"] == "local" {
        return "tool";
    }
    let of = |s: &str| {
        ["video", "audio", "image"]
            .into_iter()
            .find(|k| s.starts_with(k))
    };
    job["assets"]
        .as_array()
        .and_then(|a| a.first())
        .and_then(|a| a["mime"].as_str())
        .and_then(of)
        .or_else(|| job["model"].as_str().and_then(of))
        .unwrap_or("image")
}

/// A training's entry: the measured pod cost when the pod is gone, else the estimate once the run was
/// handed to the provider. A run that failed or was cancelled without a measured cost is taken as not
/// charged (like failed router jobs); one that never left `uploading` gets no entry.
pub fn of_training(t: &db::Training) -> Option<Entry> {
    let (usd, estimated) = match (t.request["costUsd"].as_f64(), t.state.as_str()) {
        (Some(c), _) => (c, false),
        (None, "queued" | "running" | "downloading" | "succeeded") => {
            (t.estimate_usd.unwrap_or(0.0), true)
        }
        (None, "failed" | "cancelled") => (0.0, true),
        _ => return None,
    };
    Some(Entry {
        key: format!("training:{}", t.id),
        at: crate::loras::now(),
        provider: t.provider.clone(),
        model: t.trainer.clone(),
        category: "training".into(),
        usd,
        estimated,
        source: None,
    })
}

/// A failed training without a measured cost must not create a row, only zero an existing estimate.
pub fn record_training(conn: &Connection, t: &db::Training) -> rusqlite::Result<()> {
    let Some(e) = of_training(t) else {
        return Ok(());
    };
    if e.usd == 0.0 && e.estimated {
        let known: bool = conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM spend WHERE key = ?1)",
            [&e.key],
            |r| r.get(0),
        )?;
        if !known {
            return Ok(());
        }
    }
    record(conn, &e).map(|_| ())
}

/// Prompt AI cost: the provider's `usage.cost` (OpenRouter always sends it), else tokens × the model
/// list's per-token price, else `guess` tokens (text length / 4) × price; local servers are free.
/// Without any of these the call counts 0, marked as estimated.
pub fn llm_cost(
    usage: Option<&Value>,
    price: Option<[f64; 2]>,
    local: bool,
    guess: (u64, u64),
) -> (f64, bool) {
    if local {
        return (0.0, false);
    }
    if let Some(c) = usage.and_then(|u| u["cost"].as_f64()) {
        return (c, false);
    }
    let Some([p, c]) = price else {
        return (0.0, true);
    };
    let tokens = usage
        .and_then(|u| {
            Some((
                u["prompt_tokens"].as_u64()?,
                u["completion_tokens"].as_u64()?,
            ))
        })
        .unwrap_or(guess);
    (tokens.0 as f64 * p + tokens.1 as f64 * c, true)
}

pub fn changed(app: &AppHandle) {
    let _ = app.emit("spend-changed", ());
}

/// Records and tells the UI; a database error is logged, never fatal for the action that cost money.
pub fn add(app: &AppHandle, e: &Entry) {
    let core = app.state::<Core>();
    match record(&core.db.lock().unwrap(), e) {
        Ok(true) => changed(app),
        Ok(false) => {}
        Err(err) => log::warn!("spend {}: {err}", e.key),
    }
}

const BACKFILLED: &str = "spendBackfilled";

/// Records every router job and returns how many rows changed; idempotent.
pub fn backfill(conn: &Connection, jobs: &[Value]) -> rusqlite::Result<usize> {
    let mut n = 0;
    for e in jobs.iter().filter_map(of_job) {
        n += usize::from(record(conn, &e)?);
    }
    Ok(n)
}

/// Once per app.db: every finished router job (dismissed, without assets or with deleted ones too).
pub async fn backfill_once(app: AppHandle) {
    let core = app.state::<Core>();
    if db::settings(&core.db.lock().unwrap())
        .map(|s| s.contains_key(BACKFILLED))
        .unwrap_or(true)
    {
        return;
    }
    let path = format!("/v1/jobs?limit={}", library::LIST_LIMIT);
    let list = match jobs::router(&core, reqwest::Method::GET, &path, None).await {
        Ok(v) => v["jobs"].as_array().cloned().unwrap_or_default(),
        Err(e) => {
            log::warn!("spend backfill: {e}");
            return;
        }
    };
    let conn = core.db.lock().unwrap();
    match backfill(&conn, &list).and_then(|n| db::set_setting(&conn, BACKFILLED, "1").map(|_| n)) {
        Ok(n) => {
            drop(conn);
            log::info!("spend backfill: {n} of {} router jobs", list.len());
            changed(&app);
        }
        Err(e) => log::warn!("spend backfill: {e}"),
    }
}

/// Ledger rows since `since` (unix seconds; the UI passes the start of the local month).
#[tauri::command]
pub fn spend_entries(app: AppHandle, since: i64) -> Result<Vec<Entry>, String> {
    self::since(&app.state::<Core>().db.lock().unwrap(), since).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn conn() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let c = db::open(&dir.path().join("app.db")).unwrap();
        (dir, c)
    }

    fn all(c: &Connection) -> Vec<Entry> {
        since(c, 0).unwrap()
    }

    #[test]
    fn final_price_replaces_the_estimate_and_never_the_reverse() {
        let (_d, c) = conn();
        let est = json!({ "id": "j1", "status": "done", "provider": "spicyapi", "model": "m",
            "created_at": 100, "estimate_usd": 0.05 });
        let paid = json!({ "id": "j1", "status": "done", "provider": "spicyapi", "model": "m",
            "created_at": 999, "cost": 0.03, "cost_unit": "USD", "estimate_usd": 0.05 });
        assert!(record(&c, &of_job(&est).unwrap()).unwrap());
        assert!(record(&c, &of_job(&paid).unwrap()).unwrap());
        assert!(!record(&c, &of_job(&est).unwrap()).unwrap());
        assert!(!record(&c, &of_job(&paid).unwrap()).unwrap());
        let rows = all(&c);
        assert_eq!(rows.len(), 1);
        assert_eq!(
            (rows[0].usd, rows[0].estimated, rows[0].at),
            (0.03, false, 100)
        );
    }

    #[test]
    fn a_multi_output_job_counts_once() {
        let (_d, c) = conn();
        let job = json!({ "id": "j2", "status": "done", "provider": "p", "model": "m", "created_at": 1,
            "cost": 0.1, "cost_unit": "USD",
            "assets": [{ "id": "a", "mime": "image/png" }, { "id": "b", "mime": "image/png" }] });
        backfill(&c, &[job.clone(), job]).unwrap();
        let rows = all(&c);
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].usd, rows[0].category.as_str()), (0.1, "image"));
    }

    #[test]
    fn backfill_is_idempotent_and_skips_running_and_uncharged_failures() {
        let (_d, c) = conn();
        let jobs = vec![
            json!({ "id": "a", "status": "done", "provider": "openrouter", "model": "video:x", "created_at": 1, "estimate_usd": 0.4 }),
            json!({ "id": "b", "status": "running", "provider": "p", "model": "m", "created_at": 1, "estimate_usd": 1.0 }),
            json!({ "id": "c", "status": "failed", "provider": "p", "model": "m", "created_at": 1, "estimate_usd": 1.0 }),
            json!({ "id": "d", "status": "failed", "provider": "p", "model": "m", "created_at": 1, "cost": 0.2, "cost_unit": "USD" }),
            json!({ "id": "e", "status": "done", "provider": "local", "model": "trim", "created_at": 1, "cost": 0.0, "cost_unit": "USD" }),
        ];
        assert_eq!(backfill(&c, &jobs).unwrap(), 3);
        assert_eq!(backfill(&c, &jobs).unwrap(), 0);
        let rows = all(&c);
        let keys: Vec<_> = rows
            .iter()
            .map(|e| (e.key.as_str(), e.category.as_str()))
            .collect();
        assert_eq!(
            keys,
            [("job:a", "video"), ("job:d", "image"), ("job:e", "tool")]
        );
        assert!(rows[0].estimated && !rows[1].estimated);
    }

    fn training(state: &str, request: Value) -> db::Training {
        db::Training {
            id: "t1".into(),
            character_id: None,
            provider: "fal".into(),
            trainer: "flux-lora".into(),
            name: "n".into(),
            trigger_word: "tw".into(),
            base_family: "flux".into(),
            state: state.into(),
            request,
            estimate_usd: Some(2.0),
            error: None,
            lora_id: None,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[test]
    fn trainings_count_from_submission_and_measured_pod_cost_wins() {
        let (_d, c) = conn();
        record_training(&c, &training("uploading", json!({}))).unwrap();
        record_training(&c, &training("failed", json!({}))).unwrap();
        assert!(all(&c).is_empty());
        record_training(&c, &training("queued", json!({}))).unwrap();
        assert_eq!(all(&c)[0].usd, 2.0);
        record_training(&c, &training("running", json!({ "costUsd": 1.23 }))).unwrap();
        record_training(&c, &training("failed", json!({}))).unwrap();
        let rows = all(&c);
        assert_eq!((rows[0].usd, rows[0].estimated), (1.23, false));

        let (_d, c) = conn();
        record_training(&c, &training("queued", json!({}))).unwrap();
        record_training(&c, &training("cancelled", json!({}))).unwrap();
        assert_eq!(all(&c)[0].usd, 0.0);
    }

    #[test]
    fn llm_cost_prefers_reported_then_tokens_then_guess() {
        let u = json!({ "prompt_tokens": 1000, "completion_tokens": 100, "cost": 0.0042 });
        assert_eq!(
            llm_cost(Some(&u), Some([1e-6, 2e-6]), false, (0, 0)),
            (0.0042, false)
        );
        let u = json!({ "prompt_tokens": 1000, "completion_tokens": 100 });
        let (usd, est) = llm_cost(Some(&u), Some([1e-6, 2e-6]), false, (9, 9));
        assert!((usd - 0.0012).abs() < 1e-12 && est);
        let (usd, est) = llm_cost(None, Some([1e-6, 2e-6]), false, (500, 50));
        assert!((usd - 0.0006).abs() < 1e-12 && est);
        assert_eq!(llm_cost(None, None, false, (500, 50)), (0.0, true));
        assert_eq!(
            llm_cost(Some(&u), Some([1.0, 1.0]), true, (0, 0)),
            (0.0, false)
        );
    }
}
