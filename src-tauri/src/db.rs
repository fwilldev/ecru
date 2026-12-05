//! `app.db`: Ecru's own SQLite database. The router's database is never touched directly.

use std::{collections::BTreeMap, path::Path};

use rusqlite::Connection;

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
];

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
