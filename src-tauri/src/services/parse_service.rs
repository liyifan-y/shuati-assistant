//! 分块解析任务：计划 / 启动 / 取消 / 重试 / 恢复 / 缓存 / 应用结果。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::Connection;

use crate::context::AppCtx;
use crate::domain::*;
use crate::error::{AppError, AppResult};
use crate::providers::openai_compatible::OpenAiCompatibleProvider;
use crate::providers::{self, ParseProvider, ParseRequest, ProviderRequestOptions};
use crate::repositories::{catalog_repo, parse_repo, question_repo, settings_repo, source_repo};
use crate::services::{chunk_service, cost_service, ocr_service, review_service};

#[derive(Default)]
pub struct ParseManager {
    flags: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl ParseManager {
    pub fn new() -> Self {
        Self::default()
    }
    fn register(&self, job_id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        self.flags.lock().unwrap().insert(job_id.to_string(), flag.clone());
        flag
    }
    fn unregister(&self, job_id: &str) {
        self.flags.lock().unwrap().remove(job_id);
    }
    pub fn cancel(&self, job_id: &str) -> bool {
        let guard = self.flags.lock().unwrap();
        if let Some(f) = guard.get(job_id) {
            f.store(true, Ordering::SeqCst);
            true
        } else {
            false
        }
    }
    pub fn is_running(&self, job_id: &str) -> bool {
        self.flags.lock().unwrap().contains_key(job_id)
    }
}

// ---------------------------------------------------------------------------
// 计划
// ---------------------------------------------------------------------------

struct PlanInternal {
    blocks: Vec<chunk_service::ChapterBlock>,
    plan: ParsePlan,
}

fn pick_question_source(conn: &Connection, material_id: &str) -> AppResult<SourceDocumentDto> {
    let sources = source_repo::list_sources(conn, material_id)?;
    sources
        .iter()
        .find(|s| s.role == SourceRole::Question)
        .or_else(|| sources.iter().find(|s| s.role == SourceRole::Mixed))
        .cloned()
        .ok_or_else(|| AppError::new("source_missing", "该资料尚未导入题目册 PDF，请先在「题库」中导入"))
}

fn build_plan_internal(ctx: &AppCtx, chapter_id: &str, options: &ParseJobOptions) -> AppResult<PlanInternal> {
    options.validate()?;
    let (chapter, source, blocks, cached, price_in, price_out) = ctx.with_db(|conn| {
        let chapter = catalog_repo::require_chapter(conn, chapter_id)?;
        let _material = catalog_repo::require_material(conn, &chapter.material_id)?;
        let source = pick_question_source(conn, &chapter.material_id)?;
        let rows = source_repo::list_page_texts(conn, &source.id)?;
        if rows.is_empty() {
            return Err(AppError::new("preflight_required", "尚未抽取页文本，请先在「题库」中对该资料执行预检"));
        }
        let page_count = source.page_count.max(rows.len() as i64);
        if chapter.page_start > page_count {
            return Err(AppError::validation(format!("章节起始页 {} 超出 PDF 总页数（{} 页）", chapter.page_start, page_count)));
        }
        let page_end = chapter.page_end.min(page_count);
        let blocks = chunk_service::build_blocks(&rows, chapter.page_start, page_end, &source.sha256, options);
        if blocks.is_empty() {
            return Err(AppError::validation("章节页码范围为空，无法解析"));
        }
        let mut cached = Vec::with_capacity(blocks.len());
        for b in &blocks {
            let hit = if options.reparse { false } else { parse_repo::cache_get(conn, &b.cache_key)?.is_some() };
            cached.push(hit);
        }
        let (pin, pout) = crate::services::settings_service::prices(conn);
        Ok((chapter, source, blocks, cached, pin, pout))
    })?;

    let total_chars: i64 = blocks.iter().map(|b| b.char_count).sum();
    let cached_blocks = cached.iter().filter(|c| **c).count() as i64;
    let mut est_prompt = 0i64;
    let mut est_cost = 0.0f64;
    for (b, hit) in blocks.iter().zip(cached.iter()) {
        if *hit {
            continue;
        }
        let pt = cost_service::estimate_prompt_tokens(b.char_count);
        let ct = cost_service::estimate_completion_tokens(b.char_count);
        est_prompt += pt;
        est_cost += cost_service::estimate_cost_yuan(pt, ct, price_in, price_out);
    }
    let plan_blocks: Vec<ParsePlanBlock> = blocks
        .iter()
        .zip(cached.iter())
        .map(|(b, hit)| ParsePlanBlock {
            block_index: b.block_index,
            page_start: b.page_start,
            page_end: b.page_end,
            char_count: b.char_count,
            fingerprint: b.fingerprint.clone(),
            cached: *hit,
            needs_ocr: !b.missing_text_pages.is_empty(),
            missing_text_pages: b.missing_text_pages.clone(),
            allow_vision: b.has_images,
        })
        .collect();
    let plan = ParsePlan {
        chapter_id: chapter.id.clone(),
        chapter_title: chapter.title.clone(),
        provider: options.provider.clone(),
        model: options.model.clone(),
        blocks: plan_blocks,
        total_chars,
        cached_blocks,
        estimated_prompt_tokens: est_prompt,
        estimated_cost_yuan: (est_cost * 1_000_000.0).round() / 1_000_000.0,
        price_note: cost_service::PRICE_NOTE.to_string(),
    };
    let _ = (&cached, &chapter, &source);
    Ok(PlanInternal { blocks, plan })
}

pub fn plan_parse(ctx: &AppCtx, chapter_id: &str, options: &ParseJobOptions) -> AppResult<ParsePlan> {
    let internal = build_plan_internal(ctx, chapter_id, options)?;
    Ok(internal.plan)
}

// ---------------------------------------------------------------------------
// 启动 / 恢复
// ---------------------------------------------------------------------------

fn same_job_shape(job: &ParseJobRow, options: &ParseJobOptions) -> bool {
    job.provider == options.provider
        && job.model == options.model
        && job.options.base_url == options.base_url
        && job.options.overlap_pages == options.overlap_pages
        && job.options.thinking == options.thinking
        && (job.options.temperature - options.temperature).abs() < 1e-9
        && job.options.allow_vision == options.allow_vision
        && job.options.reparse == options.reparse
}

pub fn start_parse(ctx: &Arc<AppCtx>, chapter_id: &str, options: ParseJobOptions) -> AppResult<JobSnapshot> {
    let internal = build_plan_internal(ctx, chapter_id, &options)?;
    let now = now_utc();
    let (job_id, snapshot) = ctx.with_db(|conn| {
        // 1) 是否可恢复：同章节最近一次未成功完成的任务，参数与分块结构一致
        if let Some(latest) = parse_repo::latest_job(conn, chapter_id)? {
            let resumable_status = matches!(
                latest.status,
                JobStatus::Pending | JobStatus::Running | JobStatus::Partial | JobStatus::Failed | JobStatus::Cancelled
            );
            if resumable_status && same_job_shape(&latest, &options) {
                let existing_blocks = parse_repo::list_blocks(conn, &latest.id)?;
                let same_blocks = existing_blocks.len() == internal.blocks.len()
                    && existing_blocks.iter().zip(internal.blocks.iter()).all(|(a, b)| {
                        a.cache_key == b.cache_key && a.page_start == b.page_start && a.page_end == b.page_end && a.block_index == b.block_index
                    });
                let has_unfinished = existing_blocks.iter().any(|b| b.status != BlockStatus::Succeeded);
                if same_blocks && has_unfinished {
                    let tx = conn.unchecked_transaction()?;
                    for mut b in existing_blocks.into_iter().filter(|b| matches!(b.status, BlockStatus::Running | BlockStatus::Failed)) {
                        b.status = BlockStatus::Pending;
                        b.error_code = None;
                        b.error_message = None;
                        b.cache_hit = false;
                        b.updated_at = now.clone();
                        parse_repo::update_block(&tx, &b)?;
                    }
                    let mut job = latest.clone();
                    job.status = JobStatus::Pending;
                    job.error_code = None;
                    job.error_message = None;
                    job.finished_at = None;
                    job.updated_at = now.clone();
                    parse_repo::update_job(&tx, &job)?;
                    let snap = parse_repo::job_snapshot(&tx, &job)?;
                    tx.commit()?;
                    return Ok((job.id, snap));
                }
            }
        }
        // 2) 新建任务
        let tx = conn.unchecked_transaction()?;
        let job_id = new_id();
        let job = ParseJobRow {
            id: job_id.clone(),
            chapter_id: chapter_id.to_string(),
            status: JobStatus::Pending,
            provider: options.provider.clone(),
            model: options.model.clone(),
            options: options.clone(),
            current_block: 0,
            total_blocks: internal.blocks.len() as i64,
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
        };
        parse_repo::insert_job(&tx, &job)?;
        for b in &internal.blocks {
            let row = ParseBlockRow {
                id: new_id(),
                job_id: job_id.clone(),
                block_index: b.block_index,
                page_start: b.page_start,
                page_end: b.page_end,
                status: BlockStatus::Pending,
                cache_key: b.cache_key.clone(),
                attempt_count: 0,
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
            };
            parse_repo::insert_block(&tx, &row)?;
        }
        let snap = parse_repo::job_snapshot(&tx, &job)?;
        tx.commit()?;
        Ok((job_id, snap))
    })?;
    spawn_worker(ctx.clone(), job_id);
    Ok(snapshot)
}

fn spawn_worker(ctx: Arc<AppCtx>, job_id: String) {
    tokio::spawn(async move {
        if let Err(e) = run_job(ctx.clone(), job_id.clone()).await {
            log_line(&format!("parse job {job_id} aborted: code={}", e.code));
            let _ = ctx.with_db(|conn| {
                if let Ok(mut job) = parse_repo::require_job(conn, &job_id) {
                    job.status = JobStatus::Failed;
                    job.error_code = Some(e.code.clone());
                    job.error_message = Some(e.user_message.clone());
                    job.updated_at = now_utc();
                    job.finished_at = Some(now_utc());
                    parse_repo::update_job(conn, &job)?;
                }
                Ok(())
            });
        }
    });
}

fn log_line(msg: &str) {
    // 仅输出脱敏后的业务标识（job id / 错误码），不含 key 或 header
    eprintln!("[cpa-study] {}", crate::error::sanitize_secret_text(msg));
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------

async fn run_job(ctx: Arc<AppCtx>, job_id: String) -> AppResult<()> {
    let cancel = ctx.parse.register(&job_id);
    let result = run_job_inner(&ctx, &job_id, &cancel).await;
    ctx.parse.unregister(&job_id);
    result
}

async fn run_job_inner(ctx: &Arc<AppCtx>, job_id: &str, cancel: &Arc<AtomicBool>) -> AppResult<()> {
    ctx.with_db(|conn| {
        let mut job = parse_repo::require_job(conn, job_id)?;
        if job.status != JobStatus::Running {
            job.status = JobStatus::Running;
            job.error_code = None;
            job.error_message = None;
            job.finished_at = None;
            job.updated_at = now_utc();
            parse_repo::update_job(conn, &job)?;
        }
        Ok(())
    })?;
    loop {
        if cancel.load(Ordering::SeqCst) {
            break;
        }
        let next = ctx.with_db(|conn| {
            Ok(parse_repo::list_blocks(conn, job_id)?
                .into_iter()
                .find(|b| b.status == BlockStatus::Pending))
        })?;
        let Some(block) = next else { break };
        process_block(ctx, job_id, block.id.clone(), cancel).await?;
        ctx.with_db(|conn| finalize_job_row(conn, job_id, cancel.load(Ordering::SeqCst)))?;
    }
    ctx.with_db(|conn| finalize_job_row(conn, job_id, cancel.load(Ordering::SeqCst)))?;
    Ok(())
}

fn finalize_job_row(conn: &Connection, job_id: &str, cancelled: bool) -> AppResult<()> {
    let mut job = parse_repo::require_job(conn, job_id)?;
    let blocks = parse_repo::list_blocks(conn, job_id)?;
    let total = blocks.len() as i64;
    let succeeded = blocks.iter().filter(|b| b.status == BlockStatus::Succeeded).count() as i64;
    let failed = blocks.iter().filter(|b| b.status == BlockStatus::Failed).count() as i64;
    let waiting = blocks.iter().any(|b| matches!(b.status, BlockStatus::Pending | BlockStatus::Running));
    let suspicious: i64 = blocks.iter().map(|b| b.suspicious_count).sum();
    let pt: i64 = blocks.iter().map(|b| b.prompt_tokens).sum();
    let ct: i64 = blocks.iter().map(|b| b.completion_tokens).sum();
    let (pin, pout) = crate::services::settings_service::prices(conn);
    job.total_blocks = total;
    job.completed_blocks = succeeded;
    job.failed_blocks = failed;
    job.suspicious_count = suspicious;
    job.prompt_tokens = pt;
    job.completion_tokens = ct;
    job.estimated_cost_yuan = cost_service::estimate_cost_yuan(pt, ct, pin, pout);
    job.current_block = blocks
        .iter()
        .filter(|b| b.status != BlockStatus::Pending)
        .map(|b| b.block_index + 1)
        .max()
        .unwrap_or(0);
    job.updated_at = now_utc();
    if waiting {
        if cancelled {
            job.status = JobStatus::Cancelled;
            job.finished_at = Some(now_utc());
        } else {
            job.status = JobStatus::Running;
            job.finished_at = None;
        }
    } else if failed == 0 && succeeded == total && total > 0 {
        job.status = JobStatus::Succeeded;
        job.finished_at = Some(now_utc());
    } else if cancelled && !(succeeded == total && total > 0) {
        job.status = JobStatus::Cancelled;
        job.finished_at = Some(now_utc());
    } else if succeeded > 0 {
        job.status = JobStatus::Partial;
        job.finished_at = Some(now_utc());
    } else {
        job.status = JobStatus::Failed;
        job.finished_at = Some(now_utc());
    }
    parse_repo::update_job(conn, &job)?;
    Ok(())
}

fn retry_delay(attempt: i64) -> Duration {
    // 首次重试 200ms，之后 600ms；避免长时间阻塞（每块最多 1+maxRetries 次）
    if attempt <= 0 {
        Duration::from_millis(200)
    } else {
        Duration::from_millis(600)
    }
}

struct BlockError {
    code: String,
    message: String,
    raw_response: Option<String>,
}

fn create_provider(ctx: &AppCtx, job: &ParseJobRow) -> AppResult<Arc<dyn ParseProvider>> {
    let key = ctx.credentials.get(&job.provider)?.unwrap_or_default();
    let base_url = job.options.base_url.clone().unwrap_or_default();
    let provider: Arc<dyn ParseProvider> = match job.provider.as_str() {
        PROVIDER_VOLCENGINE => Arc::new(providers::volcengine::create(
            ctx.http.clone(),
            &base_url,
            &job.model,
            &key,
            job.options.temperature,
            job.options.thinking,
        )),
        PROVIDER_DEEPSEEK => Arc::new(providers::deepseek::create(
            ctx.http.clone(),
            &base_url,
            &job.model,
            &key,
            job.options.temperature,
            job.options.thinking,
        )),
        _ => {
            if base_url.trim().is_empty() {
                return Err(AppError::new("provider_config", "自定义 provider 需要填写 Base URL"));
            }
            Arc::new(OpenAiCompatibleProvider::new(
                &job.provider,
                &base_url,
                &job.model,
                &key,
                job.options.temperature,
                ThinkingMode::Auto,
                false,
                false,
                ctx.http.clone(),
            ))
        }
    };
    Ok(provider)
}

async fn process_block(ctx: &Arc<AppCtx>, job_id: &str, block_id: String, cancel: &Arc<AtomicBool>) -> AppResult<()> {
    let (job, mut block, chapter, source, rows) = ctx.with_db(|conn| {
        let job = parse_repo::require_job(conn, job_id)?;
        let block = parse_repo::get_block(conn, &block_id)?.ok_or_else(|| AppError::not_found("解析块"))?;
        let chapter = catalog_repo::require_chapter(conn, &job.chapter_id)?;
        let source = pick_question_source(conn, &chapter.material_id)?;
        let rows = source_repo::get_page_texts_range(conn, &source.id, block.page_start, block.page_end)?;
        Ok((job, block, chapter, source, rows))
    })?;

    let built = chunk_service::build_block(block.block_index, &rows, block.page_start, block.page_end, &source.sha256, &job.options);

    block.status = BlockStatus::Running;
    block.attempt_count += 1;
    block.error_code = None;
    block.error_message = None;
    block.updated_at = now_utc();
    ctx.with_db(|conn| parse_repo::update_block(conn, &block))?;

    // 1) 块级缓存（重解析时强制重新请求）
    if !job.options.reparse {
        if let Some(entry) = ctx.with_db(|conn| parse_repo::cache_get(conn, &block.cache_key))? {
            if let Ok(questions) = serde_json::from_str::<Vec<AiQuestion>>(&entry.parsed_json) {
                let suspicious = apply_questions(ctx, &job, &mut block, &source, &chapter, &questions)?;
                block.status = BlockStatus::Succeeded;
                block.cache_hit = true;
                block.question_count = questions.len() as i64;
                block.suspicious_count = suspicious;
                block.prompt_tokens = 0;
                block.completion_tokens = 0;
                block.error_code = None;
                block.error_message = None;
                block.raw_response = Some(entry.raw_response);
                block.parsed_json = Some(entry.parsed_json);
                block.updated_at = now_utc();
                ctx.with_db(|conn| parse_repo::update_block(conn, &block))?;
                return Ok(());
            }
        }
    }

    // 2) 需要视觉补跑的页：本地渲染页面 PNG（仍只发送本块缺失文本的页）
    let mut images: Vec<providers::ImageInput> = Vec::new();
    if built.has_images {
        let pdf_path = crate::services::import_service::source_file_path(ctx, &source.id)?;
        match ocr_service::render_pages_png(ctx, &pdf_path, &built.missing_text_pages, 150).await {
            Ok(rendered) => {
                for (page, bytes) in rendered {
                    images.push(providers::ImageInput { page_number: page, png_base64: base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bytes) });
                }
            }
            Err(e) => {
                block.status = BlockStatus::Failed;
                block.error_code = Some(e.code.clone());
                block.error_message = Some(e.user_message.clone());
                block.updated_at = now_utc();
                ctx.with_db(|conn| parse_repo::update_block(conn, &block))?;
                return Ok(());
            }
        }
    }

    let provider = match ctx.provider_override.clone().map(Ok).unwrap_or_else(|| create_provider(ctx, &job)) {
        Ok(p) => p,
        Err(e) => {
            block.status = BlockStatus::Failed;
            block.error_code = Some(e.code.clone());
            block.error_message = Some(e.user_message.clone());
            block.updated_at = now_utc();
            ctx.with_db(|conn| parse_repo::update_block(conn, &block))?;
            return Ok(());
        }
    };

    let request = ParseRequest {
        job_id: job.id.clone(),
        block_id: block.id.clone(),
        block_index: block.block_index,
        chapter_title: chapter.title.clone(),
        page_start: block.page_start,
        page_end: block.page_end,
        pages_text: built.text.clone(),
        images,
        fingerprint: built.fingerprint.clone(),
        options: ProviderRequestOptions {
            provider: job.provider.clone(),
            base_url: job.options.base_url.clone().unwrap_or_default(),
            model: job.model.clone(),
            temperature: job.options.temperature,
            timeout_secs: job.options.timeout_secs,
            thinking: job.options.thinking,
        },
    };

    let max_attempts = 1 + job.options.max_retries.clamp(0, 5);
    let mut last_error: Option<BlockError> = None;
    let mut prompt_tokens = 0i64;
    let mut completion_tokens = 0i64;

    for attempt in 0..max_attempts {
        if cancel.load(Ordering::SeqCst) {
            block.status = BlockStatus::Pending;
            block.updated_at = now_utc();
            ctx.with_db(|conn| parse_repo::update_block(conn, &block))?;
            return Ok(());
        }
        let call = if request.images.is_empty() { provider.parse_text(&request).await } else { provider.parse_images(&request).await };
        match call {
            Ok(resp) => {
                prompt_tokens += resp.prompt_tokens;
                completion_tokens += resp.completion_tokens;
                if let Some(latency_note) = Some(format!(
                    "provider={} model={} job={} block={} latency_ms={} request_id={}",
                    job.provider,
                    job.model,
                    job.id,
                    block.block_index,
                    resp.latency_ms,
                    resp.request_id.clone().unwrap_or_else(|| "-".into())
                )) {
                    log_line(&latency_note);
                }
                match parse_ai_block_response(&resp.content) {
                    Ok(questions) => {
                        let suspicious = apply_questions(ctx, &job, &mut block, &source, &chapter, &questions)?;
                        let parsed_json = serde_json::to_string(&questions)?;
                        ctx.with_db(|conn| parse_repo::cache_put(conn, &block.cache_key, &resp.content, &parsed_json, resp.prompt_tokens, resp.completion_tokens))?;
                        block.status = BlockStatus::Succeeded;
                        block.cache_hit = false;
                        block.question_count = questions.len() as i64;
                        block.suspicious_count = suspicious;
                        block.prompt_tokens = prompt_tokens;
                        block.completion_tokens = completion_tokens;
                        block.error_code = None;
                        block.error_message = None;
                        block.raw_response = Some(resp.content.clone());
                        block.parsed_json = Some(parsed_json);
                        block.updated_at = now_utc();
                        ctx.with_db(|conn| parse_repo::update_block(conn, &block))?;
                        return Ok(());
                    }
                    Err((code, msg)) => {
                        last_error = Some(BlockError { code: code.as_str().to_string(), message: msg, raw_response: Some(resp.content.clone()) });
                        if attempt + 1 < max_attempts {
                            tokio::time::sleep(retry_delay(attempt)).await;
                            continue;
                        }
                    }
                }
            }
            Err(e) => {
                last_error = Some(BlockError { code: e.code.clone(), message: e.message.clone(), raw_response: None });
                if e.retryable && attempt + 1 < max_attempts {
                    tokio::time::sleep(retry_delay(attempt)).await;
                    continue;
                }
                break;
            }
        }
    }

    let err = last_error.unwrap_or(BlockError { code: "provider_error".into(), message: "模型调用失败".into(), raw_response: None });
    block.status = BlockStatus::Failed;
    block.error_code = Some(err.code);
    block.error_message = Some(err.message);
    block.prompt_tokens = prompt_tokens;
    block.completion_tokens = completion_tokens;
    block.raw_response = err.raw_response;
    block.updated_at = now_utc();
    ctx.with_db(|conn| parse_repo::update_block(conn, &block))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 应用已校验的 AI 输出（新建 pending 题 / 生成候选版本）
// ---------------------------------------------------------------------------

struct AppliedOutcome {
    question_id: String,
    is_candidate: bool,
    has_warnings: bool,
}

fn apply_one(conn: &Connection, job: &ParseJobRow, block: &ParseBlockRow, chapter: &ChapterDto, source: &SourceDocumentDto, ai: &AiQuestion) -> AppResult<AppliedOutcome> {
    let options = normalize_options(&ai.options);
    let correct = normalize_keys(&ai.correct_keys);
    let kind = ai.kind;

    let mut warnings: Vec<WarningCode> = Vec::new();
    for raw in &ai.warnings {
        if let Some(code) = WarningCode::parse(raw.trim()) {
            if matches!(code, WarningCode::SchemaInvalid | WarningCode::TruncatedResponse | WarningCode::ProviderError | WarningCode::InvalidPageRef) {
                continue;
            }
            if !warnings.contains(&code) {
                warnings.push(code);
            }
        }
    }

    // 页码引用校验：越界/范围错误 → 回退到块范围并加 invalid_page_ref，不静默丢弃
    let (mut ps, mut pe) = match (ai.page_start, ai.page_end) {
        (None, _) => {
            if !warnings.contains(&WarningCode::CrossPageUncertain) {
                warnings.push(WarningCode::CrossPageUncertain);
            }
            (block.page_start, block.page_end)
        }
        (Some(s), e) => {
            let end = e.unwrap_or(s);
            (s, end)
        }
    };
    let invalid_ref = ps < block.page_start || pe > block.page_end || pe < ps || ps < 1;
    if invalid_ref {
        ps = block.page_start;
        pe = block.page_end;
        if !warnings.contains(&WarningCode::InvalidPageRef) {
            warnings.push(WarningCode::InvalidPageRef);
        }
    }
    if pe > ps && !warnings.contains(&WarningCode::CrossPageUncertain) {
        warnings.push(WarningCode::CrossPageUncertain);
    }

    let excerpt = ai.source_excerpt.as_ref().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let src_ref = SourceRef { source_id: source.id.clone(), role: source.role, page_start: ps, page_end: pe, excerpt };
    let confidence = ai.confidence.map(|c| c.clamp(0.0, 1.0));
    let display_no = ai.display_no.trim().to_string();
    let stem = ai.stem.trim().to_string();
    let explanation = ai.explanation.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    let stub = QuestionDto {
        id: String::new(),
        chapter_id: chapter.id.clone(),
        display_no: display_no.clone(),
        kind,
        stem: stem.clone(),
        options: options.clone(),
        correct_keys: correct.clone(),
        explanation: explanation.clone(),
        review_status: ReviewStatus::Pending,
        warnings: warnings.clone(),
        confidence,
        sources: vec![src_ref.clone()],
        revision: 0,
        updated_at: String::new(),
    };
    let derived = derive_content_warnings(&stub);
    // 保留解析阶段产生的全部 warning（AI 返回的、页码回退产生的等）并叠加内容派生 warning
    let mut combined = warnings.clone();
    for d in derived {
        if !combined.contains(&d) {
            combined.push(d);
        }
    }

    // 同题号 + 同题型的已有题目（一门课同一章内单选/多选各自从 1 编号）
    let same_no = question_repo::find_by_display_no(conn, &chapter.id, &display_no)?;
    let same_kind: Vec<&QuestionDto> = same_no.iter().filter(|q| q.kind == kind).collect();
    if same_kind.len() == 1 {
        let existing = same_kind[0];
        // 已存在完全相同的待选版本时不重复生成
        let pending = question_repo::list_candidates(conn, &existing.id)?;
        if let Some(dup) = pending.iter().find(|c| c.status == "pending" && c.stem == stem && c.correct_keys == correct && c.options == options) {
            return Ok(AppliedOutcome { question_id: dup.id.clone(), is_candidate: true, has_warnings: !combined.is_empty() });
        }
        let cand = question_repo::CandidateInput {
            job_id: Some(job.id.clone()),
            block_id: Some(block.id.clone()),
            display_no,
            kind,
            stem,
            options,
            correct_keys: correct,
            explanation,
            warnings: combined.clone(),
            confidence,
            sources: vec![src_ref],
        };
        let c = question_repo::insert_candidate(conn, &existing.id, &cand)?;
        return Ok(AppliedOutcome { question_id: c.id, is_candidate: true, has_warnings: !combined.is_empty() });
    }

    let sort_index = question_repo::next_sort_index(conn, &chapter.id)?;
    let nq = question_repo::NewQuestion {
        chapter_id: chapter.id.clone(),
        display_no,
        kind,
        stem,
        options,
        correct_keys: correct,
        explanation,
        warnings: combined.clone(),
        confidence,
        sort_index,
        origin: if job.options.reparse { "reparse".into() } else { "ai".into() },
        origin_job_id: Some(job.id.clone()),
        sources: vec![src_ref],
    };
    let inserted = question_repo::insert_question(conn, &nq)?;
    Ok(AppliedOutcome { question_id: inserted.id, is_candidate: false, has_warnings: !combined.is_empty() })
}

/// 应用一个块的全部题目，返回可疑题数（含规则重算后的 warnings）。
fn apply_questions(
    ctx: &Arc<AppCtx>,
    job: &ParseJobRow,
    _block: &mut ParseBlockRow,
    source: &SourceDocumentDto,
    chapter: &ChapterDto,
    questions: &[AiQuestion],
) -> AppResult<i64> {
    ctx.with_db(|conn| {
        let tx = conn.unchecked_transaction()?;
        let mut outcomes: Vec<AppliedOutcome> = Vec::new();
        for ai in questions {
            match apply_one(&tx, job, _block, chapter, source, ai) {
                Ok(o) => outcomes.push(o),
                Err(e) => {
                    // 单题结构非法（如空题干）不阻断整块：记录为 blocked，但保守起见整块失败
                    return Err(e);
                }
            }
        }
        review_service::recompute_chapter_warnings(&tx, &chapter.id)?;
        let mut suspicious = 0i64;
        for o in &outcomes {
            if o.is_candidate {
                if o.has_warnings {
                    suspicious += 1;
                }
            } else if let Some(q) = question_repo::get_question(&tx, &o.question_id)? {
                if !q.warnings.is_empty() {
                    suspicious += 1;
                }
            }
        }
        tx.commit()?;
        Ok(suspicious)
    })
}

// ---------------------------------------------------------------------------
// 查询 / 取消 / 重试
// ---------------------------------------------------------------------------

pub fn get_snapshot(ctx: &AppCtx, job_id: &str) -> AppResult<JobSnapshot> {
    ctx.with_db(|conn| {
        let job = parse_repo::require_job(conn, job_id)?;
        parse_repo::job_snapshot(conn, &job)
    })
}

pub fn list_jobs(ctx: &AppCtx, chapter_id: &str) -> AppResult<Vec<JobSnapshot>> {
    ctx.with_db(|conn| {
        let mut out = Vec::new();
        for job in parse_repo::list_jobs(conn, chapter_id)? {
            out.push(parse_repo::job_snapshot(conn, &job)?);
        }
        Ok(out)
    })
}

pub fn list_blocks(ctx: &AppCtx, job_id: &str) -> AppResult<Vec<ParseBlockDto>> {
    ctx.with_db(|conn| Ok(parse_repo::list_blocks(conn, job_id)?.into_iter().map(|b| b.to_dto()).collect()))
}

pub fn cancel_job(ctx: &Arc<AppCtx>, job_id: &str) -> AppResult<JobSnapshot> {
    let signalled = ctx.parse.cancel(job_id);
    ctx.with_db(|conn| {
        let mut job = parse_repo::require_job(conn, job_id)?;
        if !signalled && matches!(job.status, JobStatus::Pending | JobStatus::Running) {
            parse_repo::reset_running_blocks(conn, job_id)?;
            job.status = JobStatus::Cancelled;
            job.error_code = None;
            job.error_message = None;
            job.updated_at = now_utc();
            job.finished_at = Some(now_utc());
            parse_repo::update_job(conn, &job)?;
        }
        parse_repo::job_snapshot(conn, &job)
    })
}

pub fn retry_block(ctx: &Arc<AppCtx>, block_id: &str) -> AppResult<JobSnapshot> {
    let job_id = ctx.with_db(|conn| {
        let mut block = parse_repo::get_block(conn, block_id)?.ok_or_else(|| AppError::not_found("解析块"))?;
        if block.status == BlockStatus::Succeeded {
            return Err(AppError::validation("该块已成功解析，无需重试"));
        }
        let job = parse_repo::require_job(conn, &block.job_id)?;
        if ctx.parse.is_running(&job.id) {
            return Err(AppError::conflict("解析任务正在运行中，请先取消或等待完成"));
        }
        block.status = BlockStatus::Pending;
        block.error_code = None;
        block.error_message = None;
        block.cache_hit = false;
        block.updated_at = now_utc();
        parse_repo::update_block(conn, &block)?;
        let mut job = job;
        job.status = JobStatus::Pending;
        job.error_code = None;
        job.error_message = None;
        job.finished_at = None;
        job.updated_at = now_utc();
        parse_repo::update_job(conn, &job)?;
        Ok(job.id)
    })?;
    spawn_worker(ctx.clone(), job_id.clone());
    get_snapshot(ctx, &job_id)
}

/// 等待任务进入终态（测试辅助）
pub async fn wait_for_job(ctx: &AppCtx, job_id: &str, timeout: Duration) -> AppResult<JobSnapshot> {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        let snap = get_snapshot(ctx, job_id)?;
        if matches!(snap.status, JobStatus::Succeeded | JobStatus::Partial | JobStatus::Failed | JobStatus::Cancelled) {
            return Ok(snap);
        }
        if tokio::time::Instant::now() >= deadline {
            return Ok(snap);
        }
        tokio::time::sleep(Duration::from_millis(15)).await;
    }
}

#[allow(dead_code)]
pub fn settings_snapshot(conn: &Connection) -> AppResult<Option<serde_json::Value>> {
    Ok(settings_repo::get_setting(conn, "defaults")?.and_then(|s| serde_json::from_str(&s).ok()))
}
