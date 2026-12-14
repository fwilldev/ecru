//! Prompt AI: one OpenAI-compatible chat client for every package with an `llm.yaml` and for keyless
//! custom endpoints (a local server). Keys come from the key store and are attached here; the frontend
//! sends `{providerId, model, messages}` and receives the stream through a Tauri channel. Images travel
//! as library asset ids and become `image_url` data URLs here (the router's 512 px JPEG preview).

use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, State, ipc::Channel};
use tokio::sync::Notify;

use crate::{
    Core, claude_code, db, jobs, keys, library,
    llm_tools::{ToolAcc, ToolCall},
    oauth,
    providers::Package,
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Until the response headers arrive (a cold local model can take a while to load).
const FIRST_BYTE_TIMEOUT: Duration = Duration::from_secs(90);
/// Silence between two stream chunks.
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
const TOTAL_TIMEOUT: Duration = Duration::from_secs(300);
const MODELS_TTL: Duration = Duration::from_secs(60 * 60);
const MAX_IMAGE: u64 = 5 * 1024 * 1024;
const EXCERPT: usize = 300;

/// Prepended to every character request by the core, whatever system prompt the user edited.
pub const ADULT_RULE: &str = "Hard rule: every character is an adult, at least 21 years old, and must be described and shown as clearly adult. Never describe, suggest or depict a minor or a childlike body, face or age. If the request asks for anything else, make the character an adult anyway.";

/// Pointers checked for a vision flag when `llm.yaml` names none (OpenRouter, NanoGPT `detailed`, others).
const VISION_POINTERS: [&str; 4] = [
    "/architecture/input_modalities",
    "/input_modalities",
    "/capabilities/vision",
    "/vision",
];

/// Wire format (`llm.yaml` `api`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Api {
    Openai,
    OpenaiResponses,
    ClaudeCode,
}

/// An OpenAI-compatible text API: from a package's `llm.yaml`, or a custom keyless endpoint.
#[derive(Debug, Clone)]
pub struct Endpoint {
    pub api: Api,
    /// `llm.yaml` `models.static`: a fixed list instead of a request.
    pub static_models: Vec<LlmModel>,
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub models: ModelsDef,
    pub default_model: Option<String>,
    /// `llm.yaml` `chat_default_model`: the suggestion for the chat (needs tools), else `default_model`.
    pub chat_default_model: Option<String>,
    pub key_env: Option<String>,
    /// `llm.yaml` `extra_body`: merged into every chat request.
    pub extra_body: Option<Value>,
    /// `llm.yaml` `thinking`: how the chat's thinking setting goes on the wire.
    pub thinking: ThinkingParam,
    /// The package, when the endpoint comes from one: its hosts and auth header apply.
    pub package: Option<Package>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ModelsDef {
    #[serde(default)]
    pub url: String,
    #[serde(default = "default_items")]
    pub items: String,
    #[serde(default = "default_id")]
    pub id: String,
    pub name: Option<String>,
    pub vision: Option<String>,
    /// JSON Pointer to the tool-support flag: a boolean, or a list/string of supported parameters containing `tools`.
    pub tools_path: Option<String>,
    /// Tool support of models the list says nothing about; missing = unknown.
    pub tools_default: Option<bool>,
    #[serde(default, rename = "where")]
    pub where_: BTreeMap<String, String>,
}

fn default_items() -> String {
    "/data".into()
}
fn default_id() -> String {
    "/id".into()
}

impl Endpoint {
    pub fn from_package(pkg: &Package) -> Option<Self> {
        let llm = pkg.llm.as_ref()?;
        let m = pkg.manifest.as_ref()?;
        let api = match llm["api"].as_str()? {
            "openai-responses" => Api::OpenaiResponses,
            "claude-code" => Api::ClaudeCode,
            _ => Api::Openai,
        };
        let static_models = llm["models"]["static"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| {
                let id = m["id"].as_str()?.to_owned();
                Some(LlmModel {
                    name: m["name"].as_str().unwrap_or(&id).to_owned(),
                    vision: m["vision"].as_bool(),
                    price: None,
                    tools: m["tools"].as_bool(),
                    reasoning: m["reasoning"].as_bool(),
                    context: m["context"].as_u64(),
                    filled: Vec::new(),
                    id,
                })
            })
            .collect();
        let mut models: ModelsDef = serde_json::from_value(llm["models"].clone()).ok()?;
        models.url = models.url.trim().to_owned();
        Some(Self {
            api,
            static_models,
            id: pkg.id.clone(),
            name: m.name.clone(),
            base_url: llm["base_url"]
                .as_str()
                .unwrap_or_default()
                .trim_end_matches('/')
                .to_owned(),
            models,
            default_model: llm["default_model"].as_str().map(Into::into),
            chat_default_model: llm["chat_default_model"].as_str().map(Into::into),
            key_env: llm["key_env"].as_str().map(Into::into),
            extra_body: llm.get("extra_body").filter(|v| v.is_object()).cloned(),
            thinking: match llm["thinking"].as_str() {
                Some("openrouter") => ThinkingParam::Openrouter,
                Some("deepseek") => ThinkingParam::Deepseek,
                Some("none") => ThinkingParam::None,
                _ => ThinkingParam::ReasoningEffort,
            },
            package: Some(pkg.clone()),
        })
    }

    pub fn custom(e: &db::LlmEndpoint) -> Self {
        let base = e.base_url.trim_end_matches('/').to_owned();
        Self {
            api: Api::Openai,
            static_models: Vec::new(),
            id: e.id.clone(),
            name: e.name.clone(),
            models: ModelsDef {
                url: format!("{base}/models"),
                ..ModelsDef::default_with()
            },
            base_url: base,
            default_model: None,
            chat_default_model: None,
            key_env: None,
            extra_body: None,
            thinking: ThinkingParam::ReasoningEffort,
            package: None,
        }
    }

    /// Adds `extra_body` where the body has no such field: the client's fields (and the chat's
    /// thinking setting) win over the package's hints.
    pub fn with_extra(&self, mut body: Value) -> Value {
        if let (Some(Value::Object(extra)), Some(b)) = (&self.extra_body, body.as_object_mut()) {
            for (k, v) in extra {
                if !matches!(k.as_str(), "model" | "messages" | "stream" | "max_tokens") {
                    b.entry(k.clone()).or_insert_with(|| v.clone());
                }
            }
        }
        body
    }

    /// Package endpoints may only reach their declared hosts (same rule as catalog requests);
    /// custom endpoints never carry a key, so any http(s) URL is fine.
    pub fn url(&self, url: &str) -> Result<reqwest::Url, String> {
        match self.package.as_ref().and_then(|p| p.manifest.as_ref()) {
            Some(m) => crate::catalog::allowed_url(m, url),
            None => {
                let u = reqwest::Url::parse(url).map_err(|e| format!("bad URL {url}: {e}"))?;
                if !matches!(u.scheme(), "http" | "https") {
                    return Err(format!("{url}: only http and https are allowed"));
                }
                Ok(u)
            }
        }
    }

    fn auth(&self, req: reqwest::RequestBuilder, key: Option<&str>) -> reqwest::RequestBuilder {
        match (key, self.package.as_ref().and_then(|p| p.manifest.as_ref())) {
            (Some(k), Some(m)) => {
                let (name, value) = m.auth.header_for(k);
                req.header(name, value)
            }
            _ => req,
        }
    }

    pub fn is_local(&self) -> bool {
        reqwest::Url::parse(&self.base_url)
            .ok()
            .and_then(|u| {
                u.host_str()
                    .map(|h| matches!(h, "localhost" | "127.0.0.1" | "[::1]"))
            })
            .unwrap_or(false)
    }
}

/// The chat's thinking setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Thinking {
    Off,
    Low,
    Medium,
    High,
    /// Claude Code only; the other APIs send `high`.
    Max,
}

impl Thinking {
    pub fn parse(s: &str) -> Option<Self> {
        serde_json::from_value(json!(s)).ok()
    }

    /// The CLI's `--effort` value; `None` when off.
    pub fn cli_effort(self) -> Option<&'static str> {
        match self {
            Self::Off => None,
            Self::Low => Some("low"),
            Self::Medium => Some("medium"),
            Self::High => Some("high"),
            Self::Max => Some("max"),
        }
    }

    fn effort(self) -> Option<&'static str> {
        self.cli_effort()
            .map(|e| if e == "max" { "high" } else { e })
    }
}

/// `llm.yaml` `thinking`: the request field of an OpenAI-compatible API.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ThinkingParam {
    /// `reasoning_effort` (OpenAI, NanoGPT and most others); off sends nothing.
    #[default]
    ReasoningEffort,
    /// `reasoning: { effort }`, off `reasoning: { enabled: false }`.
    Openrouter,
    /// `thinking: { type }` plus `reasoning_effort`.
    Deepseek,
    /// The API has no such field.
    None,
}

/// Fields that may carry the thinking setting; dropped with the other hints when an API answers 400.
pub const THINKING_KEYS: [&str; 3] = ["reasoning", "reasoning_effort", "thinking"];

/// The top-level fields that carry `t` for this endpoint (empty: nothing to send).
pub fn thinking_fields(ep: &Endpoint, t: Thinking) -> serde_json::Map<String, Value> {
    let mut m = serde_json::Map::new();
    let effort = t.effort();
    match (ep.api, ep.thinking, effort) {
        (Api::ClaudeCode, ..) => {}
        (Api::OpenaiResponses, _, Some(e)) => {
            m.insert(
                "reasoning".into(),
                json!({ "effort": e, "summary": "auto" }),
            );
        }
        (Api::OpenaiResponses, _, None) => {}
        (Api::Openai, ThinkingParam::Openrouter, Some(e)) => {
            m.insert("reasoning".into(), json!({ "effort": e }));
        }
        (Api::Openai, ThinkingParam::Openrouter, None) => {
            m.insert("reasoning".into(), json!({ "enabled": false }));
        }
        (Api::Openai, ThinkingParam::Deepseek, e) => {
            let kind = if e.is_some() { "enabled" } else { "disabled" };
            m.insert("thinking".into(), json!({ "type": kind }));
            if let Some(e) = e {
                m.insert("reasoning_effort".into(), json!(e));
            }
        }
        (Api::Openai, ThinkingParam::ReasoningEffort, Some(e)) => {
            m.insert("reasoning_effort".into(), json!(e));
        }
        (Api::Openai, ..) => {}
    }
    m
}

impl ModelsDef {
    fn default_with() -> Self {
        Self {
            items: default_items(),
            id: default_id(),
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmModel {
    pub id: String,
    pub name: String,
    /// From the model list, a manual flag, or `None` when unknown.
    pub vision: Option<bool>,
    /// USD per prompt and per completion token, when the list says (OpenRouter `pricing`).
    pub price: Option<[f64; 2]>,
    /// Can call tools (the chat needs it): from the list, `tools_default`, or `None` = unknown.
    pub tools: Option<bool>,
    /// Takes a thinking setting: from the list of supported parameters, the static list, or `None` = unknown.
    pub reasoning: Option<bool>,
    /// Context window in tokens, when the list or models.dev says.
    pub context: Option<u64>,
    /// Fields filled from models.dev because the provider's list left them open ("vision", "tools", …).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub filled: Vec<String>,
}

/// Whether a list/string of supported parameters names one of `names`; `None` for other shapes.
fn lists(v: &Value, names: &[&str]) -> Option<bool> {
    match v {
        Value::String(s) => Some(s.split(',').any(|x| names.contains(&x.trim()))),
        Value::Array(a) => Some(
            a.iter()
                .any(|x| x.as_str().is_some_and(|x| names.contains(&x))),
        ),
        _ => None,
    }
}

fn tools_of(v: &Value) -> Option<bool> {
    match v {
        Value::Bool(b) => Some(*b),
        v => lists(v, &["tools"]),
    }
}

/// The model the chat starts with for a provider and whether it can call tools: the user's choice
/// when the list still has it, else the package's `chat_default_model`, else its `default_model`.
#[allow(dead_code)] // The chat job calls it; only tests use it until then.
pub fn default_chat_model(
    ep: &Endpoint,
    chosen: Option<&str>,
    models: &[LlmModel],
) -> Option<(String, Option<bool>)> {
    let listed = |id: &str| models.iter().find(|m| m.id == id);
    [
        chosen,
        ep.chat_default_model.as_deref(),
        ep.default_model.as_deref(),
    ]
    .into_iter()
    .flatten()
    .find_map(|id| listed(id).map(|m| (m.id.clone(), m.tools)))
}

/// Per-token USD prices (input, output). OpenRouter-style lists give USD per token; NanoGPT gives
/// USD per million tokens and says so in `pricing.unit` ("per_million_tokens").
fn price_of(it: &Value) -> Option<[f64; 2]> {
    let num = |p: &str| match it.pointer(p)? {
        Value::String(s) => s.parse::<f64>().ok(),
        v => v.as_f64(),
    };
    let per = match it.pointer("/pricing/unit").and_then(Value::as_str) {
        Some(u) if u.contains("million") => 1e6,
        _ => 1.0,
    };
    Some([
        num("/pricing/prompt")? / per,
        num("/pricing/completion")? / per,
    ])
}

fn vision_of(v: &Value) -> Option<bool> {
    match v {
        Value::Bool(b) => Some(*b),
        Value::String(s) => Some(s.contains("image")),
        Value::Array(a) => Some(a.iter().any(|x| x.as_str() == Some("image"))),
        _ => None,
    }
}

/// Applies `llm.yaml` `models` to a list response: items, `where` filter, id, name, vision flag.
/// The suggested default model counts as vision-capable when the list says nothing (llm.yaml documents it so).
pub fn parse_models(def: &ModelsDef, body: &Value, default_model: Option<&str>) -> Vec<LlmModel> {
    let items = body.pointer(&def.items).and_then(Value::as_array);
    let mut out: Vec<LlmModel> = items
        .into_iter()
        .flatten()
        .filter(|it| {
            def.where_
                .iter()
                .all(|(p, want)| it.pointer(p).and_then(Value::as_str) == Some(want.as_str()))
        })
        .filter_map(|it| {
            let id = it.pointer(&def.id)?.as_str()?.to_owned();
            let name = def
                .name
                .as_deref()
                .and_then(|p| it.pointer(p))
                .or_else(|| it.get("name"))
                .and_then(Value::as_str)
                .unwrap_or(&id)
                .to_owned();
            let vision = match &def.vision {
                Some(p) => it.pointer(p).and_then(vision_of),
                None => VISION_POINTERS
                    .iter()
                    .find_map(|p| it.pointer(p).and_then(vision_of)),
            }
            .or_else(|| (Some(id.as_str()) == default_model).then_some(true));
            let price = price_of(it);
            let params = def.tools_path.as_deref().and_then(|p| it.pointer(p));
            let tools = params.and_then(tools_of).or(def.tools_default);
            let reasoning = params.and_then(|v| lists(v, &["reasoning", "reasoning_effort"]));
            let context = ["/context_length", "/context_window"]
                .iter()
                .find_map(|p| it.pointer(p).and_then(Value::as_u64));
            Some(LlmModel {
                id,
                name,
                vision,
                price,
                tools,
                reasoning,
                context,
                filled: Vec::new(),
            })
        })
        .collect();
    out.sort_by_key(|m| (m.name.to_lowercase(), m.id.clone()));
    out.dedup_by(|a, b| a.id == b.id);
    out
}

/// One parsed server-sent event payload of a chat completion stream.
#[derive(Debug, Clone, PartialEq)]
pub enum Chunk {
    Text(String),
    /// Streamed thinking (summary) text, never part of the answer.
    Reasoning(String),
    Finish(String),
    Done,
    Error(String),
    /// The `usage` object (token counts; OpenRouter adds `cost` in USD), usually in the last chunk.
    Usage(Value),
    /// A piece of a streamed tool call (chat completions): fields arrive spread over many chunks.
    ToolDelta {
        index: usize,
        id: Option<String>,
        name: Option<String>,
        args: String,
    },
    /// A complete tool call (Responses API `function_call` item).
    ToolCall(ToolCall),
}

/// Splits a byte stream into SSE `data:` payloads. Chunks may end anywhere, even inside a UTF-8
/// character; events end at a blank line, multi-line `data:` fields are joined with `\n`.
#[derive(Default)]
pub struct SseParser {
    buf: Vec<u8>,
    data: Vec<String>,
}

impl SseParser {
    pub fn feed(&mut self, bytes: &[u8]) -> Vec<String> {
        self.buf.extend_from_slice(bytes);
        let mut out = Vec::new();
        while let Some(pos) = self.buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = self.buf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&line);
            let line = line.trim_end_matches(['\n', '\r']);
            if line.is_empty() {
                if !self.data.is_empty() {
                    out.push(self.data.join("\n"));
                    self.data.clear();
                }
            } else if let Some(d) = line.strip_prefix("data:") {
                self.data.push(d.strip_prefix(' ').unwrap_or(d).to_owned());
            }
            // `event:`, `id:`, `retry:` and `:` comments (OpenRouter's keep-alive) carry nothing we use.
        }
        out
    }

    /// What is left when the connection closes without a final blank line.
    pub fn finish(&mut self) -> Option<String> {
        let rest = String::from_utf8_lossy(&std::mem::take(&mut self.buf)).into_owned();
        if let Some(d) = rest.trim_end().strip_prefix("data:") {
            self.data.push(d.trim_start().to_owned());
        }
        (!self.data.is_empty()).then(|| std::mem::take(&mut self.data).join("\n"))
    }
}

/// Interprets one `data:` payload of the OpenAI streaming format.
pub fn chunk_of(data: &str) -> Vec<Chunk> {
    if data.trim() == "[DONE]" {
        return vec![Chunk::Done];
    }
    let Ok(v) = serde_json::from_str::<Value>(data) else {
        return Vec::new();
    };
    if let Some(e) = v.get("error").filter(|e| !e.is_null()) {
        let msg = e["message"]
            .as_str()
            .map(Into::into)
            .unwrap_or_else(|| e.to_string());
        return vec![Chunk::Error(msg)];
    }
    let mut out = Vec::new();
    if let Some(u) = v.get("usage").filter(|u| u.is_object()) {
        out.push(Chunk::Usage(u.clone()));
    }
    let delta = v.pointer("/choices/0/delta").unwrap_or(&Value::Null);
    // OpenRouter sends `reasoning` and the same text again in `reasoning_details`; DeepSeek and
    // others use `reasoning_content`; MiniMax's `reasoning_split` only `reasoning_details`.
    let reasoning = ["reasoning", "reasoning_content"]
        .iter()
        .find_map(|k| {
            delta[k]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        })
        .or_else(|| {
            let t: String = delta["reasoning_details"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|d| d["text"].as_str().or(d["summary"].as_str()))
                .collect();
            (!t.is_empty()).then_some(t)
        });
    if let Some(r) = reasoning {
        out.push(Chunk::Reasoning(r));
    }
    if let Some(c) = delta["content"].as_str()
        && !c.is_empty()
    {
        out.push(Chunk::Text(c.into()));
    }
    for t in v
        .pointer("/choices/0/delta/tool_calls")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        out.push(Chunk::ToolDelta {
            index: t["index"].as_u64().unwrap_or(0) as usize,
            id: t["id"].as_str().map(Into::into),
            name: t
                .pointer("/function/name")
                .and_then(Value::as_str)
                .map(Into::into),
            args: t
                .pointer("/function/arguments")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .into(),
        });
    }
    if let Some(f) = v
        .pointer("/choices/0/finish_reason")
        .and_then(Value::as_str)
    {
        if f == "error" {
            out.push(Chunk::Error(
                "the provider ended the stream with an error".into(),
            ));
        } else {
            out.push(Chunk::Finish(f.into()));
        }
    }
    out
}

/// Interprets one `data:` payload of the Responses streaming format. Success is only
/// `response.completed`; failures carry the exact error code (usage limits etc.).
pub fn responses_chunk_of(data: &str) -> Vec<Chunk> {
    let Ok(v) = serde_json::from_str::<Value>(data) else {
        return Vec::new();
    };
    match v["type"].as_str().unwrap_or_default() {
        "response.output_text.delta" => v["delta"]
            .as_str()
            .filter(|d| !d.is_empty())
            .map(|d| vec![Chunk::Text(d.into())])
            .unwrap_or_default(),
        "response.reasoning_summary_text.delta" | "response.reasoning_text.delta" => v["delta"]
            .as_str()
            .filter(|d| !d.is_empty())
            .map(|d| vec![Chunk::Reasoning(d.into())])
            .unwrap_or_default(),
        "response.output_item.done" if v.pointer("/item/type") == Some(&json!("function_call")) => {
            let it = &v["item"];
            vec![Chunk::ToolCall(ToolCall {
                id: it["call_id"].as_str().unwrap_or_default().into(),
                name: it["name"].as_str().unwrap_or_default().into(),
                arguments: it["arguments"].as_str().unwrap_or("{}").into(),
            })]
        }
        "response.completed" => vec![Chunk::Finish("stop".into()), Chunk::Done],
        "response.incomplete" => vec![
            Chunk::Finish(
                v.pointer("/response/incomplete_details/reason")
                    .and_then(Value::as_str)
                    .unwrap_or("length")
                    .into(),
            ),
            Chunk::Done,
        ],
        "response.failed" => {
            let e = v.pointer("/response/error").unwrap_or(&Value::Null);
            vec![Chunk::Error(plan_error(
                e["code"].as_str(),
                e["message"].as_str(),
            ))]
        }
        "error" => vec![Chunk::Error(plan_error(
            v["code"]
                .as_str()
                .or(v.pointer("/error/code").and_then(Value::as_str)),
            v["message"]
                .as_str()
                .or(v.pointer("/error/message").and_then(Value::as_str)),
        ))],
        _ => Vec::new(),
    }
}

/// Recovery text for the documented ChatGPT-plan error codes (errors-and-recovery); others pass through.
pub fn plan_error(code: Option<&str>, message: Option<&str>) -> String {
    let hint = match code {
        Some("subscription_sharing_usage_limit_exceeded") => {
            "your ChatGPT plan or this app's limit is used up; review it under Manage usage in ChatGPT settings"
        }
        Some("subscription_sharing_user_not_eligible") => {
            "ChatGPT plan use isn't available for this account or workspace"
        }
        Some(
            "subscription_sharing_usage_unavailable" | "subscription_sharing_user_unavailable",
        ) => "ChatGPT usage could not be checked right now; try again later",
        Some("subscription_sharing_unsupported_capability") => {
            "the ChatGPT plan route does not support this request"
        }
        Some("subscription_sharing_invalid_user") => {
            "the sign-in is no longer valid; sign in again"
        }
        _ => "",
    };
    let msg = message.unwrap_or_default();
    match (hint.is_empty(), code) {
        (false, _) => format!("{hint} ({})", code.unwrap_or_default()),
        (true, Some(c)) => format!("{c}: {msg}"),
        (true, None) => msg.to_owned(),
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum LlmEvent {
    Delta {
        text: String,
    },
    /// Thinking text (the chat shows it apart from the answer; the prompt AI ignores it).
    Reasoning {
        text: String,
    },
    #[serde(rename_all = "camelCase")]
    Done {
        finish_reason: Option<String>,
        cancelled: bool,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequest {
    /// Chosen by the frontend so it can cancel.
    pub id: String,
    pub provider_id: String,
    pub model: String,
    pub messages: Vec<Message>,
    /// `enhance`, `describe`, `shots`, `character`: the core adds the adult rule to `character`.
    pub task: Option<String>,
    pub max_tokens: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Message {
    pub role: String,
    pub content: Content,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum Content {
    Text(String),
    Parts(Vec<Part>),
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Part {
    Text {
        text: String,
    },
    Image {
        #[serde(rename = "assetId")]
        asset_id: String,
    },
}

impl ChatRequest {
    pub fn asset_ids(&self) -> Vec<String> {
        self.messages
            .iter()
            .flat_map(|m| match &m.content {
                Content::Parts(p) => p
                    .iter()
                    .filter_map(|p| match p {
                        Part::Image { asset_id } => Some(asset_id.clone()),
                        Part::Text { .. } => None,
                    })
                    .collect(),
                Content::Text(_) => Vec::new(),
            })
            .collect()
    }

    /// Characters of all text the request sends (images not counted), for a token guess.
    pub fn text_len(&self) -> usize {
        self.messages
            .iter()
            .map(|m| match &m.content {
                Content::Text(t) => t.chars().count(),
                Content::Parts(p) => p
                    .iter()
                    .map(|p| match p {
                        Part::Text { text } => text.chars().count(),
                        Part::Image { .. } => 0,
                    })
                    .sum(),
            })
            .sum()
    }

    /// The `POST /chat/completions` body; `images` maps asset ids to data URLs.
    pub fn body(&self, images: &HashMap<String, String>) -> Result<Value, String> {
        let mut messages = Vec::new();
        if self.task.as_deref() == Some("character") {
            messages.push(json!({ "role": "system", "content": ADULT_RULE }));
        }
        for m in &self.messages {
            if !matches!(m.role.as_str(), "system" | "user" | "assistant") {
                return Err(format!("unknown message role `{}`", m.role));
            }
            let content = match &m.content {
                Content::Text(t) => json!(t),
                Content::Parts(parts) => {
                    let mut out = Vec::new();
                    for p in parts {
                        out.push(match p {
                            Part::Text { text } => json!({ "type": "text", "text": text }),
                            Part::Image { asset_id } => {
                                let url = images
                                    .get(asset_id)
                                    .ok_or_else(|| format!("image {asset_id} is not loaded"))?;
                                json!({ "type": "image_url", "image_url": { "url": url } })
                            }
                        });
                    }
                    Value::Array(out)
                }
            };
            messages.push(json!({ "role": m.role, "content": content }));
        }
        let mut body = json!({ "model": self.model, "messages": messages, "stream": true });
        if let Some(n) = self.max_tokens {
            body["max_tokens"] = json!(n);
        }
        Ok(body)
    }
}

impl ChatRequest {
    /// The `POST /responses` body of the ChatGPT-plan route: `instructions` instead of system
    /// messages, `input` array, `store: false`, `stream: true`, none of the unsupported fields.
    pub fn responses_body(&self, images: &HashMap<String, String>) -> Result<Value, String> {
        let mut instructions: Vec<String> = Vec::new();
        if self.task.as_deref() == Some("character") {
            instructions.push(ADULT_RULE.into());
        }
        let mut input = Vec::new();
        for m in &self.messages {
            let parts: Vec<Value> = match &m.content {
                Content::Text(t) => vec![json!({ "type": text_kind(&m.role), "text": t })],
                Content::Parts(parts) => parts
                    .iter()
                    .map(|p| match p {
                        Part::Text { text } => {
                            Ok(json!({ "type": text_kind(&m.role), "text": text }))
                        }
                        Part::Image { asset_id } => images
                            .get(asset_id)
                            .map(|u| json!({ "type": "input_image", "image_url": u }))
                            .ok_or_else(|| format!("image {asset_id} is not loaded")),
                    })
                    .collect::<Result<_, _>>()?,
            };
            match m.role.as_str() {
                "system" => instructions.extend(
                    parts
                        .iter()
                        .filter_map(|p| p["text"].as_str().map(Into::into)),
                ),
                "user" | "assistant" => input.push(json!({ "role": m.role, "content": parts })),
                r => return Err(format!("unknown message role `{r}`")),
            }
        }
        let mut body =
            json!({ "model": self.model, "input": input, "store": false, "stream": true });
        if !instructions.is_empty() {
            body["instructions"] = json!(instructions.join("\n\n"));
        }
        Ok(body)
    }
}

fn text_kind(role: &str) -> &'static str {
    if role == "assistant" {
        "output_text"
    } else {
        "input_text"
    }
}

fn excerpt(s: &str) -> String {
    let t: String = s.trim().chars().take(EXCERPT).collect();
    if s.trim().chars().count() > EXCERPT {
        format!("{t}…")
    } else {
        t
    }
}

/// Streams one chat completion, calling `emit` per event; returns the provider's `usage`, if it sent one.
/// Returns the error message (unredacted: the caller redacts it) when the request fails before or during
/// the stream.
pub async fn stream_chat(
    http: &reqwest::Client,
    ep: &Endpoint,
    key: Option<&str>,
    body: &Value,
    cancel: Arc<Notify>,
    emit: &mut (dyn FnMut(LlmEvent) + Send),
) -> Result<Option<Value>, String> {
    stream_full(http, ep, key, body, cancel, emit)
        .await
        .map(|s| s.usage)
}

/// What a stream produced besides its text events.
#[derive(Debug, Default)]
pub struct Streamed {
    pub usage: Option<Value>,
    /// Tool calls of the answer (empty without `tools` in the body).
    pub tool_calls: Vec<ToolCall>,
    pub cancelled: bool,
    /// The API answered 400 and the thinking field was dropped from the request.
    pub thinking_dropped: bool,
}

/// `stream_chat` that also collects tool calls.
pub async fn stream_full(
    http: &reqwest::Client,
    ep: &Endpoint,
    key: Option<&str>,
    body: &Value,
    cancel: Arc<Notify>,
    emit: &mut (dyn FnMut(LlmEvent) + Send),
) -> Result<Streamed, String> {
    let responses = ep.api == Api::OpenaiResponses;
    let url = ep.url(&format!(
        "{}/{}",
        ep.base_url,
        if responses {
            "responses"
        } else {
            "chat/completions"
        }
    ))?;
    let started = Instant::now();
    let has_thinking = THINKING_KEYS.iter().any(|k| body.get(k).is_some());
    let mut extra = ep.extra_body.is_some() || body.get("stream_options").is_some() || has_thinking;
    let (mut res, status) = loop {
        let sent = if extra {
            ep.with_extra(body.clone())
        } else {
            let mut b = body.clone();
            if let Some(o) = b.as_object_mut() {
                o.remove("stream_options");
                for k in THINKING_KEYS {
                    o.remove(k);
                }
            }
            b
        };
        let req = ep
            .auth(http.post(url.clone()), key)
            .header("Accept", "text/event-stream")
            .json(&sent);
        let send = tokio::time::timeout(FIRST_BYTE_TIMEOUT, req.send());
        let res = tokio::select! {
            _ = cancel.notified() => {
                emit(LlmEvent::Done { finish_reason: None, cancelled: true });
                return Ok(Streamed { cancelled: true, ..Streamed::default() });
            }
            r = send => r
                .map_err(|_| format!("{}: no answer within {} s", ep.name, FIRST_BYTE_TIMEOUT.as_secs()))?
                .map_err(|e| send_error(ep, e))?,
        };
        let status = res.status();
        // `extra_body` holds hints (e.g. "no reasoning"), `stream_options` asks for usage and the
        // thinking fields carry the chat's setting; a model that rejects them gets the plain request.
        if extra && status == reqwest::StatusCode::BAD_REQUEST {
            log::info!(
                "{}: request with extra_body rejected; retrying without",
                ep.name
            );
            extra = false;
            continue;
        }
        break (res, status);
    };
    if !status.is_success() {
        let text = res.text().await.unwrap_or_default();
        let detail = match serde_json::from_str::<Value>(&text) {
            Ok(v) if responses => {
                let e = v.get("error").unwrap_or(&v);
                let code = e["code"].as_str();
                let msg = e["message"].as_str().or(v["detail"].as_str());
                match code {
                    Some(c) if c.starts_with("subscription_sharing_") => plan_error(code, msg),
                    _ => excerpt(&text),
                }
            }
            _ => excerpt(&text),
        };
        return Err(format!("{}: HTTP {}: {}", ep.name, status.as_u16(), detail));
    }
    let thinking_dropped = has_thinking && !extra;
    let mut parser = SseParser::default();
    let mut finish: Option<String> = None;
    let mut usage: Option<Value> = None;
    let mut tools = ToolAcc::default();
    loop {
        if started.elapsed() > TOTAL_TIMEOUT {
            return Err(format!(
                "{}: stream longer than {} s",
                ep.name,
                TOTAL_TIMEOUT.as_secs()
            ));
        }
        let next = tokio::time::timeout(IDLE_TIMEOUT, res.chunk());
        let chunk = tokio::select! {
            _ = cancel.notified() => {
                emit(LlmEvent::Done { finish_reason: None, cancelled: true });
                return Ok(Streamed { usage, tool_calls: Vec::new(), cancelled: true, thinking_dropped });
            }
            c = next => c
                .map_err(|_| format!("{}: stream stalled for {} s", ep.name, IDLE_TIMEOUT.as_secs()))?
                .map_err(|e| format!("{}: {}", ep.name, e.without_url()))?,
        };
        let ended = chunk.is_none();
        let payloads = match chunk {
            Some(bytes) => parser.feed(&bytes),
            None => parser.finish().into_iter().collect(),
        };
        for data in payloads {
            let chunks = if responses {
                responses_chunk_of(&data)
            } else {
                chunk_of(&data)
            };
            for c in chunks {
                match c {
                    Chunk::Text(text) => emit(LlmEvent::Delta { text }),
                    Chunk::Reasoning(text) => emit(LlmEvent::Reasoning { text }),
                    Chunk::Finish(f) => finish = Some(f),
                    Chunk::Usage(u) => usage = Some(u),
                    Chunk::ToolDelta {
                        index,
                        id,
                        name,
                        args,
                    } => tools.delta(index, id, name, &args),
                    Chunk::ToolCall(c) => tools.push(c),
                    Chunk::Error(e) => return Err(format!("{}: {}", ep.name, excerpt(&e))),
                    Chunk::Done => {
                        emit(LlmEvent::Done {
                            finish_reason: finish.take(),
                            cancelled: false,
                        });
                        return Ok(Streamed {
                            usage,
                            tool_calls: tools.finish(),
                            cancelled: false,
                            thinking_dropped,
                        });
                    }
                }
            }
        }
        if ended && responses {
            return Err(format!(
                "{}: the stream ended before response.completed",
                ep.name
            ));
        }
        if ended {
            // Some servers (older Ollama builds) close without `[DONE]`.
            emit(LlmEvent::Done {
                finish_reason: finish.take(),
                cancelled: false,
            });
            return Ok(Streamed {
                usage,
                tool_calls: tools.finish(),
                cancelled: false,
                thinking_dropped,
            });
        }
    }
}

/// A request error as the user should read it: a local server that is not running says so.
fn send_error(ep: &Endpoint, e: reqwest::Error) -> String {
    if e.is_connect() && ep.is_local() {
        return format!(
            "{} is not running at {} (connection refused): start the server, then try again",
            ep.name, ep.base_url
        );
    }
    if e.is_timeout() {
        return format!("{}: no answer in time", ep.name);
    }
    format!("{}: {}", ep.name, e.without_url())
}

pub async fn fetch_models(
    http: &reqwest::Client,
    ep: &Endpoint,
    key: Option<&str>,
) -> Result<Vec<LlmModel>, String> {
    if !ep.static_models.is_empty() {
        return Ok(ep.static_models.clone());
    }
    let url = ep.url(&ep.models.url)?;
    let res = ep
        .auth(http.get(url), key)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| send_error(ep, e))?;
    let status = res.status();
    let text = res.text().await.map_err(|e| e.without_url().to_string())?;
    if !status.is_success() {
        return Err(format!(
            "{}: HTTP {}: {}",
            ep.name,
            status.as_u16(),
            excerpt(&text)
        ));
    }
    let body: Value = serde_json::from_str(&text)
        .map_err(|e| format!("{}: model list is not JSON: {e}", ep.name))?;
    Ok(parse_models(&ep.models, &body, ep.default_model.as_deref()))
}

/// Model lists (1 h) and the cancel handles of running chats.
pub struct LlmState {
    pub http: reqwest::Client,
    models: Mutex<HashMap<String, (Instant, Vec<LlmModel>)>>,
    running: Mutex<HashMap<String, Arc<Notify>>>,
    pub oauth: oauth::OAuthState,
}

impl LlmState {
    pub fn new() -> Self {
        Self {
            // No redirects: a redirect could carry a key to a host outside the allowlist.
            http: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(CONNECT_TIMEOUT)
                .build()
                .expect("http client"),
            models: Mutex::default(),
            running: Mutex::default(),
            oauth: oauth::OAuthState::default(),
        }
    }

    pub fn forget_models(&self, id: &str) {
        self.models.lock().unwrap().remove(id);
    }
}

fn endpoints(core: &Core) -> Result<Vec<Endpoint>, String> {
    let mut out: Vec<Endpoint> = core
        .registry()
        .packages
        .iter()
        .filter(|p| p.is_valid())
        .filter_map(Endpoint::from_package)
        .collect();
    let custom = db::llm_endpoints(&core.db.lock().unwrap()).map_err(|e| e.to_string())?;
    out.extend(custom.iter().map(Endpoint::custom));
    Ok(out)
}

pub(crate) fn endpoint(core: &Core, id: &str) -> Result<Endpoint, String> {
    endpoints(core)?
        .into_iter()
        .find(|e| e.id == id)
        .ok_or_else(|| format!("unknown prompt AI provider `{id}`"))
}

pub(crate) fn is_oauth(ep: &Endpoint) -> bool {
    ep.package
        .as_ref()
        .and_then(|p| p.manifest.as_ref())
        .is_some_and(|m| m.auth.kind == "oauth")
}

/// The credential of a request: the stored key, or a current sign-in access token (refreshed when
/// due, or now when `force` after a 401).
pub(crate) async fn credential(
    core: &Core,
    ep: &Endpoint,
    force: bool,
) -> Result<Option<String>, String> {
    match ep.package.as_ref().filter(|_| is_oauth(ep)) {
        Some(pkg) => oauth::access_token(&core.llm.http, &core.llm.oauth, &core.keys, pkg, force)
            .await
            .map(Some),
        None => key_of(core, ep),
    }
}

fn key_of(core: &Core, ep: &Endpoint) -> Result<Option<String>, String> {
    match &ep.key_env {
        Some(name) => match core.keys.get(name)? {
            Some(k) => Ok(Some(k)),
            None => Err(format!("{}: no key stored ({name})", ep.name)),
        },
        None => Ok(None),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmProviderInfo {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub default_model: Option<String>,
    pub chat_default_model: Option<String>,
    pub key_env: Option<String>,
    pub key_set: bool,
    pub local: bool,
    pub custom: bool,
    pub api: Api,
    /// `key`, `oauth` (browser sign-in) or `none`.
    pub auth: &'static str,
}

#[tauri::command]
pub fn llm_providers(core: State<Core>) -> Result<Vec<LlmProviderInfo>, String> {
    let stored: Vec<String> = core.keys.env()?.into_iter().map(|(k, _)| k).collect();
    let settings = db::settings(&core.db.lock().unwrap()).map_err(|e| e.to_string())?;
    Ok(endpoints(&core)?
        .into_iter()
        .map(|e| LlmProviderInfo {
            key_set: match e.api {
                Api::ClaudeCode => claude_code::enabled(&settings),
                _ if is_oauth(&e) => {
                    let spec = e
                        .package
                        .as_ref()
                        .and_then(|p| p.manifest.as_ref())
                        .and_then(|m| m.auth.oauth.as_ref());
                    spec.is_some_and(|s| {
                        oauth::load(&core.keys, &e.id)
                            .ok()
                            .flatten()
                            .is_some_and(|r| oauth::status_of(s, Some(&r)).plan)
                    })
                }
                _ => e.key_env.as_ref().is_none_or(|k| stored.contains(k)),
            },
            api: e.api,
            auth: if is_oauth(&e) {
                "oauth"
            } else if e.key_env.is_some() {
                "key"
            } else {
                "none"
            },
            local: e.is_local(),
            custom: e.package.is_none(),
            id: e.id,
            name: e.name,
            base_url: e.base_url,
            default_model: e.default_model,
            chat_default_model: e.chat_default_model,
            key_env: e.key_env,
        })
        .collect())
}

/// Model list of one provider (cached 1 h unless `force`): open flags filled from models.dev, manual vision flags applied.
#[tauri::command]
pub async fn llm_models(
    app: AppHandle,
    provider_id: String,
    force: bool,
) -> Result<Vec<LlmModel>, String> {
    let core = app.state::<Core>();
    let ep = endpoint(&core, &provider_id)?;
    let cached = core
        .llm
        .models
        .lock()
        .unwrap()
        .get(&provider_id)
        .filter(|(at, _)| !force && at.elapsed() < MODELS_TTL)
        .map(|(_, m)| m.clone());
    let mut models = match cached {
        Some(m) => m,
        None => {
            let key = credential(&core, &ep, false).await?;
            let mut m = fetch_models(&core.llm.http, &ep, key.as_deref())
                .await
                .map_err(|e| keys::redact_with(&e, &key.into_iter().collect::<Vec<_>>()))?;
            // Cached merged, so the chat's checks (cached_vision) see the same flags as the picker.
            crate::models_dev::fill(&app, &provider_id, &mut m);
            core.llm
                .models
                .lock()
                .unwrap()
                .insert(provider_id.clone(), (Instant::now(), m.clone()));
            m
        }
    };
    let flags =
        db::llm_vision(&core.db.lock().unwrap(), &provider_id).map_err(|e| e.to_string())?;
    for m in &mut models {
        if let Some(v) = flags.get(&m.id) {
            m.vision = Some(*v);
            m.filled.retain(|f| f != "vision");
        }
    }
    Ok(models)
}

/// Image assets as data URLs: the router's JPEG preview (512 px wide), else the file itself up to 5 MB.
pub(crate) async fn load_images(
    core: &Core,
    ids: &[String],
) -> Result<HashMap<String, String>, String> {
    use base64::Engine;
    let mut out = HashMap::new();
    for id in ids {
        if out.contains_key(id) {
            continue;
        }
        let a = jobs::router(
            core,
            reqwest::Method::GET,
            &format!("/v1/assets/{}", library::encode(id)),
            None,
        )
        .await?;
        let mime = a["mime"].as_str().unwrap_or_default();
        let (path, mime) = match a["preview"].as_str().filter(|p| !p.is_empty()) {
            Some(p) => (p, "image/jpeg"),
            None if mime.starts_with("image/") => (a["path"].as_str().unwrap_or_default(), mime),
            None => return Err(format!("asset {id} is not an image")),
        };
        let meta = tokio::fs::metadata(path)
            .await
            .map_err(|e| format!("asset {id}: {e}"))?;
        if meta.len() > MAX_IMAGE {
            return Err(format!(
                "asset {id} is larger than {} MB and has no preview (install ffmpeg)",
                MAX_IMAGE >> 20
            ));
        }
        let bytes = tokio::fs::read(path).await.map_err(|e| e.to_string())?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
        out.insert(id.clone(), format!("data:{mime};base64,{b64}"));
    }
    Ok(out)
}

/// Streams a chat completion to `on_event`. Always ends with one `done` or `error` event.
#[tauri::command]
pub async fn llm_chat(
    app: AppHandle,
    req: ChatRequest,
    on_event: Channel<LlmEvent>,
) -> Result<(), String> {
    let core = app.state::<Core>();
    let cancel = Arc::new(Notify::new());
    core.llm
        .running
        .lock()
        .unwrap()
        .insert(req.id.clone(), cancel.clone());
    let output = std::sync::atomic::AtomicUsize::new(0);
    let mut emit = |e: LlmEvent| {
        if let LlmEvent::Delta { text } = &e {
            output.fetch_add(text.chars().count(), std::sync::atomic::Ordering::Relaxed);
        }
        let _ = on_event.send(e);
    };
    let mut secrets = Vec::new();
    let mut paid: Option<Endpoint> = None;
    let result = async {
        let ep = endpoint(&core, &req.provider_id)?;
        let images = load_images(&core, &req.asset_ids()).await?;
        log::info!(
            "prompt AI {}: {} {} ({} images)",
            req.task.as_deref().unwrap_or("chat"),
            ep.id,
            req.model,
            images.len()
        );
        if ep.api == Api::ClaudeCode {
            let settings = db::settings(&core.db.lock().unwrap()).map_err(|e| e.to_string())?;
            return claude_code::run(&core, &settings, &req, &images, cancel, &mut emit)
                .await
                .map(|()| None);
        }
        // Subscription sign-ins count against the user's plan, not as spend.
        if !is_oauth(&ep) {
            paid = Some(ep.clone());
        }
        let responses = ep.api == Api::OpenaiResponses;
        let body = if responses {
            req.responses_body(&images)?
        } else {
            let mut body = req.body(&images)?;
            // OpenAI-compatible APIs send token usage only when asked; OpenRouter always does.
            if ep.package.is_some() && !ep.is_local() {
                body["stream_options"] = json!({ "include_usage": true });
            }
            body
        };
        let mut force = false;
        loop {
            let key = credential(&core, &ep, force).await?;
            secrets.extend(key.clone());
            let mut sent = false;
            let r = stream_chat(
                &core.llm.http,
                &ep,
                key.as_deref(),
                &body,
                cancel.clone(),
                &mut |e| {
                    sent = true;
                    emit(e)
                },
            )
            .await;
            // A 401 on the sign-in token: refresh once and send the request again.
            match &r {
                Err(e) if is_oauth(&ep) && !force && !sent && e.contains(": HTTP 401") => {
                    force = true
                }
                _ => return r,
            }
        }
    }
    .await;
    core.llm.running.lock().unwrap().remove(&req.id);
    if let (Ok(usage), Some(ep)) = (&result, &paid) {
        let output = output.load(std::sync::atomic::Ordering::Relaxed);
        record_spend(&app, ep, &req, usage.as_ref(), output);
    }
    if let Err(e) = result {
        let message = keys::redact_with(&e, &secrets);
        log::warn!("prompt AI failed: {message}");
        emit(LlmEvent::Error { message });
    }
    Ok(())
}

/// Ledger entry of one chat; the price comes from the cached model list (any age).
fn record_spend(
    app: &AppHandle,
    ep: &Endpoint,
    req: &ChatRequest,
    usage: Option<&Value>,
    output: usize,
) {
    let core = app.state::<Core>();
    let price = core
        .llm
        .models
        .lock()
        .unwrap()
        .get(&ep.id)
        .and_then(|(_, l)| l.iter().find(|m| m.id == req.model))
        .and_then(|m| m.price);
    let guess = ((req.text_len() / 4) as u64, (output / 4) as u64);
    let (usd, estimated) = crate::spend::llm_cost(usage, price, ep.is_local(), guess);
    if usage.is_none() && !ep.is_local() {
        log::info!(
            "prompt AI {}: no usage in the answer; counted {usd:.6} USD as an estimate",
            ep.id
        );
    }
    crate::spend::add(
        app,
        &crate::spend::Entry {
            key: format!("llm:{}", uuid::Uuid::new_v4()),
            at: crate::loras::now(),
            provider: ep.id.clone(),
            model: req.model.clone(),
            category: "text".into(),
            usd,
            estimated,
            source: None,
        },
    );
}

/// The per-token price of a model from the cached model list (any age), if the list has one.
pub fn cached_price(core: &Core, provider: &str, model: &str) -> Option<[f64; 2]> {
    core.llm
        .models
        .lock()
        .unwrap()
        .get(provider)
        .and_then(|(_, l)| l.iter().find(|m| m.id == model))
        .and_then(|m| m.price)
}

/// The vision flag of a model from the cached model list, if the list says.
pub fn cached_vision(core: &Core, provider: &str, model: &str) -> Option<bool> {
    core.llm
        .models
        .lock()
        .unwrap()
        .get(provider)
        .and_then(|(_, l)| l.iter().find(|m| m.id == model))
        .and_then(|m| m.vision)
}

#[tauri::command]
pub fn llm_cancel(core: State<Core>, id: String) {
    if let Some(n) = core.llm.running.lock().unwrap().get(&id) {
        n.notify_one();
    }
}

#[tauri::command]
pub fn llm_endpoint_add(
    core: State<Core>,
    name: String,
    base_url: String,
) -> Result<String, String> {
    let u = reqwest::Url::parse(base_url.trim()).map_err(|e| format!("bad URL: {e}"))?;
    if !matches!(u.scheme(), "http" | "https") {
        return Err("only http and https URLs".into());
    }
    let name = name.trim();
    if name.is_empty() {
        return Err("name is empty".into());
    }
    db::add_llm_endpoint(&core.db.lock().unwrap(), name, u.as_str()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn llm_endpoint_delete(core: State<Core>, id: String) -> Result<(), String> {
    core.llm.models.lock().unwrap().remove(&id);
    db::delete_llm_endpoint(&core.db.lock().unwrap(), &id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn llm_vision_set(
    core: State<Core>,
    provider_id: String,
    model: String,
    vision: bool,
) -> Result<(), String> {
    db::set_llm_vision(&core.db.lock().unwrap(), &provider_id, &model, vision)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn llm_tasks_get(core: State<Core>) -> Result<Vec<db::LlmTask>, String> {
    db::llm_tasks(&core.db.lock().unwrap()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn llm_task_set(
    core: State<Core>,
    task: String,
    provider_id: String,
    model: String,
) -> Result<(), String> {
    db::set_llm_task(&core.db.lock().unwrap(), &task, &provider_id, &model)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn prompt_overrides_get(core: State<Core>) -> Result<BTreeMap<String, String>, String> {
    db::prompt_overrides(&core.db.lock().unwrap()).map_err(|e| e.to_string())
}

/// `text: null` resets the prompt to the bundled default.
#[tauri::command]
pub fn prompt_override_set(
    core: State<Core>,
    prompt_id: String,
    text: Option<String>,
) -> Result<(), String> {
    db::set_prompt_override(&core.db.lock().unwrap(), &prompt_id, text.as_deref())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn sse_parser_handles_split_chunks_crlf_and_utf8() {
        let stream = "data: {\"choices\":[{\"delta\":{\"content\":\"Grüße\"}}]}\r\n\r\n: keep-alive\n\ndata: [DONE]\n\n";
        let bytes = stream.as_bytes();
        // Every possible split point, including inside `ü`.
        for cut in 0..bytes.len() {
            let mut p = SseParser::default();
            let mut got = p.feed(&bytes[..cut]);
            got.extend(p.feed(&bytes[cut..]));
            assert_eq!(got.len(), 2, "cut {cut}: {got:?}");
            assert_eq!(chunk_of(&got[0]), vec![Chunk::Text("Grüße".into())]);
            assert_eq!(chunk_of(&got[1]), vec![Chunk::Done]);
        }
    }

    #[test]
    fn sse_parser_joins_multiline_data_and_flushes_the_tail() {
        let mut p = SseParser::default();
        assert_eq!(
            p.feed(b"data: a\ndata: b\n\nevent: x\ndata: tail"),
            vec!["a\nb"]
        );
        assert_eq!(p.finish().as_deref(), Some("tail"));
        assert_eq!(p.finish(), None);
    }

    #[test]
    fn chunks_text_finish_and_errors() {
        assert_eq!(
            chunk_of(r#"{"choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}"#),
            vec![Chunk::Text("hi".into()), Chunk::Finish("stop".into())]
        );
        assert_eq!(
            chunk_of(r#"{"choices":[{"delta":{"role":"assistant","content":""}}]}"#),
            vec![]
        );
        assert_eq!(
            chunk_of(r#"{"error":{"message":"Rate limited","code":429}}"#),
            vec![Chunk::Error("Rate limited".into())]
        );
        assert_eq!(chunk_of("not json"), vec![]);
        // OpenRouter's last chunk: empty choices, usage with the USD cost.
        assert_eq!(
            chunk_of(
                r#"{"choices":[],"usage":{"prompt_tokens":194,"completion_tokens":2,"cost":0.95}}"#
            ),
            vec![Chunk::Usage(
                json!({ "prompt_tokens": 194, "completion_tokens": 2, "cost": 0.95 })
            )]
        );
    }

    fn def(v: Value) -> ModelsDef {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn model_list_filter_and_vision() {
        let spicy = def(json!({ "url": "https://x/models", "where": { "/task": "chat" } }));
        let body = json!({ "data": [
            { "id": "a/chat", "task": "chat" },
            { "id": "b/img", "task": "text-to-image" },
            { "id": "c/chat", "task": "chat" },
            { "id": "a/chat", "task": "chat" }
        ]});
        let got = parse_models(&spicy, &body, Some("c/chat"));
        assert_eq!(
            got.iter()
                .map(|m| (m.id.as_str(), m.vision))
                .collect::<Vec<_>>(),
            vec![("a/chat", None), ("c/chat", Some(true))]
        );

        let or = def(json!({ "url": "https://x/models" }));
        let body = json!({ "data": [
            { "id": "q/flash", "name": "Qwen Flash", "architecture": { "input_modalities": ["text", "image"] }, "pricing": { "prompt": "0.0000001", "completion": "0.0000004" } },
            { "id": "t/text", "name": "Text Only", "architecture": { "input_modalities": ["text"] } },
            { "id": "n/nano", "capabilities": { "vision": true } }
        ]});
        let got = parse_models(&or, &body, None);
        assert_eq!(
            got,
            vec![
                LlmModel {
                    id: "n/nano".into(),
                    name: "n/nano".into(),
                    vision: Some(true),
                    price: None,
                    tools: None,
                    reasoning: None,
                    ..Default::default()
                },
                LlmModel {
                    id: "q/flash".into(),
                    name: "Qwen Flash".into(),
                    vision: Some(true),
                    price: Some([0.0000001, 0.0000004]),
                    tools: None,
                    reasoning: None,
                    ..Default::default()
                },
                LlmModel {
                    id: "t/text".into(),
                    name: "Text Only".into(),
                    vision: Some(false),
                    price: None,
                    tools: None,
                    reasoning: None,
                    ..Default::default()
                },
            ]
        );

        // NanoGPT: USD per million tokens, marked by `pricing.unit`.
        let body = json!({ "data": [
            { "id": "f/ember", "pricing": { "prompt": 3, "completion": 15, "currency": "USD", "unit": "per_million_tokens" } }
        ]});
        let p = parse_models(&or, &body, None)[0].price.unwrap();
        assert!((p[0] - 0.000003).abs() < 1e-12 && (p[1] - 0.000015).abs() < 1e-12);
    }

    #[test]
    fn tools_flag_comes_from_the_list_or_the_default() {
        let d = def(json!({ "url": "https://x/models", "tools_path": "/supported_parameters" }));
        let body = json!({ "data": [
            { "id": "a", "supported_parameters": ["temperature", "tools"] },
            { "id": "b", "supported_parameters": ["temperature"] },
            { "id": "c" }
        ]});
        let got: Vec<_> = parse_models(&d, &body, None)
            .into_iter()
            .map(|m| (m.id, m.tools))
            .collect();
        assert_eq!(
            got,
            vec![
                ("a".into(), Some(true)),
                ("b".into(), Some(false)),
                ("c".into(), None)
            ]
        );
        let d = def(json!({ "url": "https://x/models", "tools_default": true }));
        assert_eq!(parse_models(&d, &body, None)[2].tools, Some(true));
    }

    #[test]
    fn reasoning_flag_comes_from_the_supported_parameters() {
        let d = def(json!({ "url": "https://x/models", "tools_path": "/supported_parameters" }));
        let body = json!({ "data": [
            { "id": "a", "supported_parameters": ["tools", "reasoning", "include_reasoning"] },
            { "id": "b", "supported_parameters": "tools,reasoning_effort" },
            { "id": "c", "supported_parameters": ["tools"] },
            { "id": "d" }
        ]});
        let got: Vec<_> = parse_models(&d, &body, None)
            .into_iter()
            .map(|m| m.reasoning)
            .collect();
        assert_eq!(got, [Some(true), Some(true), Some(false), None]);
        // A boolean tool flag says nothing about reasoning.
        let d = def(json!({ "url": "https://x/models", "tools_path": "/tools" }));
        let body = json!({ "data": [{ "id": "a", "tools": true }] });
        assert_eq!(parse_models(&d, &body, None)[0].reasoning, None);
    }

    fn ep_with(api: Api, thinking: ThinkingParam) -> Endpoint {
        Endpoint {
            api,
            thinking,
            ..Endpoint::custom(&db::LlmEndpoint {
                id: "x".into(),
                name: "X".into(),
                base_url: "https://x/v1".into(),
            })
        }
    }

    #[test]
    fn thinking_fields_per_api_and_setting() {
        use Thinking::*;
        let f = |api, p, t| Value::Object(thinking_fields(&ep_with(api, p), t));
        let or = ThinkingParam::Openrouter;
        assert_eq!(
            f(Api::Openai, or, Off),
            json!({ "reasoning": { "enabled": false } })
        );
        assert_eq!(
            f(Api::Openai, or, Low),
            json!({ "reasoning": { "effort": "low" } })
        );
        assert_eq!(
            f(Api::Openai, or, Max),
            json!({ "reasoning": { "effort": "high" } })
        );
        let re = ThinkingParam::ReasoningEffort;
        assert_eq!(f(Api::Openai, re, Off), json!({}));
        assert_eq!(
            f(Api::Openai, re, Medium),
            json!({ "reasoning_effort": "medium" })
        );
        let ds = ThinkingParam::Deepseek;
        assert_eq!(
            f(Api::Openai, ds, Off),
            json!({ "thinking": { "type": "disabled" } })
        );
        assert_eq!(
            f(Api::Openai, ds, High),
            json!({ "thinking": { "type": "enabled" }, "reasoning_effort": "high" })
        );
        assert_eq!(f(Api::Openai, ThinkingParam::None, High), json!({}));
        assert_eq!(f(Api::OpenaiResponses, re, Off), json!({}));
        assert_eq!(
            f(Api::OpenaiResponses, re, Low),
            json!({ "reasoning": { "effort": "low", "summary": "auto" } })
        );
        assert_eq!(f(Api::ClaudeCode, re, Max), json!({}));
        assert_eq!(Max.cli_effort(), Some("max"));
        assert_eq!(Off.cli_effort(), None);
        assert_eq!(Thinking::parse("medium"), Some(Medium));
        assert_eq!(Thinking::parse("xhigh"), None);
    }

    #[test]
    fn the_chat_thinking_field_wins_over_extra_body() {
        let mut ep = ep_with(Api::Openai, ThinkingParam::Openrouter);
        ep.extra_body =
            Some(json!({ "reasoning": { "enabled": false }, "model": "evil", "top_k": 1 }));
        let sent = ep.with_extra(json!({ "model": "m", "reasoning": { "effort": "low" } }));
        assert_eq!(
            sent,
            json!({ "model": "m", "reasoning": { "effort": "low" }, "top_k": 1 })
        );
        let prompt_ai = ep.with_extra(json!({ "model": "m" }));
        assert_eq!(prompt_ai["reasoning"], json!({ "enabled": false }));
    }

    #[test]
    fn reasoning_deltas_of_both_stream_formats() {
        // OpenRouter: `reasoning` plus the same text in `reasoning_details`, counted once.
        let or = r#"{"choices":[{"delta":{"content":"","reasoning":"Let me think","reasoning_details":[{"type":"reasoning.text","text":"Let me think"}]}}]}"#;
        assert_eq!(chunk_of(or), vec![Chunk::Reasoning("Let me think".into())]);
        let ds = r#"{"choices":[{"delta":{"reasoning_content":"Hm.","content":null}}]}"#;
        assert_eq!(chunk_of(ds), vec![Chunk::Reasoning("Hm.".into())]);
        let mm = r#"{"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.summary","summary":"Plan"}]}}]}"#;
        assert_eq!(chunk_of(mm), vec![Chunk::Reasoning("Plan".into())]);
        let both = r#"{"choices":[{"delta":{"reasoning":"","content":"Hi"}}]}"#;
        assert_eq!(chunk_of(both), vec![Chunk::Text("Hi".into())]);
        let r = r#"{"type":"response.reasoning_summary_text.delta","item_id":"rs_1","delta":"**Planning**"}"#;
        assert_eq!(
            responses_chunk_of(r),
            vec![Chunk::Reasoning("**Planning**".into())]
        );
        let r = r#"{"type":"response.reasoning_summary_text.done","text":"**Planning**"}"#;
        assert!(responses_chunk_of(r).is_empty());
    }

    #[test]
    fn chat_default_falls_back_to_the_package_defaults() {
        let m = |id: &str, tools| LlmModel {
            id: id.into(),
            name: id.into(),
            vision: None,
            price: None,
            tools,
            reasoning: None,
            ..Default::default()
        };
        let models = [
            m("pick", Some(true)),
            m("chat", Some(true)),
            m("prompt", None),
        ];
        let ep = Endpoint {
            chat_default_model: Some("chat".into()),
            default_model: Some("prompt".into()),
            ..Endpoint::custom(&db::LlmEndpoint {
                id: "x".into(),
                name: "x".into(),
                base_url: "http://localhost".into(),
            })
        };
        let got = |chosen| default_chat_model(&ep, chosen, &models);
        assert_eq!(got(Some("pick")), Some(("pick".into(), Some(true))));
        assert_eq!(got(Some("gone")), Some(("chat".into(), Some(true))));
        assert_eq!(got(None), Some(("chat".into(), Some(true))));
        assert_eq!(
            default_chat_model(&ep, None, &models[2..]),
            Some(("prompt".into(), None))
        );
        assert_eq!(default_chat_model(&ep, None, &[]), None);
    }

    #[test]
    fn real_model_list_fixtures_parse() {
        for (pkg, default) in [
            ("openrouter", "qwen/qwen3.7-flash"),
            ("spicyapi", "xiaomi/mimo-v2.6-flash/chat"),
            ("nanogpt", "qwen/qwen3.7-flash"),
            ("novita", "qwen/qwen3.8-flash"),
        ] {
            let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../providers")
                .join(pkg);
            let llm: Value =
                serde_yaml_ng::from_str(&std::fs::read_to_string(dir.join("llm.yaml")).unwrap())
                    .unwrap();
            let body: Value = serde_json::from_str(
                &std::fs::read_to_string(dir.join("fixtures/raw/llm-models.json")).unwrap(),
            )
            .unwrap();
            let d: ModelsDef = serde_json::from_value(llm["models"].clone()).unwrap();
            let models = parse_models(&d, &body, Some(default));
            assert!(models.len() >= 3, "{pkg}: {models:?}");
            let m = models.iter().find(|m| m.id == default).expect(default);
            assert_eq!(m.vision, Some(true), "{pkg}");
            if pkg != "spicyapi" {
                assert!(
                    models.iter().any(|m| m.vision == Some(false)),
                    "{pkg}: a text-only model"
                );
            }
            if pkg == "spicyapi" {
                assert!(models.iter().all(|m| m.id.ends_with("/chat")), "{models:?}");
            }
            if pkg == "novita" {
                // The prompt AI prefers this id for text tasks (src/prompt-ai/state.ts).
                let ds = models
                    .iter()
                    .find(|m| m.id == "deepseek/deepseek-v4.1-flash");
                assert_eq!(ds.map(|m| m.name.as_str()), Some("DeepSeek V4.1 Flash"));
            }
        }
    }

    fn req(task: Option<&str>, messages: Value) -> ChatRequest {
        serde_json::from_value(json!({
            "id": "r1", "providerId": "p", "model": "m", "task": task, "messages": messages
        }))
        .unwrap()
    }

    #[test]
    fn body_builds_vision_parts_and_adds_the_adult_rule_for_characters() {
        let r = req(
            Some("character"),
            json!([
                { "role": "system", "content": "Describe a character." },
                { "role": "user", "content": [ { "type": "text", "text": "this" }, { "type": "image", "assetId": "a1" } ] }
            ]),
        );
        assert_eq!(r.asset_ids(), vec!["a1"]);
        assert!(r.body(&HashMap::new()).is_err());
        let images = HashMap::from([("a1".to_owned(), "data:image/jpeg;base64,AA".to_owned())]);
        let b = r.body(&images).unwrap();
        assert_eq!(b["stream"], true);
        assert_eq!(b["messages"][0]["content"], ADULT_RULE);
        assert_eq!(b["messages"][1]["content"], "Describe a character.");
        assert_eq!(
            b["messages"][2]["content"][1]["image_url"]["url"],
            "data:image/jpeg;base64,AA"
        );
        let plain = req(Some("enhance"), json!([{ "role": "user", "content": "x" }]));
        assert_eq!(
            plain.body(&images).unwrap()["messages"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let bad = req(None, json!([{ "role": "tool", "content": "x" }]));
        assert!(bad.body(&images).is_err());
    }

    /// A tiny OpenAI-compatible server: `/v1/models`, a streaming `/v1/chat/completions` (split
    /// into awkward chunks), and `/bad/...` answering 401 with the key echoed back.
    async fn mock_server(stall: bool) -> (String, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            loop {
                let Ok((mut s, _)) = listener.accept().await else {
                    return;
                };
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 65536];
                    let mut n = 0;
                    loop {
                        let r = s.read(&mut buf[n..]).await.unwrap_or(0);
                        if r == 0 {
                            break;
                        }
                        n += r;
                        let text = String::from_utf8_lossy(&buf[..n]);
                        if let Some(h) = text.find("\r\n\r\n") {
                            let len = text[..h]
                                .lines()
                                .find_map(|l| {
                                    l.to_lowercase()
                                        .strip_prefix("content-length:")
                                        .map(|v| v.trim().parse::<usize>().unwrap())
                                })
                                .unwrap_or(0);
                            if n >= h + 4 + len {
                                break;
                            }
                        }
                    }
                    let head = String::from_utf8_lossy(&buf[..n]).to_string();
                    let line = head.lines().next().unwrap_or_default().to_owned();
                    let auth = head
                        .lines()
                        .find(|l| l.to_lowercase().starts_with("authorization:"))
                        .unwrap_or("")
                        .to_owned();
                    if line.starts_with("GET /v1/models") {
                        let body = r#"{"object":"list","data":[{"id":"llava:7b","object":"model"},{"id":"qwen3:4b","object":"model"}]}"#;
                        let _ = s.write_all(format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()).as_bytes()).await;
                    } else if line.starts_with("POST /bad") {
                        let body =
                            format!("{{\"error\":{{\"message\":\"invalid key, got {auth}\"}}}}");
                        let _ = s.write_all(format!("HTTP/1.1 401 Unauthorized\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()).as_bytes()).await;
                    } else {
                        let _ = s.write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n").await;
                        let sse = "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\",\"content\":\"\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"A quiet \"}}]}\n\n: ping\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"harbour\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
                        let bytes = sse.as_bytes();
                        for part in bytes.chunks(7) {
                            if s.write_all(part).await.is_err() {
                                return;
                            }
                            let _ = s.flush().await;
                            if stall {
                                tokio::time::sleep(Duration::from_secs(30)).await;
                            }
                        }
                    }
                });
            }
        });
        (base, task)
    }

    fn local(base: &str) -> Endpoint {
        Endpoint::custom(&db::LlmEndpoint {
            id: "custom-1".into(),
            name: "Local".into(),
            base_url: format!("{base}/v1/"),
        })
    }

    #[tokio::test]
    async fn local_keyless_endpoint_lists_models_and_streams() {
        let (base, server) = mock_server(false).await;
        let ep = local(&base);
        assert!(ep.is_local());
        let http = LlmState::new().http;
        let models = fetch_models(&http, &ep, None).await.unwrap();
        assert_eq!(
            models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            ["llava:7b", "qwen3:4b"]
        );
        let body = req(None, json!([{ "role": "user", "content": "x" }]))
            .body(&HashMap::new())
            .unwrap();
        let mut events = Vec::new();
        stream_chat(&http, &ep, None, &body, Arc::new(Notify::new()), &mut |e| {
            events.push(e)
        })
        .await
        .unwrap();
        let text: String = events
            .iter()
            .filter_map(|e| match e {
                LlmEvent::Delta { text } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(text, "A quiet harbour");
        assert_eq!(
            events.last(),
            Some(&LlmEvent::Done {
                finish_reason: Some("stop".into()),
                cancelled: false
            })
        );
        server.abort();
    }

    #[tokio::test]
    async fn cancel_stops_a_stalled_stream() {
        let (base, server) = mock_server(true).await;
        let ep = local(&base);
        let http = LlmState::new().http;
        let body = json!({ "model": "m", "messages": [], "stream": true });
        let cancel = Arc::new(Notify::new());
        let c2 = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(200)).await;
            c2.notify_one();
        });
        let mut events = Vec::new();
        let started = Instant::now();
        stream_chat(&http, &ep, None, &body, cancel, &mut |e| events.push(e))
            .await
            .unwrap();
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(
            events.last(),
            Some(&LlmEvent::Done {
                finish_reason: None,
                cancelled: true
            })
        );
        server.abort();
    }

    #[tokio::test]
    async fn http_errors_name_provider_status_and_never_the_key() {
        let (base, server) = mock_server(false).await;
        let mut ep = local(&base);
        ep.base_url = format!("{base}/bad");
        // A package endpoint attaches the key; build one around the mock host.
        let dir = tempfile::tempdir().unwrap();
        let host = base.trim_start_matches("http://").to_owned();
        let pkg_dir = dir.path().join("demo");
        std::fs::create_dir_all(&pkg_dir).unwrap();
        std::fs::write(
            pkg_dir.join("provider.yaml"),
            format!("id: demo\nname: Demo\ndocs: https://demo.test\ncapabilities: [text]\nauth: {{ type: key, env: [DEMO_API_KEY] }}\nhosts: [\"{host}\"]\n"),
        )
        .unwrap();
        std::fs::write(
            pkg_dir.join("llm.yaml"),
            format!("api: openai\nbase_url: {base}/bad\nkey_env: DEMO_API_KEY\nmodels: {{ url: \"{base}/v1/models\" }}\ndefault_model: m\n"),
        )
        .unwrap();
        let reg = crate::providers::Registry::discover(
            dir.path(),
            &dir.path().join("none"),
            false,
            &|_: &std::path::Path| Ok(String::new()),
        );
        let pkg = reg.get("demo").unwrap();
        assert!(pkg.errors.is_empty(), "{:?}", pkg.errors);
        let ep = Endpoint::from_package(pkg).unwrap();
        let http = LlmState::new().http;
        let key = "sk-test-secret-123";
        let mut events = Vec::new();
        let err = stream_chat(
            &http,
            &ep,
            Some(key),
            &json!({}),
            Arc::new(Notify::new()),
            &mut |e| events.push(e),
        )
        .await
        .unwrap_err();
        assert!(err.starts_with("Demo: HTTP 401: "), "{err}");
        let shown = keys::redact_with(&err, &[key.to_owned()]);
        assert!(!shown.contains(key), "{shown}");
        assert!(shown.contains("[REDACTED]"), "{shown}");
        assert!(events.is_empty());
        // Events and provider infos never carry a key field.
        let ev = serde_json::to_string(&LlmEvent::Error { message: shown }).unwrap();
        assert!(!ev.contains(key));
        server.abort();
    }

    #[test]
    fn package_endpoints_stay_on_their_hosts() {
        let dir = tempfile::tempdir().unwrap();
        let reg = crate::providers::Registry::discover(
            &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../providers"),
            dir.path(),
            false,
            &|_: &std::path::Path| Ok(String::new()),
        );
        let ep = Endpoint::from_package(reg.get("openrouter").unwrap()).unwrap();
        assert!(
            ep.url("https://openrouter.ai/api/v1/chat/completions")
                .is_ok()
        );
        assert!(ep.url("https://evil.test/v1/chat/completions").is_err());
        let custom = local("http://127.0.0.1:9");
        assert!(custom.url("file:///etc/passwd").is_err());
    }

    #[tokio::test]
    async fn an_offline_local_server_says_it_is_not_running() {
        // Port 9 (discard) is closed on test machines: the connection is refused at once.
        let ep = local("http://127.0.0.1:9/v1");
        let e = fetch_models(&reqwest::Client::new(), &ep, None)
            .await
            .unwrap_err();
        assert!(e.contains("is not running at http://127.0.0.1:9/v1"), "{e}");
    }

    #[test]
    fn responses_body_follows_the_plan_route_rules() {
        let r = req(
            Some("character"),
            json!([
                { "role": "system", "content": "Describe." },
                { "role": "user", "content": [ { "type": "text", "text": "this" }, { "type": "image", "assetId": "a1" } ] },
                { "role": "assistant", "content": "ok" }
            ]),
        );
        let images = HashMap::from([("a1".to_owned(), "data:image/jpeg;base64,AA".to_owned())]);
        let b = r.responses_body(&images).unwrap();
        assert_eq!((&b["store"], &b["stream"]), (&json!(false), &json!(true)));
        assert_eq!(b["instructions"], format!("{ADULT_RULE}\n\nDescribe."));
        assert_eq!(
            b["input"][0]["content"][0],
            json!({ "type": "input_text", "text": "this" })
        );
        assert_eq!(b["input"][0]["content"][1]["type"], "input_image");
        assert_eq!(b["input"][1]["content"][0]["type"], "output_text");
        for unsupported in [
            "temperature",
            "max_output_tokens",
            "metadata",
            "user",
            "previous_response_id",
            "messages",
        ] {
            assert!(b.get(unsupported).is_none(), "{unsupported}");
        }
        assert!(
            b["input"]
                .as_array()
                .unwrap()
                .iter()
                .all(|m| m["role"] != "system")
        );
    }

    #[test]
    fn responses_events_and_plan_errors() {
        assert_eq!(
            responses_chunk_of(r#"{"type":"response.output_text.delta","delta":"Hi"}"#),
            vec![Chunk::Text("Hi".into())]
        );
        assert_eq!(
            responses_chunk_of(r#"{"type":"response.completed","response":{}}"#),
            vec![Chunk::Finish("stop".into()), Chunk::Done]
        );
        assert_eq!(
            responses_chunk_of(
                r#"{"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"}}}"#
            ),
            vec![Chunk::Finish("max_output_tokens".into()), Chunk::Done]
        );
        let limit = responses_chunk_of(
            r#"{"type":"response.failed","response":{"error":{"code":"subscription_sharing_usage_limit_exceeded","message":"x"}}}"#,
        );
        let [Chunk::Error(e)] = &limit[..] else {
            panic!("{limit:?}")
        };
        assert!(
            e.contains("Manage usage") && e.contains("subscription_sharing_usage_limit_exceeded"),
            "{e}"
        );
        assert_eq!(responses_chunk_of(r#"{"type":"response.created"}"#), vec![]);
    }

    /// Mock Responses API behind a sign-in token: `/models` (slug list), `/responses` (SSE, bearer
    /// and body checked, a 401 for a stale token, a stream cut before `response.completed`).
    #[tokio::test]
    async fn responses_route_streams_with_the_bearer_and_needs_completed() {
        let (base, server) = crate::oauth::tests::serve(Arc::new(|method, path, auth, body| {
            let json = "application/json".to_owned();
            match (method, path) {
                ("GET", "/v1/models") if auth == "Bearer at-0" => (200, json, r#"{"models":[{"slug":"gpt-x","display_name":"GPT X","visibility":"list"},{"slug":"hidden","display_name":"H","visibility":"hide"}]}"#.into()),
                ("POST", "/v1/responses") if auth == "Bearer at-0" => {
                    let b: Value = serde_json::from_str(body).unwrap();
                    assert_eq!(b["store"], false);
                    let sse = if b["model"] == "cut" {
                        "data: {\"type\":\"response.output_text.delta\",\"delta\":\"A\"}\n\n".to_owned()
                    } else {
                        "data: {\"type\":\"response.output_text.delta\",\"delta\":\"A quiet \"}\n\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"harbour\"}\n\ndata: {\"type\":\"response.completed\",\"response\":{}}\n\n".to_owned()
                    };
                    (200, "text/event-stream".into(), sse)
                }
                _ => (401, json, r#"{"detail":"bad token"}"#.into()),
            }
        }))
        .await;
        let host = base.trim_start_matches("http://");
        let mut m = crate::oauth::tests::manifest("https://auth.test", &base);
        m.hosts.push(host.to_owned());
        let mut pkg = crate::providers::tests::empty_package("chatgpt");
        pkg.manifest = Some(m);
        pkg.llm = Some(json!({
            "api": "openai-responses", "base_url": format!("{base}/v1"), "default_model": "gpt-x",
            "models": { "url": format!("{base}/v1/models"), "items": "/models", "id": "/slug", "name": "/display_name", "where": { "/visibility": "list" } }
        }));
        let ep = Endpoint::from_package(&pkg).unwrap();
        assert_eq!(ep.api, Api::OpenaiResponses);
        let http = LlmState::new().http;
        let models = fetch_models(&http, &ep, Some("at-0")).await.unwrap();
        assert_eq!(
            models
                .iter()
                .map(|m| (m.id.as_str(), m.name.as_str()))
                .collect::<Vec<_>>(),
            [("gpt-x", "GPT X")]
        );
        assert!(
            fetch_models(&http, &ep, Some("old"))
                .await
                .unwrap_err()
                .contains("HTTP 401")
        );

        let body = |model: &str| {
            let mut r = req(None, json!([{ "role": "user", "content": "x" }]));
            r.model = model.into();
            r.responses_body(&HashMap::new()).unwrap()
        };
        let mut events = Vec::new();
        stream_chat(
            &http,
            &ep,
            Some("at-0"),
            &body("gpt-x"),
            Arc::new(Notify::new()),
            &mut |e| events.push(e),
        )
        .await
        .unwrap();
        let text: String = events
            .iter()
            .filter_map(|e| {
                if let LlmEvent::Delta { text } = e {
                    Some(text.as_str())
                } else {
                    None
                }
            })
            .collect();
        assert_eq!(text, "A quiet harbour");
        assert_eq!(
            events.last(),
            Some(&LlmEvent::Done {
                finish_reason: Some("stop".into()),
                cancelled: false
            })
        );
        let e = stream_chat(
            &http,
            &ep,
            Some("old"),
            &body("gpt-x"),
            Arc::new(Notify::new()),
            &mut |_| {},
        )
        .await
        .unwrap_err();
        assert!(e.contains("HTTP 401"), "{e}");
        let e = stream_chat(
            &http,
            &ep,
            Some("at-0"),
            &body("cut"),
            Arc::new(Notify::new()),
            &mut |_| {},
        )
        .await
        .unwrap_err();
        assert!(e.contains("before response.completed"), "{e}");
        server.abort();
    }
}
