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
];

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
