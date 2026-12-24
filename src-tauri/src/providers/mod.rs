pub mod mock;
pub mod openai_compatible;
pub mod prompts;
pub mod volcengine;
pub mod deepseek;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};

use crate::domain::ThinkingMode;
use crate::error::{sanitize_secret_text, AppError};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageInput {
    pub page_number: i64,
    pub png_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderRequestOptions {
    pub provider: String,
    pub base_url: String,
    pub model: String,
    pub temperature: f64,
    pub timeout_secs: i64,
    pub thinking: ThinkingMode,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParseRequest {
    pub job_id: String,
    pub block_id: String,
    pub block_index: i64,
    pub chapter_title: String,
    pub page_start: i64,
    pub page_end: i64,
    /// 带 `=== 第 N 页 ===` 标记的块文本
    pub pages_text: String,
    pub images: Vec<ImageInput>,
    pub fingerprint: String,
    pub options: ProviderRequestOptions,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ProviderRawResponse {
    pub content: String,
    pub prompt_tokens: i64,
    pub completion_tokens: i64,
    pub request_id: Option<String>,
    pub latency_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}

impl ProviderError {
    pub fn new(code: &str, message: impl Into<String>, retryable: bool) -> Self {
        Self { code: code.to_string(), message: sanitize_secret_text(&message.into()), retryable }
    }
    pub fn to_app_error(&self) -> AppError {
        AppError::provider(&self.code, self.message.clone(), self.retryable)
    }
}

impl std::fmt::Display for ProviderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for ProviderError {}

#[async_trait]
pub trait ParseProvider: Send + Sync {
    fn name(&self) -> &str;
    fn model(&self) -> &str;
    fn supports_vision(&self) -> bool;
    /// 文本解析：发送块文本
    async fn parse_text(&self, req: &ParseRequest) -> Result<ProviderRawResponse, ProviderError>;
    /// 视觉补跑：发送块文本 + 页面图（仅缺失文本层的页）
    async fn parse_images(&self, req: &ParseRequest) -> Result<ProviderRawResponse, ProviderError>;
    /// 连通性/凭据测试（不产生业务 token 消耗）
    async fn test_connection(&self) -> Result<crate::domain::ProviderTestResult, ProviderError>;
}
