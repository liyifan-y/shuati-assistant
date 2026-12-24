use crate::commands::Ctx;
use crate::domain::*;
use crate::error::AppResult;
use crate::services::{parse_service, settings_service};

#[tauri::command]
pub fn get_parse_defaults(state: Ctx<'_>) -> AppResult<ParseJobOptions> {
    settings_service::parse_defaults(&state)
}

#[tauri::command]
pub fn plan_parse(state: Ctx<'_>, chapter_id: String, options: ParseJobOptions) -> AppResult<ParsePlan> {
    parse_service::plan_parse(&state, &chapter_id, &options)
}

#[tauri::command]
pub fn start_parse(state: Ctx<'_>, chapter_id: String, options: ParseJobOptions) -> AppResult<JobSnapshot> {
    // 关键写入前自动备份（节流）
    let _ = crate::services::backup_service::auto_backup(&state, "before_parse");
    let ctx = state.inner().clone();
    parse_service::start_parse(&ctx, &chapter_id, options)
}

#[tauri::command]
pub fn get_parse_job(state: Ctx<'_>, job_id: String) -> AppResult<JobSnapshot> {
    parse_service::get_snapshot(&state, &job_id)
}

#[tauri::command]
pub fn list_parse_jobs(state: Ctx<'_>, chapter_id: String) -> AppResult<Vec<JobSnapshot>> {
    parse_service::list_jobs(&state, &chapter_id)
}

#[tauri::command]
pub fn cancel_parse_job(state: Ctx<'_>, job_id: String) -> AppResult<JobSnapshot> {
    let ctx = state.inner().clone();
    parse_service::cancel_job(&ctx, &job_id)
}

#[tauri::command]
pub fn retry_parse_block(state: Ctx<'_>, block_id: String) -> AppResult<JobSnapshot> {
    let ctx = state.inner().clone();
    parse_service::retry_block(&ctx, &block_id)
}

#[tauri::command]
pub fn list_parse_blocks(state: Ctx<'_>, job_id: String) -> AppResult<Vec<ParseBlockDto>> {
    parse_service::list_blocks(&state, &job_id)
}
