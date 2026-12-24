//! SQLite 连接初始化、迁移执行（事务 + 失败回滚）与默认数据种子。

use chrono::Duration;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

use crate::domain::{new_id, now_utc, DEFAULT_PLATFORMS, DEFAULT_SUBJECTS};
use crate::error::{AppError, AppResult};

pub const MIGRATIONS: &[(i64, &str)] = &[(1, include_str!("../migrations/0001_initial.sql"))];

/// 当前代码支持的最高 schema 版本
pub fn latest_schema_version() -> i64 {
    MIGRATIONS.iter().map(|(v, _)| *v).max().unwrap_or(0)
}

fn configure(conn: &Connection) -> AppResult<()> {
    conn.busy_timeout(std::time::Duration::from_secs(10))?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    // 内存库不支持 WAL，忽略其结果
    let _ = conn.pragma_update(None, "journal_mode", "WAL");
    let _ = conn.pragma_update(None, "synchronous", "NORMAL");
    Ok(())
}

/// 打开（必要时创建）磁盘数据库并执行迁移 + 种子。
pub fn open_db(path: &Path) -> AppResult<Connection> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut conn = Connection::open(path)?;
    configure(&conn)?;
    run_migrations(&mut conn, MIGRATIONS)?;
    seed_defaults(&conn)?;
    Ok(conn)
}

/// 打开内存数据库（测试用）。
pub fn open_in_memory() -> AppResult<Connection> {
    let mut conn = Connection::open_in_memory()?;
    configure(&conn)?;
    run_migrations(&mut conn, MIGRATIONS)?;
    seed_defaults(&conn)?;
    Ok(conn)
}

/// 重新设置连接级 pragma（例如恢复备份后重新打开连接）。
pub fn reconnect(path: &Path) -> AppResult<Connection> {
    open_db(path)
}

pub fn schema_version(conn: &Connection) -> AppResult<i64> {
    let exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    if exists.is_none() {
        return Ok(0);
    }
    let v: Option<i64> = conn
        .query_row("SELECT MAX(version) FROM schema_migrations", [], |r| r.get(0))
        .optional()?
        .flatten();
    Ok(v.unwrap_or(0))
}

/// 依次应用未执行的迁移。每个迁移在独立事务中执行，失败整个迁移回滚并返回错误。
pub fn run_migrations(conn: &mut Connection, migrations: &[(i64, &str)]) -> AppResult<()> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);")?;
    for (version, sql) in migrations {
        let applied: Option<i64> = conn
            .query_row("SELECT version FROM schema_migrations WHERE version = ?1", params![version], |r| r.get(0))
            .optional()?;
        if applied.is_some() {
            continue;
        }
        let tx = conn.transaction()?;
        tx.execute_batch(sql)
            .map_err(|e| AppError::new("migration_failed", format!("数据库迁移 v{version} 执行失败，已回滚：{e}")))?;
        tx.execute(
            "INSERT INTO schema_migrations(version, applied_at) VALUES (?1, ?2)",
            params![version, now_utc()],
        )?;
        tx.commit()?;
    }
    Ok(())
}

/// 预置平台与科目：仅在表为空时写入，之后完全由用户增删改排序。
pub fn seed_defaults(conn: &Connection) -> AppResult<()> {
    let now = now_utc();
    let pcount: i64 = conn.query_row("SELECT COUNT(*) FROM platforms", [], |r| r.get(0))?;
    if pcount == 0 {
        for (i, name) in DEFAULT_PLATFORMS.iter().enumerate() {
            conn.execute(
                "INSERT INTO platforms(id, name, sort_index, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
                params![new_id(), name, i as i64, now],
            )?;
        }
    }
    let scount: i64 = conn.query_row("SELECT COUNT(*) FROM subjects", [], |r| r.get(0))?;
    if scount == 0 {
        for (i, name) in DEFAULT_SUBJECTS.iter().enumerate() {
            conn.execute(
                "INSERT INTO subjects(id, name, sort_index, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
                params![new_id(), name, i as i64, now],
            )?;
        }
    }
    Ok(())
}

/// 每日自动备份判断用：返回一个 UTC 时间加 8 小时（北京时间）日期字符串
pub fn local_date_string(offset_hours: i64) -> String {
    (chrono::Utc::now() + Duration::hours(offset_hours)).format("%Y-%m-%d").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_apply_once_and_are_idempotent() {
        let mut conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        run_migrations(&mut conn, MIGRATIONS).unwrap();
        let v1 = schema_version(&conn).unwrap();
        assert_eq!(v1, latest_schema_version());
        // 重复启动不报错、不重复写入
        run_migrations(&mut conn, MIGRATIONS).unwrap();
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r.get(0)).unwrap();
        assert_eq!(count, MIGRATIONS.len() as i64);
    }

    #[test]
    fn failed_migration_rolls_back() {
        let mut conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        let bad = &[(1i64, "CREATE TABLE ok_table(id TEXT PRIMARY KEY); INSERT INTO not_exist VALUES (1);")];
        let err = run_migrations(&mut conn, bad).unwrap_err();
        assert_eq!(err.code, "migration_failed");
        // 回滚后表不应存在，迁移版本也不应写入
        let exists: Option<i64> = conn
            .query_row("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ok_table'", [], |r| r.get(0))
            .optional()
            .unwrap();
        assert!(exists.is_none());
        let version: Option<i64> = conn
            .query_row("SELECT version FROM schema_migrations WHERE version=1", [], |r| r.get(0))
            .optional()
            .unwrap();
        assert!(version.is_none());
    }

    #[test]
    fn upgrade_from_v1_preserves_data_and_applies_next() {
        let mut conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        run_migrations(&mut conn, &MIGRATIONS[..1]).unwrap();
        let now = now_utc();
        conn.execute(
            "INSERT INTO platforms(id,name,sort_index,created_at,updated_at) VALUES ('p1','自定义平台',0,?1,?1)",
            params![now],
        )
        .unwrap();
        // 假设 v2 增加一个设置项表
        let v2 = &[(2i64, "CREATE TABLE future_table(id TEXT PRIMARY KEY);")];
        let all: Vec<(i64, &str)> = MIGRATIONS.iter().cloned().chain(v2.iter().cloned()).collect();
        run_migrations(&mut conn, &all).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), 2);
        let name: String = conn.query_row("SELECT name FROM platforms WHERE id='p1'", [], |r| r.get(0)).unwrap();
        assert_eq!(name, "自定义平台");
        // 旧库升级后不应重新种入默认平台
        seed_defaults(&conn).unwrap();
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM platforms", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn seed_creates_six_platforms_and_subjects() {
        let conn = open_in_memory().unwrap();
        let p: i64 = conn.query_row("SELECT COUNT(*) FROM platforms", [], |r| r.get(0)).unwrap();
        let s: i64 = conn.query_row("SELECT COUNT(*) FROM subjects", [], |r| r.get(0)).unwrap();
        assert_eq!(p, 6);
        assert_eq!(s, 6);
        let names: Vec<String> = conn
            .prepare("SELECT name FROM platforms ORDER BY sort_index")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|x| x.unwrap())
            .collect();
        assert_eq!(names, DEFAULT_PLATFORMS.to_vec());
    }
}
