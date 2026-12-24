//! 火山方舟（豆包）provider 工厂。默认关闭思考（批量拆题要求），支持图片输入。

use super::openai_compatible::OpenAiCompatibleProvider;
use crate::domain::{ThinkingMode, DEFAULT_VOLCENGINE_BASE_URL, PROVIDER_VOLCENGINE};

pub fn create(
    client: reqwest::Client,
    base_url: &str,
    model: &str,
    api_key: &str,
    temperature: f64,
    thinking: ThinkingMode,
) -> OpenAiCompatibleProvider {
    let base = if base_url.trim().is_empty() { DEFAULT_VOLCENGINE_BASE_URL } else { base_url };
    OpenAiCompatibleProvider::new(PROVIDER_VOLCENGINE, base, model, api_key, temperature, thinking, true, true, client)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::ParseProvider;

    #[test]
    fn defaults_are_applied() {
        let p = create(reqwest::Client::new(), "", "doubao-seed-2-2-turbo-261215", "ark-test", 0.1, ThinkingMode::Disabled);
        assert_eq!(p.name(), "volcengine");
        assert!(p.supports_vision());
        // Debug 不泄露 key
        let dbg = format!("{p:?}");
        assert!(!dbg.contains("ark-test"));
        assert!(dbg.contains("***"));
    }
}
