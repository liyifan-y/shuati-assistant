//! 统一错误对象：`{ code, userMessage, retryable }`。
//! 约定：userMessage 面向用户且可安全展示；不得包含 API Key、完整 HTTP header 或敏感路径。

use serde::{Deserialize, Serialize};
use std::fmt;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: String,
    pub user_message: String,
    pub retryable: bool,
}

impl AppError {
    pub fn new(code: &str, user_message: impl Into<String>) -> Self {
        Self { code: code.to_string(), user_message: user_message.into(), retryable: false }
    }
    pub fn retryable(mut self, retryable: bool) -> Self {
        self.retryable = retryable;
        self
    }
    pub fn validation(message: impl Into<String>) -> Self {
        Self::new("validation_error", message)
    }
    pub fn not_found(what: &str) -> Self {
        Self::new("not_found", format!("未找到{what}"))
    }
    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new("conflict", message)
    }
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new("internal_error", message)
    }
    pub fn io(message: impl Into<String>) -> Self {
        Self::new("io_error", message).retryable(true)
    }
    pub fn provider(code: &str, message: impl Into<String>, retryable: bool) -> Self {
        Self { code: code.to_string(), user_message: message.into(), retryable }
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "[{}] {}", self.code, self.user_message)
    }
}

impl std::error::Error for AppError {}

impl From<rusqlite::Error> for AppError {
    fn from(e: rusqlite::Error) -> Self {
        match &e {
            rusqlite::Error::QueryReturnedNoRows => AppError::not_found("记录"),
            rusqlite::Error::SqliteFailure(err, msg) => {
                let text = msg.clone().unwrap_or_default();
                if text.contains("UNIQUE constraint failed") || text.contains("constraint failed") {
                    AppError::new("constraint_violation", "数据约束校验失败（可能存在重复名称或无效引用）")
                } else {
                    let _ = err;
                    AppError::new("db_error", "数据库操作失败")
                }
            }
            _ => AppError::new("db_error", "数据库操作失败"),
        }
    }
}

impl From<serde_json::Error> for AppError {
    fn from(_: serde_json::Error) -> Self {
        AppError::new("serialization_error", "数据序列化失败")
    }
}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        AppError::io(format!("文件操作失败：{}", e.kind()))
    }
}

pub type AppResult<T> = Result<T, AppError>;

/// 脱敏：任何形似 API Key / Bearer 令牌的片段都被替换为 `***`。
pub fn sanitize_secret_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for token in split_preserving_spaces(input) {
        let lower = token.to_ascii_lowercase();
        let secret_like = token.starts_with("sk-")
            || token.starts_with("ark-")
            || lower.starts_with("bearer")
            || token.starts_with("Bearer");
        if secret_like && token.len() > 6 {
            out.push_str("***");
        } else {
            out.push_str(token);
        }
    }
    out
}

fn split_preserving_spaces(s: &str) -> Vec<&str> {
    // split_inclusive on whitespace keeps everything intact
    let mut parts: Vec<&str> = Vec::new();
    let mut start = 0usize;
    for (i, ch) in s.char_indices() {
        if ch.is_whitespace() {
            if start < i {
                parts.push(&s[start..i]);
            }
            parts.push(&s[i..i + ch.len_utf8()]);
            start = i + ch.len_utf8();
        }
    }
    if start < s.len() {
        parts.push(&s[start..]);
    }
    parts
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_masks_keys() {
        let s = "error calling provider with sk-abc123456789 and Ark key ark-1234567890 Bearer xyz.abc";
        let masked = sanitize_secret_text(s);
        assert!(!masked.contains("sk-abc123456789"));
        assert!(!masked.contains("ark-1234567890"));
        assert!(masked.contains("***"));
    }

    #[test]
    fn error_serializes_camel_case() {
        let e = AppError::validation("bad").retryable(true);
        let v = serde_json::to_value(&e).unwrap();
        assert_eq!(v["code"], "validation_error");
        assert_eq!(v["userMessage"], "bad");
        assert_eq!(v["retryable"], true);
    }
}
