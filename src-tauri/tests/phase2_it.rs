mod common;

use cpa_study_lib::domain::*;
use cpa_study_lib::error::AppResult;
use cpa_study_lib::services::{backup_service, inbox_service, practice_service, review_service};

fn seed_chapter(ctx: &cpa_study_lib::context::AppCtx) -> (String, String) {
    let now = now_utc();
    let (discipline_id, platform_id, subject_id, material_id, chapter_id) = (new_id(), new_id(), new_id(), new_id(), new_id());
    let source_id = new_id();
    ctx.with_db(|conn| -> AppResult<()> {
        conn.execute(
            "INSERT INTO disciplines(id,name,sort_index,created_at,updated_at) VALUES (?1,'测试学科',0,?2,?2)",
            rusqlite::params![discipline_id, now],
        )?;
        conn.execute(
            "INSERT INTO platforms(id,discipline_id,name,sort_index,created_at,updated_at) VALUES (?1,?2,'测试平台',0,?3,?3)",
            rusqlite::params![platform_id, discipline_id, now],
        )?;
        conn.execute(
            "INSERT INTO subjects(id,platform_id,name,sort_index,created_at,updated_at) VALUES (?1,?2,'测试科目',0,?3,?3)",
            rusqlite::params![subject_id, platform_id, now],
        )?;
        conn.execute(
            "INSERT INTO materials(id,platform_id,subject_id,name,sort_index,created_at,updated_at) VALUES (?1,?2,?3,'测试资料',0,?4,?4)",
            rusqlite::params![material_id, platform_id, subject_id, now],
        )?;
        conn.execute(
            "INSERT INTO chapters(id,material_id,title,page_start,page_end,sort_index,created_at,updated_at) VALUES (?1,?2,'第一章 测试',1,3,0,?3,?3)",
            rusqlite::params![chapter_id, material_id, now],
        )?;
        conn.execute(
            "INSERT INTO source_documents(id,material_id,role,file_name,stored_rel_path,sha256,byte_size,page_count,created_at,updated_at)
             VALUES (?1,?2,'question','q.pdf','sources/x/q.pdf','hash-q',10,3,?3,?3)",
            rusqlite::params![source_id, material_id, now],
        )?;
        let qs = [
            ("q-single", "1.1", "single_choice", "单选测试题", r#"["A"]"#, Some("单选解析")),
            ("q-calc", "1.2", "calculation", "计算分析测试题", "[]", Some("计算题参考答案：第一步……")),
            ("q-comp", "1.3", "comprehensive", "综合测试题", "[]", Some("综合题参考答案：……")),
        ];
        for (i, (id, no, kind, stem, keys, expl)) in qs.iter().enumerate() {
            conn.execute(
                "INSERT INTO questions(id,chapter_id,display_no,kind,stem,correct_keys_json,explanation,review_status,warnings_json,sort_index,revision,origin,created_at,updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,'confirmed','[]',?8,0,'direct',?9,?9)",
                rusqlite::params![id, chapter_id, no, kind, stem, keys, expl, i as i64, now],
            )?;
            conn.execute(
                "INSERT INTO question_sources(id,question_id,source_id,role,page_start,page_end,origin,created_at) VALUES (?1,?2,?3,'question',?4,?4,'direct',?5)",
                rusqlite::params![new_id(), id, source_id, (i + 1) as i64, now],
            )?;
        }
        conn.execute("INSERT INTO question_options(question_id,key,text,sort_index) VALUES ('q-single','A','甲',0)", [])?;
        conn.execute("INSERT INTO question_options(question_id,key,text,sort_index) VALUES ('q-single','B','乙',1)", [])?;
        conn.execute("INSERT INTO question_options(question_id,key,text,sort_index) VALUES ('q-single','C','丙',2)", [])?;
        conn.execute("INSERT INTO question_options(question_id,key,text,sort_index) VALUES ('q-single','D','丁',3)", [])?;
        Ok(())
    })
    .unwrap();
    (chapter_id, source_id)
}

#[test]
fn update_question_answer_validates_and_keeps_status() {
    let root = common::temp_dir("edit-answer");
    let ctx = common::ctx_plain(&root);
    let (chapter_id, _) = seed_chapter(&ctx);

    // 单选题改写答案 + 解析，状态保持 confirmed
    let updated = review_service::update_question_answer(&ctx, "q-single", vec!["B".into()], Some("新的单选解析".into())).unwrap();
    assert_eq!(updated.correct_keys, vec!["B".to_string()]);
    assert_eq!(updated.explanation.as_deref(), Some("新的单选解析"));
    assert_eq!(updated.review_status, ReviewStatus::Confirmed);
    assert_eq!(updated.revision, 1);

    // 单选两个答案/答案不在选项 → 校验失败
    assert!(review_service::update_question_answer(&ctx, "q-single", vec!["A".into(), "B".into()], None).is_err());
    assert!(review_service::update_question_answer(&ctx, "q-single", vec!["Z".into()], None).is_err());
    assert!(review_service::update_question_answer(&ctx, "q-single", vec![], None).is_err());

    // 计算分析题：直接编辑参考答案文本
    let calc = review_service::update_question_answer(&ctx, "q-calc", vec![], Some("改后的计算题参考答案".into())).unwrap();
    assert_eq!(calc.kind, QuestionKind::Calculation);
    assert!(calc.correct_keys.is_empty());
    assert_eq!(calc.explanation.as_deref(), Some("改后的计算题参考答案"));
    assert_eq!(calc.revision, 1);
    // 主观题不能清空参考答案，也不能传选项答案
    assert!(review_service::update_question_answer(&ctx, "q-calc", vec![], Some("   ".into())).is_err());
    assert!(review_service::update_question_answer(&ctx, "q-calc", vec!["A".into()], Some("x".into())).is_err());

    // 综合题同样可改
    let comp = review_service::update_question_answer(&ctx, "q-comp", vec![], Some("改后的综合题答案".into())).unwrap();
    assert_eq!(comp.kind, QuestionKind::Comprehensive);
    assert_eq!(comp.explanation.as_deref(), Some("改后的综合题答案"));

    // 已确认题目改答案后仍可被刷题池选中
    let session = practice_service::start_practice(&ctx, PracticeFilter { chapter_id: Some(chapter_id), include_pending: Some(false), ..Default::default() }, PracticeMode::Practice, None).unwrap();
    assert_eq!(session.total_questions, 3);
}

#[test]
fn subjective_practice_self_assessment_and_answer_sheet() {
    let root = common::temp_dir("subjective-practice");
    let ctx = common::ctx_plain(&root);
    let (chapter_id, _) = seed_chapter(&ctx);
    let filter = PracticeFilter { chapter_id: Some(chapter_id), include_pending: Some(false), ..Default::default() };
    let session = practice_service::start_practice(&ctx, filter, PracticeMode::Practice, None).unwrap();
    assert_eq!(session.total_questions, 3);

    // 初始答题卡：3 题均未答
    let sheet = practice_service::get_session_sheet(&ctx, &session.id).unwrap();
    assert_eq!(sheet.len(), 3);
    assert!(sheet.iter().all(|s| !s.answered && s.is_correct.is_none()));
    assert_eq!(sheet[0].kind, QuestionKind::SingleChoice);
    assert_eq!(sheet[1].kind, QuestionKind::Calculation);
    assert_eq!(sheet[2].kind, QuestionKind::Comprehensive);

    // 1) 单选题答对
    let q1 = practice_service::get_next_question(&ctx, &session.id).unwrap().unwrap();
    assert_eq!(q1.id, "q-single");
    let r1 = practice_service::submit_answer(&ctx, &session.id, &q1.id, &["A".into()], None, None).unwrap();
    assert!(r1.is_correct);

    // 2) 计算分析题：不传自评 → 校验错误
    let q2 = practice_service::get_next_question(&ctx, &session.id).unwrap().unwrap();
    assert_eq!(q2.id, "q-calc");
    assert!(q2.options.is_empty());
    let err = practice_service::submit_answer(&ctx, &session.id, &q2.id, &[], None, Some("草稿")).unwrap_err();
    assert_eq!(err.code, "validation_error");
    // 自评做错 + 保存手写答案 → 自动进错题集
    let r2 = practice_service::submit_answer(&ctx, &session.id, &q2.id, &[], Some(false), Some("  我的计算过程  ")).unwrap();
    assert!(!r2.is_correct);
    assert_eq!(r2.wrong_status, WrongStatus::Active);
    assert_eq!(r2.wrong_count, 1);
    assert_eq!(r2.user_answer.as_deref(), Some("我的计算过程"));
    assert_eq!(r2.explanation.as_deref(), Some("计算题参考答案：第一步……"));
    // 重复提交幂等，不重复记错
    let dup = practice_service::submit_answer(&ctx, &session.id, &q2.id, &[], Some(true), None).unwrap();
    assert!(dup.duplicate);
    assert!(!dup.is_correct);
    let meta = practice_service::get_question_meta(&ctx, &q2.id).unwrap();
    assert_eq!(meta.wrong_count, 1);

    // 3) 综合题：自评做对，清空草稿则 user_answer 为 None
    let q3 = practice_service::get_next_question(&ctx, &session.id).unwrap().unwrap();
    assert_eq!(q3.id, "q-comp");
    let r3 = practice_service::submit_answer(&ctx, &session.id, &q3.id, &[], Some(true), Some("   ")).unwrap();
    assert!(r3.is_correct);
    assert!(r3.user_answer.is_none());
    assert_eq!(r3.wrong_status, WrongStatus::None);

    // 会话已完成
    let done = practice_service::resume_practice(&ctx, &session.id).unwrap();
    assert_eq!(done.status, SessionStatus::Completed);
    assert_eq!((done.answered_count, done.correct_count, done.total_questions), (3, 2, 3));
    assert!(practice_service::get_next_question(&ctx, &session.id).unwrap().is_none());

    // 答题卡：可按顺序回看每题作答状态与摘要
    let sheet = practice_service::get_session_sheet(&ctx, &session.id).unwrap();
    assert_eq!(sheet.len(), 3);
    assert!(sheet.iter().all(|s| s.answered));
    assert_eq!(sheet[0].is_correct, Some(true));
    assert_eq!(sheet[0].selected_keys, vec!["A".to_string()]);
    assert_eq!(sheet[1].is_correct, Some(false));
    assert_eq!(sheet[1].user_answer.as_deref(), Some("我的计算过程"));
    assert_eq!(sheet[2].is_correct, Some(true));
    assert!(sheet[2].user_answer.is_none());
    let attempts = practice_service::list_session_attempts(&ctx, &session.id).unwrap();
    assert_eq!(attempts.len(), 3);
    assert_eq!(attempts[1].kind, QuestionKind::Calculation);
    assert_eq!(attempts[1].user_answer.as_deref(), Some("我的计算过程"));
    assert!(attempts[0].user_answer.is_none());
}

#[test]
fn inbox_upload_copies_files_lists_and_deletes_cleanly() {
    let root = common::temp_dir("inbox");
    let ctx = common::ctx_plain(&root);
    let (chapter_id, _) = seed_chapter(&ctx);
    let src_dir = root.join("src");
    std::fs::create_dir_all(&src_dir).unwrap();
    let q_pdf = src_dir.join("题目.pdf");
    let a_pdf = src_dir.join("答案.pdf");
    std::fs::write(&q_pdf, b"%PDF-1.4 question dummy").unwrap();
    std::fs::write(&a_pdf, b"%PDF-1.4 answer dummy").unwrap();

    // 非 PDF / Word 被拒绝
    let txt = src_dir.join("note.txt");
    std::fs::write(&txt, b"hello").unwrap();
    let err = inbox_service::submit_inbox_upload(&ctx, &chapter_id, txt.to_str().unwrap(), None, None).unwrap_err();
    assert_eq!(err.code, "unsupported_file");
    // Word 文档（.docx / .doc）也支持上传到收件箱（等待助手解析时转成 PDF）
    let q_docx = src_dir.join("题目.docx");
    std::fs::write(&q_docx, b"PK dummy docx").unwrap();
    let docx_dto = inbox_service::submit_inbox_upload(&ctx, &chapter_id, q_docx.to_str().unwrap(), None, None).unwrap();
    assert_eq!(docx_dto.question_file_name, "题目.docx");
    assert_eq!(docx_dto.status, "pending");
    assert!(ctx.data_root().join(&docx_dto.question_stored_path).exists());
    inbox_service::delete_inbox_upload(&ctx, &docx_dto.id).unwrap();
    // 不存在的章节被拒绝
    assert!(inbox_service::submit_inbox_upload(&ctx, "no-such", q_pdf.to_str().unwrap(), None, None).is_err());

    let dto = inbox_service::submit_inbox_upload(
        &ctx,
        &chapter_id,
        q_pdf.to_str().unwrap(),
        Some(a_pdf.to_str().unwrap()),
        Some("请解析到第一章"),
    )
    .unwrap();
    assert_eq!(dto.status, "pending");
    assert_eq!(dto.chapter_id, chapter_id);
    assert_eq!(dto.platform_name, "测试平台");
    assert_eq!(dto.subject_name, "测试科目");
    assert_eq!(dto.chapter_title, "第一章 测试");
    assert_eq!(dto.question_file_name, "题目.pdf");
    assert_eq!(dto.answer_file_name.as_deref(), Some("答案.pdf"));
    assert!(dto.question_byte_size > 0 && dto.answer_byte_size.unwrap() > 0);
    let q_stored = ctx.data_root().join(&dto.question_stored_path);
    let a_stored = ctx.data_root().join(dto.answer_stored_path.as_ref().unwrap());
    assert!(q_stored.exists() && a_stored.exists());
    assert_eq!(std::fs::read(&q_stored).unwrap(), b"%PDF-1.4 question dummy");

    let listed = inbox_service::list_inbox_uploads(&ctx, Some(&chapter_id)).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, dto.id);
    assert!(inbox_service::list_inbox_uploads(&ctx, Some("other-chapter")).unwrap().is_empty());
    assert_eq!(inbox_service::list_inbox_uploads(&ctx, None).unwrap().len(), 1);

    // 备份包含收件箱文件
    let backup = backup_service::create_backup(&ctx, "manual").unwrap();
    let file = std::fs::File::open(&backup.path).unwrap();
    let mut zip = zip::ZipArchive::new(file).unwrap();
    let names: Vec<String> = (0..zip.len()).map(|i| zip.by_index(i).unwrap().name().to_string()).collect();
    assert!(names.iter().any(|n| n.starts_with("inbox/") && n.ends_with("题目.pdf")), "backup should include inbox files: {names:?}");
    assert!(names.iter().any(|n| n.starts_with("inbox/") && n.ends_with("答案.pdf")));

    // 删除记录同时清理收件箱文件
    inbox_service::delete_inbox_upload(&ctx, &dto.id).unwrap();
    assert!(!q_stored.exists() && !a_stored.exists());
    assert!(inbox_service::list_inbox_uploads(&ctx, Some(&chapter_id)).unwrap().is_empty());
    assert!(inbox_service::delete_inbox_upload(&ctx, &dto.id).is_err());
}
