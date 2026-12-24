mod common;

use std::sync::Arc;
use std::time::Duration;

use cpa_study_lib::domain::*;
use cpa_study_lib::providers::mock::{MockProvider, MockReply};
use cpa_study_lib::providers::ProviderError;
use cpa_study_lib::repositories::{parse_repo, question_repo};
use cpa_study_lib::services::{parse_service, review_service};
use common::*;

#[tokio::test]
async fn plan_and_parse_chapter_one_end_to_end() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("parse-e2e");
    let mock = Arc::new(MockProvider::new(vec![MockReply::Text(ai_block(&ch1_questions()))]));
    let ctx = ctx_with_mock(&root, mock.clone());
    let (_mid, _src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3), ("第二章 存货", 4, 4)]);

    // 计划
    let options = default_options(1);
    let plan = parse_service::plan_parse(&ctx, &chapters[0].id, &options).unwrap();
    assert_eq!(plan.blocks.len(), 1);
    assert_eq!((plan.blocks[0].page_start, plan.blocks[0].page_end), (2, 3));
    assert!(!plan.blocks[0].cached);
    assert!(plan.total_chars > 100);
    assert!(plan.estimated_prompt_tokens > 0);
    assert!(plan.estimated_cost_yuan > 0.0);
    assert!(plan.price_note.contains("估算"));

    // 执行
    let snap = run_parse(&ctx, &chapters[0].id, options.clone()).await;
    assert_eq!(snap.status, JobStatus::Succeeded, "error={:?}", snap.error_message);
    assert_eq!((snap.total_blocks, snap.completed_blocks, snap.failed_blocks), (1, 1, 0));
    assert_eq!(snap.suspicious_count, 0);
    assert_eq!(snap.prompt_tokens, 120);
    assert_eq!(snap.completion_tokens, 60);
    assert!(snap.estimated_cost_yuan > 0.0);
    assert!(!snap.resumable);

    // 请求内容正确：带页码标记的章节文本，而不是整份 PDF
    assert_eq!(mock.call_count(), 1);
    let calls = mock.calls.lock().unwrap();
    let call = &calls[0];
    assert_eq!(call.kind, "text");
    assert_eq!((call.page_start, call.page_end), (2, 3));
    assert!(call.pages_text.contains("=== 第 2 页 ==="));
    assert!(call.pages_text.contains("=== 第 3 页 ==="));
    assert!(call.pages_text.contains("会计基本假设"));
    assert!(!call.pages_text.contains("第二章 存货"), "不应把下一章内容发给模型");
    assert_eq!(call.image_count, 0);
    assert!(!call.fingerprint.is_empty());
    drop(calls);

    // 题目落库：pending、来源页与选项完整
    let questions = ctx.with_db(|c| question_repo::list_questions_by_chapter(c, &chapters[0].id)).unwrap();
    assert_eq!(questions.len(), 6);
    assert!(questions.iter().all(|q| q.review_status == ReviewStatus::Pending));
    let q1 = questions.iter().find(|q| q.display_no == "1").unwrap();
    assert_eq!(q1.kind, QuestionKind::SingleChoice);
    assert_eq!(q1.correct_keys, vec!["B".to_string()]);
    assert_eq!(q1.options.len(), 4);
    assert_eq!(q1.sources.len(), 1);
    assert_eq!((q1.sources[0].page_start, q1.sources[0].page_end), (2, 2));
    assert!(q1.sources[0].excerpt.is_some());
    let q5 = questions.iter().find(|q| q.display_no == "5").unwrap();
    assert_eq!(q5.kind, QuestionKind::MultipleChoice);
    assert_eq!(q5.correct_keys, vec!["A".to_string(), "B".to_string(), "D".to_string()]);
    assert_eq!((q5.sources[0].page_start, q5.sources[0].page_end), (3, 3));
    // 原始响应可追溯
    let blocks = parse_service::list_blocks(&ctx, &snap.id).unwrap();
    assert_eq!(blocks.len(), 1);
    assert!(blocks[0].raw_response.as_ref().unwrap().contains("会计基本假设"));
    assert_eq!(blocks[0].status, BlockStatus::Succeeded);
}

#[tokio::test]
async fn identical_second_run_hits_block_cache_and_does_not_duplicate_questions() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("parse-cache");
    let mock = Arc::new(MockProvider::new(vec![MockReply::Text(ai_block(&ch1_questions()))]));
    let ctx = ctx_with_mock(&root, mock.clone());
    let (_mid, _src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3)]);
    let options = default_options(1);
    let first = run_parse(&ctx, &chapters[0].id, options.clone()).await;
    assert_eq!(first.status, JobStatus::Succeeded);
    assert_eq!(mock.call_count(), 1);

    // 相同参数再次开新任务（不提供新 mock 响应）：命中缓存，不再请求
    let second = run_parse(&ctx, &chapters[0].id, options.clone()).await;
    assert_eq!(second.status, JobStatus::Succeeded);
    assert_ne!(second.id, first.id);
    assert_eq!(second.prompt_tokens, 0, "缓存命中不计 token");
    assert_eq!(second.completion_tokens, 0);
    assert_eq!(mock.call_count(), 1, "缓存命中不应再次调用模型");
    let blocks = parse_service::list_blocks(&ctx, &second.id).unwrap();
    assert!(blocks[0].cache_hit);
    // 同题号同题型 → 生成候选版本，不重复插入题目
    let questions = ctx.with_db(|c| question_repo::list_questions_by_chapter(c, &chapters[0].id)).unwrap();
    assert_eq!(questions.len(), 6);
    let q1 = questions.iter().find(|q| q.display_no == "1").unwrap();
    let candidates = review_service::list_candidates(&ctx, &q1.id).unwrap();
    assert_eq!(candidates.len(), 1, "相同内容再次解析应只留一个候选");
}

#[tokio::test]
async fn plan_marks_cached_blocks_after_first_run() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("parse-plan-cache");
    let mock = Arc::new(MockProvider::new(vec![MockReply::Text(ai_block(&ch1_questions()))]));
    let ctx = ctx_with_mock(&root, mock);
    let (_mid, _src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3)]);
    let options = default_options(1);
    let _ = run_parse(&ctx, &chapters[0].id, options.clone()).await;
    let plan = parse_service::plan_parse(&ctx, &chapters[0].id, &options).unwrap();
    assert!(plan.blocks[0].cached);
    assert_eq!(plan.cached_blocks, 1);
    assert_eq!(plan.estimated_prompt_tokens, 0);
    // 不同模型参数 → 缓存 key 不同
    let mut other = options.clone();
    other.model = "other-model".into();
    let plan2 = parse_service::plan_parse(&ctx, &chapters[0].id, &other).unwrap();
    assert!(!plan2.blocks[0].cached);
}

#[tokio::test]
async fn truncated_or_invalid_json_fails_block_with_visible_error_and_no_questions() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("parse-invalid");
    let mock = Arc::new(MockProvider::new(vec![MockReply::Text("{\"questions\":[{\"displayNo\":\"1\",\"kind\":\"single_choice\",\"stem\":\"未写完".into())]));
    let ctx = ctx_with_mock(&root, mock);
    let (_mid, _src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3)]);
    let snap = run_parse(&ctx, &chapters[0].id, default_options(1)).await;
    assert_eq!(snap.status, JobStatus::Failed);
    assert_eq!(snap.failed_blocks, 1);
    let blocks = parse_service::list_blocks(&ctx, &snap.id).unwrap();
    assert_eq!(blocks[0].status, BlockStatus::Failed);
    assert_eq!(blocks[0].error_code.as_deref(), Some("truncated_response"));
    assert!(blocks[0].raw_response.is_some());
    let questions = ctx.with_db(|c| question_repo::list_questions_by_chapter(c, &chapters[0].id)).unwrap();
    assert!(questions.is_empty(), "无效响应不得写入任何题目");
    // 失败任务可恢复
    assert!(snap.resumable);
}

#[tokio::test]
async fn retry_after_manual_failure_succeeds_without_reburning_tokens_on_other_blocks() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("parse-retry");
    // 第 1 块失败（429 不可重试以外的普通失败：直接用 maxRetries=0 验证手动重试）
    let mock = Arc::new(MockProvider::new(vec![
        MockReply::Error(ProviderError::new("provider_rate_limited", "模型服务限流（HTTP 429）", true)),
        MockReply::Text(ai_block(&[
            ai_single(2, "1", "题一", "A", None),
            ai_single(2, "2", "题二", "B", None),
            ai_single(3, "3", "题三", "C", None),
        ])),
    ]));
    let ctx = ctx_with_mock(&root, mock.clone());
    let (_mid, _src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3)]);
    let snap = run_parse(&ctx, &chapters[0].id, default_options(1)).await;
    assert_eq!(snap.status, JobStatus::Failed);
    let blocks = parse_service::list_blocks(&ctx, &snap.id).unwrap();
    assert_eq!(blocks[0].error_code.as_deref(), Some("provider_rate_limited"));
    assert_eq!(blocks[0].attempt_count, 1);

    // 手动重试
    let retried = parse_service::retry_block(&ctx, &blocks[0].id).unwrap();
    let done = parse_service::wait_for_job(&ctx, &retried.id, Duration::from_secs(10)).await.unwrap();
    assert_eq!(done.status, JobStatus::Succeeded);
    assert_eq!(done.completed_blocks, 1);
    let blocks2 = parse_service::list_blocks(&ctx, &snap.id).unwrap();
    assert_eq!(blocks2[0].attempt_count, 2);
    assert!(blocks2[0].error_code.is_none());
    assert_eq!(mock.call_count(), 2);
    let questions = ctx.with_db(|c| question_repo::list_questions_by_chapter(c, &chapters[0].id)).unwrap();
    assert_eq!(questions.len(), 3);
}

#[tokio::test]
async fn automatic_retry_within_limit_succeeds_on_retryable_error() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("parse-autoretry");
    let mock = Arc::new(MockProvider::new(vec![
        MockReply::Error(ProviderError::new("provider_timeout", "模型服务响应超时", true)),
        MockReply::Text(ai_block(&[ai_single(2, "1", "题一", "A", None)])),
    ]));
    let ctx = ctx_with_mock(&root, mock.clone());
    let (_mid, _src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3)]);
    let mut options = default_options(1);
    options.max_retries = 2;
    let snap = run_parse(&ctx, &chapters[0].id, options).await;
    assert_eq!(snap.status, JobStatus::Succeeded, "{:?}", snap.error_message);
    assert_eq!(mock.call_count(), 2, "首次超时后自动重试一次");
    let blocks = parse_service::list_blocks(&ctx, &snap.id).unwrap();
    assert_eq!(blocks[0].attempt_count, 1, "块级尝试次数按处理轮次计；自动重试在块内进行");
    assert_eq!(snap.prompt_tokens, 120, "只按成功那次计 token");
}

#[tokio::test]
async fn retry_succeeded_block_is_rejected() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("parse-retry-guard");
    let mock = Arc::new(MockProvider::new(vec![MockReply::Text(ai_block(&[ai_single(2, "1", "题一", "A", None)]))]));
    let ctx = ctx_with_mock(&root, mock);
    let (_mid, _src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3)]);
    let snap = run_parse(&ctx, &chapters[0].id, default_options(1)).await;
    let blocks = parse_service::list_blocks(&ctx, &snap.id).unwrap();
    let err = parse_service::retry_block(&ctx, &blocks[0].id).unwrap_err();
    assert_eq!(err.code, "validation_error");
}

#[tokio::test]
async fn cancel_and_resume_multi_block_job_from_restart_without_repeating_succeeded_blocks() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("parse-cancel");
    let mock = Arc::new(
        MockProvider::new(vec![
            MockReply::Text(ai_block(&[
                ai_single(1, "1", "块一题1", "A", None),
                ai_single(1, "2", "块一题2", "B", None),
                ai_single(1, "3", "块一题3", "C", None),
            ])),
            MockReply::Text(ai_block(&[
                ai_single(5, "4", "块二题4", "A", None),
                ai_single(5, "5", "块二题5", "B", None),
                ai_single(6, "6", "块二题6", "C", None),
            ])),
            MockReply::Text(ai_block(&[
                ai_single(8, "7", "块三题7", "A", None),
                ai_single(8, "8", "块三题8", "B", None),
                ai_single(8, "9", "块三题9", "C", None),
            ])),
        ])
        .with_delay(90),
    );
    let ctx = ctx_with_mock(&root, mock.clone());
    // 8 页，章节 1..8，重叠 1 页 → 3 块：[1-4]、[4-7]、[7-8]
    let mid = make_material(&ctx, "长章节");
    let src = import_fixture(&ctx, &mid, "long_question.pdf", SourceRole::Question);
    let rep = cpa_study_lib::services::import_service::preflight_source(&ctx, &src.id).unwrap();
    assert_eq!(rep.page_count, 8);
    let chapters = save_ranges(&ctx, &src.id, &[("第一章 长期股权投资", 1, 8)]);
    let options = default_options(1);
    let plan = parse_service::plan_parse(&ctx, &chapters[0].id, &options).unwrap();
    assert_eq!(plan.blocks.iter().map(|b| (b.page_start, b.page_end)).collect::<Vec<_>>(), vec![(1, 4), (4, 7), (7, 8)]);

    let started = parse_service::start_parse(&ctx, &chapters[0].id, options.clone()).unwrap();
    assert_eq!(started.total_blocks, 3);
    // 第一块进行中时取消
    tokio::time::sleep(Duration::from_millis(30)).await;
    let cancelled = parse_service::cancel_job(&ctx, &started.id).unwrap();
    assert!(matches!(cancelled.status, JobStatus::Running | JobStatus::Cancelled));
    let after_cancel = parse_service::wait_for_job(&ctx, &started.id, Duration::from_secs(5)).await.unwrap();
    assert_eq!(after_cancel.status, JobStatus::Cancelled);
    assert!(after_cancel.resumable, "取消后应可恢复");
    assert!(after_cancel.completed_blocks < 3, "取消应阻止后续块继续执行");
    let calls_after_cancel = mock.call_count();
    assert!(calls_after_cancel <= 2, "取消后最多只应多完成一个在途块，实际 {calls_after_cancel}");

    // 模拟应用重启后继续
    drop(ctx);
    let mock2 = Arc::new(
        MockProvider::new(vec![
            MockReply::Text(ai_block(&[
                ai_single(4, "4", "块二题4", "A", None),
                ai_single(5, "5", "块二题5", "B", None),
                ai_single(6, "6", "块二题6", "C", None),
            ])),
            MockReply::Text(ai_block(&[
                ai_single(4, "7", "块三题7", "A", None),
                ai_single(5, "8", "块三题8", "B", None),
                ai_single(6, "9", "块三题9", "C", None),
            ])),
        ])
        .with_delay(5),
    );
    let ctx2 = reopen_with_mock(&root, mock2.clone());
    let snap_after_restart = parse_service::get_snapshot(&ctx2, &started.id).unwrap();
    assert!(matches!(snap_after_restart.status, JobStatus::Cancelled), "重启后任务应保持可恢复状态");
    assert!(snap_after_restart.resumable);

    // 同一参数再次 start_parse → 恢复同一个任务，只补做未成功的块
    let resumed = parse_service::start_parse(&ctx2, &chapters[0].id, options).unwrap();
    assert_eq!(resumed.id, started.id, "应恢复原任务而不是新建");
    let done = parse_service::wait_for_job(&ctx2, &resumed.id, Duration::from_secs(10)).await.unwrap();
    assert_eq!(done.status, JobStatus::Succeeded, "{:?}", done.error_message);
    assert_eq!((done.completed_blocks, done.failed_blocks, done.total_blocks), (3, 0, 3));
    let remaining = 3 - calls_after_cancel;
    assert_eq!(mock2.call_count(), remaining, "已成功的块不应再次请求模型");
    let questions = ctx2.with_db(|c| question_repo::list_questions_by_chapter(c, &chapters[0].id)).unwrap();
    assert_eq!(questions.len(), 9);
    let first_block = parse_service::list_blocks(&ctx2, &started.id).unwrap().remove(0);
    assert_eq!(first_block.attempt_count, 1, "成功块未被重跑");
}

#[tokio::test]
async fn restart_marks_leftover_running_jobs_as_resumable_cancelled() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("parse-recover");
    let mock = Arc::new(MockProvider::new(vec![]));
    let ctx = ctx_with_mock(&root, mock);
    let (_mid, _src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3)]);
    // 直接写入一个“上次退出时仍在 running”的任务与块
    let now = now_utc();
    let job_id = "job-running-stale";
    ctx.with_db(|conn| {
        parse_repo::insert_job(
            conn,
            &ParseJobRow {
                id: job_id.into(),
                chapter_id: chapters[0].id.clone(),
                status: JobStatus::Running,
                provider: "volcengine".into(),
                model: "m".into(),
                options: default_options(1),
                current_block: 1,
                total_blocks: 1,
                completed_blocks: 0,
                failed_blocks: 0,
                suspicious_count: 0,
                prompt_tokens: 0,
                completion_tokens: 0,
                estimated_cost_yuan: 0.0,
                error_code: None,
                error_message: None,
                created_at: now.clone(),
                updated_at: now.clone(),
                finished_at: None,
            },
        )?;
        parse_repo::insert_block(
            conn,
            &ParseBlockRow {
                id: "blk-stale".into(),
                job_id: job_id.into(),
                block_index: 0,
                page_start: 2,
                page_end: 3,
                status: BlockStatus::Running,
                cache_key: "k".into(),
                attempt_count: 1,
                cache_hit: false,
                question_count: 0,
                suspicious_count: 0,
                prompt_tokens: 0,
                completion_tokens: 0,
                error_code: None,
                error_message: None,
                raw_response: None,
                parsed_json: None,
                updated_at: now.clone(),
            },
        )?;
        Ok(())
    })
    .unwrap();
    drop(ctx);
    // 重启：新上下文的初始化会执行恢复
    let ctx2 = ctx_plain(&root);
    let snap = parse_service::get_snapshot(&ctx2, job_id).unwrap();
    assert_eq!(snap.status, JobStatus::Cancelled);
    assert_eq!(snap.error_code.as_deref(), Some("interrupted"));
    assert!(snap.resumable);
    let blocks = parse_service::list_blocks(&ctx2, job_id).unwrap();
    assert_eq!(blocks[0].status, BlockStatus::Pending, "running 块应重置为 pending");
}

#[tokio::test]
async fn reparse_never_overwrites_confirmed_questions_and_candidate_can_be_adopted() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("parse-reparse");
    let mock = Arc::new(MockProvider::new(vec![
        MockReply::Text(ai_block(&ch1_questions())),
        MockReply::Text(ai_block(&[
            serde_json::json!({
                "displayNo": "1", "kind": "single_choice",
                "stem": "【重解析】下列各项中，属于会计基本假设的是（  ）。",
                "options": [{"key":"A","text":"权责发生制"},{"key":"B","text":"会计主体"},{"key":"C","text":"历史成本"},{"key":"D","text":"谨慎性"}],
                "correctKeys": ["B"], "explanation": "重解析解析", "confidence": 0.97, "warnings": [],
                "sourceExcerpt": "1. 下列各项中", "pageStart": 2, "pageEnd": 2
            }),
            ai_single(3, "7", "新增的第 7 题", "D", None),
        ])),
    ]));
    let ctx = ctx_with_mock(&root, mock.clone());
    let (_mid, _src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3)]);
    let options = default_options(1);
    let first = run_parse(&ctx, &chapters[0].id, options.clone()).await;
    assert_eq!(first.status, JobStatus::Succeeded);

    // 确认题 1（已校对）
    let q1 = ctx
        .with_db(|c| question_repo::list_questions_by_chapter(c, &chapters[0].id))
        .unwrap()
        .into_iter()
        .find(|q| q.display_no == "1")
        .unwrap();
    let confirmed = review_service::confirm_question(&ctx, &q1.id).unwrap();
    assert_eq!(confirmed.review_status, ReviewStatus::Confirmed);
    let original_stem = confirmed.stem.clone();

    // 重解析（reparse=true 强制不走缓存）
    let mut reparse_opts = options.clone();
    reparse_opts.reparse = true;
    let second = run_parse(&ctx, &chapters[0].id, reparse_opts).await;
    assert_eq!(second.status, JobStatus::Succeeded, "{:?}", second.error_message);
    assert_eq!(mock.call_count(), 2, "reparse 必须绕过缓存");

    // 已确认题保持不变
    let q1_after = review_service::get_question(&ctx, &q1.id).unwrap();
    assert_eq!(q1_after.stem, original_stem, "重解析不得覆盖已确认题");
    assert_eq!(q1_after.review_status, ReviewStatus::Confirmed);
    // 有候选版本
    let cands = review_service::list_candidates(&ctx, &q1.id).unwrap();
    assert_eq!(cands.len(), 1);
    assert!(cands[0].stem.contains("【重解析】"));
    assert_eq!(cands[0].warnings, Vec::<WarningCode>::new());
    // 新题号的题直接以 pending 新增
    let all = ctx.with_db(|c| question_repo::list_questions_by_chapter(c, &chapters[0].id)).unwrap();
    assert_eq!(all.len(), 7);
    assert!(all.iter().any(|q| q.display_no == "7" && q.review_status == ReviewStatus::Pending));

    // 用户对比后采用候选版本
    let adopted = review_service::adopt_candidate_or_version(&ctx, &q1.id, &cands[0].id).unwrap();
    assert!(adopted.stem.contains("【重解析】"));
    assert_eq!(adopted.revision, q1_after.revision + 1);
    assert_eq!(adopted.review_status, ReviewStatus::Pending, "采用新版本后需要重新确认");
    assert!(review_service::list_candidates(&ctx, &q1.id).unwrap().is_empty(), "已采用的候选不再出现在待选列表");
    // 历史快照保留原已确认版本，可回滚
    let versions = review_service::list_versions(&ctx, &q1.id).unwrap();
    assert!(versions.iter().any(|v| v.origin == "before_adopt_candidate" && v.snapshot.stem == original_stem));
    let old = versions.iter().find(|v| v.snapshot.stem == original_stem).unwrap();
    let rolled = review_service::adopt_candidate_or_version(&ctx, &q1.id, &old.id).unwrap();
    assert_eq!(rolled.stem, original_stem);
    assert_eq!(rolled.review_status, ReviewStatus::Confirmed);
}

#[tokio::test]
async fn invalid_page_refs_are_clamped_with_warning_not_dropped() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("parse-pageref");
    let mock = Arc::new(MockProvider::new(vec![MockReply::Text(ai_block(&[
        serde_json::json!({
            "displayNo": "1", "kind": "single_choice", "stem": "页码越界的题",
            "options": [{"key":"A","text":"甲"},{"key":"B","text":"乙"},{"key":"C","text":"丙"},{"key":"D","text":"丁"}],
            "correctKeys": ["A"], "explanation": null, "confidence": 0.9, "warnings": [],
            "sourceExcerpt": "页码越界的题", "pageStart": 99, "pageEnd": 120
        }),
        serde_json::json!({
            "displayNo": "2", "kind": "single_choice", "stem": "缺少页码的题",
            "options": [{"key":"A","text":"甲"},{"key":"B","text":"乙"},{"key":"C","text":"丙"},{"key":"D","text":"丁"}],
            "correctKeys": ["B"], "explanation": null, "confidence": 0.9, "warnings": [],
            "sourceExcerpt": "缺少页码的题"
        }),
    ]))]));
    let ctx = ctx_with_mock(&root, mock);
    let (_mid, _src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3)]);
    let snap = run_parse(&ctx, &chapters[0].id, default_options(1)).await;
    assert_eq!(snap.status, JobStatus::Succeeded);
    let questions = ctx.with_db(|c| question_repo::list_questions_by_chapter(c, &chapters[0].id)).unwrap();
    assert_eq!(questions.len(), 2);
    let q1 = questions.iter().find(|q| q.display_no == "1").unwrap();
    assert!(q1.warnings.contains(&WarningCode::InvalidPageRef));
    assert_eq!((q1.sources[0].page_start, q1.sources[0].page_end), (2, 3), "越界页码回退到块范围");
    let q2 = questions.iter().find(|q| q.display_no == "2").unwrap();
    assert!(q2.warnings.contains(&WarningCode::CrossPageUncertain));
    assert!((q2.sources[0].page_start, q2.sources[0].page_end) == (2, 3));
    assert!(snap.suspicious_count >= 2);
}

#[tokio::test]
async fn unsupported_question_type_is_preserved_with_warning() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("parse-unsupported");
    let mock = Arc::new(MockProvider::new(vec![MockReply::Text(ai_block(&[
        serde_json::json!({
            "displayNo": "1", "kind": "unsupported", "stem": "计算分析题：甲公司 2025 年发生如下业务……",
            "options": [], "correctKeys": [], "explanation": "答案：……", "confidence": 0.8, "warnings": [],
            "sourceExcerpt": "计算分析题", "pageStart": 2, "pageEnd": 3
        }),
    ]))]));
    let ctx = ctx_with_mock(&root, mock);
    let (_mid, _src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3)]);
    let snap = run_parse(&ctx, &chapters[0].id, default_options(1)).await;
    assert_eq!(snap.status, JobStatus::Succeeded);
    let q = ctx.with_db(|c| question_repo::list_questions_by_chapter(c, &chapters[0].id)).unwrap().remove(0);
    assert_eq!(q.kind, QuestionKind::Unsupported);
    assert!(q.warnings.contains(&WarningCode::UnsupportedQuestionType));
    assert!(q.warnings.contains(&WarningCode::CrossPageUncertain));
    assert_eq!(q.sources[0].page_end, 3, "跨页范围保留");
}

#[tokio::test]
async fn parse_options_are_validated() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("parse-validate");
    let ctx = ctx_plain(&root);
    let (_mid, _src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3)]);
    let mut bad = default_options(1);
    bad.temperature = 5.0;
    assert_eq!(parse_service::plan_parse(&ctx, &chapters[0].id, &bad).unwrap_err().code, "validation_error");
    let mut bad2 = default_options(1);
    bad2.overlap_pages = 5;
    assert_eq!(parse_service::plan_parse(&ctx, &chapters[0].id, &bad2).unwrap_err().code, "validation_error");
    let mut bad3 = default_options(1);
    bad3.model = "  ".into();
    assert_eq!(parse_service::plan_parse(&ctx, &chapters[0].id, &bad3).unwrap_err().code, "validation_error");
    // 不存在的章节
    let err = parse_service::plan_parse(&ctx, "no-such-chapter", &default_options(1)).unwrap_err();
    assert_eq!(err.code, "not_found");
}
