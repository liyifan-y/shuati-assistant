//! 上传收件箱：用户在题库页按章节上传「题目 PDF / 答案 PDF」，
//! 文件复制到数据目录 inbox/<上传ID>/ 并登记为 pending；助手解析入库后把状态置为 done。

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use crate::context::AppCtx;
use crate::domain::*;
use crate::error::{AppError, AppResult};
use crate::repositories::catalog_repo;
use crate::services::import_service::{resolve_in_data_root, sanitize_file_name};

const INBOX_SELECT: &str = "SELECT i.id, i.chapter_id, c.title, pl.name, su.name,
    i.question_file_name, i.question_stored_path, i.question_byte_size,
    i.answer_file_name, i.answer_stored_path, i.answer_byte_size,
    i.note, i.status, i.created_at, i.processed_at
  FROM inbox_uploads i
  JOIN chapters c ON c.id = i.chapter_id
  JOIN materials mat ON mat.id = c.material_id
  JOIN platforms pl ON pl.id = mat.platform_id
  JOIN subjects su ON su.id = mat.subject_id";

fn row_to_dto(r: &rusqlite::Row<'_>) -> rusqlite::Result<InboxUploadDto> {
    Ok(InboxUploadDto {
        id: r.get(0)?,
        chapter_id: r.get(1)?,
        chapter_title: r.get(2)?,
        platform_name: r.get(3)?,
        subject_name: r.get(4)?,
        question_file_name: r.get(5)?,
        question_stored_path: r.get(6)?,
        question_byte_size: r.get(7)?,
        answer_file_name: r.get(8)?,
        answer_stored_path: r.get(9)?,
        answer_byte_size: r.get(10)?,
        note: r.get(11)?,
        status: r.get(12)?,
        created_at: r.get(13)?,
        processed_at: r.get(14)?,
    })
}

fn get_upload(conn: &Connection, id: &str) -> AppResult<Option<InboxUploadDto>> {
    let sql = format!("{INBOX_SELECT} WHERE i.id = ?1");
    Ok(conn.query_row(&sql, params![id], row_to_dto).optional()?)
}

fn validate_document_path(path: &str, label: &str) -> AppResult<std::path::PathBuf> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation(format!("请选择{label}文件（PDF 或 Word）")));
    }
    let p = std::path::PathBuf::from(trimmed);
    let meta = std::fs::metadata(&p).map_err(|_| AppError::new("file_not_found", format!("找不到{label}文件，请检查路径")))?;
    if !meta.is_file() {
        return Err(AppError::validation(format!("{label}路径不是文件")));
    }
    if !meta.len().gt(&0) {
        return Err(AppError::validation(format!("{label}文件为空")));
    }
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !matches!(ext.as_str(), "pdf" | "docx" | "doc") {
        return Err(AppError::new(
            "unsupported_file",
            format!("{label}仅支持 PDF 或 Word 文件（.pdf / .docx / .doc）"),
        ));
    }
    Ok(p)
}

fn copy_into_inbox(src: &Path, data_root: &Path, upload_id: &str, prefix: &str, original_name: &str) -> AppResult<(String, i64)> {
    let dir_rel = format!("inbox/{upload_id}");
    let dir = data_root.join(&dir_rel);
    std::fs::create_dir_all(&dir).map_err(|_| AppError::io("无法创建收件箱目录，请检查磁盘权限或路径"))?;
    let safe = sanitize_file_name(original_name);
    let rel = format!("{dir_rel}/{prefix}_{safe}");
    let dest = data_root.join(&rel);
    std::fs::copy(src, &dest).map_err(|_| AppError::io("复制文件到收件箱失败"))?;
    let size = std::fs::metadata(&dest).map(|m| m.len() as i64).unwrap_or(0);
    Ok((rel, size))
}

/// 提交一次上传：保存文件到数据目录（不解析，等待助手处理）。
pub fn submit_inbox_upload(
    ctx: &AppCtx,
    chapter_id: &str,
    question_path: &str,
    answer_path: Option<&str>,
    note: Option<&str>,
) -> AppResult<InboxUploadDto> {
    let chapter = ctx.with_db(|conn| catalog_repo::require_chapter(conn, chapter_id))?;
    let q_path = validate_document_path(question_path, "题目")?;
    let q_name = q_path.file_name().and_then(|n| n.to_str()).unwrap_or("question.pdf").to_string();
    let a = match answer_path.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(p) => {
            let path = validate_document_path(p, "答案")?;
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("answer.pdf").to_string();
            Some((path, name))
        }
        None => None,
    };
    let note_clean = note.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).map(|s| s.chars().take(500).collect::<String>());
    let id = new_id();
    let root = ctx.data_root();
    let (q_rel, q_size) = copy_into_inbox(&q_path, &root, &id, "question", &q_name)?;
    let (a_name, a_rel, a_size) = match a {
        Some((path, name)) => {
            let (rel, size) = copy_into_inbox(&path, &root, &id, "answer", &name)?;
            (Some(name), Some(rel), Some(size))
        }
        None => (None, None, None),
    };
    let now = now_utc();
    ctx.with_db(|conn| {
        conn.execute(
            "INSERT INTO inbox_uploads(id, chapter_id, question_file_name, question_stored_path, question_byte_size, answer_file_name, answer_stored_path, answer_byte_size, note, status, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'pending',?10,?10)",
            params![id, chapter.id, q_name, q_rel, q_size, a_name, a_rel, a_size, note_clean, now],
        )?;
        get_upload(conn, &id)?.ok_or_else(|| AppError::internal("收件箱记录写入后读取失败"))
    })
}

/// 列出上传记录：可按章节过滤；按上传时间倒序。
pub fn list_inbox_uploads(ctx: &AppCtx, chapter_id: Option<&str>) -> AppResult<Vec<InboxUploadDto>> {
    ctx.with_db(|conn| {
        let mut out = Vec::new();
        let sql = format!("{INBOX_SELECT} ORDER BY i.created_at DESC, i.rowid DESC LIMIT 200");
        if let Some(cid) = chapter_id.filter(|s| !s.trim().is_empty()) {
            let sql = format!("{INBOX_SELECT} WHERE i.chapter_id = ?1 ORDER BY i.created_at DESC, i.rowid DESC LIMIT 200");
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map(params![cid], row_to_dto)?.collect::<Result<Vec<_>, _>>()?;
            out.extend(rows);
        } else {
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map([], row_to_dto)?.collect::<Result<Vec<_>, _>>()?;
            out.extend(rows);
        }
        Ok(out)
    })
}

/// 删除一条上传记录及其收件箱文件（不影响已入库的题目）。
pub fn delete_inbox_upload(ctx: &AppCtx, id: &str) -> AppResult<()> {
    let root = ctx.data_root();
    let paths = ctx.with_db(|conn| {
        let row: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT question_stored_path, answer_stored_path FROM inbox_uploads WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        Ok(row)
    })?;
    let Some((q_rel, a_rel)) = paths else {
        return Err(AppError::not_found("上传记录"));
    };
    ctx.with_db(|conn| {
        conn.execute("DELETE FROM inbox_uploads WHERE id = ?1", params![id])?;
        Ok(())
    })?;
    for rel in [Some(q_rel), a_rel].into_iter().flatten() {
        if let Ok(p) = resolve_in_data_root(&root, &rel) {
            let _ = std::fs::remove_file(&p);
            if let Some(parent) = p.parent() {
                // 仅当目录为空时移除该次上传目录
                let _ = std::fs::remove_dir(parent);
            }
        }
    }
    Ok(())
}
