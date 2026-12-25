use serde::{Deserialize, Serialize};

/// 题库页「上传题目与答案」的收件箱记录：用户按章节上传 PDF，等待助手解析入库后状态变为 done。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxUploadDto {
    pub id: String,
    pub chapter_id: String,
    pub chapter_title: String,
    pub platform_name: String,
    pub subject_name: String,
    pub question_file_name: String,
    pub question_stored_path: String,
    pub question_byte_size: i64,
    pub answer_file_name: Option<String>,
    pub answer_stored_path: Option<String>,
    pub answer_byte_size: Option<i64>,
    pub note: Option<String>,
    /// pending = 待助手解析入库；done = 已入库
    pub status: String,
    pub created_at: String,
    pub processed_at: Option<String>,
}
