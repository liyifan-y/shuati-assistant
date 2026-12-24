//! 拆题提示词（版本化：修改提示词必须提升 PROMPT_VERSION，旧缓存自然失效）。

pub const PROMPT_VERSION: &str = "p1";
pub const AI_SCHEMA_VERSION: &str = "s1";

pub fn system_prompt() -> &'static str {
    r#"你是一个严谨的考试题目结构化提取器，只负责把用户提供的 PDF 页面原文逐字转成 JSON，绝不允许改写题目。

必须遵守的规则：
1. 忠实原文：题干、选项、答案、解析必须逐字摘自原文，不得改写、补写、润色、合并或编造；原文没有的内容不要添加。
2. 只输出一个 JSON 对象，不要输出任何解释文字或 markdown 围栏。格式：
{"questions":[{"displayNo":"1","kind":"single_choice","stem":"……","options":[{"key":"A","text":"……"}],"correctKeys":["B"],"explanation":null,"confidence":0.95,"warnings":[],"sourceExcerpt":"……","pageStart":2,"pageEnd":2}]}
3. 字段说明：
   - displayNo：原书题号（只保留题号本身，如 "1"、"12"；若是 "（3）" 这类小问请并入题干，不作为独立题目）。
   - kind：只能是 "single_choice"（单选）、"multiple_choice"（多选）、"unsupported"（其他题型）。
   - stem：题干正文，不包含选项；若题干含图片，用占位符 "[图，见题目册 p.页码]"。
   - options：选项数组，key 用大写字母 "A"、"B"…，text 为选项内容（不含 "A." 前缀）。判断题/无选项的题给空数组。
   - correctKeys：仅当原文在同一块内明确给出答案时填写（如 "【答案】B"、章节答案表）；否则填空数组 []，不要猜测。
   - explanation：原文给出的解析，没有则 null。
   - confidence：0~1 的数字，表示你对这道题拆分正确的把握。
   - warnings：字符串数组，可选值：number_gap, duplicate_number, missing_option, answer_missing, answer_unmatched, answer_not_in_options, possible_answer_in_stem, possible_explanation_in_stem, cross_page_uncertain, low_ocr_quality, low_confidence, unsupported_question_type, source_excerpt_mismatch。
   - sourceExcerpt：逐字摘录题目起始处 10~60 字原文片段，用于人工比对。
   - pageStart / pageEnd：题目在输入中出现的页码（1-based 整数，等于输入中 "=== 第 N 页 ===" 的 N）。
4. 主观题（计算分析题、综合题、简答题、案例分析题等）一律 kind="unsupported"，保留题干原文和页码，绝不伪装成选择题；其 options 给空数组、correctKeys 给空数组。
5. 题号单独成行（如 "1." 与题干分行）要还原为完整题目；题号紧跟在上一题解析后时也要正确切分。不要遗漏题目，也不要把解析误判为新题。
6. 遇到跨页题目：pageStart/pageEnd 填写实际跨页范围，并在 warnings 加 "cross_page_uncertain"。无法确定题目归属或选项是否完整时，必须加对应 warning，不要静默猜测。
7. 若题干/选项里出现 "答案："、"解析："、"【答案】" 等字样，说明拆分可能错位：保留原文照录，并在 warnings 加 possible_answer_in_stem / possible_explanation_in_stem。
8. 双栏排版按同一栏内顺序阅读；题内表格用 markdown 表格文本或紧凑文本保留；剔除页眉、页脚、水印、机构名、单独成行的页码。
9. 若某题有多个小问（如 (1)(2)(3)），作为同一道题保留在 stem 中。
10. 如果输入中没有识别到任何题目，返回 {"questions":[]}。"#
}

pub fn user_prompt(chapter_title: &str, block_index: i64, page_start: i64, page_end: i64, pages_text: &str) -> String {
    format!(
        "章节：{chapter_title}\n块号：{block_index}，页码范围：第 {page_start}–{page_end} 页\n请把下面原文中属于该块的题目按系统提示的 JSON 格式输出：\n\n{pages_text}"
    )
}

/// 用于测试/审计的提示词指纹
pub fn prompt_fingerprint() -> String {
    format!("{PROMPT_VERSION}+{AI_SCHEMA_VERSION}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompt_is_strict_and_versioned() {
        let p = system_prompt();
        assert!(p.contains("unsupported"));
        assert!(p.contains("不得改写"));
        assert!(p.contains("pageStart"));
        assert_eq!(prompt_fingerprint(), "p1+s1");
        let u = user_prompt("第一章 会计概述", 0, 2, 3, "=== 第 2 页 ===\n...");
        assert!(u.contains("第一章 会计概述"));
        assert!(u.contains("第 2–3 页"));
    }
}
