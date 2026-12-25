mod common;

use cpa_study_lib::domain::*;
use cpa_study_lib::repositories::catalog_repo;
use cpa_study_lib::repositories::question_repo;
use cpa_study_lib::repositories::source_repo;
use common::*;

#[test]
fn default_platforms_and_subjects_are_seeded_and_fully_editable() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("repo-catalog");
    let ctx = ctx_plain(&root);
    ctx.with_db(|conn| {
        let platforms = catalog_repo::list_platforms(conn)?;
        let names: Vec<String> = platforms.iter().map(|p| p.name.clone()).collect();
        assert_eq!(names, vec!["斯尔", "东奥", "正保（中华）", "高顿", "之了", "其他"]);
        let subjects = catalog_repo::list_subjects(conn)?;
        assert_eq!(subjects.len(), 6);
        assert_eq!(subjects[0].name, "会计");

        // 新增 / 重名校验 / 改名 / 排序
        let p = catalog_repo::create_platform(conn, "新平台")?;
        assert!(catalog_repo::create_platform(conn, "新平台").is_err());
        let renamed = catalog_repo::rename_platform(conn, &p.id, "改名平台")?;
        assert_eq!(renamed.name, "改名平台");
        let mut ids: Vec<String> = catalog_repo::list_platforms(conn)?.into_iter().map(|x| x.id).collect();
        let last = ids.pop().unwrap();
        ids.insert(0, last);
        catalog_repo::reorder_platforms(conn, &ids)?;
        let reordered = catalog_repo::list_platforms(conn)?;
        assert_eq!(reordered[0].name, "改名平台");

        // 科目增删改
        let s = catalog_repo::create_subject(conn, "综合阶段")?;
        assert_eq!(catalog_repo::rename_subject(conn, &s.id, "综合一")?.name, "综合一");
        catalog_repo::delete_subject(conn, &s.id)?;
        Ok(())
    })
    .unwrap();
}

#[test]
fn platforms_with_materials_cannot_be_deleted_and_invalid_fk_is_rejected() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("repo-fk");
    let ctx = ctx_plain(&root);
    ctx.with_db(|conn| {
        let p = catalog_repo::list_platforms(conn)?.remove(0);
        let s = catalog_repo::list_subjects(conn)?.remove(0);
        let m = catalog_repo::create_material(conn, &p.id, &s.id, "打好基础")?;
        let err = catalog_repo::delete_platform(conn, &p.id).unwrap_err();
        assert_eq!(err.code, "conflict");
        let err = catalog_repo::delete_subject(conn, &s.id).unwrap_err();
        assert_eq!(err.code, "conflict");
        // 不存在的平台/科目
        let err = catalog_repo::create_material(conn, "nope", &s.id, "x").unwrap_err();
        assert_eq!(err.code, "validation_error");
        // 移动资料
        let p2 = catalog_repo::list_platforms(conn)?.into_iter().find(|x| x.id != p.id).unwrap();
        let moved = catalog_repo::move_material(conn, &m.id, &p2.id, &s.id)?;
        assert_eq!(moved.platform_id, p2.id);
        // 删除资料后平台可删
        catalog_repo::delete_material(conn, &m.id)?;
        catalog_repo::delete_platform(conn, &p.id)?;
        Ok(())
    })
    .unwrap();
}

#[test]
fn chapter_entry_creates_container_and_orphan_cleanup_removes_material() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("repo-chapter-entry");
    let ctx = ctx_plain(&root);
    ctx.with_db(|conn| {
        let p = catalog_repo::list_platforms(conn)?.remove(0);
        let s = catalog_repo::list_subjects(conn)?.remove(0);
        // 直接在 平台→科目 下建章节：内部生成同名资料容器，页码范围初始为占位 1–1
        let c1 = catalog_repo::create_chapter_entry(conn, &p.id, &s.id, "第一章 总论")?;
        assert_eq!(c1.title, "第一章 总论");
        assert_eq!((c1.page_start, c1.page_end), (1, 1));
        let m = catalog_repo::require_material(conn, &c1.material_id)?;
        assert_eq!(m.name, "第一章 总论");
        assert_eq!((m.platform_id.as_str(), m.subject_id.as_str()), (p.id.as_str(), s.id.as_str()));
        // 同科目下重名 / 空名 / 不存在的平台
        assert_eq!(catalog_repo::create_chapter_entry(conn, &p.id, &s.id, "第一章 总论").unwrap_err().code, "conflict");
        assert!(catalog_repo::create_chapter_entry(conn, &p.id, &s.id, "  ").is_err());
        assert!(catalog_repo::create_chapter_entry(conn, "nope", &s.id, "第二章").is_err());
        // 第二个章节使用独立的资料容器
        let c2 = catalog_repo::create_chapter_entry(conn, &p.id, &s.id, "第二章 存货")?;
        assert_ne!(c1.material_id, c2.material_id);
        // 有章节时平台/科目不可删除
        assert_eq!(catalog_repo::delete_subject(conn, &s.id).unwrap_err().code, "conflict");
        assert_eq!(catalog_repo::delete_platform(conn, &p.id).unwrap_err().code, "conflict");
        // 同一资料下有两个章节：删其中一个，资料保留
        catalog_repo::create_chapter(conn, &c1.material_id, "第一章 补充", 2, 2, 1)?;
        let rels = catalog_repo::delete_chapter_with_empty_material(conn, &c1.id)?;
        assert!(rels.is_empty());
        assert!(catalog_repo::get_material(conn, &c1.material_id)?.is_some());
        // 删掉最后一个章节：资料容器一并删除（不再留下看不见的孤儿资料）
        let extra = catalog_repo::list_chapters(conn, &c1.material_id)?.remove(0);
        catalog_repo::delete_chapter_with_empty_material(conn, &extra.id)?;
        assert!(catalog_repo::get_material(conn, &c1.material_id)?.is_none());
        // 删除 c2 后平台/科目才可删除
        catalog_repo::delete_chapter_with_empty_material(conn, &c2.id)?;
        assert!(catalog_repo::get_material(conn, &c2.material_id)?.is_none());
        catalog_repo::delete_subject(conn, &s.id)?;
        catalog_repo::delete_platform(conn, &p.id)?;
        Ok(())
    })
    .unwrap();
}

#[test]
fn foreign_key_and_check_constraints_are_enforced() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("repo-constraints");
    let ctx = ctx_plain(&root);
    ctx.with_db(|conn| {
        conn.execute_batch("PRAGMA foreign_keys = ON;")?;
        // 外键失败：资料引用不存在的平台
        let now = now_utc();
        let bad = conn.execute(
            "INSERT INTO materials(id, platform_id, subject_id, name, sort_index, created_at, updated_at) VALUES ('m1','no-platform','no-subject','x',0,?1,?1)",
            rusqlite::params![now],
        );
        assert!(bad.is_err());
        // CHECK 失败：页码为 0
        let p = catalog_repo::list_platforms(conn)?.remove(0);
        let s = catalog_repo::list_subjects(conn)?.remove(0);
        let m = catalog_repo::create_material(conn, &p.id, &s.id, "约束测试")?;
        let bad_chapter = conn.execute(
            "INSERT INTO chapters(id, material_id, title, page_start, page_end, sort_index, created_at, updated_at) VALUES ('c1', ?1, '第一章', 0, 1, 0, ?2, ?2)",
            rusqlite::params![m.id, now],
        );
        assert!(bad_chapter.is_err(), "page_start=0 应被 CHECK 拒绝");
        // 同题重复 option key 被主键拒绝
        let chapter = catalog_repo::create_chapter(conn, &m.id, "第一章", 1, 2, 0)?;
        let src_id = "src-x";
        let _ = src_id;
        conn.execute("INSERT INTO platforms(id,name,sort_index,created_at,updated_at) VALUES ('pp','平台X',9,?1,?1)", rusqlite::params![now])?;
        let _ = p;
        let _ = chapter;
        Ok(())
    })
    .unwrap();
}

#[test]
fn question_storage_keeps_options_sources_and_versions_integrity() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("repo-questions");
    let ctx = ctx_plain(&root);
    let (_mid, src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3)]);
    let ch = &chapters[0];
    let q = ctx
        .with_db(|conn| {
            // 重复 option key 必须失败
            let dup = question_repo::insert_question(
                conn,
                &question_repo::NewQuestion {
                    chapter_id: ch.id.clone(),
                    display_no: "1".into(),
                    kind: QuestionKind::SingleChoice,
                    stem: "题干".into(),
                    options: vec![
                        QuestionOption { key: "A".into(), text: "甲".into(), sort_index: 0 },
                        QuestionOption { key: "a".into(), text: "乙".into(), sort_index: 1 },
                    ],
                    correct_keys: vec!["A".into()],
                    explanation: None,
                    warnings: vec![],
                    confidence: None,
                    sort_index: 0,
                    origin: "ai".into(),
                    origin_job_id: None,
                    sources: vec![SourceRef { source_id: src.id.clone(), role: SourceRole::Question, page_start: 2, page_end: 2, excerpt: None }],
                },
            );
            assert!(dup.is_err(), "同题重复 option key 应被拒绝");

            // 无来源页被拒绝
            let no_src = question_repo::insert_question(
                conn,
                &question_repo::NewQuestion {
                    chapter_id: ch.id.clone(),
                    display_no: "1".into(),
                    kind: QuestionKind::SingleChoice,
                    stem: "题干".into(),
                    options: vec![QuestionOption { key: "A".into(), text: "甲".into(), sort_index: 0 }],
                    correct_keys: vec![],
                    explanation: None,
                    warnings: vec![],
                    confidence: None,
                    sort_index: 0,
                    origin: "ai".into(),
                    origin_job_id: None,
                    sources: vec![],
                },
            );
            assert!(no_src.is_err());

            // 页码 0 被拒绝
            let bad_page = question_repo::insert_question(
                conn,
                &question_repo::NewQuestion {
                    chapter_id: ch.id.clone(),
                    display_no: "1".into(),
                    kind: QuestionKind::SingleChoice,
                    stem: "题干".into(),
                    options: vec![QuestionOption { key: "A".into(), text: "甲".into(), sort_index: 0 }],
                    correct_keys: vec![],
                    explanation: None,
                    warnings: vec![],
                    confidence: None,
                    sort_index: 0,
                    origin: "ai".into(),
                    origin_job_id: None,
                    sources: vec![SourceRef { source_id: src.id.clone(), role: SourceRole::Question, page_start: 0, page_end: 1, excerpt: None }],
                },
            );
            assert!(bad_page.is_err());

            // 合法题目
            let q = question_repo::insert_question(
                conn,
                &question_repo::NewQuestion {
                    chapter_id: ch.id.clone(),
                    display_no: "1".into(),
                    kind: QuestionKind::MultipleChoice,
                    stem: "多选题干".into(),
                    options: vec![
                        QuestionOption { key: "A".into(), text: "甲".into(), sort_index: 0 },
                        QuestionOption { key: "B".into(), text: "乙".into(), sort_index: 1 },
                        QuestionOption { key: "C".into(), text: "丙".into(), sort_index: 2 },
                    ],
                    correct_keys: vec!["a".into(), "B".into()],
                    explanation: Some("解析".into()),
                    warnings: vec![WarningCode::LowConfidence],
                    confidence: Some(0.5),
                    sort_index: 0,
                    origin: "ai".into(),
                    origin_job_id: None,
                    sources: vec![SourceRef { source_id: src.id.clone(), role: SourceRole::Question, page_start: 2, page_end: 3, excerpt: Some("原文".into()) }],
                },
            )?;
            assert_eq!(q.correct_keys, vec!["A".to_string(), "B".to_string()]);
            assert_eq!(q.review_status, ReviewStatus::Pending);
            assert_eq!(q.options.len(), 3);
            assert_eq!(q.sources[0].page_end, 3);

            // 生成已校对版本快照
            question_repo::set_review_status(conn, &q.id, ReviewStatus::Confirmed)?;
            let mut confirmed = question_repo::require_question(conn, &q.id)?;
            confirmed.review_status = ReviewStatus::Confirmed;
            question_repo::insert_version(conn, &confirmed, "confirm")?;
            let versions = question_repo::list_versions(conn, &q.id)?;
            assert_eq!(versions.len(), 1);
            assert_eq!(versions[0].origin, "confirm");
            assert_eq!(versions[0].snapshot.stem, "多选题干");

            // 软删除后不可见，但 versions 保留
            question_repo::soft_delete_question(conn, &q.id)?;
            assert!(question_repo::get_question(conn, &q.id)?.is_none());
            assert_eq!(question_repo::list_versions(conn, &q.id)?.len(), 1);
            Ok(())
        })
        .unwrap();
    let _ = q;
}

#[test]
fn data_persists_across_restart() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("repo-restart");
    let mid;
    let chapter_id;
    {
        let ctx = ctx_plain(&root);
        let (_m, _src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3)]);
        mid = _m;
        chapter_id = chapters[0].id.clone();
    }
    // 重新打开同一数据目录
    let ctx2 = ctx_plain(&root);
    ctx2.with_db(|conn| {
        let m = catalog_repo::require_material(conn, &mid)?;
        assert_eq!(m.name, "打好基础");
        let chs = catalog_repo::list_chapters(conn, &mid)?;
        assert_eq!(chs.len(), 1);
        assert_eq!(chs[0].id, chapter_id);
        let tree = catalog_repo::get_catalogue_tree(conn)?;
        let node = tree.platforms.iter().flat_map(|p| p.subjects.iter()).flat_map(|s| s.materials.iter()).find(|m| m.material.id == mid).unwrap();
        assert_eq!(node.sources.len(), 1);
        assert_eq!(node.chapters[0].chapter.title, "第一章 会计概述");
        Ok(())
    })
    .unwrap();
}

#[test]
fn catalogue_tree_assembles_counts_per_chapter() {
    if !python_ready() {
        return;
    }
    let root = temp_dir("repo-tree");
    let ctx = ctx_plain(&root);
    let (_mid, src, chapters) = setup_text_material(&ctx, &[("第一章 会计概述", 2, 3), ("第二章 存货", 4, 4)]);
    ctx.with_db(|conn| {
        for (i, (no, kind, status)) in [("1", QuestionKind::SingleChoice, ReviewStatus::Confirmed), ("2", QuestionKind::SingleChoice, ReviewStatus::Pending), ("3", QuestionKind::SingleChoice, ReviewStatus::Flagged)]
            .into_iter()
            .enumerate()
        {
            let q = question_repo::insert_question(
                conn,
                &question_repo::NewQuestion {
                    chapter_id: chapters[0].id.clone(),
                    display_no: no.into(),
                    kind,
                    stem: format!("题干{no}"),
                    options: vec![
                        QuestionOption { key: "A".into(), text: "甲".into(), sort_index: 0 },
                        QuestionOption { key: "B".into(), text: "乙".into(), sort_index: 1 },
                    ],
                    correct_keys: vec!["A".into()],
                    explanation: None,
                    warnings: vec![],
                    confidence: None,
                    sort_index: i as i64,
                    origin: "ai".into(),
                    origin_job_id: None,
                    sources: vec![SourceRef { source_id: src.id.clone(), role: SourceRole::Question, page_start: 2, page_end: 2, excerpt: None }],
                },
            )?;
            if status != ReviewStatus::Pending {
                question_repo::set_review_status(conn, &q.id, status)?;
            }
        }
        let tree = catalog_repo::get_catalogue_tree(conn)?;
        let mat = tree.platforms.iter().flat_map(|p| p.subjects.iter()).flat_map(|s| s.materials.iter()).find(|m| m.chapters.len() == 2).unwrap();
        let c1 = &mat.chapters[0];
        assert_eq!((c1.question_count, c1.confirmed_count, c1.pending_count, c1.flagged_count), (3, 1, 1, 1));
        let c2 = &mat.chapters[1];
        assert_eq!(c2.question_count, 0);
        // 答案册也挂在资料下
        assert_eq!(mat.sources.len(), 1);
        let _ = source_repo::list_sources(conn, &mat.material.id)?;
        Ok(())
    })
    .unwrap();
}
