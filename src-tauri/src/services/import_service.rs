//! 资料导入、预检、切章与原页读取。

use std::path::{Path, PathBuf};

use regex::Regex;
use sha2::{Digest, Sha256};

use crate::context::AppCtx;
use crate::domain::*;
use crate::error::{AppError, AppResult};
use crate::repositories::{catalog_repo, source_repo};
use crate::services::pdf_service;

/// 一页至少需要多少个非空白字符才算“有文本层”
pub const MIN_TEXT_PAGE_CHARS: i64 = 12;

fn sha256_file_bytes(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    hex::encode(h.finalize())
}

pub fn sanitize_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if "\\/:*?\"<>|\0\r\n\t".contains(c) { '_' } else { c })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').to_string();
    if trimmed.is_empty() {
        "document.pdf".to_string()
    } else {
        trimmed
    }
}

/// 解析 data_root 内的相对路径，拒绝任何越界访问（只允许访问 data root 内已导入文件）。
pub fn resolve_in_data_root(root: &Path, rel: &str) -> AppResult<PathBuf> {
    if rel.contains("..") || Path::new(rel).is_absolute() {
        return Err(AppError::new("path_forbidden", "拒绝访问数据目录之外的路径"));
    }
    let full = root.join(rel);
    Ok(full)
}

/// 返回某 source 对应磁盘文件路径（只允许 data root 内已导入的文件）
pub fn source_file_path(ctx: &AppCtx, source_id: &str) -> AppResult<PathBuf> {
    let rel = ctx.with_db(|conn| Ok(source_repo::stored_rel_path(conn, source_id)?))?
        .ok_or_else(|| AppError::not_found("资料文件"))?;
    let path = resolve_in_data_root(&ctx.data_root(), &rel)?;
    if !path.exists() {
        return Err(AppError::new("source_file_missing", "资料文件不在数据目录中，请重新导入"));
    }
    Ok(path)
}

fn classify(text_pages: i64, total: i64) -> DocumentType {
    if total <= 0 || text_pages == 0 {
        DocumentType::Scanned
    } else if text_pages >= total {
        DocumentType::Text
    } else {
        DocumentType::Mixed
    }
}

fn char_count(text: &str) -> i64 {
    text.chars().filter(|c| !c.is_whitespace()).count() as i64
}

/// 导入 PDF：校验 → 抽取文本 → 复制到 data root/sources → 写库。加密/损坏文件在写盘前被拒绝。
pub fn import_source(ctx: &AppCtx, path: &str, material_id: &str, role: SourceRole) -> AppResult<SourceDocumentDto> {
    let material = ctx.with_db(|conn| catalog_repo::require_material(conn, material_id))?;
    let _ = material;
    let src_path = Path::new(path);
    let meta = std::fs::metadata(src_path).map_err(|_| AppError::new("file_not_found", "找不到所选文件，请检查路径"))?;
    if !meta.is_file() {
        return Err(AppError::validation("所选路径不是文件"));
    }
    let ext = src_path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if ext != "pdf" {
        return Err(AppError::new("unsupported_file", "仅支持导入 .pdf 文件"));
    }
    let file_name = src_path.file_name().and_then(|n| n.to_str()).unwrap_or("document.pdf").to_string();
    let bytes = std::fs::read(src_path).map_err(|_| AppError::new("file_not_found", "无法读取所选文件"))?;
    // 校验并抽取文本（加密/损坏在此直接返回明确错误码，不落库、不写盘）
    let pages = pdf_service::extract_pages(ctx, src_path)?;
    let page_count = pages.len() as i64;

    let sha = sha256_file_bytes(&bytes);
    let safe_name = sanitize_file_name(&file_name);
    let rel_path = format!("sources/{}/{}", &sha[..16], safe_name);
    let abs_path = ctx.data_root().join(&rel_path);
    if let Some(parent) = abs_path.parent() {
        std::fs::create_dir_all(parent).map_err(|_| AppError::io("无法创建资料存储目录"))?;
    }
    // 同一内容重复导入时覆盖为一致内容
    if !abs_path.exists() || std::fs::metadata(&abs_path).map(|m| m.len() as usize != bytes.len()).unwrap_or(true) {
        std::fs::write(&abs_path, &bytes).map_err(|_| AppError::io("复制 PDF 到数据目录失败"))?;
    }

    let text_pages = pages.iter().filter(|p| char_count(p) >= MIN_TEXT_PAGE_CHARS).count() as i64;
    let doc_type = classify(text_pages, page_count);

    let source = ctx.with_db(|conn| {
        let dto = source_repo::insert_source(
            conn,
            &source_repo::NewSource {
                material_id,
                role,
                file_name: &file_name,
                stored_rel_path: &rel_path,
                sha256: &sha,
                byte_size: bytes.len() as i64,
                page_count,
                document_type: doc_type,
                encrypted: false,
            },
        )?;
        source_repo::upsert_native_page_texts(conn, &dto.id, &pages)?;
        Ok(dto)
    })?;
    Ok(source)
}

#[derive(Debug, Clone)]
struct RawAnswerlessPage {
    page_number: i64,
    text: String,
}

fn extract_toc_candidates(pages: &[RawAnswerlessPage], page_count: i64) -> Vec<TocCandidate> {
    let mut out: Vec<TocCandidate> = Vec::new();
    let toc_re = Regex::new(r"^(.+?)[\s.．·…\-—]{2,}(\d{1,3})\s*$").unwrap();
    let chapter_re = Regex::new(r"^\s*(第[一二三四五六七八九十百千零〇\d]+[章篇部]|Chapter\s+\d+)").unwrap();
    let heading_re = Regex::new(r"^\s*([一二三四五六七八九十]+[、.]\s*.*)$").unwrap();
    // 1) 目录页条目
    for p in pages.iter().take(20) {
        let looks_like_toc = p.text.contains("目录") || p.text.contains("目 录");
        if !looks_like_toc {
            continue;
        }
        for line in p.text.lines() {
            if let Some(cap) = toc_re.captures(line) {
                let title = cap[1].trim().trim_matches(|c: char| ".．·…—- ".contains(c)).trim().to_string();
                let num: i64 = cap[2].parse().unwrap_or(0);
                if title.chars().count() >= 2 && num >= 1 && num <= page_count {
                    if !out.iter().any(|c| c.page_start == num && c.title == title) {
                        out.push(TocCandidate { title, page_start: num, confidence: 0.85 });
                    }
                }
            }
        }
    }
    // 2) 正文中的章节起始标题
    for p in pages {
        for line in p.text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            // 目录页条目（"第一章 xxx .... 2"）不是正文标题，避免把目录行当成 page=1 的章节起点
            if toc_re.is_match(trimmed) || trimmed.chars().last().map(|c| c.is_ascii_digit()).unwrap_or(false) {
                continue;
            }
            if chapter_re.is_match(trimmed) && trimmed.chars().count() <= 40 {
                if !out.iter().any(|c| c.page_start == p.page_number && c.title == trimmed) {
                    out.push(TocCandidate { title: trimmed.to_string(), page_start: p.page_number, confidence: 0.6 });
                }
                break;
            }
            if heading_re.is_match(trimmed) && trimmed.chars().count() <= 40 {
                // 只记录一、二级标题作为弱候选
                if !out.iter().any(|c| c.page_start == p.page_number && c.title == trimmed) && out.len() < 60 {
                    out.push(TocCandidate { title: trimmed.to_string(), page_start: p.page_number, confidence: 0.35 });
                }
                break;
            }
        }
    }
    out.sort_by(|a, b| a.page_start.cmp(&b.page_start).then(a.confidence.partial_cmp(&b.confidence).unwrap_or(std::cmp::Ordering::Equal)));
    // 同页只保留置信度最高的一个候选
    let mut dedup: Vec<TocCandidate> = Vec::new();
    for c in out {
        if let Some(last) = dedup.last_mut() {
            if last.page_start == c.page_start {
                if c.confidence > last.confidence {
                    *last = c;
                }
                continue;
            }
        }
        dedup.push(c);
    }
    dedup
}

/// 预检：逐页文本量、类型判断（text/scanned/mixed）、目录候选、warning。本地运行、不花 token。
pub fn preflight_source(ctx: &AppCtx, source_id: &str) -> AppResult<PreflightReport> {
    let source = ctx.with_db(|conn| source_repo::require_source(conn, source_id))?;
    let path = source_file_path(ctx, source_id)?;
    let pages = pdf_service::extract_pages(ctx, &path)?;
    let page_count = pages.len() as i64;

    ctx.with_db(|conn| source_repo::upsert_native_page_texts(conn, source_id, &pages))?;
    let rows = ctx.with_db(|conn| source_repo::list_page_texts(conn, source_id))?;

    let mut pages_info: Vec<PageTextInfo> = Vec::with_capacity(rows.len());
    let mut warnings: Vec<WarningCode> = Vec::new();
    let mut messages: Vec<String> = Vec::new();
    let mut total_chars = 0i64;
    let mut text_pages = 0i64;
    let mut empty_pages = 0i64;
    for row in &rows {
        let cc = row.char_count;
        let has_text = cc >= MIN_TEXT_PAGE_CHARS;
        total_chars += cc;
        if has_text {
            text_pages += 1;
        } else {
            empty_pages += 1;
            if !warnings.contains(&WarningCode::LowOcrQuality) {
                warnings.push(WarningCode::LowOcrQuality);
            }
            if cc == 0 {
                messages.push(format!("第 {} 页没有可抽取的文本（可能是扫描页或空白页），需要本地 OCR 或视觉解析", row.page_number));
            } else {
                messages.push(format!("第 {} 页仅抽取到 {} 个字符，文本量偏低，请核对是否为扫描页", row.page_number, cc));
            }
        }
        if row.from_ocr && row.ocr_quality_label.as_deref() == Some("poor") {
            if !warnings.contains(&WarningCode::LowOcrQuality) {
                warnings.push(WarningCode::LowOcrQuality);
            }
            messages.push(format!("第 {} 页 OCR 质量较差，建议人工核对或使用视觉模型补跑", row.page_number));
        }
        pages_info.push(PageTextInfo { page_number: row.page_number, char_count: cc, has_text, from_ocr: row.from_ocr, ocr_quality: row.ocr_quality });
    }
    if page_count == 0 {
        return Err(AppError::new("pdf_corrupt", "PDF 没有页面"));
    }
    let doc_type = classify(text_pages, page_count);
    if doc_type == DocumentType::Scanned {
        messages.insert(0, "整份 PDF 未检测到文本层，属于扫描版：请先运行本地 OCR（识别 → 解析）".to_string());
    } else if doc_type == DocumentType::Mixed {
        messages.insert(0, format!("混合版 PDF：{} 页有文本层，{} 页没有文本层", text_pages, empty_pages));
    }

    let raw_pages: Vec<RawAnswerlessPage> = rows.iter().map(|r| RawAnswerlessPage { page_number: r.page_number, text: r.text.clone() }).collect();
    let toc_candidates = extract_toc_candidates(&raw_pages, page_count);

    let report = PreflightReport {
        source_id: source_id.to_string(),
        page_count,
        encrypted: false,
        document_type: doc_type,
        total_chars,
        text_pages,
        empty_pages,
        pages: pages_info,
        toc_candidates,
        warnings,
        warning_messages: messages,
    };
    ctx.with_db(|conn| source_repo::update_source_analysis(conn, source_id, page_count, doc_type, false, &report))?;
    let _ = source;
    Ok(report)
}

/// 保存用户确认/调整后的章节页码边界。已有题目或解析任务的章节不会被静默删除。
pub fn save_chapter_ranges(ctx: &AppCtx, source_id: &str, ranges: &[ChapterRangeInput]) -> AppResult<Vec<ChapterDto>> {
    if ranges.is_empty() {
        return Err(AppError::validation("至少需要一个章节范围"));
    }
    let source = ctx.with_db(|conn| source_repo::require_source(conn, source_id))?;
    if source.role == SourceRole::Answer {
        return Err(AppError::validation("答案册不支持切章，请使用题目册或混排 PDF 切章"));
    }
    let material_id = source.material_id.clone();
    for (i, r) in ranges.iter().enumerate() {
        if r.title.trim().is_empty() {
            return Err(AppError::validation(format!("第 {} 个章节缺少标题", i + 1)));
        }
        if r.page_start < 1 || r.page_end < r.page_start {
            return Err(AppError::validation(format!("「{}」页码范围无效（页码从 1 开始且结束页不小于起始页）", r.title)));
        }
        if source.page_count > 0 && r.page_end > source.page_count {
            return Err(AppError::validation(format!(
                "「{}」结束页 {} 超出 PDF 总页数（{} 页）",
                r.title, r.page_end, source.page_count
            )));
        }
    }
    let result = ctx.with_db(|conn| {
        let tx = conn.unchecked_transaction()?;
        let existing = catalog_repo::list_chapters(&tx, &material_id)?;
        let mut final_ids: Vec<String> = Vec::new();
        for (i, r) in ranges.iter().enumerate() {
            if i < existing.len() {
                let cur = &existing[i];
                if cur.title != r.title.trim() || cur.page_start != r.page_start || cur.page_end != r.page_end {
                    catalog_repo::update_chapter_range(&tx, &cur.id, &r.title, r.page_start, r.page_end)?;
                }
                final_ids.push(cur.id.clone());
            } else {
                let created = catalog_repo::create_chapter(&tx, &material_id, &r.title, r.page_start, r.page_end, i as i64)?;
                final_ids.push(created.id);
            }
        }
        // 处理多余的旧章节
        if existing.len() > ranges.len() {
            for extra in &existing[ranges.len()..] {
                let (total, _, _, _, jobs) = catalog_repo::chapter_counts(&tx, &extra.id)?;
                if total > 0 || jobs > 0 {
                    return Err(AppError::conflict(format!(
                        "新章节数（{}）少于现有章节数，且「{}」已包含题目或解析任务，已取消保存以免丢失数据",
                        ranges.len(),
                        extra.title
                    )));
                }
            }
            for extra in &existing[ranges.len()..] {
                catalog_repo::delete_chapter(&tx, &extra.id)?;
            }
        }
        catalog_repo::reorder_chapters(&tx, &material_id, &final_ids)?;
        let chapters = catalog_repo::list_chapters(&tx, &material_id)?;
        tx.commit()?;
        Ok(chapters)
    })?;
    Ok(result)
}

/// 删除资料文件（同时清理 page_texts / preflight；若磁盘文件没有其他 source 引用则一并删除）
pub fn delete_source(ctx: &AppCtx, source_id: &str) -> AppResult<()> {
    let rel = ctx.with_db(|conn| {
        let rel = source_repo::stored_rel_path(conn, source_id)?;
        source_repo::delete_source(conn, source_id)?;
        let still_used: i64 = conn.query_row("SELECT COUNT(*) FROM source_documents WHERE stored_rel_path = ?1", rusqlite::params![rel.clone().unwrap_or_default()], |r| r.get(0))?;
        Ok((rel, still_used))
    })?;
    if let (Some(rel), 0) = rel {
        if let Ok(path) = resolve_in_data_root(&ctx.data_root(), &rel) {
            let _ = std::fs::remove_file(path);
        }
    }
    Ok(())
}

/// 读取源文件字节（前端 PDF.js 使用）
pub fn read_source_bytes(ctx: &AppCtx, source_id: &str) -> AppResult<Vec<u8>> {
    let path = source_file_path(ctx, source_id)?;
    std::fs::read(&path).map_err(|_| AppError::new("source_file_missing", "读取资料文件失败"))
}

/// 取页文本（优先 OCR 结果，其次 PDF 文本层）
pub fn get_page_texts(ctx: &AppCtx, source_id: &str, page_start: i64, page_end: i64) -> AppResult<Vec<(i64, String, bool)>> {
    if page_start < 1 || page_end < page_start {
        return Err(AppError::validation("页码范围无效（页码从 1 开始且结束页不小于起始页）"));
    }
    ctx.with_db(|conn| {
        let _ = source_repo::require_source(conn, source_id)?;
        let rows = source_repo::get_page_texts_range(conn, source_id, page_start, page_end)?;
        Ok(rows.into_iter().map(|r| (r.page_number, r.text, r.from_ocr)).collect())
    })
}
