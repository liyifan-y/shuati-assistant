use rusqlite::types::Value as SqlValue;
use rusqlite::{params, Connection, OptionalExtension};

use super::{map_unique_violation, now};
use crate::domain::*;
use crate::error::{AppError, AppResult};

// ---------------------------------------------------------------------------
// 会话
// ---------------------------------------------------------------------------

const SESSION_SELECT: &str = "SELECT s.id, s.mode, s.filter_json, s.target_count, s.question_ids_json, s.status, s.current_index, s.created_at, s.updated_at, s.finished_at,
 (SELECT COUNT(*) FROM attempts a WHERE a.session_id = s.id) AS answered_count,
 (SELECT COUNT(*) FROM attempts a WHERE a.session_id = s.id AND a.is_correct = 1) AS correct_count
 FROM practice_sessions s";

fn row_to_session(r: &rusqlite::Row<'_>) -> rusqlite::Result<SessionRow> {
    let mode: String = r.get(1)?;
    let filter_json: String = r.get(2)?;
    let ids_json: String = r.get(4)?;
    let status: String = r.get(5)?;
    Ok(SessionRow {
        id: r.get(0)?,
        mode: PracticeMode::parse(&mode).unwrap_or(PracticeMode::Practice),
        filter: serde_json::from_str(&filter_json).unwrap_or_default(),
        target_count: r.get(3)?,
        question_ids: serde_json::from_str(&ids_json).unwrap_or_default(),
        status: SessionStatus::parse(&status).unwrap_or(SessionStatus::Active),
        current_index: r.get(6)?,
        created_at: r.get(7)?,
        updated_at: r.get(8)?,
        finished_at: r.get(9)?,
        answered_count: r.get(10)?,
        correct_count: r.get(11)?,
    })
}

pub fn insert_session(conn: &Connection, s: &SessionRow) -> AppResult<()> {
    conn.execute(
        "INSERT INTO practice_sessions(id, mode, filter_json, target_count, question_ids_json, status, current_index, created_at, updated_at, finished_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![
            s.id,
            s.mode.as_str(),
            serde_json::to_string(&s.filter)?,
            s.target_count,
            serde_json::to_string(&s.question_ids)?,
            s.status.as_str(),
            s.current_index,
            s.created_at,
            s.updated_at,
            s.finished_at
        ],
    )
    .map_err(|e| map_unique_violation(e, "练习会话写入冲突"))?;
    Ok(())
}

pub fn get_session(conn: &Connection, id: &str) -> AppResult<Option<SessionRow>> {
    let sql = format!("{SESSION_SELECT} WHERE s.id = ?1");
    Ok(conn.query_row(&sql, params![id], row_to_session).optional()?)
}

pub fn require_session(conn: &Connection, id: &str) -> AppResult<SessionRow> {
    get_session(conn, id)?.ok_or_else(|| AppError::not_found("练习会话"))
}

pub fn find_active_session(conn: &Connection, mode: PracticeMode, filter_json: &str, target_count: Option<i64>) -> AppResult<Option<SessionRow>> {
    let sql = format!(
        "{SESSION_SELECT} WHERE s.status = 'active' AND s.mode = ?1 AND s.filter_json = ?2 AND s.target_count IS ?3 ORDER BY s.updated_at DESC LIMIT 1"
    );
    Ok(conn.query_row(&sql, params![mode.as_str(), filter_json, target_count], row_to_session).optional()?)
}

pub fn update_session_progress(conn: &Connection, id: &str, status: SessionStatus, current_index: i64, finished_at: Option<&str>) -> AppResult<()> {
    conn.execute(
        "UPDATE practice_sessions SET status = ?1, current_index = ?2, finished_at = ?3, updated_at = ?4 WHERE id = ?5",
        params![status.as_str(), current_index, finished_at, now(), id],
    )?;
    Ok(())
}

pub fn list_sessions(conn: &Connection, limit: i64) -> AppResult<Vec<SessionRow>> {
    let sql = format!("{SESSION_SELECT} ORDER BY s.updated_at DESC, s.rowid DESC LIMIT ?1");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![limit], row_to_session)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// 删除一条练习记录；该会话的作答明细随外键 ON DELETE CASCADE 一并删除（不影响题目与错题集状态）。
pub fn delete_session(conn: &Connection, id: &str) -> AppResult<()> {
    let n = conn.execute("DELETE FROM practice_sessions WHERE id = ?1", params![id])?;
    if n == 0 {
        return Err(AppError::not_found("练习记录"));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 作答
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct AttemptRow {
    pub id: String,
    pub question_id: String,
    pub selected_keys: Vec<String>,
    pub user_answer: Option<String>,
    pub is_correct: bool,
    pub question_revision: i64,
    pub answered_at: String,
}

/// 插入作答记录；若 (session, question) 已存在返回 Ok(false) 且不修改任何数据（重复提交幂等）。
#[allow(clippy::too_many_arguments)]
pub fn insert_attempt(
    conn: &Connection,
    session_id: &str,
    question_id: &str,
    selected_keys: &[String],
    user_answer: Option<&str>,
    is_correct: bool,
    question_revision: i64,
    answered_at: &str,
) -> AppResult<bool> {
    let n = conn.execute(
        "INSERT OR IGNORE INTO attempts(id, session_id, question_id, selected_keys_json, user_answer, is_correct, question_revision, answered_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
        params![new_id(), session_id, question_id, serde_json::to_string(selected_keys)?, user_answer, if is_correct { 1 } else { 0 }, question_revision, answered_at],
    )?;
    Ok(n > 0)
}

pub fn get_attempt(conn: &Connection, session_id: &str, question_id: &str) -> AppResult<Option<AttemptRow>> {
    Ok(conn
        .query_row(
            "SELECT id, question_id, selected_keys_json, is_correct, question_revision, answered_at, user_answer FROM attempts WHERE session_id = ?1 AND question_id = ?2",
            params![session_id, question_id],
            |r| {
                let keys_json: String = r.get(2)?;
                Ok(AttemptRow {
                    id: r.get(0)?,
                    question_id: r.get(1)?,
                    selected_keys: serde_json::from_str(&keys_json).unwrap_or_default(),
                    is_correct: r.get::<_, i64>(3)? != 0,
                    question_revision: r.get(4)?,
                    answered_at: r.get(5)?,
                    user_answer: r.get(6)?,
                })
            },
        )
        .optional()?)
}

pub fn list_attempts(conn: &Connection, session_id: &str) -> AppResult<Vec<SessionAttemptDto>> {
    let mut stmt = conn.prepare(
        "SELECT a.question_id, COALESCE(q.display_no, '(已删除)'), COALESCE(q.kind, 'unsupported'), a.selected_keys_json, a.is_correct, a.question_revision, a.answered_at, a.user_answer
         FROM attempts a LEFT JOIN questions q ON q.id = a.question_id
         WHERE a.session_id = ?1 ORDER BY a.answered_at, a.rowid",
    )?;
    let rows = stmt
        .query_map(params![session_id], |r| {
            let keys_json: String = r.get(3)?;
            let kind: String = r.get(2)?;
            Ok(SessionAttemptDto {
                question_id: r.get(0)?,
                display_no: r.get(1)?,
                kind: QuestionKind::parse(&kind).unwrap_or(QuestionKind::Unsupported),
                selected_keys: serde_json::from_str(&keys_json).unwrap_or_default(),
                user_answer: r.get(7)?,
                is_correct: r.get::<_, i64>(4)? != 0,
                question_revision: r.get(5)?,
                answered_at: r.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// 统计会话中已回答的题目 id（用于跳过已答题）
pub fn answered_question_ids(conn: &Connection, session_id: &str) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare("SELECT question_id FROM attempts WHERE session_id = ?1")?;
    let rows = stmt.query_map(params![session_id], |r| r.get(0))?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

// ---------------------------------------------------------------------------
// 错题
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct WrongItemRow {
    pub question_id: String,
    pub wrong_count: i64,
    pub first_wrong_at: String,
    pub last_wrong_at: String,
    pub status: WrongStatus,
    pub reason_tags: Vec<String>,
}

fn row_to_wrong(r: &rusqlite::Row<'_>) -> rusqlite::Result<WrongItemRow> {
    let status: String = r.get(4)?;
    let reasons: String = r.get(5)?;
    Ok(WrongItemRow {
        question_id: r.get(0)?,
        wrong_count: r.get(1)?,
        first_wrong_at: r.get(2)?,
        last_wrong_at: r.get(3)?,
        status: WrongStatus::parse(&status).unwrap_or(WrongStatus::None),
        reason_tags: serde_json::from_str(&reasons).unwrap_or_default(),
    })
}

pub fn get_wrong_item(conn: &Connection, question_id: &str) -> AppResult<Option<WrongItemRow>> {
    Ok(conn
        .query_row(
            "SELECT question_id, wrong_count, first_wrong_at, last_wrong_at, status, reason_tags_json FROM wrong_items WHERE question_id = ?1",
            params![question_id],
            row_to_wrong,
        )
        .optional()?)
}

/// 答错时调用：自动进入错题集 / 错误次数 +1 / 更新最近错误时间 / 重新激活
pub fn record_mistake(conn: &Connection, question_id: &str, at: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO wrong_items(question_id, wrong_count, first_wrong_at, last_wrong_at, status, reason_tags_json, updated_at)
         VALUES (?1, 1, ?2, ?2, 'active', '[]', ?2)
         ON CONFLICT(question_id) DO UPDATE SET
           wrong_count = wrong_count + 1,
           last_wrong_at = excluded.last_wrong_at,
           status = 'active',
           updated_at = excluded.updated_at",
        params![question_id, at],
    )?;
    Ok(())
}

pub fn set_wrong_status(conn: &Connection, question_id: &str, status: WrongStatus) -> AppResult<()> {
    let n = conn.execute(
        "UPDATE wrong_items SET status = ?1, updated_at = ?2 WHERE question_id = ?3",
        params![status.as_str(), now(), question_id],
    )?;
    if n == 0 {
        return Err(AppError::not_found("错题记录"));
    }
    Ok(())
}

pub fn set_wrong_reasons(conn: &Connection, question_id: &str, reasons: &[String]) -> AppResult<()> {
    let n = conn.execute(
        "UPDATE wrong_items SET reason_tags_json = ?1, updated_at = ?2 WHERE question_id = ?3",
        params![serde_json::to_string(reasons)?, now(), question_id],
    )?;
    if n == 0 {
        return Err(AppError::not_found("错题记录"));
    }
    Ok(())
}

pub fn list_wrong_items(conn: &Connection) -> AppResult<Vec<WrongItemDto>> {
    let mut stmt = conn.prepare(
        "SELECT w.question_id, w.wrong_count, w.first_wrong_at, w.last_wrong_at, w.status, w.reason_tags_json, q.chapter_id, q.display_no, q.stem
         FROM wrong_items w JOIN questions q ON q.id = w.question_id
         WHERE q.deleted_at IS NULL ORDER BY w.last_wrong_at DESC",
    )?;
    let rows = stmt
        .query_map([], |r| {
            let status: String = r.get(4)?;
            let reasons: String = r.get(5)?;
            let stem: String = r.get(8)?;
            let preview: String = stem.chars().take(60).collect();
            Ok(WrongItemDto {
                question_id: r.get(0)?,
                wrong_count: r.get(1)?,
                first_wrong_at: r.get(2)?,
                last_wrong_at: r.get(3)?,
                status: WrongStatus::parse(&status).unwrap_or(WrongStatus::None),
                reason_tags: serde_json::from_str(&reasons).unwrap_or_default(),
                chapter_id: r.get(6)?,
                display_no: r.get(7)?,
                stem_preview: preview,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

// ---------------------------------------------------------------------------
// 标记
// ---------------------------------------------------------------------------

pub fn set_tag(conn: &Connection, question_id: &str, tag: QuestionTag, enabled: bool) -> AppResult<()> {
    if enabled {
        conn.execute(
            "INSERT INTO question_tags(question_id, tag, enabled, updated_at) VALUES (?1, ?2, 1, ?3)
             ON CONFLICT(question_id, tag) DO UPDATE SET enabled = 1, updated_at = excluded.updated_at",
            params![question_id, tag.as_str(), now()],
        )?;
    } else {
        conn.execute(
            "UPDATE question_tags SET enabled = 0, updated_at = ?1 WHERE question_id = ?2 AND tag = ?3",
            params![now(), question_id, tag.as_str()],
        )?;
    }
    Ok(())
}

pub fn get_tags(conn: &Connection, question_id: &str) -> AppResult<Vec<QuestionTag>> {
    let mut stmt = conn.prepare("SELECT tag FROM question_tags WHERE question_id = ?1 AND enabled = 1 ORDER BY tag")?;
    let rows = stmt
        .query_map(params![question_id], |r| r.get::<_, String>(0))?
        .filter_map(|r| r.ok())
        .filter_map(|t| QuestionTag::parse(&t))
        .collect();
    Ok(rows)
}

// ---------------------------------------------------------------------------
// 题池查询 / 搜索
// ---------------------------------------------------------------------------

fn escape_like(s: &str) -> String {
    s.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
}

/// 按条件查询练习题目 id 列表（有序）。
pub fn query_pool_ids(conn: &Connection, filter: &PracticeFilter, mode: PracticeMode, target_count: Option<i64>) -> AppResult<Vec<String>> {
    let include_pending = filter.include_pending.unwrap_or(false);
    let mut sql = String::from(
        "SELECT q.id FROM questions q
         JOIN chapters ch ON ch.id = q.chapter_id
         JOIN materials mat ON mat.id = ch.material_id
         JOIN platforms pl ON pl.id = mat.platform_id
         JOIN subjects su ON su.id = mat.subject_id
         WHERE q.deleted_at IS NULL AND q.kind != 'unsupported'",
    );
    let mut args: Vec<SqlValue> = Vec::new();
    if !include_pending {
        sql.push_str(" AND q.review_status = 'confirmed'");
    }
    if let Some(v) = filter.chapter_id.as_ref().filter(|s| !s.is_empty()) {
        sql.push_str(" AND q.chapter_id = ?");
        args.push(SqlValue::Text(v.clone()));
    }
    if let Some(v) = filter.material_id.as_ref().filter(|s| !s.is_empty()) {
        sql.push_str(" AND mat.id = ?");
        args.push(SqlValue::Text(v.clone()));
    }
    if let Some(v) = filter.platform_id.as_ref().filter(|s| !s.is_empty()) {
        sql.push_str(" AND pl.id = ?");
        args.push(SqlValue::Text(v.clone()));
    }
    if let Some(v) = filter.subject_id.as_ref().filter(|s| !s.is_empty()) {
        sql.push_str(" AND su.id = ?");
        args.push(SqlValue::Text(v.clone()));
    }
    if let Some(kw) = filter.keyword.as_ref().filter(|s| !s.trim().is_empty()) {
        sql.push_str(" AND q.stem LIKE ? ESCAPE '\\'");
        args.push(SqlValue::Text(format!("%{}%", escape_like(kw.trim()))));
    }
    if let Some(dn) = filter.display_no.as_ref().filter(|s| !s.trim().is_empty()) {
        sql.push_str(" AND UPPER(TRIM(q.display_no)) = UPPER(TRIM(?))");
        args.push(SqlValue::Text(dn.clone()));
    }
    let wrong_only = filter.wrong_only.unwrap_or(false) || mode == PracticeMode::WrongOnly;
    if wrong_only {
        sql.push_str(" AND EXISTS (SELECT 1 FROM wrong_items w WHERE w.question_id = q.id AND w.status = 'active')");
    }
    match mode {
        PracticeMode::TagOnly => {
            if let Some(tag) = filter.tag {
                sql.push_str(" AND EXISTS (SELECT 1 FROM question_tags t WHERE t.question_id = q.id AND t.enabled = 1 AND t.tag = ?)");
                args.push(SqlValue::Text(tag.as_str().to_string()));
            } else {
                sql.push_str(" AND EXISTS (SELECT 1 FROM question_tags t WHERE t.question_id = q.id AND t.enabled = 1 AND t.tag IN ('important','doubtful'))");
            }
        }
        _ => {
            if let Some(tag) = filter.tag {
                sql.push_str(" AND EXISTS (SELECT 1 FROM question_tags t WHERE t.question_id = q.id AND t.enabled = 1 AND t.tag = ?)");
                args.push(SqlValue::Text(tag.as_str().to_string()));
            }
        }
    }
    match mode {
        PracticeMode::Random => sql.push_str(" ORDER BY RANDOM()"),
        PracticeMode::WrongOnly => sql.push_str(
            " ORDER BY COALESCE((SELECT w.last_wrong_at FROM wrong_items w WHERE w.question_id = q.id), '') DESC, pl.sort_index, su.sort_index, mat.sort_index, ch.sort_index, q.sort_index",
        ),
        _ => sql.push_str(" ORDER BY pl.sort_index, su.sort_index, mat.sort_index, ch.sort_index, q.sort_index, q.created_at"),
    }
    if let Some(limit) = target_count {
        sql.push_str(" LIMIT ?");
        args.push(SqlValue::Integer(limit));
    }
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(args.iter()), |r| r.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn search_question_ids(conn: &Connection, q: &SearchQuery) -> AppResult<Vec<String>> {
    let include_pending = q.include_pending.unwrap_or(false);
    let mut sql = String::from(
        "SELECT qu.id FROM questions qu
         JOIN chapters ch ON ch.id = qu.chapter_id
         JOIN materials mat ON mat.id = ch.material_id
         JOIN platforms pl ON pl.id = mat.platform_id
         JOIN subjects su ON su.id = mat.subject_id
         WHERE qu.deleted_at IS NULL",
    );
    let mut args: Vec<SqlValue> = Vec::new();
    if !include_pending {
        sql.push_str(" AND qu.review_status = 'confirmed' AND qu.kind != 'unsupported'");
    }
    if let Some(kw) = q.keyword.as_ref().filter(|s| !s.trim().is_empty()) {
        sql.push_str(" AND (qu.stem LIKE ? ESCAPE '\\' OR qu.explanation LIKE ? ESCAPE '\\')");
        let pat = format!("%{}%", escape_like(kw.trim()));
        args.push(SqlValue::Text(pat.clone()));
        args.push(SqlValue::Text(pat));
    }
    if let Some(dn) = q.display_no.as_ref().filter(|s| !s.trim().is_empty()) {
        sql.push_str(" AND UPPER(TRIM(qu.display_no)) = UPPER(TRIM(?))");
        args.push(SqlValue::Text(dn.clone()));
    }
    if let Some(v) = q.chapter_id.as_ref().filter(|s| !s.is_empty()) {
        sql.push_str(" AND qu.chapter_id = ?");
        args.push(SqlValue::Text(v.clone()));
    }
    if let Some(v) = q.material_id.as_ref().filter(|s| !s.is_empty()) {
        sql.push_str(" AND mat.id = ?");
        args.push(SqlValue::Text(v.clone()));
    }
    if let Some(v) = q.platform_id.as_ref().filter(|s| !s.is_empty()) {
        sql.push_str(" AND pl.id = ?");
        args.push(SqlValue::Text(v.clone()));
    }
    if let Some(v) = q.subject_id.as_ref().filter(|s| !s.is_empty()) {
        sql.push_str(" AND su.id = ?");
        args.push(SqlValue::Text(v.clone()));
    }
    if let Some(tag) = q.tag {
        sql.push_str(" AND EXISTS (SELECT 1 FROM question_tags t WHERE t.question_id = qu.id AND t.enabled = 1 AND t.tag = ?)");
        args.push(SqlValue::Text(tag.as_str().to_string()));
    }
    if q.wrong_only.unwrap_or(false) {
        sql.push_str(" AND EXISTS (SELECT 1 FROM wrong_items w WHERE w.question_id = qu.id AND w.status = 'active')");
    }
    sql.push_str(" ORDER BY pl.sort_index, su.sort_index, mat.sort_index, ch.sort_index, qu.sort_index, qu.created_at LIMIT ?");
    args.push(SqlValue::Integer(q.limit.unwrap_or(50).clamp(1, 500)));
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(rusqlite::params_from_iter(args.iter()), |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

// ---------------------------------------------------------------------------
// 统计
// ---------------------------------------------------------------------------

pub fn get_stats(conn: &Connection) -> AppResult<StatsDto> {
    let total_questions: i64 = conn.query_row("SELECT COUNT(*) FROM questions WHERE deleted_at IS NULL", [], |r| r.get(0))?;
    let confirmed_questions: i64 = conn.query_row(
        "SELECT COUNT(*) FROM questions WHERE deleted_at IS NULL AND review_status = 'confirmed' AND kind != 'unsupported'",
        [],
        |r| r.get(0),
    )?;
    let total_attempts: i64 = conn.query_row("SELECT COUNT(*) FROM attempts", [], |r| r.get(0))?;
    let correct_attempts: i64 = conn.query_row("SELECT COUNT(*) FROM attempts WHERE is_correct = 1", [], |r| r.get(0))?;
    let unique_answered: i64 = conn.query_row("SELECT COUNT(DISTINCT question_id) FROM attempts", [], |r| r.get(0))?;
    let wrong_active: i64 = conn.query_row(
        "SELECT COUNT(*) FROM wrong_items w JOIN questions q ON q.id = w.question_id WHERE w.status = 'active' AND q.deleted_at IS NULL",
        [],
        |r| r.get(0),
    )?;
    let correct_rate = if total_attempts > 0 { Some(correct_attempts as f64 / total_attempts as f64) } else { None };

    let mut stmt = conn.prepare(
        "SELECT ch.id, ch.title, mat.name, su.name, COALESCE(d.id, ''), COALESCE(d.name, ''), pl.id, pl.name,
           (SELECT COUNT(*) FROM questions q WHERE q.chapter_id = ch.id AND q.deleted_at IS NULL) AS qcount,
           (SELECT COUNT(*) FROM questions q WHERE q.chapter_id = ch.id AND q.deleted_at IS NULL AND q.review_status = 'confirmed' AND q.kind != 'unsupported') AS ccount,
           (SELECT COUNT(*) FROM attempts a JOIN questions q ON q.id = a.question_id WHERE q.chapter_id = ch.id) AS answered,
           (SELECT COUNT(*) FROM attempts a JOIN questions q ON q.id = a.question_id WHERE q.chapter_id = ch.id AND a.is_correct = 1) AS correct,
           (SELECT COUNT(*) FROM wrong_items w JOIN questions q ON q.id = w.question_id WHERE q.chapter_id = ch.id AND w.status = 'active' AND q.deleted_at IS NULL) AS wrong
         FROM chapters ch
         JOIN materials mat ON mat.id = ch.material_id
         JOIN subjects su ON su.id = mat.subject_id
         JOIN platforms pl ON pl.id = mat.platform_id
         LEFT JOIN disciplines d ON d.id = pl.discipline_id
         ORDER BY COALESCE(d.sort_index, 0), COALESCE(d.name, ''), pl.sort_index, su.sort_index, mat.sort_index, ch.sort_index",
    )?;
    let mut chapters: Vec<ChapterStatDto> = stmt
        .query_map([], |r| {
            let answered: i64 = r.get(10)?;
            let correct: i64 = r.get(11)?;
            Ok(ChapterStatDto {
                chapter_id: r.get(0)?,
                chapter_title: r.get(1)?,
                material_name: r.get(2)?,
                subject_name: r.get(3)?,
                discipline_id: r.get(4)?,
                discipline_name: r.get(5)?,
                platform_id: r.get(6)?,
                platform_name: r.get(7)?,
                question_count: r.get(8)?,
                confirmed_count: r.get(9)?,
                answered_count: answered,
                correct_count: correct,
                correct_rate: if answered > 0 { Some(correct as f64 / answered as f64) } else { None },
                wrong_count: r.get(12)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    chapters.retain(|c| c.question_count > 0 || c.answered_count > 0);
    let mut top: Vec<ChapterStatDto> = chapters.iter().filter(|c| c.wrong_count > 0).cloned().collect();
    top.sort_by(|a, b| b.wrong_count.cmp(&a.wrong_count));
    top.truncate(5);

    Ok(StatsDto {
        total_questions,
        confirmed_questions,
        total_attempts,
        unique_answered,
        correct_rate,
        wrong_active,
        chapters,
        top_wrong_chapters: top,
    })
}
