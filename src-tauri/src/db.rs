//! SQLite 连接初始化、迁移执行（事务 + 失败回滚）与默认数据种子。

use chrono::Duration;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

use crate::domain::{new_id, now_utc, DEFAULT_DISCIPLINE, DEFAULT_PLATFORMS, DEFAULT_SUBJECTS};
use crate::error::{AppError, AppResult};

pub const MIGRATIONS: &[(i64, &str)] = &[
    (1, include_str!("../migrations/0001_initial.sql")),
    (2, include_str!("../migrations/0002_subjective_inbox.sql")),
    (3, include_str!("../migrations/0003_discipline_hierarchy.sql")),
    (4, include_str!("../migrations/0004_question_kinds.sql")),
];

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
        // 表重建类迁移（如修改 CHECK 约束）需要在事务外关闭外键约束，提交前执行 foreign_key_check。
        conn.pragma_update(None, "foreign_keys", "OFF")?;
        let result = (|| -> AppResult<()> {
            let tx = conn.transaction()?;
            tx.execute_batch(sql)
                .map_err(|e| AppError::new("migration_failed", format!("数据库迁移 v{version} 执行失败，已回滚：{e}")))?;
            {
                let mut stmt = tx.prepare("PRAGMA foreign_key_check")?;
                let mut rows = stmt.query([])?;
                if let Some(row) = rows.next()? {
                    let table: String = row.get(0)?;
                    return Err(AppError::new(
                        "migration_failed",
                        format!("数据库迁移 v{version} 执行后外键校验失败（表 {table}），已回滚"),
                    ));
                }
            }
            tx.execute(
                "INSERT INTO schema_migrations(version, applied_at) VALUES (?1, ?2)",
                params![version, now_utc()],
            )?;
            tx.commit()?;
            Ok(())
        })();
        conn.pragma_update(None, "foreign_keys", "ON")?;
        result?;
    }
    Ok(())
}

/// 预置学科 / 平台 / 科目：仅在目录完全为空（全新库）时写入，之后完全由用户增删改排序。
/// 每个平台拥有一份独立的科目列表（科目归属于平台，不再全局共用）。
pub fn seed_defaults(conn: &Connection) -> AppResult<()> {
    let now = now_utc();
    let pcount: i64 = conn.query_row("SELECT COUNT(*) FROM platforms", [], |r| r.get(0))?;
    let scount: i64 = conn.query_row("SELECT COUNT(*) FROM subjects", [], |r| r.get(0))?;
    if pcount == 0 && scount == 0 {
        // 迁移 v3 会为数据库写入默认学科行；全新库直接复用它，缺失时再补建
        let existing: Option<String> = conn
            .query_row("SELECT id FROM disciplines WHERE name = ?1", params![DEFAULT_DISCIPLINE], |r| r.get(0))
            .optional()?;
        let did = match existing {
            Some(id) => id,
            None => {
                let id = new_id();
                conn.execute(
                    "INSERT INTO disciplines(id, name, sort_index, created_at, updated_at) VALUES (?1, ?2, 0, ?3, ?3)",
                    params![id, DEFAULT_DISCIPLINE, now],
                )?;
                id
            }
        };
        for (i, name) in DEFAULT_PLATFORMS.iter().enumerate() {
            let pid = new_id();
            conn.execute(
                "INSERT INTO platforms(id, discipline_id, name, sort_index, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                params![pid, did, name, i as i64, now],
            )?;
            for (j, sname) in DEFAULT_SUBJECTS.iter().enumerate() {
                conn.execute(
                    "INSERT INTO subjects(id, platform_id, name, sort_index, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                    params![new_id(), pid, sname, j as i64, now],
                )?;
            }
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
        // 直接升级到最新版本：旧平台保留并归入默认学科
        run_migrations(&mut conn, MIGRATIONS).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), latest_schema_version());
        let (name, discipline_id): (String, Option<String>) = conn
            .query_row("SELECT name, discipline_id FROM platforms WHERE id='p1'", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(name, "自定义平台");
        let dname: String = conn
            .query_row("SELECT name FROM disciplines WHERE id = ?1", params![discipline_id.unwrap()], |r| r.get(0))
            .unwrap();
        assert_eq!(dname, DEFAULT_DISCIPLINE);
        // 旧库升级后不应重新种入默认平台/科目
        seed_defaults(&conn).unwrap();
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM platforms", [], |r| r.get(0)).unwrap();
        let subjects: i64 = conn.query_row("SELECT COUNT(*) FROM subjects", [], |r| r.get(0)).unwrap();
        assert_eq!((count, subjects), (1, 0));
    }

    #[test]
    fn upgrade_v1_to_v2_keeps_question_children_and_allows_new_kinds() {
        let mut conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        run_migrations(&mut conn, &MIGRATIONS[..1]).unwrap();
        let now = now_utc();
        conn.execute(
            "INSERT INTO platforms(id,name,sort_index,created_at,updated_at) VALUES ('p1','平台',0,?1,?1)",
            params![now],
        )
        .unwrap();
        conn.execute("INSERT INTO subjects(id,name,sort_index,created_at,updated_at) VALUES ('s1','科目',0,?1,?1)", params![now]).unwrap();
        conn.execute(
            "INSERT INTO materials(id,platform_id,subject_id,name,sort_index,created_at,updated_at) VALUES ('m1','p1','s1','资料',0,?1,?1)",
            params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO chapters(id,material_id,title,page_start,page_end,sort_index,created_at,updated_at) VALUES ('c1','m1','第一章',1,2,0,?1,?1)",
            params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO questions(id,chapter_id,display_no,kind,stem,correct_keys_json,explanation,review_status,warnings_json,sort_index,revision,origin,created_at,updated_at)
             VALUES ('q1','c1','1.1','single_choice','题干','[\"A\"]','解析','confirmed','[]',0,0,'ai',?1,?1)",
            params![now],
        )
        .unwrap();
        conn.execute("INSERT INTO question_options(question_id,key,text,sort_index) VALUES ('q1','A','选项 A',0)", []).unwrap();
        conn.execute(
            "INSERT INTO source_documents(id,material_id,role,file_name,stored_rel_path,sha256,byte_size,page_count,created_at,updated_at) VALUES ('src1','m1','question','a.pdf','sources/x/a.pdf','hash',10,1,?1,?1)",
            params![now],
        )
        .unwrap();
        conn.execute("INSERT INTO question_sources(id,question_id,source_id,role,page_start,page_end,origin,created_at) VALUES ('x','q1','src1','question',1,1,'ai',?1)", params![now]).unwrap();
        let session_sql = "INSERT INTO practice_sessions(id,mode,filter_json,question_ids_json,status,current_index,created_at,updated_at) VALUES ('sess','practice','{}','[\"q1\"]','completed',0,?1,?1)";
        conn.execute(session_sql, params![now]).unwrap();
        conn.execute(
            "INSERT INTO attempts(id,session_id,question_id,selected_keys_json,is_correct,question_revision,answered_at) VALUES ('a1','sess','q1','[\"A\"]',1,0,?1)",
            params![now],
        )
        .unwrap();

        run_migrations(&mut conn, MIGRATIONS).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), latest_schema_version());
        // 题目、选项、来源、作答全部保留
        let qn: i64 = conn.query_row("SELECT COUNT(*) FROM questions WHERE id='q1'", [], |r| r.get(0)).unwrap();
        let on: i64 = conn.query_row("SELECT COUNT(*) FROM question_options WHERE question_id='q1'", [], |r| r.get(0)).unwrap();
        let sn: i64 = conn.query_row("SELECT COUNT(*) FROM question_sources WHERE question_id='q1'", [], |r| r.get(0)).unwrap();
        let an: i64 = conn.query_row("SELECT COUNT(*) FROM attempts WHERE id='a1' AND user_answer IS NULL", [], |r| r.get(0)).unwrap();
        assert_eq!((qn, on, sn, an), (1, 1, 1, 1));
        // 新类型可写入，旧 CHECK 不再拦截
        conn.execute(
            "INSERT INTO questions(id,chapter_id,display_no,kind,stem,created_at,updated_at) VALUES ('q2','c1','1.2','calculation','计算题',?1,?1)",
            params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO questions(id,chapter_id,display_no,kind,stem,created_at,updated_at) VALUES ('q3','c1','1.3','comprehensive','综合题',?1,?1)",
            params![now],
        )
        .unwrap();
        // v4：判断题 / 简答题可写入
        conn.execute(
            "INSERT INTO questions(id,chapter_id,display_no,kind,stem,correct_keys_json,created_at,updated_at) VALUES ('q6','c1','1.6','true_false','判断题',?1,?2,?2)",
            params!["[\"T\"]", now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO questions(id,chapter_id,display_no,kind,stem,created_at,updated_at) VALUES ('q7','c1','1.7','short_answer','简答题',?1,?1)",
            params![now],
        )
        .unwrap();
        // 非法类型仍被拒绝
        assert!(conn
            .execute(
                "INSERT INTO questions(id,chapter_id,display_no,kind,stem,created_at,updated_at) VALUES ('q4','c1','1.4','essay','作文',?1,?1)",
                params![now],
            )
            .is_err());
        // 外键仍然生效
        assert!(conn
            .execute(
                "INSERT INTO questions(id,chapter_id,display_no,kind,stem,created_at,updated_at) VALUES ('q5','no-such-chapter','1.5','single_choice','x',?1,?1)",
                params![now],
            )
            .is_err());
        let inbox: i64 = conn.query_row("SELECT COUNT(*) FROM inbox_uploads", [], |r| r.get(0)).unwrap();
        assert_eq!(inbox, 0);
        // v3：旧全局科目按平台复制，资料的 subject_id 指向所属平台的新科目
        let (owner, sname): (String, String) = conn
            .query_row(
                "SELECT su.platform_id, su.name FROM materials m JOIN subjects su ON su.id = m.subject_id WHERE m.id='m1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((owner.as_str(), sname.as_str()), ("p1", "科目"));
        let global_left: i64 = conn.query_row("SELECT COUNT(*) FROM subjects WHERE platform_id IS NULL", [], |r| r.get(0)).unwrap();
        assert_eq!(global_left, 0);
    }

    #[test]
    fn upgrade_v2_to_v3_splits_global_subjects_per_platform() {
        let mut conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        run_migrations(&mut conn, &MIGRATIONS[..2]).unwrap();
        let now = now_utc();
        for (i, name) in ["平台A", "平台B"].iter().enumerate() {
            conn.execute(
                "INSERT INTO platforms(id,name,sort_index,created_at,updated_at) VALUES (?1,?2,?3,?4,?4)",
                params![format!("p{i}"), name, i as i64, now],
            )
            .unwrap();
        }
        for (i, name) in ["会计", "税法"].iter().enumerate() {
            conn.execute(
                "INSERT INTO subjects(id,name,sort_index,created_at,updated_at) VALUES (?1,?2,?3,?4,?4)",
                params![format!("s{i}"), name, i as i64, now],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO materials(id,platform_id,subject_id,name,sort_index,created_at,updated_at) VALUES ('m1','p0','s0','会计练习',0,?1,?1)",
            params![now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO materials(id,platform_id,subject_id,name,sort_index,created_at,updated_at) VALUES ('m2','p1','s1','税法练习',0,?1,?1)",
            params![now],
        )
        .unwrap();
        run_migrations(&mut conn, MIGRATIONS).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), latest_schema_version());
        // 2 个平台 × 2 个科目 = 4 个平台私有科目
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM subjects", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 4);
        for (mid, pid, expected) in [("m1", "p0", "会计"), ("m2", "p1", "税法")] {
            let (owner, sname): (String, String) = conn
                .query_row(
                    "SELECT su.platform_id, su.name FROM materials m JOIN subjects su ON su.id = m.subject_id WHERE m.id=?1",
                    params![mid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap();
            assert_eq!((owner.as_str(), sname.as_str()), (pid, expected));
        }
        // 两个平台各自有一份「会计」，且是不同 id
        let ids: Vec<String> = conn
            .prepare("SELECT id FROM subjects WHERE name='会计' ORDER BY platform_id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|x| x.unwrap())
            .collect();
        assert_eq!(ids.len(), 2);
        assert_ne!(ids[0], ids[1]);
        // 唯一约束改为平台内唯一：不同平台可以同名，同平台不能重名
        conn.execute(
            "INSERT INTO subjects(id,platform_id,name,sort_index,created_at,updated_at) VALUES ('dup','p0','会计',9,?1,?1)",
            params![now],
        )
        .unwrap_err();
        conn.execute(
            "INSERT INTO subjects(id,platform_id,name,sort_index,created_at,updated_at) VALUES ('ok','p0','审计',9,?1,?1)",
            params![now],
        )
        .unwrap();
    }

    #[test]
    fn seed_creates_discipline_six_platforms_and_per_platform_subjects() {
        let conn = open_in_memory().unwrap();
        let d: i64 = conn.query_row("SELECT COUNT(*) FROM disciplines", [], |r| r.get(0)).unwrap();
        let p: i64 = conn.query_row("SELECT COUNT(*) FROM platforms", [], |r| r.get(0)).unwrap();
        let s: i64 = conn.query_row("SELECT COUNT(*) FROM subjects", [], |r| r.get(0)).unwrap();
        assert_eq!(d, 1);
        assert_eq!(p, 6);
        assert_eq!(s, 36);
        let names: Vec<String> = conn
            .prepare("SELECT name FROM platforms ORDER BY sort_index")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|x| x.unwrap())
            .collect();
        assert_eq!(names, DEFAULT_PLATFORMS.to_vec());
        let dname: String = conn.query_row("SELECT name FROM disciplines", [], |r| r.get(0)).unwrap();
        assert_eq!(dname, DEFAULT_DISCIPLINE);
        // 每个平台各自拥有 6 个科目，且科目 id 互不相同
        let per_platform: i64 = conn
            .query_row("SELECT COUNT(*) FROM subjects WHERE platform_id = (SELECT id FROM platforms WHERE name='斯尔')", [], |r| r.get(0))
            .unwrap();
        assert_eq!(per_platform, 6);
        let distinct_ids: i64 = conn.query_row("SELECT COUNT(DISTINCT id) FROM subjects", [], |r| r.get(0)).unwrap();
        assert_eq!(distinct_ids, 36);
        // 平台归属同一默认学科
        let wrong_owner: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM platforms p JOIN disciplines d ON d.id = p.discipline_id WHERE d.name = ?1",
                params![DEFAULT_DISCIPLINE],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(wrong_owner, 6);
    }
}
