use serde::{Deserialize, Serialize};

use super::question::{QuestionKind, QuestionTag, WrongStatus};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PracticeMode {
    Practice,
    Random,
    WrongOnly,
    TagOnly,
}

impl PracticeMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            PracticeMode::Practice => "practice",
            PracticeMode::Random => "random",
            PracticeMode::WrongOnly => "wrong_only",
            PracticeMode::TagOnly => "tag_only",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "practice" => Some(Self::Practice),
            "random" => Some(Self::Random),
            "wrong_only" => Some(Self::WrongOnly),
            "tag_only" => Some(Self::TagOnly),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionStatus {
    Active,
    Completed,
    Abandoned,
}

impl SessionStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            SessionStatus::Active => "active",
            SessionStatus::Completed => "completed",
            SessionStatus::Abandoned => "abandoned",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "active" => Some(Self::Active),
            "completed" => Some(Self::Completed),
            "abandoned" => Some(Self::Abandoned),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PracticeFilter {
    #[serde(default)]
    pub chapter_id: Option<String>,
    #[serde(default)]
    pub material_id: Option<String>,
    #[serde(default)]
    pub platform_id: Option<String>,
    #[serde(default)]
    pub subject_id: Option<String>,
    #[serde(default)]
    pub tag: Option<QuestionTag>,
    #[serde(default)]
    pub wrong_only: Option<bool>,
    #[serde(default)]
    pub keyword: Option<String>,
    #[serde(default)]
    pub display_no: Option<String>,
    #[serde(default)]
    pub include_pending: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionDto {
    pub id: String,
    pub mode: PracticeMode,
    pub filter: PracticeFilter,
    pub status: SessionStatus,
    pub current_index: i64,
    pub total_questions: i64,
    pub answered_count: i64,
    pub correct_count: i64,
    pub created_at: String,
    pub updated_at: String,
    pub finished_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GradeResult {
    pub question_id: String,
    pub session_id: String,
    pub is_correct: bool,
    pub selected_keys: Vec<String>,
    pub correct_keys: Vec<String>,
    /// 主观题考生手写答案（仅本机保存；选择题为 None）
    pub user_answer: Option<String>,
    pub explanation: Option<String>,
    pub wrong_status: WrongStatus,
    pub wrong_count: i64,
    pub duplicate: bool,
    pub question_revision: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionAttemptDto {
    pub question_id: String,
    pub display_no: String,
    pub kind: QuestionKind,
    pub selected_keys: Vec<String>,
    /// 主观题考生手写的答案（仅本机保存，可选）
    pub user_answer: Option<String>,
    pub is_correct: bool,
    pub question_revision: i64,
    pub answered_at: String,
}

/// 答题卡条目：会话中每道题的状态与作答摘要
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetItemDto {
    /// 会话内顺序（0 开始）
    pub index: i64,
    pub question_id: String,
    pub display_no: String,
    pub kind: QuestionKind,
    pub answered: bool,
    pub is_correct: Option<bool>,
    pub selected_keys: Vec<String>,
    pub user_answer: Option<String>,
    pub question_revision: Option<i64>,
    pub answered_at: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchQuery {
    #[serde(default)]
    pub keyword: Option<String>,
    #[serde(default)]
    pub display_no: Option<String>,
    #[serde(default)]
    pub chapter_id: Option<String>,
    #[serde(default)]
    pub material_id: Option<String>,
    #[serde(default)]
    pub platform_id: Option<String>,
    #[serde(default)]
    pub subject_id: Option<String>,
    #[serde(default)]
    pub tag: Option<QuestionTag>,
    #[serde(default)]
    pub wrong_only: Option<bool>,
    #[serde(default)]
    pub include_pending: Option<bool>,
    #[serde(default)]
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WrongItemDto {
    pub question_id: String,
    pub wrong_count: i64,
    pub first_wrong_at: String,
    pub last_wrong_at: String,
    pub status: WrongStatus,
    pub reason_tags: Vec<String>,
    pub chapter_id: String,
    pub display_no: String,
    pub stem_preview: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterStatDto {
    pub chapter_id: String,
    pub chapter_title: String,
    pub material_name: String,
    /// 四级目录定位：学科 → 平台 → 科目 → 章节（统计页按此分组/标注，避免不同科目章节混在一起）
    pub discipline_id: String,
    pub discipline_name: String,
    pub platform_id: String,
    pub platform_name: String,
    pub subject_name: String,
    pub question_count: i64,
    pub confirmed_count: i64,
    pub answered_count: i64,
    pub correct_count: i64,
    pub correct_rate: Option<f64>,
    pub wrong_count: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatsDto {
    pub total_questions: i64,
    pub confirmed_questions: i64,
    pub total_attempts: i64,
    pub unique_answered: i64,
    pub correct_rate: Option<f64>,
    pub wrong_active: i64,
    pub chapters: Vec<ChapterStatDto>,
    pub top_wrong_chapters: Vec<ChapterStatDto>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionMeta {
    pub question_id: String,
    pub tags: Vec<QuestionTag>,
    pub wrong_status: WrongStatus,
    pub wrong_count: i64,
    pub last_wrong_at: Option<String>,
    pub reason_tags: Vec<String>,
}

/// 练习会话持久化行
#[derive(Debug, Clone)]
pub struct SessionRow {
    pub id: String,
    pub mode: PracticeMode,
    pub filter: PracticeFilter,
    pub target_count: Option<i64>,
    pub question_ids: Vec<String>,
    pub status: SessionStatus,
    pub current_index: i64,
    pub created_at: String,
    pub updated_at: String,
    pub finished_at: Option<String>,
    pub answered_count: i64,
    pub correct_count: i64,
}

impl SessionRow {
    pub fn to_dto(&self) -> SessionDto {
        SessionDto {
            id: self.id.clone(),
            mode: self.mode,
            filter: self.filter.clone(),
            status: self.status,
            current_index: self.current_index,
            total_questions: self.question_ids.len() as i64,
            answered_count: self.answered_count,
            correct_count: self.correct_count,
            created_at: self.created_at.clone(),
            updated_at: self.updated_at.clone(),
            finished_at: self.finished_at.clone(),
        }
    }
}
