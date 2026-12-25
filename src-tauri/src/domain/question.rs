use serde::{Deserialize, Deserializer, Serialize};

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuestionKind {
    SingleChoice,
    MultipleChoice,
    TrueFalse,
    Calculation,
    Comprehensive,
    ShortAnswer,
    Unsupported,
}

impl QuestionKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            QuestionKind::SingleChoice => "single_choice",
            QuestionKind::MultipleChoice => "multiple_choice",
            QuestionKind::TrueFalse => "true_false",
            QuestionKind::Calculation => "calculation",
            QuestionKind::Comprehensive => "comprehensive",
            QuestionKind::ShortAnswer => "short_answer",
            QuestionKind::Unsupported => "unsupported",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "single_choice" => Some(Self::SingleChoice),
            "multiple_choice" => Some(Self::MultipleChoice),
            "true_false" => Some(Self::TrueFalse),
            "calculation" => Some(Self::Calculation),
            "comprehensive" => Some(Self::Comprehensive),
            "short_answer" => Some(Self::ShortAnswer),
            "unsupported" => Some(Self::Unsupported),
            _ => None,
        }
    }
    /// 字母选项的客观选择题（A/B/C/D，可自动判分）
    pub fn is_choice(&self) -> bool {
        matches!(self, QuestionKind::SingleChoice | QuestionKind::MultipleChoice)
    }
    /// 判断题（正确 T / 错误 F，无字母选项，可自动判分）
    pub fn is_true_false(&self) -> bool {
        matches!(self, QuestionKind::TrueFalse)
    }
    /// 可自动判分的客观题（单选 / 多选 / 判断）
    pub fn is_objective(&self) -> bool {
        self.is_choice() || self.is_true_false()
    }
    /// 主观题（计算分析题/综合题/简答题，查看参考答案后自评）
    pub fn is_subjective(&self) -> bool {
        matches!(self, QuestionKind::Calculation | QuestionKind::Comprehensive | QuestionKind::ShortAnswer)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewStatus {
    Pending,
    Confirmed,
    Flagged,
}

impl ReviewStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            ReviewStatus::Pending => "pending",
            ReviewStatus::Confirmed => "confirmed",
            ReviewStatus::Flagged => "flagged",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "pending" => Some(Self::Pending),
            "confirmed" => Some(Self::Confirmed),
            "flagged" => Some(Self::Flagged),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceRole {
    Question,
    Answer,
    Mixed,
}

impl SourceRole {
    pub fn as_str(&self) -> &'static str {
        match self {
            SourceRole::Question => "question",
            SourceRole::Answer => "answer",
            SourceRole::Mixed => "mixed",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "question" => Some(Self::Question),
            "answer" => Some(Self::Answer),
            "mixed" => Some(Self::Mixed),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WarningCode {
    NumberGap,
    DuplicateNumber,
    MissingOption,
    AnswerMissing,
    AnswerUnmatched,
    AnswerNotInOptions,
    PossibleAnswerInStem,
    PossibleExplanationInStem,
    CrossPageUncertain,
    LowOcrQuality,
    LowConfidence,
    UnsupportedQuestionType,
    SourceExcerptMismatch,
    // 扩展码
    InvalidPageRef,
    SchemaInvalid,
    TruncatedResponse,
    ProviderError,
    DuplicateOptionKey,
    AnswerConflict,
}

impl WarningCode {
    pub fn as_str(&self) -> &'static str {
        use WarningCode::*;
        match self {
            NumberGap => "number_gap",
            DuplicateNumber => "duplicate_number",
            MissingOption => "missing_option",
            AnswerMissing => "answer_missing",
            AnswerUnmatched => "answer_unmatched",
            AnswerNotInOptions => "answer_not_in_options",
            PossibleAnswerInStem => "possible_answer_in_stem",
            PossibleExplanationInStem => "possible_explanation_in_stem",
            CrossPageUncertain => "cross_page_uncertain",
            LowOcrQuality => "low_ocr_quality",
            LowConfidence => "low_confidence",
            UnsupportedQuestionType => "unsupported_question_type",
            SourceExcerptMismatch => "source_excerpt_mismatch",
            InvalidPageRef => "invalid_page_ref",
            SchemaInvalid => "schema_invalid",
            TruncatedResponse => "truncated_response",
            ProviderError => "provider_error",
            DuplicateOptionKey => "duplicate_option_key",
            AnswerConflict => "answer_conflict",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        use WarningCode::*;
        let all = [
            NumberGap, DuplicateNumber, MissingOption, AnswerMissing, AnswerUnmatched, AnswerNotInOptions,
            PossibleAnswerInStem, PossibleExplanationInStem, CrossPageUncertain, LowOcrQuality, LowConfidence,
            UnsupportedQuestionType, SourceExcerptMismatch, InvalidPageRef, SchemaInvalid, TruncatedResponse,
            ProviderError, DuplicateOptionKey, AnswerConflict,
        ];
        all.into_iter().find(|c| c.as_str() == s)
    }
    /// 需要跨重算保留的 warning（来自解析/配对阶段，而非题目内容本身）
    pub fn is_sticky(&self) -> bool {
        matches!(
            self,
            WarningCode::CrossPageUncertain
                | WarningCode::LowOcrQuality
                | WarningCode::SourceExcerptMismatch
                | WarningCode::AnswerUnmatched
                | WarningCode::AnswerConflict
                | WarningCode::InvalidPageRef
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuestionTag {
    Important,
    Doubtful,
    Mastered,
}

impl QuestionTag {
    pub fn as_str(&self) -> &'static str {
        match self {
            QuestionTag::Important => "important",
            QuestionTag::Doubtful => "doubtful",
            QuestionTag::Mastered => "mastered",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "important" => Some(Self::Important),
            "doubtful" => Some(Self::Doubtful),
            "mastered" => Some(Self::Mastered),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WrongStatus {
    None,
    Active,
    Mastered,
    Removed,
}

impl WrongStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            WrongStatus::None => "none",
            WrongStatus::Active => "active",
            WrongStatus::Mastered => "mastered",
            WrongStatus::Removed => "removed",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "none" => Some(Self::None),
            "active" => Some(Self::Active),
            "mastered" => Some(Self::Mastered),
            "removed" => Some(Self::Removed),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WrongAction {
    Mastered,
    Remove,
    Keep,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionOption {
    pub key: String,
    pub text: String,
    pub sort_index: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceRef {
    pub source_id: String,
    pub role: SourceRole,
    pub page_start: i64,
    pub page_end: i64,
    pub excerpt: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionDto {
    pub id: String,
    pub chapter_id: String,
    pub display_no: String,
    pub kind: QuestionKind,
    pub stem: String,
    pub options: Vec<QuestionOption>,
    pub correct_keys: Vec<String>,
    pub explanation: Option<String>,
    pub review_status: ReviewStatus,
    pub warnings: Vec<WarningCode>,
    pub confidence: Option<f64>,
    pub sources: Vec<SourceRef>,
    pub revision: i64,
    pub updated_at: String,
}

/// 题目草稿 patch：字段缺省 = 不修改；explanation = Some("") 表示清空。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionPatch {
    pub display_no: Option<String>,
    pub kind: Option<QuestionKind>,
    pub stem: Option<String>,
    pub options: Option<Vec<QuestionOption>>,
    pub correct_keys: Option<Vec<String>>,
    pub explanation: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergePatch {
    #[serde(flatten)]
    pub question: QuestionPatch,
    pub chapter_id: Option<String>,
    pub sources: Option<Vec<SourceRef>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionVersionDto {
    pub id: String,
    pub question_id: String,
    pub revision: i64,
    pub origin: String,
    pub snapshot: QuestionDto,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionCandidateDto {
    pub id: String,
    pub question_id: String,
    pub job_id: Option<String>,
    pub block_id: Option<String>,
    pub display_no: String,
    pub kind: QuestionKind,
    pub stem: String,
    pub options: Vec<QuestionOption>,
    pub correct_keys: Vec<String>,
    pub explanation: Option<String>,
    pub warnings: Vec<WarningCode>,
    pub confidence: Option<f64>,
    pub sources: Vec<SourceRef>,
    pub status: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ReviewFilter {
    Named(String),
    ByWarning {
        #[serde(rename = "warningCode")]
        warning_code: WarningCode,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReviewFilterKind {
    All,
    Warnings,
    Pending,
    Confirmed,
    Flagged,
    WithWarning(WarningCode),
}

impl ReviewFilter {
    pub fn to_kind(&self) -> AppResult<ReviewFilterKind> {
        match self {
            ReviewFilter::Named(s) => match s.as_str() {
                "all" => Ok(ReviewFilterKind::All),
                "warnings" => Ok(ReviewFilterKind::Warnings),
                "pending" => Ok(ReviewFilterKind::Pending),
                "confirmed" => Ok(ReviewFilterKind::Confirmed),
                "flagged" => Ok(ReviewFilterKind::Flagged),
                other => Err(AppError::validation(format!("未知的校对筛选条件：{other}"))),
            },
            ReviewFilter::ByWarning { warning_code } => Ok(ReviewFilterKind::WithWarning(*warning_code)),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingDetail {
    pub display_no: String,
    pub status: String,
    pub question_id: Option<String>,
    pub source_id: Option<String>,
    pub page_start: Option<i64>,
    pub page_end: Option<i64>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingReport {
    pub chapter_id: String,
    pub matched: i64,
    pub unmatched: i64,
    pub ambiguous: i64,
    pub details: Vec<PairingDetail>,
}

// ---------------------------------------------------------------------------
// AI 输出结构（宽进严出：先容忍宽松类型，再按规则校验）
// ---------------------------------------------------------------------------

fn de_loose_string<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: Deserializer<'de>,
{
    let v = serde_json::Value::deserialize(deserializer)?;
    Ok(loose_to_string(&v))
}

fn loose_to_string(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::String(s) => s.trim().to_string(),
        serde_json::Value::Number(n) => n.to_string(),
        serde_json::Value::Bool(b) => b.to_string(),
        _ => String::new(),
    }
}

fn de_opt_loose_string<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let v: Option<serde_json::Value> = Option::deserialize(deserializer)?;
    match v {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(other) => {
            let s = loose_to_string(&other);
            if s.is_empty() {
                Ok(None)
            } else {
                Ok(Some(s))
            }
        }
    }
}

fn de_opt_string<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let v: Option<serde_json::Value> = Option::deserialize(deserializer)?;
    match v {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(serde_json::Value::String(s)) => {
            let t = s.trim().to_string();
            Ok(if t.is_empty() { None } else { Some(t) })
        }
        Some(_) => Ok(None),
    }
}

fn de_loose_keys<'de, D>(deserializer: D) -> Result<Vec<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let v: Option<serde_json::Value> = Option::deserialize(deserializer)?;
    match v {
        None | Some(serde_json::Value::Null) => Ok(vec![]),
        Some(serde_json::Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                return Ok(vec![]);
            }
            // "ABD" / "A,B,D" / "A、B" 这类紧凑写法拆成多个 key
            let parts: Vec<String> = t
                .split(|c: char| c == ',' || c == '，' || c == '、' || c == ' ' || c == '/' || c == '|')
                .map(|p| p.trim().to_uppercase())
                .filter(|p| !p.is_empty())
                .flat_map(|p| {
                    if p.chars().count() > 1 && p.chars().all(|c| c.is_ascii_uppercase()) {
                        p.chars().map(|c| c.to_string()).collect::<Vec<_>>()
                    } else {
                        vec![p]
                    }
                })
                .collect();
            Ok(parts)
        }
        Some(serde_json::Value::Array(items)) => {
            Ok(items.iter().map(loose_to_string).filter(|s| !s.is_empty()).collect())
        }
        Some(other) => Ok(vec![loose_to_string(&other)]),
    }
}

fn de_loose_options<'de, D>(deserializer: D) -> Result<Vec<AiOption>, D::Error>
where
    D: Deserializer<'de>,
{
    let v: Option<serde_json::Value> = Option::deserialize(deserializer)?;
    match v {
        None | Some(serde_json::Value::Null) => Ok(vec![]),
        Some(serde_json::Value::Array(items)) => {
            let mut out = Vec::new();
            for item in items {
                match item {
                    serde_json::Value::Object(map) => {
                        let key = map.get("key").map(loose_to_string).unwrap_or_default();
                        let raw_text = map.get("text").cloned().unwrap_or(serde_json::Value::Null);
                        let text = match raw_text {
                            serde_json::Value::String(s) => s.clone(),
                            serde_json::Value::Number(n) => n.to_string(),
                            _ => String::new(),
                        };
                        out.push(AiOption { key, text });
                    }
                    serde_json::Value::String(s) => {
                        // "A. 内容" 形式
                        let trimmed = s.trim();
                        let (k, t) = split_option_line(trimmed);
                        out.push(AiOption { key: k, text: t });
                    }
                    _ => {}
                }
            }
            Ok(out)
        }
        Some(_) => Ok(vec![]),
    }
}

fn split_option_line(line: &str) -> (String, String) {
    let mut chars = line.chars();
    if let Some(first) = chars.next() {
        if first.is_ascii_alphabetic() {
            let rest: String = chars.collect();
            let rest_trim = rest.trim_start();
            if let Some(t) = rest_trim.strip_prefix('.').or_else(|| rest_trim.strip_prefix('．')).or_else(|| rest_trim.strip_prefix('、')).or_else(|| rest_trim.strip_prefix(')')).or_else(|| rest_trim.strip_prefix('）')) {
                return (first.to_ascii_uppercase().to_string(), t.trim().to_string());
            }
        }
    }
    (String::new(), line.to_string())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AiOption {
    #[serde(deserialize_with = "de_loose_string")]
    pub key: String,
    #[serde(deserialize_with = "de_loose_string")]
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiQuestion {
    #[serde(deserialize_with = "de_loose_string")]
    pub display_no: String,
    pub kind: QuestionKind,
    #[serde(deserialize_with = "de_loose_string")]
    pub stem: String,
    #[serde(default, deserialize_with = "de_loose_options")]
    pub options: Vec<AiOption>,
    #[serde(default, deserialize_with = "de_loose_keys")]
    pub correct_keys: Vec<String>,
    #[serde(default, deserialize_with = "de_opt_loose_string")]
    pub explanation: Option<String>,
    #[serde(default)]
    pub confidence: Option<f64>,
    #[serde(default, deserialize_with = "de_string_list")]
    pub warnings: Vec<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    pub source_excerpt: Option<String>,
    #[serde(default)]
    pub page_start: Option<i64>,
    #[serde(default)]
    pub page_end: Option<i64>,
}

fn de_string_list<'de, D>(deserializer: D) -> Result<Vec<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let v: Option<serde_json::Value> = Option::deserialize(deserializer)?;
    match v {
        Some(serde_json::Value::Array(items)) => Ok(items
            .iter()
            .filter_map(|i| match i {
                serde_json::Value::String(s) => Some(s.trim().to_string()),
                _ => None,
            })
            .filter(|s| !s.is_empty())
            .collect()),
        _ => Ok(vec![]),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiBlockResponse {
    #[serde(default)]
    pub questions: Vec<AiQuestion>,
}

/// 去掉模型偶尔包裹的 ```json 代码围栏，取最外层 JSON 对象。
pub fn strip_json_fences(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_fence = if trimmed.starts_with("```") {
        let inner = trimmed.trim_start_matches('`');
        let inner = inner.strip_prefix("json").or_else(|| inner.strip_prefix("JSON")).unwrap_or(inner);
        let inner = inner.trim_start();
        match inner.rfind("```") {
            Some(idx) => &inner[..idx],
            None => inner,
        }
    } else {
        trimmed
    };
    without_fence.trim().to_string()
}

/// 解析并校验 AI 块响应。返回 (questions, 是否判定为截断)。
pub fn parse_ai_block_response(raw: &str) -> Result<Vec<AiQuestion>, (WarningCode, String)> {
    let cleaned = strip_json_fences(raw);
    if cleaned.is_empty() {
        return Err((WarningCode::SchemaInvalid, "模型返回为空".into()));
    }
    let value: serde_json::Value = match serde_json::from_str(&cleaned) {
        Ok(v) => v,
        Err(e) => {
            let looks_truncated = !cleaned.ends_with('}') && !cleaned.ends_with(']');
            let code = if looks_truncated { WarningCode::TruncatedResponse } else { WarningCode::SchemaInvalid };
            let msg = if looks_truncated {
                "模型响应 JSON 被截断，无法解析".to_string()
            } else {
                format!("模型响应不是合法 JSON：{e}")
            };
            return Err((code, msg));
        }
    };
    // 兼容模型直接返回数组的情况
    let normalized = if value.is_array() {
        serde_json::json!({ "questions": value })
    } else {
        value
    };
    let parsed: AiBlockResponse = serde_json::from_value(normalized)
        .map_err(|e| (WarningCode::SchemaInvalid, format!("模型响应不符合题目 schema：{}", brief_serde_error(&e))))?;
    for (idx, q) in parsed.questions.iter().enumerate() {
        if q.display_no.trim().is_empty() {
            return Err((WarningCode::SchemaInvalid, format!("第 {} 道题缺少题号（displayNo）", idx + 1)));
        }
        if q.stem.trim().is_empty() {
            return Err((WarningCode::SchemaInvalid, format!("第 {} 题（题号 {}）缺少题干", idx + 1, q.display_no)));
        }
        if q.kind.is_choice() {
            for o in &q.options {
                if o.key.trim().is_empty() {
                    return Err((WarningCode::SchemaInvalid, format!("题号 {} 存在缺少标识的选项", q.display_no)));
                }
            }
        }
    }
    Ok(parsed.questions)
}

fn brief_serde_error(e: &serde_json::Error) -> String {
    e.to_string().chars().take(160).collect()
}

// ---------------------------------------------------------------------------
// 规则：归一化、warnings 派生、判分
// ---------------------------------------------------------------------------

pub fn normalize_keys(keys: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for raw in keys {
        let k = raw.trim().to_uppercase();
        if !k.is_empty() && !out.contains(&k) {
            out.push(k);
        }
    }
    out
}

fn stem_has_answer_marker(stem: &str) -> bool {
    if stem.contains("【答案】") || stem.contains("【 答案 】") {
        return true;
    }
    for line in stem.lines() {
        let t = line.trim_start();
        if t.starts_with("答案：") || t.starts_with("答案:") || t.starts_with("参考答案：") || t.starts_with("参考答案:") {
            return true;
        }
    }
    false
}

fn stem_has_explanation_marker(stem: &str) -> bool {
    if stem.contains("【解析】") || stem.contains("【答案解析】") || stem.contains("答案解析") {
        return true;
    }
    for line in stem.lines() {
        let t = line.trim_start();
        if t.starts_with("解析：") || t.starts_with("解析:") || t.starts_with("答案解析：") || t.starts_with("答案解析:") {
            return true;
        }
    }
    false
}

/// 由题目内容派生的 warning（不含规则/粘性 warning）
pub fn derive_content_warnings(q: &QuestionDto) -> Vec<WarningCode> {
    let mut out: Vec<WarningCode> = Vec::new();
    let mut add = |w: WarningCode| {
        if !out.contains(&w) {
            out.push(w);
        }
    };
    if q.kind == QuestionKind::Unsupported {
        add(WarningCode::UnsupportedQuestionType);
    }
    let option_keys: Vec<String> = q.options.iter().map(|o| o.key.trim().to_uppercase()).collect();
    let correct = normalize_keys(&q.correct_keys);
    if q.kind.is_choice() {
        if q.options.is_empty() {
            add(WarningCode::MissingOption);
        } else if q.kind == QuestionKind::SingleChoice && q.options.len() != 4 {
            add(WarningCode::MissingOption);
        }
        let mut unique = option_keys.clone();
        unique.sort();
        unique.dedup();
        if unique.len() != option_keys.len() {
            add(WarningCode::DuplicateOptionKey);
        }
        if correct.is_empty() {
            add(WarningCode::AnswerMissing);
        } else if correct.iter().any(|k| !option_keys.contains(k)) {
            add(WarningCode::AnswerNotInOptions);
        }
    } else if q.kind.is_true_false() {
        // 判断题：答案只能是 T（正确）/ F（错误）之一
        if correct.is_empty() {
            add(WarningCode::AnswerMissing);
        } else if correct.len() != 1 || !matches!(correct[0].as_str(), "T" | "F") {
            add(WarningCode::AnswerNotInOptions);
        }
    }
    if stem_has_answer_marker(&q.stem) {
        add(WarningCode::PossibleAnswerInStem);
    }
    if stem_has_explanation_marker(&q.stem) {
        add(WarningCode::PossibleExplanationInStem);
    }
    if let Some(c) = q.confidence {
        if c < 0.6 {
            add(WarningCode::LowConfidence);
        }
    }
    out
}

/// 完整重算：内容派生 ∪ 粘性保留 ∪ 规则附加
pub fn combine_warnings(existing: &[WarningCode], derived: &[WarningCode], rules: &[WarningCode]) -> Vec<WarningCode> {
    let mut out: Vec<WarningCode> = Vec::new();
    for w in existing.iter().filter(|w| w.is_sticky()) {
        if !out.contains(w) {
            out.push(*w);
        }
    }
    for w in derived {
        if !out.contains(w) {
            out.push(*w);
        }
    }
    for w in rules {
        if !out.contains(w) {
            out.push(*w);
        }
    }
    out
}

/// 客观题判分：单选/判断唯一正确项；多选集合完全一致。None = 不可自动判分。
pub fn grade_choice(kind: QuestionKind, correct_keys: &[String], selected_keys: &[String]) -> Option<bool> {
    if !kind.is_objective() {
        return None;
    }
    let correct = normalize_keys(correct_keys);
    let selected = normalize_keys(selected_keys);
    if correct.is_empty() || selected.is_empty() {
        return Some(false);
    }
    if correct.len() != selected.len() {
        return Some(false);
    }
    Some(correct.iter().all(|k| selected.contains(k)))
}

/// 插入/保存题目前的强校验（拒绝结构上不可接受的题目）
pub fn validate_question_for_save(
    display_no: &str,
    stem: &str,
    options: &[QuestionOption],
    kind: QuestionKind,
    sources_len: usize,
) -> AppResult<()> {
    if display_no.trim().is_empty() {
        return Err(AppError::validation("题号不能为空"));
    }
    if stem.trim().is_empty() {
        return Err(AppError::validation("题干不能为空"));
    }
    if sources_len == 0 {
        return Err(AppError::validation("题目必须保留至少一个原文来源页"));
    }
    let mut keys: Vec<String> = Vec::new();
    for o in options {
        let k = o.key.trim().to_uppercase();
        if k.is_empty() {
            return Err(AppError::validation("选项标识不能为空"));
        }
        if o.text.trim().is_empty() {
            return Err(AppError::validation(format!("选项 {k} 内容不能为空")));
        }
        if keys.contains(&k) {
            return Err(AppError::validation(format!("选项标识重复：{k}")));
        }
        keys.push(k);
    }
    if (kind.is_subjective() || kind.is_true_false()) && !options.is_empty() {
        return Err(AppError::validation("判断题/主观题不应包含选项"));
    }
    Ok(())
}

/// 校验 SourceRef 列表
pub fn validate_sources(sources: &[SourceRef]) -> AppResult<()> {
    if sources.is_empty() {
        return Err(AppError::validation("题目必须保留至少一个原文来源页"));
    }
    for s in sources {
        if s.page_start < 1 || s.page_end < 1 {
            return Err(AppError::validation("来源页码必须从 1 开始"));
        }
        if s.page_end < s.page_start {
            return Err(AppError::validation("来源页码结束页不能小于起始页"));
        }
    }
    Ok(())
}

/// 把 AI 题目的选项整理成标准 QuestionOption（大写 key、去空白、按字母序）
pub fn normalize_options(options: &[AiOption]) -> Vec<QuestionOption> {
    let mut out: Vec<QuestionOption> = Vec::new();
    for o in options {
        let key = o.key.trim().to_uppercase();
        let text = o.text.trim().to_string();
        if key.is_empty() || text.is_empty() {
            continue;
        }
        if out.iter().any(|x| x.key == key) {
            continue;
        }
        let idx = out.len() as i64;
        out.push(QuestionOption { key, text, sort_index: idx });
    }
    out.sort_by(|a, b| a.sort_index.cmp(&b.sort_index));
    for (i, o) in out.iter_mut().enumerate() {
        o.sort_index = i as i64;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(kind: QuestionKind, options: &[(&str, &str)], correct: &[&str], stem: &str) -> QuestionDto {
        QuestionDto {
            id: "q1".into(),
            chapter_id: "c1".into(),
            display_no: "1".into(),
            kind,
            stem: stem.into(),
            options: options
                .iter()
                .enumerate()
                .map(|(i, (k, t))| QuestionOption { key: k.to_string(), text: t.to_string(), sort_index: i as i64 })
                .collect(),
            correct_keys: correct.iter().map(|s| s.to_string()).collect(),
            explanation: None,
            review_status: ReviewStatus::Pending,
            warnings: vec![],
            confidence: Some(0.9),
            sources: vec![SourceRef { source_id: "s1".into(), role: SourceRole::Question, page_start: 1, page_end: 1, excerpt: None }],
            revision: 0,
            updated_at: crate::domain::now_utc(),
        }
    }

    #[test]
    fn warnings_detect_answer_in_stem() {
        let q = q(QuestionKind::SingleChoice, &[("A", "甲"), ("B", "乙"), ("C", "丙"), ("D", "丁")], &["B"], "题干\n答案：B\n解析：因为……");
        let w = derive_content_warnings(&q);
        assert!(w.contains(&WarningCode::PossibleAnswerInStem));
        assert!(w.contains(&WarningCode::PossibleExplanationInStem));
    }

    #[test]
    fn warnings_single_choice_requires_four_options() {
        let q = q(QuestionKind::SingleChoice, &[("A", "甲"), ("B", "乙"), ("C", "丙")], &["B"], "题干");
        assert!(derive_content_warnings(&q).contains(&WarningCode::MissingOption));
    }

    #[test]
    fn warnings_answer_not_in_options_and_missing() {
        let q1 = q(QuestionKind::SingleChoice, &[("A", "甲"), ("B", "乙"), ("C", "丙"), ("D", "丁")], &["E"], "题干");
        assert!(derive_content_warnings(&q1).contains(&WarningCode::AnswerNotInOptions));
        let q2 = q(QuestionKind::MultipleChoice, &[("A", "甲"), ("B", "乙")], &[], "题干");
        assert!(derive_content_warnings(&q2).contains(&WarningCode::AnswerMissing));
    }

    #[test]
    fn unsupported_question_is_not_missing_option() {
        let q = q(QuestionKind::Unsupported, &[], &[], "计算分析题：……");
        let w = derive_content_warnings(&q);
        assert!(w.contains(&WarningCode::UnsupportedQuestionType));
        assert!(!w.contains(&WarningCode::MissingOption));
    }

    #[test]
    fn grading_rules_match_ts_contract() {
        let c = vec!["A".to_string(), "B".to_string(), "D".to_string()];
        assert_eq!(grade_choice(QuestionKind::MultipleChoice, &c, &["d".into(), "a".into(), "b".into()]), Some(true));
        assert_eq!(grade_choice(QuestionKind::MultipleChoice, &c, &["A".into(), "B".into()]), Some(false));
        assert_eq!(grade_choice(QuestionKind::MultipleChoice, &c, &["A".into(), "B".into(), "C".into(), "D".into()]), Some(false));
        assert_eq!(grade_choice(QuestionKind::MultipleChoice, &c, &["A".into(), "B".into(), "C".into()]), Some(false));
        assert_eq!(grade_choice(QuestionKind::SingleChoice, &["B".into()], &["B".into()]), Some(true));
        assert_eq!(grade_choice(QuestionKind::SingleChoice, &["B".into()], &["A".into()]), Some(false));
        assert_eq!(grade_choice(QuestionKind::SingleChoice, &[], &["A".into()]), Some(false));
        // 判断题：T=正确 / F=错误，唯一答案
        assert_eq!(grade_choice(QuestionKind::TrueFalse, &["T".into()], &["T".into()]), Some(true));
        assert_eq!(grade_choice(QuestionKind::TrueFalse, &["T".into()], &["F".into()]), Some(false));
        assert_eq!(grade_choice(QuestionKind::TrueFalse, &["T".into()], &[]), Some(false));
        assert_eq!(grade_choice(QuestionKind::TrueFalse, &["T".into()], &["T".into(), "F".into()]), Some(false));
        // 主观题（计算分析 / 综合 / 简答）不自动判分
        assert_eq!(grade_choice(QuestionKind::ShortAnswer, &[], &[]), None);
        assert_eq!(grade_choice(QuestionKind::Unsupported, &[], &["A".into()]), None);
    }

    #[test]
    fn strips_code_fence_and_parses() {
        let raw = "```json\n{\"questions\":[{\"displayNo\":1,\"kind\":\"single_choice\",\"stem\":\"题干\",\"options\":[{\"key\":\"A\",\"text\":\"甲\"},{\"key\":\"B\",\"text\":\"乙\"},{\"key\":\"C\",\"text\":\"丙\"},{\"key\":\"D\",\"text\":\"丁\"}],\"correctKeys\":\"B\",\"explanation\":\"\",\"confidence\":0.9}]}\n```";
        let qs = parse_ai_block_response(raw).expect("should parse");
        assert_eq!(qs.len(), 1);
        assert_eq!(qs[0].display_no, "1");
        assert_eq!(qs[0].correct_keys, vec!["B".to_string()]);
        assert_eq!(qs[0].explanation, None);
    }

    #[test]
    fn rejects_truncated_json() {
        let raw = "{\"questions\":[{\"displayNo\":\"1\",\"kind\":\"single_choice\",\"stem\":\"题干";
        let err = parse_ai_block_response(raw).unwrap_err();
        assert_eq!(err.0, WarningCode::TruncatedResponse);
    }

    #[test]
    fn rejects_missing_display_no() {
        let raw = "{\"questions\":[{\"displayNo\":\"\",\"kind\":\"single_choice\",\"stem\":\"题干\",\"options\":[],\"correctKeys\":[]}]}";
        let err = parse_ai_block_response(raw).unwrap_err();
        assert_eq!(err.0, WarningCode::SchemaInvalid);
    }

    #[test]
    fn rejects_unknown_kind() {
        let raw = "{\"questions\":[{\"displayNo\":\"1\",\"kind\":\"essay\",\"stem\":\"题干\"}]}";
        let err = parse_ai_block_response(raw).unwrap_err();
        assert_eq!(err.0, WarningCode::SchemaInvalid);
    }

    #[test]
    fn accepts_compact_keys_and_string_options() {
        let raw = r#"{"questions":[{"displayNo":"2","kind":"multiple_choice","stem":"多选题干","options":["A. 甲","B. 乙","C. 丙","D. 丁"],"correctKeys":"A、B、D"}]}"#;
        let qs = parse_ai_block_response(raw).expect("parse");
        assert_eq!(qs[0].correct_keys, vec!["A", "B", "D"]);
        assert_eq!(qs[0].options.len(), 4);
        assert_eq!(qs[0].options[0].key, "A");
        assert_eq!(qs[0].options[0].text, "甲");
    }

    #[test]
    fn combine_keeps_sticky_only_from_existing() {
        let existing = vec![WarningCode::CrossPageUncertain, WarningCode::AnswerMissing, WarningCode::LowConfidence];
        let combined = combine_warnings(&existing, &[WarningCode::AnswerNotInOptions], &[WarningCode::NumberGap]);
        assert!(combined.contains(&WarningCode::CrossPageUncertain));
        assert!(combined.contains(&WarningCode::AnswerNotInOptions));
        assert!(combined.contains(&WarningCode::NumberGap));
        // 非粘性的旧派生 warning 会被重算结果取代
        assert!(!combined.contains(&WarningCode::AnswerMissing));
    }

    #[test]
    fn review_filter_deserializes_both_shapes() {
        let a: ReviewFilter = serde_json::from_str("\"warnings\"").unwrap();
        assert_eq!(a.to_kind().unwrap(), ReviewFilterKind::Warnings);
        let b: ReviewFilter = serde_json::from_str("{\"warningCode\":\"answer_missing\"}").unwrap();
        assert_eq!(b.to_kind().unwrap(), ReviewFilterKind::WithWarning(WarningCode::AnswerMissing));
    }
}
