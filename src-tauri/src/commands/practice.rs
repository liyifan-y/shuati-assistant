use crate::commands::Ctx;
use crate::domain::*;
use crate::error::AppResult;
use crate::services::practice_service;

#[tauri::command]
pub fn start_practice(state: Ctx<'_>, filter: PracticeFilter, mode: PracticeMode, target_count: Option<i64>) -> AppResult<SessionDto> {
    practice_service::start_practice(&state, filter, mode, target_count)
}

#[tauri::command]
pub fn get_next_question(state: Ctx<'_>, session_id: String) -> AppResult<Option<QuestionDto>> {
    practice_service::get_next_question(&state, &session_id)
}

#[tauri::command]
pub fn submit_answer(
    state: Ctx<'_>,
    session_id: String,
    question_id: String,
    selected_keys: Vec<String>,
    self_correct: Option<bool>,
    user_answer: Option<String>,
) -> AppResult<GradeResult> {
    let _ = crate::services::backup_service::auto_backup(&state, "before_attempt");
    practice_service::submit_answer(&state, &session_id, &question_id, &selected_keys, self_correct, user_answer.as_deref())
}

#[tauri::command]
pub fn get_session_sheet(state: Ctx<'_>, session_id: String) -> AppResult<Vec<SheetItemDto>> {
    practice_service::get_session_sheet(&state, &session_id)
}

#[tauri::command]
pub fn resume_practice(state: Ctx<'_>, session_id: String) -> AppResult<SessionDto> {
    practice_service::resume_practice(&state, &session_id)
}

#[tauri::command]
pub fn abandon_practice(state: Ctx<'_>, session_id: String) -> AppResult<SessionDto> {
    practice_service::abandon_practice(&state, &session_id)
}

#[tauri::command]
pub fn set_question_tag(state: Ctx<'_>, question_id: String, tag: QuestionTag, enabled: bool) -> AppResult<()> {
    practice_service::set_question_tag(&state, &question_id, tag, enabled)
}

#[tauri::command]
pub fn resolve_wrong_item(state: Ctx<'_>, question_id: String, action: WrongAction) -> AppResult<()> {
    practice_service::resolve_wrong_item(&state, &question_id, action)
}

#[tauri::command]
pub fn list_sessions(state: Ctx<'_>, limit: Option<i64>) -> AppResult<Vec<SessionDto>> {
    practice_service::list_sessions(&state, limit)
}

#[tauri::command]
pub fn delete_practice_session(state: Ctx<'_>, session_id: String) -> AppResult<()> {
    practice_service::delete_practice_session(&state, &session_id)
}

#[tauri::command]
pub fn list_session_attempts(state: Ctx<'_>, session_id: String) -> AppResult<Vec<SessionAttemptDto>> {
    practice_service::list_session_attempts(&state, &session_id)
}

#[tauri::command]
pub fn search_questions(state: Ctx<'_>, query: SearchQuery) -> AppResult<Vec<QuestionDto>> {
    practice_service::search_questions(&state, query)
}

#[tauri::command]
pub fn get_question_meta(state: Ctx<'_>, question_id: String) -> AppResult<QuestionMeta> {
    practice_service::get_question_meta(&state, &question_id)
}

#[tauri::command]
pub fn get_stats(state: Ctx<'_>) -> AppResult<StatsDto> {
    practice_service::get_stats(&state)
}

#[tauri::command]
pub fn list_wrong_items(state: Ctx<'_>) -> AppResult<Vec<WrongItemDto>> {
    practice_service::list_wrong_items(&state)
}

#[tauri::command]
pub fn set_wrong_reason(state: Ctx<'_>, question_id: String, reasons: Vec<String>) -> AppResult<()> {
    practice_service::set_wrong_reason(&state, &question_id, &reasons)
}
