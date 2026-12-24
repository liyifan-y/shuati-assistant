mod common;

use std::sync::Arc;
use std::time::Duration;

use cpa_study_lib::domain::*;
use cpa_study_lib::providers::mock::{MockProvider, MockReply};
use cpa_study_lib::repositories::{ocr_repo, source_repo};
use cpa_study_lib::services::{import_service, ocr_service, parse_service, settings_service};
use common::*;

fn write_temp_script(dir: &std::path::Path, name: &str, body: &str) -> String {
    let path = dir.join(name);
    std::fs::write(&path, body).unwrap();
    path.to_string_lossy().to_string()
}

#[tokio::test]
async fn ocr_scanned_pdf_recognizes_chinese_and_feeds_same_parse_pipeline() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("ocr-scan");
    let mock = Arc::new(MockProvider::new(vec![MockReply::Text(ai_block(&[
        ai_single(1, "1", "会计的基本假设不包括（  ）。", "D", None),
    ]))]));
    let ctx = ctx_with_mock(&root, mock.clone());
    let mid = make_material(&ctx, "扫描版资料");
    let src = import_fixture(&ctx, &mid, "scanned.pdf", SourceRole::Question);
    let before = import_service::preflight_source(&ctx, &src.id).unwrap();
    assert_eq!(before.document_type, DocumentType::Scanned);
    assert_eq!(before.text_pages, 0);
    assert!(before.warnings.contains(&WarningCode::LowOcrQuality));

    let job = ocr_service::run_ocr(&ctx, &src.id, None, Some(140)).unwrap();
    assert_eq!(job.total_pages, 2);
    let done = ocr_service::wait_for_ocr_job(&ctx, &job.id, Duration::from_secs(120)).await.unwrap();
    assert_eq!(done.status, OcrJobStatus::Succeeded, "err={:?} msg={:?}", done.error_code, done.error_message);
    assert_eq!((done.completed_pages, done.failed_pages, done.total_pages), (2, 0, 2));

    let pages = ocr_service::list_ocr_pages(&ctx, &src.id).unwrap();
    assert_eq!(pages.len(), 2);
    let p1 = &pages[0];
    let p2 = &pages[1];
    assert_eq!(p1.page_number, 1);
    assert!(p1.text.contains("会计") || p1.text.contains("假设"), "识别文本：{}", p1.text);
    assert!(p2.text.contains("存货") || p2.text.contains("计量"), "识别文本：{}", p2.text);
    assert!(p1.avg_confidence > 0.5 && p1.char_count > 10);
    assert!(p1.garbled_ratio < 0.08);
    assert!(!p1.blocks.is_empty());
    assert!(p1.blocks.iter().all(|b| b.r#box.map(|bx| bx.len() == 4).unwrap_or(false) && b.confidence > 0.0));
    assert!(["good", "fair", "poor"].contains(&p1.quality.as_str()));

    // OCR 文本写入逐页文本表（from_ocr = 1）
    let rows = ctx.with_db(|c| source_repo::list_page_texts(c, &src.id)).unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|r| r.from_ocr && r.char_count > 10));

    // 预检复跑：OCR 文本计为有文本页，不再报无文本警告（若 OCR 质量不是 poor）
    let after = import_service::preflight_source(&ctx, &src.id).unwrap();
    assert_eq!(after.text_pages, 2);
    assert_eq!(after.empty_pages, 0);
    if p1.quality != "poor" && p2.quality != "poor" {
        assert!(!after.warnings.contains(&WarningCode::LowOcrQuality), "{:?}", after.warnings);
    }

    // OCR 文本进入同一套分块解析流程（不另建题目模型）：两页分属两章，先解析第一章（第 1 页）
    let chapters = save_ranges(&ctx, &src.id, &[("第一章 会计概述", 1, 1), ("第二章 存货", 2, 2)]);
    let options = default_options(1);
    let plan = parse_service::plan_parse(&ctx, &chapters[0].id, &options).unwrap();
    assert_eq!(plan.blocks.len(), 1);
    assert_eq!((plan.blocks[0].page_start, plan.blocks[0].page_end), (1, 1));
    assert!(!plan.blocks[0].needs_ocr, "已有 OCR 文本，不再需要视觉补跑");
    assert!(plan.blocks[0].char_count > 20);
    let snap = run_parse(&ctx, &chapters[0].id, options).await;
    assert_eq!(snap.status, JobStatus::Succeeded, "{:?}", snap.error_message);
    assert_eq!(mock.call_count(), 1);
    let calls = mock.calls.lock().unwrap();
    assert!(calls[0].pages_text.contains("=== 第 1 页 ==="));
    assert!(!calls[0].pages_text.contains("=== 第 2 页 ==="), "只发送本章页范围");
    assert!(calls[0].pages_text.contains("会计") || calls[0].pages_text.contains("假设"));
    assert_eq!(calls[0].image_count, 0, "纯文本路线不发送图片");
    drop(calls);
    let qs = ctx.with_db(|c| cpa_study_lib::repositories::question_repo::list_questions_by_chapter(c, &chapters[0].id)).unwrap();
    assert_eq!(qs.len(), 1);
    assert_eq!((qs[0].sources[0].page_start, qs[0].sources[0].page_end), (1, 1));
}

#[tokio::test]
async fn ocr_blank_pages_are_flagged_poor_with_reasons() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("ocr-blank");
    let ctx = ctx_plain(&root);
    let mid = make_material(&ctx, "空白页");
    let src = import_fixture(&ctx, &mid, "blank.pdf", SourceRole::Question);
    import_service::preflight_source(&ctx, &src.id).unwrap();
    let job = ocr_service::run_ocr(&ctx, &src.id, None, Some(100)).unwrap();
    let done = ocr_service::wait_for_ocr_job(&ctx, &job.id, Duration::from_secs(90)).await.unwrap();
    assert_eq!(done.status, OcrJobStatus::Succeeded, "{:?}", done.error_message);
    let pages = ocr_service::list_ocr_pages(&ctx, &src.id).unwrap();
    assert_eq!(pages.len(), 2);
    for p in &pages {
        assert_eq!(p.quality, "poor");
        assert_eq!(p.char_count, 0);
        assert!(p.quality_reasons.iter().any(|r| r.contains("未识别到文字")), "{:?}", p.quality_reasons);
    }
}

#[tokio::test]
async fn text_pdf_does_not_need_ocr_and_stale_job_can_be_cancelled() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("ocr-guard");
    let ctx = ctx_plain(&root);
    let (_mid, src, _chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3)]);
    let err = ocr_service::run_ocr(&ctx, &src.id, None, None).unwrap_err();
    assert_eq!(err.code, "validation_error");
    let err = ocr_service::run_ocr(&ctx, &src.id, Some(vec![99]), None).unwrap_err();
    assert_eq!(err.code, "validation_error");

    // 上次退出残留的 running 任务：取消应直接生效
    let now = now_utc();
    let job = ocr_repo::OcrJobRow {
        id: "ocr-stale".into(),
        source_id: src.id.clone(),
        status: OcrJobStatus::Running,
        page_numbers: vec![1],
        total_pages: 1,
        completed_pages: 0,
        failed_pages: 0,
        current_page: Some(1),
        error_code: None,
        error_message: None,
        created_at: now.clone(),
        updated_at: now,
        finished_at: None,
    };
    ctx.with_db(|c| ocr_repo::insert_job(c, &job)).unwrap();
    let cancelled = ocr_service::cancel_ocr_job(&ctx, "ocr-stale").unwrap();
    assert_eq!(cancelled.status, OcrJobStatus::Cancelled);
    assert!(cancelled.finished_at.is_some());
}

#[tokio::test]
async fn worker_crash_and_protocol_mismatch_are_reported_with_sanitized_diagnostics() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("ocr-fail");
    let ctx = ctx_plain(&root);
    let mid = make_material(&ctx, "故障测试");
    let src = import_fixture(&ctx, &mid, "blank.pdf", SourceRole::Question);
    import_service::preflight_source(&ctx, &src.id).unwrap();

    // 1) worker 崩溃：stderr 尾部保留用于诊断
    let crash = write_temp_script(&root, "crash_worker.py", "import sys\nsys.stderr.write('boom-crash-detail code=42\\n')\nsys.exit(2)\n");
    settings_service::update_settings(&ctx, SettingsPatch { ocr_worker_path: Some(Some(crash)), ..Default::default() }).unwrap();
    let job = ocr_service::run_ocr(&ctx, &src.id, Some(vec![1]), Some(96)).unwrap();
    let done = ocr_service::wait_for_ocr_job(&ctx, &job.id, Duration::from_secs(30)).await.unwrap();
    assert_eq!(done.status, OcrJobStatus::Failed);
    assert_eq!(done.error_code.as_deref(), Some("ocr_worker_crashed"));
    assert!(done.error_message.as_ref().unwrap().contains("boom-crash-detail"), "{:?}", done.error_message);

    // 2) 协议版本不匹配：worker 返回 error 事件
    let mismatch = write_temp_script(
        &root,
        "mismatch_worker.py",
        "import sys\nprint('{\"type\":\"error\",\"code\":\"protocol_version_mismatch\",\"message\":\"bad protocol\"}', flush=True)\nsys.exit(2)\n",
    );
    settings_service::update_settings(&ctx, SettingsPatch { ocr_worker_path: Some(Some(mismatch)), ..Default::default() }).unwrap();
    let job2 = ocr_service::run_ocr(&ctx, &src.id, Some(vec![1]), Some(96)).unwrap();
    let done2 = ocr_service::wait_for_ocr_job(&ctx, &job2.id, Duration::from_secs(30)).await.unwrap();
    assert_eq!(done2.status, OcrJobStatus::Failed);
    assert_eq!(done2.error_code.as_deref(), Some("protocol_version_mismatch"));

    // 3) 损坏图像：逐页失败 → 任务失败且记录错误
    let bad_img_worker = write_temp_script(
        &root,
        "badimg_worker.py",
        "import sys, json\nreq = json.loads(sys.stdin.readline())\nprint(json.dumps({'type':'started','totalPages':1}), flush=True)\nprint(json.dumps({'type':'error','code':'page_failed','message':'第 1 页 OCR 失败：损坏图像','pageNumber':1}), flush=True)\nprint(json.dumps({'type':'done','completedPages':0,'failedPages':1}), flush=True)\n",
    );
    settings_service::update_settings(&ctx, SettingsPatch { ocr_worker_path: Some(Some(bad_img_worker)), ..Default::default() }).unwrap();
    let job3 = ocr_service::run_ocr(&ctx, &src.id, Some(vec![1]), Some(96)).unwrap();
    let done3 = ocr_service::wait_for_ocr_job(&ctx, &job3.id, Duration::from_secs(30)).await.unwrap();
    assert_eq!(done3.status, OcrJobStatus::Failed);
    assert_eq!(done3.failed_pages, 1);
    assert!(done3.error_message.as_ref().unwrap().contains("失败"));

    // 清空配置后恢复自动查找
    settings_service::update_settings(&ctx, SettingsPatch { ocr_worker_path: Some(None), ..Default::default() }).unwrap();
}

#[tokio::test]
async fn vision_fallback_renders_only_missing_pages_and_sends_images_for_confirmed_blocks() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("ocr-vision");
    let mock = Arc::new(MockProvider::new(vec![MockReply::Text(ai_block(&[serde_json::json!({
        "displayNo": "2", "kind": "single_choice",
        "stem": "下列各项中，属于会计职能的是（  ）。",
        "options": [{"key":"A","text":"核算"},{"key":"B","text":"监督"},{"key":"C","text":"预测"},{"key":"D","text":"以上都对"}],
        "correctKeys": ["D"], "explanation": null, "confidence": 0.88, "warnings": [],
        "sourceExcerpt": "2. 下列各项中", "pageStart": 2, "pageEnd": 2
    })]))]));
    let ctx = ctx_with_mock(&root, mock.clone());
    let mid = make_material(&ctx, "混合版");
    let src = import_fixture(&ctx, &mid, "mixed.pdf", SourceRole::Question);
    let rep = import_service::preflight_source(&ctx, &src.id).unwrap();
    assert_eq!(rep.document_type, DocumentType::Mixed);
    let chapters = save_ranges(&ctx, &src.id, &[("第一章 总论", 1, 3)]);

    // 直接验证页面渲染：PNG 字节
    let pdf_path = import_service::source_file_path(&ctx, &src.id).unwrap();
    let rendered = ocr_service::render_pages_png(&ctx, &pdf_path, &[2], 110).await.unwrap();
    assert_eq!(rendered.len(), 1);
    assert_eq!(rendered[0].0, 2);
    assert!(rendered[0].1.starts_with(&[0x89, b'P', b'N', b'G']));
    assert!(rendered[0].1.len() > 1000);

    // 不开视觉：只发文本，标记 needs_ocr
    let mut text_only = default_options(1);
    text_only.allow_vision = false;
    let plan1 = parse_service::plan_parse(&ctx, &chapters[0].id, &text_only).unwrap();
    assert_eq!(plan1.blocks[0].missing_text_pages, vec![2]);
    assert!(plan1.blocks[0].needs_ocr);
    assert!(!plan1.blocks[0].allow_vision);
    assert!(!plan1.blocks[0].cached);

    // 开视觉补跑：只把缺文本的第 2 页渲染成图随文本发送
    let mut vision = default_options(1);
    vision.allow_vision = true;
    let plan2 = parse_service::plan_parse(&ctx, &chapters[0].id, &vision).unwrap();
    assert!(plan2.blocks[0].allow_vision);
    assert!(!plan2.blocks[0].cached, "视觉模式缓存 key 与文本模式不同");

    let snap = run_parse(&ctx, &chapters[0].id, vision).await;
    assert_eq!(snap.status, JobStatus::Succeeded, "{:?}", snap.error_message);
    assert_eq!(mock.call_count(), 1);
    let calls = mock.calls.lock().unwrap();
    assert_eq!(calls[0].kind, "images", "含缺文本页的块应走 parse_images");
    assert_eq!(calls[0].image_count, 1, "只发送缺失文本的页面，不发送整块/整本页面图");
    assert_eq!(calls[0].image_pages, vec![2]);
    assert!(calls[0].pages_text.contains("=== 第 1 页 ==="));
    drop(calls);
    let qs = ctx.with_db(|c| cpa_study_lib::repositories::question_repo::list_questions_by_chapter(c, &chapters[0].id)).unwrap();
    assert_eq!(qs.len(), 1);
    assert_eq!((qs[0].sources[0].page_start, qs[0].sources[0].page_end), (2, 2));
}
