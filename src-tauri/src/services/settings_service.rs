//! 应用设置（非敏感项持久化在 SQLite app_settings；API Key 由 secure_store 单独管理）。

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::context::{save_root_pointer, AppCtx, DataPaths};
use crate::domain::*;
use crate::error::{AppError, AppResult};
use crate::repositories::settings_repo;

const SETTINGS_KEY: &str = "settings";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ProviderOverride {
    pub base_url: Option<String>,
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StoredSettings {
    pub default_provider: String,
    pub provider_overrides: HashMap<String, ProviderOverride>,
    pub temperature: f64,
    pub timeout_secs: i64,
    pub thinking: ThinkingMode,
    pub overlap_pages: i64,
    pub max_retries: i64,
    pub default_mode: PracticeMode,
    pub default_practice_count: i64,
    pub ui_theme: String,
    pub ocr_confidence_threshold: f64,
    pub ocr_max_concurrent: i64,
    pub ocr_dpi: i64,
    pub backup_dir: Option<String>,
    pub auto_backup_on_start: bool,
    pub price_per_million_prompt_yuan: f64,
    pub price_per_million_completion_yuan: f64,
    pub vision_enabled: bool,
    pub ocr_worker_path: Option<String>,
    pub last_auto_backup_date: Option<String>,
}

impl Default for StoredSettings {
    fn default() -> Self {
        Self {
            default_provider: PROVIDER_VOLCENGINE.into(),
            provider_overrides: HashMap::new(),
            temperature: 0.1,
            timeout_secs: 120,
            thinking: ThinkingMode::Disabled,
            overlap_pages: 1,
            max_retries: 2,
            default_mode: PracticeMode::Practice,
            default_practice_count: 20,
            ui_theme: DEFAULT_UI_THEME.into(),
            ocr_confidence_threshold: 0.8,
            ocr_max_concurrent: 1,
            ocr_dpi: 150,
            backup_dir: None,
            auto_backup_on_start: true,
            price_per_million_prompt_yuan: 0.8,
            price_per_million_completion_yuan: 2.0,
            vision_enabled: true,
            ocr_worker_path: None,
            last_auto_backup_date: None,
        }
    }
}

pub fn load(conn: &rusqlite::Connection) -> AppResult<StoredSettings> {
    Ok(settings_repo::get_setting_json::<StoredSettings>(conn, SETTINGS_KEY)?.unwrap_or_default())
}

pub fn save(conn: &rusqlite::Connection, s: &StoredSettings) -> AppResult<()> {
    settings_repo::set_setting_json(conn, SETTINGS_KEY, s)
}

/// 估算单价（元/百万 token）：(prompt, completion)
pub fn prices(conn: &rusqlite::Connection) -> (f64, f64) {
    match load(conn) {
        Ok(s) => (s.price_per_million_prompt_yuan, s.price_per_million_completion_yuan),
        Err(_) => (0.8, 2.0),
    }
}

pub fn provider_base_url(s: &StoredSettings, provider: &str) -> String {
    if let Some(o) = s.provider_overrides.get(provider) {
        if let Some(u) = &o.base_url {
            if !u.trim().is_empty() {
                return u.trim().to_string();
            }
        }
    }
    default_provider_config(provider, false).map(|c| c.base_url).unwrap_or_default()
}

pub fn provider_model(s: &StoredSettings, provider: &str) -> String {
    if let Some(o) = s.provider_overrides.get(provider) {
        if let Some(m) = &o.model {
            if !m.trim().is_empty() {
                return m.trim().to_string();
            }
        }
    }
    default_provider_config(provider, false).map(|c| c.model).unwrap_or_default()
}

fn build_app_settings(ctx: &AppCtx) -> AppResult<AppSettings> {
    let (stored, data_root) = ctx.with_db(|conn| {
        let s = load(conn)?;
        Ok((s, ctx.data_root().to_string_lossy().to_string()))
    })?;
    let mut providers = Vec::new();
    for name in [PROVIDER_VOLCENGINE, PROVIDER_DEEPSEEK, PROVIDER_CUSTOM] {
        if let Some(mut cfg) = default_provider_config(name, ctx.credentials.is_configured(name)) {
            cfg.base_url = provider_base_url(&stored, name);
            cfg.model = provider_model(&stored, name);
            providers.push(cfg);
        }
    }
    Ok(AppSettings {
        default_provider: stored.default_provider.clone(),
        providers,
        temperature: stored.temperature,
        timeout_secs: stored.timeout_secs,
        thinking: stored.thinking,
        overlap_pages: stored.overlap_pages,
        max_retries: stored.max_retries,
        default_mode: stored.default_mode,
        default_practice_count: stored.default_practice_count,
        ui_theme: stored.ui_theme.clone(),
        ocr_confidence_threshold: stored.ocr_confidence_threshold,
        ocr_max_concurrent: stored.ocr_max_concurrent,
        ocr_dpi: stored.ocr_dpi,
        backup_dir: stored.backup_dir.clone(),
        auto_backup_on_start: stored.auto_backup_on_start,
        data_root,
        price_per_million_prompt_yuan: stored.price_per_million_prompt_yuan,
        price_per_million_completion_yuan: stored.price_per_million_completion_yuan,
        vision_enabled: stored.vision_enabled,
        ocr_worker_path: stored.ocr_worker_path.clone(),
        app_version: ctx.app_version.clone(),
    })
}

pub fn get_settings(ctx: &AppCtx) -> AppResult<AppSettings> {
    build_app_settings(ctx)
}

fn validate_patch(s: &StoredSettings) -> AppResult<()> {
    if !(0.0..=2.0).contains(&s.temperature) {
        return Err(AppError::validation("temperature 必须在 0~2 之间"));
    }
    if !(5..=600).contains(&s.timeout_secs) {
        return Err(AppError::validation("timeoutSecs 必须在 5~600 秒之间"));
    }
    if !(0..=2).contains(&s.overlap_pages) {
        return Err(AppError::validation("overlapPages 只能为 0、1 或 2"));
    }
    if !(0..=5).contains(&s.max_retries) {
        return Err(AppError::validation("maxRetries 必须在 0~5 之间"));
    }
    if !(0.3..=0.999).contains(&s.ocr_confidence_threshold) {
        return Err(AppError::validation("OCR 置信度阈值必须在 0.3~0.999 之间"));
    }
    if !(1..=4).contains(&s.ocr_max_concurrent) {
        return Err(AppError::validation("OCR 并发数必须在 1~4 之间"));
    }
    if !(72..=400).contains(&s.ocr_dpi) {
        return Err(AppError::validation("OCR DPI 必须在 72~400 之间"));
    }
    if !(1..=500).contains(&s.default_practice_count) {
        return Err(AppError::validation("默认随机题数必须在 1~500 之间"));
    }
    if !is_valid_ui_theme(&s.ui_theme) {
        return Err(AppError::validation("未知的配色方案"));
    }
    if s.price_per_million_prompt_yuan < 0.0 || s.price_per_million_completion_yuan < 0.0 {
        return Err(AppError::validation("估算单价不能为负数"));
    }
    if default_provider_config(&s.default_provider, false).is_none() {
        return Err(AppError::validation("未知的默认 provider"));
    }
    Ok(())
}

pub fn update_settings(ctx: &AppCtx, patch: SettingsPatch) -> AppResult<AppSettings> {
    ctx.with_db(|conn| {
        let mut s = load(conn)?;
        if let Some(v) = &patch.default_provider {
            if default_provider_config(v, false).is_none() {
                return Err(AppError::validation("未知的默认 provider"));
            }
            s.default_provider = v.clone();
        }
        if let Some(p) = &patch.provider_base_url {
            let e = s.provider_overrides.entry(p.provider.clone()).or_default();
            e.base_url = Some(p.value.trim().to_string());
        }
        if let Some(p) = &patch.provider_model {
            let e = s.provider_overrides.entry(p.provider.clone()).or_default();
            e.model = Some(p.value.trim().to_string());
        }
        if let Some(v) = patch.temperature {
            s.temperature = v;
        }
        if let Some(v) = patch.timeout_secs {
            s.timeout_secs = v;
        }
        if let Some(v) = patch.thinking {
            s.thinking = v;
        }
        if let Some(v) = patch.overlap_pages {
            s.overlap_pages = v;
        }
        if let Some(v) = patch.max_retries {
            s.max_retries = v;
        }
        if let Some(v) = patch.default_mode {
            s.default_mode = v;
        }
        if let Some(v) = patch.default_practice_count {
            s.default_practice_count = v;
        }
        if let Some(v) = &patch.ui_theme {
            s.ui_theme = v.trim().to_string();
        }
        if let Some(v) = patch.ocr_confidence_threshold {
            s.ocr_confidence_threshold = v;
        }
        if let Some(v) = patch.ocr_max_concurrent {
            s.ocr_max_concurrent = v;
        }
        if let Some(v) = patch.ocr_dpi {
            s.ocr_dpi = v;
        }
        if let Some(v) = &patch.backup_dir {
            s.backup_dir = v.as_ref().map(|x| x.trim().to_string()).filter(|x| !x.is_empty());
        }
        if let Some(v) = patch.auto_backup_on_start {
            s.auto_backup_on_start = v;
        }
        if let Some(v) = patch.price_per_million_prompt_yuan {
            s.price_per_million_prompt_yuan = v;
        }
        if let Some(v) = patch.price_per_million_completion_yuan {
            s.price_per_million_completion_yuan = v;
        }
        if let Some(v) = patch.vision_enabled {
            s.vision_enabled = v;
        }
        if let Some(v) = &patch.ocr_worker_path {
            s.ocr_worker_path = v.as_ref().map(|x| x.trim().to_string()).filter(|x| !x.is_empty());
        }
        validate_patch(&s)?;
        save(conn, &s)?;
        Ok(())
    })?;
    build_app_settings(ctx)
}

/// 解析默认参数（来自设置与默认 provider）
pub fn parse_defaults(ctx: &AppCtx) -> AppResult<ParseJobOptions> {
    ctx.with_db(|conn| {
        let s = load(conn)?;
        let provider = s.default_provider.clone();
        let base_url = provider_base_url(&s, &provider);
        let model = provider_model(&s, &provider);
        Ok(ParseJobOptions {
            provider,
            model,
            base_url: if base_url.trim().is_empty() { None } else { Some(base_url) },
            temperature: s.temperature,
            timeout_secs: s.timeout_secs,
            thinking: s.thinking,
            overlap_pages: s.overlap_pages,
            max_retries: s.max_retries,
            reparse: false,
            allow_vision: false,
        })
    })
}

pub fn backup_dir(ctx: &AppCtx) -> PathBuf {
    let custom = ctx.with_db(|conn| Ok(load(conn).ok().and_then(|s| s.backup_dir))).unwrap_or(None);
    match custom {
        Some(d) if !d.trim().is_empty() => PathBuf::from(d),
        _ => ctx.data_paths().backups_dir,
    }
}

fn copy_dir_all(src: &Path, dst: &Path) -> AppResult<u64> {
    std::fs::create_dir_all(dst).map_err(|_| AppError::io("无法创建目标目录"))?;
    let mut total = 0u64;
    for entry in std::fs::read_dir(src).map_err(|_| AppError::io("读取源目录失败"))? {
        let entry = entry.map_err(|_| AppError::io("读取源目录失败"))?;
        let path = entry.path();
        let target = dst.join(entry.file_name());
        if path.is_dir() {
            total += copy_dir_all(&path, &target)?;
        } else if path.is_file() {
            std::fs::copy(&path, &target).map_err(|_| AppError::io("复制文件失败"))?;
            total += entry.metadata().map(|m| m.len()).unwrap_or(0);
        }
    }
    Ok(total)
}

/// 更改数据根目录：move_existing=true 时把现有数据库与 PDF 复制到新目录并切换；否则要求新目录已有数据。
pub fn change_data_root(ctx: &AppCtx, new_root: &str, move_existing: bool) -> AppResult<AppSettings> {
    let target = PathBuf::from(new_root.trim());
    if new_root.trim().is_empty() || !target.is_absolute() {
        return Err(AppError::validation("请填写绝对路径作为新的数据目录"));
    }
    let current = ctx.data_root();
    if target == current {
        return build_app_settings(ctx);
    }
    let new_paths = DataPaths::new(&target);
    let old_paths = ctx.data_paths();
    if move_existing {
        if new_paths.db_path.exists() {
            return Err(AppError::conflict("目标目录已存在刷题数据，请选择空目录，或使用「恢复备份」"));
        }
        new_paths.ensure_dirs()?;
        // 用 VACUUM INTO 生成一致性数据库快照
        let snapshot_tmp = new_paths.temp_dir.join("migrate-snapshot.db");
        let _ = std::fs::remove_file(&snapshot_tmp);
        ctx.with_db(|conn| {
            conn.execute("VACUUM INTO ?1", rusqlite::params![snapshot_tmp.to_string_lossy().to_string()])?;
            Ok(())
        })?;
        std::fs::rename(&snapshot_tmp, &new_paths.db_path).map_err(|_| AppError::io("写入新数据目录数据库失败"))?;
        if old_paths.sources_dir.exists() {
            copy_dir_all(&old_paths.sources_dir, &new_paths.sources_dir)?;
        }
        if old_paths.inbox_dir.exists() {
            copy_dir_all(&old_paths.inbox_dir, &new_paths.inbox_dir)?;
        }
        // 校验可打开后切换
        let check = crate::db::open_db(&new_paths.db_path)?;
        drop(check);
        ctx.switch_data_root(&target)?;
        save_root_pointer(&ctx.config_dir, &target)?;
    } else {
        if !new_paths.db_path.exists() {
            return Err(AppError::validation("目标目录没有现成的刷题数据；如需迁移当前数据，请勾选「迁移现有数据」"));
        }
        ctx.switch_data_root(&target)?;
        save_root_pointer(&ctx.config_dir, &target)?;
    }
    build_app_settings(ctx)
}

pub fn get_app_info(ctx: &AppCtx) -> AppResult<AppInfo> {
    let paths = ctx.data_paths();
    Ok(AppInfo {
        data_root: paths.data_root.to_string_lossy().to_string(),
        db_path: paths.db_path.to_string_lossy().to_string(),
        sources_dir: paths.sources_dir.to_string_lossy().to_string(),
        backup_dir: backup_dir(ctx).to_string_lossy().to_string(),
        app_version: ctx.app_version.clone(),
        platform: format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
        ocr_worker_available: crate::services::ocr_service::worker_available(ctx),
    })
}

pub fn set_api_key(ctx: &AppCtx, provider: &str, api_key: &str) -> AppResult<()> {
    if default_provider_config(provider, false).is_none() {
        return Err(AppError::validation("未知的 provider"));
    }
    ctx.credentials.set(provider, api_key)
}

pub fn clear_api_key(ctx: &AppCtx, provider: &str) -> AppResult<()> {
    ctx.credentials.delete(provider)
}

pub async fn test_provider_connection(ctx: &AppCtx, provider: &str) -> AppResult<ProviderTestResult> {
    let (s, key) = ctx.with_db(|conn| {
        let s = load(conn)?;
        Ok(s)
    })
    .map(|s| {
        let key = ctx.credentials.get(provider).unwrap_or(None).unwrap_or_default();
        (s, key)
    })?;
    let base_url = provider_base_url(&s, provider);
    let model = provider_model(&s, provider);
    let p = match provider {
        PROVIDER_VOLCENGINE => crate::providers::volcengine::create(ctx.http.clone(), &base_url, &model, &key, s.temperature, s.thinking),
        PROVIDER_DEEPSEEK => crate::providers::deepseek::create(ctx.http.clone(), &base_url, &model, &key, s.temperature, s.thinking),
        _ => {
            if base_url.trim().is_empty() {
                return Ok(ProviderTestResult { ok: false, message: "自定义 provider 需要先填写 Base URL".into(), latency_ms: 0 });
            }
            crate::providers::openai_compatible::OpenAiCompatibleProvider::new(provider, &base_url, &model, &key, s.temperature, ThinkingMode::Auto, false, false, ctx.http.clone())
        }
    };
    use crate::providers::ParseProvider;
    match p.test_connection().await {
        Ok(r) => Ok(r),
        Err(e) => Ok(ProviderTestResult { ok: false, message: e.message, latency_ms: 0 }),
    }
}
