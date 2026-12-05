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
