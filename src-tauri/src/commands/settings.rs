use crate::commands::Ctx;
use crate::domain::*;
use crate::error::AppResult;
use crate::services::settings_service;

#[tauri::command]
pub fn get_settings(state: Ctx<'_>) -> AppResult<AppSettings> {
    settings_service::get_settings(&state)
}

#[tauri::command]
pub fn update_settings(state: Ctx<'_>, patch: SettingsPatch) -> AppResult<AppSettings> {
    settings_service::update_settings(&state, patch)
}

#[tauri::command]
pub fn change_data_root(state: Ctx<'_>, new_root: String, move_existing: bool) -> AppResult<AppSettings> {
    settings_service::change_data_root(&state, &new_root, move_existing)
}

#[tauri::command]
pub fn set_api_key(state: Ctx<'_>, provider: String, api_key: String) -> AppResult<()> {
    settings_service::set_api_key(&state, &provider, &api_key)
}

#[tauri::command]
pub fn clear_api_key(state: Ctx<'_>, provider: String) -> AppResult<()> {
    settings_service::clear_api_key(&state, &provider)
}

#[tauri::command]
pub async fn test_provider_connection(state: Ctx<'_>, provider: String) -> AppResult<ProviderTestResult> {
    settings_service::test_provider_connection(&state, &provider).await
}

#[tauri::command]
pub fn get_app_info(state: Ctx<'_>) -> AppResult<AppInfo> {
    settings_service::get_app_info(&state)
}
