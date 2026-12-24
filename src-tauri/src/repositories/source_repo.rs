use rusqlite::{params, Connection, OptionalExtension};

use super::{map_unique_violation, now, parse_json_vec, to_json};
use crate::domain::*;
use crate::error::{AppError, AppResult};

fn row_to_source(r: &rusqlite::Row<'_>) -> rusqlite::Result<SourceDocumentDto> {
    let role: String = r.get(2)?;
    let dtype: String = r.get(8)?;
    let encrypted: i64 = r.get(9)?;
    let preflight_json: Option<String> = r.get(10)?;
    Ok(SourceDocumentDto {
        id: r.get(0)?,
        material_id: r.get(1)?,
        role: SourceRole::parse(&role).unwrap_or(SourceRole::Question),
        file_name: r.get(3)?,
        sha256: r.get(4)?,
        byte_size: r.get(5)?,
        page_count: r.get(6)?,
        created_at: r.get(7)?,
        document_type: DocumentType::parse(&dtype).unwrap_or(DocumentType::Text),
        encrypted: encrypted != 0,
        preflight: preflight_json.and_then(|j| serde_json::from_str(&j).ok()),
    })
}

const SOURCE_COLS: &str = "id, material_id, role, file_name, sha256, byte_size, page_count, created_at, document_type, encrypted, preflight_json";

pub fn list_sources(conn: &Connection, material_id: &str) -> AppResult<Vec<SourceDocumentDto>> {
    let sql = format!("SELECT {SOURCE_COLS} FROM source_documents WHERE material_id = ?1 ORDER BY created_at, rowid");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![material_id], row_to_source)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn get_source(conn: &Connection, id: &str) -> AppResult<Option<SourceDocumentDto>> {
    let sql = format!("SELECT {SOURCE_COLS} FROM source_documents WHERE id = ?1");
    let s = conn.query_row(&sql, params![id], row_to_source).optional()?;
    Ok(s)
}

pub fn require_source(conn: &Connection, id: &str) -> AppResult<SourceDocumentDto> {
    get_source(conn, id)?.ok_or_else(|| AppError::not_found("资料文件"))
}

pub struct NewSource<'a> {
    pub material_id: &'a str,
    pub role: SourceRole,
    pub file_name: &'a str,
    pub stored_rel_path: &'a str,
    pub sha256: &'a str,
    pub byte_size: i64,
    pub page_count: i64,
    pub document_type: DocumentType,
    pub encrypted: bool,
}

pub fn insert_source(conn: &Connection, s: &NewSource<'_>) -> AppResult<SourceDocumentDto> {
    let id = new_id();
    let ts = now();
    conn.execute(
        "INSERT INTO source_documents(id, material_id, role, file_name, stored_rel_path, sha256, byte_size, page_count, document_type, encrypted, preflight_json, created_at, updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,NULL,?11,?11)",
        params![
            id,
            s.material_id,
            s.role.as_str(),
            s.file_name,
            s.stored_rel_path,
            s.sha256,
            s.byte_size,
            s.page_count,
            s.document_type.as_str(),
            if s.encrypted { 1 } else { 0 },
            ts
        ],
    )
    .map_err(|e| map_unique_violation(e, "该资料下已存在相同的文件"))?;
    require_source(conn, &id)
}

/// 返回保存相对路径（用于删除磁盘文件）
pub fn stored_rel_path(conn: &Connection, id: &str) -> AppResult<Option<String>> {
    let p = conn
        .query_row("SELECT stored_rel_path FROM source_documents WHERE id = ?1", params![id], |r| r.get(0))
        .optional()?;
    Ok(p)
}

pub fn update_source_analysis(
    conn: &Connection,
    id: &str,
    page_count: i64,
    document_type: DocumentType,
    encrypted: bool,
    preflight: &PreflightReport,
) -> AppResult<()> {
    let json = to_json(preflight)?;
    let n = conn.execute(
        "UPDATE source_documents SET page_count = ?1, document_type = ?2, encrypted = ?3, preflight_json = ?4, updated_at = ?5 WHERE id = ?6",
        params![page_count, document_type.as_str(), if encrypted { 1 } else { 0 }, json, now(), id],
    )?;
    if n == 0 {
        return Err(AppError::not_found("资料文件"));
    }
    Ok(())
}

pub fn delete_source(conn: &Connection, id: &str) -> AppResult<()> {
    let n = conn.execute("DELETE FROM source_documents WHERE id = ?1", params![id])?;
    if n == 0 {
        return Err(AppError::not_found("资料文件"));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 逐页文本
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct PageTextRow {
    pub page_number: i64,
    pub text: String,
    pub char_count: i64,
    pub from_ocr: bool,
    pub ocr_quality: Option<f64>,
    pub ocr_quality_label: Option<String>,
}

pub fn count_chars(text: &str) -> i64 {
    text.chars().filter(|c| !c.is_whitespace()).count() as i64
}

/// 写入 PDF 原生文本层（不会覆盖已由 OCR 写入的页面）
pub fn upsert_native_page_texts(conn: &Connection, source_id: &str, pages: &[String]) -> AppResult<()> {
    let tx = conn.unchecked_transaction()?;
    let ts = now();
    for (i, text) in pages.iter().enumerate() {
        let page = (i + 1) as i64;
        let cc = count_chars(text);
        tx.execute(
            "INSERT INTO page_texts(source_id, page_number, text, char_count, from_ocr, ocr_quality, ocr_quality_label, updated_at)
             VALUES (?1, ?2, ?3, ?4, 0, NULL, NULL, ?5)
             ON CONFLICT(source_id, page_number) DO UPDATE SET
               text = excluded.text, char_count = excluded.char_count, from_ocr = 0, ocr_quality = NULL, ocr_quality_label = NULL, updated_at = excluded.updated_at
             WHERE page_texts.from_ocr = 0",
            params![source_id, page, text, cc, ts],
        )?;
    }
    tx.commit()?;
    Ok(())
}

pub fn upsert_ocr_page_text(
    conn: &Connection,
    source_id: &str,
    page_number: i64,
    text: &str,
    quality: f64,
    quality_label: &str,
) -> AppResult<()> {
    let cc = count_chars(text);
    conn.execute(
        "INSERT INTO page_texts(source_id, page_number, text, char_count, from_ocr, ocr_quality, ocr_quality_label, updated_at)
         VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, ?7)
         ON CONFLICT(source_id, page_number) DO UPDATE SET
           text = excluded.text, char_count = excluded.char_count, from_ocr = 1, ocr_quality = excluded.ocr_quality, ocr_quality_label = excluded.ocr_quality_label, updated_at = excluded.updated_at",
        params![source_id, page_number, text, cc, quality, quality_label, now()],
    )?;
    Ok(())
}

pub fn list_page_texts(conn: &Connection, source_id: &str) -> AppResult<Vec<PageTextRow>> {
    let mut stmt = conn.prepare(
        "SELECT page_number, text, char_count, from_ocr, ocr_quality, ocr_quality_label FROM page_texts WHERE source_id = ?1 ORDER BY page_number",
    )?;
    let rows = stmt
        .query_map(params![source_id], |r| {
            Ok(PageTextRow {
                page_number: r.get(0)?,
                text: r.get(1)?,
                char_count: r.get(2)?,
                from_ocr: r.get::<_, i64>(3)? != 0,
                ocr_quality: r.get(4)?,
                ocr_quality_label: r.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn get_page_texts_range(conn: &Connection, source_id: &str, page_start: i64, page_end: i64) -> AppResult<Vec<PageTextRow>> {
    let mut stmt = conn.prepare(
        "SELECT page_number, text, char_count, from_ocr, ocr_quality, ocr_quality_label FROM page_texts
         WHERE source_id = ?1 AND page_number >= ?2 AND page_number <= ?3 ORDER BY page_number",
    )?;
    let rows = stmt
        .query_map(params![source_id, page_start, page_end], |r| {
            Ok(PageTextRow {
                page_number: r.get(0)?,
                text: r.get(1)?,
                char_count: r.get(2)?,
                from_ocr: r.get::<_, i64>(3)? != 0,
                ocr_quality: r.get(4)?,
                ocr_quality_label: r.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// 取某页纯文本（找不到返回 None）
pub fn get_page_text(conn: &Connection, source_id: &str, page_number: i64) -> AppResult<Option<PageTextRow>> {
    Ok(get_page_texts_range(conn, source_id, page_number, page_number)?.into_iter().next())
}

/// 章节文本的指纹素材：把多页拼成带页码标记的文本（与 chunk_service 使用同一格式）
pub fn format_pages_for_prompt(rows: &[PageTextRow]) -> String {
    let mut out = String::new();
    for r in rows {
        out.push_str(&format!("=== 第 {} 页 ===\n{}\n", r.page_number, r.text.trim_end()));
    }
    out
}

/// 解码 preflight 中的 warning 列表（测试辅助）
#[allow(dead_code)]
pub fn preflight_warnings(report_json: &str) -> Vec<WarningCode> {
    let v: Option<serde_json::Value> = serde_json::from_str(report_json).ok();
    v.and_then(|v| v.get("warnings").cloned())
        .and_then(|w| serde_json::from_value(w).ok())
        .unwrap_or_default()
}

#[allow(dead_code)]
pub fn parse_warning_list(raw: &str) -> Vec<WarningCode> {
    parse_json_vec(raw)
}
