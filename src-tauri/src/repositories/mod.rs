pub mod catalog_repo;
pub mod ocr_repo;
pub mod parse_repo;
pub mod practice_repo;
pub mod question_repo;
pub mod settings_repo;
pub mod source_repo;

use crate::domain::now_utc;
use crate::error::{AppError, AppResult};

pub(crate) fn now() -> String {
    now_utc()
}

/// 将 SQLite 唯一约束/外键错误转成友好业务错误，其余保持通用数据库错误。
pub(crate) fn map_unique_violation(e: rusqlite::Error, conflict_msg: &str) -> AppError {
    let text = e.to_string();
    if text.contains("UNIQUE constraint failed") {
        return AppError::conflict(conflict_msg);
    }
    if text.contains("FOREIGN KEY constraint failed") {
        return AppError::validation("存在无效的关联引用，操作被拒绝");
    }
    if text.contains("CHECK constraint failed") {
        return AppError::validation("数据不满足约束条件（请检查页码、题型或状态取值）");
    }
    e.into()
}

/// 解析 JSON 字符串数组，失败返回空列表（用于历史数据容错）
pub(crate) fn parse_json_vec<T: serde::de::DeserializeOwned>(raw: &str) -> Vec<T> {
    serde_json::from_str(raw).unwrap_or_default()
}

pub(crate) fn to_json<T: serde::Serialize + ?Sized>(v: &T) -> AppResult<String> {
    serde_json::to_string(v).map_err(AppError::from)
}
