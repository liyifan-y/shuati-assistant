use crate::commands::Ctx;
use crate::domain::*;
use crate::error::AppResult;
use crate::repositories::catalog_repo;

#[tauri::command]
pub fn get_catalogue_tree(state: Ctx<'_>) -> AppResult<CatalogueTree> {
    state.with_db(|conn| catalog_repo::get_catalogue_tree(conn))
}

#[tauri::command]
pub fn create_platform(state: Ctx<'_>, name: String) -> AppResult<PlatformDto> {
    state.with_db(|conn| catalog_repo::create_platform(conn, &name))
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
pub fn create_subject(state: Ctx<'_>, name: String) -> AppResult<SubjectDto> {
    state.with_db(|conn| catalog_repo::create_subject(conn, &name))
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

#[tauri::command]
pub fn rename_chapter(state: Ctx<'_>, id: String, title: String) -> AppResult<ChapterDto> {
    state.with_db(|conn| catalog_repo::rename_chapter(conn, &id, &title))
}

#[tauri::command]
pub fn delete_chapter(state: Ctx<'_>, id: String) -> AppResult<()> {
    state.with_db(|conn| catalog_repo::delete_chapter(conn, &id))
}
