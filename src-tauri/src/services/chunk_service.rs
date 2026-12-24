//! 按章分块、带页码标记的文本构造与块级缓存 key。

use sha2::{Digest, Sha256};

use crate::domain::ParseJobOptions;
use crate::providers::prompts::{AI_SCHEMA_VERSION, PROMPT_VERSION};
use crate::repositories::source_repo::PageTextRow;

/// 每块最多页数
pub const BLOCK_PAGES: i64 = 4;
/// 防止异常页码范围导致块数爆炸
pub const MAX_BLOCKS: usize = 400;

#[derive(Debug, Clone, PartialEq)]
pub struct ChapterBlock {
    pub block_index: i64,
    pub page_start: i64,
    pub page_end: i64,
    pub text: String,
    pub char_count: i64,
    pub fingerprint: String,
    pub cache_key: String,
    pub missing_text_pages: Vec<i64>,
    pub has_images: bool,
}

pub fn sha256_hex(data: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data.as_bytes());
    hex::encode(hasher.finalize())
}

fn count_chars(text: &str) -> i64 {
    text.chars().filter(|c| !c.is_whitespace()).count() as i64
}

/// 把页范围内的文本整理为带 `=== 第 N 页 ===` 标记的块文本；缺失页补空文本，保证页码连续。
pub fn format_block_text(rows: &[PageTextRow], page_start: i64, page_end: i64) -> String {
    let mut out = String::new();
    for p in page_start..=page_end {
        let text = rows.iter().find(|r| r.page_number == p).map(|r| r.text.as_str()).unwrap_or("");
        out.push_str(&format!("=== 第 {} 页 ===\n{}\n", p, text.trim_end()));
    }
    out
}

/// 缓存 key：覆盖源文件 hash、页范围/文本 hash（fingerprint）、提示词版本、schema 版本、provider/model/参数。
pub fn compute_cache_key(fingerprint: &str, options: &ParseJobOptions, mode_suffix: &str) -> String {
    let raw = format!(
        "{}|{}|{}|{}|{}|{:.2}|{}|{}",
        fingerprint,
        PROMPT_VERSION,
        AI_SCHEMA_VERSION,
        options.provider.trim(),
        options.model.trim(),
        options.temperature,
        options.thinking.as_str(),
        mode_suffix
    );
    sha256_hex(&raw)
}

/// 由页范围构造单个块。`rows` 只需包含范围内的页（可含更多，函数按页码过滤）。
pub fn build_block(
    block_index: i64,
    rows: &[PageTextRow],
    page_start: i64,
    page_end: i64,
    source_sha256: &str,
    options: &ParseJobOptions,
) -> ChapterBlock {
    let text = format_block_text(rows, page_start, page_end);
    let mut char_count = 0i64;
    let mut missing = Vec::new();
    for p in page_start..=page_end {
        let cc = rows.iter().find(|r| r.page_number == p).map(|r| count_chars(&r.text)).unwrap_or(0);
        if cc == 0 {
            missing.push(p);
        }
        char_count += cc;
    }
    let text_hash = sha256_hex(&text);
    let fingerprint = sha256_hex(&format!("{source_sha256}|{page_start}|{page_end}|{text_hash}"));
    let has_images = options.allow_vision && !missing.is_empty();
    let mode_suffix = if has_images { "vision" } else { "text" };
    let cache_key = compute_cache_key(&fingerprint, options, mode_suffix);
    ChapterBlock {
        block_index,
        page_start,
        page_end,
        text,
        char_count,
        fingerprint,
        cache_key,
        missing_text_pages: missing,
        has_images,
    }
}

/// 按章切块：块大小 BLOCK_PAGES，块间重叠 overlap_pages 页（默认 1，可配置 2）。
pub fn build_blocks(
    rows: &[PageTextRow],
    chapter_page_start: i64,
    chapter_page_end: i64,
    source_sha256: &str,
    options: &ParseJobOptions,
) -> Vec<ChapterBlock> {
    let mut out = Vec::new();
    if chapter_page_end < chapter_page_start || chapter_page_start < 1 {
        return out;
    }
    let overlap = options.overlap_pages.clamp(0, 2);
    let mut start = chapter_page_start;
    let mut idx = 0i64;
    loop {
        if out.len() >= MAX_BLOCKS {
            break;
        }
        let end = (start + BLOCK_PAGES - 1).min(chapter_page_end);
        out.push(build_block(idx, rows, start, end, source_sha256, options));
        if end >= chapter_page_end {
            break;
        }
        let next_start = if overlap == 0 { end + 1 } else { end - overlap + 1 };
        start = if next_start > start { next_start } else { start + 1 };
        idx += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(n: i64) -> Vec<PageTextRow> {
        (1..=n)
            .map(|p| PageTextRow { page_number: p, text: format!("第{p}页内容"), char_count: 4, from_ocr: false, ocr_quality: None, ocr_quality_label: None })
            .collect()
    }

    fn opts(overlap: i64) -> ParseJobOptions {
        ParseJobOptions { overlap_pages: overlap, ..Default::default() }
    }

    #[test]
    fn single_block_for_short_chapter() {
        let b = build_blocks(&rows(4), 2, 3, "hash", &opts(1));
        assert_eq!(b.len(), 1);
        assert_eq!((b[0].page_start, b[0].page_end), (2, 3));
        assert!(b[0].text.contains("=== 第 2 页 ==="));
        assert!(b[0].text.contains("=== 第 3 页 ==="));
        assert!(!b[0].text.contains("=== 第 1 页 ==="));
    }

    #[test]
    fn overlap_one_page_by_default() {
        // 章 1..10 页，每块 4 页重叠 1 页：[1-4],[4-7],[7-10]
        let b = build_blocks(&rows(10), 1, 10, "hash", &opts(1));
        let ranges: Vec<(i64, i64)> = b.iter().map(|x| (x.page_start, x.page_end)).collect();
        assert_eq!(ranges, vec![(1, 4), (4, 7), (7, 10)]);
        assert_eq!(b.len(), 3);
        assert_eq!(b[2].block_index, 2);
    }

    #[test]
    fn overlap_two_pages_configurable() {
        let b = build_blocks(&rows(12), 1, 10, "hash", &opts(2));
        let ranges: Vec<(i64, i64)> = b.iter().map(|x| (x.page_start, x.page_end)).collect();
        assert_eq!(ranges, vec![(1, 4), (3, 6), (5, 8), (7, 10)]);
    }

    #[test]
    fn overlap_zero_no_overlap() {
        let b = build_blocks(&rows(9), 1, 9, "hash", &opts(0));
        let ranges: Vec<(i64, i64)> = b.iter().map(|x| (x.page_start, x.page_end)).collect();
        assert_eq!(ranges, vec![(1, 4), (5, 8), (9, 9)]);
    }

    #[test]
    fn cache_key_covers_parameters() {
        let base = opts(1);
        let k1 = compute_cache_key("fp", &base, "text");
        let mut o2 = base.clone();
        o2.model = "other-model".into();
        assert_ne!(k1, compute_cache_key("fp", &o2, "text"));
        let mut o3 = base.clone();
        o3.temperature = 0.5;
        assert_ne!(k1, compute_cache_key("fp", &o3, "text"));
        let mut o4 = base.clone();
        o4.thinking = crate::domain::ThinkingMode::Enabled;
        assert_ne!(k1, compute_cache_key("fp", &o4, "text"));
        assert_ne!(k1, compute_cache_key("fp", &base, "vision"));
        assert_ne!(k1, compute_cache_key("fp2", &base, "text"));
        assert_eq!(k1, compute_cache_key("fp", &base.clone(), "text"));
    }

    #[test]
    fn fingerprint_changes_when_text_changes() {
        let mut r = rows(4);
        let b1 = build_block(0, &r, 1, 4, "src", &opts(1));
        r[1].text = "第2页内容（改了）".into();
        let b2 = build_block(0, &r, 1, 4, "src", &opts(1));
        assert_ne!(b1.fingerprint, b2.fingerprint);
        assert_ne!(b1.cache_key, b2.cache_key);
    }

    #[test]
    fn missing_text_pages_marked_when_vision_disabled() {
        let mut r = rows(3);
        r[1].text = String::new();
        let b = build_block(0, &r, 1, 3, "src", &opts(1));
        assert_eq!(b.missing_text_pages, vec![2]);
        assert!(!b.has_images);
        let mut o = opts(1);
        o.allow_vision = true;
        let b2 = build_block(0, &r, 1, 3, "src", &o);
        assert!(b2.has_images);
        assert_ne!(b.cache_key, b2.cache_key);
    }
}
