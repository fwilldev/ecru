//! Ecru's own MCP server, so other AI programs (Claude Desktop, Claude Code, Cursor, …) can drive
//! Ecru. Streamable HTTP on 127.0.0.1 only, answers as plain JSON (no SSE stream), a Bearer token and
//! Host/Origin checks against DNS rebinding. `ecru mcp-stdio` bridges stdio-only clients to it.
//! Tools live in `mcp_tools.rs`; logic that exists only in the frontend (catalog, input building,
//! estimates, characters) is reached through `Host::bridge`, an event the open window answers.

use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    sync::{Arc, Mutex, RwLock},
    time::{Duration, Instant},
};

use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    HeaderMap, Method, Request, Response, StatusCode,
    body::{Bytes, Incoming},
    header,
};
use rusqlite::Connection;
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};

use crate::{Core, db, jobs, library, mcp_tools};

pub const DEFAULT_PORT: u16 = 7457;
const TOKEN_KEY: &str = "ECRU_MCP_TOKEN";
/// Newest first; `initialize` answers with the client's version when it is listed, else the newest.
pub const PROTOCOL_VERSIONS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26"];
const BODY_LIMIT: usize = 1 << 20;
const RECENT_CALLS: usize = 20;
const MAX_SESSIONS: usize = 32;
const SESSION_HEADER: &str = "mcp-session-id";
const VERSION_HEADER: &str = "mcp-protocol-version";

pub const ENABLED: &str = "mcp.enabled";
pub const PORT: &str = "mcp.port";
pub const CONFIRM: &str = "mcp.confirmPaid";

const INSTRUCTIONS: &str = "Ecru is a desktop studio for AI images and videos. Call list_models to \
pick a model (prices in USD), estimate_cost before paid work, then generate. Results land in Ecru's \
library and timeline; search_library and get_asset find them again. Every paid generation counts \
against Ecru's budgets.";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub enabled: bool,
    pub port: u16,
    /// Ask in Ecru before each paid generation.
    pub confirm: bool,
}

impl Config {
    pub fn of(s: &BTreeMap<String, String>) -> Config {
        Config {
            enabled: s.get(ENABLED).is_some_and(|v| v == "true"),
            port: s
                .get(PORT)
                .and_then(|v| v.parse().ok())
                .filter(|p| *p >= 1024)
                .unwrap_or(DEFAULT_PORT),
            confirm: s.get(CONFIRM).is_some_and(|v| v == "true"),
        }
    }
}

/* Jobs started over MCP (app.db `mcp_jobs`) */

pub fn record_job(
    conn: &Connection,
    job_id: &str,
    client: &str,
    estimate_usd: f64,
    tags: &[String],
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO mcp_jobs (job_id, client, at, estimate_usd, tags) VALUES (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![
            job_id,
            client,
            crate::loras::now(),
            estimate_usd,
            serde_json::to_string(tags).unwrap_or_else(|_| "[]".into())
        ],
    )
    .map(|_| ())
}

/// Client name per MCP job id.
pub fn clients(conn: &Connection) -> rusqlite::Result<HashMap<String, String>> {
    conn.prepare("SELECT job_id, client FROM mcp_jobs")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect()
}

/// Marks a router job started over MCP with its client's name (`mcpClient`), for the Inspector.
pub fn label(conn: &Connection, job: &mut Value) {
    let Some(id) = job["id"].as_str() else { return };
    let client: Option<String> = conn
        .query_row("SELECT client FROM mcp_jobs WHERE job_id = ?1", [id], |r| {
            r.get(0)
        })
        .ok();
    if let (Some(c), Some(o)) = (client, job.as_object_mut()) {
        o.insert("mcpClient".into(), c.into());
    }
}

pub fn label_items(conn: &Connection, items: &mut [library::Item]) {
    let Ok(by_job) = clients(conn) else { return };
    if by_job.is_empty() {
        return;
    }
    for it in items {
        if let Some(job) = it.job.as_mut()
            && let Some(c) = job["id"].as_str().and_then(|id| by_job.get(id))
            && let Some(o) = job.as_object_mut()
        {
            o.insert("mcpClient".into(), c.clone().into());
        }
    }
}

/// A finished MCP job: its ledger row first, then marked finished (so the ledger never misses a
/// finished job without its charge); when done its outputs get the requested tags. Returns the
/// patched router assets and whether the ledger changed; idempotent.
pub async fn finished(core: &Core, job: &Value) -> (Vec<Value>, bool) {
    let Some(id) = job["id"].as_str() else {
        return (Vec::new(), false);
    };
    let mut ledger = false;
    let tags: Option<Vec<String>> = {
        let conn = core.db.lock().unwrap();
        let tags = conn
            .query_row("SELECT tags FROM mcp_jobs WHERE job_id = ?1", [id], |r| {
                r.get::<_, String>(0)
            })
            .ok()
            .map(|t| serde_json::from_str(&t).unwrap_or_default());
        if tags.is_some() {
            let marked = crate::spend::of_job(job)
                .map_or(Ok(false), |e| crate::spend::record(&conn, &e))
                .and_then(|changed| {
                    ledger = changed;
                    conn.execute("UPDATE mcp_jobs SET finished = 1 WHERE job_id = ?1", [id])
                });
            if let Err(e) = marked {
                log::warn!("mcp job {id}: {e}");
            }
        }
        tags
    };
    let Some(tags) = tags.filter(|t| !t.is_empty()) else {
        return (Vec::new(), ledger);
    };
    if jobs::Phase::of(job) != jobs::Phase::Done {
        return (Vec::new(), ledger);
    }
    let ids: Vec<String> = job["assets"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|a| a["id"].as_str().map(str::to_owned))
        .collect();
    match crate::organize::tag(core, &ids, &tags, &[]).await {
        Ok(patched) => (patched, ledger),
        Err(e) => {
            log::warn!("mcp job {id}: tags not set: {e}");
            (Vec::new(), ledger)
        }
    }
}

/* Server state */

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Client {
    pub name: String,
    pub version: String,
    /// Unix seconds.
    pub last_seen: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallLog {
    pub at: i64,
    pub client: String,
    pub tool: String,
    pub ok: bool,
    pub ms: u64,
}

type Reply = tokio::sync::oneshot::Sender<Result<Value, String>>;

/// What the running server and the Settings page share.
#[derive(Default)]
pub struct Shared {
    token: RwLock<String>,
    sessions: Mutex<HashMap<String, Client>>,
    calls: Mutex<VecDeque<CallLog>>,
    /// Shared with chat-scoped servers: the window answers every bridge call through one map.
    pending: Arc<Mutex<HashMap<String, Reply>>>,
    error: Mutex<Option<String>>,
}

impl Shared {
    #[cfg(test)]
    pub fn with_token(token: &str) -> Shared {
        let s = Shared::default();
        *s.token.write().unwrap() = token.to_owned();
        s
    }

    /// State of a chat-scoped server: its own token and sessions, the app's bridge.
    pub fn scoped(parent: &Shared, token: &str) -> Shared {
        let s = Shared {
            pending: parent.pending.clone(),
            ..Shared::default()
        };
        *s.token.write().unwrap() = token.to_owned();
        s
    }

    fn log_call(&self, c: CallLog) {
        let mut calls = self.calls.lock().unwrap();
        calls.push_front(c);
        calls.truncate(RECENT_CALLS);
    }
}

/// Managed by Tauri: the running server (if any) and the shared state.
#[derive(Default)]
pub struct Mcp {
    run: Mutex<Option<tokio::sync::watch::Sender<bool>>>,
    pub shared: Arc<Shared>,
}

/// Where tools run: the app, or (tests) a core without a window whose bridge answers are given.
#[derive(Clone)]
pub enum Host {
    App(AppHandle),
    #[cfg(test)]
    Test(Arc<fake::Fake>),
}

// Without tests `Host` has one variant, so the `if let`s below always match.
#[allow(irrefutable_let_patterns)]
impl Host {
    pub fn core(&self) -> &Core {
        match self {
            Host::App(a) => a.state::<Core>().inner(),
            #[cfg(test)]
            Host::Test(f) => &f.core,
        }
    }

    /// Asks the open window to run frontend logic (`op`) and waits for its answer.
    pub async fn bridge(
        &self,
        shared: &Shared,
        op: &str,
        args: Value,
        wait: Duration,
    ) -> Result<Value, String> {
        match self {
            Host::App(app) => {
                let id = uuid::Uuid::new_v4().simple().to_string();
                let (tx, rx) = tokio::sync::oneshot::channel();
                shared.pending.lock().unwrap().insert(id.clone(), tx);
                let sent = app.emit("mcp-bridge", json!({ "id": id, "op": op, "args": args }));
                let res = match sent {
                    Ok(()) => tokio::time::timeout(wait, rx)
                        .await
                        .ok()
                        .and_then(Result::ok),
                    Err(_) => None,
                };
                shared.pending.lock().unwrap().remove(&id);
                res.unwrap_or_else(|| {
                    Err(format!(
                        "bridge:Ecru's window did not answer `{op}` within {} s",
                        wait.as_secs()
                    ))
                })
            }
            #[cfg(test)]
            Host::Test(f) => (f.answer)(op, &args),
        }
    }

    /// The app's watcher for a sent job (events, ledger, tray); tests poll themselves.
    pub fn watch(&self, id: &str) {
        if let Host::App(app) = self {
            jobs::watch(app.clone(), id.to_owned());
        }
    }

    pub fn emit<S: Serialize + Clone>(&self, event: &str, payload: S) {
        if let Host::App(app) = self {
            let _ = app.emit(event, payload);
        }
    }

    pub fn show_window(&self) {
        if let Host::App(app) = self {
            crate::tray::show_main(app);
        }
    }
}

#[cfg(test)]
pub mod fake {
    use serde_json::Value;

    pub type Answer = Box<dyn Fn(&str, &Value) -> Result<Value, String> + Send + Sync>;

    /// A core without a window: `answer` plays the frontend's part of the bridge.
    pub struct Fake {
        pub core: crate::Core,
        pub answer: Answer,
    }
}

pub struct Server {
    pub shared: Arc<Shared>,
    pub host: Host,
    pub port: u16,
    pub version: String,
    /// Set on a chat-scoped server (Claude Code as the chat LLM): only the chat's tools.
    pub chat: Option<Arc<dyn ChatTools>>,
}

pub type BoxFut<'a, T> = std::pin::Pin<Box<dyn std::future::Future<Output = T> + Send + 'a>>;

/// The chat's tool executor (`chat.rs`), reached by the agent loop directly or over a chat-scoped server.
pub trait ChatTools: Send + Sync {
    fn call<'a>(
        &'a self,
        server: &'a Server,
        name: &'a str,
        args: Value,
    ) -> BoxFut<'a, Result<Output, String>>;
}

/* HTTP */

type Res = Response<Full<Bytes>>;

fn plain(status: StatusCode, text: &str) -> Res {
    let mut r = Response::new(Full::new(Bytes::from(text.to_owned())));
    *r.status_mut() = status;
    r.headers_mut().insert(
        header::CONTENT_TYPE,
        header::HeaderValue::from_static("text/plain; charset=utf-8"),
    );
    r
}

fn json_res(status: StatusCode, v: &Value) -> Res {
    let mut r = Response::new(Full::new(Bytes::from(v.to_string())));
    *r.status_mut() = status;
    r.headers_mut().insert(
        header::CONTENT_TYPE,
        header::HeaderValue::from_static("application/json"),
    );
    r
}

fn rpc_error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

/// Only `127.0.0.1:<port>` and `localhost:<port>`: a rebinding page reaches us under its own name.
pub fn host_ok(host: &str, port: u16) -> bool {
    host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}")
}

/// Browsers send `Origin`; only loopback pages may talk to us (they still need the token).
pub fn origin_ok(origin: &str) -> bool {
    let Some(rest) = origin
        .strip_prefix("http://")
        .or_else(|| origin.strip_prefix("https://"))
    else {
        return false;
    };
    let (host, port) = match rest.strip_prefix("[::1]") {
        Some(p) => ("[::1]", p),
        None => rest.find(':').map_or((rest, ""), |i| rest.split_at(i)),
    };
    let port_ok = port.is_empty()
        || port
            .strip_prefix(':')
            .is_some_and(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
    matches!(host, "localhost" | "127.0.0.1" | "[::1]") && port_ok
}

fn same(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .fold(0u8, |acc, (x, y)| acc | (x ^ y))
            == 0
}

/// Host, Origin and Bearer token; the status and text to answer with when one fails.
pub fn check_request(
    h: &HeaderMap,
    port: u16,
    token: &str,
) -> Result<(), (StatusCode, &'static str)> {
    let host = h
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !host_ok(host, port) {
        return Err((StatusCode::FORBIDDEN, "host not allowed"));
    }
    if let Some(o) = h.get(header::ORIGIN)
        && !origin_ok(o.to_str().unwrap_or(""))
    {
        return Err((StatusCode::FORBIDDEN, "origin not allowed"));
    }
    let given = h
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or("");
    if token.is_empty() || !same(given.trim(), token) {
        return Err((StatusCode::UNAUTHORIZED, "missing or wrong bearer token"));
    }
    Ok(())
}

fn header_str<'a>(h: &'a HeaderMap, name: &str) -> Option<&'a str> {
    h.get(name).and_then(|v| v.to_str().ok())
}

pub async fn handle(s: &Server, req: Request<Incoming>) -> Res {
    if req.uri().path() != "/mcp" {
        return plain(StatusCode::NOT_FOUND, "not found");
    }
    let token = s.shared.token.read().unwrap().clone();
    if let Err((status, text)) = check_request(req.headers(), s.port, &token) {
        let mut r = plain(status, text);
        if status == StatusCode::UNAUTHORIZED {
            r.headers_mut().insert(
                header::WWW_AUTHENTICATE,
                header::HeaderValue::from_static("Bearer"),
            );
        }
        return r;
    }
    let session = header_str(req.headers(), SESSION_HEADER).map(str::to_owned);
    match *req.method() {
        Method::POST => {}
        Method::DELETE => {
            if let Some(id) = &session {
                s.shared.sessions.lock().unwrap().remove(id);
            }
            return plain(StatusCode::NO_CONTENT, "");
        }
        _ => {
            let mut r = plain(StatusCode::METHOD_NOT_ALLOWED, "POST only");
            r.headers_mut().insert(
                header::ALLOW,
                header::HeaderValue::from_static("POST, DELETE"),
            );
            return r;
        }
    }
    if let Some(v) = header_str(req.headers(), VERSION_HEADER)
        && !PROTOCOL_VERSIONS.contains(&v)
    {
        return plain(StatusCode::BAD_REQUEST, "unsupported MCP-Protocol-Version");
    }
    let body = match Limited::new(req.into_body(), BODY_LIMIT).collect().await {
        Ok(b) => b.to_bytes(),
        Err(_) => return plain(StatusCode::PAYLOAD_TOO_LARGE, "request too large"),
    };
    let Ok(msg) = serde_json::from_slice::<Value>(&body) else {
        return json_res(
            StatusCode::BAD_REQUEST,
            &rpc_error(Value::Null, -32700, "parse error"),
        );
    };
    let Some(obj) = msg.as_object() else {
        return json_res(
            StatusCode::BAD_REQUEST,
            &rpc_error(Value::Null, -32600, "batches are not supported"),
        );
    };
    let id = obj.get("id").cloned();
    let Some(method) = obj.get("method").and_then(Value::as_str) else {
        // A response or error from the client: nothing asked for one.
        return plain(StatusCode::ACCEPTED, "");
    };
    let params = obj.get("params").cloned().unwrap_or(json!({}));
    if method == "initialize" {
        return initialize(s, id.unwrap_or(Value::Null), &params);
    }
    let client = {
        let Some(sid) = &session else {
            return plain(
                StatusCode::BAD_REQUEST,
                "missing Mcp-Session-Id: send initialize first",
            );
        };
        let mut sessions = s.shared.sessions.lock().unwrap();
        let Some(c) = sessions.get_mut(sid) else {
            return plain(StatusCode::NOT_FOUND, "unknown session");
        };
        c.last_seen = crate::loras::now();
        c.name.clone()
    };
    let Some(id) = id else {
        return plain(StatusCode::ACCEPTED, "");
    };
    let reply = match dispatch(s, &client, method, params).await {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err((code, message)) => rpc_error(id, code, &message),
    };
    json_res(StatusCode::OK, &reply)
}

fn initialize(s: &Server, id: Value, params: &Value) -> Res {
    let asked = params["protocolVersion"].as_str().unwrap_or("");
    let version = PROTOCOL_VERSIONS
        .iter()
        .find(|v| **v == asked)
        .copied()
        .unwrap_or(PROTOCOL_VERSIONS[0]);
    let text = |v: &Value, fallback: &str| -> String {
        let t: String = v.as_str().unwrap_or(fallback).chars().take(60).collect();
        if t.trim().is_empty() {
            fallback.into()
        } else {
            t
        }
    };
    let client = Client {
        name: text(&params["clientInfo"]["name"], "unknown client"),
        version: text(&params["clientInfo"]["version"], ""),
        last_seen: crate::loras::now(),
    };
    log::info!("mcp: {} {} connected", client.name, client.version);
    let sid = uuid::Uuid::new_v4().simple().to_string();
    {
        let mut sessions = s.shared.sessions.lock().unwrap();
        if sessions.len() >= MAX_SESSIONS
            && let Some(oldest) = sessions
                .iter()
                .min_by_key(|(_, c)| c.last_seen)
                .map(|(k, _)| k.clone())
        {
            sessions.remove(&oldest);
        }
        sessions.insert(sid.clone(), client);
    }
    let result = json!({
        "protocolVersion": version,
        "capabilities": { "tools": { "listChanged": false } },
        "serverInfo": { "name": "ecru", "title": "Ecru", "version": s.version },
        "instructions": INSTRUCTIONS,
    });
    let mut r = json_res(
        StatusCode::OK,
        &json!({ "jsonrpc": "2.0", "id": id, "result": result }),
    );
    if let Ok(v) = header::HeaderValue::from_str(&sid) {
        r.headers_mut().insert(SESSION_HEADER, v);
    }
    r
}

async fn dispatch(
    s: &Server,
    client: &str,
    method: &str,
    params: Value,
) -> Result<Value, (i64, String)> {
    match method {
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": match s.chat {
            Some(_) => mcp_tools::chat_definitions(),
            None => mcp_tools::definitions(),
        } })),
        "tools/call" => {
            let name = params["name"]
                .as_str()
                .ok_or((-32602, "missing tool name".to_owned()))?
                .to_owned();
            let args = params.get("arguments").cloned().unwrap_or(json!({}));
            let scope = match s.chat {
                Some(_) => mcp_tools::Scope::Chat,
                None => mcp_tools::Scope::Mcp,
            };
            mcp_tools::validate_in(scope, &name, &args).map_err(|e| (-32602, e))?;
            let start = Instant::now();
            let res = match &s.chat {
                Some(chat) => chat.call(s, &name, args).await,
                None => mcp_tools::call(s, client, &name, args).await,
            };
            let ms = start.elapsed().as_millis() as u64;
            // Tool name and outcome only: arguments carry prompts.
            log::info!(
                "mcp: {client} called {name} in {ms} ms: {}",
                if res.is_ok() { "ok" } else { "error" }
            );
            s.shared.log_call(CallLog {
                at: crate::loras::now(),
                client: client.to_owned(),
                tool: name,
                ok: res.is_ok(),
                ms,
            });
            Ok(match res {
                Ok(out) => out.result(),
                Err(e) => json!({
                    "content": [{ "type": "text", "text": crate::keys::redact(&e) }],
                    "isError": true,
                }),
            })
        }
        _ => Err((-32601, format!("method not found: {method}"))),
    }
}

/// What a tool returns: JSON for the model, optionally one image (base64) it can look at.
pub struct Output {
    pub data: Value,
    pub image: Option<(String, String)>,
}

impl Output {
    pub fn json(data: Value) -> Output {
        Output { data, image: None }
    }

    pub fn result(self) -> Value {
        let text = serde_json::to_string_pretty(&self.data).unwrap_or_default();
        let mut content = vec![json!({ "type": "text", "text": text })];
        if let Some((mime, data)) = self.image {
            content.push(json!({ "type": "image", "mimeType": mime, "data": data }));
        }
        json!({ "content": content, "isError": false })
    }
}

pub async fn listen(port: u16) -> std::io::Result<tokio::net::TcpListener> {
    tokio::net::TcpListener::bind(("127.0.0.1", port)).await
}

/// Accepts connections until `stop` changes; open connections finish their request first.
pub async fn serve(
    listener: tokio::net::TcpListener,
    server: Arc<Server>,
    mut stop: tokio::sync::watch::Receiver<bool>,
) {
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else { continue };
                let s = server.clone();
                let mut stop_conn = stop.clone();
                tokio::spawn(async move {
                    let svc = hyper::service::service_fn(move |req| {
                        let s = s.clone();
                        async move { Ok::<_, std::convert::Infallible>(handle(&s, req).await) }
                    });
                    let conn = hyper::server::conn::http1::Builder::new()
                        .serve_connection(hyper_util::rt::TokioIo::new(stream), svc);
                    tokio::pin!(conn);
                    tokio::select! {
                        _ = conn.as_mut() => {}
                        _ = stop_conn.changed() => {
                            conn.as_mut().graceful_shutdown();
                            let _ = conn.await;
                        }
                    }
                });
            }
            _ = stop.changed() => break,
        }
    }
}

/* App lifecycle and commands */

pub fn new_token() -> String {
    format!(
        "ecru_{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

fn ensure_token(core: &Core) -> Result<String, String> {
    if let Some(t) = core.keys.get_private(TOKEN_KEY)? {
        return Ok(t);
    }
    let t = new_token();
    core.keys.set_private(TOKEN_KEY, &t)?;
    crate::keys::remember([t.clone()]);
    Ok(t)
}

pub fn config(core: &Core) -> Result<Config, String> {
    Ok(Config::of(
        &db::settings(&core.db.lock().unwrap()).map_err(|e| e.to_string())?,
    ))
}

/// Starts, restarts or stops the server to match the settings.
pub async fn apply(app: &AppHandle) -> Result<(), String> {
    let core = app.state::<Core>();
    let mcp = app.state::<Mcp>();
    if let Some(stop) = mcp.run.lock().unwrap().take() {
        let _ = stop.send(true);
    }
    *mcp.shared.error.lock().unwrap() = None;
    let cfg = config(&core)?;
    if !cfg.enabled {
        mcp.shared.sessions.lock().unwrap().clear();
        return Ok(());
    }
    *mcp.shared.token.write().unwrap() = ensure_token(&core)?;
    // The old listener closes a moment after its stop signal.
    let mut tries = 0;
    let listener = loop {
        match listen(cfg.port).await {
            Ok(l) => break l,
            Err(e) if tries < 20 && e.kind() == std::io::ErrorKind::AddrInUse => {
                tries += 1;
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            Err(e) => {
                let msg = format!("cannot listen on 127.0.0.1:{}: {e}", cfg.port);
                log::warn!("mcp: {msg}");
                *mcp.shared.error.lock().unwrap() = Some(msg.clone());
                return Err(msg);
            }
        }
    };
    let (tx, rx) = tokio::sync::watch::channel(false);
    let server = Arc::new(Server {
        shared: mcp.shared.clone(),
        host: Host::App(app.clone()),
        port: cfg.port,
        version: app.package_info().version.to_string(),
        chat: None,
    });
    tauri::async_runtime::spawn(serve(listener, server, rx));
    *mcp.run.lock().unwrap() = Some(tx);
    log::info!("mcp: listening on 127.0.0.1:{}", cfg.port);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub config: Config,
    pub running: bool,
    pub error: Option<String>,
    pub clients: Vec<Client>,
    pub calls: Vec<CallLog>,
}

#[tauri::command]
pub fn mcp_status(app: AppHandle) -> Result<Status, String> {
    let core = app.state::<Core>();
    let mcp = app.state::<Mcp>();
    let mut clients: Vec<Client> = mcp
        .shared
        .sessions
        .lock()
        .unwrap()
        .values()
        .cloned()
        .collect();
    clients.sort_by_key(|c| -c.last_seen);
    Ok(Status {
        config: config(&core)?,
        running: mcp.run.lock().unwrap().is_some(),
        error: mcp.shared.error.lock().unwrap().clone(),
        clients,
        calls: mcp.shared.calls.lock().unwrap().iter().cloned().collect(),
    })
}

#[tauri::command]
pub async fn mcp_configure(
    app: AppHandle,
    enabled: Option<bool>,
    port: Option<u16>,
    confirm: Option<bool>,
) -> Result<Status, String> {
    if port.is_some_and(|p| p < 1024) {
        return Err("the port must be between 1024 and 65535".into());
    }
    let restart = {
        let core = app.state::<Core>();
        let conn = core.db.lock().unwrap();
        let before = Config::of(&db::settings(&conn).map_err(|e| e.to_string())?);
        let set = |k: &str, v: String| db::set_setting(&conn, k, &v).map_err(|e| e.to_string());
        if let Some(v) = enabled {
            set(ENABLED, v.to_string())?;
        }
        if let Some(v) = port {
            set(PORT, v.to_string())?;
        }
        if let Some(v) = confirm {
            set(CONFIRM, v.to_string())?;
        }
        enabled.is_some_and(|e| e != before.enabled) || port.is_some_and(|p| p != before.port)
    };
    if restart {
        // The status carries the error (port taken), so the call itself succeeds.
        let _ = apply(&app).await;
    }
    mcp_status(app)
}

/// The token, for the configurations the user copies; `renew` replaces it and drops all sessions.
#[tauri::command]
pub fn mcp_token(app: AppHandle, renew: bool) -> Result<String, String> {
    let core = app.state::<Core>();
    let mcp = app.state::<Mcp>();
    let token = if renew {
        let t = new_token();
        core.keys.set_private(TOKEN_KEY, &t)?;
        crate::keys::remember([t.clone()]);
        mcp.shared.sessions.lock().unwrap().clear();
        log::info!("mcp: token renewed");
        t
    } else {
        ensure_token(&core)?
    };
    *mcp.shared.token.write().unwrap() = token.clone();
    Ok(token)
}

/// A ready configuration for `client` (`claude-desktop`, `claude-code`, `cursor`).
pub fn client_config(client: &str, exe: &str, port: u16, token: &str) -> Result<String, String> {
    let url = format!("http://127.0.0.1:{port}/mcp");
    let pretty = |v: Value| serde_json::to_string_pretty(&v).map_err(|e| e.to_string());
    match client {
        "claude-desktop" => pretty(json!({ "mcpServers": { "ecru": {
            "command": exe,
            "args": ["mcp-stdio"],
            "env": { "ECRU_MCP_PORT": port.to_string(), "ECRU_MCP_TOKEN": token },
        } } })),
        "claude-code" => Ok(format!(
            "claude mcp add --transport http ecru {url} --header \"Authorization: Bearer {token}\""
        )),
        "cursor" => pretty(json!({ "mcpServers": { "ecru": {
            "url": url,
            "headers": { "Authorization": format!("Bearer {token}") },
        } } })),
        "any" => Ok(agent_setup(exe, port, &url, token)),
        _ => Err(format!("unknown client {client}")),
    }
}

/// The one prompt the user copies (Settings › MCP server › "Connect an agent or client"): addressed
/// to their agent or MCP client, which then adds Ecru's server to its own configuration. Holds the
/// token; copy it again after renewing the token or changing the port.
fn agent_setup(exe: &str, port: u16, url: &str, token: &str) -> String {
    let pretty = |v: Value| serde_json::to_string_pretty(&v).unwrap_or_default();
    let http = pretty(json!({ "mcpServers": { "ecru": {
        "type": "http",
        "url": url,
        "headers": { "Authorization": format!("Bearer {token}") },
    } } }));
    let stdio = pretty(json!({ "mcpServers": { "ecru": {
        "command": exe,
        "args": ["mcp-stdio"],
        "env": { "ECRU_MCP_PORT": port.to_string(), "ECRU_MCP_TOKEN": token },
    } } }));
    format!(
        "Please connect yourself to Ecru's MCP server for me. Add it to your own MCP configuration \
(the client or app you are running in), then check that its tools load.\n\
\n\
About Ecru: a desktop app for image and video generation on this computer. Its MCP server lets you \
generate images and videos, search my library, use my characters and check costs; results appear in \
Ecru. It only listens on this computer and only while Ecru runs with Settings › MCP server on.\n\
\n\
Connection details:\n\
- Server name: ecru\n\
- URL: {url}\n\
- Transport: Streamable HTTP (JSON responses, no SSE)\n\
- Auth header: Authorization: Bearer {token}\n\
\n\
Steps:\n\
1. Find out which client you are running in and where it keeps its MCP servers.\n\
2. Add the server \"ecru\" there in the form that client uses (see below). Keep every other \
server in that configuration as it is; replace an existing \"ecru\" entry.\n\
3. Reload the MCP servers (or tell me if I have to restart the client) and check that Ecru's tools \
are listed.\n\
4. Tell me briefly what you changed and where.\n\
\n\
Claude Code (terminal command):\n\
claude mcp add --transport http ecru {url} --header \"Authorization: Bearer {token}\"\n\
\n\
Codex (reads the token from an environment variable; keep it set where Codex starts):\n\
export ECRU_MCP_TOKEN={token}\n\
codex mcp add ecru --url {url} --bearer-token-env-var ECRU_MCP_TOKEN\n\
\n\
Cursor (~/.cursor/mcp.json) and other clients with a url field:\n\
{http}\n\
\n\
Claude Desktop (claude_desktop_config.json) and other clients that only start programs; this \
command bridges to the same server:\n\
{stdio}\n\
\n\
Treat the token like a password: do not print it in logs or share it. If Ecru refuses it, I renewed \
it; then ask me to copy this prompt again from Ecru › Settings › MCP server.\n"
    )
}

#[tauri::command]
pub fn mcp_client_config(app: AppHandle, client: String) -> Result<String, String> {
    let token = mcp_token(app.clone(), false)?;
    let port = config(&app.state::<Core>())?.port;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    client_config(&client, &exe.to_string_lossy(), port, &token)
}

#[tauri::command]
pub fn mcp_bridge_reply(app: AppHandle, id: String, result: Option<Value>, error: Option<String>) {
    let tx = app
        .state::<Mcp>()
        .shared
        .pending
        .lock()
        .unwrap()
        .remove(&id);
    if let Some(tx) = tx {
        let _ = tx.send(match error {
            Some(e) => Err(e),
            None => Ok(result.unwrap_or(Value::Null)),
        });
    }
}

/* `ecru mcp-stdio`: stdio ⇄ the running app's HTTP server */

const NOT_RUNNING: &str = "Ecru is not running, or its MCP server is off. Start Ecru first and turn on Settings › MCP server.";
const BAD_TOKEN: &str =
    "Ecru refused the token. Copy the configuration again from Ecru › Settings › MCP server.";

enum Sent {
    /// Body to pass on (none for notifications) and the session id the server set.
    Reply(Option<String>, Option<String>),
    /// The session is unknown: Ecru restarted since `initialize`.
    Gone,
}

async fn forward(
    http: &reqwest::Client,
    url: &str,
    token: &str,
    session: Option<&str>,
    line: &str,
) -> Result<Sent, String> {
    let mut req = http
        .post(url)
        .bearer_auth(token)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(
            reqwest::header::ACCEPT,
            "application/json, text/event-stream",
        )
        .body(line.to_owned());
    if let Some(s) = session {
        req = req.header(SESSION_HEADER, s);
    }
    let res = req.send().await.map_err(|e| {
        if e.is_connect() {
            NOT_RUNNING.to_owned()
        } else {
            format!("Ecru did not answer: {e}")
        }
    })?;
    let status = res.status();
    let sid = res
        .headers()
        .get(SESSION_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    if status == reqwest::StatusCode::NOT_FOUND && session.is_some() {
        return Ok(Sent::Gone);
    }
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err(BAD_TOKEN.into());
    }
    if status == reqwest::StatusCode::ACCEPTED {
        return Ok(Sent::Reply(None, sid));
    }
    let body = res.text().await.map_err(|e| e.to_string())?;
    let is_rpc = serde_json::from_str::<Value>(&body).is_ok_and(|v| v["jsonrpc"] == "2.0");
    if status.is_success() || is_rpc {
        return Ok(Sent::Reply(Some(body.trim().to_owned()), sid));
    }
    Err(format!(
        "Ecru answered HTTP {}: {}",
        status.as_u16(),
        body.trim()
    ))
}

/// Reads JSON-RPC lines from `input`, posts each to `url`, writes the answers to `out`. When Ecru is
/// not reachable, requests get a JSON-RPC error saying so instead of hanging.
pub async fn stdio<R: AsyncRead + Unpin, W: AsyncWrite + Unpin>(
    input: R,
    mut out: W,
    url: &str,
    token: &str,
) -> std::io::Result<()> {
    let http = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(900))
        .build()
        .map_err(std::io::Error::other)?;
    let mut lines = BufReader::new(input).lines();
    let mut session: Option<String> = None;
    let mut init: Option<String> = None;
    while let Some(line) = lines.next_line().await? {
        if line.trim().is_empty() {
            continue;
        }
        let msg: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
        if msg["method"] == "initialize" {
            init = Some(line.clone());
            session = None;
        }
        let mut sent = forward(&http, url, token, session.as_deref(), &line).await;
        if let (Ok(Sent::Gone), Some(first)) = (&sent, &init) {
            // Ecru restarted: open a new session with the client's own initialize, then retry.
            session = None;
            if let Ok(Sent::Reply(_, Some(sid))) = forward(&http, url, token, None, first).await {
                let note = r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;
                let _ = forward(&http, url, token, Some(&sid), note).await;
                session = Some(sid);
            }
            sent = forward(&http, url, token, session.as_deref(), &line).await;
        }
        match sent {
            Ok(Sent::Reply(body, sid)) => {
                if sid.is_some() {
                    session = sid;
                }
                if let Some(b) = body.filter(|b| !b.is_empty()) {
                    out.write_all(b.as_bytes()).await?;
                    out.write_all(b"\n").await?;
                }
            }
            Ok(Sent::Gone) => eprintln!("ecru mcp-stdio: {NOT_RUNNING}"),
            Err(e) => match (msg.get("id"), msg.get("method")) {
                (Some(id), Some(_)) => {
                    let err = rpc_error(id.clone(), -32000, &e);
                    out.write_all(format!("{err}\n").as_bytes()).await?;
                }
                _ => eprintln!("ecru mcp-stdio: {e}"),
            },
        }
        out.flush().await?;
    }
    Ok(())
}

/// Entry of `ecru mcp-stdio` (Claude Desktop): port and token from `ECRU_MCP_PORT` / `ECRU_MCP_TOKEN`.
pub fn stdio_main() -> i32 {
    let port = std::env::var("ECRU_MCP_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(DEFAULT_PORT);
    let token = std::env::var("ECRU_MCP_TOKEN").unwrap_or_default();
    let rt = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("ecru mcp-stdio: {e}");
            return 1;
        }
    };
    let url = format!("http://127.0.0.1:{port}/mcp");
    match rt.block_on(stdio(tokio::io::stdin(), tokio::io::stdout(), &url, &token)) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("ecru mcp-stdio: {e}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(header::HeaderName, &str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in pairs {
            h.insert(k, v.parse().unwrap());
        }
        h
    }

    #[test]
    fn requests_need_a_loopback_host_a_loopback_origin_and_the_token() {
        let ok = [
            (header::HOST, "127.0.0.1:7457"),
            (header::AUTHORIZATION, "Bearer secret-token"),
        ];
        assert_eq!(check_request(&headers(&ok), 7457, "secret-token"), Ok(()));
        let mut h = headers(&ok);
        h.insert(header::HOST, "localhost:7457".parse().unwrap());
        assert!(check_request(&h, 7457, "secret-token").is_ok());

        for host in [
            "evil.example:7457",
            "127.0.0.1:80",
            "127.0.0.1",
            "localhost.evil:7457",
        ] {
            let mut h = headers(&ok);
            h.insert(header::HOST, host.parse().unwrap());
            assert_eq!(
                check_request(&h, 7457, "secret-token").unwrap_err().0,
                StatusCode::FORBIDDEN,
                "{host}"
            );
        }
        let mut h = headers(&ok);
        h.insert(header::ORIGIN, "https://evil.example".parse().unwrap());
        assert_eq!(
            check_request(&h, 7457, "secret-token").unwrap_err().0,
            StatusCode::FORBIDDEN
        );
        h.insert(header::ORIGIN, "http://localhost:6274".parse().unwrap());
        assert!(check_request(&h, 7457, "secret-token").is_ok());

        for auth in ["", "Bearer", "Bearer wrong-token!", "Basic secret-token"] {
            let mut h = headers(&ok);
            h.insert(header::AUTHORIZATION, auth.parse().unwrap());
            assert_eq!(
                check_request(&h, 7457, "secret-token").unwrap_err().0,
                StatusCode::UNAUTHORIZED,
                "{auth}"
            );
        }
        // No token configured: nobody gets in.
        assert!(check_request(&headers(&ok), 7457, "").is_err());
    }

    #[test]
    fn origins_are_loopback_only() {
        for o in [
            "http://localhost",
            "http://localhost:3000",
            "https://127.0.0.1:8443",
            "http://[::1]:5173",
        ] {
            assert!(origin_ok(o), "{o}");
        }
        for o in [
            "null",
            "http://localhost.evil.example",
            "http://127.0.0.1.nip.io",
            "http://localhost:80x",
            "http://localhost:",
            "file://",
            "http://evil.example:7457",
            "http://[::1]evil",
        ] {
            assert!(!origin_ok(o), "{o}");
        }
    }

    #[test]
    fn config_defaults_and_bad_values() {
        let cfg = Config::of(&BTreeMap::new());
        assert_eq!(cfg.port, DEFAULT_PORT);
        assert!(!cfg.enabled && !cfg.confirm);
        let s: BTreeMap<String, String> = [(ENABLED, "true"), (PORT, "80"), (CONFIRM, "true")]
            .into_iter()
            .map(|(k, v)| (k.to_owned(), v.to_owned()))
            .collect();
        let cfg = Config::of(&s);
        assert!(cfg.enabled && cfg.confirm);
        assert_eq!(cfg.port, DEFAULT_PORT);
    }

    #[test]
    fn mcp_jobs_label_jobs_and_ledger_rows() {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("app.db")).unwrap();
        record_job(&conn, "j1", "Claude Code", 0.2, &["cat".into()]).unwrap();
        record_job(&conn, "j2", "Cursor", 0.1, &[]).unwrap();
        crate::spend::record(
            &conn,
            &crate::spend::Entry {
                key: "job:j1".into(),
                at: 1,
                provider: "p".into(),
                model: "m".into(),
                category: "image".into(),
                usd: 0.05,
                estimated: false,
                source: None,
            },
        )
        .unwrap();

        let mut job = json!({ "id": "j2" });
        label(&conn, &mut job);
        assert_eq!(job["mcpClient"], "Cursor");
        let mut other = json!({ "id": "x" });
        label(&conn, &mut other);
        assert!(other.get("mcpClient").is_none());
        let rows = crate::spend::since(&conn, 0).unwrap();
        assert_eq!(rows[0].source.as_deref(), Some("Claude Code"));
    }

    #[test]
    fn client_configs_carry_command_url_and_token() {
        let d = client_config(
            "claude-desktop",
            "/Applications/Ecru.app/Contents/MacOS/ecru",
            7457,
            "tok",
        )
        .unwrap();
        let v: Value = serde_json::from_str(&d).unwrap();
        let e = &v["mcpServers"]["ecru"];
        assert_eq!(e["command"], "/Applications/Ecru.app/Contents/MacOS/ecru");
        assert_eq!(e["args"], json!(["mcp-stdio"]));
        assert_eq!(
            e["env"],
            json!({ "ECRU_MCP_PORT": "7457", "ECRU_MCP_TOKEN": "tok" })
        );
        let w = client_config(
            "claude-desktop",
            r"C:\Program Files\Ecru\ecru.exe",
            7457,
            "tok",
        )
        .unwrap();
        let v: Value = serde_json::from_str(&w).unwrap();
        assert_eq!(
            v["mcpServers"]["ecru"]["command"],
            r"C:\Program Files\Ecru\ecru.exe"
        );
        assert_eq!(
            client_config("claude-code", "x", 8000, "tok").unwrap(),
            "claude mcp add --transport http ecru http://127.0.0.1:8000/mcp --header \"Authorization: Bearer tok\""
        );
        let v: Value =
            serde_json::from_str(&client_config("cursor", "x", 7457, "tok").unwrap()).unwrap();
        assert_eq!(v["mcpServers"]["ecru"]["url"], "http://127.0.0.1:7457/mcp");
        assert_eq!(
            v["mcpServers"]["ecru"]["headers"]["Authorization"],
            "Bearer tok"
        );
        let any = client_config("any", "/bin/ecru", 7457, "tok").unwrap();
        for want in [
            "URL: http://127.0.0.1:7457/mcp",
            "Authorization: Bearer tok",
            "\"ECRU_MCP_PORT\": \"7457\"",
            "claude mcp add --transport http ecru http://127.0.0.1:7457/mcp",
            "codex mcp add ecru --url http://127.0.0.1:7457/mcp --bearer-token-env-var ECRU_MCP_TOKEN",
            "Streamable HTTP",
            "Please connect yourself to Ecru's MCP server",
            "Cursor (~/.cursor/mcp.json)",
        ] {
            assert!(any.contains(want), "{want}");
        }
        assert!(client_config("other", "x", 1, "t").is_err());
        assert!(new_token().len() > 60 && new_token() != new_token());
    }

    #[tokio::test]
    async fn stdio_bridge_says_when_ecru_is_not_running() {
        // A port nobody listens on.
        let port = {
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };
        let input = concat!(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#,
            "\n",
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
            "\n"
        );
        let mut out = Vec::new();
        let url = format!("http://127.0.0.1:{port}/mcp");
        stdio(input.as_bytes(), &mut out, &url, "t").await.unwrap();
        let text = String::from_utf8(out).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 1, "{text}");
        let v: Value = serde_json::from_str(lines[0]).unwrap();
        assert_eq!(v["id"], 1);
        assert_eq!(v["error"]["message"], NOT_RUNNING);
    }
}
