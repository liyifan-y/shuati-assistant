use crate::commands::Ctx;
use crate::domain::*;
use crate::error::AppResult;
use crate::services::backup_service;

#[tauri::command]
pub fn create_backup(state: Ctx<'_>, kind: String) -> AppResult<BackupInfo> {
    backup_service::create_backup(&state, &kind)
}

#[tauri::command]
pub fn list_backups(state: Ctx<'_>) -> AppResult<Vec<BackupInfo>> {
    backup_service::list_backups(&state)
}

#[tauri::command]
pub fn export_migration_package(state: Ctx<'_>, dest_path: String) -> AppResult<BackupInfo> {
    backup_service::export_migration_package(&state, &dest_path)
}

#[tauri::command]
pub fn preview_restore(state: Ctx<'_>, package_path: String) -> AppResult<RestorePreview> {
    backup_service::preview_restore(&state, &package_path)
}

#[tauri::command]
pub fn restore_backup(state: Ctx<'_>, package_path: String) -> AppResult<RestoreResult> {
    backup_service::restore_backup(&state, &package_path)
}
