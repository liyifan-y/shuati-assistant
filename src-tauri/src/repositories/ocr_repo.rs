use rusqlite::{params, Connection, OptionalExtension};

use super::now;
use crate::domain::*;
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone)]
pub struct OcrJobRow {
    pub id: String,
    pub source_id: String,
    pub status: OcrJobStatus,
    pub page_numbers: Vec<i64>,
    pub total_pages: i64,
    pub completed_pages: i64,
    pub failed_pages: i64,
    pub current_page: Option<i64>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub finished_at: Option<String>,
}

impl OcrJobRow {
    pub fn to_snapshot(&self) -> OcrJobSnapshot {
        OcrJobSnapshot {
            id: self.id.clone(),
            source_id: self.source_id.clone(),
            status: self.status,
            page_numbers: self.page_numbers.clone(),
            total_pages: self.total_pages,
            completed_pages: self.completed_pages,
            failed_pages: self.failed_pages,
            current_page: self.current_page,
            error_code: self.error_code.clone(),
            error_message: self.error_message.clone(),
            created_at: self.created_at.clone(),
            updated_at: self.updated_at.clone(),
            finished_at: self.finished_at.clone(),
        }
    }
}

const OCR_JOB_COLS: &str =
    "id, source_id, status, page_numbers_json, total_pages, completed_pages, failed_pages, current_page, error_code, error_message, created_at, updated_at, finished_at";

fn row_to_job(r: &rusqlite::Row<'_>) -> rusqlite::Result<OcrJobRow> {
    let status: String = r.get(2)?;
    let pages_json: String = r.get(3)?;
    Ok(OcrJobRow {
        id: r.get(0)?,
        source_id: r.get(1)?,
        status: OcrJobStatus::parse(&status).unwrap_or(OcrJobStatus::Failed),
        page_numbers: serde_json::from_str(&pages_json).unwrap_or_default(),
        total_pages: r.get(4)?,
        completed_pages: r.get(5)?,
        failed_pages: r.get(6)?,
        current_page: r.get(7)?,
        error_code: r.get(8)?,
        error_message: r.get(9)?,
        created_at: r.get(10)?,
        updated_at: r.get(11)?,
        finished_at: r.get(12)?,
    })
}

pub fn insert_job(conn: &Connection, job: &OcrJobRow) -> AppResult<()> {
    conn.execute(
        "INSERT INTO ocr_jobs(id, source_id, status, page_numbers_json, total_pages, completed_pages, failed_pages, current_page, error_code, error_message, created_at, updated_at, finished_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
        params![
            job.id,
            job.source_id,
            job.status.as_str(),
            serde_json::to_string(&job.page_numbers)?,
            job.total_pages,
            job.completed_pages,
            job.failed_pages,
            job.current_page,
            job.error_code,
            job.error_message,
            job.created_at,
            job.updated_at,
            job.finished_at
        ],
    )?;
    Ok(())
}

pub fn update_job(conn: &Connection, job: &OcrJobRow) -> AppResult<()> {
    let n = conn.execute(
        "UPDATE ocr_jobs SET status=?1, completed_pages=?2, failed_pages=?3, current_page=?4, error_code=?5, error_message=?6, updated_at=?7, finished_at=?8 WHERE id=?9",
        params![
            job.status.as_str(),
            job.completed_pages,
            job.failed_pages,
            job.current_page,
            job.error_code,
            job.error_message,
            job.updated_at,
            job.finished_at,
            job.id
        ],
    )?;
    if n == 0 {
        return Err(AppError::not_found("OCR 任务"));
    }
    Ok(())
}

pub fn get_job(conn: &Connection, id: &str) -> AppResult<Option<OcrJobRow>> {
    let sql = format!("SELECT {OCR_JOB_COLS} FROM ocr_jobs WHERE id = ?1");
    Ok(conn.query_row(&sql, params![id], row_to_job).optional()?)
}

pub fn latest_job(conn: &Connection, source_id: &str) -> AppResult<Option<OcrJobRow>> {
    let sql = format!("SELECT {OCR_JOB_COLS} FROM ocr_jobs WHERE source_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1");
    Ok(conn.query_row(&sql, params![source_id], row_to_job).optional()?)
}

pub fn recover_interrupted(conn: &Connection) -> AppResult<usize> {
    let ts = now();
    let n = conn.execute(
        "UPDATE ocr_jobs SET status = 'cancelled', error_code = 'interrupted', error_message = '应用退出时 OCR 被中断，可重新运行', updated_at = ?1, finished_at = ?2 WHERE status IN ('running', 'pending')",
        params![ts, ts],
    )?;
    Ok(n)
}

pub fn upsert_page_result(conn: &Connection, source_id: &str, r: &OcrPageResult) -> AppResult<()> {
    conn.execute(
        "INSERT INTO ocr_page_results(source_id, page_number, text, blocks_json, avg_confidence, char_count, garbled_ratio, quality, quality_reasons_json, updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
         ON CONFLICT(source_id, page_number) DO UPDATE SET text=excluded.text, blocks_json=excluded.blocks_json, avg_confidence=excluded.avg_confidence, char_count=excluded.char_count, garbled_ratio=excluded.garbled_ratio, quality=excluded.quality, quality_reasons_json=excluded.quality_reasons_json, updated_at=excluded.updated_at",
        params![
            source_id,
            r.page_number,
            r.text,
            serde_json::to_string(&r.blocks)?,
            r.avg_confidence,
            r.char_count,
            r.garbled_ratio,
            r.quality,
            serde_json::to_string(&r.quality_reasons)?,
            r.updated_at
        ],
    )?;
    Ok(())
}

pub fn list_page_results(conn: &Connection, source_id: &str) -> AppResult<Vec<OcrPageResult>> {
    let mut stmt = conn.prepare(
        "SELECT page_number, text, blocks_json, avg_confidence, char_count, garbled_ratio, quality, quality_reasons_json, updated_at FROM ocr_page_results WHERE source_id = ?1 ORDER BY page_number",
    )?;
    let rows = stmt
        .query_map(params![source_id], |r| {
            let blocks_json: String = r.get(2)?;
            let reasons_json: String = r.get(7)?;
            Ok(OcrPageResult {
                page_number: r.get(0)?,
                text: r.get(1)?,
                blocks: serde_json::from_str(&blocks_json).unwrap_or_default(),
                avg_confidence: r.get(3)?,
                char_count: r.get(4)?,
                garbled_ratio: r.get(5)?,
                quality: r.get(6)?,
                quality_reasons: serde_json::from_str(&reasons_json).unwrap_or_default(),
                from_cache: true,
                updated_at: r.get(8)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}
