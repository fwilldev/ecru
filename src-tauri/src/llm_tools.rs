//! Tool calling on top of the prompt-AI client (`llm.rs`), for the chat agent: request bodies with
//! `tools` for chat completions and the Responses API, streamed tool-call assembly, and the
//! conversation turns (user, assistant with tool calls, tool results) both wire formats need.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::llm::Api;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolCall {
    /// `tool_call_id` (chat completions) or `call_id` (Responses).
    pub id: String,
    pub name: String,
    /// The JSON arguments as the model wrote them (may be invalid JSON).
    pub arguments: String,
}

/// Assembles tool calls from streamed pieces (by `index`) or complete items.
#[derive(Debug, Default)]
pub struct ToolAcc(Vec<ToolCall>);

impl ToolAcc {
    pub fn delta(&mut self, index: usize, id: Option<String>, name: Option<String>, args: &str) {
        while self.0.len() <= index {
            self.0.push(ToolCall {
                id: String::new(),
                name: String::new(),
                arguments: String::new(),
            });
        }
        let c = &mut self.0[index];
        if let Some(id) = id.filter(|i| !i.is_empty()) {
            c.id = id;
        }
        if let Some(n) = name.filter(|n| !n.is_empty()) {
            c.name = n;
        }
        c.arguments.push_str(args);
    }

    pub fn push(&mut self, c: ToolCall) {
        self.0.push(c);
    }

    /// Complete calls; a missing id gets one (some local servers send none).
    pub fn finish(self) -> Vec<ToolCall> {
        self.0
            .into_iter()
            .filter(|c| !c.name.is_empty())
            .enumerate()
            .map(|(i, mut c)| {
                if c.id.is_empty() {
                    c.id = format!("call_{i}");
                }
                if c.arguments.trim().is_empty() {
                    c.arguments = "{}".into();
                }
                c
            })
            .collect()
    }
}

/// One turn of an agent conversation.
#[derive(Debug, Clone, PartialEq)]
pub enum Turn {
    User {
        text: String,
        /// Images as data URLs.
        images: Vec<String>,
    },
    Assistant {
        text: String,
        tool_calls: Vec<ToolCall>,
    },
    Tool {
        call_id: String,
        output: String,
    },
}

/// MCP tool definitions (`name`, `description`, `inputSchema`) in the API's function format.
pub fn functions(api: Api, defs: &[Value]) -> Vec<Value> {
    defs.iter()
        .map(|d| match api {
            Api::OpenaiResponses => json!({
                "type": "function",
                "name": d["name"],
                "description": d["description"],
                "parameters": d["inputSchema"],
                // Strict mode needs every property required; ours are optional.
                "strict": false,
            }),
            _ => json!({
                "type": "function",
                "function": {
                    "name": d["name"],
                    "description": d["description"],
                    "parameters": d["inputSchema"],
                },
            }),
        })
        .collect()
}

/// `POST /chat/completions` body with tools.
pub fn completions_body(model: &str, system: &str, turns: &[Turn], tools: &[Value]) -> Value {
    let mut messages = vec![json!({ "role": "system", "content": system })];
    for t in turns {
        messages.push(match t {
            Turn::User { text, images } if images.is_empty() => {
                json!({ "role": "user", "content": text })
            }
            Turn::User { text, images } => {
                let mut parts = vec![json!({ "type": "text", "text": text })];
                parts.extend(
                    images
                        .iter()
                        .map(|u| json!({ "type": "image_url", "image_url": { "url": u } })),
                );
                json!({ "role": "user", "content": parts })
            }
            Turn::Assistant { text, tool_calls } => {
                let mut m = json!({ "role": "assistant", "content": text });
                if !tool_calls.is_empty() {
                    m["tool_calls"] = tool_calls
                        .iter()
                        .map(|c| {
                            json!({ "id": c.id, "type": "function",
                                "function": { "name": c.name, "arguments": c.arguments } })
                        })
                        .collect();
                }
                m
            }
            Turn::Tool { call_id, output } => {
                json!({ "role": "tool", "tool_call_id": call_id, "content": output })
            }
        });
    }
    json!({
        "model": model,
        "messages": messages,
        "stream": true,
        "tools": tools,
        "tool_choice": "auto",
    })
}

/// `POST /responses` body with tools (ChatGPT-plan route: `store: false`, the whole input every time).
pub fn responses_body(model: &str, system: &str, turns: &[Turn], tools: &[Value]) -> Value {
    let mut input = Vec::new();
    for t in turns {
        match t {
            Turn::User { text, images } => {
                let mut parts = vec![json!({ "type": "input_text", "text": text })];
                parts.extend(
                    images
                        .iter()
                        .map(|u| json!({ "type": "input_image", "image_url": u })),
                );
                input.push(json!({ "role": "user", "content": parts }));
            }
            Turn::Assistant { text, tool_calls } => {
                if !text.is_empty() {
                    input.push(json!({ "role": "assistant",
                        "content": [{ "type": "output_text", "text": text }] }));
                }
                for c in tool_calls {
                    input.push(json!({ "type": "function_call", "call_id": c.id,
                        "name": c.name, "arguments": c.arguments }));
                }
            }
            Turn::Tool { call_id, output } => input.push(
                json!({ "type": "function_call_output", "call_id": call_id, "output": output }),
            ),
        }
    }
    json!({
        "model": model,
        "instructions": system,
        "input": input,
        "tools": tools,
        "tool_choice": "auto",
        "store": false,
        "stream": true,
    })
}

/// A provider error that means "this model cannot call tools" (OpenRouter: "No endpoints found that
/// support tool use"; vLLM/Ollama/OpenAI-compatible servers: "does not support tools").
pub fn tools_unsupported(error: &str) -> bool {
    let e = error.to_lowercase();
    (e.contains("tool") || e.contains("function"))
        && (e.contains("not support")
            || e.contains("unsupported")
            || e.contains("support tool")
            || e.contains("no endpoints found"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::llm::{Chunk, chunk_of, responses_chunk_of};

    #[test]
    fn streamed_tool_calls_are_assembled_by_index() {
        let lines = [
            r#"{"choices":[{"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_a","type":"function","function":{"name":"list_models","arguments":""}}]}}]}"#,
            r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\"task\":"}}]}}]}"#,
            r#"{"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_b","function":{"name":"list_projects","arguments":"{}"}}]}}]}"#,
            r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"text-to-image\"}"}}]},"finish_reason":"tool_calls"}]}"#,
        ];
        let mut acc = ToolAcc::default();
        for l in lines {
            for c in chunk_of(l) {
                if let Chunk::ToolDelta {
                    index,
                    id,
                    name,
                    args,
                } = c
                {
                    acc.delta(index, id, name, &args);
                }
            }
        }
        assert_eq!(
            acc.finish(),
            vec![
                ToolCall {
                    id: "call_a".into(),
                    name: "list_models".into(),
                    arguments: r#"{"task":"text-to-image"}"#.into()
                },
                ToolCall {
                    id: "call_b".into(),
                    name: "list_projects".into(),
                    arguments: "{}".into()
                },
            ]
        );
    }

    #[test]
    fn responses_function_calls_and_bodies() {
        let c = responses_chunk_of(
            r#"{"type":"response.output_item.done","item":{"type":"function_call","id":"fc_1","call_id":"call_9","name":"ask_user","arguments":"{\"question\":\"Which?\"}"}}"#,
        );
        let [Chunk::ToolCall(call)] = &c[..] else {
            panic!("{c:?}")
        };
        assert_eq!(
            (call.id.as_str(), call.name.as_str()),
            ("call_9", "ask_user")
        );
        let turns = vec![
            Turn::User {
                text: "hi".into(),
                images: vec!["data:image/jpeg;base64,AA".into()],
            },
            Turn::Assistant {
                text: String::new(),
                tool_calls: vec![call.clone()],
            },
            Turn::Tool {
                call_id: "call_9".into(),
                output: "ok".into(),
            },
        ];
        let defs = [
            json!({ "name": "ask_user", "description": "d", "inputSchema": { "type": "object" } }),
        ];
        let b = responses_body(
            "gpt-x",
            "sys",
            &turns,
            &functions(Api::OpenaiResponses, &defs),
        );
        assert_eq!(b["instructions"], "sys");
        assert_eq!(b["store"], false);
        assert_eq!(b["tools"][0]["name"], "ask_user");
        assert_eq!(b["input"][0]["content"][1]["type"], "input_image");
        assert_eq!(b["input"][1]["type"], "function_call");
        assert_eq!(
            b["input"][2],
            json!({ "type": "function_call_output", "call_id": "call_9", "output": "ok" })
        );

        let b = completions_body("m", "sys", &turns, &functions(Api::Openai, &defs));
        assert_eq!(b["messages"][0]["role"], "system");
        assert_eq!(b["tools"][0]["function"]["name"], "ask_user");
        assert_eq!(b["messages"][2]["tool_calls"][0]["id"], "call_9");
        assert_eq!(b["messages"][3]["role"], "tool");
        assert_eq!(b["messages"][3]["tool_call_id"], "call_9");
    }

    #[test]
    fn recognises_tools_unsupported_errors() {
        assert!(tools_unsupported(
            "OpenRouter: HTTP 404: No endpoints found that support tool use."
        ));
        assert!(tools_unsupported(
            "Local: HTTP 400: registry.ollama.ai/library/gemma:2b does not support tools"
        ));
        assert!(!tools_unsupported("OpenRouter: HTTP 429: rate limited"));
    }
}
