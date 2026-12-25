use crate::commands::Ctx;
use crate::domain::*;
use crate::error::AppResult;
use crate::repositories::catalog_repo;

#[tauri::command]
pub fn get_catalogue_tree(state: Ctx<'_>) -> AppResult<CatalogueTree> {
    state.with_db(|conn| catalog_repo::get_catalogue_tree(conn))
}

#[tauri::command]
pub fn create_discipline(state: Ctx<'_>, name: String) -> AppResult<DisciplineDto> {
    state.with_db(|conn| catalog_repo::create_discipline(conn, &name))
}

#[tauri::command]
pub fn rename_discipline(state: Ctx<'_>, id: String, name: String) -> AppResult<DisciplineDto> {
    state.with_db(|conn| catalog_repo::rename_discipline(conn, &id, &name))
}

#[tauri::command]
pub fn delete_discipline(state: Ctx<'_>, id: String) -> AppResult<()> {
    state.with_db(|conn| catalog_repo::delete_discipline(conn, &id))
}

#[tauri::command]
pub fn reorder_disciplines(state: Ctx<'_>, ids: Vec<String>) -> AppResult<()> {
    state.with_db(|conn| catalog_repo::reorder_disciplines(conn, &ids))
}

#[tauri::command]
pub fn create_platform(state: Ctx<'_>, discipline_id: String, name: String) -> AppResult<PlatformDto> {
    state.with_db(|conn| catalog_repo::create_platform(conn, &discipline_id, &name))
}

#[tauri::command]
pub fn rename_platform(state: Ctx<'_>, id: String, name: String) -> AppResult<PlatformDto> {
    state.with_db(|conn| catalog_repo::rename_platform(conn, &id, &name))
}

#[tauri::command]
pub fn delete_platform(state: Ctx<'_>, id: String) -> AppResult<()> {
    state.with_db(|conn| catalog_repo::delete_platform(conn, &id))
}

#[tauri::command]
pub fn reorder_platforms(state: Ctx<'_>, ids: Vec<String>) -> AppResult<()> {
    state.with_db(|conn| catalog_repo::reorder_platforms(conn, &ids))
}

#[tauri::command]
pub fn create_subject(state: Ctx<'_>, platform_id: String, name: String) -> AppResult<SubjectDto> {
    state.with_db(|conn| catalog_repo::create_subject(conn, &platform_id, &name))
}

#[tauri::command]
pub fn rename_subject(state: Ctx<'_>, id: String, name: String) -> AppResult<SubjectDto> {
    state.with_db(|conn| catalog_repo::rename_subject(conn, &id, &name))
}

#[tauri::command]
pub fn delete_subject(state: Ctx<'_>, id: String) -> AppResult<()> {
    state.with_db(|conn| catalog_repo::delete_subject(conn, &id))
}

#[tauri::command]
pub fn reorder_subjects(state: Ctx<'_>, ids: Vec<String>) -> AppResult<()> {
    state.with_db(|conn| catalog_repo::reorder_subjects(conn, &ids))
}

#[tauri::command]
pub fn create_material(state: Ctx<'_>, platform_id: String, subject_id: String, name: String) -> AppResult<MaterialDto> {
    state.with_db(|conn| catalog_repo::create_material(conn, &platform_id, &subject_id, &name))
}

#[tauri::command]
pub fn rename_material(state: Ctx<'_>, id: String, name: String) -> AppResult<MaterialDto> {
    state.with_db(|conn| catalog_repo::rename_material(conn, &id, &name))
}

#[tauri::command]
pub fn move_material(state: Ctx<'_>, id: String, platform_id: String, subject_id: String) -> AppResult<MaterialDto> {
    state.with_db(|conn| catalog_repo::move_material(conn, &id, &platform_id, &subject_id))
}

#[tauri::command]
pub fn delete_material(state: Ctx<'_>, id: String) -> AppResult<()> {
    state.with_db(|conn| catalog_repo::delete_material(conn, &id))
}

/// 在科目下直接新建章节（目录按 学科 → 平台 → 科目 → 章节 展示，资料层由程序内部维护）
#[tauri::command]
pub fn create_chapter_entry(state: Ctx<'_>, platform_id: String, subject_id: String, title: String) -> AppResult<ChapterDto> {
    state.with_db(|conn| catalog_repo::create_chapter_entry(conn, &platform_id, &subject_id, &title))
}

#[tauri::command]
pub fn rename_chapter(state: Ctx<'_>, id: String, title: String) -> AppResult<ChapterDto> {
    state.with_db(|conn| catalog_repo::rename_chapter(conn, &id, &title))
}

#[tauri::command]
pub fn delete_chapter(state: Ctx<'_>, id: String) -> AppResult<()> {
    let rels = state.with_db(|conn| catalog_repo::delete_chapter_with_empty_material(conn, &id))?;
    for rel in rels {
        let still_used: i64 = state.with_db(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM source_documents WHERE stored_rel_path = ?1",
                rusqlite::params![rel],
                |r| r.get(0),
            )?)
        })?;
        if still_used == 0 {
            if let Ok(path) = crate::services::import_service::resolve_in_data_root(&state.data_root(), &rel) {
                let _ = std::fs::remove_file(path);
            }
        }
    }
    Ok(())
}
