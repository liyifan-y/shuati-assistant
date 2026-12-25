//! 应用上下文：数据目录、数据库连接、解析/OCR 任务管理器、凭据层。
//! 不依赖 tauri::AppHandle，便于在单元测试中直接构造。

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Instant;

use rusqlite::Connection;

use crate::db;
use crate::error::{AppError, AppResult};
use crate::providers::ParseProvider;
use crate::secure_store::CredentialStore;
use crate::services::ocr_service::OcrManager;
use crate::services::parse_service::ParseManager;

#[derive(Debug, Clone)]
pub struct DataPaths {
    pub data_root: PathBuf,
    pub db_path: PathBuf,
    pub sources_dir: PathBuf,
    pub inbox_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub backups_dir: PathBuf,
    pub temp_dir: PathBuf,
}

impl DataPaths {
    pub fn new(data_root: impl Into<PathBuf>) -> Self {
        let root = data_root.into();
        Self {
            db_path: root.join("cpa-study.db"),
            sources_dir: root.join("sources"),
            inbox_dir: root.join("inbox"),
            cache_dir: root.join("cache"),
            backups_dir: root.join("backups"),
            temp_dir: root.join("tmp"),
            data_root: root,
        }
    }
    pub fn ensure_dirs(&self) -> AppResult<()> {
        for d in [&self.data_root, &self.sources_dir, &self.inbox_dir, &self.cache_dir, &self.backups_dir, &self.temp_dir] {
            std::fs::create_dir_all(d).map_err(|_| AppError::io("无法创建数据目录，请检查磁盘权限或路径"))?;
        }
        Ok(())
    }
}

pub struct CtxOptions {
    pub data_root: PathBuf,
    pub config_dir: PathBuf,
    pub default_data_root: PathBuf,
    pub app_version: String,
    pub resource_dir: Option<PathBuf>,
    pub credentials: Arc<dyn CredentialStore>,
    pub provider_override: Option<Arc<dyn ParseProvider>>,
    pub http: Option<reqwest::Client>,
}

pub struct AppCtx {
    pub paths: RwLock<DataPaths>,
    pub db: Mutex<Connection>,
    pub config_dir: PathBuf,
    pub default_data_root: PathBuf,
    pub app_version: String,
    pub resource_dir: Option<PathBuf>,
    pub parse: ParseManager,
    pub ocr: OcrManager,
    pub credentials: Arc<dyn CredentialStore>,
    pub http: reqwest::Client,
    /// 测试注入的 mock provider；为 None 时按设置构造真实 provider
    pub provider_override: Option<Arc<dyn ParseProvider>>,
    /// 自动备份节流：上次自动备份时间
    pub last_auto_backup: Mutex<Option<Instant>>,
}

impl AppCtx {
    pub fn new(opts: CtxOptions) -> AppResult<Arc<Self>> {
        let paths = DataPaths::new(opts.data_root.clone());
        paths.ensure_dirs()?;
        std::fs::create_dir_all(&opts.config_dir).map_err(|_| AppError::io("无法创建配置目录"))?;
        let conn = db::open_db(&paths.db_path)?;
        // 启动恢复：上次中断的解析/OCR 任务标记为可恢复
        let _ = crate::repositories::parse_repo::recover_interrupted(&conn);
        let _ = crate::repositories::ocr_repo::recover_interrupted(&conn);
        let http = match opts.http {
            Some(c) => c,
            None => reqwest::Client::builder()
                .user_agent(format!("cpa-study/{}", opts.app_version))
                .build()
                .map_err(|_| AppError::internal("HTTP 客户端初始化失败"))?,
        };
        Ok(Arc::new(Self {
            paths: RwLock::new(paths),
            db: Mutex::new(conn),
            config_dir: opts.config_dir,
            default_data_root: opts.default_data_root,
            app_version: opts.app_version,
            resource_dir: opts.resource_dir,
            parse: ParseManager::new(),
            ocr: OcrManager::new(),
            credentials: opts.credentials,
            http,
            provider_override: opts.provider_override,
            last_auto_backup: Mutex::new(None),
        }))
    }

    /// 测试用上下文：独立临时数据目录 + 内存凭据库 + 可选 mock provider。
    pub fn for_test(root: &Path, provider: Option<Arc<dyn ParseProvider>>) -> AppResult<Arc<Self>> {
        let data_root = root.join("cpa-study");
        let config_dir = root.join("config");
        let credentials = Arc::new(crate::secure_store::MemoryCredentialStore::new());
        AppCtx::new(CtxOptions {
            data_root: data_root.clone(),
            config_dir,
            default_data_root: data_root,
            app_version: "0.1.0-test".into(),
            resource_dir: None,
            credentials,
            provider_override: provider,
            http: None,
        })
    }

    pub fn data_paths(&self) -> DataPaths {
        self.paths.read().expect("paths lock").clone()
    }

    pub fn data_root(&self) -> PathBuf {
        self.paths.read().expect("paths lock").data_root.clone()
    }

    pub fn db_path(&self) -> PathBuf {
        self.paths.read().expect("paths lock").db_path.clone()
    }

    pub fn sources_dir(&self) -> PathBuf {
        self.paths.read().expect("paths lock").sources_dir.clone()
    }

    pub fn with_db<T>(&self, f: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
        let conn = self.db.lock().map_err(|_| AppError::internal("数据库连接暂时不可用，请重试"))?;
        f(&conn)
    }

    /// 让当前数据库连接下线（释放文件句柄，用于恢复备份时替换数据库文件）
    pub fn take_db_offline(&self) -> AppResult<()> {
        let mut guard = self.db.lock().map_err(|_| AppError::internal("数据库连接暂时不可用，请重试"))?;
        *guard = Connection::open_in_memory()?;
        Ok(())
    }

    /// 恢复备份后重新打开数据库连接
    pub fn reopen_db(&self) -> AppResult<()> {
        let db_path = self.db_path();
        let new_conn = db::open_db(&db_path)?;
        let mut guard = self.db.lock().map_err(|_| AppError::internal("数据库连接暂时不可用，请重试"))?;
        *guard = new_conn;
        Ok(())
    }

    /// 切换数据根目录（由 settings_service 在完成复制/校验后调用）
    pub fn switch_data_root(&self, new_root: &Path) -> AppResult<()> {
        let paths = DataPaths::new(new_root);
        paths.ensure_dirs()?;
        let conn = db::open_db(&paths.db_path)?;
        let mut guard = self.db.lock().map_err(|_| AppError::internal("数据库连接暂时不可用，请重试"))?;
        *guard = conn;
        *self.paths.write().map_err(|_| AppError::internal("数据目录锁不可用"))? = paths;
        Ok(())
    }

    /// 解析并发管理器
    pub fn parse_manager(&self) -> &ParseManager {
        &self.parse
    }
}

/// 数据根目录指针文件（config_dir/root.json），默认使用 AppLocalData 下的 cpa-study/
pub fn load_root_pointer(config_dir: &Path) -> Option<PathBuf> {
    let raw = std::fs::read_to_string(config_dir.join("root.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
    v.get("dataRoot").and_then(|s| s.as_str()).filter(|s| !s.trim().is_empty()).map(PathBuf::from)
}

pub fn save_root_pointer(config_dir: &Path, data_root: &Path) -> AppResult<()> {
    std::fs::create_dir_all(config_dir).map_err(|_| AppError::io("无法写入配置目录"))?;
    let json = serde_json::json!({ "dataRoot": data_root.to_string_lossy() });
    let tmp = config_dir.join("root.json.tmp");
    std::fs::write(&tmp, json.to_string()).map_err(|_| AppError::io("无法保存数据目录设置"))?;
    std::fs::rename(&tmp, config_dir.join("root.json")).map_err(|_| AppError::io("无法保存数据目录设置"))?;
    Ok(())
}

#[allow(dead_code)]
pub fn dummy_cancel_flag() -> Arc<AtomicBool> {
    Arc::new(AtomicBool::new(false))
}
