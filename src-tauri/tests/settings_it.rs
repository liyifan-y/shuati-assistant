mod common;

use cpa_study_lib::domain::*;
use cpa_study_lib::repositories::settings_repo;
use cpa_study_lib::services::settings_service;
use common::*;

#[test]
fn ui_theme_defaults_to_vscode_light_and_persists_valid_ids() {
    let root = temp_dir("settings-theme");
    let ctx = ctx_plain(&root);

    // 默认配色：VS Code Light+
    let s = settings_service::get_settings(&ctx).unwrap();
    assert_eq!(DEFAULT_UI_THEME, "vscode_light");
    assert_eq!(s.ui_theme, "vscode_light");
    assert_eq!(UI_THEME_IDS.len(), 6);

    // 6 套主题 id 都能保存并读回
    for id in UI_THEME_IDS {
        let updated = settings_service::update_settings(&ctx, SettingsPatch { ui_theme: Some(id.to_string()), ..Default::default() }).unwrap();
        assert_eq!(updated.ui_theme, id);
        assert_eq!(settings_service::get_settings(&ctx).unwrap().ui_theme, id);
    }

    // 未知主题被拒绝，已保存的值不被污染
    let err = settings_service::update_settings(&ctx, SettingsPatch { ui_theme: Some("neon".into()), ..Default::default() }).unwrap_err();
    assert_eq!(err.code, "validation_error");
    assert_eq!(settings_service::get_settings(&ctx).unwrap().ui_theme, "tokyo_night");

    // 只改别的设置不会把配色重置
    settings_service::update_settings(&ctx, SettingsPatch { default_practice_count: Some(30), ..Default::default() }).unwrap();
    let after = settings_service::get_settings(&ctx).unwrap();
    assert_eq!(after.ui_theme, "tokyo_night");
    assert_eq!(after.default_practice_count, 30);
}

#[test]
fn legacy_stored_settings_without_ui_theme_falls_back_to_default() {
    let root = temp_dir("settings-theme-legacy");
    let ctx = ctx_plain(&root);

    // 模拟升级前保存的 settings JSON（老版本没有 uiTheme 字段）
    ctx.with_db(|conn| {
        let legacy = r#"{"defaultProvider":"volcengine","temperature":0.1,"timeoutSecs":120,"thinking":"disabled","overlapPages":1,"maxRetries":2,"defaultMode":"practice","defaultPracticeCount":20,"ocrConfidenceThreshold":0.8,"ocrMaxConcurrent":1,"ocrDpi":150,"autoBackupOnStart":true,"pricePerMillionPromptYuan":0.8,"pricePerMillionCompletionYuan":2.0,"visionEnabled":true}"#;
        let value: serde_json::Value = serde_json::from_str(legacy).unwrap();
        settings_repo::set_setting_json(conn, "settings", &value)
    })
    .unwrap();

    let s = settings_service::get_settings(&ctx).unwrap();
    assert_eq!(s.ui_theme, "vscode_light");
    assert_eq!(s.default_practice_count, 20);

    // 老设置上也能直接切换配色
    let updated = settings_service::update_settings(&ctx, SettingsPatch { ui_theme: Some("monokai".into()), ..Default::default() }).unwrap();
    assert_eq!(updated.ui_theme, "monokai");
}
