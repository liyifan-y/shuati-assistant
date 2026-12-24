//! 测试用 MockProvider：脚本化响应，不访问网络。

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::Duration;

use async_trait::async_trait;

use super::{ParseProvider, ParseRequest, ProviderError, ProviderRawResponse};
use crate::domain::ProviderTestResult;

#[derive(Debug, Clone)]
pub enum MockReply {
    Text(String),
    Error(ProviderError),
}

#[derive(Debug, Clone)]
pub struct MockCall {
    pub kind: &'static str,
    pub chapter_title: String,
    pub page_start: i64,
    pub page_end: i64,
    pub pages_text: String,
    pub image_count: usize,
    pub image_pages: Vec<i64>,
    pub fingerprint: String,
}

pub struct MockProvider {
    name: String,
    model: String,
    replies: Mutex<VecDeque<MockReply>>,
    pub calls: Mutex<Vec<MockCall>>,
    pub prompt_tokens: i64,
    pub completion_tokens: i64,
    pub vision: bool,
    pub delay_ms: u64,
}

impl MockProvider {
    pub fn new(replies: Vec<MockReply>) -> Self {
        Self {
            name: "mock".into(),
            model: "mock-model".into(),
            replies: Mutex::new(replies.into()),
            calls: Mutex::new(Vec::new()),
            prompt_tokens: 120,
            completion_tokens: 60,
            vision: true,
            delay_ms: 0,
        }
    }
    pub fn with_tokens(mut self, prompt: i64, completion: i64) -> Self {
        self.prompt_tokens = prompt;
        self.completion_tokens = completion;
        self
    }
    pub fn with_name(mut self, name: &str, model: &str) -> Self {
        self.name = name.into();
        self.model = model.into();
        self
    }
    pub fn with_vision(mut self, vision: bool) -> Self {
        self.vision = vision;
        self
    }
    pub fn with_delay(mut self, ms: u64) -> Self {
        self.delay_ms = ms;
        self
    }
    pub fn call_count(&self) -> usize {
        self.calls.lock().unwrap().len()
    }
    pub fn push(&self, reply: MockReply) {
        self.replies.lock().unwrap().push_back(reply);
    }
    fn next_reply(&self) -> Result<ProviderRawResponse, ProviderError> {
        let reply = self.replies.lock().unwrap().pop_front();
        match reply {
            Some(MockReply::Text(t)) => Ok(ProviderRawResponse {
                content: t,
                prompt_tokens: self.prompt_tokens,
                completion_tokens: self.completion_tokens,
                request_id: Some("mock-request-id".into()),
                latency_ms: 1,
            }),
            Some(MockReply::Error(e)) => Err(e),
            None => Err(ProviderError::new("mock_exhausted", "mock provider 没有剩余脚本响应", false)),
        }
    }
    fn record(&self, kind: &'static str, req: &ParseRequest) {
        self.calls.lock().unwrap().push(MockCall {
            kind,
            chapter_title: req.chapter_title.clone(),
            page_start: req.page_start,
            page_end: req.page_end,
            pages_text: req.pages_text.clone(),
            image_count: req.images.len(),
            image_pages: req.images.iter().map(|i| i.page_number).collect(),
            fingerprint: req.fingerprint.clone(),
        });
    }
}

#[async_trait]
impl ParseProvider for MockProvider {
    fn name(&self) -> &str {
        &self.name
    }
    fn model(&self) -> &str {
        &self.model
    }
    fn supports_vision(&self) -> bool {
        self.vision
    }
    async fn parse_text(&self, req: &ParseRequest) -> Result<ProviderRawResponse, ProviderError> {
        self.record("text", req);
        if self.delay_ms > 0 {
            tokio::time::sleep(Duration::from_millis(self.delay_ms)).await;
        }
        self.next_reply()
    }
    async fn parse_images(&self, req: &ParseRequest) -> Result<ProviderRawResponse, ProviderError> {
        self.record("images", req);
        if !self.vision {
            return Err(ProviderError::new("vision_not_supported", "当前模型未配置视觉能力", false));
        }
        if self.delay_ms > 0 {
            tokio::time::sleep(Duration::from_millis(self.delay_ms)).await;
        }
        self.next_reply()
    }
    async fn test_connection(&self) -> Result<ProviderTestResult, ProviderError> {
        Ok(ProviderTestResult { ok: true, message: "mock ok".into(), latency_ms: 1 })
    }
}
