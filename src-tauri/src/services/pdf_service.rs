//! PDF 文本层抽取与页信息（不联网、不调用模型）。
//!
//! 抽取策略：
//! 1. 首选本地 worker（PyMuPDF，随 OCR worker 一起打包/开发环境由 CPA_OCR_PYTHON 提供）—— 支持 UniGB/Identity-H 等中文 CMap；
//! 2. worker 不可用时退回纯 Rust 的 pdf-extract（catch_unwind 包裹，避免第三方 crate 对未知编码 panic 影响主进程）；
//!    若 pdf-extract 也不支持该 PDF 的编码，返回 `pdf_text_extract_failed` 并提示检查 OCR 组件。

use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Command, Stdio};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::sync::mpsc;
use std::time::Duration;

use crate::context::AppCtx;
use crate::error::{AppError, AppResult};
use crate::services::ocr_service;

pub const PDF_EXTRACT_TIMEOUT_SECS: u64 = 120;

fn looks_like_pdf(bytes: &[u8]) -> bool {
    bytes.len() >= 8 && bytes.starts_with(b"%PDF-")
}

fn contains_subslice(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() || haystack.len() < needle.len() {
        return false;
    }
    haystack.windows(needle.len()).any(|w| w == needle)
}

fn map_extract_error(msg: &str, bytes: &[u8]) -> AppError {
    let lower = msg.to_lowercase();
    if contains_subslice(bytes, b"/Encrypt") || lower.contains("encrypt") || lower.contains("decrypt") || lower.contains("password") || lower.contains("密码") {
        AppError::new("pdf_encrypted", "该 PDF 已加密，请先在原软件中移除密码后再导入")
    } else {
        AppError::new("pdf_corrupt", "PDF 文件已损坏或格式不受支持，无法读取文本")
    }
}

/// 纯 Rust 回退：pdf-extract（对未知编码会 panic → catch_unwind）。
pub fn extract_with_rust_fallback(bytes: &[u8]) -> AppResult<Vec<String>> {
    if !looks_like_pdf(bytes) {
        return Err(AppError::new("pdf_corrupt", "文件不是有效的 PDF（缺少 PDF 文件头）"));
    }
    if contains_subslice(bytes, b"/Encrypt") {
        return Err(AppError::new("pdf_encrypted", "该 PDF 已加密，请先在原软件中移除密码后再导入"));
    }
    let result = std::panic::catch_unwind(|| pdf_extract::extract_text_from_mem_by_pages(bytes));
    match result {
        Ok(Ok(pages)) => {
            if pages.is_empty() {
                Err(AppError::new("pdf_corrupt", "PDF 没有可读取的页面"))
            } else {
                Ok(pages)
            }
        }
        Ok(Err(e)) => Err(map_extract_error(&format!("{e:?} {e}"), bytes)),
        Err(_panic) => Err(AppError::new(
            "pdf_text_extract_failed",
            "该 PDF 使用了内置文本抽取器暂不支持的编码；请确认 OCR 组件可用（设置中可指定 worker 路径或环境变量 CPA_OCR_PYTHON），再重新导入",
        )),
    }
}

/// 通过本地 worker（PyMuPDF）同步抽取全部页文本。返回 None 表示 worker 不可用（可回退）。
fn extract_via_worker(ctx: &AppCtx, path: &Path) -> Option<AppResult<Vec<String>>> {
    let cmd = ocr_service::resolve_worker(ctx)?;
    let request = serde_json::json!({
        "protocolVersion": ocr_service::OCR_PROTOCOL_VERSION,
        "op": "extract_text",
        "jobId": uuid::Uuid::new_v4().to_string(),
        "pdfPath": path.to_string_lossy(),
    });
    let mut child = Command::new(&cmd.program)
        .args(&cmd.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .creation_flags(0x0800_0000)
        .spawn()
        .ok()?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(request.to_string().as_bytes());
        let _ = stdin.write_all(b"\n");
        drop(stdin);
    }
    let stdout = child.stdout.take()?;
    let (tx, rx) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        let mut collected = String::new();
        for line in reader.lines().map_while(|l| l.ok()) {
            collected.push_str(&line);
            collected.push('\n');
        }
        let _ = tx.send(collected);
    });
    let output = match rx.recv_timeout(Duration::from_secs(PDF_EXTRACT_TIMEOUT_SECS)) {
        Ok(s) => s,
        Err(_) => {
            let _ = child.kill();
            return Some(Err(AppError::new("pdf_extract_timeout", "PDF 文本抽取超时，请重试")));
        }
    };
    let _ = child.wait();
    // 解析事件
    let mut pages: Vec<(i64, String)> = Vec::new();
    let mut seen_started = false;
    let mut worker_error: Option<(String, String)> = None;
    for line in output.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else { continue };
        match v.get("type").and_then(|t| t.as_str()) {
            Some("started") => seen_started = true,
            Some("page_text") => {
                let p = v.get("pageNumber").and_then(|x| x.as_i64()).unwrap_or(0);
                let t = v.get("text").and_then(|x| x.as_str()).unwrap_or("").to_string();
                pages.push((p, t));
            }
            Some("error") => {
                let code = v.get("code").and_then(|x| x.as_str()).unwrap_or("pdf_corrupt").to_string();
                let msg = v.get("message").and_then(|x| x.as_str()).unwrap_or("PDF 解析失败").to_string();
                worker_error = Some((code, msg));
            }
            _ => {}
        }
    }
    if let Some((code, msg)) = worker_error {
        // worker 给出了明确错误（加密/损坏/协议）
        return Some(Err(AppError::new(&code, msg)));
    }
    if !seen_started || pages.is_empty() {
        // worker 输出异常（例如解释器缺少 pymupdf）：放弃该路径，交由回退处理
        return None;
    }
    pages.sort_by_key(|(p, _)| *p);
    // 保证页号连续 1..=max
    let max_page = pages.last().map(|(p, _)| *p).unwrap_or(0);
    let mut out: Vec<String> = vec![String::new(); max_page.max(0) as usize];
    for (p, t) in pages {
        if p >= 1 {
            out[(p - 1) as usize] = t;
        }
    }
    Some(Ok(out))
}

/// 从磁盘 PDF 抽取每页文本（顺序即 1-based 页码）。加密或损坏文件返回明确错误码。
pub fn extract_pages(ctx: &AppCtx, path: &Path) -> AppResult<Vec<String>> {
    let bytes = std::fs::read(path).map_err(|_| AppError::new("pdf_unreadable", "无法读取 PDF 文件（文件不存在或没有权限）"))?;
    if !looks_like_pdf(&bytes) {
        return Err(AppError::new("pdf_corrupt", "文件不是有效的 PDF（缺少 PDF 文件头）"));
    }
    if let Some(res) = extract_via_worker(ctx, path) {
        return res;
    }
    extract_with_rust_fallback(&bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn fixture(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("tests").join("fixtures").join("pdf").join(name)
    }

    #[test]
    fn rust_fallback_extracts_ascii_pdf() {
        let pages = extract_with_rust_fallback(&std::fs::read(fixture("english_two_pages.pdf")).unwrap()).unwrap();
        assert_eq!(pages.len(), 2);
        assert!(pages[0].to_lowercase().contains("cash"));
    }

    #[test]
    fn rust_fallback_never_panics_on_unsupported_cmap() {
        // text_question.pdf 使用 PyMuPDF 的 UniGB-UTF16-H 编码，pdf-extract 会 panic —— 必须被捕获并转为可见错误
        let res = extract_with_rust_fallback(&std::fs::read(fixture("text_question.pdf")).unwrap());
        match res {
            Ok(pages) => assert_eq!(pages.len(), 4),
            Err(e) => {
                assert_eq!(e.code, "pdf_text_extract_failed");
                assert!(e.user_message.contains("OCR 组件"));
            }
        }
    }

    #[test]
    fn rust_fallback_detects_encrypted_and_corrupt() {
        let err = extract_with_rust_fallback(&std::fs::read(fixture("encrypted.pdf")).unwrap()).unwrap_err();
        assert_eq!(err.code, "pdf_encrypted");
        let err = extract_with_rust_fallback(&std::fs::read(fixture("corrupt.pdf")).unwrap()).unwrap_err();
        assert_eq!(err.code, "pdf_corrupt");
        let err = extract_with_rust_fallback(b"hello").unwrap_err();
        assert_eq!(err.code, "pdf_corrupt");
    }
}
