use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension};

use super::{map_unique_violation, now, parse_json_vec, to_json};
use crate::domain::*;
use crate::error::{AppError, AppResult};

const QUESTION_COLS: &str =
    "id, chapter_id, display_no, kind, stem, correct_keys_json, explanation, review_status, warnings_json, confidence, revision, updated_at";

fn row_to_question(r: &rusqlite::Row<'_>) -> rusqlite::Result<QuestionDto> {
    let kind: String = r.get(3)?;
    let correct_json: String = r.get(5)?;
    let status: String = r.get(7)?;
    let warnings_json: String = r.get(8)?;
    Ok(QuestionDto {
        id: r.get(0)?,
        chapter_id: r.get(1)?,
        display_no: r.get(2)?,
        kind: QuestionKind::parse(&kind).unwrap_or(QuestionKind::Unsupported),
        stem: r.get(4)?,
        options: vec![],
        correct_keys: serde_json::from_str(&correct_json).unwrap_or_default(),
        explanation: r.get(6)?,
        review_status: ReviewStatus::parse(&status).unwrap_or(ReviewStatus::Pending),
        warnings: serde_json::from_str(&warnings_json).unwrap_or_default(),
        confidence: r.get(9)?,
        sources: vec![],
        revision: r.get(10)?,
        updated_at: r.get(11)?,
    })
}

fn assemble(conn: &Connection, mut qs: Vec<QuestionDto>) -> AppResult<Vec<QuestionDto>> {
    if qs.is_empty() {
        return Ok(qs);
    }
    let placeholders = vec!["?"; qs.len()].join(",");
    let ids: Vec<String> = qs.iter().map(|q| q.id.clone()).collect();

    let mut opt_map: HashMap<String, Vec<QuestionOption>> = HashMap::new();
    {
        let sql = format!(
            "SELECT question_id, key, text, sort_index FROM question_options WHERE question_id IN ({placeholders}) ORDER BY sort_index"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(ids.iter()), |r| {
            Ok((
                r.get::<_, String>(0)?,
                QuestionOption { key: r.get(1)?, text: r.get(2)?, sort_index: r.get(3)? },
            ))
        })?;
        for row in rows {
            let (qid, o) = row?;
            opt_map.entry(qid).or_default().push(o);
        }
    }
    let mut src_map: HashMap<String, Vec<SourceRef>> = HashMap::new();
    {
        let sql = format!(
            "SELECT question_id, source_id, role, page_start, page_end, excerpt FROM question_sources WHERE question_id IN ({placeholders}) ORDER BY page_start, rowid"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(ids.iter()), |r| {
            let role: String = r.get(2)?;
            Ok((
                r.get::<_, String>(0)?,
                SourceRef {
                    source_id: r.get(1)?,
                    role: SourceRole::parse(&role).unwrap_or(SourceRole::Question),
                    page_start: r.get(3)?,
                    page_end: r.get(4)?,
                    excerpt: r.get(5)?,
                },
            ))
        })?;
        for row in rows {
            let (qid, s) = row?;
            src_map.entry(qid).or_default().push(s);
        }
    }
    for q in qs.iter_mut() {
        q.options = opt_map.remove(&q.id).unwrap_or_default();
        q.sources = src_map.remove(&q.id).unwrap_or_default();
    }
    Ok(qs)
}

pub fn get_question(conn: &Connection, id: &str) -> AppResult<Option<QuestionDto>> {
    let sql = format!("SELECT {QUESTION_COLS} FROM questions WHERE id = ?1 AND deleted_at IS NULL");
    let q = conn.query_row(&sql, params![id], row_to_question).optional()?;
    match q {
        Some(q) => Ok(assemble(conn, vec![q])?.into_iter().next()),
        None => Ok(None),
    }
}

pub fn require_question(conn: &Connection, id: &str) -> AppResult<QuestionDto> {
    get_question(conn, id)?.ok_or_else(|| AppError::not_found("题目"))
}

pub fn list_questions_by_chapter(conn: &Connection, chapter_id: &str) -> AppResult<Vec<QuestionDto>> {
    let sql = format!("SELECT {QUESTION_COLS} FROM questions WHERE chapter_id = ?1 AND deleted_at IS NULL ORDER BY sort_index, created_at, rowid");
    let rows = {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![chapter_id], row_to_question)?.collect::<Result<Vec<_>, _>>()?;
        rows
    };
    assemble(conn, rows)
}

pub fn find_by_display_no(conn: &Connection, chapter_id: &str, display_no: &str) -> AppResult<Vec<QuestionDto>> {
    let sql = format!(
        "SELECT {QUESTION_COLS} FROM questions WHERE chapter_id = ?1 AND deleted_at IS NULL AND UPPER(TRIM(display_no)) = UPPER(TRIM(?2)) ORDER BY sort_index, rowid"
    );
    let rows = {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params![chapter_id, display_no], row_to_question)?
            .collect::<Result<Vec<_>, _>>()?;
        rows
    };
    assemble(conn, rows)
}

pub fn list_questions_by_ids(conn: &Connection, ids: &[String]) -> AppResult<Vec<QuestionDto>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let placeholders = vec!["?"; ids.len()].join(",");
    let sql = format!("SELECT {QUESTION_COLS} FROM questions WHERE id IN ({placeholders}) AND deleted_at IS NULL");
    let rows = {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(ids.iter()), row_to_question)?
            .collect::<Result<Vec<_>, _>>()?;
        rows
    };
    let assembled = assemble(conn, rows)?;
    let map: HashMap<String, QuestionDto> = assembled.into_iter().map(|q| (q.id.clone(), q)).collect();
    let mut out = Vec::new();
    for id in ids {
        if let Some(q) = map.get(id) {
            out.push(q.clone());
        }
    }
    Ok(out)
}

pub fn next_sort_index(conn: &Connection, chapter_id: &str) -> AppResult<i64> {
    let v: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_index), -1) + 1 FROM questions WHERE chapter_id = ?1",
        params![chapter_id],
        |r| r.get(0),
    )?;
    Ok(v)
}

#[derive(Debug, Clone)]
pub struct NewQuestion {
    pub chapter_id: String,
    pub display_no: String,
    pub kind: QuestionKind,
    pub stem: String,
    pub options: Vec<QuestionOption>,
    pub correct_keys: Vec<String>,
    pub explanation: Option<String>,
    pub warnings: Vec<WarningCode>,
    pub confidence: Option<f64>,
    pub sort_index: i64,
    pub origin: String,
    pub origin_job_id: Option<String>,
    pub sources: Vec<SourceRef>,
}

pub fn insert_question(conn: &Connection, q: &NewQuestion) -> AppResult<QuestionDto> {
    validate_question_for_save(&q.display_no, &q.stem, &q.options, q.kind, q.sources.len())?;
    validate_sources(&q.sources)?;
    let id = new_id();
    let ts = now();
    conn.execute(
        "INSERT INTO questions(id, chapter_id, display_no, kind, stem, correct_keys_json, explanation, review_status, warnings_json, confidence, sort_index, revision, origin, origin_job_id, created_at, updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,'pending',?8,?9,?10,0,?11,?12,?13,?13)",
        params![
            id,
            q.chapter_id,
            q.display_no.trim(),
            q.kind.as_str(),
            q.stem,
            to_json(&normalize_keys(&q.correct_keys))?,
            q.explanation,
            to_json(&q.warnings)?,
            q.confidence,
            q.sort_index,
            q.origin,
            q.origin_job_id,
            ts
        ],
    )
    .map_err(|e| map_unique_violation(e, "题目写入冲突"))?;
    insert_options(conn, &id, &q.options)?;
    for s in &q.sources {
        insert_source_row(conn, &id, s, "ai")?;
    }
    require_question(conn, &id)
}

pub(crate) fn insert_options(conn: &Connection, question_id: &str, options: &[QuestionOption]) -> AppResult<()> {
    for (i, o) in options.iter().enumerate() {
        conn.execute(
            "INSERT INTO question_options(question_id, key, text, sort_index) VALUES (?1, ?2, ?3, ?4)",
            params![question_id, o.key.trim().to_uppercase(), o.text.trim(), i as i64],
        )
        .map_err(|e| map_unique_violation(e, "同一题的选项标识不能重复"))?;
    }
    Ok(())
}

pub(crate) fn insert_source_row(conn: &Connection, question_id: &str, s: &SourceRef, origin: &str) -> AppResult<()> {
    if s.page_start < 1 || s.page_end < s.page_start {
        return Err(AppError::validation("来源页码必须从 1 开始且结束页不小于起始页"));
    }
    conn.execute(
        "INSERT INTO question_sources(id, question_id, source_id, role, page_start, page_end, excerpt, origin, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![new_id(), question_id, s.source_id, s.role.as_str(), s.page_start, s.page_end, s.excerpt, origin, now()],
    )?;
    Ok(())
}

/// 更新题目内容（会提升 revision 并更新时间）
pub fn update_question_content(
    conn: &Connection,
    id: &str,
    display_no: &str,
    kind: QuestionKind,
    stem: &str,
    options: &[QuestionOption],
    correct_keys: &[String],
    explanation: Option<&str>,
) -> AppResult<()> {
    validate_question_for_save(display_no, stem, options, kind, 1)?;
    let n = conn.execute(
        "UPDATE questions SET display_no = ?1, kind = ?2, stem = ?3, correct_keys_json = ?4, explanation = ?5, revision = revision + 1, updated_at = ?6 WHERE id = ?7 AND deleted_at IS NULL",
        params![display_no.trim(), kind.as_str(), stem, to_json(&normalize_keys(correct_keys))?, explanation, now(), id],
    )?;
    if n == 0 {
        return Err(AppError::not_found("题目"));
    }
    conn.execute("DELETE FROM question_options WHERE question_id = ?1", params![id])?;
    insert_options(conn, id, options)?;
    Ok(())
}

pub fn set_review_status(conn: &Connection, id: &str, status: ReviewStatus) -> AppResult<()> {
    let n = conn.execute(
        "UPDATE questions SET review_status = ?1, updated_at = ?2 WHERE id = ?3 AND deleted_at IS NULL",
        params![status.as_str(), now(), id],
    )?;
    if n == 0 {
        return Err(AppError::not_found("题目"));
    }
    Ok(())
}

pub fn set_warnings(conn: &Connection, id: &str, warnings: &[WarningCode]) -> AppResult<()> {
    conn.execute(
        "UPDATE questions SET warnings_json = ?1, updated_at = ?2 WHERE id = ?3",
        params![to_json(warnings)?, now(), id],
    )?;
    Ok(())
}

pub fn set_confidence(conn: &Connection, id: &str, confidence: Option<f64>) -> AppResult<()> {
    conn.execute("UPDATE questions SET confidence = ?1, updated_at = ?2 WHERE id = ?3", params![confidence, now(), id])?;
    Ok(())
}

pub fn set_explanation_and_keys(conn: &Connection, id: &str, correct_keys: &[String], explanation: Option<&str>) -> AppResult<()> {
    conn.execute(
        "UPDATE questions SET correct_keys_json = ?1, explanation = ?2, updated_at = ?3 WHERE id = ?4",
        params![to_json(&normalize_keys(correct_keys))?, explanation, now(), id],
    )?;
    Ok(())
}

/// 改题模块：只修改答案与解析，保持题目当前状态（已确认题仍可直接刷题），并提升 revision。
pub fn update_answer_and_explanation(conn: &Connection, id: &str, correct_keys: &[String], explanation: Option<&str>) -> AppResult<()> {
    let n = conn.execute(
        "UPDATE questions SET correct_keys_json = ?1, explanation = ?2, revision = revision + 1, updated_at = ?3 WHERE id = ?4 AND deleted_at IS NULL",
        params![to_json(&normalize_keys(correct_keys))?, explanation, now(), id],
    )?;
    if n == 0 {
        return Err(AppError::not_found("题目"));
    }
    Ok(())
}

pub fn soft_delete_question(conn: &Connection, id: &str) -> AppResult<()> {
    let n = conn.execute("UPDATE questions SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2 AND deleted_at IS NULL", params![now(), id])?;
    if n == 0 {
        return Err(AppError::not_found("题目"));
    }
    Ok(())
}

pub fn delete_sources_by_role(conn: &Connection, question_id: &str, role: SourceRole) -> AppResult<()> {
    conn.execute("DELETE FROM question_sources WHERE question_id = ?1 AND role = ?2", params![question_id, role.as_str()])?;
    Ok(())
}

pub fn replace_sources(conn: &Connection, question_id: &str, sources: &[SourceRef], origin: &str) -> AppResult<()> {
    validate_sources(sources)?;
    conn.execute("DELETE FROM question_sources WHERE question_id = ?1", params![question_id])?;
    for s in sources {
        insert_source_row(conn, question_id, s, origin)?;
    }
    Ok(())
}

pub fn list_sources(conn: &Connection, question_id: &str) -> AppResult<Vec<SourceRef>> {
    let mut stmt = conn.prepare(
        "SELECT source_id, role, page_start, page_end, excerpt FROM question_sources WHERE question_id = ?1 ORDER BY page_start, rowid",
    )?;
    let rows = stmt
        .query_map(params![question_id], |r| {
            let role: String = r.get(1)?;
            Ok(SourceRef {
                source_id: r.get(0)?,
                role: SourceRole::parse(&role).unwrap_or(SourceRole::Question),
                page_start: r.get(2)?,
                page_end: r.get(3)?,
                excerpt: r.get(4)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

// ---------------------------------------------------------------------------
// 版本快照
// ---------------------------------------------------------------------------

pub fn insert_version(conn: &Connection, q: &QuestionDto, origin: &str) -> AppResult<String> {
    let id = new_id();
    let snapshot = to_json(q)?;
    conn.execute(
        "INSERT INTO question_versions(id, question_id, revision, origin, snapshot_json, created_at) VALUES (?1,?2,?3,?4,?5,?6)",
        params![id, q.id, q.revision, origin, snapshot, now()],
    )?;
    Ok(id)
}

pub fn list_versions(conn: &Connection, question_id: &str) -> AppResult<Vec<QuestionVersionDto>> {
    let mut stmt = conn.prepare(
        "SELECT id, question_id, revision, origin, snapshot_json, created_at FROM question_versions WHERE question_id = ?1 ORDER BY created_at DESC, revision DESC",
    )?;
    let rows = stmt
        .query_map(params![question_id], |r| {
            let snapshot_json: String = r.get(4)?;
            let snapshot: QuestionDto = serde_json::from_str(&snapshot_json).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(4, rusqlite::types::Type::Text, Box::new(e))
            })?;
            Ok(QuestionVersionDto {
                id: r.get(0)?,
                question_id: r.get(1)?,
                revision: r.get(2)?,
                origin: r.get(3)?,
                snapshot,
                created_at: r.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

// ---------------------------------------------------------------------------
// 候选版本（重解析结果）
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct CandidateInput {
    pub job_id: Option<String>,
    pub block_id: Option<String>,
    pub display_no: String,
    pub kind: QuestionKind,
    pub stem: String,
    pub options: Vec<QuestionOption>,
    pub correct_keys: Vec<String>,
    pub explanation: Option<String>,
    pub warnings: Vec<WarningCode>,
    pub confidence: Option<f64>,
    pub sources: Vec<SourceRef>,
}

fn row_to_candidate(r: &rusqlite::Row<'_>) -> rusqlite::Result<QuestionCandidateDto> {
    let kind: String = r.get(4)?;
    let options_json: String = r.get(6)?;
    let keys_json: String = r.get(7)?;
    let warnings_json: String = r.get(9)?;
    let sources_json: String = r.get(11)?;
    Ok(QuestionCandidateDto {
        id: r.get(0)?,
        question_id: r.get(1)?,
        job_id: r.get(2)?,
        block_id: r.get(3)?,
        display_no: r.get(5)?,
        kind: QuestionKind::parse(&kind).unwrap_or(QuestionKind::Unsupported),
        stem: r.get::<_, String>(8)?,
        options: serde_json::from_str(&options_json).unwrap_or_default(),
        correct_keys: serde_json::from_str(&keys_json).unwrap_or_default(),
        explanation: r.get(10)?,
        warnings: serde_json::from_str(&warnings_json).unwrap_or_default(),
        confidence: r.get(12)?,
        sources: serde_json::from_str(&sources_json).unwrap_or_default(),
        status: r.get(13)?,
        created_at: r.get(14)?,
    })
}

const CANDIDATE_COLS: &str =
    "id, question_id, job_id, block_id, kind, display_no, options_json, correct_keys_json, stem, warnings_json, explanation, sources_json, confidence, status, created_at";

pub fn insert_candidate(conn: &Connection, question_id: &str, c: &CandidateInput) -> AppResult<QuestionCandidateDto> {
    let id = new_id();
    conn.execute(
        "INSERT INTO question_candidates(id, question_id, job_id, block_id, display_no, kind, stem, options_json, correct_keys_json, explanation, warnings_json, confidence, sources_json, status, created_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,'pending',?14)",
        params![
            id,
            question_id,
            c.job_id,
            c.block_id,
            c.display_no,
            c.kind.as_str(),
            c.stem,
            to_json(&c.options)?,
            to_json(&normalize_keys(&c.correct_keys))?,
            c.explanation,
            to_json(&c.warnings)?,
            c.confidence,
            to_json(&c.sources)?,
            now()
        ],
    )?;
    get_candidate(conn, &id)?.ok_or_else(|| AppError::not_found("候选题"))
}

pub fn get_candidate(conn: &Connection, id: &str) -> AppResult<Option<QuestionCandidateDto>> {
    let sql = format!("SELECT {CANDIDATE_COLS} FROM question_candidates WHERE id = ?1");
    Ok(conn.query_row(&sql, params![id], row_to_candidate).optional()?)
}

pub fn list_candidates(conn: &Connection, question_id: &str) -> AppResult<Vec<QuestionCandidateDto>> {
    let sql = format!("SELECT {CANDIDATE_COLS} FROM question_candidates WHERE question_id = ?1 ORDER BY created_at DESC");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![question_id], row_to_candidate)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn set_candidate_status(conn: &Connection, id: &str, status: &str) -> AppResult<()> {
    conn.execute("UPDATE question_candidates SET status = ?1 WHERE id = ?2", params![status, id])?;
    Ok(())
}

pub fn discard_pending_candidates(conn: &Connection, question_id: &str) -> AppResult<()> {
    conn.execute(
        "UPDATE question_candidates SET status = 'discarded' WHERE question_id = ?1 AND status = 'pending'",
        params![question_id],
    )?;
    Ok(())
}

#[allow(dead_code)]
pub fn warnings_from_json(raw: &str) -> Vec<WarningCode> {
    parse_json_vec(raw)
}
