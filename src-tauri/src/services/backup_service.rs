//! 备份与恢复：包含 SQLite + 原 PDF 的 zip 包，带 manifest/schema 版本/checksum；
//! 绝不含 API Key（凭据目录不在 data root 内）。写入临时文件成功后原子替换。

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::context::AppCtx;
use crate::db;
use crate::domain::*;
use crate::error::{AppError, AppResult};
use crate::services::settings_service;

pub const BACKUP_FORMAT_VERSION: i64 = 1;
const MAX_BACKUPS_KEEP: usize = 10;

fn sha256_file(path: &Path) -> AppResult<String> {
    let mut f = File::open(path).map_err(|_| AppError::io("无法读取备份文件"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = f.read(&mut buf).map_err(|_| AppError::io("读取文件失败"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn local_stamp() -> String {
    (chrono::Utc::now() + chrono::Duration::hours(8)).format("%Y%m%d-%H%M%S").to_string()
}

fn collect_files(dir: &Path, base: &Path, out: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            collect_files(&p, base, out);
        } else if p.is_file() {
            if let Ok(rel) = p.strip_prefix(base) {
                out.push((rel.to_string_lossy().replace('\\', "/"), p));
            }
        }
    }
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> AppResult<()> {
    std::fs::create_dir_all(dst).map_err(|_| AppError::io("无法创建目录"))?;
    for entry in std::fs::read_dir(src).map_err(|_| AppError::io("读取目录失败"))?.flatten() {
        let p = entry.path();
        let t = dst.join(entry.file_name());
        if p.is_dir() {
            copy_dir_recursive(&p, &t)?;
        } else if p.is_file() {
            std::fs::copy(&p, &t).map_err(|_| AppError::io("复制文件失败"))?;
        }
    }
    Ok(())
}

fn write_backup_zip(ctx: &AppCtx, kind: &str, final_zip_path: &Path) -> AppResult<BackupInfo> {
    let paths = ctx.data_paths();
    let staging = paths.temp_dir.join(format!("backup-stage-{}", new_id()));
    std::fs::create_dir_all(&staging)?;
    let result = (|| -> AppResult<BackupInfo> {
        // 1) 数据库一致性快照（VACUUM INTO）
        let db_snapshot = staging.join("cpa-study.db");
        let schema_version = ctx.with_db(|conn| {
            let v = db::schema_version(conn)?;
            conn.execute("VACUUM INTO ?1", rusqlite::params![db_snapshot.to_string_lossy().to_string()])
                .map_err(|_| AppError::io("生成数据库快照失败"))?;
            Ok(v)
        })?;

        // 2) 原 PDF 文件与上传收件箱文件：
        //    自动备份（auto）只打包数据库快照 —— 数据库只有几 MB、秒级完成，不会因为题库 PDF 多而拖慢启动；
        //    手动备份 / 迁移包仍完整包含 sources 与 inbox（换电脑可完整恢复原文）。
        let db_only = kind == "auto";
        let mut files: Vec<(String, PathBuf)> = vec![("cpa-study.db".to_string(), db_snapshot.clone())];
        if !db_only && paths.sources_dir.exists() {
            let mut src_files = Vec::new();
            collect_files(&paths.sources_dir, &paths.sources_dir, &mut src_files);
            for (rel, abs) in src_files {
                files.push((format!("sources/{rel}"), abs));
            }
        }
        if !db_only && paths.inbox_dir.exists() {
            let mut inbox_files = Vec::new();
            collect_files(&paths.inbox_dir, &paths.inbox_dir, &mut inbox_files);
            for (rel, abs) in inbox_files {
                files.push((format!("inbox/{rel}"), abs));
            }
        }

        // 3) manifest（校验和覆盖全部数据文件）
        let mut checksums: BTreeMap<String, String> = BTreeMap::new();
        let mut total_bytes: i64 = 0;
        for (rel, abs) in &files {
            checksums.insert(rel.clone(), sha256_file(abs)?);
            total_bytes += std::fs::metadata(abs).map(|m| m.len() as i64).unwrap_or(0);
        }
        let now = now_utc();
        let includes = if db_only {
            vec!["database".into()]
        } else {
            vec!["database".into(), "sources".into(), "inbox".into()]
        };
        let manifest = BackupManifest {
            format_version: BACKUP_FORMAT_VERSION,
            schema_version,
            created_at: now.clone(),
            app_version: ctx.app_version.clone(),
            kind: kind.to_string(),
            includes,
            file_count: files.len() as i64,
            total_bytes,
            checksums,
        };
        // 4) 写 zip 到临时文件 → 原子替换到最终路径
        if let Some(parent) = final_zip_path.parent() {
            std::fs::create_dir_all(parent).map_err(|_| AppError::io("无法创建备份目录"))?;
        }
        let tmp_zip = final_zip_path.with_extension("zip.tmp");
        let _ = std::fs::remove_file(&tmp_zip);
        {
            let out = File::create(&tmp_zip).map_err(|_| AppError::io("无法创建备份文件"))?;
            let mut zw = ZipWriter::new(out);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated).unix_permissions(0o644);
            for (rel, abs) in &files {
                zw.start_file(rel.as_str(), opts).map_err(|_| AppError::io("写入备份包失败"))?;
                let mut f = File::open(abs).map_err(|_| AppError::io("读取备份源文件失败"))?;
                let mut buf = [0u8; 65536];
                loop {
                    let n = f.read(&mut buf).map_err(|_| AppError::io("读取备份源文件失败"))?;
                    if n == 0 {
                        break;
                    }
                    zw.write_all(&buf[..n]).map_err(|_| AppError::io("写入备份包失败"))?;
                }
            }
            zw.start_file("manifest.json", opts).map_err(|_| AppError::io("写入 manifest 失败"))?;
            zw.write_all(serde_json::to_string_pretty(&manifest)?.as_bytes()).map_err(|_| AppError::io("写入 manifest 失败"))?;
            zw.finish().map_err(|_| AppError::io("完成备份包写入失败"))?;
        }
        if final_zip_path.exists() {
            let _ = std::fs::remove_file(final_zip_path);
        }
        std::fs::rename(&tmp_zip, final_zip_path).map_err(|_| AppError::io("保存备份包失败"))?;
        let sha256 = sha256_file(final_zip_path)?;
        let byte_size = std::fs::metadata(final_zip_path).map(|m| m.len() as i64).unwrap_or(0);
        Ok(BackupInfo {
            file_name: final_zip_path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            path: final_zip_path.to_string_lossy().to_string(),
            byte_size,
            created_at: now,
            sha256,
            kind: kind.to_string(),
            schema_version,
        })
    })();
    let _ = std::fs::remove_dir_all(&staging);
    result
}

/// 创建备份（kind: auto | manual）。写入 backup 目录，文件名 `cpa-backup-<时间>-<kind>.zip`。
pub fn create_backup(ctx: &AppCtx, kind: &str) -> AppResult<BackupInfo> {
    let kind = match kind {
        "auto" | "manual" | "migration" => kind,
        _ => "manual",
    };
    let dir = settings_service::backup_dir(ctx);
    std::fs::create_dir_all(&dir).map_err(|_| AppError::io("无法创建备份目录"))?;
    // 同一秒内多次备份（例如恢复前的安全快照）时追加序号，避免覆盖正在使用的备份包
    let base = format!("cpa-backup-{}-{}", local_stamp(), kind);
    let mut path = dir.join(format!("{base}.zip"));
    let mut seq = 2;
    while path.exists() {
        path = dir.join(format!("{base}-{seq}.zip"));
        seq += 1;
    }
    write_backup_zip(ctx, kind, &path)
}

/// 导出完整迁移包到指定位置（*.zip 视为完整文件路径；否则视为目录）
pub fn export_migration_package(ctx: &AppCtx, dest_path: &str) -> AppResult<BackupInfo> {
    let dest = dest_path.trim();
    if dest.is_empty() {
        return Err(AppError::validation("请填写导出路径"));
    }
    let p = PathBuf::from(dest);
    let final_path = if p.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("zip")).unwrap_or(false) {
        p
    } else {
        p.join(format!("cpa-migration-{}.zip", local_stamp()))
    };
    write_backup_zip(ctx, "migration", &final_path)
}

pub fn list_backups(ctx: &AppCtx) -> AppResult<Vec<BackupInfo>> {
    let dir = settings_service::backup_dir(ctx);
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(&dir) else { return Ok(out) };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("zip")).unwrap_or(false) {
            if let Ok(info) = backup_info_from_zip(&path) {
                out.push(info);
            }
        }
    }
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(out)
}

fn backup_info_from_zip(path: &Path) -> AppResult<BackupInfo> {
    let manifest = read_manifest(path)?;
    Ok(BackupInfo {
        file_name: path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        path: path.to_string_lossy().to_string(),
        byte_size: std::fs::metadata(path).map(|m| m.len() as i64).unwrap_or(0),
        created_at: manifest.created_at.clone(),
        sha256: sha256_file(path)?,
        kind: manifest.kind.clone(),
        schema_version: manifest.schema_version,
    })
}

fn read_manifest(zip_path: &Path) -> AppResult<BackupManifest> {
    let file = File::open(zip_path).map_err(|_| AppError::new("backup_unreadable", "无法打开备份包"))?;
    let mut archive = ZipArchive::new(file).map_err(|_| AppError::new("backup_invalid", "备份包不是有效的 zip 文件"))?;
    let mut mf = archive.by_name("manifest.json").map_err(|_| AppError::new("backup_invalid", "备份包缺少 manifest.json"))?;
    let mut raw = String::new();
    mf.read_to_string(&mut raw).map_err(|_| AppError::new("backup_invalid", "读取 manifest 失败"))?;
    serde_json::from_str::<BackupManifest>(&raw).map_err(|_| AppError::new("backup_invalid", "manifest.json 格式无效"))
}

fn safe_entry_path(base: &Path, name: &str) -> AppResult<PathBuf> {
    if name.contains("..") || name.starts_with('/') || name.starts_with('\\') || name.contains(':') {
        return Err(AppError::new("backup_invalid", "备份包包含非法路径"));
    }
    Ok(base.join(name))
}

/// 校验备份包：manifest、schema 版本、逐文件 checksum，并读取其中的统计数据。
pub fn preview_restore(ctx: &AppCtx, package_path: &str) -> AppResult<RestorePreview> {
    let path = PathBuf::from(package_path);
    let manifest = read_manifest(&path)?;
    let mut problems: Vec<String> = Vec::new();
    if manifest.format_version != BACKUP_FORMAT_VERSION {
        problems.push(format!("备份格式版本 {} 不受支持（当前支持 {}）", manifest.format_version, BACKUP_FORMAT_VERSION));
    }
    let latest = db::latest_schema_version();
    if manifest.schema_version > latest {
        problems.push(format!("备份的数据库版本 {} 高于当前程序支持的版本 {}，请升级程序", manifest.schema_version, latest));
    }
    let file = File::open(&path).map_err(|_| AppError::new("backup_unreadable", "无法打开备份包"))?;
    let mut archive = ZipArchive::new(file).map_err(|_| AppError::new("backup_invalid", "备份包不是有效的 zip 文件"))?;
    for (rel, expected) in &manifest.checksums {
        match archive.by_name(rel) {
            Ok(mut entry) => {
                let mut hasher = Sha256::new();
                let mut buf = [0u8; 65536];
                loop {
                    let n = entry.read(&mut buf).map_err(|_| AppError::new("backup_invalid", "读取备份条目失败"))?;
                    if n == 0 {
                        break;
                    }
                    hasher.update(&buf[..n]);
                }
                let actual = hex::encode(hasher.finalize());
                if &actual != expected {
                    problems.push(format!("文件校验和不匹配：{rel}"));
                }
            }
            Err(_) => problems.push(format!("备份包缺少文件：{rel}")),
        }
    }
    if !manifest.checksums.contains_key("cpa-study.db") {
        problems.push("备份包缺少数据库文件 cpa-study.db".into());
    }

    // 读取数据库统计（解压到临时文件后只读打开）
    let mut question_count = 0;
    let mut chapter_count = 0;
    let mut source_count = 0;
    let mut attempt_count = 0;
    if archive.by_name("cpa-study.db").is_ok() {
        let tmp_db = ctx.data_paths().temp_dir.join(format!("preview-{}.db", new_id()));
        let extract_ok = (|| -> AppResult<()> {
            let mut entry = archive.by_name("cpa-study.db").map_err(|_| AppError::new("backup_invalid", "缺少数据库"))?;
            let mut buf = Vec::new();
            entry.read_to_end(&mut buf).map_err(|_| AppError::new("backup_invalid", "解压数据库失败"))?;
            std::fs::write(&tmp_db, &buf).map_err(|_| AppError::io("写入临时数据库失败"))?;
            Ok(())
        })();
        if extract_ok.is_ok() {
            if let Ok(conn) = rusqlite::Connection::open_with_flags(&tmp_db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY) {
                let q = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap_or(0) };
                question_count = q("SELECT COUNT(*) FROM questions WHERE deleted_at IS NULL");
                chapter_count = q("SELECT COUNT(*) FROM chapters");
                source_count = q("SELECT COUNT(*) FROM source_documents");
                attempt_count = q("SELECT COUNT(*) FROM attempts");
            } else {
                problems.push("备份中的数据库无法打开".into());
            }
        } else {
            problems.push("解压备份中的数据库失败".into());
        }
        let _ = std::fs::remove_file(&tmp_db);
    }

    Ok(RestorePreview {
        package_path: path.to_string_lossy().to_string(),
        manifest,
        valid: problems.is_empty(),
        problems,
        question_count,
        chapter_count,
        source_count,
        attempt_count,
        target_data_root: ctx.data_root().to_string_lossy().to_string(),
    })
}

/// 从备份包恢复：校验 → 先给当前数据做安全快照 → 解压到暂存目录 → 校验 checksum → 原子替换数据库与 sources → 重开连接。
pub fn restore_backup(ctx: &AppCtx, package_path: &str) -> AppResult<RestoreResult> {
    let preview = preview_restore(ctx, package_path)?;
    if !preview.valid {
        return Err(AppError::new("backup_invalid", format!("备份包校验未通过：{}", preview.problems.join("；"))));
    }
    // 1) 当前数据安全快照
    let safety = create_backup(ctx, "auto").ok();

    // 2) 解压到暂存目录并逐文件校验
    let paths = ctx.data_paths();
    let staging = paths.temp_dir.join(format!("restore-{}", new_id()));
    std::fs::create_dir_all(&staging)?;
    let extract_result = (|| -> AppResult<()> {
        let file = File::open(package_path).map_err(|_| AppError::new("backup_unreadable", "无法打开备份包"))?;
        let mut archive = ZipArchive::new(file).map_err(|_| AppError::new("backup_invalid", "备份包不是有效的 zip 文件"))?;
        for (rel, expected) in &preview.manifest.checksums {
            let target = safe_entry_path(&staging, rel)?;
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)?;
            }
            let mut entry = archive.by_name(rel).map_err(|_| AppError::new("backup_invalid", format!("备份包缺少文件：{rel}")))?;
            let mut buf = Vec::new();
            entry.read_to_end(&mut buf).map_err(|_| AppError::new("backup_invalid", "解压备份失败"))?;
            let actual = {
                let mut h = Sha256::new();
                h.update(&buf);
                hex::encode(h.finalize())
            };
            if &actual != expected {
                return Err(AppError::new("backup_invalid", format!("文件校验和不匹配：{rel}")));
            }
            std::fs::write(&target, &buf)?;
        }
        Ok(())
    })();
    if let Err(e) = extract_result {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(e);
    }

    // 3) 替换：先让当前连接下线（释放 Windows 文件句柄），再替换数据库与 sources，最后重开连接
    let staged_db = staging.join("cpa-study.db");
    if !staged_db.exists() {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(AppError::new("backup_invalid", "备份包缺少数据库文件"));
    }
    ctx.take_db_offline()?;
    let swap_result = (|| -> AppResult<()> {
        let db_path = paths.db_path.clone();
        std::fs::copy(&staged_db, &db_path).map_err(|_| AppError::io("替换数据库文件失败"))?;
        for suffix in ["-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", db_path.to_string_lossy(), suffix));
        }
        // 自动备份只包含数据库（includes 没有 sources / inbox）：恢复时保留本机已有的 PDF 原文件与收件箱，不清空
        let includes_sources = preview.manifest.includes.iter().any(|s| s == "sources");
        let includes_inbox = preview.manifest.includes.iter().any(|s| s == "inbox");
        if includes_sources {
            let staged_sources = staging.join("sources");
            let old_sources = paths.temp_dir.join(format!("sources-old-{}", new_id()));
            if paths.sources_dir.exists() {
                std::fs::rename(&paths.sources_dir, &old_sources).map_err(|_| AppError::io("替换原 PDF 目录失败"))?;
            }
            if staged_sources.exists() {
                copy_dir_recursive(&staged_sources, &paths.sources_dir)?;
            } else {
                std::fs::create_dir_all(&paths.sources_dir)?;
            }
            let _ = std::fs::remove_dir_all(&old_sources);
        }
        if includes_inbox {
            // 上传收件箱目录随备份恢复（旧备份包没有 inbox 时清空为干净目录）
            let staged_inbox = staging.join("inbox");
            let old_inbox = paths.temp_dir.join(format!("inbox-old-{}", new_id()));
            if paths.inbox_dir.exists() {
                let _ = std::fs::rename(&paths.inbox_dir, &old_inbox);
            }
            if staged_inbox.exists() {
                copy_dir_recursive(&staged_inbox, &paths.inbox_dir)?;
            } else {
                let _ = std::fs::create_dir_all(&paths.inbox_dir);
            }
            let _ = std::fs::remove_dir_all(&old_inbox);
        }
        Ok(())
    })();
    let _ = std::fs::remove_dir_all(&staging);
    if let Err(e) = swap_result {
        // 尽力恢复连接
        let _ = ctx.reopen_db();
        return Err(e);
    }
    // 4) 重新打开（自动执行旧版本升级迁移）
    ctx.reopen_db()?;
    Ok(RestoreResult {
        restored_to: ctx.data_root().to_string_lossy().to_string(),
        safety_snapshot_path: safety.map(|s| s.path),
        requires_restart: false,
        message: format!("已恢复备份：{} 道题、{} 个章节、{} 个资料文件、{} 条作答记录", preview.question_count, preview.chapter_count, preview.source_count, preview.attempt_count),
    })
}

/// 自动备份（仅数据库快照；节流 10 分钟，且启动自动备份按备份文件时间跨进程限制为 20 小时一次）。
/// 失败不影响主流程。
pub fn auto_backup(ctx: &AppCtx, reason: &str) -> Option<BackupInfo> {
    {
        let guard = ctx.last_auto_backup.lock().ok()?;
        if let Some(t) = *guard {
            if t.elapsed().as_secs() < 600 {
                return None;
            }
        }
    }
    let enabled = ctx.with_db(|conn| Ok(settings_service::load(conn)?)).map(|s| s.auto_backup_on_start).unwrap_or(false);
    if !enabled && reason != "before_restore" {
        return None;
    }
    // 启动自动备份：最近 20 小时内已有自动备份就跳过（按备份文件修改时间判断，重启软件不会重复打包）
    if reason == "startup" && latest_auto_backup_recent(ctx, 20 * 3600) {
        return None;
    }
    let info = create_backup(ctx, "auto").ok()?;
    if let Ok(mut guard) = ctx.last_auto_backup.lock() {
        *guard = Some(std::time::Instant::now());
    }
    prune_auto_backups(ctx);
    Some(info)
}

fn latest_auto_backup_recent(ctx: &AppCtx, max_age_secs: u64) -> bool {
    let dir = settings_service::backup_dir(ctx);
    let Ok(entries) = std::fs::read_dir(&dir) else { return false };
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !(name.starts_with("cpa-backup-") && name.contains("-auto") && name.ends_with(".zip")) {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            if let Ok(modified) = meta.modified() {
                if now.duration_since(modified).map(|d| d.as_secs() <= max_age_secs).unwrap_or(false) {
                    return true;
                }
            }
        }
    }
    false
}

fn prune_auto_backups(ctx: &AppCtx) {
    let dir = settings_service::backup_dir(ctx);
    let Ok(entries) = std::fs::read_dir(&dir) else { return };
    let mut autos: Vec<(std::time::SystemTime, PathBuf)> = entries
        .flatten()
        .filter(|e| {
            let n = e.file_name().to_string_lossy().to_string();
            n.starts_with("cpa-backup-") && n.contains("-auto") && n.ends_with(".zip")
        })
        .filter_map(|e| e.metadata().ok().and_then(|m| m.modified().ok()).map(|t| (t, e.path())))
        .collect();
    autos.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, p) in autos.into_iter().skip(MAX_BACKUPS_KEEP) {
        let _ = std::fs::remove_file(p);
    }
}
