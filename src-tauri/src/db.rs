//! `app.db`: Ecru's own SQLite database. The router's database is never touched directly.

use std::{
    collections::{BTreeMap, HashSet},
    path::Path,
};

use rusqlite::{Connection, OptionalExtension};

/// Append-only; `PRAGMA user_version` records how many have run. Never edit a shipped entry.
const MIGRATIONS: &[&str] = &[
    // Records carry UUID ids and updated_at so a later sync can merge them.
    "CREATE TABLE settings (
        id TEXT PRIMARY KEY,
        key TEXT NOT NULL UNIQUE,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    -- Role of a lineage edge the router may not know (start frame, style reference, ...).
    CREATE TABLE thread_roles (
        id TEXT PRIMARY KEY,
        source_asset_id TEXT NOT NULL,
        result_asset_id TEXT NOT NULL,
        role TEXT NOT NULL,
        slot_field TEXT,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        UNIQUE (source_asset_id, result_asset_id, slot_field)
    );
    CREATE INDEX thread_roles_result ON thread_roles (result_asset_id);",
    // Phase 4: roles are known at submit time, the result assets only when the job finishes (maybe after a
    // restart), so they are kept per job and resolved against the job's outputs. Projects are router
    // collections; this table holds the ones without assets yet and the per-project budget.
    "CREATE TABLE job_threads (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        source_asset_id TEXT NOT NULL,
        role TEXT NOT NULL,
        slot_field TEXT,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX job_threads_job ON job_threads (job_id);
    CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        budget_usd REAL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );",
    // Phase 5: prompt AI (custom keyless endpoints, provider/model per task, manual vision flags, system
    // prompt overrides) and Character Studio. A character's images are a router reference (`ref_name`);
    // the view of each image is kept here. Phase 7 LoRA records will point at `characters.id`.
    "CREATE TABLE llm_endpoints (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        base_url TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TABLE llm_tasks (
        id TEXT PRIMARY KEY,
        task TEXT NOT NULL UNIQUE,
        provider_id TEXT NOT NULL,
        model TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TABLE llm_vision (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        model TEXT NOT NULL,
        vision INTEGER NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        UNIQUE (provider_id, model)
    );
    CREATE TABLE prompt_overrides (
        id TEXT PRIMARY KEY,
        prompt_id TEXT NOT NULL UNIQUE,
        text TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TABLE characters (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        ref_name TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TABLE character_images (
        id TEXT PRIMARY KEY,
        character_id TEXT NOT NULL REFERENCES characters (id) ON DELETE CASCADE,
        asset_id TEXT NOT NULL,
        view TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        UNIQUE (character_id, view)
    );",
    // Phase 7: LoRA library. `source_kind` url | localFile | providerRef; local files are copied to
    // `<app data>/loras/` and imported into the router library (tag `ecru-lora`) only when a provider
    // needs an upload. Upload references expire (SpicyAPI: one day), so they are cached with
    // `expires_at` (unix seconds). `job_loras` remembers which LoRAs a job used, for the Inspector and
    // "used in"; `trainings` holds LoRA training runs per character.
    "CREATE TABLE loras (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        base_family TEXT NOT NULL DEFAULT '',
        source_kind TEXT NOT NULL CHECK (source_kind IN ('url', 'localFile', 'providerRef')),
        url TEXT,
        file_name TEXT,
        file_path TEXT,
        file_size INTEGER,
        router_asset_id TEXT,
        provider TEXT,
        provider_ref TEXT,
        trigger_words TEXT NOT NULL DEFAULT '[]',
        default_scale REAL NOT NULL DEFAULT 1,
        preview_asset_id TEXT,
        notes TEXT NOT NULL DEFAULT '',
        character_id TEXT REFERENCES characters (id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TABLE lora_uploads (
        id TEXT PRIMARY KEY,
        lora_id TEXT NOT NULL REFERENCES loras (id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        reference TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        UNIQUE (lora_id, provider)
    );
    CREATE TABLE job_loras (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        lora_id TEXT NOT NULL,
        name TEXT NOT NULL,
        scale REAL NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX job_loras_job ON job_loras (job_id);
    CREATE INDEX job_loras_lora ON job_loras (lora_id);
    CREATE TABLE trainings (
        id TEXT PRIMARY KEY,
        character_id TEXT REFERENCES characters (id) ON DELETE SET NULL,
        provider TEXT NOT NULL,
        trainer TEXT NOT NULL,
        name TEXT NOT NULL,
        trigger_word TEXT NOT NULL,
        base_family TEXT NOT NULL,
        state TEXT NOT NULL,
        request TEXT NOT NULL DEFAULT '{}',
        estimate_usd REAL,
        error TEXT,
        lora_id TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );",
    // Phase 9: chains (steps as JSON) and their runs (a snapshot of the steps plus per-step state), run
    // step by step by the core so a run can be cancelled and resumed (chains.rs).
    "CREATE TABLE chains (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        steps TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TABLE chain_runs (
        id TEXT PRIMARY KEY,
        chain_id TEXT,
        name TEXT NOT NULL,
        project TEXT,
        state TEXT NOT NULL,
        steps TEXT NOT NULL,
        states TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );",
    // Feedback H: SVG assets (files in the router library) with their size and origin (svg/mod.rs).
    "CREATE TABLE svg_assets (
        id TEXT PRIMARY KEY,
        asset_id TEXT NOT NULL UNIQUE,
        width REAL NOT NULL,
        height REAL NOT NULL,
        view_box TEXT,
        elements INTEGER NOT NULL,
        source TEXT NOT NULL,
        parent_asset_id TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );",
    // Fix ghost jobs: router v0.1.0 cannot delete a job, so the jobs removed from the timeline are
    // remembered here and left out of the library (library::merge).
    "CREATE TABLE dismissed_jobs (
        job_id TEXT PRIMARY KEY,
        at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );",
    // Spend ledger (spend.rs): one row per paid action; `at` in unix seconds for local-day sums.
    "CREATE TABLE spend (
        key TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        category TEXT NOT NULL,
        usd REAL NOT NULL,
        estimated INTEGER NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX spend_at ON spend (at);",
    // Trash (trash.rs): deleted assets stay in the router until the trash is emptied. `kind` is
    // `removed` (file left in place) or `file` (moved to `trash_path`); `snapshot` is the library item.
    "CREATE TABLE trash (
        asset_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        original_path TEXT NOT NULL,
        trash_path TEXT,
        deleted_at INTEGER NOT NULL,
        snapshot TEXT NOT NULL
    );",
    // MCP server (mcp.rs): jobs started over MCP, for the daily MCP limit, the ledger's source, tags
    // set when the job finishes and the client name in the Inspector. `at` in unix seconds.
    "CREATE TABLE mcp_jobs (
        job_id TEXT PRIMARY KEY,
        client TEXT NOT NULL,
        at INTEGER NOT NULL,
        estimate_usd REAL NOT NULL,
        tags TEXT NOT NULL DEFAULT '[]',
        finished INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX mcp_jobs_at ON mcp_jobs (at);",
    // Chat (chat.rs): conversations with the chat LLM; messages keep their content (text, tool calls,
    // question) and plan as JSON; a message's results are linked for "from chat" in the Library.
    // Times in unix milliseconds.
    "CREATE TABLE chats (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        provider_id TEXT,
        model TEXT,
        quality TEXT NOT NULL DEFAULT 'balanced',
        pinned TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE TABLE chat_messages (
        id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        plan_id TEXT UNIQUE,
        plan TEXT,
        plan_status TEXT,
        job_ids TEXT NOT NULL DEFAULT '[]',
        cost_usd REAL,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX chat_messages_chat ON chat_messages (chat_id, seq);
    CREATE TABLE chat_message_assets (
        message_id TEXT NOT NULL,
        asset_id TEXT NOT NULL,
        PRIMARY KEY (message_id, asset_id)
    );
    CREATE INDEX chat_message_assets_asset ON chat_message_assets (asset_id);",
    // Chat thinking setting (`off` … `max`); NULL until the user picks one.
    "ALTER TABLE chats ADD COLUMN thinking TEXT;",
    // Templates (templates.rs): brand kits and templates as JSON (`data`) with their name for lookups;
    // user fonts (fonts.rs) are files in `fonts/` below the app data dir. Times in unix milliseconds.
    "CREATE TABLE brands (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE TABLE templates (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        data TEXT NOT NULL,
        starter TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE TABLE fonts (
        id TEXT PRIMARY KEY,
        family TEXT NOT NULL,
        file TEXT NOT NULL,
        added_at INTEGER NOT NULL
    );",
    // Fonts installed from the online catalog: several files (subsets, weights) per font, and where
    // they came from (`fontsource:<id>`).
    "ALTER TABLE fonts ADD COLUMN faces TEXT NOT NULL DEFAULT '';
    ALTER TABLE fonts ADD COLUMN source TEXT NOT NULL DEFAULT '';",
    // LoRA wizard work in progress, one per character (JSON from src/loras/wizard-draft.ts); gone
    // with the character. `updated_at` in unix milliseconds.
    "CREATE TABLE lora_drafts (
        character_id TEXT PRIMARY KEY REFERENCES characters (id) ON DELETE CASCADE,
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL
    );",
    // Data import (data_transfer.rs): what the router loses when it restores a job from a file (cost,
    // the job's and the asset's time; unix seconds) and the job itself for files without embedded
    // metadata. Read by the library, never by the spend ledger.
    "CREATE TABLE imported_jobs (
        job_id TEXT PRIMARY KEY,
        provider TEXT,
        model TEXT,
        cost REAL,
        cost_unit TEXT,
        created_at INTEGER,
        data TEXT NOT NULL
    );
    CREATE TABLE imported_assets (
        asset_id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL
    );",
    // Models page: starred models, shown first in every model picker. `kind` is `media` or `text`
    // (normalised name / text base model) or `text-variant` (one exact id); see model-marks.ts.
    "CREATE TABLE model_favorites (
        kind TEXT NOT NULL,
        key TEXT NOT NULL,
        at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        PRIMARY KEY (kind, key)
    );",
    // Activity log (activity.rs, docs/activity.md): one row per user action, its steps in order.
    // Times in unix milliseconds; `request`/`trace` are redacted JSON, `meta` the core's bookkeeping.
    "CREATE TABLE activities (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        source TEXT NOT NULL,
        title TEXT,
        state TEXT NOT NULL,
        project TEXT,
        provider TEXT,
        model TEXT,
        count INTEGER NOT NULL DEFAULT 1,
        job_ids TEXT NOT NULL DEFAULT '[]',
        outputs TEXT NOT NULL DEFAULT '[]',
        cost_usd REAL,
        cost_estimated INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        error_step TEXT,
        links TEXT,
        dismissed INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        finished_at INTEGER,
        request TEXT,
        trace TEXT,
        meta TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX activities_created ON activities (created_at);
    CREATE INDEX activities_state ON activities (state);
    CREATE TABLE activity_steps (
        activity_id TEXT NOT NULL REFERENCES activities (id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        key TEXT NOT NULL,
        params TEXT,
        state TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        fraction REAL,
        detail TEXT,
        job_id TEXT,
        PRIMARY KEY (activity_id, seq)
    );",
    // Editor documents (src/features/editor/document.ts, docs/editor.md): a draft until a render is
    // saved (`saved_asset_id`). Pixel files live in `<app data>/editor/<id>/`. Assets live in the
    // router, so there is no owner row to cascade from; deleting a document removes its folder.
    "CREATE TABLE editor_documents (
        id TEXT PRIMARY KEY,
        source_asset_id TEXT,
        saved_asset_id TEXT,
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX editor_documents_source ON editor_documents (source_asset_id);",
];

const NOW: &str = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

/// One lineage edge with the role the source played (`first`, `last`, `reference`, `style`).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub source_asset_id: String,
    pub role: String,
    pub slot_field: Option<String>,
}

pub fn add_job_threads(
    conn: &Connection,
    job_id: &str,
    threads: &[Thread],
) -> rusqlite::Result<()> {
    for t in threads {
        conn.execute(
            "INSERT INTO job_threads (id, job_id, source_asset_id, role, slot_field) VALUES (?1, ?2, ?3, ?4, ?5)",
            (uuid::Uuid::new_v4().to_string(), job_id, &t.source_asset_id, &t.role, &t.slot_field),
        )?;
    }
    Ok(())
}

/// Records the roles once a job's outputs exist, so they stay attached to the assets.
pub fn add_thread_roles(
    conn: &Connection,
    result: &str,
    threads: &[Thread],
) -> rusqlite::Result<()> {
    for t in threads {
        conn.execute(
            "INSERT INTO thread_roles (id, source_asset_id, result_asset_id, role, slot_field) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (source_asset_id, result_asset_id, slot_field) DO UPDATE SET role = excluded.role,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
            (uuid::Uuid::new_v4().to_string(), &t.source_asset_id, result, &t.role, &t.slot_field),
        )?;
    }
    Ok(())
}

/// All stored roles: by result asset id and by job id.
pub type Roles = (
    std::collections::HashMap<String, Vec<Thread>>,
    std::collections::HashMap<String, Vec<Thread>>,
);

pub fn roles(conn: &Connection) -> rusqlite::Result<Roles> {
    let mut by_asset: std::collections::HashMap<String, Vec<Thread>> = Default::default();
    let mut by_job: std::collections::HashMap<String, Vec<Thread>> = Default::default();
    for (sql, map) in [
        (
            "SELECT result_asset_id, source_asset_id, role, slot_field FROM thread_roles",
            &mut by_asset,
        ),
        (
            "SELECT job_id, source_asset_id, role, slot_field FROM job_threads",
            &mut by_job,
        ),
    ] {
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                Thread {
                    source_asset_id: r.get(1)?,
                    role: r.get(2)?,
                    slot_field: r.get(3)?,
                },
            ))
        })?;
        for row in rows {
            let (k, t) = row?;
            map.entry(k).or_default().push(t);
        }
    }
    Ok((by_asset, by_job))
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub name: String,
    pub budget_usd: Option<f64>,
}

pub fn dismiss_jobs(conn: &Connection, ids: &[String]) -> rusqlite::Result<()> {
    for id in ids {
        conn.execute(
            "INSERT OR IGNORE INTO dismissed_jobs (job_id) VALUES (?1)",
            [id],
        )?;
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Favorite {
    pub kind: String,
    pub key: String,
}

pub fn favorites(conn: &Connection) -> rusqlite::Result<Vec<Favorite>> {
    conn.prepare("SELECT kind, key FROM model_favorites ORDER BY at, key")?
        .query_map([], |r| {
            Ok(Favorite {
                kind: r.get(0)?,
                key: r.get(1)?,
            })
        })?
        .collect()
}

pub fn set_favorite(conn: &Connection, kind: &str, key: &str, on: bool) -> Result<(), String> {
    if !matches!(kind, "media" | "text" | "text-variant")
        || key.trim().is_empty()
        || key.len() > 200
    {
        return Err("invalid favorite".into());
    }
    let sql = if on {
        "INSERT OR IGNORE INTO model_favorites (kind, key) VALUES (?1, ?2)"
    } else {
        "DELETE FROM model_favorites WHERE kind = ?1 AND key = ?2"
    };
    conn.execute(sql, [kind, key])
        .map(|_| ())
        .map_err(|e| e.to_string())
}

pub fn dismissed_jobs(conn: &Connection) -> rusqlite::Result<HashSet<String>> {
    conn.prepare("SELECT job_id FROM dismissed_jobs")?
        .query_map([], |r| r.get(0))?
        .collect()
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashRow {
    pub asset_id: String,
    pub kind: String,
    pub original_path: String,
    pub trash_path: Option<String>,
    /// Unix milliseconds.
    pub deleted_at: i64,
    pub snapshot: String,
}

pub fn trash(conn: &Connection) -> rusqlite::Result<Vec<TrashRow>> {
    conn.prepare(
        "SELECT asset_id, kind, original_path, trash_path, deleted_at, snapshot FROM trash
         ORDER BY deleted_at DESC",
    )?
    .query_map([], |r| {
        Ok(TrashRow {
            asset_id: r.get(0)?,
            kind: r.get(1)?,
            original_path: r.get(2)?,
            trash_path: r.get(3)?,
            deleted_at: r.get(4)?,
            snapshot: r.get(5)?,
        })
    })?
    .collect()
}

pub fn trashed_ids(conn: &Connection) -> rusqlite::Result<HashSet<String>> {
    conn.prepare("SELECT asset_id FROM trash")?
        .query_map([], |r| r.get(0))?
        .collect()
}

pub fn put_trash(conn: &Connection, row: &TrashRow) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO trash (asset_id, kind, original_path, trash_path, deleted_at, snapshot)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        (
            &row.asset_id,
            &row.kind,
            &row.original_path,
            &row.trash_path,
            row.deleted_at,
            &row.snapshot,
        ),
    )?;
    Ok(())
}

pub fn drop_trash(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM trash WHERE asset_id = ?1", [id])?;
    Ok(())
}

/// Removes character images by (character id, asset id): assets the router no longer has.
pub fn drop_character_images(conn: &Connection, gone: &[(String, String)]) -> rusqlite::Result<()> {
    for (character, asset) in gone {
        conn.execute(
            "DELETE FROM character_images WHERE character_id = ?1 AND asset_id = ?2",
            [character, asset],
        )?;
    }
    Ok(())
}

/// Removes an asset from every character (the asset was deleted for good).
pub fn drop_asset_from_characters(conn: &Connection, asset: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM character_images WHERE asset_id = ?1", [asset])?;
    Ok(())
}

pub fn projects(conn: &Connection) -> rusqlite::Result<Vec<Project>> {
    let mut stmt = conn.prepare("SELECT name, budget_usd FROM projects ORDER BY name")?;
    stmt.query_map([], |r| {
        Ok(Project {
            name: r.get(0)?,
            budget_usd: r.get(1)?,
        })
    })?
    .collect()
}

pub fn add_project(conn: &Connection, name: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO projects (id, name) VALUES (?1, ?2) ON CONFLICT (name) DO NOTHING",
        (uuid::Uuid::new_v4().to_string(), name),
    )?;
    Ok(())
}

pub fn set_project_budget(conn: &Connection, name: &str, usd: Option<f64>) -> rusqlite::Result<()> {
    add_project(conn, name)?;
    conn.execute(
        "UPDATE projects SET budget_usd = ?2, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE name = ?1",
        (name, usd),
    )?;
    Ok(())
}

/// Moves a project record (budget) to a new name; a missing record is no error.
pub fn rename_project(conn: &Connection, from: &str, to: &str) -> rusqlite::Result<()> {
    if from.eq_ignore_ascii_case(to) {
        conn.execute("UPDATE projects SET name = ?2 WHERE name = ?1", (from, to))?;
        return Ok(());
    }
    conn.execute(
        "UPDATE OR IGNORE projects SET name = ?2, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE name = ?1",
        (from, to),
    )?;
    conn.execute("DELETE FROM projects WHERE name = ?1", [from])?;
    Ok(())
}

pub fn delete_project(conn: &Connection, name: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM projects WHERE name = ?1", [name])?;
    Ok(())
}

/// Imported job data by job id (`data` parsed) and imported asset times by asset id (unix seconds).
#[derive(Debug, Default)]
pub struct Imported {
    pub jobs: std::collections::HashMap<String, serde_json::Value>,
    pub assets: std::collections::HashMap<String, i64>,
}

pub fn imported(conn: &Connection) -> rusqlite::Result<Imported> {
    let mut out = Imported::default();
    let mut stmt = conn.prepare("SELECT job_id, data FROM imported_jobs")?;
    for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (id, data) = row?;
        if let Ok(v) = serde_json::from_str(&data) {
            out.jobs.insert(id, v);
        }
    }
    let mut stmt = conn.prepare("SELECT asset_id, created_at FROM imported_assets")?;
    for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
        let (id, at) = row?;
        out.assets.insert(id, at);
    }
    Ok(out)
}

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let mut conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", true)?;
    migrate(&mut conn)?;
    Ok(conn)
}

fn migrate(conn: &mut Connection) -> rusqlite::Result<()> {
    let done: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(done as usize) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", i as i64 + 1)?;
        tx.commit()?;
    }
    Ok(())
}

pub fn settings(conn: &Connection) -> rusqlite::Result<BTreeMap<String, String>> {
    let mut stmt = conn.prepare("SELECT key, value FROM settings")?;
    stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect()
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO settings (id, key, value) VALUES (?1, ?2, ?3)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
        (uuid::Uuid::new_v4().to_string(), key, value),
    )?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmEndpoint {
    pub id: String,
    pub name: String,
    pub base_url: String,
}

pub fn llm_endpoints(conn: &Connection) -> rusqlite::Result<Vec<LlmEndpoint>> {
    let mut stmt = conn.prepare("SELECT id, name, base_url FROM llm_endpoints ORDER BY name")?;
    stmt.query_map([], |r| {
        Ok(LlmEndpoint {
            id: r.get(0)?,
            name: r.get(1)?,
            base_url: r.get(2)?,
        })
    })?
    .collect()
}

pub fn add_llm_endpoint(conn: &Connection, name: &str, base_url: &str) -> rusqlite::Result<String> {
    let id = format!("custom-{}", uuid::Uuid::new_v4());
    conn.execute(
        "INSERT INTO llm_endpoints (id, name, base_url) VALUES (?1, ?2, ?3)",
        (&id, name, base_url),
    )?;
    Ok(id)
}

pub fn delete_llm_endpoint(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM llm_endpoints WHERE id = ?1", [id])?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmTask {
    pub task: String,
    pub provider_id: String,
    pub model: String,
}

pub fn llm_tasks(conn: &Connection) -> rusqlite::Result<Vec<LlmTask>> {
    let mut stmt = conn.prepare("SELECT task, provider_id, model FROM llm_tasks ORDER BY task")?;
    stmt.query_map([], |r| {
        Ok(LlmTask {
            task: r.get(0)?,
            provider_id: r.get(1)?,
            model: r.get(2)?,
        })
    })?
    .collect()
}

pub fn set_llm_task(
    conn: &Connection,
    task: &str,
    provider: &str,
    model: &str,
) -> rusqlite::Result<()> {
    conn.execute(
        &format!(
            "INSERT INTO llm_tasks (id, task, provider_id, model) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (task) DO UPDATE SET provider_id = excluded.provider_id, model = excluded.model,
               updated_at = {NOW}"
        ),
        (uuid::Uuid::new_v4().to_string(), task, provider, model),
    )?;
    Ok(())
}

/// Manual "reads images" flags of one provider, by model id.
pub fn llm_vision(conn: &Connection, provider: &str) -> rusqlite::Result<BTreeMap<String, bool>> {
    let mut stmt = conn.prepare("SELECT model, vision FROM llm_vision WHERE provider_id = ?1")?;
    stmt.query_map([provider], |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0)))?
        .collect()
}

pub fn set_llm_vision(
    conn: &Connection,
    provider: &str,
    model: &str,
    vision: bool,
) -> rusqlite::Result<()> {
    conn.execute(
        &format!(
            "INSERT INTO llm_vision (id, provider_id, model, vision) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (provider_id, model) DO UPDATE SET vision = excluded.vision, updated_at = {NOW}"
        ),
        (uuid::Uuid::new_v4().to_string(), provider, model, vision as i64),
    )?;
    Ok(())
}

pub fn prompt_overrides(conn: &Connection) -> rusqlite::Result<BTreeMap<String, String>> {
    let mut stmt = conn.prepare("SELECT prompt_id, text FROM prompt_overrides")?;
    stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect()
}

/// `None` deletes the override, so the bundled default applies again.
pub fn set_prompt_override(
    conn: &Connection,
    prompt_id: &str,
    text: Option<&str>,
) -> rusqlite::Result<()> {
    match text {
        Some(t) => conn.execute(
            &format!(
                "INSERT INTO prompt_overrides (id, prompt_id, text) VALUES (?1, ?2, ?3)
                 ON CONFLICT (prompt_id) DO UPDATE SET text = excluded.text, updated_at = {NOW}"
            ),
            (uuid::Uuid::new_v4().to_string(), prompt_id, t),
        )?,
        None => conn.execute(
            "DELETE FROM prompt_overrides WHERE prompt_id = ?1",
            [prompt_id],
        )?,
    };
    Ok(())
}

/// A LoRA wizard draft; `data` is opaque JSON owned by the frontend.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoraDraft {
    pub character_id: String,
    pub data: String,
    pub updated_at: i64,
}

pub fn lora_drafts(conn: &Connection) -> rusqlite::Result<Vec<LoraDraft>> {
    let mut stmt = conn.prepare(
        "SELECT character_id, data, updated_at FROM lora_drafts ORDER BY updated_at DESC",
    )?;
    stmt.query_map([], |r| {
        Ok(LoraDraft {
            character_id: r.get(0)?,
            data: r.get(1)?,
            updated_at: r.get(2)?,
        })
    })?
    .collect()
}

pub fn put_lora_draft(
    conn: &Connection,
    character_id: &str,
    data: &str,
    at: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO lora_drafts (character_id, data, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (character_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
        (character_id, data, at),
    )?;
    Ok(())
}

/// An editor document; `data` (the document JSON) only when asked for.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorDoc {
    pub id: String,
    pub source_asset_id: Option<String>,
    pub saved_asset_id: Option<String>,
    pub updated_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
}

fn editor_doc_row(r: &rusqlite::Row<'_>, with_data: bool) -> rusqlite::Result<EditorDoc> {
    Ok(EditorDoc {
        id: r.get(0)?,
        source_asset_id: r.get(1)?,
        saved_asset_id: r.get(2)?,
        updated_at: r.get(3)?,
        data: if with_data { Some(r.get(4)?) } else { None },
    })
}

/// Every editor document without its data, newest first.
pub fn editor_docs(conn: &Connection) -> rusqlite::Result<Vec<EditorDoc>> {
    let mut stmt = conn.prepare(
        "SELECT id, source_asset_id, saved_asset_id, updated_at FROM editor_documents
         ORDER BY updated_at DESC",
    )?;
    stmt.query_map([], |r| editor_doc_row(r, false))?.collect()
}

pub fn editor_doc(conn: &Connection, id: &str) -> rusqlite::Result<Option<EditorDoc>> {
    conn.query_row(
        "SELECT id, source_asset_id, saved_asset_id, updated_at, data FROM editor_documents
         WHERE id = ?1",
        [id],
        |r| editor_doc_row(r, true),
    )
    .optional()
}

/// Inserts or updates a document's data; the saved asset stays as it is.
pub fn put_editor_doc(
    conn: &Connection,
    id: &str,
    source: Option<&str>,
    data: &str,
    at: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO editor_documents (id, source_asset_id, data, updated_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (id) DO UPDATE SET source_asset_id = excluded.source_asset_id,
           data = excluded.data, updated_at = excluded.updated_at",
        (id, source, data, at),
    )?;
    Ok(())
}

pub fn set_editor_doc_saved(conn: &Connection, id: &str, asset: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE editor_documents SET saved_asset_id = ?2 WHERE id = ?1",
        (id, asset),
    )?;
    Ok(())
}

pub fn drop_editor_doc(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM editor_documents WHERE id = ?1", [id])?;
    Ok(())
}

pub fn drop_lora_draft(conn: &Connection, character_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM lora_drafts WHERE character_id = ?1",
        [character_id],
    )?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterImage {
    pub view: String,
    pub asset_id: String,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Character {
    pub id: String,
    pub name: String,
    pub ref_name: String,
    pub description: String,
    pub images: Vec<CharacterImage>,
    pub updated_at: String,
}

pub fn characters(conn: &Connection) -> rusqlite::Result<Vec<Character>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, ref_name, description, updated_at FROM characters ORDER BY updated_at DESC",
    )?;
    let mut out: Vec<Character> = stmt
        .query_map([], |r| {
            Ok(Character {
                id: r.get(0)?,
                name: r.get(1)?,
                ref_name: r.get(2)?,
                description: r.get(3)?,
                updated_at: r.get(4)?,
                images: Vec::new(),
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut stmt =
        conn.prepare("SELECT character_id, view, asset_id FROM character_images ORDER BY rowid")?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            CharacterImage {
                view: r.get(1)?,
                asset_id: r.get(2)?,
            },
        ))
    })?;
    for row in rows {
        let (id, img) = row?;
        if let Some(c) = out.iter_mut().find(|c| c.id == id) {
            c.images.push(img);
        }
    }
    Ok(out)
}

/// Creates or updates a character (by id) and replaces its images. Returns the id.
pub fn save_character(
    conn: &mut Connection,
    id: Option<&str>,
    name: &str,
    ref_name: &str,
    description: &str,
    images: &[CharacterImage],
) -> rusqlite::Result<String> {
    let tx = conn.transaction()?;
    let id = match id {
        Some(id) => {
            tx.execute(
                &format!(
                    "UPDATE characters SET name = ?2, ref_name = ?3, description = ?4, updated_at = {NOW} WHERE id = ?1"
                ),
                (id, name, ref_name, description),
            )?;
            id.to_owned()
        }
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO characters (id, name, ref_name, description) VALUES (?1, ?2, ?3, ?4)",
                (&id, name, ref_name, description),
            )?;
            id
        }
    };
    tx.execute(
        "DELETE FROM character_images WHERE character_id = ?1",
        [&id],
    )?;
    for img in images {
        tx.execute(
            "INSERT INTO character_images (id, character_id, asset_id, view) VALUES (?1, ?2, ?3, ?4)",
            (uuid::Uuid::new_v4().to_string(), &id, &img.asset_id, &img.view),
        )?;
    }
    tx.commit()?;
    Ok(id)
}

pub fn delete_character(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM characters WHERE id = ?1", [id])?;
    Ok(())
}

/// One LoRA library entry. `source_kind`: `url` (`url`), `localFile` (`file_*`, copied into the app
/// data dir) or `providerRef` (`provider` + `provider_ref`, a LoRA that already lives at a provider).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lora {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub base_family: String,
    pub source_kind: String,
    pub url: Option<String>,
    pub file_name: Option<String>,
    pub file_path: Option<String>,
    pub file_size: Option<i64>,
    pub router_asset_id: Option<String>,
    pub provider: Option<String>,
    pub provider_ref: Option<String>,
    #[serde(default)]
    pub trigger_words: Vec<String>,
    pub default_scale: f64,
    pub preview_asset_id: Option<String>,
    #[serde(default)]
    pub notes: String,
    pub character_id: Option<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

/// What the LoRA page can change after adding.
#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoraEdit {
    pub name: String,
    pub base_family: String,
    pub trigger_words: Vec<String>,
    pub default_scale: f64,
    pub preview_asset_id: Option<String>,
    pub notes: String,
    pub character_id: Option<String>,
}

const LORA_COLS: &str = "id, name, base_family, source_kind, url, file_name, file_path, file_size, router_asset_id, provider, provider_ref, trigger_words, default_scale, preview_asset_id, notes, character_id, created_at, updated_at";

fn lora_row(r: &rusqlite::Row) -> rusqlite::Result<Lora> {
    let words: String = r.get(11)?;
    Ok(Lora {
        id: r.get(0)?,
        name: r.get(1)?,
        base_family: r.get(2)?,
        source_kind: r.get(3)?,
        url: r.get(4)?,
        file_name: r.get(5)?,
        file_path: r.get(6)?,
        file_size: r.get(7)?,
        router_asset_id: r.get(8)?,
        provider: r.get(9)?,
        provider_ref: r.get(10)?,
        trigger_words: serde_json::from_str(&words).unwrap_or_default(),
        default_scale: r.get(12)?,
        preview_asset_id: r.get(13)?,
        notes: r.get(14)?,
        character_id: r.get(15)?,
        created_at: r.get(16)?,
        updated_at: r.get(17)?,
    })
}

pub fn loras(conn: &Connection) -> rusqlite::Result<Vec<Lora>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {LORA_COLS} FROM loras ORDER BY name COLLATE NOCASE"
    ))?;
    stmt.query_map([], lora_row)?.collect()
}

pub fn lora(conn: &Connection, id: &str) -> rusqlite::Result<Option<Lora>> {
    let mut stmt = conn.prepare(&format!("SELECT {LORA_COLS} FROM loras WHERE id = ?1"))?;
    let mut rows = stmt.query_map([id], lora_row)?;
    rows.next().transpose()
}

/// Inserts a new entry (a fresh UUID when `id` is empty) and returns its id.
pub fn insert_lora(conn: &Connection, l: &Lora) -> rusqlite::Result<String> {
    let id = if l.id.is_empty() {
        uuid::Uuid::new_v4().to_string()
    } else {
        l.id.clone()
    };
    conn.execute(
        "INSERT INTO loras (id, name, base_family, source_kind, url, file_name, file_path, file_size,
           router_asset_id, provider, provider_ref, trigger_words, default_scale, preview_asset_id, notes, character_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        rusqlite::params![
            id,
            l.name,
            l.base_family,
            l.source_kind,
            l.url,
            l.file_name,
            l.file_path,
            l.file_size,
            l.router_asset_id,
            l.provider,
            l.provider_ref,
            serde_json::to_string(&l.trigger_words).unwrap_or_else(|_| "[]".into()),
            l.default_scale,
            l.preview_asset_id,
            l.notes,
            l.character_id,
        ],
    )?;
    Ok(id)
}

pub fn update_lora(conn: &Connection, id: &str, e: &LoraEdit) -> rusqlite::Result<usize> {
    conn.execute(
        &format!(
            "UPDATE loras SET name = ?2, base_family = ?3, trigger_words = ?4, default_scale = ?5,
               preview_asset_id = ?6, notes = ?7, character_id = ?8, updated_at = {NOW} WHERE id = ?1"
        ),
        rusqlite::params![
            id,
            e.name,
            e.base_family,
            serde_json::to_string(&e.trigger_words).unwrap_or_else(|_| "[]".into()),
            e.default_scale,
            e.preview_asset_id,
            e.notes,
            e.character_id,
        ],
    )
}

/// A trained LoRA's weights were replaced (another checkpoint): new size and note; a router copy of
/// the old file is forgotten.
pub fn set_lora_file(conn: &Connection, id: &str, size: i64, notes: &str) -> rusqlite::Result<()> {
    conn.execute(
        &format!(
            "UPDATE loras SET file_size = ?2, notes = ?3, router_asset_id = NULL, updated_at = {NOW} WHERE id = ?1"
        ),
        rusqlite::params![id, size, notes],
    )?;
    Ok(())
}

pub fn set_lora_router_asset(conn: &Connection, id: &str, asset: &str) -> rusqlite::Result<()> {
    conn.execute(
        &format!("UPDATE loras SET router_asset_id = ?2, updated_at = {NOW} WHERE id = ?1"),
        (id, asset),
    )?;
    Ok(())
}

pub fn delete_lora(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM loras WHERE id = ?1", [id])?;
    Ok(())
}

/// The cached provider reference of a LoRA and its expiry (unix seconds), expired or not.
pub fn upload_of(
    conn: &Connection,
    lora_id: &str,
    provider: &str,
) -> rusqlite::Result<Option<(String, i64)>> {
    let mut stmt = conn.prepare(
        "SELECT reference, expires_at FROM lora_uploads WHERE lora_id = ?1 AND provider = ?2",
    )?;
    let mut rows = stmt.query_map((lora_id, provider), |r| Ok((r.get(0)?, r.get(1)?)))?;
    rows.next().transpose()
}

pub fn put_upload(
    conn: &Connection,
    lora_id: &str,
    provider: &str,
    reference: &str,
    expires_at: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        &format!(
            "INSERT INTO lora_uploads (id, lora_id, provider, reference, expires_at) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (lora_id, provider) DO UPDATE SET reference = excluded.reference,
               expires_at = excluded.expires_at, updated_at = {NOW}"
        ),
        (uuid::Uuid::new_v4().to_string(), lora_id, provider, reference, expires_at),
    )?;
    Ok(())
}

/// A LoRA as one job used it (name kept, so the Inspector still shows it after the entry is gone).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobLora {
    pub lora_id: String,
    pub name: String,
    pub scale: f64,
}

pub fn add_job_loras(conn: &Connection, job_id: &str, loras: &[JobLora]) -> rusqlite::Result<()> {
    for l in loras {
        conn.execute(
            "INSERT INTO job_loras (id, job_id, lora_id, name, scale) VALUES (?1, ?2, ?3, ?4, ?5)",
            (
                uuid::Uuid::new_v4().to_string(),
                job_id,
                &l.lora_id,
                &l.name,
                l.scale,
            ),
        )?;
    }
    Ok(())
}

/// LoRAs per job id.
pub fn job_loras(
    conn: &Connection,
) -> rusqlite::Result<std::collections::HashMap<String, Vec<JobLora>>> {
    let mut out: std::collections::HashMap<String, Vec<JobLora>> = Default::default();
    let mut stmt =
        conn.prepare("SELECT job_id, lora_id, name, scale FROM job_loras ORDER BY rowid")?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            JobLora {
                lora_id: r.get(1)?,
                name: r.get(2)?,
                scale: r.get(3)?,
            },
        ))
    })?;
    for row in rows {
        let (job, l) = row?;
        out.entry(job).or_default().push(l);
    }
    Ok(out)
}

/// One LoRA training run. `state`: see `training::State`; `request` holds the provider's ids and URLs.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Training {
    pub id: String,
    pub character_id: Option<String>,
    pub provider: String,
    pub trainer: String,
    pub name: String,
    pub trigger_word: String,
    pub base_family: String,
    pub state: String,
    pub request: serde_json::Value,
    pub estimate_usd: Option<f64>,
    pub error: Option<String>,
    pub lora_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

const TRAINING_COLS: &str = "id, character_id, provider, trainer, name, trigger_word, base_family, state, request, estimate_usd, error, lora_id, created_at, updated_at";

fn training_row(r: &rusqlite::Row) -> rusqlite::Result<Training> {
    let req: String = r.get(8)?;
    Ok(Training {
        id: r.get(0)?,
        character_id: r.get(1)?,
        provider: r.get(2)?,
        trainer: r.get(3)?,
        name: r.get(4)?,
        trigger_word: r.get(5)?,
        base_family: r.get(6)?,
        state: r.get(7)?,
        request: serde_json::from_str(&req).unwrap_or_default(),
        estimate_usd: r.get(9)?,
        error: r.get(10)?,
        lora_id: r.get(11)?,
        created_at: r.get(12)?,
        updated_at: r.get(13)?,
    })
}

pub fn trainings(conn: &Connection) -> rusqlite::Result<Vec<Training>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {TRAINING_COLS} FROM trainings ORDER BY created_at DESC"
    ))?;
    stmt.query_map([], training_row)?.collect()
}

pub fn training(conn: &Connection, id: &str) -> rusqlite::Result<Option<Training>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {TRAINING_COLS} FROM trainings WHERE id = ?1"
    ))?;
    let mut rows = stmt.query_map([id], training_row)?;
    rows.next().transpose()
}

pub fn save_training(conn: &Connection, t: &Training) -> rusqlite::Result<()> {
    conn.execute(
        &format!(
            "INSERT INTO trainings (id, character_id, provider, trainer, name, trigger_word, base_family, state, request, estimate_usd, error, lora_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT (id) DO UPDATE SET state = excluded.state, request = excluded.request,
               error = excluded.error, lora_id = excluded.lora_id, updated_at = {NOW}"
        ),
        rusqlite::params![
            t.id,
            t.character_id,
            t.provider,
            t.trainer,
            t.name,
            t.trigger_word,
            t.base_family,
            t.state,
            t.request.to_string(),
            t.estimate_usd,
            t.error,
            t.lora_id,
        ],
    )?;
    crate::spend::record_training(conn, t)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_fresh_and_reopens() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app.db");
        let conn = open(&path).unwrap();
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(version as usize, MIGRATIONS.len());

        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO thread_roles (id, source_asset_id, result_asset_id, role, slot_field)
             VALUES (?1, 'a', 'b', 'start_frame', 'image')",
            [&id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO settings (id, key, value) VALUES (?1, 'k', 'v')",
            [&id],
        )
        .unwrap();
        drop(conn);

        let conn = open(&path).unwrap();
        let updated: String = conn
            .query_row(
                "SELECT updated_at FROM thread_roles WHERE id = ?1",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(updated.ends_with('Z'), "{updated}");
    }

    #[test]
    fn migrates_from_version_one() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app.db");
        {
            let mut conn = Connection::open(&path).unwrap();
            let tx = conn.transaction().unwrap();
            tx.execute_batch(MIGRATIONS[0]).unwrap();
            tx.pragma_update(None, "user_version", 1).unwrap();
            tx.commit().unwrap();
            conn.execute(
                "INSERT INTO settings (id, key, value) VALUES ('x', 'catalog.hideExplicit', 'true')",
                [],
            )
            .unwrap();
        }
        let conn = open(&path).unwrap();
        assert_eq!(settings(&conn).unwrap()["catalog.hideExplicit"], "true");
        let t = Thread {
            source_asset_id: "src".into(),
            role: "first".into(),
            slot_field: Some("frame_images".into()),
        };
        add_job_threads(&conn, "job1", std::slice::from_ref(&t)).unwrap();
        add_thread_roles(&conn, "out1", std::slice::from_ref(&t)).unwrap();
        add_thread_roles(&conn, "out1", std::slice::from_ref(&t)).unwrap();
        let (by_asset, by_job) = roles(&conn).unwrap();
        assert_eq!(by_job["job1"], vec![t.clone()]);
        assert_eq!(by_asset["out1"], vec![t]);

        set_project_budget(&conn, "Night Shift", Some(2.5)).unwrap();
        add_project(&conn, "night shift").unwrap();
        add_project(&conn, "Empty").unwrap();
        assert_eq!(
            projects(&conn).unwrap(),
            vec![
                Project {
                    name: "Empty".into(),
                    budget_usd: None
                },
                Project {
                    name: "Night Shift".into(),
                    budget_usd: Some(2.5)
                },
            ]
        );
    }

    #[test]
    fn migrates_from_version_two_and_keeps_phase_5_records() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app.db");
        {
            let mut conn = Connection::open(&path).unwrap();
            let tx = conn.transaction().unwrap();
            tx.execute_batch(MIGRATIONS[0]).unwrap();
            tx.execute_batch(MIGRATIONS[1]).unwrap();
            tx.pragma_update(None, "user_version", 2).unwrap();
            tx.commit().unwrap();
            conn.execute("INSERT INTO projects (id, name) VALUES ('p', 'Night')", [])
                .unwrap();
        }
        let mut conn = open(&path).unwrap();
        assert_eq!(projects(&conn).unwrap().len(), 1);

        let id = add_llm_endpoint(&conn, "Ollama box", "http://127.0.0.1:11434/v1").unwrap();
        assert_eq!(llm_endpoints(&conn).unwrap()[0].id, id);
        delete_llm_endpoint(&conn, &id).unwrap();
        assert!(llm_endpoints(&conn).unwrap().is_empty());

        set_llm_task(&conn, "enhance", "openrouter", "a").unwrap();
        set_llm_task(&conn, "enhance", "spicyapi", "b").unwrap();
        assert_eq!(
            llm_tasks(&conn).unwrap(),
            vec![LlmTask {
                task: "enhance".into(),
                provider_id: "spicyapi".into(),
                model: "b".into()
            }]
        );

        set_llm_vision(&conn, "spicyapi", "m", true).unwrap();
        set_llm_vision(&conn, "spicyapi", "m", false).unwrap();
        assert_eq!(
            llm_vision(&conn, "spicyapi").unwrap(),
            BTreeMap::from([("m".into(), false)])
        );

        set_prompt_override(&conn, "enhance.image", Some("mine")).unwrap();
        assert_eq!(prompt_overrides(&conn).unwrap()["enhance.image"], "mine");
        set_prompt_override(&conn, "enhance.image", None).unwrap();
        assert!(
            prompt_overrides(&conn).unwrap().is_empty(),
            "reset to default"
        );

        let imgs = vec![
            CharacterImage {
                view: "face".into(),
                asset_id: "a1".into(),
            },
            CharacterImage {
                view: "body".into(),
                asset_id: "a2".into(),
            },
        ];
        let cid =
            save_character(&mut conn, None, "Mara", "char-mara", "adult woman", &imgs).unwrap();
        let swapped = vec![
            imgs[0].clone(),
            CharacterImage {
                view: "body".into(),
                asset_id: "a3".into(),
            },
        ];
        save_character(
            &mut conn,
            Some(&cid),
            "Mara",
            "char-mara",
            "adult woman",
            &swapped,
        )
        .unwrap();
        let all = characters(&conn).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].images, swapped);
        assert!(
            save_character(&mut conn, None, "mara", "char-x", "", &[]).is_err(),
            "names are unique"
        );
        delete_character(&conn, &cid).unwrap();
        assert!(characters(&conn).unwrap().is_empty());
        let left: i64 = conn
            .query_row("SELECT COUNT(*) FROM character_images", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 0, "images go with the character");
    }

    fn sample_lora(name: &str) -> Lora {
        Lora {
            id: String::new(),
            name: name.into(),
            base_family: "flux.1".into(),
            source_kind: "url".into(),
            url: Some("https://huggingface.co/a/b/resolve/main/c.safetensors".into()),
            file_name: None,
            file_path: None,
            file_size: None,
            router_asset_id: None,
            provider: None,
            provider_ref: None,
            trigger_words: vec!["mjv6".into()],
            default_scale: 0.8,
            preview_asset_id: None,
            notes: String::new(),
            character_id: None,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[test]
    fn migrates_from_version_three_and_stores_loras() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app.db");
        {
            let mut conn = Connection::open(&path).unwrap();
            let tx = conn.transaction().unwrap();
            for m in &MIGRATIONS[..3] {
                tx.execute_batch(m).unwrap();
            }
            tx.pragma_update(None, "user_version", 3).unwrap();
            tx.commit().unwrap();
        }
        let mut conn = open(&path).unwrap();
        let cid = save_character(&mut conn, None, "Mara", "Mara", "adult woman", &[]).unwrap();

        let id = insert_lora(&conn, &sample_lora("Film")).unwrap();
        assert_eq!(uuid::Uuid::parse_str(&id).unwrap().get_version_num(), 4);
        let got = lora(&conn, &id).unwrap().unwrap();
        assert_eq!(got.trigger_words, vec!["mjv6".to_string()]);
        assert!(got.updated_at.ends_with('Z'));

        let edit = LoraEdit {
            name: "Film v2".into(),
            base_family: "flux.1".into(),
            trigger_words: vec!["a".into(), "b c".into()],
            default_scale: 1.2,
            preview_asset_id: Some("asset1".into()),
            notes: "n".into(),
            character_id: Some(cid.clone()),
        };
        assert_eq!(update_lora(&conn, &id, &edit).unwrap(), 1);
        let got = lora(&conn, &id).unwrap().unwrap();
        assert_eq!(
            (
                got.name.as_str(),
                got.default_scale,
                got.trigger_words.len()
            ),
            ("Film v2", 1.2, 2)
        );
        assert!(
            conn.execute(
                "INSERT INTO loras (id, name, source_kind) VALUES ('x', 'bad', 'ftp')",
                []
            )
            .is_err(),
            "source kinds are checked"
        );

        put_upload(&conn, &id, "spicyapi", "spicy://f/old", 1_000).unwrap();
        put_upload(&conn, &id, "spicyapi", "spicy://f/new", 90_000).unwrap();
        assert_eq!(
            upload_of(&conn, &id, "spicyapi").unwrap(),
            Some(("spicy://f/new".into(), 90_000))
        );
        assert_eq!(upload_of(&conn, &id, "fal").unwrap(), None);

        let used = JobLora {
            lora_id: id.clone(),
            name: "Film v2".into(),
            scale: 0.7,
        };
        add_job_loras(&conn, "job1", std::slice::from_ref(&used)).unwrap();
        assert_eq!(job_loras(&conn).unwrap()["job1"], vec![used]);

        delete_character(&conn, &cid).unwrap();
        assert_eq!(
            lora(&conn, &id).unwrap().unwrap().character_id,
            None,
            "the LoRA stays"
        );
        delete_lora(&conn, &id).unwrap();
        assert!(loras(&conn).unwrap().is_empty());
        let left: i64 = conn
            .query_row("SELECT COUNT(*) FROM lora_uploads", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 0, "uploads go with the LoRA");
        assert_eq!(
            job_loras(&conn).unwrap()["job1"].len(),
            1,
            "job history keeps the name"
        );

        let t = Training {
            id: "t1".into(),
            character_id: None,
            provider: "fal".into(),
            trainer: "fal-ai/flux-lora-fast-training".into(),
            name: "Mara".into(),
            trigger_word: "mara_tw".into(),
            base_family: "flux.1".into(),
            state: "submitted".into(),
            request: serde_json::json!({ "request_id": "r1" }),
            estimate_usd: Some(2.0),
            error: None,
            lora_id: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        save_training(&conn, &t).unwrap();
        save_training(
            &conn,
            &Training {
                state: "succeeded".into(),
                lora_id: Some("l".into()),
                ..t
            },
        )
        .unwrap();
        let all = trainings(&conn).unwrap();
        assert_eq!((all.len(), all[0].state.as_str()), (1, "succeeded"));
        assert_eq!(all[0].request["request_id"], "r1");
    }

    #[test]
    fn dismissed_jobs_are_remembered_once() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("app.db")).unwrap();
        dismiss_jobs(&conn, &["j1".into(), "j2".into()]).unwrap();
        dismiss_jobs(&conn, &["j1".into()]).unwrap();
        assert_eq!(
            dismissed_jobs(&conn).unwrap(),
            HashSet::from(["j1".into(), "j2".into()])
        );
    }

    #[test]
    fn favorites_are_stored_once_and_removed() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("app.db")).unwrap();
        set_favorite(&conn, "media", "seedream 5.5", true).unwrap();
        set_favorite(&conn, "media", "seedream 5.5", true).unwrap();
        set_favorite(&conn, "text", "claude opus 5.5", true).unwrap();
        assert_eq!(favorites(&conn).unwrap().len(), 2);
        set_favorite(&conn, "media", "seedream 5.5", false).unwrap();
        assert_eq!(
            favorites(&conn).unwrap(),
            vec![Favorite {
                kind: "text".into(),
                key: "claude opus 5.5".into()
            }]
        );
        set_favorite(&conn, "text-variant", "lyber/deepseek-v4.1-flash", true).unwrap();
        assert_eq!(favorites(&conn).unwrap().len(), 2);
        assert!(set_favorite(&conn, "audio", "x", true).is_err());
        assert!(set_favorite(&conn, "media", " ", true).is_err());
    }

    #[test]
    fn trash_table_arrives_on_an_existing_database() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app.db");
        {
            let mut conn = Connection::open(&path).unwrap();
            let tx = conn.transaction().unwrap();
            for sql in &MIGRATIONS[..MIGRATIONS.len() - 2] {
                tx.execute_batch(sql).unwrap();
            }
            tx.pragma_update(None, "user_version", MIGRATIONS.len() as i64 - 2)
                .unwrap();
            tx.commit().unwrap();
            set_setting(&conn, "k", "v").unwrap();
        }
        let conn = open(&path).unwrap();
        assert_eq!(settings(&conn).unwrap()["k"], "v");
        let row = TrashRow {
            asset_id: "a1".into(),
            kind: "file".into(),
            original_path: "/lib/a1.png".into(),
            trash_path: Some("/trash/a1-a1.png".into()),
            deleted_at: 5,
            snapshot: "{}".into(),
        };
        put_trash(&conn, &row).unwrap();
        put_trash(&conn, &row).unwrap();
        assert_eq!(trash(&conn).unwrap(), vec![row]);
        assert_eq!(trashed_ids(&conn).unwrap(), HashSet::from(["a1".into()]));
        drop_trash(&conn, "a1").unwrap();
        assert!(trash(&conn).unwrap().is_empty());
    }

    #[test]
    fn editor_documents_upsert_keep_their_saved_asset_and_drop() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("app.db")).unwrap();
        put_editor_doc(&conn, "d1", Some("a1"), "{\"v\":1}", 5).unwrap();
        set_editor_doc_saved(&conn, "d1", "a2").unwrap();
        put_editor_doc(&conn, "d1", Some("a1"), "{\"v\":2}", 9).unwrap();
        let row = editor_doc(&conn, "d1").unwrap().unwrap();
        assert_eq!(row.saved_asset_id.as_deref(), Some("a2"));
        assert_eq!(row.data.as_deref(), Some("{\"v\":2}"));
        assert_eq!(row.updated_at, 9);
        assert_eq!(editor_docs(&conn).unwrap()[0].data, None);
        drop_editor_doc(&conn, "d1").unwrap();
        assert!(editor_doc(&conn, "d1").unwrap().is_none());
    }

    #[test]
    fn lora_drafts_upsert_and_go_with_their_character() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("app.db")).unwrap();
        conn.execute(
            "INSERT INTO characters (id, name, ref_name) VALUES ('c1', 'Mara', 'mara')",
            [],
        )
        .unwrap();
        put_lora_draft(&conn, "c1", "{\"a\":1}", 5).unwrap();
        put_lora_draft(&conn, "c1", "{\"a\":2}", 9).unwrap();
        assert_eq!(
            lora_drafts(&conn).unwrap(),
            vec![LoraDraft {
                character_id: "c1".into(),
                data: "{\"a\":2}".into(),
                updated_at: 9
            }]
        );
        assert!(put_lora_draft(&conn, "nobody", "{}", 1).is_err());
        conn.execute("DELETE FROM characters WHERE id = 'c1'", [])
            .unwrap();
        assert!(lora_drafts(&conn).unwrap().is_empty());
        drop_lora_draft(&conn, "c1").unwrap();
    }

    #[test]
    fn settings_upsert() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(&dir.path().join("app.db")).unwrap();
        set_setting(&conn, "hideExplicit", "true").unwrap();
        set_setting(&conn, "hideExplicit", "false").unwrap();
        assert_eq!(
            settings(&conn).unwrap(),
            BTreeMap::from([("hideExplicit".into(), "false".into())])
        );
    }
}
