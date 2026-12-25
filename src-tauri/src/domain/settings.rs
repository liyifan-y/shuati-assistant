use serde::{Deserialize, Serialize};

use super::parse::ThinkingMode;
use super::practice::PracticeMode;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConfig {
    pub provider: String,
    pub label: String,
    pub base_url: String,
    pub model: String,
    pub api_key_configured: bool,
    pub vision_capable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub default_provider: String,
    pub providers: Vec<ProviderConfig>,
    pub temperature: f64,
    pub timeout_secs: i64,
    pub thinking: ThinkingMode,
    pub overlap_pages: i64,
    pub max_retries: i64,
    pub default_mode: PracticeMode,
    pub default_practice_count: i64,
    /// 界面配色方案（参考 VS Code 的 6 套主题；见 ui_theme 常量）
    pub ui_theme: String,
    pub ocr_confidence_threshold: f64,
    pub ocr_max_concurrent: i64,
    pub ocr_dpi: i64,
    pub backup_dir: Option<String>,
    pub auto_backup_on_start: bool,
    pub data_root: String,
    pub price_per_million_prompt_yuan: f64,
    pub price_per_million_completion_yuan: f64,
    pub vision_enabled: bool,
    pub ocr_worker_path: Option<String>,
    pub app_version: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPatch {
    pub default_provider: Option<String>,
    pub provider_base_url: Option<ProviderValuePatch>,
    pub provider_model: Option<ProviderValuePatch>,
    pub temperature: Option<f64>,
    pub timeout_secs: Option<i64>,
    pub thinking: Option<ThinkingMode>,
    pub overlap_pages: Option<i64>,
    pub max_retries: Option<i64>,
    pub default_mode: Option<PracticeMode>,
    pub default_practice_count: Option<i64>,
    pub ui_theme: Option<String>,
    pub ocr_confidence_threshold: Option<f64>,
    pub ocr_max_concurrent: Option<i64>,
    pub ocr_dpi: Option<i64>,
    pub backup_dir: Option<Option<String>>,
    pub auto_backup_on_start: Option<bool>,
    pub price_per_million_prompt_yuan: Option<f64>,
    pub price_per_million_completion_yuan: Option<f64>,
    pub vision_enabled: Option<bool>,
    pub ocr_worker_path: Option<Option<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderValuePatch {
    pub provider: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub file_name: String,
    pub path: String,
    pub byte_size: i64,
    pub created_at: String,
    pub sha256: String,
    pub kind: String,
    pub schema_version: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    pub format_version: i64,
    pub schema_version: i64,
    pub created_at: String,
    pub app_version: String,
    pub kind: String,
    pub includes: Vec<String>,
    pub file_count: i64,
    pub total_bytes: i64,
    pub checksums: std::collections::BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RestorePreview {
    pub package_path: String,
    pub manifest: BackupManifest,
    pub valid: bool,
    pub problems: Vec<String>,
    pub question_count: i64,
    pub chapter_count: i64,
    pub source_count: i64,
    pub attempt_count: i64,
    pub target_data_root: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub restored_to: String,
    pub safety_snapshot_path: Option<String>,
    pub requires_restart: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub data_root: String,
    pub db_path: String,
    pub sources_dir: String,
    pub backup_dir: String,
    pub app_version: String,
    pub platform: String,
    pub ocr_worker_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderTestResult {
    pub ok: bool,
    pub message: String,
    pub latency_ms: i64,
}

/// 内置配色方案（与前端 src/app/themes.ts 保持一致）
pub const DEFAULT_UI_THEME: &str = "vscode_light";
pub const UI_THEME_IDS: [&str; 6] = ["vscode_light", "solarized_light", "vscode_dark", "one_dark_pro", "monokai", "tokyo_night"];

pub fn is_valid_ui_theme(id: &str) -> bool {
    UI_THEME_IDS.contains(&id)
}

pub const PROVIDER_VOLCENGINE: &str = "volcengine";
pub const PROVIDER_DEEPSEEK: &str = "deepseek";
pub const PROVIDER_CUSTOM: &str = "custom";

pub const DEFAULT_VOLCENGINE_BASE_URL: &str = "https://ark.cn-beijing.volces.com/api/v3";
pub const DEFAULT_VOLCENGINE_MODEL: &str = "doubao-seed-2-2-turbo-261215";
pub const DEFAULT_DEEPSEEK_BASE_URL: &str = "https://api.deepseek.com";
pub const DEFAULT_DEEPSEEK_MODEL: &str = "deepseek-flash";

pub fn default_provider_config(provider: &str, api_key_configured: bool) -> Option<ProviderConfig> {
    match provider {
        PROVIDER_VOLCENGINE => Some(ProviderConfig {
            provider: PROVIDER_VOLCENGINE.into(),
            label: "火山方舟（豆包）".into(),
            base_url: DEFAULT_VOLCENGINE_BASE_URL.into(),
            model: DEFAULT_VOLCENGINE_MODEL.into(),
            api_key_configured,
            vision_capable: true,
        }),
        PROVIDER_DEEPSEEK => Some(ProviderConfig {
            provider: PROVIDER_DEEPSEEK.into(),
            label: "DeepSeek 官方".into(),
            base_url: DEFAULT_DEEPSEEK_BASE_URL.into(),
            model: DEFAULT_DEEPSEEK_MODEL.into(),
            api_key_configured,
            vision_capable: true,
        }),
        PROVIDER_CUSTOM => Some(ProviderConfig {
            provider: PROVIDER_CUSTOM.into(),
            label: "自定义 OpenAI 兼容".into(),
            base_url: String::new(),
            model: String::new(),
            api_key_configured,
            vision_capable: false,
        }),
        _ => None,
    }
}
