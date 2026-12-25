mod common;

use std::sync::Arc;

use cpa_study_lib::domain::*;
use cpa_study_lib::providers::mock::{MockProvider, MockReply};
use cpa_study_lib::repositories::{practice_repo, question_repo};
use cpa_study_lib::services::{practice_service, review_service};
use common::*;

/// 建好一章 6 道已确认题：单选 1(B) 2(C) 3(B)；多选 4(ABCD) 5(ABD) 6(ABD)
#[allow(clippy::type_complexity)]
async fn setup_confirmed_chapter(root: &std::path::Path) -> (Arc<cpa_study_lib::context::AppCtx>, String, String, Vec<QuestionDto>) {
    let mock = Arc::new(MockProvider::new(vec![MockReply::Text(ai_block(&ch1_questions()))]));
    let ctx = ctx_with_mock(root, mock);
    let (_mid, src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3)]);
    let snap = run_parse(&ctx, &chapters[0].id, default_options(1)).await;
    assert_eq!(snap.status, JobStatus::Succeeded);
    let n = review_service::confirm_chapter(&ctx, &chapters[0].id, true).unwrap();
    assert_eq!(n, 6);
    let questions = ctx.with_db(|c| question_repo::list_questions_by_chapter(c, &chapters[0].id)).unwrap();
    (ctx, chapters[0].id.clone(), src.id.clone(), questions)
}

#[tokio::test]
async fn single_and_multiple_grading_and_duplicate_submit_idempotency() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("practice-grading");
    let (ctx, ch, _src, _qs) = setup_confirmed_chapter(&root).await;
    let filter = PracticeFilter { chapter_id: Some(ch.clone()), ..Default::default() };
    let session = practice_service::start_practice(&ctx, filter.clone(), PracticeMode::Practice, None).unwrap();
    assert_eq!(session.total_questions, 6);
    assert_eq!(session.status, SessionStatus::Active);

    // 顺序：题 1 单选
    let q1 = practice_service::get_next_question(&ctx, &session.id).unwrap().unwrap();
    assert_eq!(q1.display_no, "1");
    // 答错
    let r1 = practice_service::submit_answer(&ctx, &session.id, &q1.id, &["A".to_string()], None, None).unwrap();
    assert!(!r1.is_correct);
    assert!(!r1.duplicate);
    assert_eq!(r1.wrong_status, WrongStatus::Active);
    assert_eq!(r1.wrong_count, 1);
    assert_eq!(r1.correct_keys, vec!["B".to_string()]);
    // 重复提交同一题（改选正确答案）：返回原结果，不重复计分、不重复计错
    let dup = practice_service::submit_answer(&ctx, &session.id, &q1.id, &["B".to_string()], None, None).unwrap();
    assert!(dup.duplicate);
    assert!(!dup.is_correct, "重复提交不改变原判分");
    assert_eq!(dup.wrong_count, 1, "重复提交不得让错误次数翻倍");
    assert_eq!(dup.selected_keys, vec!["A".to_string()]);

    // 题 2 单选答对
    let q2 = practice_service::get_next_question(&ctx, &session.id).unwrap().unwrap();
    assert_eq!(q2.display_no, "2");
    let r2 = practice_service::submit_answer(&ctx, &session.id, &q2.id, &["c".to_string()], None, None).unwrap();
    assert!(r2.is_correct, "小写应按大写归一化");
    assert_eq!(r2.wrong_status, WrongStatus::None);

    // 题 3 单选答对
    let q3 = practice_service::get_next_question(&ctx, &session.id).unwrap().unwrap();
    let r3 = practice_service::submit_answer(&ctx, &session.id, &q3.id, &["B".to_string()], None, None).unwrap();
    assert!(r3.is_correct);

    // 题 4 多选：全对（顺序无关）
    let q4 = practice_service::get_next_question(&ctx, &session.id).unwrap().unwrap();
    assert_eq!(q4.kind, QuestionKind::MultipleChoice);
    let r4 = practice_service::submit_answer(&ctx, &session.id, &q4.id, &["D".into(), "A".into(), "C".into(), "B".into()], None, None).unwrap();
    assert!(r4.is_correct, "多选全对（顺序不同）应得分");

    // 题 5 多选：少选 → 不得分
    let q5 = practice_service::get_next_question(&ctx, &session.id).unwrap().unwrap();
    let r5 = practice_service::submit_answer(&ctx, &session.id, &q5.id, &["A".into(), "B".into()], None, None).unwrap();
    assert!(!r5.is_correct, "少选不得分");
    assert_eq!(r5.wrong_status, WrongStatus::Active);
    assert_eq!(r5.wrong_count, 1);
    // 重复提交改全选 → 仍为原判分
    let dup5 = practice_service::submit_answer(&ctx, &session.id, &q5.id, &["A".into(), "B".into(), "D".into()], None, None).unwrap();
    assert!(dup5.duplicate && !dup5.is_correct && dup5.wrong_count == 1);

    // 题 6 多选：多选（全选 4 个）→ 不得分
    let q6 = practice_service::get_next_question(&ctx, &session.id).unwrap().unwrap();
    let r6 = practice_service::submit_answer(&ctx, &session.id, &q6.id, &["A".into(), "B".into(), "C".into(), "D".into()], None, None).unwrap();
    assert!(!r6.is_correct, "多选不得分");
    assert_eq!(r6.wrong_count, 1);

    // 全部答完 → 会话完成
    assert!(practice_service::get_next_question(&ctx, &session.id).unwrap().is_none());
    let done = practice_service::resume_practice(&ctx, &session.id).unwrap();
    assert_eq!(done.status, SessionStatus::Completed);
    assert_eq!((done.answered_count, done.correct_count, done.total_questions), (6, 3, 6));
    // 完成后不能再提交新题
    let err = practice_service::submit_answer(&ctx, &session.id, &q1.id, &["B".into()], None, None).unwrap();
    assert!(err.duplicate, "已答题重复提交仍幂等返回原结果");

    // 作答历史完整保留（6 条 attempts），错题 3 条（q1 q5 q6）
    let attempts = practice_service::list_session_attempts(&ctx, &session.id).unwrap();
    assert_eq!(attempts.len(), 6);
    let wrong_items = practice_service::list_wrong_items(&ctx).unwrap();
    assert_eq!(wrong_items.len(), 3);
    assert_eq!(wrong_items.iter().map(|w| w.wrong_count).sum::<i64>(), 3, "重复提交不得增加错误次数");

    // 第二次练习再次答错 q1 → 错误次数累加
    let session2 = practice_service::start_practice(&ctx, filter, PracticeMode::Practice, None).unwrap();
    assert_ne!(session2.id, session.id, "已完成会话不应被复用");
    let r_again = practice_service::submit_answer(&ctx, &session2.id, &q1.id, &["D".into()], None, None).unwrap();
    assert!(!r_again.is_correct);
    assert_eq!(r_again.wrong_count, 2);
    let meta = practice_service::get_question_meta(&ctx, &q1.id).unwrap();
    assert_eq!(meta.wrong_count, 2);
    assert_eq!(meta.wrong_status, WrongStatus::Active);
}

#[tokio::test]
async fn wrong_only_pool_resolution_tags_and_search_and_stats() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("practice-pools");
    let (ctx, ch, src, qs) = setup_confirmed_chapter(&root).await;
    let find = |no: &str, kind: QuestionKind| qs.iter().find(|q| q.display_no == no && q.kind == kind).unwrap().clone();
    let q1 = find("1", QuestionKind::SingleChoice);
    let q2 = find("2", QuestionKind::SingleChoice);
    let q3 = find("3", QuestionKind::SingleChoice);
    let q5 = find("5", QuestionKind::MultipleChoice);

    let filter = PracticeFilter { chapter_id: Some(ch.clone()), ..Default::default() };
    let s = practice_service::start_practice(&ctx, filter.clone(), PracticeMode::Practice, None).unwrap();
    // 答错 q1、q3、q5
    practice_service::submit_answer(&ctx, &s.id, &q1.id, &["A".into()], None, None).unwrap();
    practice_service::submit_answer(&ctx, &s.id, &q2.id, &["C".into()], None, None).unwrap();
    practice_service::submit_answer(&ctx, &s.id, &q3.id, &["D".into()], None, None).unwrap();
    practice_service::submit_answer(&ctx, &s.id, &q5.id, &["A".into()], None, None).unwrap();

    // 只刷错题：先放弃未完成会话再开新
    practice_service::abandon_practice(&ctx, &s.id).unwrap();
    let wrong_session = practice_service::start_practice(&ctx, filter.clone(), PracticeMode::WrongOnly, None).unwrap();
    assert_eq!(wrong_session.total_questions, 3);

    // 重做 q5 答对 → 仍保留在错题集，等待用户决定
    let r = practice_service::submit_answer(&ctx, &wrong_session.id, &q5.id, &["A".into(), "B".into(), "D".into()], None, None).unwrap();
    assert!(r.is_correct);
    assert_eq!(r.wrong_status, WrongStatus::Active, "答对后默认保留错题，由用户选择移出");
    let meta = practice_service::get_question_meta(&ctx, &q5.id).unwrap();
    assert_eq!(meta.wrong_status, WrongStatus::Active);

    // 标记「已掌握」→ 移出错题池
    practice_service::resolve_wrong_item(&ctx, &q5.id, WrongAction::Mastered).unwrap();
    assert_eq!(practice_service::get_question_meta(&ctx, &q5.id).unwrap().wrong_status, WrongStatus::Mastered);
    // 「保留」= 重新激活
    practice_service::resolve_wrong_item(&ctx, &q5.id, WrongAction::Keep).unwrap();
    assert_eq!(practice_service::get_question_meta(&ctx, &q5.id).unwrap().wrong_status, WrongStatus::Active);
    // 移出错题集
    practice_service::resolve_wrong_item(&ctx, &q5.id, WrongAction::Remove).unwrap();
    assert_eq!(practice_service::get_question_meta(&ctx, &q5.id).unwrap().wrong_status, WrongStatus::Removed);
    // 再次答错 → 自动重新进入错题集并累加
    practice_service::abandon_practice(&ctx, &wrong_session.id).unwrap();
    let s3 = practice_service::start_practice(&ctx, filter.clone(), PracticeMode::WrongOnly, None).unwrap();
    assert_eq!(s3.total_questions, 2, "q5 已被移出，错题池只剩 q1、q3");
    let err = practice_service::submit_answer(&ctx, &s3.id, &q5.id, &["A".into(), "B".into(), "D".into()], None, None).unwrap_err();
    assert_eq!(err.code, "validation_error", "不属于当前练习的题不能提交");
    practice_service::abandon_practice(&ctx, &s3.id).unwrap();
    let s4 = practice_service::start_practice(&ctx, filter.clone(), PracticeMode::Practice, None).unwrap();
    let r5b = practice_service::submit_answer(&ctx, &s4.id, &q5.id, &["A".into()], None, None).unwrap();
    assert!(!r5b.is_correct);
    assert_eq!(r5b.wrong_status, WrongStatus::Active, "已移出的错题再次答错应重新激活");
    assert_eq!(r5b.wrong_count, 2);
    practice_service::abandon_practice(&ctx, &s4.id).unwrap();

    // 标记与错题互相独立
    practice_service::set_question_tag(&ctx, &q2.id, QuestionTag::Important, true).unwrap();
    practice_service::set_question_tag(&ctx, &q3.id, QuestionTag::Doubtful, true).unwrap();
    practice_service::set_question_tag(&ctx, &q4_id(&qs), QuestionTag::Mastered, true).unwrap();
    let tag_session = practice_service::start_practice(&ctx, filter.clone(), PracticeMode::TagOnly, None).unwrap();
    assert_eq!(tag_session.total_questions, 2, "未指定 tag 时包含 重点+存疑（不含已掌握）");
    practice_service::abandon_practice(&ctx, &tag_session.id).unwrap();
    let tag_imp = practice_service::start_practice(&ctx, PracticeFilter { chapter_id: Some(ch.clone()), tag: Some(QuestionTag::Important), ..Default::default() }, PracticeMode::TagOnly, None).unwrap();
    assert_eq!(tag_imp.total_questions, 1);
    let q_imp = practice_service::get_next_question(&ctx, &tag_imp.id).unwrap().unwrap();
    assert_eq!(q_imp.id, q2.id);
    // 取消标记
    practice_service::set_question_tag(&ctx, &q2.id, QuestionTag::Important, false).unwrap();
    let meta2 = practice_service::get_question_meta(&ctx, &q2.id).unwrap();
    assert!(meta2.tags.is_empty());

    // 搜索：题干关键词 + 原题号 + 错题过滤
    let by_kw = practice_service::search_questions(&ctx, SearchQuery { keyword: Some("坏账准备".into()), ..Default::default() }).unwrap();
    assert_eq!(by_kw.len(), 1);
    assert_eq!(by_kw[0].id, q2.id);
    let by_no = practice_service::search_questions(&ctx, SearchQuery { display_no: Some("5".into()), ..Default::default() }).unwrap();
    assert_eq!(by_no.len(), 1);
    assert_eq!(by_no[0].id, q5.id);
    let only_wrong = practice_service::search_questions(&ctx, SearchQuery { wrong_only: Some(true), ..Default::default() }).unwrap();
    assert!(only_wrong.iter().all(|q| [q1.id.clone(), q3.id.clone(), q5.id.clone()].contains(&q.id)));
    assert_eq!(only_wrong.len(), 3);
    // 未确认题默认不进入搜索/练习池；includePending 可见
    let pending = ctx.with_db(|c| {
        let sort = question_repo::next_sort_index(c, &ch)?;
        question_repo::insert_question(
            c,
            &question_repo::NewQuestion {
                chapter_id: ch.clone(),
                display_no: "99".into(),
                kind: QuestionKind::SingleChoice,
                stem: "尚未确认的坏账准备题".into(),
                options: vec![
                    QuestionOption { key: "A".into(), text: "甲".into(), sort_index: 0 },
                    QuestionOption { key: "B".into(), text: "乙".into(), sort_index: 1 },
                    QuestionOption { key: "C".into(), text: "丙".into(), sort_index: 2 },
                    QuestionOption { key: "D".into(), text: "丁".into(), sort_index: 3 },
                ],
                correct_keys: vec!["A".into()],
                explanation: None,
                warnings: vec![],
                confidence: None,
                sort_index: sort,
                origin: "ai".into(),
                origin_job_id: None,
                sources: vec![SourceRef { source_id: src.clone(), role: SourceRole::Question, page_start: 2, page_end: 2, excerpt: None }],
            },
        )
    })
    .unwrap();
    let hidden = practice_service::search_questions(&ctx, SearchQuery { keyword: Some("坏账准备".into()), ..Default::default() }).unwrap();
    assert_eq!(hidden.len(), 1, "未确认题默认不可见");
    let shown = practice_service::search_questions(&ctx, SearchQuery { keyword: Some("坏账准备".into()), include_pending: Some(true), ..Default::default() }).unwrap();
    assert_eq!(shown.len(), 2);
    let _ = pending;

    // 统计
    let stats = practice_service::get_stats(&ctx).unwrap();
    assert_eq!(stats.confirmed_questions, 6);
    assert_eq!(stats.total_questions, 7);
    assert_eq!(stats.total_attempts, 6, "首练 4 次 + 错题重做 1 次 + 章节重练 1 次；重复/非法提交不计入");
    assert!(stats.wrong_active >= 3);
    let chapter_stat = stats.chapters.iter().find(|c| c.chapter_id == ch).unwrap();
    assert_eq!(chapter_stat.confirmed_count, 6);
    assert_eq!(chapter_stat.wrong_count, 3);
    assert!(chapter_stat.correct_rate.is_some());
    // 统计条目带四级目录定位，统计页据此分组/标注属于哪个学科、平台、科目
    assert_eq!(chapter_stat.discipline_name, "注册会计师");
    assert_eq!(chapter_stat.platform_name, "斯尔");
    assert_eq!(chapter_stat.subject_name, "会计");
    assert!(!chapter_stat.discipline_id.is_empty());
    assert!(!chapter_stat.platform_id.is_empty());
    assert!(!stats.top_wrong_chapters.is_empty());
    assert_eq!(stats.top_wrong_chapters[0].chapter_id, ch);
}

fn q4_id(qs: &[QuestionDto]) -> String {
    qs.iter().find(|q| q.display_no == "4").unwrap().id.clone()
}

#[tokio::test]
async fn random_pool_respects_target_count_and_empty_pool_errors() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("practice-random");
    let (ctx, ch, _src, _qs) = setup_confirmed_chapter(&root).await;
    let s = practice_service::start_practice(&ctx, PracticeFilter { chapter_id: Some(ch.clone()), ..Default::default() }, PracticeMode::Random, Some(3)).unwrap();
    assert_eq!(s.total_questions, 3);
    // 同参数再次 start → 复用进行中的会话（断点续刷）
    let again = practice_service::start_practice(&ctx, PracticeFilter { chapter_id: Some(ch.clone()), ..Default::default() }, PracticeMode::Random, Some(3)).unwrap();
    assert_eq!(again.id, s.id);

    // 空池（未确认/不存在的章节）
    let empty = practice_service::start_practice(&ctx, PracticeFilter { chapter_id: Some("no-such-chapter".into()), ..Default::default() }, PracticeMode::Practice, None).unwrap_err();
    assert_eq!(empty.code, "empty_pool");
    // 未选章节但限定不存在的资料
    let empty2 = practice_service::start_practice(&ctx, PracticeFilter { material_id: Some("nope".into()), ..Default::default() }, PracticeMode::Practice, None).unwrap_err();
    assert_eq!(empty2.code, "empty_pool");
}

#[tokio::test]
async fn resume_unfinished_practice_after_restart_and_unsupported_excluded() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("practice-resume");
    let (ctx, ch, src, _qs) = setup_confirmed_chapter(&root).await;
    // 插入一道已确认的主观题（unsupported）：不应进入练习池
    let unsupported = ctx.with_db(|c| {
        let sort = question_repo::next_sort_index(c, &ch)?;
        let q = question_repo::insert_question(
            c,
            &question_repo::NewQuestion {
                chapter_id: ch.clone(),
                display_no: "1".into(),
                kind: QuestionKind::Unsupported,
                stem: "计算分析题：……".into(),
                options: vec![],
                correct_keys: vec![],
                explanation: Some("答案略".into()),
                warnings: vec![WarningCode::UnsupportedQuestionType],
                confidence: None,
                sort_index: sort,
                origin: "ai".into(),
                origin_job_id: None,
                sources: vec![SourceRef { source_id: src.clone(), role: SourceRole::Question, page_start: 3, page_end: 3, excerpt: None }],
            },
        )?;
        question_repo::set_review_status(c, &q.id, ReviewStatus::Confirmed)?;
        Ok(q)
    })
    .unwrap();

    let filter = PracticeFilter { chapter_id: Some(ch.clone()), ..Default::default() };
    let s = practice_service::start_practice(&ctx, filter.clone(), PracticeMode::Practice, None).unwrap();
    assert_eq!(s.total_questions, 6, "主观题不进入练习池");
    let first = practice_service::get_next_question(&ctx, &s.id).unwrap().unwrap();
    practice_service::submit_answer(&ctx, &s.id, &first.id, &["A".into()], None, None).unwrap();
    drop(ctx);

    // 模拟重启
    let ctx2 = ctx_plain(&root);
    let resumed = practice_service::resume_practice(&ctx2, &s.id).unwrap();
    assert_eq!(resumed.status, SessionStatus::Active);
    assert_eq!((resumed.answered_count, resumed.total_questions), (1, 6));
    let second = practice_service::get_next_question(&ctx2, &s.id).unwrap().unwrap();
    assert_ne!(second.id, first.id);
    assert_ne!(second.kind, QuestionKind::Unsupported);
    // 重新 start 同参数 → 返回同一个进行中的会话
    let s_again = practice_service::start_practice(&ctx2, filter, PracticeMode::Practice, None).unwrap();
    assert_eq!(s_again.id, s.id);
    // 不属于会话的题不能提交
    let err = practice_service::submit_answer(&ctx2, &s.id, &unsupported.id, &["A".into()], None, None).unwrap_err();
    assert_eq!(err.code, "validation_error");
    // 放弃会话
    let abandoned = practice_service::abandon_practice(&ctx2, &s.id).unwrap();
    assert_eq!(abandoned.status, SessionStatus::Abandoned);
    let err = practice_service::submit_answer(&ctx2, &s.id, &second.id, &["A".into()], None, None).unwrap_err();
    assert_eq!(err.code, "conflict");
}

#[tokio::test]
async fn delete_practice_session_removes_session_and_attempts() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("practice-delete-session");
    let (ctx, ch, _src, _qs) = setup_confirmed_chapter(&root).await;
    let filter = PracticeFilter { chapter_id: Some(ch.clone()), ..Default::default() };
    let s = practice_service::start_practice(&ctx, filter, PracticeMode::Practice, None).unwrap();
    let q = practice_service::get_next_question(&ctx, &s.id).unwrap().unwrap();
    practice_service::submit_answer(&ctx, &s.id, &q.id, &["B".into()], None, None).unwrap();
    assert_eq!(practice_service::list_sessions(&ctx, None).unwrap().len(), 1);

    practice_service::delete_practice_session(&ctx, &s.id).unwrap();
    assert!(practice_service::list_sessions(&ctx, None).unwrap().is_empty());
    assert!(practice_service::resume_practice(&ctx, &s.id).is_err());
    let err = practice_service::delete_practice_session(&ctx, &s.id).unwrap_err();
    assert_eq!(err.code, "not_found");
    // 作答明细随会话一并删除（外键级联），题目本身不受影响
    let attempts = ctx.with_db(|c| practice_repo::list_attempts(c, &s.id)).unwrap();
    assert!(attempts.is_empty());
    let qs = ctx.with_db(|c| question_repo::list_questions_by_chapter(c, &ch)).unwrap();
    assert_eq!(qs.len(), 6);
}

#[test]
fn true_false_and_short_answer_kinds_practice_grade_and_edit() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("practice-tf-sa");
    let ctx = ctx_plain(&root);
    let (_mid, src, chapters) = setup_text_material(&ctx, &[("第一章 测试题型", 2, 3)]);
    let ch = chapters[0].id.clone();
    let insert = |display_no: &str, kind: QuestionKind, keys: &[&str], stem: &str, explanation: Option<&str>, sort_index: i64| {
        ctx.with_db(|c| {
            question_repo::insert_question(
                c,
                &question_repo::NewQuestion {
                    chapter_id: ch.clone(),
                    display_no: display_no.to_string(),
                    kind,
                    stem: stem.to_string(),
                    options: vec![],
                    correct_keys: keys.iter().map(|k| k.to_string()).collect(),
                    explanation: explanation.map(|s| s.to_string()),
                    warnings: vec![],
                    confidence: Some(1.0),
                    sort_index,
                    origin: "manual".into(),
                    origin_job_id: None,
                    sources: vec![SourceRef { source_id: src.id.clone(), role: SourceRole::Question, page_start: 2, page_end: 2, excerpt: None }],
                },
            )
        })
        .unwrap()
    };
    let tf = insert("1.1", QuestionKind::TrueFalse, &["T"], "企业应当以权责发生制为基础进行会计确认、计量和报告。", Some("该说法正确。"), 0);
    let sa = insert("1.2", QuestionKind::ShortAnswer, &[], "简述会计基本假设的内容。", Some("会计基本假设包括会计主体、持续经营、会计分期和货币计量。"), 1);
    assert_eq!(review_service::confirm_chapter(&ctx, &ch, true).unwrap(), 2);

    // 改题校验：判断题只接受单个 T / F；简答题不接受选项答案且参考答案不能为空
    assert!(review_service::update_question_answer(&ctx, &tf.id, vec!["A".into()], None).is_err());
    assert!(review_service::update_question_answer(&ctx, &tf.id, vec!["T".into(), "F".into()], None).is_err());
    let tf_updated = review_service::update_question_answer(&ctx, &tf.id, vec!["f".into()], Some("改为错误。".into())).unwrap();
    assert_eq!(tf_updated.correct_keys, vec!["F".to_string()]);
    assert_eq!(tf_updated.explanation.as_deref(), Some("改为错误。"));
    assert!(review_service::update_question_answer(&ctx, &sa.id, vec!["T".into()], Some("x".into())).is_err());
    assert!(review_service::update_question_answer(&ctx, &sa.id, vec![], Some("  ".into())).is_err());
    let sa_updated = review_service::update_question_answer(&ctx, &sa.id, vec![], Some("新的参考答案。".into())).unwrap();
    assert!(sa_updated.correct_keys.is_empty());
    assert_eq!(sa_updated.explanation.as_deref(), Some("新的参考答案。"));

    // 刷题：判断题自动判分（当前正确答案已改为 F）
    let filter = PracticeFilter { chapter_id: Some(ch.clone()), ..Default::default() };
    let session = practice_service::start_practice(&ctx, filter, PracticeMode::Practice, None).unwrap();
    assert_eq!(session.total_questions, 2);
    let q1 = practice_service::get_next_question(&ctx, &session.id).unwrap().unwrap();
    assert_eq!(q1.kind, QuestionKind::TrueFalse);
    // 选 T 判错（正确答案 F）；空/非法 key 拒绝
    assert!(practice_service::submit_answer(&ctx, &session.id, &q1.id, &[], None, None).is_err());
    assert!(practice_service::submit_answer(&ctx, &session.id, &q1.id, &["A".into()], None, None).is_err());
    let r1 = practice_service::submit_answer(&ctx, &session.id, &q1.id, &["T".into()], None, None).unwrap();
    assert!(!r1.is_correct);
    assert_eq!(r1.selected_keys, vec!["T".to_string()]);
    assert_eq!(r1.correct_keys, vec!["F".to_string()]);

    // 简答题：必须先自评；未自评拒绝，自评 true 记为正确并保存作答文本
    let q2 = practice_service::get_next_question(&ctx, &session.id).unwrap().unwrap();
    assert_eq!(q2.kind, QuestionKind::ShortAnswer);
    let err = practice_service::submit_answer(&ctx, &session.id, &q2.id, &[], None, Some("我的答案")).unwrap_err();
    assert_eq!(err.code, "validation_error");
    let r2 = practice_service::submit_answer(&ctx, &session.id, &q2.id, &[], Some(true), Some("会计主体、持续经营、会计分期、货币计量")).unwrap();
    assert!(r2.is_correct);
    assert!(r2.selected_keys.is_empty());
    assert_eq!(r2.user_answer.as_deref(), Some("会计主体、持续经营、会计分期、货币计量"));
    assert!(practice_service::get_next_question(&ctx, &session.id).unwrap().is_none());
}
