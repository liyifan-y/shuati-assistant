use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::commands::Ctx;
use crate::error::AppResult;
use crate::services::import_service;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageText {
    pub page_number: i64,
    pub text: String,
    pub from_ocr: bool,
}

/// 只返回 data root 内已导入 PDF 的字节（base64），前端 PDF.js 直接渲染；不暴露任意文件路径。
#[tauri::command]
pub fn read_source_base64(state: Ctx<'_>, source_id: String) -> AppResult<String> {
    let bytes = import_service::read_source_bytes(&state, &source_id)?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[tauri::command]
pub fn get_page_texts(state: Ctx<'_>, source_id: String, page_start: i64, page_end: i64) -> AppResult<Vec<PageText>> {
    let rows = import_service::get_page_texts(&state, &source_id, page_start, page_end)?;
    Ok(rows.into_iter().map(|(page_number, text, from_ocr)| PageText { page_number, text, from_ocr }).collect())
}
