mod common;

use cpa_study_lib::domain::*;
use cpa_study_lib::repositories::catalog_repo;
use cpa_study_lib::services::import_service;
use common::*;

#[test]
fn text_pdf_preflight_detects_text_type_and_toc_candidates() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("import-text");
    let ctx = ctx_plain(&root);
    let mid = make_material(&ctx, "打好基础");
    let src = import_fixture(&ctx, &mid, "text_question.pdf", SourceRole::Question);
    assert_eq!(src.page_count, 4);
    assert_eq!(src.document_type, DocumentType::Text);
    assert!(!src.encrypted);
    assert_eq!(src.sha256.len(), 64);

    let report = import_service::preflight_source(&ctx, &src.id).unwrap();
    assert_eq!(report.page_count, 4);
    assert_eq!(report.document_type, DocumentType::Text);
    assert_eq!(report.text_pages, 4);
    assert_eq!(report.empty_pages, 0);
    assert!(report.warnings.is_empty(), "文字版不应有 warning：{:?}", report.warning_messages);
    assert!(report.pages.iter().all(|p| p.has_text && !p.from_ocr));
    // 目录候选应包含两章
    let titles: Vec<String> = report.toc_candidates.iter().map(|c| c.title.clone()).collect();
    assert!(titles.iter().any(|t| t.contains("第一章 会计概述")), "{titles:?}");
    assert!(titles.iter().any(|t| t.contains("第二章 存货")), "{titles:?}");
    let c1 = report.toc_candidates.iter().find(|c| c.title.contains("第一章")).unwrap();
    assert_eq!(c1.page_start, 2);

    // 预检结果持久化到 source
    let src2 = ctx.with_db(|c| cpa_study_lib::repositories::source_repo::require_source(c, &src.id)).unwrap();
    assert!(src2.preflight.is_some());
}

#[test]
fn scanned_pdf_is_detected_and_warned_not_treated_as_blank() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("import-scan");
    let ctx = ctx_plain(&root);
    let mid = make_material(&ctx, "扫描册");
    let src = import_fixture(&ctx, &mid, "scanned.pdf", SourceRole::Question);
    assert_eq!(src.document_type, DocumentType::Scanned);
    let report = import_service::preflight_source(&ctx, &src.id).unwrap();
    assert_eq!(report.document_type, DocumentType::Scanned);
    assert_eq!(report.text_pages, 0);
    assert_eq!(report.empty_pages, 2);
    assert!(report.warnings.contains(&WarningCode::LowOcrQuality));
    assert!(report.warning_messages.iter().any(|m| m.contains("第 1 页") && m.contains("没有可抽取的文本")));
    assert!(report.warning_messages.iter().any(|m| m.contains("扫描版")));
}

#[test]
fn mixed_pdf_is_classified_mixed_with_page_level_detail() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("import-mixed");
    let ctx = ctx_plain(&root);
    let mid = make_material(&ctx, "混合册");
    let src = import_fixture(&ctx, &mid, "mixed.pdf", SourceRole::Question);
    let report = import_service::preflight_source(&ctx, &src.id).unwrap();
    assert_eq!(report.page_count, 3);
    assert_eq!(report.document_type, DocumentType::Mixed);
    assert_eq!(report.text_pages, 2);
    assert_eq!(report.empty_pages, 1);
    let p2 = report.pages.iter().find(|p| p.page_number == 2).unwrap();
    assert!(!p2.has_text && p2.char_count == 0);
    assert!(report.warnings.contains(&WarningCode::LowOcrQuality));
    assert!(report.warning_messages.iter().any(|m| m.contains("第 2 页")));
}

#[test]
fn encrypted_corrupt_and_invalid_files_are_rejected_with_specific_codes() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("import-bad");
    let ctx = ctx_plain(&root);
    let mid = make_material(&ctx, "坏文件");

    let err = import_service::import_source(&ctx, fixture_pdf("encrypted.pdf").to_str().unwrap(), &mid, SourceRole::Question).unwrap_err();
    assert_eq!(err.code, "pdf_encrypted");

    let err = import_service::import_source(&ctx, fixture_pdf("corrupt.pdf").to_str().unwrap(), &mid, SourceRole::Question).unwrap_err();
    assert_eq!(err.code, "pdf_corrupt");

    let not_pdf = root.join("note.txt");
    std::fs::write(&not_pdf, b"hello").unwrap();
    let err = import_service::import_source(&ctx, not_pdf.to_str().unwrap(), &mid, SourceRole::Question).unwrap_err();
    assert_eq!(err.code, "unsupported_file");

    let err = import_service::import_source(&ctx, root.join("missing.pdf").to_str().unwrap(), &mid, SourceRole::Question).unwrap_err();
    assert_eq!(err.code, "file_not_found");

    // 以上失败都不应留下 source 记录
    let sources = ctx.with_db(|c| cpa_study_lib::repositories::source_repo::list_sources(c, &mid)).unwrap();
    assert!(sources.is_empty());
}

#[test]
fn imported_file_is_copied_into_data_root_and_survives_original_removal() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("import-copy");
    let ctx = ctx_plain(&root);
    let mid = make_material(&ctx, "打好基础");
    let original = root.join("orig.pdf");
    std::fs::copy(fixture_pdf("text_question.pdf"), &original).unwrap();
    let src = import_service::import_source(&ctx, original.to_str().unwrap(), &mid, SourceRole::Question).unwrap();
    assert_eq!(src.file_name, "orig.pdf");
    let original_hash = src.sha256.clone();
    // 删除原始路径
    std::fs::remove_file(&original).unwrap();
    // 仍可预检与读取字节
    let report = import_service::preflight_source(&ctx, &src.id).unwrap();
    assert_eq!(report.page_count, 4);
    let bytes = import_service::read_source_bytes(&ctx, &src.id).unwrap();
    assert!(bytes.starts_with(b"%PDF-"));
    // 存储在 data root 的 sources/ 下
    let stored = ctx.data_root().join("sources").join(&original_hash[..16]).join("orig.pdf");
    assert!(stored.exists());
}

#[test]
fn chapter_ranges_validate_bounds_and_protect_chapters_with_data() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("import-chapters");
    let ctx = ctx_plain(&root);
    let (mid, src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3), ("第二章 存货", 4, 4)]);
    assert_eq!(chapters.len(), 2);
    assert_eq!(chapters[0].page_start, 2);
    assert_eq!(chapters[0].page_end, 3);

    // 越界
    let bad = vec![ChapterRangeInput { title: "第一章".into(), page_start: 2, page_end: 9 }];
    let err = import_service::save_chapter_ranges(&ctx, &src.id, &bad).unwrap_err();
    assert_eq!(err.code, "validation_error");
    // 页码为 0
    let bad2 = vec![ChapterRangeInput { title: "第一章".into(), page_start: 0, page_end: 2 }];
    assert!(import_service::save_chapter_ranges(&ctx, &src.id, &bad2).is_err());
    // 反向范围
    let bad3 = vec![ChapterRangeInput { title: "第一章".into(), page_start: 3, page_end: 2 }];
    assert!(import_service::save_chapter_ranges(&ctx, &src.id, &bad3).is_err());

    // 修改现有范围（2 章 → 2 章，改标题与页码）
    let updated = save_ranges(&ctx, &src.id, &[("第一章 总论", 1, 2), ("第二章 存货", 3, 4)]);
    assert_eq!(updated.len(), 2);
    assert_eq!(updated[0].title, "第一章 总论");
    assert_eq!(updated[0].page_start, 1);
    assert_eq!(updated[1].page_start, 3);

    // 没有题目的章节可以被缩减删除
    let shrunk = save_ranges(&ctx, &src.id, &[("第一章 总论", 1, 4)]);
    assert_eq!(shrunk.len(), 1);

    // 某个章节已有题目后，缩减章节数必须报冲突而不是丢数据
    let mid2 = make_material(&ctx, "另一本");
    let src2 = import_fixture(&ctx, &mid2, "text_question.pdf", SourceRole::Question);
    import_service::preflight_source(&ctx, &src2.id).unwrap();
    let chs = save_ranges(&ctx, &src2.id, &[("第一章", 2, 3), ("第二章", 4, 4)]);
    ctx.with_db(|c| {
        cpa_study_lib::repositories::question_repo::insert_question(
            c,
            &cpa_study_lib::repositories::question_repo::NewQuestion {
                chapter_id: chs[1].id.clone(),
                display_no: "1".into(),
                kind: QuestionKind::SingleChoice,
                stem: "题干".into(),
                options: vec![
                    QuestionOption { key: "A".into(), text: "甲".into(), sort_index: 0 },
                    QuestionOption { key: "B".into(), text: "乙".into(), sort_index: 1 },
                ],
                correct_keys: vec!["A".into()],
                explanation: None,
                warnings: vec![],
                confidence: Some(0.9),
                sort_index: 0,
                origin: "ai".into(),
                origin_job_id: None,
                sources: vec![SourceRef { source_id: src2.id.clone(), role: SourceRole::Question, page_start: 4, page_end: 4, excerpt: None }],
            },
        )
    })
    .unwrap();
    let err = import_service::save_chapter_ranges(&ctx, &src2.id, &[ChapterRangeInput { title: "只剩一章".into(), page_start: 2, page_end: 4 }]).unwrap_err();
    assert_eq!(err.code, "conflict");
    // 数据未受影响
    let chapters_after = ctx.with_db(|c| catalog_repo::list_chapters(c, &mid2)).unwrap();
    assert_eq!(chapters_after.len(), 2);
    let _ = mid;
}

#[test]
fn answer_source_cannot_define_chapters_and_delete_source_cleans_up() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("import-answer");
    let ctx = ctx_plain(&root);
    let (mid, _src, _chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3)]);
    let ans = import_fixture(&ctx, &mid, "answer_book.pdf", SourceRole::Answer);
    let rep = import_service::preflight_source(&ctx, &ans.id).unwrap();
    assert_eq!(rep.page_count, 2);
    let err = import_service::save_chapter_ranges(&ctx, &ans.id, &[ChapterRangeInput { title: "x".into(), page_start: 1, page_end: 1 }]).unwrap_err();
    assert_eq!(err.code, "validation_error");

    // get_page_texts 返回答案册内容
    let texts = import_service::get_page_texts(&ctx, &ans.id, 1, 2).unwrap();
    assert_eq!(texts.len(), 2);
    assert!(texts[0].1.contains("第一章 会计概述"));
    assert!(texts[1].1.contains("第二章 存货"));

    // 删除 source 后磁盘文件被清理
    let stored = ctx.data_root().join("sources").join(&ans.sha256[..16]).join("answer_book.pdf");
    assert!(stored.exists());
    import_service::delete_source(&ctx, &ans.id).unwrap();
    assert!(!stored.exists());
    assert!(import_service::get_page_texts(&ctx, &ans.id, 1, 1).is_err());
}

#[test]
fn read_source_rejects_unknown_id_and_bad_ranges() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("import-guards");
    let ctx = ctx_plain(&root);
    let err = import_service::read_source_bytes(&ctx, "no-such-id").unwrap_err();
    assert_eq!(err.code, "not_found");
    let err = import_service::get_page_texts(&ctx, "no-such-id", 1, 2).unwrap_err();
    assert_eq!(err.code, "not_found");
    let (_mid, src, _) = setup_text_material(&ctx, &[("第一章", 2, 3)]);
    let err = import_service::get_page_texts(&ctx, &src.id, 0, 2).unwrap_err();
    assert_eq!(err.code, "validation_error");
}
