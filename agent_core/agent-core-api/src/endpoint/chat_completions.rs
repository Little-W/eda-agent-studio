//! OpenAI-compatible Chat Completions (`/chat/completions`) streaming SSE adapter.
//!
//! Translates Codex's [`ResponsesApiRequest`] / [`ResponseItem`] representation into
//! standard OpenAI Chat Completions requests and parses streaming SSE chunks (including
//! text deltas, DeepSeek `reasoning_content` deltas, incrementally streamed `tool_calls`,
//! `finish_reason`, and trailing `usage`) into Codex's [`ResponseEvent`] stream.

use crate::auth::SharedAuthProvider;
use crate::common::ResponseEvent;
use crate::common::ResponseStream;
use crate::common::ResponsesApiRequest;
use crate::endpoint::session::EndpointSession;
use crate::error::ApiError;
use crate::error::parse_terminal_provider_error;
use crate::provider::Provider;
use crate::rate_limits::parse_all_rate_limits;
use crate::requests::Compression;
use crate::requests::headers::build_session_headers;
use crate::requests::headers::insert_header;
use crate::requests::headers::subagent_header;
use crate::telemetry::SseTelemetry;
use agent_core_client::ByteStream;
use agent_core_client::EncodedJsonBody;
use agent_core_client::HttpTransport;
use agent_core_client::RequestCompression;
use agent_core_client::RequestTelemetry;
use agent_core_client::StreamResponse;
use agent_core_http_client::CodexHeaderMap;
use agent_core_protocol::models::ContentItem;
use agent_core_protocol::models::ImageDetail;
use agent_core_protocol::models::ImageReference;
use agent_core_protocol::models::ReasoningItemContent;
use agent_core_protocol::models::ReasoningItemReasoningSummary;
use agent_core_protocol::models::ResponseItem;
use agent_core_protocol::protocol::SessionSource;
use agent_core_protocol::protocol::TokenUsage;
use eventsource_stream::Eventsource;
use futures::StreamExt;
use http::HeaderMap;
use http::HeaderValue;
use http::Method;
use serde::Deserialize;
use serde::Serialize;
use serde_json::Map;
use serde_json::Value;
use serde_json::json;
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::time::Instant;
use tokio::time::timeout;
use tracing::debug;
use tracing::instrument;
use tracing::trace;

/// Path of the Chat Completions endpoint, relative to a provider's base URL.
pub const CHAT_COMPLETIONS_PATH: &str = "/chat/completions";

const OPENAI_MODEL_HEADER: &str = "openai-model";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ChatCompletionsStreamOptions {
    pub include_usage: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ChatCompletionsRequest {
    pub model: String,
    pub messages: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_choice: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parallel_tool_calls: Option<bool>,
    pub stream: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream_options: Option<ChatCompletionsStreamOptions>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f64>,
}

impl ChatCompletionsRequest {
    /// Translates a [`ResponsesApiRequest`] into an OpenAI-compatible Chat Completions request.
    pub fn from_responses_request(
        request: &ResponsesApiRequest,
        max_tokens: Option<u64>,
        include_reasoning_content: bool,
    ) -> Result<Self, ApiError> {
        let messages =
            translate_input_to_messages(/*instructions*/ None, &request.input, include_reasoning_content);
        let tools = match &request.tools {
            Some(raw_tools) => {
                let translated = translate_responses_tools_to_chat_tools(raw_tools.as_raw_value().get())?;
                (!translated.is_empty()).then_some(translated)
            }
            None => None,
        };
        let has_tools = tools.is_some();
        let tool_choice = has_tools.then(|| Value::String(request.tool_choice.clone()));
        let parallel_tool_calls = has_tools.then_some(request.parallel_tool_calls);

        Ok(Self {
            model: request.model.clone(),
            messages,
            tools,
            tool_choice,
            parallel_tool_calls,
            stream: true,
            stream_options: Some(ChatCompletionsStreamOptions {
                include_usage: true,
            }),
            max_tokens,
            temperature: request.temperature,
            top_p: request.top_p,
        })
    }
}

/// Translates Codex [`ResponseItem`] history (and optional system instructions) into
/// Chat Completions `messages`.
pub fn translate_input_to_messages(
    instructions: Option<&str>,
    input: &[ResponseItem],
    include_reasoning_content: bool,
) -> Vec<Value> {
    let mut messages: Vec<Value> = Vec::new();
    if let Some(instructions) = instructions
        && !instructions.trim().is_empty()
    {
        messages.push(json!({
            "role": "system",
            "content": instructions,
        }));
    }

    let mut pending_reasoning: Option<String> = None;

    for item in input {
        match item {
            ResponseItem::Reasoning {
                content, summary, ..
            } => {
                if include_reasoning_content {
                    let extracted = extract_reasoning_text(content.as_deref(), summary);
                    if !extracted.is_empty() {
                        match pending_reasoning.as_mut() {
                            Some(existing) => {
                                if !existing.is_empty() {
                                    existing.push('\n');
                                }
                                existing.push_str(&extracted);
                            }
                            None => pending_reasoning = Some(extracted),
                        }
                    }
                }
            }
            ResponseItem::Message { role, content, .. } => {
                let mapped_role = if role == "developer" {
                    "system"
                } else {
                    role.as_str()
                };
                let content_val = translate_content_items(content);
                let mut obj = Map::new();
                obj.insert("role".to_string(), Value::String(mapped_role.to_string()));
                obj.insert("content".to_string(), content_val);
                if mapped_role == "assistant"
                    && let Some(reasoning) = pending_reasoning.take()
                {
                    obj.insert("reasoning_content".to_string(), Value::String(reasoning));
                }
                messages.push(Value::Object(obj));
            }
            ResponseItem::FunctionCall {
                name,
                arguments,
                call_id,
                ..
            } => {
                append_assistant_tool_call(
                    &mut messages,
                    &mut pending_reasoning,
                    call_id,
                    name,
                    arguments,
                );
            }
            ResponseItem::CustomToolCall {
                call_id,
                name,
                input,
                ..
            } => {
                append_assistant_tool_call(
                    &mut messages,
                    &mut pending_reasoning,
                    call_id,
                    name,
                    input,
                );
            }
            ResponseItem::FunctionCallOutput {
                call_id, output, ..
            } => {
                let text = output.body.to_text().unwrap_or_default();
                messages.push(json!({
                    "role": "tool",
                    "tool_call_id": call_id.clone().unwrap_or_default(),
                    "content": text,
                }));
            }
            ResponseItem::CustomToolCallOutput {
                call_id, output, ..
            } => {
                let text = output.body.to_text().unwrap_or_default();
                messages.push(json!({
                    "role": "tool",
                    "tool_call_id": call_id,
                    "content": text,
                }));
            }
            _ => {}
        }
    }

    messages
}

fn append_assistant_tool_call(
    messages: &mut Vec<Value>,
    pending_reasoning: &mut Option<String>,
    call_id: &str,
    name: &str,
    arguments: &str,
) {
    let tool_call = json!({
        "id": call_id,
        "type": "function",
        "function": {
            "name": name,
            "arguments": arguments,
        }
    });

    // Group consecutive tool calls (or tool calls immediately following an assistant message)
    // into a single assistant turn as required by the OpenAI Chat Completions API.
    if let Some(Value::Object(last)) = messages.last_mut()
        && last.get("role").and_then(Value::as_str) == Some("assistant")
    {
        if let Some(reasoning) = pending_reasoning.take()
            && !last.contains_key("reasoning_content")
        {
            last.insert("reasoning_content".to_string(), Value::String(reasoning));
        }
        let tool_calls = last
            .entry("tool_calls".to_string())
            .or_insert_with(|| Value::Array(Vec::new()));
        if let Value::Array(arr) = tool_calls {
            arr.push(tool_call);
            return;
        }
    }

    let mut obj = Map::new();
    obj.insert("role".to_string(), Value::String("assistant".to_string()));
    obj.insert("content".to_string(), Value::Null);
    if let Some(reasoning) = pending_reasoning.take() {
        obj.insert("reasoning_content".to_string(), Value::String(reasoning));
    }
    obj.insert("tool_calls".to_string(), Value::Array(vec![tool_call]));
    messages.push(Value::Object(obj));
}

fn extract_reasoning_text(
    content: Option<&[ReasoningItemContent]>,
    summary: &[ReasoningItemReasoningSummary],
) -> String {
    if let Some(items) = content {
        let parts: Vec<&str> = items
            .iter()
            .map(|item| match item {
                ReasoningItemContent::ReasoningText { text }
                | ReasoningItemContent::Text { text } => text.as_str(),
            })
            .filter(|s| !s.is_empty())
            .collect();
        if !parts.is_empty() {
            return parts.join("\n");
        }
    }
    summary
        .iter()
        .map(|s| match s {
            ReasoningItemReasoningSummary::SummaryText { text } => text.as_str(),
        })
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn translate_content_items(content: &[ContentItem]) -> Value {
    let has_non_text = content
        .iter()
        .any(|item| !matches!(item, ContentItem::InputText { .. } | ContentItem::OutputText { .. }));

    if !has_non_text {
        let mut combined = String::new();
        for item in content {
            match item {
                ContentItem::InputText { text } | ContentItem::OutputText { text, .. } => {
                    if !combined.is_empty() && !text.is_empty() {
                        combined.push('\n');
                    }
                    combined.push_str(text);
                }
                _ => {}
            }
        }
        return Value::String(combined);
    }

    let mut parts = Vec::with_capacity(content.len());
    for item in content {
        match item {
            ContentItem::InputText { text } | ContentItem::OutputText { text, .. } => {
                parts.push(json!({
                    "type": "text",
                    "text": text,
                }));
            }
            ContentItem::InputImage { image, detail } => {
                if let ImageReference::Inline { image_url } = image {
                    let mut img_obj = Map::new();
                    img_obj.insert("url".to_string(), Value::String(image_url.clone()));
                    if let Some(detail) = detail {
                        let detail_str = match detail {
                            ImageDetail::Auto => "auto",
                            ImageDetail::Low => "low",
                            ImageDetail::High => "high",
                            ImageDetail::Original => "high",
                        };
                        img_obj.insert("detail".to_string(), Value::String(detail_str.to_string()));
                    }
                    parts.push(json!({
                        "type": "image_url",
                        "image_url": Value::Object(img_obj),
                    }));
                }
            }
            ContentItem::InputAudio { .. } => {}
        }
    }
    Value::Array(parts)
}

/// Translates Responses API tool definitions (flat `{type: "function", name, ...}`) into
/// Chat Completions tool definitions (`{type: "function", function: {name, ...}}`).
///
/// Already-nested Chat Completions function tools are preserved as-is, and non-function
/// Responses-only built-in tools are omitted.
pub fn translate_responses_tools_to_chat_tools(raw_tools_json: &str) -> Result<Vec<Value>, ApiError> {
    let parsed: Value = serde_json::from_str(raw_tools_json)
        .map_err(|e| ApiError::Stream(format!("failed to parse tools JSON for chat completions: {e}")))?;
    let Some(items) = parsed.as_array() else {
        return Ok(Vec::new());
    };

    let mut out = Vec::new();
    for tool in items {
        let Some(obj) = tool.as_object() else {
            continue;
        };
        if obj.get("type").and_then(Value::as_str) != Some("function") {
            continue;
        }
        // Already in Chat Completions nested shape: {"type": "function", "function": {...}}
        if obj.get("function").is_some_and(Value::is_object) {
            out.push(tool.clone());
            continue;
        }
        let Some(name) = obj.get("name").and_then(Value::as_str) else {
            continue;
        };
        let mut func = Map::new();
        func.insert("name".to_string(), Value::String(name.to_string()));
        if let Some(description) = obj.get("description") {
            func.insert("description".to_string(), description.clone());
        }
        if let Some(parameters) = obj.get("parameters") {
            func.insert("parameters".to_string(), parameters.clone());
        }
        if let Some(strict) = obj.get("strict") {
            func.insert("strict".to_string(), strict.clone());
        }
        out.push(json!({
            "type": "function",
            "function": Value::Object(func),
        }));
    }
    Ok(out)
}

#[derive(Default)]
pub struct ChatCompletionsOptions {
    pub session_id: Option<String>,
    pub thread_id: Option<String>,
    pub session_source: Option<SessionSource>,
    pub extra_headers: HeaderMap,
    pub compression: Compression,
}

pub struct ChatCompletionsClient<T: HttpTransport> {
    session: EndpointSession<T>,
    sse_telemetry: Option<Arc<dyn SseTelemetry>>,
}

impl<T: HttpTransport> ChatCompletionsClient<T> {
    pub fn new(transport: T, provider: Provider, auth: SharedAuthProvider) -> Self {
        Self {
            session: EndpointSession::new(transport, provider, auth),
            sse_telemetry: None,
        }
    }

    pub fn with_telemetry(
        self,
        request: Option<Arc<dyn RequestTelemetry>>,
        sse: Option<Arc<dyn SseTelemetry>>,
    ) -> Self {
        Self {
            session: self.session.with_request_telemetry(request),
            sse_telemetry: sse,
        }
    }

    pub async fn stream_request(
        &self,
        request: ChatCompletionsRequest,
        options: ChatCompletionsOptions,
    ) -> Result<ResponseStream, ApiError> {
        self.stream_request_with_observer(request, options, |_| {})
            .await
    }

    #[instrument(
        name = "chat_completions.stream_request",
        level = "info",
        skip_all,
        fields(
            transport = "chat_completions_http",
            http.method = "POST",
            api.path = CHAT_COMPLETIONS_PATH
        )
    )]
    pub async fn stream_request_with_observer(
        &self,
        request: ChatCompletionsRequest,
        options: ChatCompletionsOptions,
        on_encoded: impl FnOnce(&bytes::Bytes),
    ) -> Result<ResponseStream, ApiError> {
        let ChatCompletionsOptions {
            session_id,
            thread_id,
            session_source,
            extra_headers,
            compression,
        } = options;

        let body = EncodedJsonBody::encode(&request)
            .map_err(|e| ApiError::Stream(format!("failed to encode chat completions request: {e}")))?;

        on_encoded(body.shared_bytes());

        let mut headers = extra_headers;
        if let Some(ref thread_id) = thread_id {
            insert_header(&mut headers, "x-client-request-id", thread_id);
        }
        headers.extend(build_session_headers(session_id, thread_id));
        if let Some(subagent) = subagent_header(&session_source) {
            insert_header(&mut headers, "x-openai-subagent", &subagent);
        }

        let request_compression = match compression {
            Compression::None => RequestCompression::None,
            Compression::Zstd => RequestCompression::Zstd,
        };

        let stream_response = self
            .session
            .stream_encoded_json_with(
                Method::POST,
                CHAT_COMPLETIONS_PATH,
                headers,
                Some(body),
                |req| {
                    req.headers.insert(
                        http::header::ACCEPT,
                        HeaderValue::from_static("text/event-stream"),
                    );
                    req.compression = request_compression;
                },
            )
            .await?;

        Ok(spawn_chat_completions_stream(
            stream_response,
            self.session.provider().stream_idle_timeout,
            self.sse_telemetry.clone(),
        ))
    }
}

/// Spawns a background task that parses a Chat Completions SSE [`StreamResponse`]
/// into Codex's [`ResponseStream`].
pub fn spawn_chat_completions_stream(
    stream_response: StreamResponse,
    idle_timeout: Duration,
    telemetry: Option<Arc<dyn SseTelemetry>>,
) -> ResponseStream {
    let rate_limit_snapshots = parse_all_rate_limits(&stream_response.headers);
    let server_model = stream_response
        .headers
        .get(OPENAI_MODEL_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(ToString::to_string);
    let upstream_request_id = CodexHeaderMap::from_http(&stream_response.headers)
        .preferred_request_id()
        .map(str::to_string);

    let (tx_event, rx_event) = mpsc::channel::<Result<ResponseEvent, ApiError>>(1600);
    tokio::spawn(async move {
        if let Some(model) = server_model {
            let _ = tx_event.send(Ok(ResponseEvent::ServerModel(model))).await;
        }
        for snapshot in rate_limit_snapshots {
            let _ = tx_event.send(Ok(ResponseEvent::RateLimits(snapshot))).await;
        }
        process_chat_completions_sse(stream_response.bytes, tx_event, idle_timeout, telemetry)
            .await;
    });

    ResponseStream {
        routing_affinity: None,
        rx_event,
        upstream_request_id,
        interrupt: None,
    }
}

#[derive(Debug, Deserialize)]
struct ChatCompletionChunk {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    choices: Vec<ChatCompletionChunkChoice>,
    #[serde(default)]
    usage: Option<ChatCompletionUsage>,
    #[serde(default)]
    error: Option<Value>,
}

#[derive(Debug, Deserialize)]
struct ChatCompletionChunkChoice {
    #[serde(default)]
    delta: Option<ChatCompletionDelta>,
    #[serde(default)]
    finish_reason: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ChatCompletionDelta {
    #[serde(default)]
    content: Option<String>,
    /// DeepSeek / OpenAI-compatible reasoning content delta.
    #[serde(default)]
    reasoning_content: Option<String>,
    /// Alternative reasoning field used by some OpenAI-compatible gateways.
    #[serde(default)]
    reasoning: Option<String>,
    #[serde(default)]
    tool_calls: Option<Vec<ChatCompletionToolCallDelta>>,
}

#[derive(Debug, Deserialize)]
struct ChatCompletionToolCallDelta {
    #[serde(default)]
    index: usize,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    function: Option<ChatCompletionFunctionDelta>,
}

#[derive(Debug, Deserialize)]
struct ChatCompletionFunctionDelta {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    arguments: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ChatCompletionUsage {
    #[serde(default)]
    prompt_tokens: i64,
    #[serde(default)]
    completion_tokens: i64,
    #[serde(default)]
    total_tokens: i64,
    #[serde(default)]
    prompt_tokens_details: Option<ChatPromptTokensDetails>,
    #[serde(default)]
    completion_tokens_details: Option<ChatCompletionTokensDetails>,
}

#[derive(Debug, Default, Deserialize)]
struct ChatPromptTokensDetails {
    #[serde(default)]
    cached_tokens: i64,
}

#[derive(Debug, Default, Deserialize)]
struct ChatCompletionTokensDetails {
    #[serde(default)]
    reasoning_tokens: i64,
}

impl From<ChatCompletionUsage> for TokenUsage {
    fn from(usage: ChatCompletionUsage) -> Self {
        let total_tokens = if usage.total_tokens > 0 {
            usage.total_tokens
        } else {
            usage.prompt_tokens + usage.completion_tokens
        };
        TokenUsage {
            input_tokens: usage.prompt_tokens,
            cached_input_tokens: usage
                .prompt_tokens_details
                .map_or(0, |details| details.cached_tokens),
            cache_write_input_tokens: 0,
            output_tokens: usage.completion_tokens,
            reasoning_output_tokens: usage
                .completion_tokens_details
                .map_or(0, |details| details.reasoning_tokens),
            total_tokens,
            codex_rollout_budget_units: None,
        }
    }
}

#[derive(Debug, Default)]
struct AccumulatedToolCall {
    id: String,
    name: String,
    arguments: String,
}

#[derive(Debug, Default)]
struct ChatSseState {
    saw_any_chunk: bool,
    emitted_created: bool,
    emitted_message_added: bool,
    emitted_reasoning_done: bool,
    response_id: Option<String>,
    reasoning_text: String,
    assistant_text: String,
    tool_calls: BTreeMap<usize, AccumulatedToolCall>,
    finish_reason: Option<String>,
    token_usage: Option<TokenUsage>,
}

impl ChatSseState {
    fn handle_chunk(&mut self, chunk: ChatCompletionChunk) -> Result<Vec<ResponseEvent>, ApiError> {
        if let Some(err_val) = chunk.error.as_ref() {
            if let Some(api_err) = parse_terminal_provider_error(Some(err_val), None) {
                return Err(api_err);
            }
            let message = err_val
                .get("message")
                .and_then(Value::as_str)
                .map(ToString::to_string)
                .unwrap_or_else(|| err_val.to_string());
            return Err(ApiError::Stream(message));
        }

        self.saw_any_chunk = true;
        if self.response_id.is_none()
            && let Some(id) = chunk.id
            && !id.is_empty()
        {
            self.response_id = Some(id);
        }

        let mut events = Vec::new();
        if !self.emitted_created {
            self.emitted_created = true;
            events.push(ResponseEvent::Created {
                response_id: self.response_id.clone(),
            });
        }

        if let Some(usage) = chunk.usage {
            self.token_usage = Some(usage.into());
        }

        for choice in chunk.choices {
            if let Some(delta) = choice.delta {
                let reasoning_delta = delta.reasoning_content.or(delta.reasoning);
                if let Some(reasoning_delta) = reasoning_delta
                    && !reasoning_delta.is_empty()
                {
                    self.reasoning_text.push_str(&reasoning_delta);
                    events.push(ResponseEvent::ReasoningContentDelta {
                        delta: reasoning_delta,
                        content_index: 0,
                    });
                }

                if let Some(content_delta) = delta.content
                    && !content_delta.is_empty()
                {
                    self.flush_reasoning_if_needed(&mut events);
                    if !self.emitted_message_added {
                        self.emitted_message_added = true;
                        events.push(ResponseEvent::OutputItemAdded(ResponseItem::Message {
                            encrypted_content: None,
                            status: Some("in_progress".to_string()),
                            id: None,
                            role: "assistant".to_string(),
                            content: Vec::new(),
                            phase: None,
                            internal_chat_message_metadata_passthrough: None,
                        }));
                    }
                    self.assistant_text.push_str(&content_delta);
                    events.push(ResponseEvent::OutputTextDelta(content_delta));
                }

                if let Some(tool_call_deltas) = delta.tool_calls {
                    self.flush_reasoning_if_needed(&mut events);
                    for tc_delta in tool_call_deltas {
                        let entry = self.tool_calls.entry(tc_delta.index).or_default();
                        if let Some(id) = tc_delta.id
                            && !id.is_empty()
                        {
                            entry.id = id;
                        }
                        if let Some(func) = tc_delta.function {
                            if let Some(name) = func.name
                                && !name.is_empty()
                            {
                                entry.name.push_str(&name);
                            }
                            if let Some(args) = func.arguments
                                && !args.is_empty()
                            {
                                entry.arguments.push_str(&args);
                            }
                        }
                    }
                }
            }

            if let Some(reason) = choice.finish_reason
                && !reason.is_empty()
            {
                if reason == "content_filter" {
                    return Err(ApiError::ContentFilter);
                }
                self.finish_reason = Some(reason);
            }
        }

        Ok(events)
    }

    fn flush_reasoning_if_needed(&mut self, events: &mut Vec<ResponseEvent>) {
        if !self.reasoning_text.is_empty() && !self.emitted_reasoning_done {
            self.emitted_reasoning_done = true;
            let text = std::mem::take(&mut self.reasoning_text);
            events.push(ResponseEvent::OutputItemDone(ResponseItem::Reasoning {
                id: None,
                summary: Vec::new(),
                content: Some(vec![ReasoningItemContent::ReasoningText { text }]),
                encrypted_content: None,
                internal_chat_message_metadata_passthrough: None,
            }));
        }
    }

    fn finish(mut self) -> Result<Vec<ResponseEvent>, ApiError> {
        if !self.saw_any_chunk {
            return Err(ApiError::Stream(
                "chat completions stream closed before yielding any events".to_string(),
            ));
        }

        let mut events = Vec::new();
        self.flush_reasoning_if_needed(&mut events);

        if !self.assistant_text.is_empty() {
            events.push(ResponseEvent::OutputItemDone(ResponseItem::Message {
                encrypted_content: None,
                status: Some("completed".to_string()),
                id: None,
                role: "assistant".to_string(),
                content: vec![ContentItem::OutputText {
                    text: self.assistant_text,
                    annotations: None,
                    logprobs: None,
                }],
                phase: None,
                internal_chat_message_metadata_passthrough: None,
            }));
        }

        for (index, tc) in self.tool_calls {
            let call_id = if tc.id.is_empty() {
                format!("call_{index}")
            } else {
                tc.id
            };
            events.push(ResponseEvent::OutputItemDone(ResponseItem::FunctionCall {
                encrypted_content: None,
                status: Some("completed".to_string()),
                id: None,
                name: tc.name,
                namespace: None,
                arguments: tc.arguments,
                encrypted_function_args: None,
                call_id,
                internal_chat_message_metadata_passthrough: None,
            }));
        }

        let end_turn = match self.finish_reason.as_deref() {
            Some("tool_calls" | "function_call") => Some(false),
            Some("stop") => Some(true),
            _ => None,
        };

        events.push(ResponseEvent::Completed {
            response_id: self.response_id.unwrap_or_default(),
            token_usage: self.token_usage,
            usage_metadata: None,
            reasoning_removals: None,
            end_turn,
        });

        Ok(events)
    }
}

/// Processes a raw Chat Completions SSE byte stream and emits [`ResponseEvent`] items on `tx_event`.
pub async fn process_chat_completions_sse(
    stream: ByteStream,
    tx_event: mpsc::Sender<Result<ResponseEvent, ApiError>>,
    idle_timeout: Duration,
    telemetry: Option<Arc<dyn SseTelemetry>>,
) {
    let mut stream = stream.eventsource();
    let mut state = ChatSseState::default();

    loop {
        let start = Instant::now();
        let next_item = tokio::select! {
            biased;
            _ = tx_event.closed() => return,
            response = timeout(idle_timeout, stream.next()) => response,
        };
        let duration = start.elapsed();
        if let Some(t) = telemetry.as_ref() {
            t.on_sse_poll(&next_item, duration);
        }

        let sse = match next_item {
            Ok(Some(Ok(sse))) => sse,
            Ok(Some(Err(err))) => {
                let _ = tx_event
                    .send(Err(ApiError::Stream(format!(
                        "chat completions SSE stream error: {err}"
                    ))))
                    .await;
                return;
            }
            Ok(None) => {
                // Clean EOF without explicit [DONE] (or after all frames).
                break;
            }
            Err(_) => {
                let _ = tx_event
                    .send(Err(ApiError::Stream(
                        "idle timeout waiting for chat completions SSE".to_string(),
                    )))
                    .await;
                return;
            }
        };

        let data = sse.data.trim();
        if data.is_empty() {
            continue;
        }
        if data == "[DONE]" {
            trace!("chat completions SSE received [DONE]");
            break;
        }

        let chunk: ChatCompletionChunk = match serde_json::from_str(data) {
            Ok(chunk) => chunk,
            Err(err) => {
                debug!("failed to parse chat completions SSE chunk: {err}; data={data}");
                let _ = tx_event
                    .send(Err(ApiError::Stream(format!(
                        "failed to parse chat completions SSE chunk: {err}"
                    ))))
                    .await;
                return;
            }
        };

        match state.handle_chunk(chunk) {
            Ok(events) => {
                for event in events {
                    if tx_event.send(Ok(event)).await.is_err() {
                        return;
                    }
                }
            }
            Err(err) => {
                let _ = tx_event.send(Err(err)).await;
                return;
            }
        }
    }

    match state.finish() {
        Ok(events) => {
            for event in events {
                if tx_event.send(Ok(event)).await.is_err() {
                    return;
                }
            }
        }
        Err(err) => {
            let _ = tx_event.send(Err(err)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytes::Bytes;
    use agent_core_client::TransportError;
    use agent_core_protocol::models::FunctionCallOutputBody;
    use agent_core_protocol::models::FunctionCallOutputPayload;
    use futures::stream;
    use pretty_assertions::assert_eq;
    use serde_json::value::RawValue;

    fn byte_stream_from_chunks(chunks: Vec<&'static str>) -> ByteStream {
        Box::pin(stream::iter(
            chunks
                .into_iter()
                .map(|c| Ok::<Bytes, TransportError>(Bytes::from_static(c.as_bytes()))),
        ))
    }

    async fn collect_sse_events(chunks: Vec<&'static str>) -> Vec<Result<ResponseEvent, ApiError>> {
        let (tx, mut rx) = mpsc::channel(64);
        process_chat_completions_sse(
            byte_stream_from_chunks(chunks),
            tx,
            Duration::from_secs(5),
            None,
        )
        .await;
        let mut out = Vec::new();
        while let Some(ev) = rx.recv().await {
            out.push(ev);
        }
        out
    }

    #[test]
    fn request_translation_maps_messages_tools_and_options() {
        let raw_tools = RawValue::from_string(
            serde_json::to_string(&json!([
                {
                    "type": "function",
                    "name": "read_file",
                    "description": "Reads a file",
                    "strict": true,
                    "parameters": {
                        "type": "object",
                        "properties": { "path": { "type": "string" } },
                        "required": ["path"]
                    }
                },
                {
                    "type": "web_search"
                }
            ]))
            .unwrap(),
        )
        .unwrap();

        let req = ResponsesApiRequest {
            model: "deepseek-reasoner".to_string(),
            stream: true,
            service_tier: None,
            temperature: Some(0.65),
            top_p: Some(0.9),
            input: vec![
                ResponseItem::Message {
                    encrypted_content: None,
                    status: None,
                    id: None,
                    role: "developer".to_string(),
                    content: vec![ContentItem::InputText {
                        text: "You are a DFT engineer.".to_string(),
                    }],
                    phase: None,
                    internal_chat_message_metadata_passthrough: None,
                },
                ResponseItem::Message {
                    encrypted_content: None,
                    status: None,
                    id: None,
                    role: "user".to_string(),
                    content: vec![ContentItem::InputText {
                        text: "Inspect scan_chain.v".to_string(),
                    }],
                    phase: None,
                    internal_chat_message_metadata_passthrough: None,
                },
                ResponseItem::Reasoning {
                    id: None,
                    summary: vec![],
                    content: Some(vec![ReasoningItemContent::ReasoningText {
                        text: "Need to read scan_chain.v first.".to_string(),
                    }]),
                    encrypted_content: None,
                    internal_chat_message_metadata_passthrough: None,
                },
                ResponseItem::FunctionCall {
                    encrypted_content: None,
                    status: None,
                    id: None,
                    name: "read_file".to_string(),
                    namespace: None,
                    arguments: r#"{"path":"scan_chain.v"}"#.to_string(),
                    encrypted_function_args: None,
                    call_id: "call_1".to_string(),
                    internal_chat_message_metadata_passthrough: None,
                },
                ResponseItem::FunctionCallOutput {
                    id: None,
                    call_id: Some("call_1".to_string()),
                    name: Some("read_file".to_string()),
                    namespace: None,
                    output: FunctionCallOutputPayload {
                        body: FunctionCallOutputBody::Text("module scan_chain; endmodule".to_string()),
                        success: Some(true),
                    },
                    internal_chat_message_metadata_passthrough: None,
                },
            ],
            tools: Some(Arc::<RawValue>::from(raw_tools).into()),
            tool_choice: "auto".to_string(),
            parallel_tool_calls: true,
            reasoning: None,
            store: false,
            stream_options: None,
            include: vec![],
            prompt_cache_key: None,
            prompt_cache_options: None,
            text: None,
            client_metadata: None,
            access_programs: None,
            request_country: Default::default(),
        };

        let chat_req =
            ChatCompletionsRequest::from_responses_request(&req, Some(4096), true).unwrap();

        assert_eq!(chat_req.model, "deepseek-reasoner");
        assert!(chat_req.stream);
        assert_eq!(
            chat_req.stream_options,
            Some(ChatCompletionsStreamOptions {
                include_usage: true
            })
        );
        assert_eq!(chat_req.max_tokens, Some(4096));
        assert_eq!(chat_req.temperature, Some(0.65));
        assert_eq!(chat_req.top_p, Some(0.9));
        assert_eq!(chat_req.tool_choice, Some(Value::String("auto".to_string())));
        assert_eq!(chat_req.parallel_tool_calls, Some(true));

        let tools = chat_req.tools.expect("function tool should be translated");
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0]["type"], "function");
        assert_eq!(tools[0]["function"]["name"], "read_file");
        assert_eq!(tools[0]["function"]["strict"], true);

        assert_eq!(chat_req.messages.len(), 4);
        assert_eq!(chat_req.messages[0]["role"], "system");
        assert_eq!(chat_req.messages[0]["content"], "You are a DFT engineer.");
        assert_eq!(chat_req.messages[1]["role"], "user");
        assert_eq!(chat_req.messages[1]["content"], "Inspect scan_chain.v");
        assert_eq!(chat_req.messages[2]["role"], "assistant");
        assert_eq!(
            chat_req.messages[2]["reasoning_content"],
            "Need to read scan_chain.v first."
        );
        assert_eq!(chat_req.messages[2]["tool_calls"][0]["id"], "call_1");
        assert_eq!(
            chat_req.messages[2]["tool_calls"][0]["function"]["name"],
            "read_file"
        );
        assert_eq!(chat_req.messages[3]["role"], "tool");
        assert_eq!(chat_req.messages[3]["tool_call_id"], "call_1");
        assert_eq!(chat_req.messages[3]["content"], "module scan_chain; endmodule");
    }

    #[tokio::test]
    async fn sse_parses_text_deltas_usage_and_done() {
        let sse = vec![
            "data: {\"id\":\"chatcmpl-1\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"Hello \"},\"finish_reason\":null}]}\n\n",
            "data: {\"id\":\"chatcmpl-1\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"world!\"},\"finish_reason\":null}]}\n\n",
            "data: {\"id\":\"chatcmpl-1\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
            "data: {\"id\":\"chatcmpl-1\",\"choices\":[],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":5,\"total_tokens\":17}}\n\n",
            "data: [DONE]\n\n",
        ];

        let events = collect_sse_events(sse).await;
        let events: Vec<ResponseEvent> = events.into_iter().map(Result::unwrap).collect();

        assert!(matches!(
            &events[0],
            ResponseEvent::Created { response_id: Some(id) } if id == "chatcmpl-1"
        ));
        assert!(matches!(&events[1], ResponseEvent::OutputItemAdded(ResponseItem::Message { .. })));
        assert!(matches!(&events[2], ResponseEvent::OutputTextDelta(s) if s == "Hello "));
        assert!(matches!(&events[3], ResponseEvent::OutputTextDelta(s) if s == "world!"));
        assert!(matches!(
            &events[4],
            ResponseEvent::OutputItemDone(ResponseItem::Message { role, content, .. })
                if role == "assistant"
                    && matches!(content.as_slice(), [ContentItem::OutputText { text, .. }] if text == "Hello world!")
        ));
        match &events[5] {
            ResponseEvent::Completed {
                response_id,
                token_usage,
                end_turn,
                ..
            } => {
                assert_eq!(response_id, "chatcmpl-1");
                assert_eq!(*end_turn, Some(true));
                let usage = token_usage.as_ref().expect("usage should be present");
                assert_eq!(usage.input_tokens, 12);
                assert_eq!(usage.output_tokens, 5);
                assert_eq!(usage.total_tokens, 17);
            }
            other => panic!("expected Completed, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn sse_parses_deepseek_reasoning_content_deltas() {
        let sse = vec![
            "data: {\"id\":\"chatcmpl-ds\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"reasoning_content\":\"Step 1. \"},\"finish_reason\":null}]}\n\n",
            "data: {\"id\":\"chatcmpl-ds\",\"choices\":[{\"index\":0,\"delta\":{\"reasoning_content\":\"Step 2.\"},\"finish_reason\":null}]}\n\n",
            "data: {\"id\":\"chatcmpl-ds\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Final answer\"},\"finish_reason\":null}]}\n\n",
            "data: {\"id\":\"chatcmpl-ds\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":20,\"completion_tokens\":10,\"total_tokens\":30,\"completion_tokens_details\":{\"reasoning_tokens\":6}}}\n\n",
            "data: [DONE]\n\n",
        ];

        let events: Vec<ResponseEvent> = collect_sse_events(sse)
            .await
            .into_iter()
            .map(Result::unwrap)
            .collect();

        assert!(matches!(
            &events[1],
            ResponseEvent::ReasoningContentDelta { delta, content_index: 0 } if delta == "Step 1. "
        ));
        assert!(matches!(
            &events[2],
            ResponseEvent::ReasoningContentDelta { delta, content_index: 0 } if delta == "Step 2."
        ));
        assert!(matches!(
            &events[3],
            ResponseEvent::OutputItemDone(ResponseItem::Reasoning { content: Some(items), .. })
                if matches!(items.as_slice(), [ReasoningItemContent::ReasoningText { text }] if text == "Step 1. Step 2.")
        ));
        assert!(matches!(&events[4], ResponseEvent::OutputItemAdded(ResponseItem::Message { .. })));
        assert!(matches!(&events[5], ResponseEvent::OutputTextDelta(s) if s == "Final answer"));
        assert!(matches!(
            &events[6],
            ResponseEvent::OutputItemDone(ResponseItem::Message { .. })
        ));
        match &events[7] {
            ResponseEvent::Completed { token_usage, .. } => {
                let usage = token_usage.as_ref().unwrap();
                assert_eq!(usage.reasoning_output_tokens, 6);
                assert_eq!(usage.total_tokens, 30);
            }
            other => panic!("expected Completed, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn sse_reassembles_fragmented_multi_chunk_tool_calls_by_index() {
        let sse = vec![
            "data: {\"id\":\"chatcmpl-tc\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"tool_calls\":[{\"index\":0,\"id\":\"call_alpha\",\"type\":\"function\",\"function\":{\"name\":\"read_\",\"arguments\":\"{\\\"path\\\":\"}}]},\"finish_reason\":null}]}\n\n",
            "data: {\"id\":\"chatcmpl-tc\",\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":1,\"id\":\"call_beta\",\"type\":\"function\",\"function\":{\"name\":\"run_cmd\",\"arguments\":\"{\\\"cmd\\\":\"}}]},\"finish_reason\":null}]}\n\n",
            "data: {\"id\":\"chatcmpl-tc\",\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"name\":\"file\",\"arguments\":\"\\\"a.v\\\"}\"}}]},\"finish_reason\":null}]}\n\n",
            "data: {\"id\":\"chatcmpl-tc\",\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":1,\"function\":{\"arguments\":\"\\\"ls\\\"}\"}}]},\"finish_reason\":null}]}\n\n",
            "data: {\"id\":\"chatcmpl-tc\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n",
            "data: [DONE]\n\n",
        ];

        let events: Vec<ResponseEvent> = collect_sse_events(sse)
            .await
            .into_iter()
            .map(Result::unwrap)
            .collect();

        assert_eq!(events.len(), 4);
        assert!(matches!(&events[0], ResponseEvent::Created { .. }));
        assert!(matches!(
            &events[1],
            ResponseEvent::OutputItemDone(ResponseItem::FunctionCall {
                call_id,
                name,
                arguments,
                ..
            }) if call_id == "call_alpha" && name == "read_file" && arguments == r#"{"path":"a.v"}"#
        ));
        assert!(matches!(
            &events[2],
            ResponseEvent::OutputItemDone(ResponseItem::FunctionCall {
                call_id,
                name,
                arguments,
                ..
            }) if call_id == "call_beta" && name == "run_cmd" && arguments == r#"{"cmd":"ls"}"#
        ));
        assert!(matches!(
            &events[3],
            ResponseEvent::Completed {
                end_turn: Some(false),
                ..
            }
        ));
    }

    #[tokio::test]
    async fn sse_handles_empty_stream_and_error_chunks() {
        let empty = collect_sse_events(vec![]).await;
        assert_eq!(empty.len(), 1);
        assert!(matches!(&empty[0], Err(ApiError::Stream(msg)) if msg.contains("before yielding any events")));

        let err_chunk = collect_sse_events(vec![
            "data: {\"error\":{\"message\":\"rate limit reached\",\"type\":\"rate_limit_error\"}}\n\n",
        ])
        .await;
        assert_eq!(err_chunk.len(), 1);
        assert!(matches!(&err_chunk[0], Err(ApiError::Stream(msg)) if msg.contains("rate limit reached")));

        let malformed = collect_sse_events(vec!["data: {not-valid-json}\n\n"]).await;
        assert_eq!(malformed.len(), 1);
        assert!(matches!(&malformed[0], Err(ApiError::Stream(msg)) if msg.contains("failed to parse")));

        let filtered = collect_sse_events(vec![
            "data: {\"id\":\"chatcmpl-cf\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"content_filter\"}]}\n\n",
        ])
        .await;
        assert!(filtered.iter().any(|ev| matches!(ev, Err(ApiError::ContentFilter))));
    }
}
