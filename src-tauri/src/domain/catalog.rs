use serde::{Deserialize, Serialize};

use super::question::{SourceRole, WarningCode};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DocumentType {
    Text,
    Scanned,
    Mixed,
}

impl DocumentType {
    pub fn as_str(&self) -> &'static str {
        match self {
            DocumentType::Text => "text",
            DocumentType::Scanned => "scanned",
            DocumentType::Mixed => "mixed",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "text" => Some(Self::Text),
            "scanned" => Some(Self::Scanned),
            "mixed" => Some(Self::Mixed),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DisciplineDto {
    pub id: String,
    pub name: String,
    pub sort_index: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlatformDto {
    pub id: String,
    pub discipline_id: String,
    pub name: String,
    pub sort_index: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SubjectDto {
    pub id: String,
    pub platform_id: String,
    pub name: String,
    pub sort_index: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MaterialDto {
    pub id: String,
    pub platform_id: String,
    pub subject_id: String,
    pub name: String,
    pub sort_index: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChapterDto {
    pub id: String,
    pub material_id: String,
    pub title: String,
    pub page_start: i64,
    pub page_end: i64,
    pub sort_index: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChapterRangeInput {
    pub title: String,
    pub page_start: i64,
    pub page_end: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PageTextInfo {
    pub page_number: i64,
    pub char_count: i64,
    pub has_text: bool,
    pub from_ocr: bool,
    pub ocr_quality: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TocCandidate {
    pub title: String,
    pub page_start: i64,
    pub confidence: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PreflightReport {
    pub source_id: String,
    pub page_count: i64,
    pub encrypted: bool,
    pub document_type: DocumentType,
    pub total_chars: i64,
    pub text_pages: i64,
    pub empty_pages: i64,
    pub pages: Vec<PageTextInfo>,
    pub toc_candidates: Vec<TocCandidate>,
    pub warnings: Vec<WarningCode>,
    pub warning_messages: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceDocumentDto {
    pub id: String,
    pub material_id: String,
    pub role: SourceRole,
    pub file_name: String,
    pub sha256: String,
    pub byte_size: i64,
    pub page_count: i64,
    pub document_type: DocumentType,
    pub encrypted: bool,
    pub created_at: String,
    pub preflight: Option<PreflightReport>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChapterNode {
    #[serde(flatten)]
    pub chapter: ChapterDto,
    pub question_count: i64,
    pub confirmed_count: i64,
    pub pending_count: i64,
    pub flagged_count: i64,
    pub job_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MaterialNode {
    #[serde(flatten)]
    pub material: MaterialDto,
    pub sources: Vec<SourceDocumentDto>,
    pub chapters: Vec<ChapterNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SubjectNode {
    #[serde(flatten)]
    pub subject: SubjectDto,
    pub materials: Vec<MaterialNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlatformNode {
    #[serde(flatten)]
    pub platform: PlatformDto,
    pub subjects: Vec<SubjectNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DisciplineNode {
    #[serde(flatten)]
    pub discipline: DisciplineDto,
    pub platforms: Vec<PlatformNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CatalogueTree {
    pub disciplines: Vec<DisciplineNode>,
}

/// 预置学科（旧数据迁移也归入该学科）
pub const DEFAULT_DISCIPLINE: &str = "注册会计师";
/// 预置平台（按需求文档）
pub const DEFAULT_PLATFORMS: [&str; 6] = ["斯尔", "东奥", "正保（中华）", "高顿", "之了", "其他"];
/// 预置专业阶段六科
pub const DEFAULT_SUBJECTS: [&str; 6] = [
    "会计",
    "审计",
    "财务成本管理",
    "经济法",
    "税法",
    "公司战略与风险管理",
];
