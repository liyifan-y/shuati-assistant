//! CPA 本地刷题桌面软件 —— 核心库与 Tauri 启动入口。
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
            // 每日首次启动自动备份（内部有节流与失败忽略）
            let _ = services::backup_service::auto_backup(&ctx, "startup");
            app.manage(ctx);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // catalog
            commands::catalog::get_catalogue_tree,
            commands::catalog::create_platform,
            commands::catalog::rename_platform,
            commands::catalog::delete_platform,
            commands::catalog::reorder_platforms,
            commands::catalog::create_subject,
            commands::catalog::rename_subject,
            commands::catalog::delete_subject,
            commands::catalog::reorder_subjects,
            commands::catalog::create_material,
            commands::catalog::rename_material,
            commands::catalog::move_material,
            commands::catalog::delete_material,
            commands::catalog::rename_chapter,
            commands::catalog::create_chapter_entry,
            commands::catalog::delete_chapter,
            // import / preflight / chapters
            commands::import::import_source,
            commands::import::preflight_source,
            commands::import::save_chapter_ranges,
            commands::import::delete_source,
            commands::import::list_sources,
            // pdf
            commands::pdf::read_source_base64,
            commands::pdf::get_page_texts,
            // parse
            commands::parse::get_parse_defaults,
            commands::parse::plan_parse,
            commands::parse::start_parse,
            commands::parse::get_parse_job,
            commands::parse::list_parse_jobs,
            commands::parse::cancel_parse_job,
            commands::parse::retry_parse_block,
            commands::parse::list_parse_blocks,
            // review
            commands::review::list_review_questions,
            commands::review::get_question,
            commands::review::save_question_draft,
            commands::review::confirm_question,
            commands::review::flag_question,
            commands::review::confirm_chapter,
            commands::review::merge_questions,
            commands::review::delete_question,
            commands::review::get_question_sources,
            commands::review::pair_answers,
            commands::review::manual_pair_answer,
            commands::review::list_question_versions,
            commands::review::list_question_candidates,
            commands::review::adopt_question_version,
            // practice
            commands::practice::start_practice,
            commands::practice::get_next_question,
            commands::practice::submit_answer,
            commands::practice::resume_practice,
            commands::practice::abandon_practice,
            commands::practice::set_question_tag,
            commands::practice::resolve_wrong_item,
            commands::practice::list_sessions,
            commands::practice::list_session_attempts,
            commands::practice::search_questions,
            commands::practice::get_question_meta,
            commands::practice::get_stats,
            commands::practice::list_wrong_items,
            commands::practice::set_wrong_reason,
            // ocr
            commands::ocr::run_ocr,
            commands::ocr::get_ocr_job,
            commands::ocr::get_latest_ocr_job,
            commands::ocr::cancel_ocr_job,
            commands::ocr::list_ocr_pages,
            // settings / credentials / backup
            commands::settings::get_settings,
            commands::settings::update_settings,
            commands::settings::change_data_root,
            commands::settings::set_api_key,
            commands::settings::clear_api_key,
            commands::settings::test_provider_connection,
            commands::settings::get_app_info,
            commands::backup::create_backup,
            commands::backup::list_backups,
            commands::backup::export_migration_package,
            commands::backup::preview_restore,
            commands::backup::restore_backup,
        ])
        .run(tauri::generate_context!())
        .expect("error while running CPA Study");
}
