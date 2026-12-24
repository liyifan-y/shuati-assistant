//! Token / 费用估算。所有结果均为估算值（按设置中的单价计算），不代表账单实值。

pub const PRICE_NOTE: &str = "估算值：按设置中的单价（元/百万 token）与 token 数计算，不代表账单实值";

/// 输入文本 → 估算 prompt token（中文约 0.7 token/字，另加系统提示词与格式开销）
pub fn estimate_prompt_tokens(char_count: i64) -> i64 {
    ((char_count.max(0) as f64) * 0.7).ceil() as i64 + 320
}

/// 预估输出 token（结构化 JSON 约为原文字数的 0.45 倍，上限 8000）
pub fn estimate_completion_tokens(char_count: i64) -> i64 {
    (((char_count.max(0) as f64) * 0.45).ceil() as i64).clamp(80, 8000)
}

/// 费用 = tokens / 1_000_000 * 单价（元/百万 token）
pub fn estimate_cost_yuan(prompt_tokens: i64, completion_tokens: i64, price_in: f64, price_out: f64) -> f64 {
    let p = (prompt_tokens.max(0) as f64) / 1_000_000.0 * price_in.max(0.0);
    let c = (completion_tokens.max(0) as f64) / 1_000_000.0 * price_out.max(0.0);
    ((p + c) * 1_000_000.0).round() / 1_000_000.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn estimates_are_monotonic_and_non_negative() {
        assert!(estimate_prompt_tokens(0) > 0);
        assert!(estimate_prompt_tokens(5000) > estimate_prompt_tokens(1000));
        assert!(estimate_completion_tokens(100_000) <= 8000);
        assert_eq!(estimate_cost_yuan(0, 0, 1.0, 2.0), 0.0);
        let c = estimate_cost_yuan(1_000_000, 0, 0.8, 2.0);
        assert!((c - 0.8).abs() < 1e-9);
        let c2 = estimate_cost_yuan(0, 1_000_000, 0.8, 2.0);
        assert!((c2 - 2.0).abs() < 1e-9);
    }
}
