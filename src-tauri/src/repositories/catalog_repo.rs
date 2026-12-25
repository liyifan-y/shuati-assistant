use rusqlite::{params, Connection, OptionalExtension};

use crate::domain::*;
use crate::error::{AppError, AppResult};
use super::{map_unique_violation, now};

// ---------------------------------------------------------------------------
// 学科
// ---------------------------------------------------------------------------

pub fn list_disciplines(conn: &Connection) -> AppResult<Vec<DisciplineDto>> {
    let mut stmt = conn.prepare("SELECT id, name, sort_index FROM disciplines ORDER BY sort_index, created_at")?;
    let rows = stmt
        .query_map([], |r| Ok(DisciplineDto { id: r.get(0)?, name: r.get(1)?, sort_index: r.get(2)? }))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn ensure_discipline_exists(conn: &Connection, id: &str) -> AppResult<()> {
    let exists: Option<i64> = conn.query_row("SELECT 1 FROM disciplines WHERE id = ?1", params![id], |r| r.get(0)).optional()?;
    if exists.is_none() {
        return Err(AppError::validation("所选学科不存在"));
    }
    Ok(())
}

pub fn create_discipline(conn: &Connection, name: &str) -> AppResult<DisciplineDto> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::validation("学科名称不能为空"));
    }
    let sort: i64 = conn.query_row("SELECT COALESCE(MAX(sort_index), -1) + 1 FROM disciplines", [], |r| r.get(0))?;
    let id = new_id();
    conn.execute(
        "INSERT INTO disciplines(id, name, sort_index, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
        params![id, name, sort, now()],
    )
    .map_err(|e| map_unique_violation(e, "学科名称已存在"))?;
    Ok(DisciplineDto { id, name: name.to_string(), sort_index: sort })
}

pub fn rename_discipline(conn: &Connection, id: &str, name: &str) -> AppResult<DisciplineDto> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::validation("学科名称不能为空"));
    }
    let n = conn
        .execute("UPDATE disciplines SET name = ?1, updated_at = ?2 WHERE id = ?3", params![name, now(), id])
        .map_err(|e| map_unique_violation(e, "学科名称已存在"))?;
    if n == 0 {
        return Err(AppError::not_found("学科"));
    }
    let sort: i64 = conn.query_row("SELECT sort_index FROM disciplines WHERE id = ?1", params![id], |r| r.get(0))?;
    Ok(DisciplineDto { id: id.to_string(), name: name.to_string(), sort_index: sort })
}

pub fn delete_discipline(conn: &Connection, id: &str) -> AppResult<()> {
    let used: i64 = conn.query_row("SELECT COUNT(*) FROM platforms WHERE discipline_id = ?1", params![id], |r| r.get(0))?;
    if used > 0 {
        return Err(AppError::conflict("该学科下还有平台，请先删除该学科下的平台后再删除学科"));
    }
    let n = conn.execute("DELETE FROM disciplines WHERE id = ?1", params![id])?;
    if n == 0 {
        return Err(AppError::not_found("学科"));
    }
    Ok(())
}

pub fn reorder_disciplines(conn: &Connection, ids: &[String]) -> AppResult<()> {
    for (i, id) in ids.iter().enumerate() {
        conn.execute("UPDATE disciplines SET sort_index = ?1, updated_at = ?2 WHERE id = ?3", params![i as i64, now(), id])?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 平台（属于某个学科）
// ---------------------------------------------------------------------------

pub fn list_platforms(conn: &Connection) -> AppResult<Vec<PlatformDto>> {
    let mut stmt = conn.prepare("SELECT id, discipline_id, name, sort_index FROM platforms ORDER BY sort_index, created_at")?;
    let rows = stmt
        .query_map([], |r| {
            Ok(PlatformDto { id: r.get(0)?, discipline_id: r.get::<_, Option<String>>(1)?.unwrap_or_default(), name: r.get(2)?, sort_index: r.get(3)? })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn create_platform(conn: &Connection, discipline_id: &str, name: &str) -> AppResult<PlatformDto> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::validation("平台名称不能为空"));
    }
    ensure_discipline_exists(conn, discipline_id)?;
    let sort: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_index), -1) + 1 FROM platforms WHERE discipline_id = ?1",
        params![discipline_id],
        |r| r.get(0),
    )?;
    let id = new_id();
    conn.execute(
        "INSERT INTO platforms(id, discipline_id, name, sort_index, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
        params![id, discipline_id, name, sort, now()],
    )
    .map_err(|e| map_unique_violation(e, "该学科下已存在同名平台"))?;
    Ok(PlatformDto { id, discipline_id: discipline_id.to_string(), name: name.to_string(), sort_index: sort })
}

pub fn rename_platform(conn: &Connection, id: &str, name: &str) -> AppResult<PlatformDto> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::validation("平台名称不能为空"));
    }
    let n = conn
        .execute("UPDATE platforms SET name = ?1, updated_at = ?2 WHERE id = ?3", params![name, now(), id])
        .map_err(|e| map_unique_violation(e, "该学科下已存在同名平台"))?;
    if n == 0 {
        return Err(AppError::not_found("平台"));
    }
    let (discipline_id, sort): (Option<String>, i64) = conn.query_row(
        "SELECT discipline_id, sort_index FROM platforms WHERE id = ?1",
        params![id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(PlatformDto { id: id.to_string(), discipline_id: discipline_id.unwrap_or_default(), name: name.to_string(), sort_index: sort })
}

pub fn delete_platform(conn: &Connection, id: &str) -> AppResult<()> {
    let used: i64 = conn.query_row("SELECT COUNT(*) FROM materials WHERE platform_id = ?1", params![id], |r| r.get(0))?;
    if used > 0 {
        return Err(AppError::conflict("该平台下还有章节，请先删除该平台下的章节后再删除平台"));
    }
    // 平台下没有章节（资料容器）时，其科目列表随平台一并删除（subjects.platform_id ON DELETE CASCADE）
    let n = conn.execute("DELETE FROM platforms WHERE id = ?1", params![id])?;
    if n == 0 {
        return Err(AppError::not_found("平台"));
    }
    Ok(())
}

pub fn reorder_platforms(conn: &Connection, ids: &[String]) -> AppResult<()> {
    // 不使用显式事务：调用方（如切章保存）可能已处于事务中，重复 BEGIN 会失败
    for (i, id) in ids.iter().enumerate() {
        conn.execute("UPDATE platforms SET sort_index = ?1, updated_at = ?2 WHERE id = ?3", params![i as i64, now(), id])?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 科目（属于某个平台，每个平台拥有独立科目列表）
// ---------------------------------------------------------------------------

pub fn list_subjects(conn: &Connection) -> AppResult<Vec<SubjectDto>> {
    let mut stmt = conn.prepare("SELECT id, platform_id, name, sort_index FROM subjects ORDER BY sort_index, created_at")?;
    let rows = stmt
        .query_map([], |r| {
            Ok(SubjectDto { id: r.get(0)?, platform_id: r.get::<_, Option<String>>(1)?.unwrap_or_default(), name: r.get(2)?, sort_index: r.get(3)? })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn create_subject(conn: &Connection, platform_id: &str, name: &str) -> AppResult<SubjectDto> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::validation("科目名称不能为空"));
    }
    ensure_platform_exists(conn, platform_id)?;
    let sort: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_index), -1) + 1 FROM subjects WHERE platform_id = ?1",
        params![platform_id],
        |r| r.get(0),
    )?;
    let id = new_id();
    conn.execute(
        "INSERT INTO subjects(id, platform_id, name, sort_index, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
        params![id, platform_id, name, sort, now()],
    )
    .map_err(|e| map_unique_violation(e, "该平台下已存在同名科目"))?;
    Ok(SubjectDto { id, platform_id: platform_id.to_string(), name: name.to_string(), sort_index: sort })
}

pub fn rename_subject(conn: &Connection, id: &str, name: &str) -> AppResult<SubjectDto> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::validation("科目名称不能为空"));
    }
    let platform_id: Option<Option<String>> = conn
        .query_row("SELECT platform_id FROM subjects WHERE id = ?1", params![id], |r| r.get(0))
        .optional()?;
    let Some(platform_id) = platform_id else {
        return Err(AppError::not_found("科目"));
    };
    conn.execute("UPDATE subjects SET name = ?1, updated_at = ?2 WHERE id = ?3", params![name, now(), id])
        .map_err(|e| map_unique_violation(e, "该平台下已存在同名科目"))?;
    let sort: i64 = conn.query_row("SELECT sort_index FROM subjects WHERE id = ?1", params![id], |r| r.get(0))?;
    Ok(SubjectDto { id: id.to_string(), platform_id: platform_id.unwrap_or_default(), name: name.to_string(), sort_index: sort })
}

pub fn delete_subject(conn: &Connection, id: &str) -> AppResult<()> {
    let used: i64 = conn.query_row("SELECT COUNT(*) FROM materials WHERE subject_id = ?1", params![id], |r| r.get(0))?;
    if used > 0 {
        return Err(AppError::conflict("该科目下还有章节，请先删除该科目下的章节后再删除科目"));
    }
    let n = conn.execute("DELETE FROM subjects WHERE id = ?1", params![id])?;
    if n == 0 {
        return Err(AppError::not_found("科目"));
    }
    Ok(())
}

pub fn reorder_subjects(conn: &Connection, ids: &[String]) -> AppResult<()> {
    for (i, id) in ids.iter().enumerate() {
        conn.execute("UPDATE subjects SET sort_index = ?1, updated_at = ?2 WHERE id = ?3", params![i as i64, now(), id])?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 资料
// ---------------------------------------------------------------------------

fn row_to_material(r: &rusqlite::Row<'_>) -> rusqlite::Result<MaterialDto> {
    Ok(MaterialDto {
        id: r.get(0)?,
        platform_id: r.get(1)?,
        subject_id: r.get(2)?,
        name: r.get(3)?,
        sort_index: r.get(4)?,
        created_at: r.get(5)?,
        updated_at: r.get(6)?,
    })
}

pub fn list_materials(conn: &Connection) -> AppResult<Vec<MaterialDto>> {
    let mut stmt = conn.prepare(
        "SELECT id, platform_id, subject_id, name, sort_index, created_at, updated_at FROM materials ORDER BY sort_index, created_at",
    )?;
    let rows = stmt.query_map([], row_to_material)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn get_material(conn: &Connection, id: &str) -> AppResult<Option<MaterialDto>> {
    let m = conn
        .query_row(
            "SELECT id, platform_id, subject_id, name, sort_index, created_at, updated_at FROM materials WHERE id = ?1",
            params![id],
            row_to_material,
        )
        .optional()?;
    Ok(m)
}

pub fn require_material(conn: &Connection, id: &str) -> AppResult<MaterialDto> {
    get_material(conn, id)?.ok_or_else(|| AppError::not_found("资料"))
}

fn ensure_platform_exists(conn: &Connection, id: &str) -> AppResult<()> {
    let exists: Option<i64> = conn.query_row("SELECT 1 FROM platforms WHERE id = ?1", params![id], |r| r.get(0)).optional()?;
    if exists.is_none() {
        return Err(AppError::validation("所选平台不存在"));
    }
    Ok(())
}

/// 科目现在归属某个平台：创建资料/章节时必须校验科目属于该平台
fn ensure_subject_in_platform(conn: &Connection, platform_id: &str, subject_id: &str) -> AppResult<()> {
    let owner: Option<Option<String>> = conn
        .query_row("SELECT platform_id FROM subjects WHERE id = ?1", params![subject_id], |r| r.get(0))
        .optional()?;
    match owner {
        None => Err(AppError::validation("所选科目不存在")),
        Some(owner) if owner.as_deref() != Some(platform_id) => Err(AppError::validation("所选科目不属于该平台")),
        Some(_) => Ok(()),
    }
}

pub fn create_material(conn: &Connection, platform_id: &str, subject_id: &str, name: &str) -> AppResult<MaterialDto> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::validation("资料名称不能为空"));
    }
    ensure_platform_exists(conn, platform_id)?;
    ensure_subject_in_platform(conn, platform_id, subject_id)?;
    let sort: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_index), -1) + 1 FROM materials WHERE platform_id = ?1 AND subject_id = ?2",
        params![platform_id, subject_id],
        |r| r.get(0),
    )?;
    let id = new_id();
    let ts = now();
    conn.execute(
        "INSERT INTO materials(id, platform_id, subject_id, name, sort_index, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
        params![id, platform_id, subject_id, name, sort, ts],
    )?;
    Ok(MaterialDto {
        id,
        platform_id: platform_id.to_string(),
        subject_id: subject_id.to_string(),
        name: name.to_string(),
        sort_index: sort,
        created_at: ts.clone(),
        updated_at: ts,
    })
}

pub fn rename_material(conn: &Connection, id: &str, name: &str) -> AppResult<MaterialDto> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::validation("资料名称不能为空"));
    }
    let n = conn.execute("UPDATE materials SET name = ?1, updated_at = ?2 WHERE id = ?3", params![name, now(), id])?;
    if n == 0 {
        return Err(AppError::not_found("资料"));
    }
    require_material(conn, id)
}

pub fn move_material(conn: &Connection, id: &str, platform_id: &str, subject_id: &str) -> AppResult<MaterialDto> {
    ensure_platform_exists(conn, platform_id)?;
    ensure_subject_in_platform(conn, platform_id, subject_id)?;
    let sort: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_index), -1) + 1 FROM materials WHERE platform_id = ?1 AND subject_id = ?2",
        params![platform_id, subject_id],
        |r| r.get(0),
    )?;
    let n = conn.execute(
        "UPDATE materials SET platform_id = ?1, subject_id = ?2, sort_index = ?3, updated_at = ?4 WHERE id = ?5",
        params![platform_id, subject_id, sort, now(), id],
    )?;
    if n == 0 {
        return Err(AppError::not_found("资料"));
    }
    require_material(conn, id)
}

pub fn delete_material(conn: &Connection, id: &str) -> AppResult<()> {
    let n = conn.execute("DELETE FROM materials WHERE id = ?1", params![id])?;
    if n == 0 {
        return Err(AppError::not_found("资料"));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 章节
// ---------------------------------------------------------------------------

fn row_to_chapter(r: &rusqlite::Row<'_>) -> rusqlite::Result<ChapterDto> {
    Ok(ChapterDto {
        id: r.get(0)?,
        material_id: r.get(1)?,
        title: r.get(2)?,
        page_start: r.get(3)?,
        page_end: r.get(4)?,
        sort_index: r.get(5)?,
    })
}

pub fn list_chapters(conn: &Connection, material_id: &str) -> AppResult<Vec<ChapterDto>> {
    let mut stmt = conn.prepare(
        "SELECT id, material_id, title, page_start, page_end, sort_index FROM chapters WHERE material_id = ?1 ORDER BY sort_index, created_at",
    )?;
    let rows = stmt.query_map(params![material_id], row_to_chapter)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn get_chapter(conn: &Connection, id: &str) -> AppResult<Option<ChapterDto>> {
    let c = conn
        .query_row(
            "SELECT id, material_id, title, page_start, page_end, sort_index FROM chapters WHERE id = ?1",
            params![id],
            row_to_chapter,
        )
        .optional()?;
    Ok(c)
}

pub fn require_chapter(conn: &Connection, id: &str) -> AppResult<ChapterDto> {
    get_chapter(conn, id)?.ok_or_else(|| AppError::not_found("章节"))
}

pub fn create_chapter(conn: &Connection, material_id: &str, title: &str, page_start: i64, page_end: i64, sort_index: i64) -> AppResult<ChapterDto> {
    let title = title.trim();
    if title.is_empty() {
        return Err(AppError::validation("章节标题不能为空"));
    }
    if page_start < 1 {
        return Err(AppError::validation("章节起始页必须从 1 开始"));
    }
    if page_end < page_start {
        return Err(AppError::validation("章节结束页不能小于起始页"));
    }
    let id = new_id();
    let ts = now();
    conn.execute(
        "INSERT INTO chapters(id, material_id, title, page_start, page_end, sort_index, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?7)",
        params![id, material_id, title, page_start, page_end, sort_index, ts],
    )?;
    Ok(ChapterDto { id, material_id: material_id.to_string(), title: title.to_string(), page_start, page_end, sort_index })
}

pub fn update_chapter_range(conn: &Connection, id: &str, title: &str, page_start: i64, page_end: i64) -> AppResult<ChapterDto> {
    let title = title.trim();
    if title.is_empty() {
        return Err(AppError::validation("章节标题不能为空"));
    }
    if page_start < 1 || page_end < page_start {
        return Err(AppError::validation("章节页码范围无效（页码从 1 开始且结束页不小于起始页）"));
    }
    let n = conn.execute(
        "UPDATE chapters SET title = ?1, page_start = ?2, page_end = ?3, updated_at = ?4 WHERE id = ?5",
        params![title, page_start, page_end, now(), id],
    )?;
    if n == 0 {
        return Err(AppError::not_found("章节"));
    }
    require_chapter(conn, id)
}

pub fn rename_chapter(conn: &Connection, id: &str, title: &str) -> AppResult<ChapterDto> {
    let cur = require_chapter(conn, id)?;
    update_chapter_range(conn, id, title, cur.page_start, cur.page_end)
}

pub fn delete_chapter(conn: &Connection, id: &str) -> AppResult<()> {
    let n = conn.execute("DELETE FROM chapters WHERE id = ?1", params![id])?;
    if n == 0 {
        return Err(AppError::not_found("章节"));
    }
    Ok(())
}

/// 直接在科目下新建一个章节：内部创建一个同名的隐藏资料容器（支持“每章一份 PDF”的用法），
/// 页码范围先记为占位 1–1；导入题目册后由前端按 PDF 页数自动填充，仍可在切章里修改。
pub fn create_chapter_entry(conn: &Connection, platform_id: &str, subject_id: &str, title: &str) -> AppResult<ChapterDto> {
    let title = title.trim();
    if title.is_empty() {
        return Err(AppError::validation("章节名称不能为空"));
    }
    ensure_platform_exists(conn, platform_id)?;
    ensure_subject_in_platform(conn, platform_id, subject_id)?;
    let dup: i64 = conn.query_row(
        "SELECT COUNT(*) FROM chapters c JOIN materials m ON m.id = c.material_id WHERE m.platform_id = ?1 AND m.subject_id = ?2 AND c.title = ?3",
        params![platform_id, subject_id, title],
        |r| r.get(0),
    )?;
    if dup > 0 {
        return Err(AppError::conflict(format!("该科目下已存在章节「{title}」")));
    }
    let tx = conn.unchecked_transaction()?;
    let material = create_material(&tx, platform_id, subject_id, title)?;
    let chapter = create_chapter(&tx, &material.id, title, 1, 1, 0)?;
    tx.commit()?;
    Ok(chapter)
}

/// 删除章节；若其所属资料下已没有任何章节，则一并删除该资料（级联删除 PDF 关联、题目、作答记录）。
/// 返回被删除资料的 PDF 相对路径，供调用方在确认无其他引用后清理磁盘文件。
pub fn delete_chapter_with_empty_material(conn: &Connection, id: &str) -> AppResult<Vec<String>> {
    let ch = require_chapter(conn, id)?;
    let tx = conn.unchecked_transaction()?;
    delete_chapter(&tx, id)?;
    let left: i64 = tx.query_row("SELECT COUNT(*) FROM chapters WHERE material_id = ?1", params![ch.material_id], |r| r.get(0))?;
    let mut rels: Vec<String> = Vec::new();
    if left == 0 {
        let mut stmt = tx.prepare("SELECT stored_rel_path FROM source_documents WHERE material_id = ?1")?;
        rels = stmt
            .query_map(params![ch.material_id], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        delete_material(&tx, &ch.material_id)?;
    }
    tx.commit()?;
    Ok(rels)
}

pub fn reorder_chapters(conn: &Connection, material_id: &str, ids: &[String]) -> AppResult<()> {
    for (i, id) in ids.iter().enumerate() {
        conn.execute(
            "UPDATE chapters SET sort_index = ?1, updated_at = ?2 WHERE id = ?3 AND material_id = ?4",
            params![i as i64, now(), id, material_id],
        )?;
    }
    Ok(())
}

/// 统计某章节的题目状态与任务数
pub fn chapter_counts(conn: &Connection, chapter_id: &str) -> AppResult<(i64, i64, i64, i64, i64)> {
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM questions WHERE chapter_id = ?1 AND deleted_at IS NULL",
        params![chapter_id],
        |r| r.get(0),
    )?;
    let confirmed: i64 = conn.query_row(
        "SELECT COUNT(*) FROM questions WHERE chapter_id = ?1 AND deleted_at IS NULL AND review_status = 'confirmed'",
        params![chapter_id],
        |r| r.get(0),
    )?;
    let pending: i64 = conn.query_row(
        "SELECT COUNT(*) FROM questions WHERE chapter_id = ?1 AND deleted_at IS NULL AND review_status = 'pending'",
        params![chapter_id],
        |r| r.get(0),
    )?;
    let flagged: i64 = conn.query_row(
        "SELECT COUNT(*) FROM questions WHERE chapter_id = ?1 AND deleted_at IS NULL AND review_status = 'flagged'",
        params![chapter_id],
        |r| r.get(0),
    )?;
    let jobs: i64 = conn.query_row("SELECT COUNT(*) FROM parse_jobs WHERE chapter_id = ?1", params![chapter_id], |r| r.get(0))?;
    Ok((total, confirmed, pending, flagged, jobs))
}

/// 组装完整目录树：学科 -> 平台 -> 科目 -> 资料 -> 章节（带计数）。
/// 启动时只加载这一份「目录 + 章节计数」摘要，不加载任何题干/选项/解析；
/// 题目状态计数与任务数各用一条聚合查询取回，避免逐章 N+1 查询拖慢启动。
pub fn get_catalogue_tree(conn: &Connection) -> AppResult<CatalogueTree> {
    use std::collections::HashMap;

    let disciplines = list_disciplines(conn)?;
    let platforms = list_platforms(conn)?;
    let subjects = list_subjects(conn)?;
    let materials = list_materials(conn)?;

    // 所有章节的题目计数（总数 / 已确认 / 待校对 / 标疑）一次 GROUP BY 取回
    let mut q_counts: HashMap<String, (i64, i64, i64, i64)> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT chapter_id, COUNT(*),
                    COALESCE(SUM(CASE WHEN review_status = 'confirmed' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN review_status = 'pending' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN review_status = 'flagged' THEN 1 ELSE 0 END), 0)
             FROM questions
             WHERE deleted_at IS NULL
             GROUP BY chapter_id",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            q_counts.insert(
                r.get::<_, String>(0)?,
                (r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?, r.get::<_, i64>(4)?),
            );
        }
    }
    let mut job_counts: HashMap<String, i64> = HashMap::new();
    {
        let mut stmt = conn.prepare("SELECT chapter_id, COUNT(*) FROM parse_jobs GROUP BY chapter_id")?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            job_counts.insert(r.get::<_, String>(0)?, r.get::<_, i64>(1)?);
        }
    }
    // 所有章节一次取回，按所属资料分组（保持 章节 sort_index, created_at 顺序）
    let mut chapters_by_material: HashMap<String, Vec<ChapterDto>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT id, material_id, title, page_start, page_end, sort_index FROM chapters ORDER BY material_id, sort_index, created_at",
        )?;
        let mut rows = stmt.query_map([], row_to_chapter)?;
        while let Some(c) = rows.next() {
            let c = c?;
            chapters_by_material.entry(c.material_id.clone()).or_default().push(c);
        }
    }

    let mut disc_nodes: Vec<DisciplineNode> = Vec::new();
    for d in disciplines {
        let mut platform_nodes: Vec<PlatformNode> = Vec::new();
        for p in platforms.iter().filter(|p| p.discipline_id == d.id) {
            let mut subject_nodes: Vec<SubjectNode> = Vec::new();
            for s in subjects.iter().filter(|s| s.platform_id == p.id) {
                let mut mat_nodes: Vec<MaterialNode> = Vec::new();
                for m in materials.iter().filter(|m| m.platform_id == p.id && m.subject_id == s.id) {
                    let sources = super::source_repo::list_sources(conn, &m.id)?;
                    let chapters = chapters_by_material.remove(&m.id).unwrap_or_default();
                    let mut chapter_nodes = Vec::with_capacity(chapters.len());
                    for c in chapters {
                        let (total, confirmed, pending, flagged) = q_counts.get(&c.id).copied().unwrap_or((0, 0, 0, 0));
                        let jobs = job_counts.get(&c.id).copied().unwrap_or(0);
                        chapter_nodes.push(ChapterNode {
                            chapter: c,
                            question_count: total,
                            confirmed_count: confirmed,
                            pending_count: pending,
                            flagged_count: flagged,
                            job_count: jobs,
                        });
                    }
                    mat_nodes.push(MaterialNode { material: m.clone(), sources, chapters: chapter_nodes });
                }
                subject_nodes.push(SubjectNode { subject: s.clone(), materials: mat_nodes });
            }
            platform_nodes.push(PlatformNode { platform: p.clone(), subjects: subject_nodes });
        }
        disc_nodes.push(DisciplineNode { discipline: d, platforms: platform_nodes });
    }
    Ok(CatalogueTree { disciplines: disc_nodes })
}
