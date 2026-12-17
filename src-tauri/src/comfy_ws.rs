//! Step progress of ComfyUI prompts from the server's websocket (`/ws?clientId=`).
//!
//! The router queues prompts with Ecru's `client_id` (router.toml `{{env.COMFYUI_CLIENT_ID}}`), so
//! ComfyUI sends `executing`/`progress`/`progress_state` for them to this client only. One socket
//! per server URL lives while jobs ask for progress (idle sockets close after a minute) and
//! reconnects with backoff; until a step arrives, or while the socket is down, the watcher falls
//! back to the queue position (`/queue`).

use std::{
    collections::{BTreeSet, HashMap},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use futures_util::StreamExt;
use serde_json::{Value, json};
use tokio_tungstenite::tungstenite::{Message, client::IntoClientRequest, http::HeaderValue};

use crate::comfyui::Conn;

const IDLE: Duration = Duration::from_secs(60);

/// What the socket said about one prompt.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PromptProgress {
    /// Node that reports steps right now, with its step and total.
    pub node: Option<String>,
    pub value: u64,
    pub max: u64,
    /// Nodes that reported steps (samplers, upscalers) and those of them that are finished.
    pub seen: BTreeSet<String>,
    pub done: BTreeSet<String>,
    pub finished: bool,
}

fn id_of(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

/// Folds one websocket message into the per-prompt state.
pub fn apply(prompts: &mut HashMap<String, PromptProgress>, msg: &Value) {
    let data = &msg["data"];
    let Some(pid) = data["prompt_id"].as_str() else {
        return;
    };
    let p = prompts.entry(pid.to_owned()).or_default();
    match msg["type"].as_str().unwrap_or_default() {
        "progress" => {
            let Some(node) = id_of(&data["node"]) else {
                return;
            };
            let (value, max) = (
                data["value"].as_u64().unwrap_or(0),
                data["max"].as_u64().unwrap_or(0),
            );
            step(p, node, value, max);
        }
        // Newer servers: every node's state in one message.
        "progress_state" => {
            for (id, n) in data["nodes"].as_object().into_iter().flatten() {
                let max = n["max"].as_u64().unwrap_or(0);
                if max <= 1 {
                    continue;
                }
                match n["state"].as_str() {
                    Some("running") => step(p, id.clone(), n["value"].as_u64().unwrap_or(0), max),
                    Some("finished") => {
                        p.seen.insert(id.clone());
                        p.done.insert(id.clone());
                        if p.node.as_deref() == Some(id) {
                            p.value = p.max;
                        }
                    }
                    _ => {}
                }
            }
        }
        "executing" => match id_of(&data["node"]) {
            None => p.finished = true,
            Some(node) => {
                if let Some(cur) = p.node.clone().filter(|c| *c != node && p.seen.contains(c)) {
                    p.done.insert(cur);
                }
            }
        },
        "execution_success" | "execution_error" | "execution_interrupted" => p.finished = true,
        _ => {}
    }
}

fn step(p: &mut PromptProgress, node: String, value: u64, max: u64) {
    if let Some(prev) = p.node.clone().filter(|c| *c != node) {
        p.done.insert(prev);
    }
    p.seen.insert(node.clone());
    p.node = Some(node);
    p.value = value.min(max);
    p.max = max;
}

/// Tiled nodes that report a progress bar too (`comfy.utils.tiled_scale` with a `ProgressBar`).
const TILED: [&str; 3] = ["ImageUpscaleWithModel", "VAEEncodeTiled", "VAEDecodeTiled"];

/// Nodes that will report steps: the samplers of the graph (`KSampler`, `KSamplerAdvanced`,
/// `SamplerCustom…`; not the `…Select` helpers) and the tiled upscale/VAE nodes of a hires pass.
/// At least 1.
pub fn expected_steppers(graph: &Value) -> usize {
    graph
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, n)| {
            let c = n["class_type"].as_str().unwrap_or_default();
            ((c.starts_with("KSampler") || c.starts_with("SamplerCustom"))
                && !c.ends_with("Select"))
                || TILED.contains(&c)
        })
        .count()
        .max(1)
}

/// Overall fraction: finished stepping nodes plus the current one's share, over the expected ones
/// (or more when more report). `None` before the first step.
pub fn fraction(p: &PromptProgress, expected: usize) -> Option<f64> {
    if p.seen.is_empty() {
        return None;
    }
    let total = expected.max(p.seen.len()) as f64;
    let current = p.node.as_ref().filter(|n| !p.done.contains(*n));
    let done = p.done.iter().filter(|n| p.seen.contains(*n)).count() as f64;
    let part = match current {
        Some(_) if p.max > 0 => p.value as f64 / p.max as f64,
        _ => 0.0,
    };
    Some(((done + part) / total).clamp(0.0, 1.0))
}

/// The shared progress shape (`progressInfo` on jobs, `request.progress` on trainings).
pub fn info(p: &PromptProgress, graph: &Value) -> Option<Value> {
    let f = fraction(p, expected_steppers(graph))?;
    Some(json!({
        "fraction": (f * 1000.0).round() / 1000.0,
        "step": p.value,
        "total": p.max,
        "node": p.node,
    }))
}

/// `ws(s)://host/ws?clientId=…` for an `http(s)://` server URL.
pub fn ws_url(base: &str, client_id: &str) -> String {
    let rest = base
        .strip_prefix("https://")
        .map(|r| format!("wss://{r}"))
        .or_else(|| base.strip_prefix("http://").map(|r| format!("ws://{r}")))
        .unwrap_or_else(|| base.to_owned());
    format!("{rest}/ws?clientId={client_id}")
}

/// Per-server socket state shared with the watchers.
#[derive(Default)]
pub struct Live {
    prompts: Mutex<HashMap<String, PromptProgress>>,
    alive: AtomicBool,
    touched: Mutex<Option<Instant>>,
}

impl Live {
    pub fn progress(&self, prompt_id: &str) -> Option<PromptProgress> {
        *self.touched.lock().unwrap() = Some(Instant::now());
        self.prompts.lock().unwrap().get(prompt_id).cloned()
    }

    fn idle(&self) -> bool {
        self.touched
            .lock()
            .unwrap()
            .is_none_or(|t| t.elapsed() > IDLE)
    }
}

/// Sockets by server URL.
#[derive(Default)]
pub struct Hub(Mutex<HashMap<String, Arc<Live>>>);

impl Hub {
    /// The socket state for `conn`, starting (or restarting) its task when none runs.
    pub fn watch(&self, conn: &Conn, client_id: &str) -> Arc<Live> {
        let mut map = self.0.lock().unwrap();
        let live = map.entry(conn.url.clone()).or_default().clone();
        *live.touched.lock().unwrap() = Some(Instant::now());
        if !live.alive.swap(true, Ordering::SeqCst) {
            let (l, c, id) = (live.clone(), conn.clone(), client_id.to_owned());
            tauri::async_runtime::spawn(async move { run(l, c, id).await });
        }
        live
    }
}

async fn run(live: Arc<Live>, conn: Conn, client_id: String) {
    let mut backoff = 1u64;
    while !live.idle() {
        match connect(&conn, &client_id).await {
            Ok(mut ws) => {
                backoff = 1;
                log::info!("ComfyUI websocket connected to {}", conn.url);
                loop {
                    let next = tokio::time::timeout(Duration::from_secs(5), ws.next()).await;
                    match next {
                        Ok(Some(Ok(Message::Text(t)))) => {
                            if let Ok(v) = serde_json::from_str::<Value>(t.as_str()) {
                                apply(&mut live.prompts.lock().unwrap(), &v);
                            }
                        }
                        // Binary frames are previews; pings are answered by tungstenite.
                        Ok(Some(Ok(_))) => {}
                        Ok(Some(Err(e))) => {
                            log::info!(
                                "ComfyUI websocket: {}",
                                crate::keys::redact(&e.to_string())
                            );
                            break;
                        }
                        Ok(None) => break,
                        Err(_) if live.idle() => break,
                        Err(_) => {}
                    }
                }
            }
            Err(e) => log::info!("ComfyUI websocket: {e}"),
        }
        if live.idle() {
            break;
        }
        tokio::time::sleep(Duration::from_secs(backoff)).await;
        backoff = (backoff * 2).min(30);
    }
    live.prompts.lock().unwrap().clear();
    live.alive.store(false, Ordering::SeqCst);
}

type Socket =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// Opens the socket with the optional token as Bearer (the same header the router sends).
async fn connect(conn: &Conn, client_id: &str) -> Result<Socket, String> {
    let mut req = ws_url(&conn.url, client_id)
        .into_client_request()
        .map_err(|e| e.to_string())?;
    if let Some(t) = &conn.token {
        let v = HeaderValue::from_str(&format!("Bearer {t}")).map_err(|_| "bad token")?;
        req.headers_mut().insert("authorization", v);
    }
    let (ws, _) = tokio::time::timeout(
        Duration::from_secs(10),
        tokio_tungstenite::connect_async(req),
    )
    .await
    .map_err(|_| "no answer in time".to_owned())?
    .map_err(|e| crate::keys::redact(&e.to_string()))?;
    Ok(ws)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(kind: &str, data: Value) -> Value {
        json!({ "type": kind, "data": data })
    }

    #[test]
    fn steps_of_one_sampler_become_a_fraction() {
        let mut m = HashMap::new();
        apply(
            &mut m,
            &msg("executing", json!({ "node": "4", "prompt_id": "p" })),
        );
        assert_eq!(
            fraction(&m["p"], 1),
            None,
            "no step yet: queue position instead"
        );
        apply(
            &mut m,
            &msg(
                "progress",
                json!({ "value": 5, "max": 20, "node": "3", "prompt_id": "p" }),
            ),
        );
        assert_eq!(fraction(&m["p"], 1), Some(0.25));
        apply(
            &mut m,
            &msg("executing", json!({ "node": "8", "prompt_id": "p" })),
        );
        assert_eq!(fraction(&m["p"], 1), Some(1.0), "sampler done, decoding");
        assert!(!m["p"].finished);
        apply(
            &mut m,
            &msg("executing", json!({ "node": null, "prompt_id": "p" })),
        );
        assert!(m["p"].finished);
        apply(&mut m, &msg("status", json!({ "status": {} })));
        assert_eq!(m.len(), 1, "messages without a prompt id are ignored");
    }

    #[test]
    fn two_experts_count_as_halves() {
        let graph = json!({
            "57": { "class_type": "KSamplerAdvanced", "inputs": {} },
            "58": { "class_type": "KSamplerAdvanced", "inputs": {} },
            "99": { "class_type": "KSamplerSelect", "inputs": {} },
            "8": { "class_type": "VAEDecode", "inputs": {} }
        });
        assert_eq!(expected_steppers(&graph), 2);
        let mut m = HashMap::new();
        let prog = |v: u64, node: &str| {
            msg(
                "progress",
                json!({ "value": v, "max": 10, "node": node, "prompt_id": "w" }),
            )
        };
        apply(&mut m, &prog(5, "57"));
        assert_eq!(fraction(&m["w"], 2), Some(0.25));
        apply(&mut m, &prog(10, "57"));
        apply(&mut m, &prog(2, "58"));
        assert_eq!(fraction(&m["w"], 2), Some(0.6));
        let i = info(&m["w"], &graph).unwrap();
        assert_eq!(i["step"], 2);
        assert_eq!(i["total"], 10);
        assert_eq!(i["node"], "58");
        assert_eq!(expected_steppers(&json!({})), 1);
    }

    #[test]
    fn a_hires_graph_counts_both_samplers_and_its_tiled_nodes() {
        let node = |c: &str| json!({ "class_type": c, "inputs": {} });
        let graph = json!({
            "3": node("KSampler"), "21": node("ImageUpscaleWithModel"),
            "23": node("VAEEncodeTiled"), "1003": node("KSampler"), "8": node("VAEDecodeTiled"),
            "9": node("SaveImage"), "22": node("ImageScale"),
        });
        assert_eq!(expected_steppers(&graph), 5);
    }

    #[test]
    fn progress_state_messages_and_numeric_node_ids_work() {
        let mut m = HashMap::new();
        apply(
            &mut m,
            &msg(
                "progress_state",
                json!({ "prompt_id": "q", "nodes": {
                    "4": { "value": 0, "max": 1, "state": "finished" },
                    "3": { "value": 12, "max": 30, "state": "running" }
                } }),
            ),
        );
        assert_eq!(fraction(&m["q"], 1), Some(0.4));
        apply(
            &mut m,
            &msg(
                "progress_state",
                json!({ "prompt_id": "q", "nodes": { "3": { "value": 30, "max": 30, "state": "finished" } } }),
            ),
        );
        assert_eq!(fraction(&m["q"], 1), Some(1.0));
        apply(
            &mut m,
            &msg(
                "progress",
                json!({ "value": 1, "max": 4, "node": 7, "prompt_id": "n" }),
            ),
        );
        assert_eq!(m["n"].node.as_deref(), Some("7"));
        apply(
            &mut m,
            &msg("execution_interrupted", json!({ "prompt_id": "n" })),
        );
        assert!(m["n"].finished);
    }

    #[test]
    fn an_unexpected_extra_stepper_never_passes_one() {
        let mut m = HashMap::new();
        for (node, v) in [("3", 20), ("12", 3)] {
            apply(
                &mut m,
                &msg(
                    "progress",
                    json!({ "value": v, "max": 20, "node": node, "prompt_id": "u" }),
                ),
            );
        }
        // An upscaler after the only sampler: two steppers seen, one expected.
        assert_eq!(fraction(&m["u"], 1), Some(0.575));
    }

    #[test]
    fn socket_urls_follow_the_scheme() {
        assert_eq!(
            ws_url("http://127.0.0.1:8188", "ecru-1"),
            "ws://127.0.0.1:8188/ws?clientId=ecru-1"
        );
        assert_eq!(
            ws_url("https://abc-8188.proxy.runpod.net", "x"),
            "wss://abc-8188.proxy.runpod.net/ws?clientId=x"
        );
    }
}
