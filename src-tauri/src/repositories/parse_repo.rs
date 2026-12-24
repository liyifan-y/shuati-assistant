use rusqlite::{params, Connection, OptionalExtension};

use super::now;
use crate::domain::*;
use crate::error::{AppError, AppResult};

const JOB_COLS: &str = "id, chapter_id, status, provider, model, options_json, current_block, total_blocks, completed_blocks, failed_blocks, suspicious_count, prompt_tokens, completion_tokens, estimated_cost_yuan, error_code, error_message, created_at, updated_at, finished_at";

fn row_to_job(r: &rusqlite::Row<'_>) -> rusqlite::Result<ParseJobRow> {
    let status: String = r.get(2)?;
    let options_json: String = r.get(5)?;
    Ok(ParseJobRow {
        id: r.get(0)?,
        chapter_id: r.get(1)?,
        status: JobStatus::parse(&status).unwrap_or(JobStatus::Failed),
        provider: r.get(3)?,
        model: r.get(4)?,
        options: serde_json::from_str(&options_json).unwrap_or_default(),
        current_block: r.get(6)?,
        total_blocks: r.get(7)?,
        completed_blocks: r.get(8)?,
        failed_blocks: r.get(9)?,
        suspicious_count: r.get(10)?,
        prompt_tokens: r.get(11)?,
        completion_tokens: r.get(12)?,
        estimated_cost_yuan: r.get(13)?,
        error_code: r.get(14)?,
        error_message: r.get(15)?,
        created_at: r.get(16)?,
        updated_at: r.get(17)?,
        finished_at: r.get(18)?,
    })
}

pub fn insert_job(conn: &Connection, job: &ParseJobRow) -> AppResult<()> {
    conn.execute(
        "INSERT INTO parse_jobs(id, chapter_id, status, provider, model, options_json, current_block, total_blocks, completed_blocks, failed_blocks, suspicious_count, prompt_tokens, completion_tokens, estimated_cost_yuan, error_code, error_message, created_at, updated_at, finished_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19)",
        params![
            job.id,
            job.chapter_id,
            job.status.as_str(),
            job.provider,
            job.model,
            serde_json::to_string(&job.options)?,
            job.current_block,
            job.total_blocks,
            job.completed_blocks,
            job.failed_blocks,
            job.suspicious_count,
            job.prompt_tokens,
            job.completion_tokens,
            job.estimated_cost_yuan,
            job.error_code,
            job.error_message,
            job.created_at,
            job.updated_at,
            job.finished_at
        ],
    )?;
    Ok(())
}

pub fn update_job(conn: &Connection, job: &ParseJobRow) -> AppResult<()> {
    let n = conn.execute(
        "UPDATE parse_jobs SET status=?1, current_block=?2, total_blocks=?3, completed_blocks=?4, failed_blocks=?5, suspicious_count=?6, prompt_tokens=?7, completion_tokens=?8, estimated_cost_yuan=?9, error_code=?10, error_message=?11, updated_at=?12, finished_at=?13 WHERE id=?14",
        params![
            job.status.as_str(),
            job.current_block,
            job.total_blocks,
            job.completed_blocks,
            job.failed_blocks,
            job.suspicious_count,
            job.prompt_tokens,
            job.completion_tokens,
            job.estimated_cost_yuan,
            job.error_code,
            job.error_message,
            job.updated_at,
            job.finished_at,
            job.id
        ],
    )?;
    if n == 0 {
        return Err(AppError::not_found("解析任务"));
    }
    Ok(())
}

pub fn get_job(conn: &Connection, id: &str) -> AppResult<Option<ParseJobRow>> {
    let sql = format!("SELECT {JOB_COLS} FROM parse_jobs WHERE id = ?1");
    Ok(conn.query_row(&sql, params![id], row_to_job).optional()?)
}

pub fn require_job(conn: &Connection, id: &str) -> AppResult<ParseJobRow> {
    get_job(conn, id)?.ok_or_else(|| AppError::not_found("解析任务"))
}

pub fn latest_job(conn: &Connection, chapter_id: &str) -> AppResult<Option<ParseJobRow>> {
    let sql = format!("SELECT {JOB_COLS} FROM parse_jobs WHERE chapter_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1");
    Ok(conn.query_row(&sql, params![chapter_id], row_to_job).optional()?)
}

pub fn list_jobs(conn: &Connection, chapter_id: &str) -> AppResult<Vec<ParseJobRow>> {
    let sql = format!("SELECT {JOB_COLS} FROM parse_jobs WHERE chapter_id = ?1 ORDER BY created_at DESC, rowid DESC");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![chapter_id], row_to_job)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn pending_like_blocks(conn: &Connection, job_id: &str) -> AppResult<i64> {
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM parse_blocks WHERE job_id = ?1 AND status IN ('pending','failed','running')",
        params![job_id],
        |r| r.get(0),
    )?;
    Ok(n)
}

pub fn job_snapshot(conn: &Connection, job: &ParseJobRow) -> AppResult<JobSnapshot> {
    let pending = pending_like_blocks(conn, &job.id)?;
    Ok(job.to_snapshot(pending))
}

// ---------------------------------------------------------------------------
// 块
// ---------------------------------------------------------------------------

const BLOCK_COLS: &str = "id, job_id, block_index, page_start, page_end, status, cache_key, attempt_count, cache_hit, question_count, suspicious_count, prompt_tokens, completion_tokens, error_code, error_message, raw_response, parsed_json, updated_at";

fn row_to_block(r: &rusqlite::Row<'_>) -> rusqlite::Result<ParseBlockRow> {
    let status: String = r.get(5)?;
    Ok(ParseBlockRow {
        id: r.get(0)?,
        job_id: r.get(1)?,
        block_index: r.get(2)?,
        page_start: r.get(3)?,
        page_end: r.get(4)?,
        status: BlockStatus::parse(&status).unwrap_or(BlockStatus::Failed),
        cache_key: r.get(6)?,
        attempt_count: r.get(7)?,
        cache_hit: r.get::<_, i64>(8)? != 0,
        question_count: r.get(9)?,
        suspicious_count: r.get(10)?,
        prompt_tokens: r.get(11)?,
        completion_tokens: r.get(12)?,
        error_code: r.get(13)?,
        error_message: r.get(14)?,
        raw_response: r.get(15)?,
        parsed_json: r.get(16)?,
        updated_at: r.get(17)?,
    })
}

pub fn insert_block(conn: &Connection, b: &ParseBlockRow) -> AppResult<()> {
    conn.execute(
        "INSERT INTO parse_blocks(id, job_id, block_index, page_start, page_end, status, cache_key, attempt_count, cache_hit, question_count, suspicious_count, prompt_tokens, completion_tokens, error_code, error_message, raw_response, parsed_json, created_at, updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?18)",
        params![
            b.id,
            b.job_id,
            b.block_index,
            b.page_start,
            b.page_end,
            b.status.as_str(),
            b.cache_key,
            b.attempt_count,
            if b.cache_hit { 1 } else { 0 },
            b.question_count,
            b.suspicious_count,
            b.prompt_tokens,
            b.completion_tokens,
            b.error_code,
            b.error_message,
            b.raw_response,
            b.parsed_json,
            b.updated_at
        ],
    )?;
    Ok(())
}

pub fn update_block(conn: &Connection, b: &ParseBlockRow) -> AppResult<()> {
    let n = conn.execute(
        "UPDATE parse_blocks SET status=?1, attempt_count=?2, cache_hit=?3, question_count=?4, suspicious_count=?5, prompt_tokens=?6, completion_tokens=?7, error_code=?8, error_message=?9, raw_response=?10, parsed_json=?11, updated_at=?12 WHERE id=?13",
        params![
            b.status.as_str(),
            b.attempt_count,
            if b.cache_hit { 1 } else { 0 },
            b.question_count,
            b.suspicious_count,
            b.prompt_tokens,
            b.completion_tokens,
            b.error_code,
            b.error_message,
            b.raw_response,
            b.parsed_json,
            b.updated_at,
            b.id
        ],
    )?;
    if n == 0 {
        return Err(AppError::not_found("解析块"));
    }
    Ok(())
}

pub fn get_block(conn: &Connection, id: &str) -> AppResult<Option<ParseBlockRow>> {
    let sql = format!("SELECT {BLOCK_COLS} FROM parse_blocks WHERE id = ?1");
    Ok(conn.query_row(&sql, params![id], row_to_block).optional()?)
}

pub fn list_blocks(conn: &Connection, job_id: &str) -> AppResult<Vec<ParseBlockRow>> {
    let sql = format!("SELECT {BLOCK_COLS} FROM parse_blocks WHERE job_id = ?1 ORDER BY block_index");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![job_id], row_to_block)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// 应用重启后，把上次仍在 running 的块重置为 pending，便于恢复执行
pub fn reset_running_blocks(conn: &Connection, job_id: &str) -> AppResult<()> {
    conn.execute("UPDATE parse_blocks SET status = 'pending', updated_at = ?1 WHERE job_id = ?2 AND status = 'running'", params![now(), job_id])?;
    Ok(())
}

/// 启动时恢复：所有 running 的任务标记为 cancelled（可恢复），running 块回到 pending
pub fn recover_interrupted(conn: &Connection) -> AppResult<usize> {
    let ts = now();
    let n = conn.execute(
        "UPDATE parse_jobs SET status = 'cancelled', error_code = 'interrupted', error_message = '应用上次退出时解析被中断，可点击继续解析', updated_at = ?1, finished_at = ?2 WHERE status IN ('running', 'pending')",
        params![ts, ts],
    )?;
    conn.execute("UPDATE parse_blocks SET status = 'pending' WHERE status = 'running'", [])?;
    Ok(n)
}

// ---------------------------------------------------------------------------
// 块级缓存
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct CacheEntry {
    pub raw_response: String,
    pub parsed_json: String,
    pub prompt_tokens: i64,
    pub completion_tokens: i64,
}

pub fn cache_get(conn: &Connection, key: &str) -> AppResult<Option<CacheEntry>> {
    Ok(conn
        .query_row(
            "SELECT raw_response, parsed_json, prompt_tokens, completion_tokens FROM parse_cache WHERE cache_key = ?1",
            params![key],
            |r| {
                Ok(CacheEntry {
                    raw_response: r.get(0)?,
                    parsed_json: r.get(1)?,
                    prompt_tokens: r.get(2)?,
                    completion_tokens: r.get(3)?,
                })
            },
        )
        .optional()?)
}

pub fn cache_put(conn: &Connection, key: &str, raw_response: &str, parsed_json: &str, prompt_tokens: i64, completion_tokens: i64) -> AppResult<()> {
    conn.execute(
        "INSERT INTO parse_cache(cache_key, raw_response, parsed_json, prompt_tokens, completion_tokens, created_at) VALUES (?1,?2,?3,?4,?5,?6)
         ON CONFLICT(cache_key) DO UPDATE SET raw_response=excluded.raw_response, parsed_json=excluded.parsed_json, prompt_tokens=excluded.prompt_tokens, completion_tokens=excluded.completion_tokens, created_at=excluded.created_at",
        params![key, raw_response, parsed_json, prompt_tokens, completion_tokens, now()],
    )?;
    Ok(())
}
