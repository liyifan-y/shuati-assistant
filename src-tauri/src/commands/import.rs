use crate::commands::Ctx;
use crate::domain::*;
use crate::error::AppResult;
use crate::repositories::source_repo;
use crate::services::import_service;

#[tauri::command]
pub fn import_source(state: Ctx<'_>, path: String, material_id: String, role: SourceRole) -> AppResult<SourceDocumentDto> {
    import_service::import_source(&state, &path, &material_id, role)
}

#[tauri::command]
pub fn preflight_source(state: Ctx<'_>, source_id: String) -> AppResult<PreflightReport> {
    import_service::preflight_source(&state, &source_id)
}

#[tauri::command]
pub fn save_chapter_ranges(state: Ctx<'_>, source_id: String, ranges: Vec<ChapterRangeInput>) -> AppResult<Vec<ChapterDto>> {
    import_service::save_chapter_ranges(&state, &source_id, &ranges)
}

#[tauri::command]
pub fn delete_source(state: Ctx<'_>, source_id: String) -> AppResult<()> {
    import_service::delete_source(&state, &source_id)
}

#[tauri::command]
pub fn list_sources(state: Ctx<'_>, material_id: String) -> AppResult<Vec<SourceDocumentDto>> {
    state.with_db(|conn| source_repo::list_sources(conn, &material_id))
}
