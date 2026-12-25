//! 校对台服务：草稿保存、确认、标疑、批量确认、合并、删除、手工补配对、重解析候选选用与疑题规则重算。

use std::collections::HashMap;

use rusqlite::Connection;

use crate::context::AppCtx;
use crate::domain::*;
use crate::error::{AppError, AppResult};
use crate::repositories::{catalog_repo, question_repo, source_repo};

fn normalize_display_no(s: &str) -> String {
    s.trim().to_uppercase()
}

/// 提取题号中的数字部分（用于跳号检测）
fn numeric_part(display_no: &str) -> Option<i64> {
    let digits: String = display_no.chars().skip_while(|c| !c.is_ascii_digit()).take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        None
    } else {
        digits.parse::<i64>().ok()
    }
}

/// 重算章节内所有题目的 warnings（内容派生 ∪ 粘性保留 ∪ 规则：重号/跳号/低置信度），并写库。
/// 可在已开启的事务连接上调用。
pub fn recompute_chapter_warnings(conn: &Connection, chapter_id: &str) -> AppResult<()> {
    let questions = question_repo::list_questions_by_chapter(conn, chapter_id)?;
    if questions.is_empty() {
        return Ok(());
    }
    let mut rule_warnings: Vec<Vec<WarningCode>> = vec![Vec::new(); questions.len()];

    // 1) 重号：同题型内题号重复
    let mut by_kind_no: HashMap<(QuestionKind, String), Vec<usize>> = HashMap::new();
    for (i, q) in questions.iter().enumerate() {
        if q.kind == QuestionKind::Unsupported {
            continue;
        }
        by_kind_no.entry((q.kind, normalize_display_no(&q.display_no))).or_default().push(i);
    }
    for ((_, _), idxs) in &by_kind_no {
        if idxs.len() > 1 {
            for i in idxs {
                if !rule_warnings[*i].contains(&WarningCode::DuplicateNumber) {
                    rule_warnings[*i].push(WarningCode::DuplicateNumber);
                }
            }
        }
    }

    // 2) 跳号：同题型按顺序阅读，题号递增时出现空洞 → number_gap（题号回落视为新的一节，不报）
    for kind in [QuestionKind::SingleChoice, QuestionKind::MultipleChoice] {
        let mut prev: Option<i64> = None;
        for (i, q) in questions.iter().enumerate() {
            if q.kind != kind {
                continue;
            }
            let Some(num) = numeric_part(&q.display_no) else { continue };
            if let Some(p) = prev {
                if num > p + 1 {
                    if !rule_warnings[i].contains(&WarningCode::NumberGap) {
                        rule_warnings[i].push(WarningCode::NumberGap);
                    }
                }
            }
            prev = Some(num);
        }
    }

    // 3) 逐题合成并写回（仅在变化时更新，不改 updated_at）
    for (i, q) in questions.iter().enumerate() {
        let derived = derive_content_warnings(q);
        let combined = combine_warnings(&q.warnings, &derived, &rule_warnings[i]);
        if combined != q.warnings {
            question_repo::set_warnings(conn, &q.id, &combined)?;
        }
    }
    Ok(())
}

pub fn get_question(ctx: &AppCtx, question_id: &str) -> AppResult<QuestionDto> {
    ctx.with_db(|conn| question_repo::require_question(conn, question_id))
}

/// 改题模块：针对单道题编辑答案与解析。
/// - 单选题：必须且只能选 1 个选项；多选题：至少 2 个选项，且都在题目选项内。
/// - 计算分析题/综合题：没有选项答案，直接编辑「参考答案 / 解析」文本（不能为空）。
/// - 保持题目当前状态（已确认题仍可直接刷题），只提升 revision。
pub fn update_question_answer(
    ctx: &AppCtx,
    question_id: &str,
    correct_keys: Vec<String>,
    explanation: Option<String>,
) -> AppResult<QuestionDto> {
    ctx.with_db(|conn| {
        let q = question_repo::require_question(conn, question_id)?;
        let keys = normalize_keys(&correct_keys);
        let expl = explanation.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        if q.kind.is_choice() {
            let option_keys: Vec<String> = q.options.iter().map(|o| o.key.trim().to_uppercase()).collect();
            if keys.is_empty() {
                return Err(AppError::validation("请至少选择 1 个正确答案"));
            }
            for k in &keys {
                if !option_keys.contains(k) {
                    return Err(AppError::validation(format!("答案 {k} 不在该题选项中")));
                }
            }
            match q.kind {
                QuestionKind::SingleChoice if keys.len() != 1 => {
                    return Err(AppError::validation("单选题只能有 1 个正确答案"));
                }
                QuestionKind::MultipleChoice if keys.len() < 2 => {
                    return Err(AppError::validation("多选题至少需要 2 个正确答案"));
                }
                _ => {}
            }
        } else if q.kind.is_true_false() {
            if keys.len() != 1 || !matches!(keys[0].as_str(), "T" | "F") {
                return Err(AppError::validation("判断题答案只能是「正确」或「错误」"));
            }
        } else if q.kind.is_subjective() {
            if !keys.is_empty() {
                return Err(AppError::validation("主观题没有选项答案，请直接编辑参考答案与解析"));
            }
            if expl.is_none() {
                return Err(AppError::validation("参考答案/解析不能为空"));
            }
        } else {
            return Err(AppError::validation("该题类型不支持编辑答案"));
        }
        question_repo::update_answer_and_explanation(conn, question_id, &keys, expl.as_deref())?;
        recompute_chapter_warnings(conn, &q.chapter_id)?;
        question_repo::require_question(conn, question_id)
    })
}

pub fn list_review_questions(ctx: &AppCtx, chapter_id: &str, filter: Option<ReviewFilter>) -> AppResult<Vec<QuestionDto>> {
    let kind = match filter {
        None => ReviewFilterKind::All,
        Some(f) => f.to_kind()?,
    };
    ctx.with_db(|conn| {
        let _ = catalog_repo::require_chapter(conn, chapter_id)?;
        let all = question_repo::list_questions_by_chapter(conn, chapter_id)?;
        let filtered: Vec<QuestionDto> = all
            .into_iter()
            .filter(|q| match &kind {
                ReviewFilterKind::All => true,
                ReviewFilterKind::Warnings => !q.warnings.is_empty(),
                ReviewFilterKind::Pending => q.review_status == ReviewStatus::Pending,
                ReviewFilterKind::Confirmed => q.review_status == ReviewStatus::Confirmed,
                ReviewFilterKind::Flagged => q.review_status == ReviewStatus::Flagged,
                ReviewFilterKind::WithWarning(w) => q.warnings.contains(w),
            })
            .collect();
        Ok(filtered)
    })
}

fn normalize_patch_options(options: &[QuestionOption]) -> Vec<QuestionOption> {
    options
        .iter()
        .enumerate()
        .map(|(i, o)| QuestionOption { key: o.key.trim().to_uppercase(), text: o.text.trim().to_string(), sort_index: i as i64 })
        .collect()
}

fn apply_patch_fields(q: &QuestionDto, patch: &QuestionPatch) -> (String, QuestionKind, String, Vec<QuestionOption>, Vec<String>, Option<String>) {
    let display_no = patch.display_no.clone().unwrap_or_else(|| q.display_no.clone()).trim().to_string();
    let kind = patch.kind.unwrap_or(q.kind);
    let stem = patch.stem.clone().unwrap_or_else(|| q.stem.clone()).trim().to_string();
    let options = match &patch.options {
        Some(o) => normalize_patch_options(o),
        None => q.options.clone(),
    };
    let correct_keys = normalize_keys(patch.correct_keys.as_deref().unwrap_or(&q.correct_keys));
    let explanation = match &patch.explanation {
        None => q.explanation.clone(),
        Some(s) if s.trim().is_empty() => None,
        Some(s) => Some(s.trim().to_string()),
    };
    (display_no, kind, stem, options, correct_keys, explanation)
}

pub fn save_question_draft(ctx: &AppCtx, question_id: &str, patch: QuestionPatch) -> AppResult<QuestionDto> {
    ctx.with_db(|conn| {
        let tx = conn.unchecked_transaction()?;
        let q = question_repo::require_question(&tx, question_id)?;
        let (display_no, kind, stem, options, correct_keys, explanation) = apply_patch_fields(&q, &patch);
        validate_question_for_save(&display_no, &stem, &options, kind, q.sources.len())?;
        if kind == QuestionKind::SingleChoice && correct_keys.len() > 1 {
            return Err(AppError::validation("单选题只能有一个正确答案，如有多个正确项请改为多选题"));
        }
        let was_confirmed = q.review_status == ReviewStatus::Confirmed;
        if was_confirmed {
            // 保留已校对快照，编辑后需要重新确认
            question_repo::insert_version(&tx, &q, "confirmed_before_edit")?;
        }
        question_repo::update_question_content(&tx, question_id, &display_no, kind, &stem, &options, &correct_keys, explanation.as_deref())?;
        if was_confirmed {
            question_repo::set_review_status(&tx, question_id, ReviewStatus::Pending)?;
        }
        recompute_chapter_warnings(&tx, &q.chapter_id)?;
        let updated = question_repo::require_question(&tx, question_id)?;
        tx.commit()?;
        Ok(updated)
    })
}

pub fn confirm_question(ctx: &AppCtx, question_id: &str) -> AppResult<QuestionDto> {
    ctx.with_db(|conn| {
        let tx = conn.unchecked_transaction()?;
        let q = question_repo::require_question(&tx, question_id)?;
        question_repo::set_review_status(&tx, question_id, ReviewStatus::Confirmed)?;
        let mut updated = question_repo::require_question(&tx, question_id)?;
        updated.review_status = ReviewStatus::Confirmed;
        question_repo::insert_version(&tx, &updated, "confirm")?;
        recompute_chapter_warnings(&tx, &q.chapter_id)?;
        let final_q = question_repo::require_question(&tx, question_id)?;
        tx.commit()?;
        Ok(final_q)
    })
}

pub fn flag_question(ctx: &AppCtx, question_id: &str) -> AppResult<QuestionDto> {
    ctx.with_db(|conn| {
        let tx = conn.unchecked_transaction()?;
        let q = question_repo::require_question(&tx, question_id)?;
        question_repo::set_review_status(&tx, question_id, ReviewStatus::Flagged)?;
        recompute_chapter_warnings(&tx, &q.chapter_id)?;
        let updated = question_repo::require_question(&tx, question_id)?;
        tx.commit()?;
        Ok(updated)
    })
}

/// 批量确认 pending 题。only_warning_free = true 时跳过有 warning 的题；
/// false 表示用户已显式二次确认放行含 warning 的题（flagged 题始终保留，不被批量确认）。
pub fn confirm_chapter(ctx: &AppCtx, chapter_id: &str, only_warning_free: bool) -> AppResult<i64> {
    ctx.with_db(|conn| {
        let tx = conn.unchecked_transaction()?;
        let _ = catalog_repo::require_chapter(&tx, chapter_id)?;
        recompute_chapter_warnings(&tx, chapter_id)?;
        let qs = question_repo::list_questions_by_chapter(&tx, chapter_id)?;
        let mut count = 0i64;
        for q in qs {
            if q.review_status != ReviewStatus::Pending {
                continue;
            }
            if only_warning_free && !q.warnings.is_empty() {
                continue;
            }
            question_repo::set_review_status(&tx, &q.id, ReviewStatus::Confirmed)?;
            let mut snap = q.clone();
            snap.review_status = ReviewStatus::Confirmed;
            question_repo::insert_version(&tx, &snap, "confirm_batch")?;
            count += 1;
        }
        tx.commit()?;
        Ok(count)
    })
}

pub fn merge_questions(ctx: &AppCtx, source_ids: &[String], target_patch: MergePatch) -> AppResult<QuestionDto> {
    if source_ids.is_empty() {
        return Err(AppError::validation("请选择要合并的题目"));
    }
    ctx.with_db(|conn| {
        let tx = conn.unchecked_transaction()?;
        let mut qs = Vec::new();
        for id in source_ids {
            qs.push(question_repo::require_question(&tx, id)?);
        }
        let target = &qs[0];
        let chapter_id = target_patch.chapter_id.clone().unwrap_or_else(|| target.chapter_id.clone());
        for q in &qs {
            if q.chapter_id != chapter_id {
                return Err(AppError::validation("只能合并同一章节内的题目"));
            }
        }
        // 合并默认值
        let mut stems: Vec<String> = Vec::new();
        let mut options: Vec<QuestionOption> = Vec::new();
        let mut correct: Vec<String> = Vec::new();
        let mut explanations: Vec<String> = Vec::new();
        let mut sources: Vec<SourceRef> = Vec::new();
        let mut any_choice = false;
        for q in &qs {
            let s = q.stem.trim().to_string();
            if !s.is_empty() && !stems.contains(&s) {
                stems.push(s);
            }
            for o in &q.options {
                if !options.iter().any(|x| x.key.eq_ignore_ascii_case(&o.key)) {
                    options.push(QuestionOption { key: o.key.to_uppercase(), text: o.text.clone(), sort_index: options.len() as i64 });
                }
            }
            for k in normalize_keys(&q.correct_keys) {
                if !correct.contains(&k) {
                    correct.push(k);
                }
            }
            if let Some(e) = &q.explanation {
                let t = e.trim().to_string();
                if !t.is_empty() && !explanations.contains(&t) {
                    explanations.push(t);
                }
            }
            for s in &q.sources {
                if !sources.iter().any(|x| x.source_id == s.source_id && x.role == s.role && x.page_start == s.page_start && x.page_end == s.page_end) {
                    sources.push(s.clone());
                }
            }
            if q.kind != QuestionKind::Unsupported {
                any_choice = true;
            }
        }
        let merged_kind = if correct.len() > 1 {
            QuestionKind::MultipleChoice
        } else if any_choice {
            if qs.iter().any(|q| q.kind == QuestionKind::MultipleChoice) {
                QuestionKind::MultipleChoice
            } else {
                QuestionKind::SingleChoice
            }
        } else {
            QuestionKind::Unsupported
        };
        let merged = QuestionDto {
            id: target.id.clone(),
            chapter_id: chapter_id.clone(),
            display_no: target.display_no.clone(),
            kind: merged_kind,
            stem: stems.join("\n"),
            options,
            correct_keys: correct,
            explanation: if explanations.is_empty() { None } else { Some(explanations.join("\n\n")) },
            review_status: ReviewStatus::Pending,
            warnings: target.warnings.clone(),
            confidence: target.confidence,
            sources: sources.clone(),
            revision: target.revision,
            updated_at: target.updated_at.clone(),
        };
        let (display_no, kind, stem, options, correct_keys, explanation) = apply_patch_fields(&merged, &target_patch.question);
        validate_question_for_save(&display_no, &stem, &options, kind, qs.len())?;
        if kind == QuestionKind::SingleChoice && correct_keys.len() > 1 {
            return Err(AppError::validation("单选题只能有一个正确答案，多个正确答案请选择多选题"));
        }
        let final_sources = match &target_patch.sources {
            Some(s) if !s.is_empty() => s.clone(),
            _ => sources,
        };
        question_repo::insert_version(&tx, target, "merge_before")?;
        question_repo::update_question_content(&tx, &target.id, &display_no, kind, &stem, &options, &correct_keys, explanation.as_deref())?;
        question_repo::replace_sources(&tx, &target.id, &final_sources, "merged")?;
        for q in qs.iter().skip(1) {
            question_repo::soft_delete_question(&tx, &q.id)?;
        }
        question_repo::set_review_status(&tx, &target.id, ReviewStatus::Pending)?;
        recompute_chapter_warnings(&tx, &chapter_id)?;
        let updated = question_repo::require_question(&tx, &target.id)?;
        tx.commit()?;
        Ok(updated)
    })
}

pub fn delete_question(ctx: &AppCtx, question_id: &str) -> AppResult<()> {
    ctx.with_db(|conn| {
        let tx = conn.unchecked_transaction()?;
        let q = question_repo::require_question(&tx, question_id)?;
        question_repo::soft_delete_question(&tx, question_id)?;
        recompute_chapter_warnings(&tx, &q.chapter_id)?;
        tx.commit()?;
        Ok(())
    })
}

pub fn get_question_sources(ctx: &AppCtx, question_id: &str) -> AppResult<Vec<SourceRef>> {
    ctx.with_db(|conn| {
        let _ = question_repo::require_question(conn, question_id)?;
        question_repo::list_sources(conn, question_id)
    })
}

/// 手工补答案配对：把某道题关联到指定 PDF 页，并可同时写入答案与解析。
#[allow(clippy::too_many_arguments)]
pub fn manual_pair_answer(
    ctx: &AppCtx,
    question_id: &str,
    source_id: &str,
    page_start: i64,
    page_end: i64,
    excerpt: Option<String>,
    correct_keys: Option<Vec<String>>,
    explanation: Option<String>,
) -> AppResult<QuestionDto> {
    if page_start < 1 || page_end < page_start {
        return Err(AppError::validation("页码无效（从 1 开始且结束页不小于起始页）"));
    }
    ctx.with_db(|conn| {
        let tx = conn.unchecked_transaction()?;
        let q = question_repo::require_question(&tx, question_id)?;
        let chapter = catalog_repo::require_chapter(&tx, &q.chapter_id)?;
        let source = source_repo::require_source(&tx, source_id)?;
        if source.material_id != chapter.material_id {
            return Err(AppError::validation("只能关联同一资料下的 PDF 文件"));
        }
        if source.page_count > 0 && page_end > source.page_count {
            return Err(AppError::validation(format!("页码超出该 PDF 的总页数（{} 页）", source.page_count)));
        }
        let keys = correct_keys.map(|k| normalize_keys(&k)).unwrap_or_else(|| q.correct_keys.clone());
        let expl = match explanation {
            Some(e) if !e.trim().is_empty() => Some(e.trim().to_string()),
            _ => q.explanation.clone(),
        };
        let new_source = SourceRef {
            source_id: source_id.to_string(),
            role: SourceRole::Answer,
            page_start,
            page_end,
            excerpt: excerpt.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        };
        question_repo::delete_sources_by_role(&tx, question_id, SourceRole::Answer)?;
        question_repo::insert_source_row(&tx, question_id, &new_source, "manual_pair")?;
        // 解除此前的未配对/冲突警告
        let cleaned: Vec<WarningCode> = q.warnings.iter().copied().filter(|w| !matches!(w, WarningCode::AnswerUnmatched | WarningCode::AnswerConflict)).collect();
        question_repo::set_warnings(&tx, question_id, &cleaned)?;
        question_repo::set_explanation_and_keys(&tx, question_id, &keys, expl.as_deref())?;
        recompute_chapter_warnings(&tx, &q.chapter_id)?;
        let updated = question_repo::require_question(&tx, question_id)?;
        tx.commit()?;
        Ok(updated)
    })
}

pub fn list_versions(ctx: &AppCtx, question_id: &str) -> AppResult<Vec<QuestionVersionDto>> {
    ctx.with_db(|conn| {
        let _ = question_repo::require_question(conn, question_id)?;
        question_repo::list_versions(conn, question_id)
    })
}

pub fn list_candidates(ctx: &AppCtx, question_id: &str) -> AppResult<Vec<QuestionCandidateDto>> {
    ctx.with_db(|conn| {
        let _ = question_repo::require_question(conn, question_id)?;
        let mut list = question_repo::list_candidates(conn, question_id)?;
        list.retain(|c| c.status == "pending");
        Ok(list)
    })
}

/// 选用重解析候选版本，或回滚到历史快照。
pub fn adopt_candidate_or_version(ctx: &AppCtx, question_id: &str, version_id: &str) -> AppResult<QuestionDto> {
    ctx.with_db(|conn| {
        let tx = conn.unchecked_transaction()?;
        let q = question_repo::require_question(&tx, question_id)?;
        if let Some(cand) = question_repo::get_candidate(&tx, version_id)? {
            if cand.question_id != question_id {
                return Err(AppError::validation("候选版本不属于该题目"));
            }
            if cand.status != "pending" {
                return Err(AppError::conflict("该候选版本已被处理"));
            }
            question_repo::insert_version(&tx, &q, "before_adopt_candidate")?;
            validate_question_for_save(&cand.display_no, &cand.stem, &cand.options, cand.kind, cand.sources.len())?;
            question_repo::update_question_content(&tx, question_id, &cand.display_no, cand.kind, &cand.stem, &cand.options, &cand.correct_keys, cand.explanation.as_deref())?;
            question_repo::replace_sources(&tx, question_id, &cand.sources, "adopted")?;
            question_repo::set_confidence(&tx, question_id, cand.confidence)?;
            question_repo::set_warnings(&tx, question_id, &cand.warnings)?;
            question_repo::set_review_status(&tx, question_id, ReviewStatus::Pending)?;
            question_repo::set_candidate_status(&tx, version_id, "adopted")?;
            conn_discard_other_candidates(&tx, question_id, version_id)?;
            recompute_chapter_warnings(&tx, &q.chapter_id)?;
            let updated = question_repo::require_question(&tx, question_id)?;
            tx.commit()?;
            return Ok(updated);
        }
        // 回滚到历史版本快照
        let versions = question_repo::list_versions(&tx, question_id)?;
        let ver = versions.into_iter().find(|v| v.id == version_id).ok_or_else(|| AppError::not_found("候选版本或历史版本"))?;
        let snap = ver.snapshot;
        question_repo::insert_version(&tx, &q, "before_rollback")?;
        validate_question_for_save(&snap.display_no, &snap.stem, &snap.options, snap.kind, snap.sources.len().max(1))?;
        question_repo::update_question_content(&tx, question_id, &snap.display_no, snap.kind, &snap.stem, &snap.options, &snap.correct_keys, snap.explanation.as_deref())?;
        if !snap.sources.is_empty() {
            question_repo::replace_sources(&tx, question_id, &snap.sources, "rollback")?;
        }
        question_repo::set_confidence(&tx, question_id, snap.confidence)?;
        question_repo::set_warnings(&tx, question_id, &snap.warnings)?;
        question_repo::set_review_status(&tx, question_id, snap.review_status)?;
        recompute_chapter_warnings(&tx, &q.chapter_id)?;
        let updated = question_repo::require_question(&tx, question_id)?;
        tx.commit()?;
        Ok(updated)
    })
}

fn conn_discard_other_candidates(conn: &Connection, question_id: &str, keep_id: &str) -> AppResult<()> {
    conn.execute(
        "UPDATE question_candidates SET status = 'discarded' WHERE question_id = ?1 AND id != ?2 AND status = 'pending'",
        rusqlite::params![question_id, keep_id],
    )?;
    Ok(())
}
