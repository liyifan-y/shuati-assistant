use crate::commands::Ctx;
use crate::domain::*;
use crate::error::AppResult;
use crate::services::ocr_service;

#[tauri::command]
pub fn run_ocr(state: Ctx<'_>, source_id: String, page_numbers: Option<Vec<i64>>, dpi: Option<i64>) -> AppResult<OcrJobSnapshot> {
    let ctx = state.inner().clone();
    ocr_service::run_ocr(&ctx, &source_id, page_numbers, dpi)
}

#[tauri::command]
pub fn get_ocr_job(state: Ctx<'_>, job_id: String) -> AppResult<OcrJobSnapshot> {
    ocr_service::get_ocr_job(&state, &job_id)
}

#[tauri::command]
pub fn get_latest_ocr_job(state: Ctx<'_>, source_id: String) -> AppResult<Option<OcrJobSnapshot>> {
    ocr_service::get_latest_ocr_job(&state, &source_id)
}

#[tauri::command]
pub fn cancel_ocr_job(state: Ctx<'_>, job_id: String) -> AppResult<OcrJobSnapshot> {
    ocr_service::cancel_ocr_job(&state, &job_id)
}

#[tauri::command]
pub fn list_ocr_pages(state: Ctx<'_>, source_id: String) -> AppResult<Vec<OcrPageResult>> {
    ocr_service::list_ocr_pages(&state, &source_id)
}
