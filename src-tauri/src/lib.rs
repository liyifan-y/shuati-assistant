//! 综合刷题助手桌面软件 —— 核心库与 Tauri 启动入口。
//! 业务逻辑全部位于不依赖 Tauri 的模块中（domain / repositories / services / providers），
//! commands 仅为有边界的前端 IPC 适配层。

pub mod commands;
pub mod context;
pub mod db;
pub mod domain;
pub mod error;
pub mod providers;
pub mod repositories;
pub mod secure_store;
pub mod services;

use std::sync::Arc;

use tauri::Manager;

use crate::context::{load_root_pointer, AppCtx, CtxOptions};
use crate::secure_store::DpapiCredentialStore;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle();
            let config_dir = handle
                .path()
                .app_config_dir()
                .map_err(|e| format!("config dir: {e}"))?;
            let default_data_root = handle
                .path()
                .app_local_data_dir()
                .map_err(|e| format!("local data dir: {e}"))?
                .join("cpa-study");
            let data_root = load_root_pointer(&config_dir).unwrap_or_else(|| default_data_root.clone());
            let credentials = Arc::new(DpapiCredentialStore::new(config_dir.join("secrets")));
            let resource_dir = handle.path().resource_dir().ok();
            let ctx = AppCtx::new(CtxOptions {
                data_root,
                config_dir,
                default_data_root,
                app_version: env!("CARGO_PKG_VERSION").to_string(),
                resource_dir,
                credentials,
                provider_override: None,
                http: None,
            })
            .map_err(|e| format!("初始化本地数据失败：{}", e.user_message))?;
            // 启动自动备份改为窗口出现后的后台任务（只备份数据库快照；20 小时内不重复），不再阻塞打开软件
            let backup_ctx = Arc::clone(&ctx);
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(3));
                let _ = services::backup_service::auto_backup(&backup_ctx, "startup");
            });
            app.manage(ctx);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // 题库目录：学科 / 平台 / 科目 / 章节
            commands::catalog::get_catalogue_tree,
            commands::catalog::create_discipline,
            commands::catalog::rename_discipline,
            commands::catalog::delete_discipline,
            commands::catalog::reorder_disciplines,
            commands::catalog::create_platform,
            commands::catalog::rename_platform,
            commands::catalog::delete_platform,
            commands::catalog::reorder_platforms,
            commands::catalog::create_subject,
            commands::catalog::rename_subject,
            commands::catalog::delete_subject,
            commands::catalog::reorder_subjects,
            commands::catalog::rename_chapter,
            commands::catalog::create_chapter_entry,
            commands::catalog::delete_chapter,
            // 上传收件箱：按章节上传题目/答案 PDF，等待助手解析入库
            commands::inbox::submit_inbox_upload,
            commands::inbox::list_inbox_uploads,
            commands::inbox::delete_inbox_upload,
            // 原 PDF 阅读（刷题/改题时看原文）
            commands::pdf::read_source_base64,
            // 改题：读取题目 + 修改答案与解析
            commands::review::get_question,
            commands::review::update_question_answer,
            // 刷题：判分 / 自评 / 答题卡 / 错题 / 标记 / 统计
            commands::practice::start_practice,
            commands::practice::get_next_question,
            commands::practice::submit_answer,
            commands::practice::get_session_sheet,
            commands::practice::resume_practice,
            commands::practice::abandon_practice,
            commands::practice::set_question_tag,
            commands::practice::resolve_wrong_item,
            commands::practice::list_sessions,
            commands::practice::delete_practice_session,
            commands::practice::list_session_attempts,
            commands::practice::search_questions,
            commands::practice::get_question_meta,
            commands::practice::get_stats,
            commands::practice::list_wrong_items,
            commands::practice::set_wrong_reason,
            // 设置（刷题默认 / 数据目录）与备份恢复
            commands::settings::get_settings,
            commands::settings::update_settings,
            commands::settings::change_data_root,
            commands::settings::get_app_info,
            commands::backup::create_backup,
            commands::backup::list_backups,
            commands::backup::export_migration_package,
            commands::backup::preview_restore,
            commands::backup::restore_backup,
        ])
        .run(tauri::generate_context!())
        .expect("error while running 综合刷题助手");
}
