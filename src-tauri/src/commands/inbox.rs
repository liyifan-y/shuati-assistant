use crate::commands::Ctx;
use crate::domain::*;
use crate::error::AppResult;
use crate::services::inbox_service;

#[tauri::command]
pub fn submit_inbox_upload(
    state: Ctx<'_>,
    chapter_id: String,
    question_path: String,
    answer_path: Option<String>,
    note: Option<String>,
) -> AppResult<InboxUploadDto> {
    inbox_service::submit_inbox_upload(&state, &chapter_id, &question_path, answer_path.as_deref(), note.as_deref())
}

#[tauri::command]
pub fn list_inbox_uploads(state: Ctx<'_>, chapter_id: Option<String>) -> AppResult<Vec<InboxUploadDto>> {
    inbox_service::list_inbox_uploads(&state, chapter_id.as_deref())
}

#[tauri::command]
pub fn delete_inbox_upload(state: Ctx<'_>, id: String) -> AppResult<()> {
    inbox_service::delete_inbox_upload(&state, &id)
}
