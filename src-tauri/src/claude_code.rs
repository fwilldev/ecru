//! Prompt AI through the user's own Claude Code CLI (`api: claude-code`). Ecru never touches
//! credentials: it runs the unmodified `claude` binary, signed in by the user (`claude auth login`),
//! as a request-scoped text client: one `claude -p` process per request, no tools, one turn.
//! As the chat LLM (`chat_args`) it gets exactly Ecru's chat tools over a chat-scoped MCP server and
//! runs its own tool loop within that one process.
//! Same approach as Hermes' claude-subscription-directsdk plugin (MIT), without its relay.

use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};

use serde::Serialize;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::Notify,
};

use crate::{
    Core,
    llm::{ChatRequest, Content, LlmEvent, Part},
};

pub const ENABLED_SETTING: &str = "claudeCode.enabled";
pub const PATH_SETTING: &str = "claudeCode.path";
const STATUS_TIMEOUT: Duration = Duration::from_secs(15);
const TOTAL_TIMEOUT: Duration = Duration::from_secs(300);
const IDLE_TIMEOUT: Duration = Duration::from_secs(90);

/// Inherited credentials and backend switches that would bill an API account or reroute the CLI:
/// no child gets them (the CLI then uses its own subscription login).
const SCRUBBED: [&str; 8] = [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_FOUNDRY_API_KEY",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "CLAUDE_CODE_OAUTH_TOKEN",
];

pub fn enabled(settings: &BTreeMap<String, String>) -> bool {
    settings.get(ENABLED_SETTING).is_some_and(|v| v == "1")
}

/// Install directories probed after PATH: a GUI launch inherits a bare PATH.
fn probe_dirs(home: Option<&Path>) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = home
        .map(|h| {
            [
                ".local/bin",
                ".claude/local",
                ".npm-global/bin",
                ".bun/bin",
                ".volta/bin",
                "bin",
            ]
            .iter()
            .map(|d| h.join(d))
            .collect()
        })
        .unwrap_or_default();
    if cfg!(not(windows)) {
        v.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    }
    v
}

fn is_executable(p: &Path) -> bool {
    let Ok(m) = std::fs::metadata(p) else {
        return false;
    };
    #[cfg(unix)]
    {
        std::os::unix::fs::PermissionsExt::mode(&m.permissions()) & 0o111 != 0 && m.is_file()
    }
    #[cfg(not(unix))]
    {
        m.is_file()
    }
}

/// The configured path when set (never second-guessed), else PATH, then the usual install dirs.
pub fn locate(
    custom: Option<&str>,
    path_var: Option<&str>,
    home: Option<&Path>,
) -> Option<PathBuf> {
    if let Some(c) = custom.map(str::trim).filter(|c| !c.is_empty()) {
        return is_executable(Path::new(c)).then(|| PathBuf::from(c));
    }
    let names: &[&str] = if cfg!(windows) {
        &["claude.exe", "claude.cmd"]
    } else {
        &["claude"]
    };
    let on_path = path_var
        .map(|p| std::env::split_paths(p).collect::<Vec<_>>())
        .unwrap_or_default();
    on_path
        .into_iter()
        .chain(probe_dirs(home))
        .find_map(|d| names.iter().map(|n| d.join(n)).find(|c| is_executable(c)))
}

fn locate_here(settings: &BTreeMap<String, String>) -> Option<PathBuf> {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from);
    locate(
        settings.get(PATH_SETTING).map(String::as_str),
        std::env::var("PATH").ok().as_deref(),
        home.as_deref(),
    )
}

/// The child environment: parent env without credentials or other providers' keys, plus the login
/// identity (`USER`/`LOGNAME`: without them a logged-in CLI can report "logged out") and quiet flags.
fn child_env(extra_scrub: &[String]) -> HashMap<String, String> {
    let mut env: HashMap<String, String> = std::env::vars().collect();
    for k in SCRUBBED
        .iter()
        .map(|s| s.to_string())
        .chain(extra_scrub.iter().cloned())
    {
        env.remove(&k);
    }
    let user = env
        .get("USER")
        .or_else(|| env.get("USERNAME"))
        .cloned()
        .or_else(|| {
            std::env::var("HOME").ok().and_then(|h| {
                Path::new(&h)
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
            })
        });
    if let Some(u) = user {
        env.entry("USER".into()).or_insert_with(|| u.clone());
        env.entry("LOGNAME".into()).or_insert(u);
    }
    for (k, v) in [
        ("DISABLE_AUTOUPDATER", "1"),
        ("DISABLE_FEEDBACK_COMMAND", "1"),
        ("CLAUDE_CODE_DISABLE_AUTO_MEMORY", "1"),
        ("CLAUDE_CODE_DISABLE_CLAUDE_MDS", "1"),
        ("CLAUDE_CODE_MAX_RETRIES", "0"),
    ] {
        env.insert(k.into(), v.into());
    }
    env
}

fn command(program: &Path, args: &[String], scrub: &[String], cwd: &Path) -> Command {
    let mut c = Command::new(program);
    c.args(args)
        .env_clear()
        .envs(child_env(scrub))
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // Own process group (Windows: process group + taskkill /T): cancel kills node and its children.
    #[cfg(unix)]
    c.process_group(0);
    #[cfg(windows)]
    c.creation_flags(crate::sidecar::CREATE_NO_WINDOW | 0x0000_0200);
    c
}

/// Kills the whole process tree of a child started by `command`.
fn kill_tree(pid: Option<u32>) {
    let Some(pid) = pid else { return };
    #[cfg(unix)]
    // SAFETY: killpg on the group id of a child we spawned with `process_group(0)`; the unreaped
    // leader still holds the pid, so the group id cannot belong to anything else.
    unsafe {
        libc::killpg(pid as i32, libc::SIGKILL);
    }
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub enabled: bool,
    pub installed: bool,
    pub path: Option<String>,
    pub logged_in: bool,
    /// Plan name from `claude auth status` (e.g. `pro`, `max`, `team`).
    pub plan: Option<String>,
}

/// `claude auth status` (JSON): install and login state without any request to the model.
pub async fn status_of(program: Option<PathBuf>, enabled: bool, scrub: &[String]) -> Status {
    let mut s = Status {
        enabled,
        installed: program.is_some(),
        path: program.as_ref().map(|p| p.to_string_lossy().into_owned()),
        logged_in: false,
        plan: None,
    };
    let Some(program) = program else { return s };
    let cwd = std::env::temp_dir();
    let mut cmd = command(&program, &["auth".into(), "status".into()], scrub, &cwd);
    cmd.stdin(Stdio::null());
    let out = tokio::time::timeout(STATUS_TIMEOUT, cmd.output()).await;
    if let Ok(Ok(out)) = out
        && let Ok(v) = serde_json::from_slice::<Value>(&out.stdout)
    {
        s.logged_in = v["loggedIn"] == true;
        s.plan = v["subscriptionType"]
            .as_str()
            .filter(|p| !p.is_empty())
            .map(str::to_owned);
    }
    s
}

#[tauri::command]
pub async fn claude_code_status(app: tauri::AppHandle) -> Result<Status, String> {
    use tauri::Manager;
    let core = app.state::<Core>();
    let settings = crate::db::settings(&core.db.lock().unwrap()).map_err(|e| e.to_string())?;
    Ok(status_of(
        locate_here(&settings),
        enabled(&settings),
        &core.keys.names(),
    )
    .await)
}

/// Argument list of one request. The system prompt goes through `--system-prompt`; tools, MCP,
/// slash commands, settings and session files are all off; one turn.
pub fn args(model: &str, system: &str) -> Vec<String> {
    let mut a: Vec<String> = [
        "-p",
        "--model",
        model,
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--tools",
        "",
        "--setting-sources",
        "",
        "--strict-mcp-config",
        "--mcp-config",
        r#"{"mcpServers":{}}"#,
        "--disable-slash-commands",
        "--max-turns",
        "1",
        "--permission-mode",
        "dontAsk",
        "--no-session-persistence",
    ]
    .map(str::to_owned)
    .to_vec();
    if !system.trim().is_empty() {
        a.extend(["--system-prompt".to_owned(), system.to_owned()]);
    }
    a
}

/// The error text of a chat answer that used up its `--max-turns`.
pub const MAX_TURNS: &str = "max turns reached";

/// Default model alias of the chat.
pub const CHAT_MODEL: &str = "sonnet";
/// The MCP server name the CLI sees; its tools are `mcp__ecru__<tool>`.
pub const CHAT_SERVER: &str = "ecru";

/// Arguments of one chat answer: no built-in tools, no settings, only the MCP config in `mcp_config`
/// (strict), every `mcp__ecru__*` tool allowed without asking, `max_turns` agent turns, and the
/// chat's thinking as `--effort` (none: the CLI's default).
pub fn chat_args(
    model: &str,
    system: &str,
    mcp_config: &Path,
    max_turns: u32,
    effort: Option<&str>,
) -> Vec<String> {
    let mut a: Vec<String> = [
        "-p",
        "--model",
        model,
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--tools",
        "",
        "--setting-sources",
        "",
        "--strict-mcp-config",
        "--mcp-config",
    ]
    .map(str::to_owned)
    .to_vec();
    a.push(mcp_config.to_string_lossy().into_owned());
    a.extend(
        [
            "--allowedTools",
            &format!("mcp__{CHAT_SERVER}__*"),
            "--disable-slash-commands",
            "--max-turns",
            &max_turns.to_string(),
            "--permission-mode",
            "dontAsk",
            "--no-session-persistence",
        ]
        .map(|s| s.to_owned()),
    );
    if let Some(e) = effort {
        a.extend(["--effort".to_owned(), e.to_owned()]);
    }
    if !system.trim().is_empty() {
        a.extend(["--system-prompt".to_owned(), system.to_owned()]);
    }
    a
}

/// The `--mcp-config` file content: Ecru's chat-scoped server with its short-lived token.
pub fn chat_mcp_config(port: u16, token: &str) -> Value {
    json!({ "mcpServers": { CHAT_SERVER: {
        "type": "http",
        "url": format!("http://127.0.0.1:{port}/mcp"),
        "headers": { "Authorization": format!("Bearer {token}") },
    } } })
}

/// The user frame of a chat answer: the text (history included) and images as base64 blocks.
pub fn chat_frame(text: &str, images: &[String]) -> Result<Value, String> {
    let mut blocks = vec![json!({ "type": "text", "text": text })];
    for url in images {
        let (media, data) = url
            .strip_prefix("data:")
            .and_then(|r| r.split_once(";base64,"))
            .ok_or("images must be base64 data")?;
        blocks.push(json!({ "type": "image", "source": { "type": "base64", "media_type": media, "data": data } }));
    }
    Ok(json!({ "type": "user", "message": { "role": "user", "content": blocks } }))
}

/// Runs one chat answer with tools. The token sits in a file only this user can read, in a
/// directory removed afterwards (not on the command line, where other processes could see it).
#[allow(clippy::too_many_arguments)]
pub async fn run_chat(
    core: &Core,
    settings: &BTreeMap<String, String>,
    model: &str,
    system: &str,
    frame: &Value,
    mcp: (u16, &str),
    max_turns: u32,
    effort: Option<&str>,
    cancel: Arc<Notify>,
    emit: &mut (dyn FnMut(LlmEvent) + Send),
) -> Result<(), String> {
    if !enabled(settings) {
        return Err("Claude Code (local) is off: enable it under Settings › Prompt AI".into());
    }
    let program = locate_here(settings).ok_or(
        "Claude Code is not installed: install it, or set its path under Settings › Local",
    )?;
    let dir = std::env::temp_dir().join(format!("ecru-claude-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let config = dir.join("mcp.json");
    let r = async {
        write_private(&config, &chat_mcp_config(mcp.0, mcp.1).to_string())?;
        stream(
            &program,
            &chat_args(model, system, &config, max_turns, effort),
            frame,
            &core.keys.names(),
            &dir,
            cancel,
            emit,
        )
        .await
    }
    .await;
    let _ = std::fs::remove_dir_all(&dir);
    r
}

fn write_private(path: &Path, text: &str) -> Result<(), String> {
    use std::io::Write;
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
    let mut f = o.open(path).map_err(|e| e.to_string())?;
    f.write_all(text.as_bytes()).map_err(|e| e.to_string())
}

/// System text and the single user frame (stream-json input; images as base64 blocks).
pub fn frame(
    req: &ChatRequest,
    images: &HashMap<String, String>,
    adult_rule: &str,
) -> Result<(String, Value), String> {
    let mut system: Vec<String> = Vec::new();
    if req.task.as_deref() == Some("character") {
        system.push(adult_rule.to_owned());
    }
    let mut blocks: Vec<Value> = Vec::new();
    let mut turns = 0;
    for m in &req.messages {
        let parts: Vec<Value> = match &m.content {
            Content::Text(t) => vec![json!({ "type": "text", "text": t })],
            Content::Parts(ps) => ps
                .iter()
                .map(|p| match p {
                    Part::Text { text } => Ok(json!({ "type": "text", "text": text })),
                    Part::Image { asset_id } => {
                        let url = images.get(asset_id).ok_or_else(|| format!("image {asset_id} is not loaded"))?;
                        let (media, data) = url
                            .strip_prefix("data:")
                            .and_then(|r| r.split_once(";base64,"))
                            .ok_or("images must be base64 data")?;
                        Ok(json!({ "type": "image", "source": { "type": "base64", "media_type": media, "data": data } }))
                    }
                })
                .collect::<Result<_, String>>()?,
        };
        match m.role.as_str() {
            "system" => system.extend(
                parts
                    .iter()
                    .filter_map(|p| p["text"].as_str().map(Into::into)),
            ),
            "user" | "assistant" => {
                turns += 1;
                if m.role == "assistant" {
                    blocks.push(json!({ "type": "text", "text": "[Earlier answer]" }));
                }
                blocks.extend(parts);
            }
            r => return Err(format!("unknown message role `{r}`")),
        }
    }
    if turns == 0 {
        return Err("nothing to send".into());
    }
    let frame = json!({ "type": "user", "message": { "role": "user", "content": blocks } });
    Ok((system.join("\n\n"), frame))
}

/// What one stdout line of stream-json output means for the request.
#[derive(Debug, PartialEq)]
pub enum Line {
    Text(String),
    /// A `thinking_delta` of an extended-thinking block.
    Thinking(String),
    /// A new model turn begins (after tool calls): its text starts a new paragraph.
    TurnStart,
    /// The final `result` event: its text (used only when no delta came) or the error.
    Result(Result<String, String>),
    /// An assistant error (`authentication_failed`, …) with the CLI's text.
    Failed(Option<String>, String),
    Ignore,
}

pub fn parse_line(line: &str) -> Line {
    let Ok(v) = serde_json::from_str::<Value>(line) else {
        return Line::Ignore;
    };
    match v["type"].as_str().unwrap_or_default() {
        "stream_event" if v.pointer("/event/delta/type") == Some(&json!("text_delta")) => {
            Line::Text(
                v.pointer("/event/delta/text")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
            )
        }
        "stream_event" if v.pointer("/event/delta/type") == Some(&json!("thinking_delta")) => {
            Line::Thinking(
                v.pointer("/event/delta/thinking")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned(),
            )
        }
        "stream_event" if v.pointer("/event/type") == Some(&json!("message_start")) => {
            Line::TurnStart
        }
        "assistant" if v["error"].is_string() || v.pointer("/message/error").is_some() => {
            let text = v
                .pointer("/message/content")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|b| b["text"].as_str())
                .collect::<Vec<_>>()
                .join(" ");
            let code = v["error"]
                .as_str()
                .or(v.pointer("/message/error").and_then(Value::as_str));
            Line::Failed(code.map(str::to_owned), text)
        }
        "result" if v["subtype"] == "error_max_turns" => Line::Result(Err(MAX_TURNS.to_owned())),
        "result" => {
            let text = v["result"].as_str().unwrap_or_default().to_owned();
            if v["is_error"] == true || v["subtype"].as_str().is_some_and(|s| s != "success") {
                Line::Result(Err(text))
            } else {
                Line::Result(Ok(text))
            }
        }
        _ => Line::Ignore,
    }
}

/// Maps the CLI's failures to what the user can act on.
pub fn user_error(code: Option<&str>, text: &str, stderr: &str) -> String {
    let all = format!("{} {text} {stderr}", code.unwrap_or_default()).to_lowercase();
    if all.contains("authentication")
        || all.contains("not logged in")
        || all.contains("/login")
        || all.contains("log in")
    {
        "Claude Code is not signed in: run `claude auth login` in a terminal, then try again"
            .to_owned()
    } else if all.contains("model")
        && (all.contains("not found")
            || all.contains("404")
            || all.contains("invalid")
            || all.contains("unsupported")
            || all.contains("issue with the selected"))
    {
        "Claude Code does not know this model: run `claude update`, or pick another model"
            .to_owned()
    } else if all.contains("rate limit")
        || all.contains("usage limit")
        || all.contains("limit reached")
        || all.contains("429")
    {
        "your Claude plan limit is reached; try again later".to_owned()
    } else {
        let detail: String = [text, stderr]
            .iter()
            .find(|s| !s.trim().is_empty())
            .map(|s| s.trim().chars().take(300).collect())
            .unwrap_or_default();
        format!(
            "Claude Code failed{}",
            if detail.is_empty() {
                String::new()
            } else {
                format!(": {detail}")
            }
        )
    }
}

/// Runs one request. Always ends with a `Done` event or returns the error message.
pub async fn run(
    core: &Core,
    settings: &BTreeMap<String, String>,
    req: &ChatRequest,
    images: &HashMap<String, String>,
    cancel: Arc<Notify>,
    emit: &mut (dyn FnMut(LlmEvent) + Send),
) -> Result<(), String> {
    if !enabled(settings) {
        return Err("Claude Code (local) is off: enable it under Settings › Prompt AI".into());
    }
    let program = locate_here(settings).ok_or(
        "Claude Code is not installed: install it, or set its path under Settings › Local",
    )?;
    let (system, frame) = frame(req, images, crate::llm::ADULT_RULE)?;
    let dir = std::env::temp_dir().join(format!("ecru-claude-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let r = stream(
        &program,
        &args(&req.model, &system),
        &frame,
        &core.keys.names(),
        &dir,
        cancel,
        emit,
    )
    .await;
    let _ = std::fs::remove_dir_all(&dir);
    r
}

/// Spawns `program args`, writes the user frame, streams deltas. The child (and its group) is
/// killed on cancel, timeout or error.
pub async fn stream(
    program: &Path,
    args: &[String],
    frame: &Value,
    scrub: &[String],
    cwd: &Path,
    cancel: Arc<Notify>,
    emit: &mut (dyn FnMut(LlmEvent) + Send),
) -> Result<(), String> {
    let mut child = command(program, args, scrub, cwd)
        .spawn()
        .map_err(|e| format!("cannot start Claude Code: {e}"))?;
    let pid = child.id();
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let mut stderr = child.stderr.take().ok_or("no stderr")?;
    let err_task = tokio::spawn(async move {
        use tokio::io::AsyncReadExt;
        let mut b = Vec::new();
        let _ = (&mut stderr).take(8192).read_to_end(&mut b).await;
        String::from_utf8_lossy(&b).into_owned()
    });
    let line = format!("{frame}\n");
    let write = async move {
        let _ = stdin.write_all(line.as_bytes()).await;
        let _ = stdin.shutdown().await;
    };
    tokio::spawn(write);

    let mut lines = BufReader::new(stdout).lines();
    let started = tokio::time::Instant::now();
    let mut got_text = false;
    let mut new_turn = false;
    let mut failed: Option<(Option<String>, String)> = None;
    let outcome: Result<(), String> = loop {
        if started.elapsed() > TOTAL_TIMEOUT {
            break Err(format!(
                "Claude Code ran longer than {} s",
                TOTAL_TIMEOUT.as_secs()
            ));
        }
        let next = tokio::time::timeout(IDLE_TIMEOUT, lines.next_line());
        let l = tokio::select! {
            _ = cancel.notified() => {
                kill_tree(pid);
                let _ = child.wait().await;
                emit(LlmEvent::Done { finish_reason: None, cancelled: true });
                return Ok(());
            }
            l = next => match l {
                Err(_) => break Err(format!("Claude Code was silent for {} s", IDLE_TIMEOUT.as_secs())),
                Ok(Err(e)) => break Err(e.to_string()),
                Ok(Ok(l)) => l,
            },
        };
        let Some(l) = l else {
            // stdout closed without a result event.
            break match failed.take() {
                Some((c, t)) => Err(user_error(c.as_deref(), &t, "")),
                None => Err(String::new()),
            };
        };
        match parse_line(&l) {
            Line::Text(t) if !t.is_empty() => {
                if std::mem::take(&mut new_turn) {
                    emit(LlmEvent::Delta {
                        text: "\n\n".into(),
                    });
                }
                got_text = true;
                emit(LlmEvent::Delta { text: t });
            }
            Line::Thinking(t) if !t.is_empty() => emit(LlmEvent::Reasoning { text: t }),
            Line::TurnStart => new_turn = got_text,
            Line::Failed(c, t) => failed = Some((c, t)),
            Line::Result(Ok(text)) if failed.is_none() => {
                if !got_text && !text.is_empty() {
                    emit(LlmEvent::Delta { text });
                }
                emit(LlmEvent::Done {
                    finish_reason: Some("stop".into()),
                    cancelled: false,
                });
                break Ok(());
            }
            Line::Result(r) => {
                let text = r.err().unwrap_or_default();
                let (c, t) = failed.take().unwrap_or((None, text));
                break Err(user_error(c.as_deref(), &t, ""));
            }
            _ => {}
        }
    };
    kill_tree(pid);
    let _ = child.wait().await;
    match outcome {
        Err(e) if e.is_empty() => {
            let se = err_task.await.unwrap_or_default();
            Err(user_error(None, "", &se))
        }
        Err(e) if e.starts_with("Claude Code failed") => {
            let se = err_task.await.unwrap_or_default();
            Err(if se.trim().is_empty() {
                e
            } else {
                user_error(None, &e, &se)
            })
        }
        r => r,
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn fake(dir: &Path, name: &str, script: &str) -> PathBuf {
        let p = dir.join(name);
        std::fs::write(&p, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        p
    }

    const OK: &str = r#"cat > "$ECRU_TEST_DIR/stdin.json"
printf '%s\n' "$@" > "$ECRU_TEST_DIR/args.txt"
env > "$ECRU_TEST_DIR/env.txt"
echo '{"type":"system","subtype":"init"}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"A quiet "}}}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"harbour"}}}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"A quiet harbour"}'"#;

    fn user(text: &str) -> Value {
        json!({ "type": "user", "message": { "role": "user", "content": [{ "type": "text", "text": text }] } })
    }

    async fn collect(
        program: &Path,
        scrub: &[String],
        cwd: &Path,
        cancel: Arc<Notify>,
    ) -> (Vec<LlmEvent>, Result<(), String>) {
        let mut events = Vec::new();
        let r = stream(
            program,
            &args("haiku", "Be brief."),
            &user("hi"),
            scrub,
            cwd,
            cancel,
            &mut |e| events.push(e),
        )
        .await;
        (events, r)
    }

    #[tokio::test]
    async fn streams_deltas_with_no_tools_and_a_scrubbed_env() {
        let dir = tempfile::tempdir().unwrap();
        let program = fake(dir.path(), "claude", OK);
        // SAFETY: tests in this module set only variables no other test reads.
        unsafe {
            std::env::set_var("ECRU_TEST_DIR", dir.path());
            std::env::set_var("ANTHROPIC_API_KEY", "sk-ant-secret");
            std::env::set_var("OPENROUTER_API_KEY", "sk-or-secret");
        }
        let (events, r) = collect(
            &program,
            &["OPENROUTER_API_KEY".into()],
            dir.path(),
            Arc::new(Notify::new()),
        )
        .await;
        r.unwrap();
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
        let argv = std::fs::read_to_string(dir.path().join("args.txt")).unwrap();
        for want in [
            "-p",
            "haiku",
            "--tools",
            "--no-session-persistence",
            "--max-turns",
            "--system-prompt",
            "Be brief.",
        ] {
            assert!(argv.lines().any(|l| l == want), "{want} in {argv}");
        }
        let env = std::fs::read_to_string(dir.path().join("env.txt")).unwrap();
        assert!(
            !env.contains("sk-ant-secret") && !env.contains("sk-or-secret"),
            "credentials reached the child"
        );
        assert!(env.contains("USER=") && env.contains("LOGNAME="));
        let sent: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.path().join("stdin.json")).unwrap())
                .unwrap();
        assert_eq!(sent["message"]["content"][0]["text"], "hi");
    }

    #[tokio::test]
    async fn logged_out_and_unknown_model_get_actionable_messages() {
        let dir = tempfile::tempdir().unwrap();
        let out = fake(
            dir.path(),
            "out",
            r#"cat >/dev/null
echo '{"type":"assistant","error":"authentication_failed","message":{"content":[{"type":"text","text":"Not logged in · Please run /login"}]}}'
echo '{"type":"result","subtype":"success","is_error":true,"result":"Not logged in · Please run /login"}'"#,
        );
        let (_, r) = collect(&out, &[], dir.path(), Arc::new(Notify::new())).await;
        assert!(r.unwrap_err().contains("claude auth login"));
        let model = fake(
            dir.path(),
            "model",
            r#"cat >/dev/null
echo '{"type":"result","subtype":"success","is_error":true,"result":"There may be an issue with the selected model (claude-nope). It may not exist."}'"#,
        );
        let (_, r) = collect(&model, &[], dir.path(), Arc::new(Notify::new())).await;
        assert!(r.unwrap_err().contains("claude update"));
        let silent = fake(
            dir.path(),
            "silent",
            "cat >/dev/null\necho boom >&2\nexit 3",
        );
        let (_, r) = collect(&silent, &[], dir.path(), Arc::new(Notify::new())).await;
        assert!(r.unwrap_err().contains("boom"));
    }

    #[tokio::test]
    async fn cancel_kills_the_whole_process_tree() {
        let dir = tempfile::tempdir().unwrap();
        let pidfile = dir.path().join("child.pid");
        let program = fake(
            dir.path(),
            "claude",
            &format!(
                "cat >/dev/null\nsleep 300 &\necho $! > {}\nwait",
                pidfile.display()
            ),
        );
        let cancel = Arc::new(Notify::new());
        let c2 = cancel.clone();
        let pf = pidfile.clone();
        tokio::spawn(async move {
            for _ in 0..100 {
                if pf.exists() && std::fs::read_to_string(&pf).is_ok_and(|s| !s.trim().is_empty()) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            c2.notify_one();
        });
        let started = std::time::Instant::now();
        let (events, r) = collect(&program, &[], dir.path(), cancel).await;
        r.unwrap();
        assert!(started.elapsed() < Duration::from_secs(10));
        assert_eq!(
            events.last(),
            Some(&LlmEvent::Done {
                finish_reason: None,
                cancelled: true
            })
        );
        let pid: i32 = std::fs::read_to_string(&pidfile)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        // SAFETY: signal 0 only probes for existence.
        assert_ne!(
            unsafe { libc::kill(pid, 0) },
            0,
            "the grandchild survived the cancel"
        );
    }

    #[tokio::test]
    async fn status_reads_auth_status_json() {
        let dir = tempfile::tempdir().unwrap();
        let program = fake(
            dir.path(),
            "claude",
            r#"echo '{"loggedIn":true,"subscriptionType":"pro","email":"x"}'"#,
        );
        let s = status_of(Some(program.clone()), true, &[]).await;
        assert_eq!(
            (s.installed, s.logged_in, s.plan.as_deref()),
            (true, true, Some("pro"))
        );
        assert!(!serde_json::to_string(&s).unwrap().contains("email"));
        let none = status_of(None, false, &[]).await;
        assert!(!none.installed && !none.logged_in);
    }

    #[test]
    fn locates_the_binary_and_builds_frames() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        std::fs::create_dir_all(home.join(".local/bin")).unwrap();
        assert_eq!(
            locate(None, Some(""), Some(&home)),
            None.or(locate(None, Some(""), Some(&home)).filter(|p| !p.starts_with(&home)))
        );
        let bin = fake(&home.join(".local/bin"), "claude", "true");
        assert_eq!(locate(None, Some(""), Some(&home)), Some(bin.clone()));
        assert_eq!(locate(Some(bin.to_str().unwrap()), None, None), Some(bin));
        assert_eq!(locate(Some("/nonexistent/claude"), None, Some(&home)), None);

        let req: ChatRequest = serde_json::from_value(json!({
            "id": "r", "providerId": "claude-code", "model": "haiku", "task": "character",
            "messages": [
                { "role": "system", "content": "Describe." },
                { "role": "user", "content": [{ "type": "text", "text": "this" }, { "type": "image", "assetId": "a1" }] }
            ]
        }))
        .unwrap();
        assert!(frame(&req, &HashMap::new(), "RULE").is_err());
        let imgs = HashMap::from([("a1".to_owned(), "data:image/jpeg;base64,AA".to_owned())]);
        let (system, f) = frame(&req, &imgs, "RULE").unwrap();
        assert_eq!(system, "RULE\n\nDescribe.");
        assert_eq!(
            f["message"]["content"][1]["source"],
            json!({ "type": "base64", "media_type": "image/jpeg", "data": "AA" })
        );
    }

    #[test]
    fn thinking_deltas_are_their_own_line() {
        let l = r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Hmm."}}}"#;
        assert!(matches!(parse_line(l), Line::Thinking(t) if t == "Hmm."));
        let l = r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"x"}}}"#;
        assert!(matches!(parse_line(l), Line::Ignore));
    }

    #[test]
    fn chat_args_give_exactly_the_ecru_tools() {
        let a = chat_args("sonnet", "Plan.", Path::new("/tmp/x/mcp.json"), 9, None);
        let at = |flag: &str| a.iter().position(|x| x == flag).expect(flag);
        assert_eq!(a[at("--tools") + 1], "");
        assert_eq!(a[at("--mcp-config") + 1], "/tmp/x/mcp.json");
        assert_eq!(a[at("--allowedTools") + 1], "mcp__ecru__*");
        assert_eq!(a[at("--max-turns") + 1], "9");
        assert_eq!(a[at("--model") + 1], "sonnet");
        assert_eq!(a[at("--permission-mode") + 1], "dontAsk");
        assert_eq!(a[at("--system-prompt") + 1], "Plan.");
        for f in [
            "--strict-mcp-config",
            "--no-session-persistence",
            "--disable-slash-commands",
        ] {
            at(f);
        }
        // The token never reaches the command line.
        assert!(!a.iter().any(|x| x.contains("Bearer")));
        assert!(!a.iter().any(|x| x == "--effort"));
        let e = chat_args("opus", "", Path::new("/m.json"), 1, Some("max"));
        assert_eq!(
            e[e.iter().position(|x| x == "--effort").unwrap() + 1],
            "max"
        );
        let c = chat_mcp_config(51234, "tok");
        assert_eq!(c["mcpServers"]["ecru"]["url"], "http://127.0.0.1:51234/mcp");
        assert_eq!(
            c["mcpServers"]["ecru"]["headers"]["Authorization"],
            "Bearer tok"
        );
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("mcp.json");
        write_private(&p, "{}").unwrap();
        let mode = std::fs::metadata(&p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let f = chat_frame("hi", &["data:image/png;base64,AA".into()]).unwrap();
        assert_eq!(
            f["message"]["content"][1]["source"]["media_type"],
            "image/png"
        );
        assert!(chat_frame("x", &["https://x".into()]).is_err());
    }

    #[tokio::test]
    async fn turns_after_tool_calls_start_a_new_paragraph() {
        let dir = tempfile::tempdir().unwrap();
        let program = fake(
            dir.path(),
            "claude",
            r#"cat >/dev/null
echo '{"type":"stream_event","event":{"type":"message_start"}}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Checking."}}}'
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"mcp__ecru__list_models","input":{}}]}}'
echo '{"type":"stream_event","event":{"type":"message_start"}}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Done."}}}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"Done."}'"#,
        );
        let (events, r) = collect(&program, &[], dir.path(), Arc::new(Notify::new())).await;
        r.unwrap();
        let text: String = events
            .iter()
            .filter_map(|e| match e {
                LlmEvent::Delta { text } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(text, "Checking.\n\nDone.");
    }

    /// Real call on a machine with a signed-in `claude`: `cargo test --lib claude_code::tests::real_haiku -- --ignored`.
    #[tokio::test]
    #[ignore = "real call: uses the signed-in Claude subscription (haiku, one short answer)"]
    async fn real_haiku_smoke() {
        let program = locate_here(&BTreeMap::new()).expect("claude is installed");
        let dir = tempfile::tempdir().unwrap();
        let mut events = Vec::new();
        stream(
            &program,
            &args("haiku", ""),
            &user("Reply with exactly: OK"),
            &[],
            dir.path(),
            Arc::new(Notify::new()),
            &mut |e| events.push(e),
        )
        .await
        .unwrap();
        println!("SMOKE events: {events:?}");
        assert!(
            events
                .iter()
                .any(|e| matches!(e, LlmEvent::Delta { text } if text.contains("OK")))
        );
    }
}
