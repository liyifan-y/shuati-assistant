//! 本地 OCR（RapidOCR Python worker，stdin/stdout JSONL v1 协议）与页面渲染。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use crate::context::AppCtx;
use crate::domain::*;
use crate::error::{sanitize_secret_text, AppError, AppResult};
use crate::repositories::{ocr_repo, source_repo};
use crate::services::{import_service, settings_service};

pub const OCR_PROTOCOL_VERSION: i64 = 1;

#[derive(Default)]
pub struct OcrManager {
    flags: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl OcrManager {
    pub fn new() -> Self {
        Self::default()
    }
    fn register(&self, job_id: &str) -> Arc<AtomicBool> {
        let f = Arc::new(AtomicBool::new(false));
        self.flags.lock().unwrap().insert(job_id.to_string(), f.clone());
        f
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

#[derive(Debug, Clone)]
pub struct WorkerCommand {
    pub program: String,
    pub args: Vec<String>,
}

fn python_worker(script: &Path) -> Option<WorkerCommand> {
    let python = std::env::var("CPA_OCR_PYTHON").ok().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "python".to_string());
    Some(WorkerCommand { program: python, args: vec![script.to_string_lossy().to_string()] })
}

fn command_for_path(p: &Path) -> Option<WorkerCommand> {
    if !p.exists() {
        return None;
    }
    let is_py = p.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("py")).unwrap_or(false);
    if is_py {
        python_worker(p)
    } else {
        Some(WorkerCommand { program: p.to_string_lossy().to_string(), args: vec![] })
    }
}

/// 解析 OCR worker 启动命令：设置路径 > 打包资源目录 > 开发仓库路径。
pub fn resolve_worker(ctx: &AppCtx) -> Option<WorkerCommand> {
    let configured = ctx.with_db(|conn| Ok(settings_service::load(conn).ok().and_then(|s| s.ocr_worker_path))).ok().flatten();
    if let Some(p) = configured {
        if let Some(cmd) = command_for_path(Path::new(&p)) {
            return Some(cmd);
        }
    }
    if let Some(res) = &ctx.resource_dir {
        let exe = res.join("ocr").join("ocr_worker.exe");
        if let Some(cmd) = command_for_path(&exe) {
            return Some(cmd);
        }
        let py = res.join("ocr").join("ocr_worker.py");
        if let Some(cmd) = command_for_path(&py) {
            return Some(cmd);
        }
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("worker").join("ocr").join("src").join("ocr_worker.py"));
    }
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("worker").join("ocr").join("src").join("ocr_worker.py"));
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("worker").join("ocr").join("src").join("ocr_worker.py"));
            candidates.push(dir.join("..").join("..").join("worker").join("ocr").join("src").join("ocr_worker.py"));
        }
    }
    for c in candidates {
        if let Some(cmd) = command_for_path(&c) {
            return Some(cmd);
        }
    }
    None
}

pub fn worker_available(ctx: &AppCtx) -> bool {
    resolve_worker(ctx).is_some()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkerRequest {
    protocol_version: i64,
    op: &'static str,
    job_id: String,
    source_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pdf_path: Option<String>,
    page_numbers: Vec<i64>,
    dpi: i64,
    confidence_threshold: f64,
    min_chars: i64,
    garble_threshold: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    image_paths: Option<HashMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    out_dir: Option<String>,
}

#[derive(Debug, Deserialize)]
struct WorkerBlock {
    text: String,
    confidence: f64,
    #[serde(default)]
    r#box: Option<Vec<f64>>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
#[allow(dead_code)]
enum WorkerEvent {
    Started {
        #[serde(default, rename = "totalPages")]
        total_pages: Option<i64>,
    },
    Progress {
        #[serde(default, rename = "completedPages")]
        completed_pages: Option<i64>,
        #[serde(default, rename = "currentPage")]
        current_page: Option<i64>,
    },
    PageResult {
        #[serde(rename = "pageNumber")]
        page_number: i64,
        #[serde(default)]
        text: Option<String>,
        #[serde(default)]
        blocks: Vec<WorkerBlock>,
        #[serde(rename = "avgConfidence")]
        avg_confidence: f64,
        #[serde(rename = "charCount")]
        char_count: i64,
        #[serde(rename = "garbledRatio")]
        garbled_ratio: f64,
        quality: String,
        #[serde(default, rename = "qualityReasons")]
        quality_reasons: Vec<String>,
    },
    PageImage {
        #[serde(rename = "pageNumber")]
        page_number: i64,
        path: String,
    },
    Done {
        #[serde(default, rename = "completedPages")]
        completed_pages: Option<i64>,
        #[serde(default, rename = "failedPages")]
        failed_pages: Option<i64>,
    },
    Error {
        code: String,
        message: String,
        #[serde(default, rename = "pageNumber")]
        page_number: Option<i64>,
    },
}

fn build_child(cmd: &WorkerCommand) -> tokio::process::Command {
    let mut c = tokio::process::Command::new(&cmd.program);
    c.args(&cmd.args);
    c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    c.env("PYTHONIOENCODING", "utf-8").env("PYTHONUTF8", "1");
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW：不弹出控制台窗口
        c.creation_flags(0x0800_0000);
    }
    c
}

// ---------------------------------------------------------------------------
// OCR 任务
// ---------------------------------------------------------------------------

pub fn run_ocr(ctx: &Arc<AppCtx>, source_id: &str, page_numbers: Option<Vec<i64>>, dpi: Option<i64>) -> AppResult<OcrJobSnapshot> {
    let source = ctx.with_db(|conn| source_repo::require_source(conn, source_id))?;
    if source.page_count <= 0 {
        return Err(AppError::validation("该 PDF 尚未完成预检，无法确定页数"));
    }
    if resolve_worker(ctx).is_none() {
        return Err(AppError::new("ocr_unavailable", "未找到可用的 OCR 组件（打包资源 ocr_worker.exe 或开发环境 worker/ocr/src/ocr_worker.py）"));
    }
    let (pages, dpi_value) = ctx.with_db(|conn| {
        let s = settings_service::load(conn)?;
        let dpi_value = dpi.unwrap_or(s.ocr_dpi).clamp(72, 400);
        let pages: Vec<i64> = match &page_numbers {
            Some(list) if !list.is_empty() => {
                let mut v: Vec<i64> = list.iter().copied().filter(|p| *p >= 1 && *p <= source.page_count).collect();
                v.sort();
                v.dedup();
                if v.is_empty() {
                    return Err(AppError::validation(format!("所选页码超出 PDF 范围（1~{} 页）", source.page_count)));
                }
                v
            }
            _ => {
                // 默认：没有文本层的页（含空白页）
                let rows = source_repo::list_page_texts(conn, source_id)?;
                let mut v = Vec::new();
                for p in 1..=source.page_count {
                    let has_text = rows.iter().any(|r| r.page_number == p && r.char_count >= import_service::MIN_TEXT_PAGE_CHARS);
                    if !has_text {
                        v.push(p);
                    }
                }
                if v.is_empty() {
                    return Err(AppError::validation("所有页面都已有文本层，无需 OCR"));
                }
                v
            }
        };
        Ok((pages, dpi_value))
    })?;

    let now = now_utc();
    let job = ocr_repo::OcrJobRow {
        id: new_id(),
        source_id: source_id.to_string(),
        status: OcrJobStatus::Pending,
        page_numbers: pages.clone(),
        total_pages: pages.len() as i64,
        completed_pages: 0,
        failed_pages: 0,
        current_page: None,
        error_code: None,
        error_message: None,
        created_at: now.clone(),
        updated_at: now,
        finished_at: None,
    };
    let snapshot = job.to_snapshot();
    ctx.with_db(|conn| ocr_repo::insert_job(conn, &job))?;

    let ctx2 = ctx.clone();
    let job_id = job.id.clone();
    tokio::spawn(async move {
        let cancel = ctx2.ocr.register(&job_id);
        let res = run_ocr_job_inner(&ctx2, &job_id, dpi_value, &cancel).await;
        ctx2.ocr.unregister(&job_id);
        if let Err(e) = res {
            let _ = ctx2.with_db(|conn| {
                if let Some(mut j) = ocr_repo::get_job(conn, &job_id)? {
                    j.status = OcrJobStatus::Failed;
                    j.error_code = Some(e.code.clone());
                    j.error_message = Some(e.user_message.clone());
                    j.finished_at = Some(now_utc());
                    j.updated_at = now_utc();
                    ocr_repo::update_job(conn, &j)?;
                }
                Ok(())
            });
        }
    });
    Ok(snapshot)
}

async fn run_ocr_job_inner(ctx: &Arc<AppCtx>, job_id: &str, dpi: i64, cancel: &Arc<AtomicBool>) -> AppResult<()> {
    let (mut job, source, settings) = ctx.with_db(|conn| {
        let job = ocr_repo::get_job(conn, job_id)?.ok_or_else(|| AppError::not_found("OCR 任务"))?;
        let source = source_repo::require_source(conn, &job.source_id)?;
        let settings = settings_service::load(conn)?;
        Ok((job, source, settings))
    })?;
    let pdf_path = import_service::source_file_path(ctx, &source.id)?;
    let worker = resolve_worker(ctx).ok_or_else(|| AppError::new("ocr_unavailable", "未找到可用的 OCR 组件"))?;

    job.status = OcrJobStatus::Running;
    job.error_code = None;
    job.error_message = None;
    job.updated_at = now_utc();
    ctx.with_db(|conn| ocr_repo::update_job(conn, &job))?;

    let request = WorkerRequest {
        protocol_version: OCR_PROTOCOL_VERSION,
        op: "ocr",
        job_id: job_id.to_string(),
        source_id: source.id.clone(),
        pdf_path: Some(pdf_path.to_string_lossy().to_string()),
        page_numbers: job.page_numbers.clone(),
        dpi,
        confidence_threshold: settings.ocr_confidence_threshold,
        min_chars: import_service::MIN_TEXT_PAGE_CHARS,
        garble_threshold: 0.08,
        image_paths: None,
        out_dir: None,
    };
    let mut line = serde_json::to_string(&request)?;
    line.push('\n');

    let mut child = build_child(&worker)
        .spawn()
        .map_err(|_| AppError::new("ocr_worker_spawn_failed", "无法启动 OCR 组件（请检查 Python/RapidOCR 环境或 worker 可执行文件）"))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(line.as_bytes()).await;
        drop(stdin);
    }
    let stdout = child.stdout.take().ok_or_else(|| AppError::internal("无法读取 OCR 组件输出"))?;
    let mut lines = BufReader::new(stdout).lines();
    let mut stderr_handle = child.stderr.take();

    let mut cancelled = false;
    let mut done_received = false;
    let mut done_failed: Option<i64> = None;
    let mut fatal: Option<(String, String)> = None;
    let mut completed: i64 = 0;
    let mut failed: i64 = 0;
    let mut last_page_error: Option<String> = None;

    loop {
        tokio::select! {
            line_res = lines.next_line() => {
                match line_res {
                    Ok(Some(raw)) => {
                        let raw = raw.trim().to_string();
                        if raw.is_empty() { continue; }
                        match serde_json::from_str::<WorkerEvent>(&raw) {
                            Ok(WorkerEvent::Started { .. }) => {}
                            Ok(WorkerEvent::Progress { completed_pages, current_page }) => {
                                if let Some(c) = completed_pages { job.completed_pages = c; }
                                if let Some(p) = current_page { job.current_page = Some(p); }
                                job.updated_at = now_utc();
                                let _ = ctx.with_db(|conn| ocr_repo::update_job(conn, &job));
                            }
                            Ok(WorkerEvent::PageResult { page_number, text, blocks, avg_confidence, char_count, garbled_ratio, quality, quality_reasons }) => {
                                let text = text.unwrap_or_else(|| blocks.iter().map(|b| b.text.clone()).collect::<Vec<_>>().join("\n"));
                                let ocr_blocks: Vec<OcrBlock> = blocks.into_iter().map(|b| {
                                    let bx = b.r#box.and_then(|v| if v.len() == 4 { Some([v[0], v[1], v[2], v[3]]) } else { None });
                                    OcrBlock { text: b.text, confidence: b.confidence, r#box: bx }
                                }).collect();
                                let quality: &str = match quality.as_str() { "good" | "fair" | "poor" => quality.as_str(), _ => "poor" };
                                let result = OcrPageResult {
                                    page_number,
                                    text: text.clone(),
                                    blocks: ocr_blocks,
                                    avg_confidence,
                                    char_count,
                                    garbled_ratio,
                                    quality: quality.to_string(),
                                    quality_reasons,
                                    from_cache: false,
                                    updated_at: now_utc(),
                                };
                                let _ = ctx.with_db(|conn| {
                                    ocr_repo::upsert_page_result(conn, &source.id, &result)?;
                                    source_repo::upsert_ocr_page_text(conn, &source.id, page_number, &text, avg_confidence, quality)?;
                                    Ok(())
                                });
                                completed += 1;
                                job.completed_pages = completed;
                                job.current_page = Some(page_number);
                                job.updated_at = now_utc();
                                let _ = ctx.with_db(|conn| ocr_repo::update_job(conn, &job));
                            }
                            Ok(WorkerEvent::Done { completed_pages, failed_pages }) => {
                                done_received = true;
                                done_failed = failed_pages;
                                if let Some(c) = completed_pages { completed = c; job.completed_pages = c; }
                            }
                            Ok(WorkerEvent::Error { code, message, page_number }) => {
                                if let Some(p) = page_number {
                                    failed += 1;
                                    last_page_error = Some(sanitize_secret_text(&message));
                                    job.failed_pages = failed;
                                    job.current_page = Some(p);
                                    job.updated_at = now_utc();
                                    let _ = ctx.with_db(|conn| ocr_repo::update_job(conn, &job));
                                } else {
                                    fatal = Some((code.clone(), sanitize_secret_text(&message)));
                                }
                            }
                            Ok(WorkerEvent::PageImage { .. }) => {}
                            Err(_) => {
                                // 忽略无法解析的行（如第三方库输出到 stdout 的杂讯）
                            }
                        }
                    }
                    _ => break,
                }
            }
            _ = tokio::time::sleep(Duration::from_millis(120)) => {
                if cancel.load(Ordering::SeqCst) {
                    cancelled = true;
                    let _ = child.kill().await;
                    break;
                }
            }
        }
    }

    let status = tokio::time::timeout(Duration::from_secs(5), child.wait()).await.ok().and_then(|r| r.ok());
    let exit_ok = status.map(|s| s.success()).unwrap_or(false);
    let mut stderr_tail = String::new();
    if let Some(mut se) = stderr_handle.take() {
        use tokio::io::AsyncReadExt;
        let mut buf = Vec::new();
        let _ = tokio::time::timeout(Duration::from_millis(300), se.read_to_end(&mut buf)).await;
        let s = String::from_utf8_lossy(&buf).trim().to_string();
        stderr_tail = sanitize_secret_text(&s).chars().rev().take(240).collect::<String>().chars().rev().collect();
    }

    job.completed_pages = completed;
    job.failed_pages = done_failed.unwrap_or(failed).max(failed);
    job.updated_at = now_utc();
    if cancelled {
        job.status = OcrJobStatus::Cancelled;
        job.error_code = Some("cancelled".into());
        job.error_message = Some("OCR 已取消，已完成的页已保存，可重新运行未完成页".into());
        job.finished_at = Some(now_utc());
    } else if let Some((code, msg)) = fatal {
        job.status = if completed > 0 { OcrJobStatus::Partial } else { OcrJobStatus::Failed };
        job.error_code = Some(code);
        job.error_message = Some(msg);
        job.finished_at = Some(now_utc());
    } else if done_received && job.failed_pages == 0 && exit_ok {
        job.status = OcrJobStatus::Succeeded;
        job.current_page = None;
        job.finished_at = Some(now_utc());
    } else if job.failed_pages > 0 {
        job.status = if completed > 0 { OcrJobStatus::Partial } else { OcrJobStatus::Failed };
        job.error_code = Some("ocr_pages_failed".into());
        job.error_message = Some(format!(
            "OCR 有 {} 页失败（成功 {} 页）：{}",
            job.failed_pages,
            completed,
            last_page_error.clone().unwrap_or_else(|| "详见逐页结果".into())
        ));
        job.finished_at = Some(now_utc());
    } else if completed > 0 {
        job.status = OcrJobStatus::Partial;
        job.error_code = Some("ocr_partial".into());
        job.error_message = Some(format!("部分页面 OCR 失败（或解析未完成）：成功 {} 页，失败 {} 页", completed, job.failed_pages));
        job.finished_at = Some(now_utc());
    } else {
        job.status = OcrJobStatus::Failed;
        job.error_code = Some((if exit_ok { "ocr_no_result" } else { "ocr_worker_crashed" }).to_string());
        job.error_message = Some(format!("OCR 组件异常退出{}", if stderr_tail.is_empty() { String::new() } else { format!("：{stderr_tail}") }));
        job.finished_at = Some(now_utc());
    }
    ctx.with_db(|conn| ocr_repo::update_job(conn, &job))?;
    Ok(())
}

pub fn get_ocr_job(ctx: &AppCtx, job_id: &str) -> AppResult<OcrJobSnapshot> {
    ctx.with_db(|conn| {
        let job = ocr_repo::get_job(conn, job_id)?.ok_or_else(|| AppError::not_found("OCR 任务"))?;
        Ok(job.to_snapshot())
    })
}

pub fn get_latest_ocr_job(ctx: &AppCtx, source_id: &str) -> AppResult<Option<OcrJobSnapshot>> {
    ctx.with_db(|conn| Ok(ocr_repo::latest_job(conn, source_id)?.map(|j| j.to_snapshot())))
}

pub fn cancel_ocr_job(ctx: &AppCtx, job_id: &str) -> AppResult<OcrJobSnapshot> {
    let signalled = ctx.ocr.cancel(job_id);
    ctx.with_db(|conn| {
        let mut job = ocr_repo::get_job(conn, job_id)?.ok_or_else(|| AppError::not_found("OCR 任务"))?;
        if !signalled && matches!(job.status, OcrJobStatus::Pending | OcrJobStatus::Running) {
            job.status = OcrJobStatus::Cancelled;
            job.error_code = Some("cancelled".into());
            job.error_message = Some("OCR 已取消".into());
            job.finished_at = Some(now_utc());
            job.updated_at = now_utc();
            ocr_repo::update_job(conn, &job)?;
        }
        Ok(job.to_snapshot())
    })
}

pub fn list_ocr_pages(ctx: &AppCtx, source_id: &str) -> AppResult<Vec<OcrPageResult>> {
    ctx.with_db(|conn| {
        let _ = source_repo::require_source(conn, source_id)?;
        ocr_repo::list_page_results(conn, source_id)
    })
}

// ---------------------------------------------------------------------------
// 页面渲染（供视觉补跑使用；由同一 worker 的 render 操作完成）
// ---------------------------------------------------------------------------

pub async fn render_pages_png(ctx: &AppCtx, pdf_path: &Path, pages: &[i64], dpi: i64) -> AppResult<Vec<(i64, Vec<u8>)>> {
    if pages.is_empty() {
        return Ok(vec![]);
    }
    let worker = resolve_worker(ctx).ok_or_else(|| AppError::new("ocr_unavailable", "未找到本地 OCR/渲染组件，视觉补跑不可用"))?;
    let out_dir: PathBuf = ctx.data_paths().temp_dir.join(format!("render-{}", new_id()));
    std::fs::create_dir_all(&out_dir)?;
    let request = WorkerRequest {
        protocol_version: OCR_PROTOCOL_VERSION,
        op: "render",
        job_id: new_id(),
        source_id: String::new(),
        pdf_path: Some(pdf_path.to_string_lossy().to_string()),
        page_numbers: pages.to_vec(),
        dpi: dpi.clamp(72, 300),
        confidence_threshold: 0.0,
        min_chars: 0,
        garble_threshold: 1.0,
        image_paths: None,
        out_dir: Some(out_dir.to_string_lossy().to_string()),
    };
    let mut line = serde_json::to_string(&request)?;
    line.push('\n');
    let run = async {
        let mut child = build_child(&worker).spawn().map_err(|_| AppError::new("ocr_worker_spawn_failed", "无法启动本地渲染组件"))?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(line.as_bytes()).await;
            drop(stdin);
        }
        let stdout = child.stdout.take().ok_or_else(|| AppError::internal("无法读取渲染组件输出"))?;
        let mut lines = BufReader::new(stdout).lines();
        let mut images: Vec<(i64, String)> = Vec::new();
        let mut fatal: Option<(String, String)> = None;
        while let Ok(Some(raw)) = lines.next_line().await {
            match serde_json::from_str::<WorkerEvent>(raw.trim()) {
                Ok(WorkerEvent::PageImage { page_number, path }) => images.push((page_number, path)),
                Ok(WorkerEvent::Error { code, message, .. }) => fatal = Some((code, message)),
                Ok(WorkerEvent::Done { .. }) => {}
                _ => {}
            }
        }
        let _ = child.wait().await;
        if let Some((code, msg)) = fatal {
            return Err(AppError::new(&code, msg));
        }
        Ok::<Vec<(i64, String)>, AppError>(images)
    };
    let result = tokio::time::timeout(Duration::from_secs(180), run)
        .await
        .map_err(|_| AppError::new("render_timeout", "页面渲染超时"))??;
    let mut out = Vec::new();
    for (page, path) in result {
        let bytes = std::fs::read(&path).map_err(|_| AppError::new("render_failed", "读取渲染后的页面图失败"))?;
        out.push((page, bytes));
    }
    let _ = std::fs::remove_dir_all(&out_dir);
    out.sort_by_key(|(p, _)| *p);
    Ok(out)
}

/// 等待 OCR 任务进入终态（测试辅助）
pub async fn wait_for_ocr_job(ctx: &AppCtx, job_id: &str, timeout: Duration) -> AppResult<OcrJobSnapshot> {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        let snap = get_ocr_job(ctx, job_id)?;
        if matches!(snap.status, OcrJobStatus::Succeeded | OcrJobStatus::Partial | OcrJobStatus::Failed | OcrJobStatus::Cancelled) {
            return Ok(snap);
        }
        if tokio::time::Instant::now() >= deadline {
            return Ok(snap);
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
}
