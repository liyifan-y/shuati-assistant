//! 答案配对：答案册按「章 + 题型 + 原题号」与题目册配对；配不上/冲突的进入 unmatched/ambiguous，不猜测。

use std::collections::HashMap;

use regex::Regex;

use crate::context::AppCtx;
use crate::domain::*;
use crate::error::AppResult;
use crate::repositories::{catalog_repo, question_repo, source_repo};
use crate::services::review_service;

#[derive(Debug, Clone, PartialEq)]
pub struct AnswerEntry {
    pub source_id: String,
    pub display_no: String,
    pub kind: Option<QuestionKind>,
    pub keys: Vec<String>,
    pub explanation: Option<String>,
    pub page: i64,
    pub raw: String,
}

/// 去掉空白与常见标点，便于章节标题比较
fn norm_title(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace() && !"，。、,.;；:：（）()【】[]".contains(*c)).collect::<String>().to_uppercase()
}

fn cn_number_to_i64(raw: &str) -> Option<i64> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    if raw.chars().all(|c| c.is_ascii_digit()) {
        return raw.parse::<i64>().ok();
    }
    let digit = |c: char| -> Option<i64> {
        match c {
            '零' | '〇' => Some(0),
            '一' => Some(1),
            '二' => Some(2),
            '三' => Some(3),
            '四' => Some(4),
            '五' => Some(5),
            '六' => Some(6),
            '七' => Some(7),
            '八' => Some(8),
            '九' => Some(9),
            _ => None,
        }
    };
    let mut total = 0i64;
    let mut current = 0i64;
    for ch in raw.chars() {
        if ch == '十' {
            if current == 0 {
                current = 1;
            }
            total += current * 10;
            current = 0;
        } else if ch == '百' {
            if current == 0 {
                current = 1;
            }
            total += current * 100;
            current = 0;
        } else if let Some(d) = digit(ch) {
            current = d;
        } else {
            return None;
        }
    }
    Some(total + current)
}

/// 抽取“第 X 章”的章号（支持中文数字与阿拉伯数字，如 第二章 / 第2章 → 2）
fn chapter_label(s: &str) -> Option<i64> {
    let re = Regex::new(r"第([一二三四五六七八九十百千零〇\d]+)章").unwrap();
    let caps = re.captures(s)?;
    cn_number_to_i64(&caps[1])
}

pub fn chapter_matches(chapter_title: &str, heading: &str) -> bool {
    let a = norm_title(chapter_title);
    let b = norm_title(heading);
    if a.is_empty() || b.is_empty() {
        return false;
    }
    if a.contains(&b) || b.contains(&a) {
        return true;
    }
    match (chapter_label(chapter_title), chapter_label(heading)) {
        (Some(x), Some(y)) => x == y,
        _ => false,
    }
}

fn chapter_heading_of_line(line: &str) -> Option<String> {
    let re = Regex::new(r"^\s*(第[一二三四五六七八九十百千零〇\d]+章[^\n]{0,40})$").unwrap();
    re.captures(line).map(|c| c[1].trim().to_string())
}

fn section_kind(line: &str) -> Option<QuestionKind> {
    let re = Regex::new(r"^\s*[一二三四五六七八九十]+\s*[、.．]\s*(.+)$").unwrap();
    let c = re.captures(line)?;
    let rest = &c[1];
    if rest.contains("单项选择") || rest.contains("单选题") || rest.contains("单选") {
        Some(QuestionKind::SingleChoice)
    } else if rest.contains("多项选择") || rest.contains("多选题") || rest.contains("多选") || rest.contains("不定项") {
        Some(QuestionKind::MultipleChoice)
    } else if rest.contains("计算") || rest.contains("综合") || rest.contains("简答") || rest.contains("案例") || rest.contains("主观") {
        Some(QuestionKind::Unsupported)
    } else {
        None
    }
}

fn is_page_furniture(line: &str) -> bool {
    let t = line.trim();
    if t.is_empty() {
        return true;
    }
    if t.chars().count() <= 8 && t.chars().all(|c| c.is_ascii_digit() || c.is_whitespace()) {
        return true;
    }
    let re = Regex::new(r"^第?\s*\d+\s*页?$|^[-—\s]*\d+[-—\s]*$|^.{0,4}第\s*\d+\s*页\s*.{0,4}$").unwrap();
    if re.is_match(t) {
        return true;
    }
    if t.len() < 4 && t.chars().all(|c| c.is_ascii_digit()) {
        return true;
    }
    false
}

fn strip_explanation_marker(s: &str) -> String {
    let t = s.trim();
    for marker in ["【解析】", "【答案解析】", "【答案】", "答案解析：", "答案解析:", "解析：", "解析:"] {
        if let Some(rest) = t.strip_prefix(marker) {
            return rest.trim().to_string();
        }
    }
    t.to_string()
}

/// 从答案页文本中解析出答案条目（保持出现顺序）。
pub fn parse_answer_entries(pages: &[(i64, String)]) -> Vec<AnswerEntry> {
    let range_re = Regex::new(r"^(\d{1,3})\s*[-~—–至]\s*(\d{1,3})\s*[：:.．]?\s*((?:[A-Da-d]\s*){2,26})$").unwrap();
    // 注意：Rust regex 不支持前瞻/后顾；字母串后的边界在下方用代码检查
    let entry_re = Regex::new(r"(\d{1,3})\s*[.．、]\s*(?:【答案】\s*)?([A-Da-d]{1,8})").unwrap();
    let mut out: Vec<AnswerEntry> = Vec::new();
    let mut kind_state: Option<QuestionKind> = None;
    for (page_no, text) in pages {
        for line in text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some(k) = section_kind(trimmed) {
                kind_state = Some(k);
                continue;
            }
            if is_page_furniture(trimmed) {
                continue;
            }
            // 1) 区间紧凑答案表："1-5 BCBDA"
            if let Some(c) = range_re.captures(trimmed) {
                let start: i64 = c[1].parse().unwrap_or(0);
                let end: i64 = c[2].parse().unwrap_or(0);
                let letters: String = c[3].chars().filter(|ch| !ch.is_whitespace()).collect::<String>().to_uppercase();
                let chars: Vec<char> = letters.chars().collect();
                if start >= 1 && end >= start && (end - start + 1) as usize == chars.len() {
                    for (i, ch) in chars.iter().enumerate() {
                        out.push(AnswerEntry {
                            source_id: String::new(),
                            display_no: (start + i as i64).to_string(),
                            kind: kind_state,
                            keys: vec![ch.to_string()],
                            explanation: None,
                            page: *page_no,
                            raw: trimmed.chars().take(120).collect(),
                        });
                    }
                    continue;
                }
            }
            // 2) 行内条目："1. B" / "1．【答案】ABD 【解析】…" / "1.B 2.C 3.A"
            //    过滤掉字母串后紧跟 ASCII 字母的误匹配（如 "1. Bee"），等价于 (?![A-Za-z])
            let matches: Vec<_> = entry_re
                .captures_iter(trimmed)
                .filter(|c| {
                    let end = c.get(0).map(|m| m.end()).unwrap_or(0);
                    match trimmed.as_bytes().get(end) {
                        Some(b) if b.is_ascii_alphabetic() => false,
                        _ => true,
                    }
                })
                .collect();
            if let Some(first) = matches.first() {
                if first.get(0).map(|m| m.start()).unwrap_or(1) == 0 {
                    for (idx, c) in matches.iter().enumerate() {
                        let num = c[1].trim_start_matches('0').to_string();
                        let num = if num.is_empty() { "0".to_string() } else { num };
                        let letters = c[2].to_uppercase();
                        let keys: Vec<String> = if letters.chars().count() == 1 {
                            vec![letters]
                        } else if kind_state == Some(QuestionKind::SingleChoice) {
                            // 单选答案表里出现多个字母：保留原样拆开，后续会因不在选项/答案冲突被标 warning
                            letters.chars().map(|x| x.to_string()).collect()
                        } else {
                            letters.chars().map(|x| x.to_string()).collect()
                        };
                        // 解析：第一个匹配之后、第二个匹配之前的剩余文本
                        let m_end = c.get(0).map(|m| m.end()).unwrap_or(trimmed.len());
                        let next_start = matches.get(idx + 1).and_then(|n| n.get(0)).map(|n| n.start()).unwrap_or(trimmed.len());
                        let tail = if next_start > m_end { &trimmed[m_end..next_start] } else { "" };
                        let expl = strip_explanation_marker(tail);
                        out.push(AnswerEntry {
                            source_id: String::new(),
                            display_no: num,
                            kind: kind_state,
                            keys,
                            explanation: if expl.is_empty() { None } else { Some(expl) },
                            page: *page_no,
                            raw: trimmed.chars().take(120).collect(),
                        });
                    }
                    continue;
                }
            }
            // 3) 解析续行：追加到最近一条答案
            if let Some(last) = out.last_mut() {
                let cleaned = strip_explanation_marker(trimmed);
                if !cleaned.is_empty() {
                    let existing = last.explanation.clone().unwrap_or_default();
                    if existing.chars().count() < 1500 {
                        let joined = if existing.is_empty() { cleaned } else { format!("{existing}\n{cleaned}") };
                        last.explanation = Some(joined.chars().take(1500).collect());
                    }
                }
            }
        }
    }
    out
}

/// 按行切片收集属于本章的答案页文本：同一页可能上半页是上一章答案、下半页开始下一章。
fn collect_chapter_answer_pages(pages: &[(i64, String)], chapter_title: &str) -> Vec<(i64, String)> {
    let mut out: Vec<(i64, String)> = Vec::new();
    let mut current_is_target = false;
    for (p, text) in pages {
        let mut buf = String::new();
        for line in text.lines() {
            if let Some(heading) = chapter_heading_of_line(line) {
                current_is_target = chapter_matches(chapter_title, &heading);
            }
            if current_is_target {
                buf.push_str(line);
                buf.push('\n');
            }
        }
        if !buf.trim().is_empty() {
            out.push((*p, buf));
        }
    }
    out
}

fn key_set(keys: &[String]) -> Vec<String> {
    let mut k = normalize_keys(keys);
    k.sort();
    k
}

pub fn pair_answers(ctx: &AppCtx, chapter_id: &str) -> AppResult<PairingReport> {
    ctx.with_db(|conn| {
        let tx = conn.unchecked_transaction()?;
        let chapter = catalog_repo::require_chapter(&tx, chapter_id)?;
        let material_chapters = catalog_repo::list_chapters(&tx, &chapter.material_id)?;
        let sources = source_repo::list_sources(&tx, &chapter.material_id)?;
        let answer_sources: Vec<SourceDocumentDto> = sources
            .iter()
            .filter(|s| matches!(s.role, SourceRole::Answer | SourceRole::Mixed))
            .cloned()
            .collect();

        // 1) 收集答案条目
        let mut entries: Vec<AnswerEntry> = Vec::new();
        for src in &answer_sources {
            let rows = source_repo::list_page_texts(&tx, &src.id)?;
            let pages: Vec<(i64, String)> = rows.into_iter().map(|r| (r.page_number, r.text)).collect();
            let mut target_pages = collect_chapter_answer_pages(&pages, &chapter.title);
            if target_pages.is_empty() && material_chapters.len() == 1 {
                // 单章资料：答案册没有章节标题时退化为整册
                target_pages = pages.clone();
            }
            if target_pages.is_empty() {
                continue;
            }
            let start = entries.len();
            entries.extend(parse_answer_entries(&target_pages));
            for e in &mut entries[start..] {
                e.source_id = src.id.clone();
            }
        }

        // 2) 按 (题号, 题型) 归并；同题号冲突答案进入 ambiguous
        let mut grouped: HashMap<(String, Option<QuestionKind>), Vec<AnswerEntry>> = HashMap::new();
        for e in &entries {
            let key = (e.display_no.trim_start_matches('0').to_string(), e.kind);
            grouped.entry(key).or_default().push(e.clone());
        }

        // 3) 题目配对
        let questions = question_repo::list_questions_by_chapter(&tx, chapter_id)?;
        let mut qno_count: HashMap<(String, QuestionKind), i64> = HashMap::new();
        for q in &questions {
            *qno_count.entry((q.display_no.trim_start_matches('0').to_string(), q.kind)).or_insert(0) += 1;
        }

        let mut matched = 0i64;
        let mut unmatched = 0i64;
        let mut ambiguous = 0i64;
        let mut details: Vec<PairingDetail> = Vec::new();
        let has_answer_book = !answer_sources.is_empty();

        for q in &questions {
            if q.kind == QuestionKind::Unsupported {
                continue;
            }
            let no = q.display_no.trim_start_matches('0').to_string();
            let dup_in_chapter = qno_count.get(&(no.clone(), q.kind)).copied().unwrap_or(0) > 1;

            // 候选答案条目：优先同题型分区，其次未分区（kind = None）
            let mut cands: Vec<AnswerEntry> = Vec::new();
            if let Some(list) = grouped.get(&(no.clone(), Some(q.kind))) {
                cands.extend(list.iter().cloned());
            }
            if cands.is_empty() {
                if let Some(list) = grouped.get(&(no.clone(), None)) {
                    cands.extend(list.iter().cloned());
                }
            }
            // 去重完全相同 key 的条目
            let mut distinct: Vec<Vec<String>> = Vec::new();
            for c in &cands {
                let ks = key_set(&c.keys);
                if !distinct.contains(&ks) {
                    distinct.push(ks);
                }
            }

            if dup_in_chapter {
                ambiguous += 1;
                let mut w = q.warnings.clone();
                if !w.contains(&WarningCode::AnswerConflict) {
                    w.push(WarningCode::AnswerConflict);
                }
                question_repo::set_warnings(&tx, &q.id, &w)?;
                details.push(PairingDetail {
                    display_no: q.display_no.clone(),
                    status: "ambiguous".into(),
                    question_id: Some(q.id.clone()),
                    source_id: cands.first().map(|e| source_id_of(&answer_sources, e)),
                    page_start: cands.first().map(|e| e.page),
                    page_end: cands.last().map(|e| e.page),
                    message: Some("章节内存在题号重复的题目，答案配对存在歧义，请先处理重号题目".into()),
                });
                continue;
            }

            if distinct.len() > 1 {
                ambiguous += 1;
                let mut w = q.warnings.clone();
                if !w.contains(&WarningCode::AnswerConflict) {
                    w.push(WarningCode::AnswerConflict);
                }
                question_repo::set_warnings(&tx, &q.id, &w)?;
                details.push(PairingDetail {
                    display_no: q.display_no.clone(),
                    status: "ambiguous".into(),
                    question_id: Some(q.id.clone()),
                    source_id: cands.first().map(|e| source_id_of(&answer_sources, e)),
                    page_start: cands.first().map(|e| e.page),
                    page_end: cands.last().map(|e| e.page),
                    message: Some(format!("答案册中该题号出现多个不同答案：{}", distinct.iter().map(|k| k.join("")).collect::<Vec<_>>().join(" / "))),
                });
                continue;
            }

            if cands.is_empty() {
                if !q.correct_keys.is_empty() {
                    matched += 1;
                    details.push(PairingDetail {
                        display_no: q.display_no.clone(),
                        status: "matched".into(),
                        question_id: Some(q.id.clone()),
                        source_id: None,
                        page_start: None,
                        page_end: None,
                        message: Some("题目自带答案".into()),
                    });
                } else if has_answer_book {
                    unmatched += 1;
                    let mut w = q.warnings.clone();
                    if !w.contains(&WarningCode::AnswerUnmatched) {
                        w.push(WarningCode::AnswerUnmatched);
                    }
                    question_repo::set_warnings(&tx, &q.id, &w)?;
                    details.push(PairingDetail {
                        display_no: q.display_no.clone(),
                        status: "unmatched".into(),
                        question_id: Some(q.id.clone()),
                        source_id: None,
                        page_start: None,
                        page_end: None,
                        message: Some("答案册中未找到对应题号的答案，请手工配对".into()),
                    });
                } else {
                    unmatched += 1;
                    details.push(PairingDetail {
                        display_no: q.display_no.clone(),
                        status: "unmatched".into(),
                        question_id: Some(q.id.clone()),
                        source_id: None,
                        page_start: None,
                        page_end: None,
                        message: Some("尚未导入答案册，且题目没有同册答案".into()),
                    });
                }
                continue;
            }

            // 唯一答案
            let entry = &cands[0];
            let src_id = source_id_of(&answer_sources, entry);
            let entry_keys = key_set(&entry.keys);
            if !q.correct_keys.is_empty() {
                let existing = key_set(&q.correct_keys);
                if existing != entry_keys {
                    ambiguous += 1;
                    let mut w = q.warnings.clone();
                    if !w.contains(&WarningCode::AnswerConflict) {
                        w.push(WarningCode::AnswerConflict);
                    }
                    question_repo::set_warnings(&tx, &q.id, &w)?;
                    details.push(PairingDetail {
                        display_no: q.display_no.clone(),
                        status: "conflict".into(),
                        question_id: Some(q.id.clone()),
                        source_id: Some(src_id),
                        page_start: Some(entry.page),
                        page_end: Some(entry.page),
                        message: Some(format!("题目已有答案 {} 与答案册 {} 不一致，未覆盖", existing.join(""), entry_keys.join(""))),
                    });
                    continue;
                }
            } else {
                // 写入答案与解析
                let explanation = q.explanation.clone().or_else(|| entry.explanation.clone().map(|e| e.chars().take(1500).collect()));
                question_repo::set_explanation_and_keys(&tx, &q.id, &entry_keys, explanation.as_deref())?;
            }
            // 关联答案来源页（若尚无答案来源）
            let has_answer_source = q.sources.iter().any(|s| s.role == SourceRole::Answer && s.source_id == src_id);
            if !has_answer_source {
                let src_ref = SourceRef { source_id: src_id.clone(), role: SourceRole::Answer, page_start: entry.page, page_end: entry.page, excerpt: Some(entry.raw.clone()) };
                question_repo::insert_source_row(&tx, &q.id, &src_ref, "answer_pair")?;
            }
            // 清除未配对/冲突警告
            let cleaned: Vec<WarningCode> = q
                .warnings
                .iter()
                .copied()
                .filter(|w| !matches!(w, WarningCode::AnswerUnmatched | WarningCode::AnswerConflict))
                .collect();
            if cleaned != q.warnings {
                question_repo::set_warnings(&tx, &q.id, &cleaned)?;
            }
            matched += 1;
            details.push(PairingDetail {
                display_no: q.display_no.clone(),
                status: "matched".into(),
                question_id: Some(q.id.clone()),
                source_id: Some(src_id),
                page_start: Some(entry.page),
                page_end: Some(entry.page),
                message: None,
            });
        }

        review_service::recompute_chapter_warnings(&tx, chapter_id)?;
        tx.commit()?;
        Ok(PairingReport { chapter_id: chapter_id.to_string(), matched, unmatched, ambiguous, details })
    })
}

fn source_id_of(_answer_sources: &[SourceDocumentDto], entry: &AnswerEntry) -> String {
    entry.source_id.clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(p: i64, text: &str) -> (i64, String) {
        (p, text.to_string())
    }

    #[test]
    fn parses_numbered_answers_with_explanations() {
        let pages = vec![page(
            1,
            "第一章 会计概述\n一、单项选择题\n1. B\n【解析】会计基本假设包括会计主体等。\n2. C\n【解析】谨慎性要求。\n二、多项选择题\n4. ABD\n【解析】资产、负债、利润均为会计要素。",
        )];
        let entries = parse_answer_entries(&pages);
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].display_no, "1");
        assert_eq!(entries[0].keys, vec!["B"]);
        assert_eq!(entries[0].kind, Some(QuestionKind::SingleChoice));
        assert!(entries[0].explanation.as_ref().unwrap().contains("会计主体"));
        assert_eq!(entries[2].kind, Some(QuestionKind::MultipleChoice));
        assert_eq!(entries[2].keys, vec!["A", "B", "D"]);
    }

    #[test]
    fn parses_compact_range_table() {
        let pages = vec![page(5, "1-5 BCBDA\n6-8 DAC")];
        let entries = parse_answer_entries(&pages);
        assert_eq!(entries.len(), 8);
        assert_eq!(entries[0].keys, vec!["B"]);
        assert_eq!(entries[4].keys, vec!["A"]);
        assert_eq!(entries[5].display_no, "6");
        assert_eq!(entries[5].keys, vec!["D"]);
        assert_eq!(entries[6].keys, vec!["A"]);
        assert_eq!(entries[7].keys, vec!["C"]);
    }

    #[test]
    fn parses_inline_bracket_answers() {
        let pages = vec![page(2, "3．【答案】C【解析】权责发生制不以现金收付为基础。\n4.【答案】BD 解析：选项 B、D 正确")];
        let entries = parse_answer_entries(&pages);
        assert_eq!(entries[0].display_no, "3");
        assert_eq!(entries[0].keys, vec!["C"]);
        assert!(entries[0].explanation.as_ref().unwrap().contains("权责发生制"));
        assert_eq!(entries[1].keys, vec!["B", "D"]);
    }

    #[test]
    fn multi_entries_on_single_line() {
        let pages = vec![page(1, "1.B 2.C 3.A")];
        let entries = parse_answer_entries(&pages);
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[2].display_no, "3");
        assert_eq!(entries[2].keys, vec!["A"]);
    }

    #[test]
    fn chapter_heading_matches() {
        assert!(chapter_matches("第二章 存货", "第二章 存货"));
        assert!(chapter_matches("第二章 存货", "第二章 存货参考答案"));
        assert!(chapter_matches("第二章 存货", "第2章 答案"));
        assert!(!chapter_matches("第二章 存货", "第三章 固定资产"));
        let pages = vec![
            page(1, "第一章 会计概述\n1. B"),
            page(2, "第二章 存货\n1. C\n2. B"),
            page(3, "3. ABC"),
        ];
        let target = collect_chapter_answer_pages(&pages, "第二章 存货");
        assert_eq!(target.len(), 2);
        assert_eq!(target[0].0, 2);
        assert_eq!(target[1].0, 3);
    }
}
