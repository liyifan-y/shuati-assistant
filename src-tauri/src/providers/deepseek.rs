//! DeepSeek 官方 provider 工厂（OpenAI 兼容，支持图片输入）。

use super::openai_compatible::OpenAiCompatibleProvider;
use crate::domain::{ThinkingMode, DEFAULT_DEEPSEEK_BASE_URL, PROVIDER_DEEPSEEK};

pub fn create(
    client: reqwest::Client,
    base_url: &str,
    model: &str,
    api_key: &str,
    temperature: f64,
    thinking: ThinkingMode,
) -> OpenAiCompatibleProvider {
    let base = if base_url.trim().is_empty() { DEFAULT_DEEPSEEK_BASE_URL } else { base_url };
    OpenAiCompatibleProvider::new(PROVIDER_DEEPSEEK, base, model, api_key, temperature, thinking, true, true, client)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::ParseProvider;

    #[test]
    fn defaults_are_applied() {
        let p = create(reqwest::Client::new(), "", "deepseek-flash", "sk-test-key", 0.1, ThinkingMode::Disabled);
        assert_eq!(p.name(), "deepseek");
        assert!(p.supports_vision());
        assert!(!format!("{p:?}").contains("sk-test-key"));
    }
}
