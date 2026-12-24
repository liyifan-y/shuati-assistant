use std::time::{Duration, Instant};

use async_trait::async_trait;
use serde_json::{json, Value};

use super::prompts::{system_prompt, user_prompt};
use super::{ParseProvider, ParseRequest, ProviderError, ProviderRawResponse};
use crate::domain::{ProviderTestResult, ThinkingMode};
use crate::error::sanitize_secret_text;

/// OpenAI-compatible Chat Completions Provider。
/// API Key 只保存在私有字段中，Debug 输出已脱敏；请求/响应日志不包含 header 或 key。
pub struct OpenAiCompatibleProvider {
    provider: String,
    base_url: String,
    model: String,
    api_key: String,
    temperature: f64,
    thinking: ThinkingMode,
    supports_thinking: bool,
    vision_capable: bool,
    client: reqwest::Client,
}

impl std::fmt::Debug for OpenAiCompatibleProvider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OpenAiCompatibleProvider")
            .field("provider", &self.provider)
            .field("base_url", &self.base_url)
            .field("model", &self.model)
            .field("api_key", &"***")
            .finish()
    }
}

impl OpenAiCompatibleProvider {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        provider: &str,
        base_url: &str,
        model: &str,
        api_key: &str,
        temperature: f64,
        thinking: ThinkingMode,
        supports_thinking: bool,
        vision_capable: bool,
        client: reqwest::Client,
    ) -> Self {
        Self {
            provider: provider.to_string(),
            base_url: base_url.trim().trim_end_matches('/').to_string(),
            model: model.trim().to_string(),
            api_key: api_key.trim().to_string(),
            temperature,
            thinking,
            supports_thinking,
            vision_capable,
            client,
        }
    }

    fn endpoint(&self, path: &str) -> String {
        format!("{}/{}", self.base_url, path.trim_start_matches('/'))
    }

    fn build_body(&self, req: &ParseRequest, with_images: bool) -> Value {
        let text = user_prompt(&req.chapter_title, req.block_index, req.page_start, req.page_end, &req.pages_text);
        let user_content = if with_images && !req.images.is_empty() {
            let mut parts: Vec<Value> = vec![json!({"type": "text", "text": text})];
            for img in &req.images {
                parts.push(json!({
                    "type": "image_url",
                    "image_url": {"url": format!("data:image/png;base64,{}", img.png_base64)}
                }));
            }
            Value::Array(parts)
        } else {
            Value::String(text)
        };
        let mut body = json!({
            "model": self.model,
            "messages": [
                {"role": "system", "content": system_prompt()},
                {"role": "user", "content": user_content}
            ],
            "temperature": self.temperature,
            "max_tokens": 8192,
            "response_format": {"type": "json_object"}
        });
        if self.supports_thinking && self.thinking != ThinkingMode::Auto {
            body["thinking"] = json!({"type": self.thinking.as_str()});
        }
        body
    }

    async fn call_chat(&self, req: &ParseRequest, with_images: bool) -> Result<ProviderRawResponse, ProviderError> {
        if self.api_key.is_empty() {
            return Err(ProviderError::new("api_key_missing", "尚未配置该模型服务的 API Key，请先在「设置」中填写", false));
        }
        if self.base_url.is_empty() {
            return Err(ProviderError::new("provider_config", "模型服务 Base URL 未配置", false));
        }
        if self.model.is_empty() {
            return Err(ProviderError::new("provider_config", "模型名未配置", false));
        }
        let body = self.build_body(req, with_images);
        let url = self.endpoint("chat/completions");
        let started = Instant::now();
        let timeout = Duration::from_secs(req.options.timeout_secs.clamp(5, 600) as u64);
        let resp = self
            .client
            .post(&url)
            .bearer_auth(&self.api_key)
            .header("Content-Type", "application/json")
            .timeout(timeout)
            .json(&body)
            .send()
            .await
            .map_err(map_reqwest_error)?;
        let status = resp.status();
        let request_id = resp
            .headers()
            .get("x-request-id")
            .or_else(|| resp.headers().get("x-tt-logid"))
            .or_else(|| resp.headers().get("x-ds-trace-id"))
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string());
        let body_text = resp.text().await.unwrap_or_default();
        let latency_ms = started.elapsed().as_millis() as i64;
        if !status.is_success() {
            return Err(map_status_error(status.as_u16(), &body_text));
        }
        let value: Value = serde_json::from_str(&body_text)
            .map_err(|_| ProviderError::new("provider_bad_response", "模型服务返回了无法解析的响应", true))?;
        let content = extract_content(&value);
        if content.trim().is_empty() {
            return Err(ProviderError::new("provider_empty_response", "模型返回内容为空，请重试", true));
        }
        let prompt_tokens = value["usage"]["prompt_tokens"].as_i64().unwrap_or(0);
        let completion_tokens = value["usage"]["completion_tokens"].as_i64().unwrap_or(0);
        Ok(ProviderRawResponse { content, prompt_tokens, completion_tokens, request_id, latency_ms })
    }
}

fn extract_content(value: &Value) -> String {
    let content = &value["choices"][0]["message"]["content"];
    match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join(""),
        _ => String::new(),
    }
}

fn map_reqwest_error(e: reqwest::Error) -> ProviderError {
    if e.is_timeout() {
        ProviderError::new("provider_timeout", "模型服务响应超时，请检查网络或稍后重试", true)
    } else if e.is_connect() {
        ProviderError::new("provider_network", "无法连接模型服务（请检查网络或代理设置）", true)
    } else {
        ProviderError::new("provider_network", format!("模型请求失败：{}", short_err(&e.to_string())), true)
    }
}

fn short_err(s: &str) -> String {
    sanitize_secret_text(s).chars().take(140).collect()
}

fn map_status_error(status: u16, body: &str) -> ProviderError {
    let detail = sanitize_secret_text(body.trim()).chars().take(200).collect::<String>();
    match status {
        400 => ProviderError::new("provider_bad_request", format!("模型服务拒绝了请求（HTTP 400）：{detail}"), false),
        401 => ProviderError::new("provider_auth", "API Key 无效或已过期，请在「设置」中重新填写", false),
        403 => ProviderError::new("provider_auth", "没有访问该模型的权限（请确认已在控制台开通对应模型）", false),
        404 => ProviderError::new("provider_model_not_found", "模型不存在或 Base URL 有误，请检查模型名与接口地址", false),
        413 => ProviderError::new("provider_payload_too_large", "请求内容过大，请减小分块页码范围", false),
        429 => ProviderError::new("provider_rate_limited", "模型服务限流（HTTP 429），稍后自动重试", true),
        s if (500..600).contains(&s) => ProviderError::new("provider_http_error", format!("模型服务暂时不可用（HTTP {s}），稍后自动重试"), true),
        _ => ProviderError::new("provider_http_error", format!("模型服务返回错误（HTTP {status}）：{detail}"), false),
    }
}

#[async_trait]
impl ParseProvider for OpenAiCompatibleProvider {
    fn name(&self) -> &str {
        &self.provider
    }
    fn model(&self) -> &str {
        &self.model
    }
    fn supports_vision(&self) -> bool {
        self.vision_capable
    }

    async fn parse_text(&self, req: &ParseRequest) -> Result<ProviderRawResponse, ProviderError> {
        self.call_chat(req, false).await
    }

    async fn parse_images(&self, req: &ParseRequest) -> Result<ProviderRawResponse, ProviderError> {
        if !self.vision_capable {
            return Err(ProviderError::new("vision_not_supported", "当前模型未配置视觉能力，无法发送页面图", false));
        }
        if req.images.is_empty() {
            return self.call_chat(req, false).await;
        }
        self.call_chat(req, true).await
    }

    async fn test_connection(&self) -> Result<ProviderTestResult, ProviderError> {
        if self.api_key.is_empty() {
            return Err(ProviderError::new("api_key_missing", "尚未配置该模型服务的 API Key", false));
        }
        if self.base_url.is_empty() {
            return Err(ProviderError::new("provider_config", "模型服务 Base URL 未配置", false));
        }
        let started = Instant::now();
        let url = self.endpoint("models");
        let resp = self
            .client
            .get(&url)
            .bearer_auth(&self.api_key)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(map_reqwest_error)?;
        let status = resp.status();
        let latency_ms = started.elapsed().as_millis() as i64;
        if status.is_success() {
            Ok(ProviderTestResult { ok: true, message: "连接成功，API Key 可用".into(), latency_ms })
        } else {
            let body = resp.text().await.unwrap_or_default();
            let err = map_status_error(status.as_u16(), &body);
            Ok(ProviderTestResult { ok: false, message: err.message, latency_ms })
        }
    }
}
