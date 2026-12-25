#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::sync::Arc;

use cpa_study_lib::context::AppCtx;
use cpa_study_lib::domain::*;
use cpa_study_lib::providers::mock::MockProvider;
use cpa_study_lib::providers::ParseProvider;
use cpa_study_lib::repositories::catalog_repo;
use cpa_study_lib::services::{import_service, parse_service};

pub fn fixture_pdf(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("tests").join("fixtures").join("pdf").join(name)
}

pub fn fixture_image(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("tests").join("fixtures").join("images").join(name)
}

pub fn temp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("cpa-it-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&p).unwrap();
    p
}

pub fn ctx_with_mock(root: &Path, mock: Arc<MockProvider>) -> Arc<AppCtx> {
    AppCtx::for_test(root, Some(mock as Arc<dyn ParseProvider>)).unwrap()
}

pub fn ctx_plain(root: &Path) -> Arc<AppCtx> {
    AppCtx::for_test(root, None).unwrap()
}

/// 复用同一数据目录重建上下文（模拟应用重启）
pub fn reopen_with_mock(root: &Path, mock: Arc<MockProvider>) -> Arc<AppCtx> {
    AppCtx::new(cpa_study_lib::context::CtxOptions {
        data_root: root.join("cpa-study"),
        config_dir: root.join("config"),
        default_data_root: root.join("cpa-study"),
        app_version: "0.1.0-test".into(),
        resource_dir: None,
        credentials: Arc::new(cpa_study_lib::secure_store::MemoryCredentialStore::new()),
        provider_override: Some(mock as Arc<dyn ParseProvider>),
        http: None,
    })
    .unwrap()
}

pub fn make_material(ctx: &AppCtx, name: &str) -> String {
    ctx.with_db(|conn| {
        let p = catalog_repo::list_platforms(conn)?.into_iter().next().unwrap();
        let s = catalog_repo::list_subjects(conn)?.into_iter().find(|x| x.platform_id == p.id).unwrap();
        catalog_repo::create_material(conn, &p.id, &s.id, name).map(|m| m.id)
    })
    .unwrap()
}

pub fn import_fixture(ctx: &AppCtx, material_id: &str, fixture: &str, role: SourceRole) -> SourceDocumentDto {
    import_service::import_source(ctx, fixture_pdf(fixture).to_str().unwrap(), material_id, role).unwrap()
}

pub fn save_ranges(ctx: &AppCtx, source_id: &str, ranges: &[(&str, i64, i64)]) -> Vec<ChapterDto> {
    let inputs: Vec<ChapterRangeInput> = ranges
        .iter()
        .map(|(t, s, e)| ChapterRangeInput { title: t.to_string(), page_start: *s, page_end: *e })
        .collect();
    import_service::save_chapter_ranges(ctx, source_id, &inputs).unwrap_or_else(|e| panic!("save_chapter_ranges failed: {e:?}"))
}

/// 建资料 + 导入题目册 text_question.pdf + 预检 + 保存章节
pub fn setup_text_material(ctx: &AppCtx, ranges: &[(&str, i64, i64)]) -> (String, SourceDocumentDto, Vec<ChapterDto>) {
    let mid = make_material(ctx, "打好基础");
    let src = import_fixture(ctx, &mid, "text_question.pdf", SourceRole::Question);
    let rep = import_service::preflight_source(ctx, &src.id).unwrap_or_else(|e| panic!("preflight failed: {e:?}"));
    assert_eq!(rep.page_count, 4);
    let chapters = save_ranges(ctx, &src.id, ranges);
    (mid, src, chapters)
}

pub fn ai_single(page: i64, no: &str, stem: &str, correct: &str, explanation: Option<&str>) -> serde_json::Value {
    serde_json::json!({
        "displayNo": no,
        "kind": "single_choice",
        "stem": stem,
        "options": [
            {"key": "A", "text": "选项甲"},
            {"key": "B", "text": "选项乙"},
            {"key": "C", "text": "选项丙"},
            {"key": "D", "text": "选项丁"}
        ],
        "correctKeys": if correct.is_empty() { serde_json::json!([]) } else { serde_json::json!([correct]) },
        "explanation": explanation,
        "confidence": 0.92,
        "warnings": [],
        "sourceExcerpt": stem.chars().take(12).collect::<String>(),
        "pageStart": page,
        "pageEnd": page
    })
}

pub fn ai_multi(page: i64, no: &str, stem: &str, correct: &[&str]) -> serde_json::Value {
    serde_json::json!({
        "displayNo": no,
        "kind": "multiple_choice",
        "stem": stem,
        "options": [
            {"key": "A", "text": "选项甲"},
            {"key": "B", "text": "选项乙"},
            {"key": "C", "text": "选项丙"},
            {"key": "D", "text": "选项丁"}
        ],
        "correctKeys": correct,
        "explanation": null,
        "confidence": 0.9,
        "warnings": [],
        "sourceExcerpt": stem.chars().take(12).collect::<String>(),
        "pageStart": page,
        "pageEnd": page
    })
}

pub fn ai_block(questions: &[serde_json::Value]) -> String {
    serde_json::json!({ "questions": questions }).to_string()
}

pub fn default_options(overlap: i64) -> ParseJobOptions {
    ParseJobOptions { overlap_pages: overlap, max_retries: 0, ..Default::default() }
}

/// 第一章 6 道题（3 单选 B/C/B，3 多选 ABCD/ABD/ABD），与 answer_book.pdf 第一章答案一致
pub fn ch1_questions() -> Vec<serde_json::Value> {
    vec![
        ai_single(2, "1", "下列各项中，属于会计基本假设的是（  ）。", "B", None),
        ai_single(2, "2", "企业对应收账款计提坏账准备，体现的会计信息质量要求是（  ）。", "C", None),
        ai_single(2, "3", "下列各项中，属于企业资产的是（  ）。", "B", None),
        ai_multi(2, "4", "下列各项中，属于会计要素的有（  ）。", &["A", "B", "C", "D"]),
        ai_multi(3, "5", "下列关于会计计量属性的表述中，正确的有（  ）。", &["A", "B", "D"]),
        ai_multi(3, "6", "下列各项中，关于权责发生制的说法正确的有（  ）。", &["A", "B", "D"]),
    ]
}

pub fn ch2_questions() -> Vec<serde_json::Value> {
    vec![
        ai_single(4, "1", "下列各项中，不应计入存货成本的是（  ）。", "C", None),
        ai_single(4, "2", "甲公司期末库存商品账面余额为 100 万元，可变现净值为 90 万元，则期末应计提的存货跌价准备为（  ）万元。", "B", None),
        ai_multi(4, "3", "下列各项中，属于存货的有（  ）。", &["A", "B", "C"]),
    ]
}

pub async fn run_parse(ctx: &Arc<AppCtx>, chapter_id: &str, options: ParseJobOptions) -> JobSnapshot {
    let snap = parse_service::start_parse(ctx, chapter_id, options).unwrap();
    let done = parse_service::wait_for_job(ctx, &snap.id, std::time::Duration::from_secs(15)).await.unwrap();
    done
}

/// 需要本机 Python（CPA_OCR_PYTHON，含 rapidocr-onnxruntime 与 pymupdf）的测试：缺失时跳过并打印原因。
pub fn python_ready() -> bool {
    match std::env::var("CPA_OCR_PYTHON") {
        Ok(p) if !p.trim().is_empty() && PathBuf::from(&p).exists() => true,
        _ => {
            eprintln!("[skip] 未设置 CPA_OCR_PYTHON（需指向装有 rapidocr-onnxruntime 与 pymupdf 的 Python）；跳过依赖 PyMuPDF 文本抽取/OCR worker 的测试");
            false
        }
    }
}
