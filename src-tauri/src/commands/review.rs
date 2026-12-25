use crate::commands::Ctx;
use crate::domain::*;
use crate::error::AppResult;
use crate::services::{answer_match_service, review_service};

#[tauri::command]
pub fn list_review_questions(state: Ctx<'_>, chapter_id: String, filter: Option<ReviewFilter>) -> AppResult<Vec<QuestionDto>> {
    review_service::list_review_questions(&state, &chapter_id, filter)
}

#[tauri::command]
pub fn get_question(state: Ctx<'_>, question_id: String) -> AppResult<QuestionDto> {
    review_service::get_question(&state, &question_id)
}

#[tauri::command]
pub fn update_question_answer(
    state: Ctx<'_>,
    question_id: String,
    correct_keys: Vec<String>,
    explanation: Option<String>,
) -> AppResult<QuestionDto> {
    let _ = crate::services::backup_service::auto_backup(&state, "before_edit_answer");
    review_service::update_question_answer(&state, &question_id, correct_keys, explanation)
}

#[tauri::command]
pub fn save_question_draft(state: Ctx<'_>, question_id: String, patch: QuestionPatch) -> AppResult<QuestionDto> {
    review_service::save_question_draft(&state, &question_id, patch)
}

#[tauri::command]
pub fn confirm_question(state: Ctx<'_>, question_id: String) -> AppResult<QuestionDto> {
    review_service::confirm_question(&state, &question_id)
}

#[tauri::command]
pub fn flag_question(state: Ctx<'_>, question_id: String) -> AppResult<QuestionDto> {
    review_service::flag_question(&state, &question_id)
}

#[tauri::command]
pub fn confirm_chapter(state: Ctx<'_>, chapter_id: String, only_warning_free: bool) -> AppResult<i64> {
    let _ = crate::services::backup_service::auto_backup(&state, "before_confirm");
    review_service::confirm_chapter(&state, &chapter_id, only_warning_free)
}

#[tauri::command]
pub fn merge_questions(state: Ctx<'_>, source_ids: Vec<String>, target_patch: MergePatch) -> AppResult<QuestionDto> {
    review_service::merge_questions(&state, &source_ids, target_patch)
}

#[tauri::command]
pub fn delete_question(state: Ctx<'_>, question_id: String) -> AppResult<()> {
    review_service::delete_question(&state, &question_id)
}

#[tauri::command]
pub fn get_question_sources(state: Ctx<'_>, question_id: String) -> AppResult<Vec<SourceRef>> {
    review_service::get_question_sources(&state, &question_id)
}

#[tauri::command]
pub fn pair_answers(state: Ctx<'_>, chapter_id: String) -> AppResult<PairingReport> {
    answer_match_service::pair_answers(&state, &chapter_id)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn manual_pair_answer(
    state: Ctx<'_>,
    question_id: String,
    source_id: String,
    page_start: i64,
    page_end: i64,
    excerpt: Option<String>,
    correct_keys: Option<Vec<String>>,
    explanation: Option<String>,
) -> AppResult<QuestionDto> {
    review_service::manual_pair_answer(&state, &question_id, &source_id, page_start, page_end, excerpt, correct_keys, explanation)
}

#[tauri::command]
pub fn list_question_versions(state: Ctx<'_>, question_id: String) -> AppResult<Vec<QuestionVersionDto>> {
    review_service::list_versions(&state, &question_id)
}

#[tauri::command]
pub fn list_question_candidates(state: Ctx<'_>, question_id: String) -> AppResult<Vec<QuestionCandidateDto>> {
    review_service::list_candidates(&state, &question_id)
}

#[tauri::command]
pub fn adopt_question_version(state: Ctx<'_>, question_id: String, version_id: String) -> AppResult<QuestionDto> {
    review_service::adopt_candidate_or_version(&state, &question_id, &version_id)
}
