use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OcrJobStatus {
    Pending,
    Running,
    Succeeded,
    Partial,
    Failed,
    Cancelled,
}

impl OcrJobStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            OcrJobStatus::Pending => "pending",
            OcrJobStatus::Running => "running",
            OcrJobStatus::Succeeded => "succeeded",
            OcrJobStatus::Partial => "partial",
            OcrJobStatus::Failed => "failed",
            OcrJobStatus::Cancelled => "cancelled",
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
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrBlock {
    pub text: String,
    pub confidence: f64,
    pub r#box: Option<[f64; 4]>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrPageResult {
    pub page_number: i64,
    pub text: String,
    pub blocks: Vec<OcrBlock>,
    pub avg_confidence: f64,
    pub char_count: i64,
    pub garbled_ratio: f64,
    pub quality: String,
    pub quality_reasons: Vec<String>,
    pub from_cache: bool,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrJobSnapshot {
    pub id: String,
    pub source_id: String,
    pub status: OcrJobStatus,
    pub page_numbers: Vec<i64>,
    pub total_pages: i64,
    pub completed_pages: i64,
    pub failed_pages: i64,
    pub current_page: Option<i64>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub finished_at: Option<String>,
}
