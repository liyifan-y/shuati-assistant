//! 练习：开练/取下一题/提交判分（幂等）/断点续刷/错题/标记/搜索/统计。

use std::collections::HashSet;

use crate::context::AppCtx;
use crate::domain::*;
use crate::error::{AppError, AppResult};
use crate::repositories::{practice_repo, question_repo};

pub fn start_practice(ctx: &AppCtx, filter: PracticeFilter, mode: PracticeMode, target_count: Option<i64>) -> AppResult<SessionDto> {
    let filter_json = serde_json::to_string(&filter)?;
    let target = match mode {
        PracticeMode::Random => Some(target_count.unwrap_or(20).clamp(1, 500)),
        _ => target_count.map(|n| n.clamp(1, 5000)),
    };
    ctx.with_db(|conn| {
        // 同条件存在未完成会话时直接续刷
        if let Some(existing) = practice_repo::find_active_session(conn, mode, &filter_json, target)? {
            return Ok(existing.to_dto());
        }
        let pool = practice_repo::query_pool_ids(conn, &filter, mode, target)?;
        if pool.is_empty() {
            return Err(AppError::new(
                "empty_pool",
                "没有符合条件的题目：请先在题库页上传并入库该章题目，或调整章节/标记/错题筛选条件",
            ));
        }
        let now = now_utc();
        let row = SessionRow {
            id: new_id(),
            mode,
            filter: filter.clone(),
            target_count: target,
            question_ids: pool,
            status: SessionStatus::Active,
            current_index: 0,
            created_at: now.clone(),
            updated_at: now,
            finished_at: None,
            answered_count: 0,
            correct_count: 0,
        };
        practice_repo::insert_session(conn, &row)?;
        let saved = practice_repo::require_session(conn, &row.id)?;
        Ok(saved.to_dto())
    })
}

pub fn resume_practice(ctx: &AppCtx, session_id: &str) -> AppResult<SessionDto> {
    ctx.with_db(|conn| Ok(practice_repo::require_session(conn, session_id)?.to_dto()))
}

pub fn abandon_practice(ctx: &AppCtx, session_id: &str) -> AppResult<SessionDto> {
    ctx.with_db(|conn| {
        let s = practice_repo::require_session(conn, session_id)?;
        if s.status == SessionStatus::Active {
            practice_repo::update_session_progress(conn, session_id, SessionStatus::Abandoned, s.current_index, Some(&now_utc()))?;
        }
        Ok(practice_repo::require_session(conn, session_id)?.to_dto())
    })
}

pub fn list_sessions(ctx: &AppCtx, limit: Option<i64>) -> AppResult<Vec<SessionDto>> {
    ctx.with_db(|conn| {
        let rows = practice_repo::list_sessions(conn, limit.unwrap_or(30).clamp(1, 200))?;
        Ok(rows.into_iter().map(|s| s.to_dto()).collect())
    })
}

/// 删除一条练习记录（含该次作答明细；不删除题目，也不重置错题集当前状态）。
pub fn delete_practice_session(ctx: &AppCtx, session_id: &str) -> AppResult<()> {
    ctx.with_db(|conn| practice_repo::delete_session(conn, session_id))
}

pub fn list_session_attempts(ctx: &AppCtx, session_id: &str) -> AppResult<Vec<SessionAttemptDto>> {
    ctx.with_db(|conn| {
        let _ = practice_repo::require_session(conn, session_id)?;
        practice_repo::list_attempts(conn, session_id)
    })
}

/// 答题卡：按会话题目顺序返回每道题的作答状态与摘要，用于回看已答题目。
pub fn get_session_sheet(ctx: &AppCtx, session_id: &str) -> AppResult<Vec<SheetItemDto>> {
    ctx.with_db(|conn| {
        let session = practice_repo::require_session(conn, session_id)?;
        let mut out = Vec::with_capacity(session.question_ids.len());
        for (i, id) in session.question_ids.iter().enumerate() {
            let q = question_repo::get_question(conn, id)?;
            let attempt = practice_repo::get_attempt(conn, session_id, id)?;
            let (display_no, kind) = match &q {
                Some(q) => (q.display_no.clone(), q.kind),
                None => ("(已删除)".to_string(), QuestionKind::Unsupported),
            };
            out.push(SheetItemDto {
                index: i as i64,
                question_id: id.clone(),
                display_no,
                kind,
                answered: attempt.is_some(),
                is_correct: attempt.as_ref().map(|a| a.is_correct),
                selected_keys: attempt.as_ref().map(|a| a.selected_keys.clone()).unwrap_or_default(),
                user_answer: attempt.as_ref().and_then(|a| a.user_answer.clone()),
                question_revision: attempt.as_ref().map(|a| a.question_revision),
                answered_at: attempt.as_ref().map(|a| a.answered_at.clone()),
            });
        }
        Ok(out)
    })
}

/// 取下一道未作答的题；全部答完或会话非 active 时返回 None。
pub fn get_next_question(ctx: &AppCtx, session_id: &str) -> AppResult<Option<QuestionDto>> {
    ctx.with_db(|conn| {
        let session = practice_repo::require_session(conn, session_id)?;
        if session.status != SessionStatus::Active {
            return Ok(None);
        }
        let answered: HashSet<String> = practice_repo::answered_question_ids(conn, session_id)?.into_iter().collect();
        for id in &session.question_ids {
            if answered.contains(id) {
                continue;
            }
            if let Some(q) = question_repo_get(conn, id)? {
                if q.kind != QuestionKind::Unsupported {
                    return Ok(Some(q));
                }
            }
        }
        Ok(None)
    })
}

fn question_repo_get(conn: &rusqlite::Connection, id: &str) -> AppResult<Option<QuestionDto>> {
    crate::repositories::question_repo::get_question(conn, id)
}

/// 提交作答：一次事务完成「作答记录 + 错题状态 + 会话进度」。重复提交幂等，不重复计分、不重复计错。
/// 客观题按选项判分；计算分析题/综合题需先查看参考答案，再传 self_correct 自评（true=做对，false=做错）。
pub fn submit_answer(
    ctx: &AppCtx,
    session_id: &str,
    question_id: &str,
    selected_keys: &[String],
    self_correct: Option<bool>,
    user_answer: Option<&str>,
) -> AppResult<GradeResult> {
    ctx.with_db(|conn| {
        let tx = conn.unchecked_transaction()?;
        let session = practice_repo::require_session(&tx, session_id)?;
        if session.status == SessionStatus::Abandoned {
            return Err(AppError::conflict("该练习已放弃，请重新开始"));
        }
        if !session.question_ids.iter().any(|id| id == question_id) {
            return Err(AppError::validation("该题不属于当前练习"));
        }
        let q = question_repo_get(&tx, question_id)?.ok_or_else(|| AppError::not_found("题目"))?;

        // 重复提交：返回原判分结果，不做任何写入
        if let Some(existing) = practice_repo::get_attempt(&tx, session_id, question_id)? {
            let wrong = practice_repo::get_wrong_item(&tx, question_id)?;
            return Ok(GradeResult {
                question_id: question_id.to_string(),
                session_id: session_id.to_string(),
                is_correct: existing.is_correct,
                selected_keys: existing.selected_keys,
                correct_keys: q.correct_keys.clone(),
                user_answer: existing.user_answer,
                explanation: q.explanation.clone(),
                wrong_status: wrong.as_ref().map(|w| w.status).unwrap_or(WrongStatus::None),
                wrong_count: wrong.as_ref().map(|w| w.wrong_count).unwrap_or(0),
                duplicate: true,
                question_revision: existing.question_revision,
            });
        }

        let mut selected = normalize_keys(selected_keys);
        let stored_answer: Option<String>;
        let is_correct: bool;
        if q.kind.is_subjective() {
            let judged = self_correct
                .ok_or_else(|| AppError::validation("主观题（计算分析/综合/简答）请先查看参考答案，再选择「我做对了」或「我做错了」"))?;
            selected.clear();
            let text = user_answer.unwrap_or("").trim().to_string();
            if text.chars().count() > 20000 {
                return Err(AppError::validation("作答文本过长（最多 20000 字）"));
            }
            stored_answer = if text.is_empty() { None } else { Some(text) };
            is_correct = judged;
        } else if q.kind.is_true_false() {
            if selected.len() != 1 || !matches!(selected[0].as_str(), "T" | "F") {
                return Err(AppError::validation("判断题请选择「正确」或「错误」"));
            }
            is_correct = grade_choice(q.kind, &q.correct_keys, &selected)
                .ok_or_else(|| AppError::new("unsupported_question", "该题类型不支持判分"))?;
            stored_answer = None;
        } else if q.kind.is_choice() {
            if selected.is_empty() {
                return Err(AppError::validation("请至少选择一个选项"));
            }
            is_correct = grade_choice(q.kind, &q.correct_keys, &selected)
                .ok_or_else(|| AppError::new("unsupported_question", "该题类型不支持判分"))?;
            stored_answer = None;
        } else {
            return Err(AppError::new("unsupported_question", "该题类型暂不支持作答"));
        }
        let now = now_utc();
        let inserted = practice_repo::insert_attempt(&tx, session_id, question_id, &selected, stored_answer.as_deref(), is_correct, q.revision, &now)?;
        if !inserted {
            return Err(AppError::conflict("作答记录写入冲突，请重试"));
        }
        if !is_correct {
            practice_repo::record_mistake(&tx, question_id, &now)?;
        }

        // 重算会话进度
        let answered: HashSet<String> = practice_repo::answered_question_ids(&tx, session_id)?.into_iter().collect();
        let total = session.question_ids.len();
        let mut next_index: i64 = total as i64;
        for (i, id) in session.question_ids.iter().enumerate() {
            if answered.contains(id) {
                continue;
            }
            if let Some(qq) = question_repo_get(&tx, id)? {
                if qq.kind != QuestionKind::Unsupported {
                    next_index = i as i64;
                    break;
                }
            }
        }
        // 计算完成的题数（以实际存在的题目为准）
        let attempts = practice_repo::list_attempts(&tx, session_id)?;
        let answered_count = attempts.len() as i64;
        let correct_count = attempts.iter().filter(|a| a.is_correct).count() as i64;
        let all_done = next_index >= total as i64;
        let status = if all_done { SessionStatus::Completed } else { SessionStatus::Active };
        let finished_at = if all_done { Some(now_utc()) } else { None };
        practice_repo::update_session_progress(&tx, session_id, status, next_index, finished_at.as_deref())?;

        let wrong = practice_repo::get_wrong_item(&tx, question_id)?;
        tx.commit()?;
        let _ = (answered_count, correct_count);
        Ok(GradeResult {
            question_id: question_id.to_string(),
            session_id: session_id.to_string(),
            is_correct,
            selected_keys: selected,
            correct_keys: q.correct_keys.clone(),
            user_answer: stored_answer,
            explanation: q.explanation.clone(),
            wrong_status: wrong.as_ref().map(|w| w.status).unwrap_or(WrongStatus::None),
            wrong_count: wrong.as_ref().map(|w| w.wrong_count).unwrap_or(0),
            duplicate: false,
            question_revision: q.revision,
        })
    })
}

pub fn set_question_tag(ctx: &AppCtx, question_id: &str, tag: QuestionTag, enabled: bool) -> AppResult<()> {
    ctx.with_db(|conn| {
        let _ = question_repo_get(conn, question_id)?.ok_or_else(|| AppError::not_found("题目"))?;
        practice_repo::set_tag(conn, question_id, tag, enabled)
    })
}

pub fn resolve_wrong_item(ctx: &AppCtx, question_id: &str, action: WrongAction) -> AppResult<()> {
    ctx.with_db(|conn| {
        let existing = practice_repo::get_wrong_item(conn, question_id)?.ok_or_else(|| AppError::not_found("错题记录"))?;
        let target = match action {
            WrongAction::Mastered => WrongStatus::Mastered,
            WrongAction::Remove => WrongStatus::Removed,
            WrongAction::Keep => {
                if existing.status == WrongStatus::Active {
                    existing.status
                } else {
                    WrongStatus::Active
                }
            }
        };
        if target != existing.status {
            practice_repo::set_wrong_status(conn, question_id, target)?;
        }
        Ok(())
    })
}

pub fn set_wrong_reason(ctx: &AppCtx, question_id: &str, reasons: &[String]) -> AppResult<()> {
    let mut cleaned: Vec<String> = Vec::new();
    for r in reasons {
        let t = r.trim().to_string();
        if t.is_empty() {
            continue;
        }
        if t.chars().count() > 20 {
            return Err(AppError::validation("错因标签不能超过 20 个字符"));
        }
        if !cleaned.contains(&t) {
            cleaned.push(t);
        }
    }
    if cleaned.len() > 8 {
        return Err(AppError::validation("错因标签最多 8 个"));
    }
    ctx.with_db(|conn| practice_repo::set_wrong_reasons(conn, question_id, &cleaned))
}

pub fn list_wrong_items(ctx: &AppCtx) -> AppResult<Vec<WrongItemDto>> {
    ctx.with_db(|conn| practice_repo::list_wrong_items(conn))
}

pub fn search_questions(ctx: &AppCtx, query: SearchQuery) -> AppResult<Vec<QuestionDto>> {
    ctx.with_db(|conn| {
        let ids = practice_repo::search_question_ids(conn, &query)?;
        crate::repositories::question_repo::list_questions_by_ids(conn, &ids)
    })
}

pub fn get_question_meta(ctx: &AppCtx, question_id: &str) -> AppResult<QuestionMeta> {
    ctx.with_db(|conn| {
        let _ = question_repo_get(conn, question_id)?.ok_or_else(|| AppError::not_found("题目"))?;
        let tags = practice_repo::get_tags(conn, question_id)?;
        let wrong = practice_repo::get_wrong_item(conn, question_id)?;
        Ok(QuestionMeta {
            question_id: question_id.to_string(),
            tags,
            wrong_status: wrong.as_ref().map(|w| w.status).unwrap_or(WrongStatus::None),
            wrong_count: wrong.as_ref().map(|w| w.wrong_count).unwrap_or(0),
            last_wrong_at: wrong.as_ref().map(|w| w.last_wrong_at.clone()),
            reason_tags: wrong.as_ref().map(|w| w.reason_tags.clone()).unwrap_or_default(),
        })
    })
}

pub fn get_stats(ctx: &AppCtx) -> AppResult<StatsDto> {
    ctx.with_db(|conn| practice_repo::get_stats(conn))
}
