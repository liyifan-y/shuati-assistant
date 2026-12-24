use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThinkingMode {
    Disabled,
    Enabled,
    Auto,
}

impl ThinkingMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            ThinkingMode::Disabled => "disabled",
            ThinkingMode::Enabled => "enabled",
            ThinkingMode::Auto => "auto",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "disabled" => Some(Self::Disabled),
            "enabled" => Some(Self::Enabled),
            "auto" => Some(Self::Auto),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobStatus {
    Pending,
    Running,
    Succeeded,
    Partial,
    Failed,
    Cancelled,
}

impl JobStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            JobStatus::Pending => "pending",
            JobStatus::Running => "running",
            JobStatus::Succeeded => "succeeded",
            JobStatus::Partial => "partial",
            JobStatus::Failed => "failed",
            JobStatus::Cancelled => "cancelled",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "pending" => Some(Self::Pending),
            "running" => Some(Self::Running),
            "succeeded" => Some(Self::Succeeded),
            "partial" => Some(Self::Partial),
            "failed" => Some(Self::Failed),
            "cancelled" => Some(Self::Cancelled),
            _ => None,
        }
    }
    pub fn is_terminal(&self) -> bool {
        matches!(self, JobStatus::Succeeded | JobStatus::Partial | JobStatus::Failed | JobStatus::Cancelled)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BlockStatus {
    Pending,
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

impl BlockStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            BlockStatus::Pending => "pending",
            BlockStatus::Running => "running",
            BlockStatus::Succeeded => "succeeded",
            BlockStatus::Failed => "failed",
            BlockStatus::Cancelled => "cancelled",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "pending" => Some(Self::Pending),
            "running" => Some(Self::Running),
            "succeeded" => Some(Self::Succeeded),
            "failed" => Some(Self::Failed),
            "cancelled" => Some(Self::Cancelled),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParseJobOptions {
    pub provider: String,
    pub model: String,
    pub base_url: Option<String>,
    pub temperature: f64,
    pub timeout_secs: i64,
    pub thinking: ThinkingMode,
    pub overlap_pages: i64,
    pub max_retries: i64,
    #[serde(default)]
    pub reparse: bool,
    #[serde(default)]
    pub allow_vision: bool,
}

impl Default for ParseJobOptions {
    fn default() -> Self {
        Self {
            provider: "volcengine".into(),
            model: "doubao-seed-2-2-turbo-261215".into(),
            base_url: None,
            temperature: 0.1,
            timeout_secs: 120,
            thinking: ThinkingMode::Disabled,
            overlap_pages: 1,
            max_retries: 2,
            reparse: false,
            allow_vision: false,
        }
    }
}

impl ParseJobOptions {
    pub fn validate(&self) -> AppResult<()> {
        if self.provider.trim().is_empty() {
            return Err(AppError::validation("provider 不能为空"));
        }
        if self.model.trim().is_empty() {
            return Err(AppError::validation("模型名不能为空"));
        }
        if !(0.0..=2.0).contains(&self.temperature) {
            return Err(AppError::validation("temperature 必须在 0~2 之间"));
        }
        if !(5..=600).contains(&self.timeout_secs) {
            return Err(AppError::validation("timeoutSecs 必须在 5~600 秒之间"));
        }
        if !(0..=2).contains(&self.overlap_pages) {
            return Err(AppError::validation("overlapPages 只能为 0、1 或 2"));
        }
        if !(0..=5).contains(&self.max_retries) {
            return Err(AppError::validation("maxRetries 必须在 0~5 之间"));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ParsePlanBlock {
    pub block_index: i64,
    pub page_start: i64,
    pub page_end: i64,
    pub char_count: i64,
    pub fingerprint: String,
    pub cached: bool,
    pub needs_ocr: bool,
    pub missing_text_pages: Vec<i64>,
    pub allow_vision: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ParsePlan {
    pub chapter_id: String,
    pub chapter_title: String,
    pub provider: String,
    pub model: String,
    pub blocks: Vec<ParsePlanBlock>,
    pub total_chars: i64,
    pub cached_blocks: i64,
    pub estimated_prompt_tokens: i64,
    pub estimated_cost_yuan: f64,
    pub price_note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JobSnapshot {
    pub id: String,
    pub chapter_id: String,
    pub status: JobStatus,
    pub provider: String,
    pub model: String,
    pub current_block: i64,
    pub total_blocks: i64,
    pub completed_blocks: i64,
    pub failed_blocks: i64,
    pub suspicious_count: i64,
    pub prompt_tokens: i64,
    pub completion_tokens: i64,
    pub estimated_cost_yuan: f64,
    pub resumable: bool,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub finished_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ParseBlockDto {
    pub id: String,
    pub job_id: String,
    pub block_index: i64,
    pub page_start: i64,
    pub page_end: i64,
    pub status: BlockStatus,
    pub attempt_count: i64,
    pub cache_hit: bool,
    pub question_count: i64,
    pub suspicious_count: i64,
    pub prompt_tokens: i64,
    pub completion_tokens: i64,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub raw_response: Option<String>,
    pub updated_at: String,
}

/// 解析 job 的持久化行（内部使用）
#[derive(Debug, Clone)]
pub struct ParseJobRow {
    pub id: String,
    pub chapter_id: String,
    pub status: JobStatus,
    pub provider: String,
    pub model: String,
    pub options: ParseJobOptions,
    pub current_block: i64,
    pub total_blocks: i64,
    pub completed_blocks: i64,
    pub failed_blocks: i64,
    pub suspicious_count: i64,
    pub prompt_tokens: i64,
    pub completion_tokens: i64,
    pub estimated_cost_yuan: f64,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub finished_at: Option<String>,
}

impl ParseJobRow {
    pub fn to_snapshot(&self, pending_like_blocks: i64) -> JobSnapshot {
        let resumable = match self.status {
            JobStatus::Succeeded => false,
            _ => pending_like_blocks > 0 || self.failed_blocks > 0 || !self.status.is_terminal(),
        };
        JobSnapshot {
            id: self.id.clone(),
            chapter_id: self.chapter_id.clone(),
            status: self.status,
            provider: self.provider.clone(),
            model: self.model.clone(),
            current_block: self.current_block,
            total_blocks: self.total_blocks,
            completed_blocks: self.completed_blocks,
            failed_blocks: self.failed_blocks,
            suspicious_count: self.suspicious_count,
            prompt_tokens: self.prompt_tokens,
            completion_tokens: self.completion_tokens,
            estimated_cost_yuan: self.estimated_cost_yuan,
            resumable,
            error_code: self.error_code.clone(),
            error_message: self.error_message.clone(),
            created_at: self.created_at.clone(),
            updated_at: self.updated_at.clone(),
            finished_at: self.finished_at.clone(),
        }
    }
}

/// 解析块持久化行
#[derive(Debug, Clone)]
pub struct ParseBlockRow {
    pub id: String,
    pub job_id: String,
    pub block_index: i64,
    pub page_start: i64,
    pub page_end: i64,
    pub status: BlockStatus,
    pub cache_key: String,
    pub attempt_count: i64,
    pub cache_hit: bool,
    pub question_count: i64,
    pub suspicious_count: i64,
    pub prompt_tokens: i64,
    pub completion_tokens: i64,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub raw_response: Option<String>,
    pub parsed_json: Option<String>,
    pub updated_at: String,
}

impl ParseBlockRow {
    pub fn to_dto(&self) -> ParseBlockDto {
        ParseBlockDto {
            id: self.id.clone(),
            job_id: self.job_id.clone(),
            block_index: self.block_index,
            page_start: self.page_start,
            page_end: self.page_end,
            status: self.status,
            attempt_count: self.attempt_count,
            cache_hit: self.cache_hit,
            question_count: self.question_count,
            suspicious_count: self.suspicious_count,
            prompt_tokens: self.prompt_tokens,
            completion_tokens: self.completion_tokens,
            error_code: self.error_code.clone(),
            error_message: self.error_message.clone(),
            raw_response: self.raw_response.clone(),
            updated_at: self.updated_at.clone(),
        }
    }
}
