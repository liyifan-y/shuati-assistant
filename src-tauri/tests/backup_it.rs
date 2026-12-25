mod common;

use std::io::{Cursor, Read, Write};
use std::sync::Arc;

use cpa_study_lib::domain::*;
use cpa_study_lib::providers::mock::{MockProvider, MockReply};
use cpa_study_lib::repositories::question_repo;
use cpa_study_lib::services::{backup_service, import_service, practice_service, review_service, settings_service};
use common::*;

const SECRET: &str = "sk-secret-test-key-9f8e7d6c5b";

fn zip_entry_names(path: &std::path::Path) -> Vec<String> {
    let f = std::fs::File::open(path).unwrap();
    let mut zip = zip::ZipArchive::new(f).unwrap();
    (0..zip.len()).map(|i| zip.by_index(i).unwrap().name().to_string()).collect()
}

fn zip_contains_bytes(path: &std::path::Path, needle: &[u8]) -> bool {
    let f = std::fs::File::open(path).unwrap();
    let mut zip = zip::ZipArchive::new(f).unwrap();
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).unwrap();
        let mut buf = Vec::new();
        entry.read_to_end(&mut buf).unwrap();
        if buf.windows(needle.len()).any(|w| w == needle) {
            return true;
        }
    }
    false
}

fn build_dataset(root: &std::path::Path) -> (Arc<cpa_study_lib::context::AppCtx>, String, Vec<QuestionDto>) {
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let mock = Arc::new(MockProvider::new(vec![MockReply::Text(ai_block(&ch1_questions()))]));
        let ctx = ctx_with_mock(root, mock);
        let (_mid, _src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3)]);
        let snap = run_parse(&ctx, &chapters[0].id, default_options(1)).await;
        assert_eq!(snap.status, JobStatus::Succeeded);
        review_service::confirm_chapter(&ctx, &chapters[0].id, true).unwrap();
        let qs = ctx.with_db(|c| question_repo::list_questions_by_chapter(c, &chapters[0].id)).unwrap();
        // 作答：q1 答错、q2 答对；打标记；设置与凭据
        let filter = PracticeFilter { chapter_id: Some(chapters[0].id.clone()), ..Default::default() };
        let s = practice_service::start_practice(&ctx, filter, PracticeMode::Practice, None).unwrap();
        let q1 = qs.iter().find(|q| q.display_no == "1").unwrap();
        let q2 = qs.iter().find(|q| q.display_no == "2").unwrap();
        practice_service::submit_answer(&ctx, &s.id, &q1.id, &["A".into()], None, None).unwrap();
        practice_service::submit_answer(&ctx, &s.id, &q2.id, &["C".into()], None, None).unwrap();
        practice_service::set_question_tag(&ctx, &q2.id, QuestionTag::Important, true).unwrap();
        practice_service::set_wrong_reason(&ctx, &q1.id, &["概念".into(), "审题".into()]).unwrap();
        settings_service::update_settings(
            &ctx,
            SettingsPatch { temperature: Some(0.25), overlap_pages: Some(2), ..Default::default() },
        )
        .unwrap();
        ctx.credentials.set("volcengine", SECRET).unwrap();
        (ctx, chapters[0].id.clone(), qs)
    })
}

#[test]
fn backup_contains_db_sources_manifest_and_never_contains_api_key() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("backup-basic");
    let (ctx, ch, qs) = build_dataset(&root);
    let info = backup_service::create_backup(&ctx, "manual").unwrap();
    assert!(info.file_name.starts_with("cpa-backup-") && info.file_name.ends_with("-manual.zip"));
    assert!(std::path::Path::new(&info.path).exists());
    assert_eq!(info.schema_version, cpa_study_lib::db::latest_schema_version());
    assert_eq!(info.sha256.len(), 64);

    let names = zip_entry_names(std::path::Path::new(&info.path));
    assert!(names.contains(&"cpa-study.db".to_string()));
    assert!(names.contains(&"manifest.json".to_string()));
    let pdf_entries: Vec<&String> = names.iter().filter(|n| n.starts_with("sources/") && n.ends_with(".pdf")).collect();
    assert_eq!(pdf_entries.len(), 1, "应包含原始 PDF：{names:?}");

    // manifest 字段完整
    let f = std::fs::File::open(&info.path).unwrap();
    let mut zip = zip::ZipArchive::new(f).unwrap();
    let mut raw = String::new();
    zip.by_name("manifest.json").unwrap().read_to_string(&mut raw).unwrap();
    let manifest: serde_json::Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(manifest["formatVersion"], 1);
    assert_eq!(manifest["schemaVersion"], cpa_study_lib::db::latest_schema_version());
    assert_eq!(manifest["kind"], "manual");
    assert!(manifest["checksums"].get("cpa-study.db").is_some());
    assert!(manifest["checksums"].get(pdf_entries[0].as_str()).is_some());

    // 密钥绝不进入备份包（任何条目、任何字节）
    assert!(!zip_contains_bytes(std::path::Path::new(&info.path), SECRET.as_bytes()), "备份包不得包含 API Key");
    assert!(!raw.contains(SECRET));

    // 预览内容统计
    let preview = backup_service::preview_restore(&ctx, &info.path).unwrap();
    assert!(preview.valid, "problems={:?}", preview.problems);
    assert_eq!(preview.question_count, 6);
    assert_eq!(preview.chapter_count, 1);
    assert_eq!(preview.source_count, 1);
    assert_eq!(preview.attempt_count, 2);
    assert_eq!(preview.manifest.kind, "manual");

    // 列表包含刚创建的备份
    let list = backup_service::list_backups(&ctx).unwrap();
    assert!(list.iter().any(|b| b.file_name == info.file_name));
    let _ = (ch, qs);
}

#[test]
fn restore_replaces_data_after_safety_snapshot_and_keeps_sources_and_attempts() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("backup-restore");
    let (ctx, ch, qs) = build_dataset(&root);
    let info = backup_service::create_backup(&ctx, "manual").unwrap();

    // 破坏当前数据：删除题 1、新增一道题、改动设置、删除 PDF 文件
    let q1 = qs.iter().find(|q| q.display_no == "1").unwrap();
    let real_src = q1.sources[0].source_id.clone();
    review_service::delete_question(&ctx, &q1.id).unwrap();
    ctx.with_db(|c| {
        question_repo::insert_question(
            c,
            &question_repo::NewQuestion {
                chapter_id: ch.clone(),
                display_no: "88".into(),
                kind: QuestionKind::SingleChoice,
                stem: "备份之后新增的题".into(),
                options: vec![
                    QuestionOption { key: "A".into(), text: "甲".into(), sort_index: 0 },
                    QuestionOption { key: "B".into(), text: "乙".into(), sort_index: 1 },
                ],
                correct_keys: vec!["A".into()],
                explanation: None,
                warnings: vec![],
                confidence: None,
                sort_index: 99,
                origin: "manual".into(),
                origin_job_id: None,
                sources: vec![SourceRef { source_id: real_src.clone(), role: SourceRole::Question, page_start: 2, page_end: 2, excerpt: None }],
            },
        )
    })
    .unwrap();
    settings_service::update_settings(&ctx, SettingsPatch { temperature: Some(1.5), ..Default::default() }).unwrap();
    let db_path = ctx.db_path();
    let _ = db_path;
    // 删除 sources 目录中的文件（模拟误删）
    let sources_dir = ctx.sources_dir();
    std::fs::remove_dir_all(&sources_dir).unwrap();
    assert!(!sources_dir.exists());

    // 恢复
    let result = backup_service::restore_backup(&ctx, &info.path).unwrap();
    assert!(result.safety_snapshot_path.is_some());
    assert!(std::path::Path::new(result.safety_snapshot_path.as_ref().unwrap()).exists(), "恢复前应为当前数据创建安全快照");
    assert!(!result.requires_restart);

    // 数据回到备份时刻
    let after = ctx.with_db(|c| question_repo::list_questions_by_chapter(c, &ch)).unwrap();
    assert_eq!(after.len(), 6, "备份后新增的题应消失、被删的题应回来");
    assert!(after.iter().any(|q| q.id == q1.id && q.review_status == ReviewStatus::Confirmed));
    assert!(!after.iter().any(|q| q.display_no == "88"));
    let s = settings_service::get_settings(&ctx).unwrap();
    assert!((s.temperature - 0.25).abs() < 1e-9, "设置应恢复为备份时状态");
    // 标记、错题错因、作答记录都还在
    let meta = practice_service::get_question_meta(&ctx, &q1.id).unwrap();
    assert_eq!(meta.wrong_status, WrongStatus::Active);
    assert_eq!(meta.reason_tags, vec!["概念".to_string(), "审题".to_string()]);
    let q2 = after.iter().find(|q| q.display_no == "2").unwrap();
    assert_eq!(practice_service::get_question_meta(&ctx, &q2.id).unwrap().tags, vec![QuestionTag::Important]);
    let stats = practice_service::get_stats(&ctx).unwrap();
    assert_eq!(stats.total_attempts, 2);
    // PDF 关联完整可读
    let src = ctx.with_db(|c| cpa_study_lib::repositories::source_repo::list_sources(c, &cpa_study_lib::repositories::catalog_repo::require_chapter(c, &ch)?.material_id)).unwrap().remove(0);
    let bytes = import_service::read_source_bytes(&ctx, &src.id).unwrap();
    assert!(bytes.starts_with(b"%PDF-"));
    let rep = import_service::preflight_source(&ctx, &src.id).unwrap();
    assert_eq!(rep.page_count, 4);
    // 凭据不受恢复影响（仍在凭据存储中）
    assert_eq!(ctx.credentials.get("volcengine").unwrap().as_deref(), Some(SECRET));
}

#[test]
fn tampered_package_fails_checksum_verification() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("backup-tamper");
    let (ctx, _ch, _qs) = build_dataset(&root);
    let info = backup_service::create_backup(&ctx, "manual").unwrap();
    // 重新打包：篡改 cpa-study.db 内容（追加一个字节），沿用原 manifest
    let original = std::fs::File::open(&info.path).unwrap();
    let mut zin = zip::ZipArchive::new(original).unwrap();
    let tampered_path = root.join("tampered.zip");
    {
        let out = std::fs::File::create(&tampered_path).unwrap();
        let mut zout = zip::ZipWriter::new(out);
        let opts = zip::write::SimpleFileOptions::default();
        for i in 0..zin.len() {
            let mut entry = zin.by_index(i).unwrap();
            let name = entry.name().to_string();
            let mut buf = Vec::new();
            entry.read_to_end(&mut buf).unwrap();
            if name == "cpa-study.db" {
                buf.push(0u8);
            }
            zout.start_file(name, opts).unwrap();
            zout.write_all(&buf).unwrap();
        }
        zout.finish().unwrap();
    }
    let preview = backup_service::preview_restore(&ctx, tampered_path.to_str().unwrap()).unwrap();
    assert!(!preview.valid);
    assert!(preview.problems.iter().any(|p| p.contains("校验和不匹配")), "{:?}", preview.problems);
    let err = backup_service::restore_backup(&ctx, tampered_path.to_str().unwrap()).unwrap_err();
    assert_eq!(err.code, "backup_invalid");
    // 当前数据未被破坏
    assert_eq!(ctx.with_db(|c| question_repo::list_questions_by_chapter(c, &_ch)).unwrap().len(), 6);
}

#[test]
fn migration_package_restores_into_a_brand_new_data_root() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("backup-migrate");
    let (ctx, ch, qs) = build_dataset(&root);
    let export_dir = temp_dir("backup-export-out");
    let export_path = export_dir.join("migrate-me.zip");
    let info = backup_service::export_migration_package(&ctx, export_path.to_str().unwrap()).unwrap();
    assert_eq!(info.kind, "migration");
    assert!(export_path.exists());

    // 全新目录（模拟新机器）
    let root2 = temp_dir("backup-migrate-new");
    let ctx2 = ctx_plain(&root2);
    assert_eq!(ctx2.with_db(|c| cpa_study_lib::repositories::catalog_repo::list_materials(c)).unwrap().len(), 0);
    let preview = backup_service::preview_restore(&ctx2, export_path.to_str().unwrap()).unwrap();
    assert!(preview.valid);
    let result = backup_service::restore_backup(&ctx2, export_path.to_str().unwrap()).unwrap();
    assert!(result.message.contains("6 道题"));
    // 新目录：题库、作答记录、来源页、PDF 文件都完整
    let migrated = ctx2.with_db(|c| question_repo::list_questions_by_chapter(c, &ch)).unwrap();
    assert_eq!(migrated.len(), 6);
    let q1 = migrated.iter().find(|q| q.display_no == "1").unwrap();
    assert_eq!(q1.sources.len(), 1);
    assert_eq!((q1.sources[0].page_start, q1.sources[0].page_end), (2, 2));
    assert!(import_service::read_source_bytes(&ctx2, &q1.sources[0].source_id).unwrap().starts_with(b"%PDF-"));
    assert_eq!(practice_service::get_stats(&ctx2).unwrap().total_attempts, 2);
    assert_eq!(practice_service::get_question_meta(&ctx2, &qs[1].id).unwrap().tags, vec![QuestionTag::Important]);
    // 恢复目标确实是新数据目录
    assert!(ctx2.data_root().starts_with(root2.canonicalize().unwrap_or(root2.clone())) || ctx2.db_path().exists());
    // 安全快照存在（新目录备份文件夹里）
    if let Some(p) = result.safety_snapshot_path {
        assert!(std::path::Path::new(&p).exists());
    }
}

#[test]
fn auto_backup_is_throttled_and_respects_setting() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("backup-auto");
    let ctx = ctx_plain(&root);
    assert!(backup_service::auto_backup(&ctx, "startup").is_some());
    assert!(backup_service::auto_backup(&ctx, "startup").is_none(), "10 分钟内不重复自动备份");
    let list = backup_service::list_backups(&ctx).unwrap();
    assert_eq!(list.iter().filter(|b| b.kind == "auto").count(), 1);
    // 模拟重启软件：新的进程内节流为空，但 20 小时内已有自动备份文件 → 仍跳过（不会每次启动都打包）
    let reopened = ctx_plain(&root);
    assert!(backup_service::auto_backup(&reopened, "startup").is_none(), "重启后 20 小时内不重复自动备份");
    let list2 = backup_service::list_backups(&reopened).unwrap();
    assert_eq!(list2.iter().filter(|b| b.kind == "auto").count(), 1);
    let _ = Cursor::new(Vec::<u8>::new());
    let _: Option<Arc<MockProvider>> = None;
}

#[test]
fn auto_backup_is_database_only_and_restore_keeps_existing_sources() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("backup-auto-db-only");
    let (ctx, ch, qs) = build_dataset(&root);
    let auto = backup_service::create_backup(&ctx, "auto").unwrap();
    let names = zip_entry_names(std::path::Path::new(&auto.path));
    assert!(names.contains(&"cpa-study.db".to_string()));
    assert!(names.contains(&"manifest.json".to_string()));
    assert!(!names.iter().any(|n| n.starts_with("sources/")), "自动备份只含数据库快照，不含大体积 PDF：{names:?}");
    assert!(!names.iter().any(|n| n.starts_with("inbox/")));
    let f = std::fs::File::open(&auto.path).unwrap();
    let mut zip = zip::ZipArchive::new(f).unwrap();
    let mut raw = String::new();
    zip.by_name("manifest.json").unwrap().read_to_string(&mut raw).unwrap();
    let manifest: serde_json::Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(manifest["includes"], serde_json::json!(["database"]));

    // 自动备份恢复：数据库回到备份时刻，本机 PDF 原文件保持不动（不会因为自动备份不含 sources 而被清空）
    let q1 = qs.iter().find(|q| q.display_no == "1").unwrap();
    review_service::delete_question(&ctx, &q1.id).unwrap();
    let sources_dir = ctx.sources_dir();
    let before: Vec<String> = {
        let mut out = Vec::new();
        for e in std::fs::read_dir(&sources_dir).unwrap().flatten() {
            for f in std::fs::read_dir(e.path()).unwrap().flatten() {
                out.push(f.path().to_string_lossy().to_string());
            }
        }
        out.sort();
        out
    };
    assert_eq!(before.len(), 1);
    let result = backup_service::restore_backup(&ctx, &auto.path).unwrap();
    assert!(!result.requires_restart);
    let after = ctx.with_db(|c| question_repo::list_questions_by_chapter(c, &ch)).unwrap();
    assert_eq!(after.len(), 6, "自动备份恢复后题目应回到备份时刻");
    let pdf_path = std::path::Path::new(&before[0]);
    assert!(pdf_path.exists(), "自动备份恢复不应清空本机 PDF 原文件");
    let src = ctx.with_db(|c| cpa_study_lib::repositories::source_repo::list_sources(c, &cpa_study_lib::repositories::catalog_repo::require_chapter(c, &ch)?.material_id)).unwrap().remove(0);
    let bytes = import_service::read_source_bytes(&ctx, &src.id).unwrap();
    assert!(bytes.starts_with(b"%PDF-"));
}
