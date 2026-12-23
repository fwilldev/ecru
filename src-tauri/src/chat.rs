//! The CHAT tab's core ("Director"): the user writes what they want, the chat LLM the user picked
//! (provider + model, never chosen for them) looks things up with Ecru's read tools and proposes a
//! plan; nothing paid runs before the user confirms that plan (`chat_plan_run`).
//!
//! Event flow of `chat_send`: the user message is stored, then up to `MAX_ROUNDS` tool rounds run
//! against the LLM (chat completions or Responses with `tools`; Claude Code runs its own loop
//! against a chat-scoped MCP server with a one-off token), every tool call goes through `Session`
//! (the chat's tool executor over the shared registry in `mcp_tools.rs`), and the assistant message
//! is stored with its text, tool log, plan or question and LLM cost. Plans run the Composer's way:
//! one step through `mcp_tools::send_jobs`, several as a chain (`chains.rs`).

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Manager, ipc::Channel};
use tokio::sync::Notify;

use crate::{
    Core, activity, chains, claude_code, db, jobs, keys, library,
    llm::{self, Api, Endpoint, LlmEvent},
    llm_tools::{self, Turn},
    mcp::{self, BoxFut, ChatTools, Host, Output, Server, Shared},
    mcp_tools::{self, Scope},
};

/// Tool rounds per user message; the round after the last must answer without tools.
pub const MAX_ROUNDS: usize = 8;
const SYSTEM: &str = include_str!("chat_prompt.md");
/// Jobs of chat plans carry this as their client (Inspector label, ledger source).
pub const CLIENT: &str = "Ecru chat";
const HISTORY: usize = 30;
const RESULT_MAX: usize = 12_000;
const SHORT: usize = 200;
const DEFAULT_TITLE: &str = "New chat";
const QUALITIES: [&str; 3] = ["quality", "balanced", "cheap"];
/// Placeholder asset ids for `{{step:N}}` while a step goes through the Composer's input building.
const STEP_ID: &str = "chatstep-";
/// Free draft previews (`preview_design`) per answer.
const MAX_PREVIEWS: usize = 3;
/// Long side of a draft preview sent to the LLM.
const PREVIEW_PX: u32 = 768;

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LlmChoice {
    pub provider_id: String,
    pub model: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatInfo {
    pub id: String,
    pub title: String,
    pub llm: Option<LlmChoice>,
    pub quality: String,
    /// Task (`text-to-image`, …) or modality (`image`, `video`) → model id (`provider:model`).
    pub pinned: Map<String, Value>,
    pub created_at: i64,
    pub updated_at: i64,
    /// `off`, `low`, `medium`, `high` or `max`; `None` until the user picks one.
    pub thinking: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolLog {
    pub name: String,
    pub arguments: Value,
    pub ok: bool,
    pub summary: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Ask {
    pub question: String,
    pub choices: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Content {
    pub text: String,
    #[serde(default)]
    pub attachments: Vec<String>,
    #[serde(default)]
    pub tool_calls: Vec<ToolLog>,
    #[serde(default)]
    pub ask: Option<Ask>,
    /// The LLM's or provider's error, shown as it came.
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub cancelled: bool,
    /// The model's thinking, apart from the answer text.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub thinking: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub id: String,
    pub chat_id: String,
    /// `user` or `assistant`.
    pub role: String,
    pub content: Content,
    pub plan: Option<Plan>,
    /// `proposed`, `running`, `done`, `failed` or `cancelled`.
    pub plan_status: Option<String>,
    pub job_ids: Vec<String>,
    pub asset_ids: Vec<String>,
    pub cost_usd: Option<f64>,
    pub created_at: i64,
}

/// Price of one step as the Composer computes it.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Quote {
    pub model_name: Option<String>,
    pub content: Option<String>,
    pub count: u32,
    pub per_job_usd: Option<f64>,
    pub lower_bound: bool,
    pub price_source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlanStep {
    /// The step as `propose_plan` takes it (`action`, `model`, `prompt`, `count`, …); the UI edits these.
    pub args: Map<String, Value>,
    #[serde(default)]
    pub quote: Quote,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Estimate {
    /// Sum of the priced steps.
    pub total_usd: f64,
    /// A step has no price (unknown, maybe paid).
    pub unknown: bool,
    pub lower_bound: bool,
    /// `None` when the budgets could not be read.
    pub allowed: Option<bool>,
    pub problem: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub summary: Option<String>,
    pub steps: Vec<PlanStep>,
    #[serde(default)]
    pub estimate: Estimate,
    #[serde(default)]
    pub project: Option<String>,
    /// The chain run of a multi-step plan.
    #[serde(default)]
    pub run_id: Option<String>,
    /// The template (with slot values, brand kit and overrides) the steps were expanded from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<crate::templates::TemplateUse>,
    /// Fonts from the online catalog the plan uses; downloaded (free) when it runs.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub installs: Vec<FontInstall>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FontInstall {
    /// The id text ops use (`user-fs…`).
    pub font: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum ChatEvent {
    Started {
        user_message_id: String,
        message_id: String,
    },
    Title {
        title: String,
    },
    TextDelta {
        text: String,
    },
    ThinkingDelta {
        text: String,
    },
    /// The API rejected the thinking field and answered without it (sent once per answer).
    ThinkingIgnored,
    ToolCall {
        id: String,
        name: String,
        arguments: Value,
    },
    ToolResult {
        id: String,
        name: String,
        ok: bool,
        summary: String,
        /// A draft preview (`preview_design`) as a small data URL, shown while the answer works.
        #[serde(skip_serializing_if = "Option::is_none")]
        image: Option<String>,
    },
    Plan {
        plan: Box<Plan>,
    },
    AskUser {
        question: String,
        choices: Vec<String>,
    },
    Done {
        message_id: String,
        cost_usd: Option<f64>,
        cancelled: bool,
    },
    Error {
        message_id: String,
        message: String,
    },
}

/// Progress of a running plan (`chat_plan_run`).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlanProgress {
    pub message_id: String,
    pub plan_id: String,
    pub status: String,
    pub job_ids: Vec<String>,
    pub asset_ids: Vec<String>,
    pub run_id: Option<String>,
    pub steps: Option<Vec<chains::StepState>>,
    pub error: Option<String>,
}

pub type Emit = Arc<dyn Fn(ChatEvent) + Send + Sync>;

/// A cancel that stays set: it also stops between rounds and tool calls, not only a waiting stream.
#[derive(Default)]
pub struct Cancel {
    set: AtomicBool,
    pub notify: Arc<Notify>,
}

impl Cancel {
    pub fn cancel(&self) {
        self.set.store(true, Ordering::SeqCst);
        self.notify.notify_one();
    }
    pub fn is_set(&self) -> bool {
        self.set.load(Ordering::SeqCst)
    }
}

/// Managed by Tauri: running answers per chat.
#[derive(Default)]
pub struct ChatState {
    running: Mutex<HashMap<String, Arc<Cancel>>>,
}

/* Storage */

fn info_row(r: &rusqlite::Row) -> rusqlite::Result<ChatInfo> {
    let provider: Option<String> = r.get(2)?;
    let model: Option<String> = r.get(3)?;
    Ok(ChatInfo {
        id: r.get(0)?,
        title: r.get(1)?,
        llm: provider
            .zip(model)
            .map(|(provider_id, model)| LlmChoice { provider_id, model }),
        quality: r.get(4)?,
        pinned: serde_json::from_str(&r.get::<_, String>(5)?).unwrap_or_default(),
        created_at: r.get(6)?,
        updated_at: r.get(7)?,
        thinking: r.get(8)?,
    })
}

const CHAT_COLS: &str =
    "id, title, provider_id, model, quality, pinned, created_at, updated_at, thinking";

pub fn list(conn: &Connection) -> rusqlite::Result<Vec<ChatInfo>> {
    conn.prepare(&format!(
        "SELECT {CHAT_COLS} FROM chats ORDER BY updated_at DESC"
    ))?
    .query_map([], info_row)?
    .collect()
}

pub fn info(conn: &Connection, id: &str) -> Result<ChatInfo, String> {
    conn.query_row(
        &format!("SELECT {CHAT_COLS} FROM chats WHERE id = ?1"),
        [id],
        info_row,
    )
    .optional()
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("no chat `{id}`"))
}

pub fn create(
    conn: &Connection,
    title: Option<&str>,
    llm: Option<&LlmChoice>,
) -> Result<ChatInfo, String> {
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_ms();
    let title = title
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .unwrap_or(DEFAULT_TITLE);
    conn.execute(
        "INSERT INTO chats (id, title, provider_id, model, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
        params![id, title, llm.map(|l| &l.provider_id), llm.map(|l| &l.model), now],
    )
    .map_err(|e| e.to_string())?;
    info(conn, &id)
}

fn touch(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE chats SET updated_at = ?2 WHERE id = ?1",
        params![id, now_ms()],
    )
    .map(|_| ())
}

fn message_row(r: &rusqlite::Row) -> rusqlite::Result<ChatMessage> {
    let json = |i: usize| -> rusqlite::Result<Option<String>> { r.get(i) };
    Ok(ChatMessage {
        id: r.get(0)?,
        chat_id: r.get(1)?,
        role: r.get(2)?,
        content: serde_json::from_str(&json(3)?.unwrap_or_default()).unwrap_or_default(),
        plan: json(4)?.and_then(|p| serde_json::from_str(&p).ok()),
        plan_status: r.get(5)?,
        job_ids: serde_json::from_str(&json(6)?.unwrap_or_default()).unwrap_or_default(),
        asset_ids: Vec::new(),
        cost_usd: r.get(7)?,
        created_at: r.get(8)?,
    })
}

const MSG_COLS: &str =
    "id, chat_id, role, content, plan, plan_status, job_ids, cost_usd, created_at";

fn with_assets(conn: &Connection, mut m: ChatMessage) -> rusqlite::Result<ChatMessage> {
    m.asset_ids = conn
        .prepare("SELECT asset_id FROM chat_message_assets WHERE message_id = ?1 ORDER BY rowid")?
        .query_map([&m.id], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(m)
}

pub fn messages(conn: &Connection, chat_id: &str) -> rusqlite::Result<Vec<ChatMessage>> {
    let list: Vec<ChatMessage> = conn
        .prepare(&format!(
            "SELECT {MSG_COLS} FROM chat_messages WHERE chat_id = ?1 ORDER BY seq"
        ))?
        .query_map([chat_id], message_row)?
        .collect::<rusqlite::Result<_>>()?;
    list.into_iter().map(|m| with_assets(conn, m)).collect()
}

pub fn message(conn: &Connection, id: &str) -> Result<ChatMessage, String> {
    let m = conn
        .query_row(
            &format!("SELECT {MSG_COLS} FROM chat_messages WHERE id = ?1"),
            [id],
            message_row,
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("no chat message `{id}`"))?;
    with_assets(conn, m).map_err(|e| e.to_string())
}

fn message_of_plan(conn: &Connection, plan_id: &str) -> Result<ChatMessage, String> {
    let id: String = conn
        .query_row(
            "SELECT id FROM chat_messages WHERE plan_id = ?1",
            [plan_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("no plan `{plan_id}`"))?;
    message(conn, &id)
}

pub fn insert_message(conn: &Connection, m: &ChatMessage) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO chat_messages (id, chat_id, seq, role, content, plan_id, plan, plan_status, job_ids, cost_usd, created_at)
         VALUES (?1, ?2, (SELECT COALESCE(MAX(seq), 0) + 1 FROM chat_messages WHERE chat_id = ?2), ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            m.id,
            m.chat_id,
            m.role,
            serde_json::to_string(&m.content).unwrap_or_default(),
            m.plan.as_ref().map(|p| &p.id),
            m.plan.as_ref().map(|p| serde_json::to_string(p).unwrap_or_default()),
            m.plan_status,
            serde_json::to_string(&m.job_ids).unwrap_or_default(),
            m.cost_usd,
            m.created_at,
        ],
    )?;
    touch(conn, &m.chat_id)
}

fn save_plan(
    conn: &Connection,
    message_id: &str,
    plan: &Plan,
    status: &str,
    job_ids: &[String],
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE chat_messages SET plan = ?2, plan_status = ?3, job_ids = ?4 WHERE id = ?1",
        params![
            message_id,
            serde_json::to_string(plan).unwrap_or_default(),
            status,
            serde_json::to_string(job_ids).unwrap_or_default()
        ],
    )
    .map(|_| ())
}

fn set_status(conn: &Connection, message_id: &str, status: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE chat_messages SET plan_status = ?2 WHERE id = ?1",
        params![message_id, status],
    )
    .map(|_| ())
}

pub fn link_assets(conn: &Connection, message_id: &str, assets: &[String]) -> rusqlite::Result<()> {
    for a in assets {
        conn.execute(
            "INSERT OR IGNORE INTO chat_message_assets (message_id, asset_id) VALUES (?1, ?2)",
            params![message_id, a],
        )?;
    }
    Ok(())
}

/// The chat and message an asset came from, for "from chat …" in the Library and Inspector.
pub fn origin_of(conn: &Connection, asset_id: &str) -> rusqlite::Result<Option<(String, String)>> {
    conn.query_row(
        "SELECT m.chat_id, m.id FROM chat_message_assets a JOIN chat_messages m ON m.id = a.message_id
         WHERE a.asset_id = ?1 LIMIT 1",
        [asset_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
}

/// Deletes the chat and its messages; the assets stay in the library.
pub fn delete(conn: &mut Connection, id: &str) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    tx.execute(
        "DELETE FROM chat_message_assets WHERE message_id IN (SELECT id FROM chat_messages WHERE chat_id = ?1)",
        [id],
    )?;
    tx.execute("DELETE FROM chat_messages WHERE chat_id = ?1", [id])?;
    tx.execute("DELETE FROM chats WHERE id = ?1", [id])?;
    tx.commit()
}

/// A chat's newest message that holds every word of a search.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatHit {
    pub chat_id: String,
    pub message_id: String,
    /// The text around the first word found.
    pub snippet: String,
}

/// One lower-case char per char, so positions match the original text.
fn lower(c: char) -> char {
    c.to_lowercase().next().unwrap_or(c)
}

/// The text around the first match when `text` holds every word (already lower case).
fn snippet(text: &str, words: &[Vec<char>]) -> Option<String> {
    const BEFORE: usize = 24;
    const LEN: usize = 140;
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let chars: Vec<char> = text.chars().collect();
    let low: Vec<char> = chars.iter().copied().map(lower).collect();
    let mut first = low.len();
    for w in words {
        first = first.min(low.windows(w.len()).position(|x| x == w.as_slice())?);
    }
    let start = first.saturating_sub(BEFORE);
    let end = (start + LEN).min(chars.len());
    let mut out: String = chars[start..end].iter().collect();
    if start > 0 {
        out.insert(0, '…');
    }
    if end < chars.len() {
        out.push('…');
    }
    Some(out)
}

/// Searches what the chats show: message texts, questions, plan titles and the plans' prompts (not
/// the thinking or tool calls). All words must be in one of them; at most one hit per chat.
pub fn search(conn: &Connection, query: &str) -> rusqlite::Result<Vec<ChatHit>> {
    let words: Vec<Vec<char>> = query
        .split_whitespace()
        .map(|w| w.chars().map(lower).collect())
        .collect();
    let mut hits: Vec<ChatHit> = Vec::new();
    if words.is_empty() {
        return Ok(hits);
    }
    let mut stmt = conn.prepare(&format!(
        "SELECT {MSG_COLS} FROM chat_messages ORDER BY chat_id, seq DESC"
    ))?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let chat_id: String = r.get(1)?;
        if hits.last().is_some_and(|h| h.chat_id == chat_id) {
            continue;
        }
        let m = message_row(r)?;
        let ask = m.content.ask.iter().map(|a| a.question.as_str());
        let plan = m.plan.iter().flat_map(|p| {
            let prompts = p
                .steps
                .iter()
                .filter_map(|s| s.args.get("prompt")?.as_str());
            std::iter::once(p.title.as_str()).chain(prompts)
        });
        let found = std::iter::once(m.content.text.as_str())
            .chain(ask)
            .chain(plan)
            .find_map(|t| snippet(t, &words));
        if let Some(snippet) = found {
            hits.push(ChatHit {
                chat_id,
                message_id: m.id,
                snippet,
            });
        }
    }
    Ok(hits)
}

/// The first words of the first message.
pub fn auto_title(text: &str) -> String {
    let mut t = String::new();
    for w in text.split_whitespace().take(8) {
        if t.chars().count() + w.chars().count() > 60 {
            break;
        }
        if !t.is_empty() {
            t.push(' ');
        }
        t.push_str(w);
    }
    if t.is_empty() {
        DEFAULT_TITLE.into()
    } else {
        t
    }
}

/// Longest AI chat title; longer answers are cut at a word.
const AI_TITLE_MAX: usize = 40;

/// The prompt AI's answer as a title: first line, no markdown, label, quotes, emoji or end
/// punctuation, at most `AI_TITLE_MAX` characters. `None` when nothing usable is left.
pub fn clean_title(answer: &str) -> Option<String> {
    let line = answer.lines().map(str::trim).find(|l| !l.is_empty())?;
    let line = line.trim_start_matches('#').replace(['*', '_', '`'], "");
    let line = match line.split_once(':') {
        Some((label, rest)) if label.trim().eq_ignore_ascii_case("title") => rest.to_owned(),
        _ => line,
    };
    let emoji = |c: char| {
        let u = c as u32;
        u >= 0x1F000 || (0x2600..=0x27BF).contains(&u) || u == 0xFE0F || u == 0x200D
    };
    let quotes: &[char] = &['"', '\'', '“', '”', '„', '‘', '’', '«', '»', '‹', '›'];
    let words: Vec<&str> = line
        .split(|c: char| c.is_whitespace() || emoji(c))
        .filter(|w| !w.is_empty())
        .collect();
    let joined = words.join(" ");
    let t = joined
        .trim_matches(|c: char| quotes.contains(&c) || c.is_whitespace())
        .trim_end_matches(['.', '!', '?', ',', ';', ':'])
        .trim_matches(|c: char| quotes.contains(&c) || c.is_whitespace());
    if t.chars().count() <= AI_TITLE_MAX {
        return (!t.is_empty()).then(|| t.to_owned());
    }
    let cut: String = t.chars().take(AI_TITLE_MAX).collect();
    let cut = match cut.rfind(' ') {
        Some(i) if i > 0 => &cut[..i],
        _ => &cut,
    };
    Some(cut.trim_end_matches([',', ';', ':', '-', ' ']).to_owned())
}

/// Replaces the title only while it is still `expected` (the word-based one): a rename by the user
/// in the meantime wins. Returns whether it changed.
pub fn apply_ai_title(
    conn: &Connection,
    id: &str,
    expected: &str,
    title: &str,
) -> Result<bool, String> {
    conn.execute(
        "UPDATE chats SET title = ?3 WHERE id = ?1 AND title = ?2",
        params![id, expected, title],
    )
    .map(|n| n > 0)
    .map_err(|e| e.to_string())
}

/* Tools */

/// The chat's tool executor for one answer: the shared read tools plus `propose_plan` and `ask_user`.
pub struct Session {
    pub chat_id: String,
    pub quality: String,
    pub pinned: Map<String, Value>,
    pub emit: Emit,
    /// The chat model can look at images (previews go to it as pictures).
    pub vision: AtomicBool,
    turn: Mutex<TurnState>,
}

#[derive(Default)]
struct TurnState {
    plan: Option<Plan>,
    ask: Option<Ask>,
    tools: Vec<ToolLog>,
    previews: usize,
}

fn short(s: &str, n: usize) -> String {
    let t: String = s.chars().take(n).collect();
    if s.chars().count() > n {
        format!("{t}…")
    } else {
        t
    }
}

impl Session {
    pub fn new(chat_id: &str, quality: &str, pinned: Map<String, Value>, emit: Emit) -> Session {
        Session {
            chat_id: chat_id.to_owned(),
            quality: quality.to_owned(),
            pinned,
            emit,
            vision: AtomicBool::new(false),
            turn: Mutex::default(),
        }
    }

    fn asked(&self) -> bool {
        self.turn.lock().unwrap().ask.is_some()
    }

    /// Runs one tool call and reports it; `id` is the LLM's call id (none over MCP).
    pub async fn run_tool(
        &self,
        s: &Server,
        id: Option<String>,
        name: &str,
        args: Value,
    ) -> Result<Output, String> {
        let id = id.unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
        (self.emit)(ChatEvent::ToolCall {
            id: id.clone(),
            name: name.to_owned(),
            arguments: args.clone(),
        });
        let res = match mcp_tools::validate_in(Scope::Chat, name, &args) {
            Err(_) if !mcp_tools::in_scope(Scope::Chat, name) => Err(format!(
                "`{name}` is not available in the chat; propose a plan instead"
            )),
            Err(e) => Err(e),
            Ok(()) => match name {
                "propose_plan" => self.propose(s, &args).await,
                "ask_user" => Ok(self.ask(&args)),
                "preview_design" => self.preview(s, &args).await,
                "preview_document" => self.preview_document(s, &args).await,
                _ => self.read_tool(s, name, args.clone()).await,
            },
        };
        let (ok, summary) = match &res {
            Ok(o) => (true, short(&o.data.to_string(), SHORT)),
            Err(e) => (false, short(&keys::redact(e), SHORT)),
        };
        let image = match &res {
            Ok(Output {
                image: Some((mime, b64)),
                ..
            }) if name == "preview_design" || name == "preview_document" => {
                Some(format!("data:{mime};base64,{b64}"))
            }
            _ => None,
        };
        self.turn.lock().unwrap().tools.push(ToolLog {
            name: name.to_owned(),
            arguments: args,
            ok,
            summary: summary.clone(),
        });
        (self.emit)(ChatEvent::ToolResult {
            id,
            name: name.to_owned(),
            ok,
            summary,
            image,
        });
        res
    }

    /// `preview_design`: the window renders the draft (free, nothing saved) and measures its layout.
    async fn preview(&self, s: &Server, args: &Value) -> Result<Output, String> {
        {
            let mut t = self.turn.lock().unwrap();
            if t.previews >= MAX_PREVIEWS {
                return Err(format!(
                    "at most {MAX_PREVIEWS} previews per answer; propose the plan now"
                ));
            }
            t.previews += 1;
        }
        let core = s.host.core();
        let source = args["source"].as_str().unwrap_or_default().to_owned();
        let mut ops: Vec<Value> = args["ops"].as_array().cloned().unwrap_or_default();
        if !ops.is_empty() {
            let mut step = Map::new();
            step.insert("source".into(), json!(source));
            step.insert("ops".into(), json!(ops));
            crate::local_edit::check(&step)?;
            if crate::local_edit::is_video(core, &source) {
                crate::local_edit::check_video(&step)?;
            }
            let installs = resolve_fonts(core, &mut ops)?;
            crate::local_edit::assign_ids(&mut ops);
            crate::fontsource::install_all(
                core,
                &installs.iter().map(|f| f.font.clone()).collect::<Vec<_>>(),
            )
            .await?;
        }
        let out = s
            .host
            .bridge(
                &s.shared,
                "preview_design",
                json!({ "source": source, "ops": ops, "max": PREVIEW_PX }),
                Duration::from_secs(60),
            )
            .await?;
        let image = out["image"]
            .as_str()
            .and_then(|u| u.strip_prefix("data:image/jpeg;base64,"))
            .map(|b| ("image/jpeg".to_owned(), b.to_owned()));
        let mut data = out["layout"].clone();
        if data.is_null() {
            data = json!({});
        }
        data["ops"] = json!(ops);
        Ok(Output { data, image })
    }

    /// `preview_document`: free editor ops on a throwaway copy (counts against the preview limit).
    async fn preview_document(&self, s: &Server, args: &Value) -> Result<Output, String> {
        {
            let mut t = self.turn.lock().unwrap();
            if t.previews >= MAX_PREVIEWS {
                return Err(format!(
                    "at most {MAX_PREVIEWS} previews per answer; propose the plan now"
                ));
            }
            t.previews += 1;
        }
        let (data, image) =
            crate::editor_step::preview(&s.host, &s.shared, args, PREVIEW_PX).await?;
        Ok(Output { data, image })
    }

    async fn read_tool(&self, s: &Server, name: &str, mut args: Value) -> Result<Output, String> {
        if name == "list_models" && args.get("limit").is_none() {
            args["limit"] = json!(8);
        }
        let mut out = mcp_tools::call(s, CLIENT, name, args).await?;
        // seam(model-intel): rankings arrive as optional `elo` per model; until then the order stays.
        if name == "list_models"
            && self.quality == "quality"
            && let Some(models) = out.data["models"].as_array_mut()
            && models.iter().any(|m| m["elo"].is_number())
        {
            models.sort_by(|a, b| {
                b["elo"]
                    .as_f64()
                    .unwrap_or(0.0)
                    .total_cmp(&a["elo"].as_f64().unwrap_or(0.0))
            });
        }
        Ok(out)
    }

    fn ask(&self, args: &Value) -> Output {
        let ask = Ask {
            question: args["question"].as_str().unwrap_or_default().to_owned(),
            choices: strings(&args["choices"]),
        };
        (self.emit)(ChatEvent::AskUser {
            question: ask.question.clone(),
            choices: ask.choices.clone(),
        });
        self.turn.lock().unwrap().ask = Some(ask);
        Output::json(
            json!({ "shown": true, "next": "End your answer now; the user's reply comes as the next message." }),
        )
    }

    async fn propose(&self, s: &Server, args: &Value) -> Result<Output, String> {
        let steps: Vec<Map<String, Value>> = args["steps"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_object().cloned())
            .collect();
        let plan = match args["template"].as_str().filter(|t| !t.trim().is_empty()) {
            Some(t) => {
                if !steps.is_empty() {
                    return Err("give either `template` (with `vars`) or `steps`, not both".into());
                }
                template_plan(
                    s,
                    &self.pinned,
                    None,
                    args["title"].as_str(),
                    args["summary"].as_str().map(str::to_owned),
                    t,
                    args["brand"].as_str(),
                    args["vars"].as_object().cloned().unwrap_or_default(),
                    args["overrides"].as_object().cloned().unwrap_or_default(),
                    Some(&self.quality),
                )
                .await?
            }
            None => {
                let mut steps = steps;
                let based = match args["based_on_template"]
                    .as_str()
                    .filter(|t| !t.trim().is_empty())
                {
                    Some(t) => {
                        let (t, b) = crate::templates::resolve(
                            &s.host.core().db.lock().unwrap(),
                            t,
                            args["brand"].as_str(),
                        )?;
                        resolve_models(s, &self.pinned, Some(&self.quality), &mut steps).await?;
                        Some(crate::templates::TemplateUse {
                            id: t.id,
                            name: t.name,
                            brand: b.as_ref().map(|b| b.id.clone()),
                            brand_name: b.map(|b| b.name),
                            vars: args["vars"].as_object().cloned().unwrap_or_default(),
                            overrides: Map::new(),
                            free: true,
                        })
                    }
                    None => None,
                };
                build_plan(
                    s,
                    &self.pinned,
                    None,
                    args["title"].as_str().unwrap_or_default(),
                    args["summary"].as_str().map(str::to_owned),
                    steps,
                    based,
                )
                .await?
            }
        };
        (self.emit)(ChatEvent::Plan {
            plan: Box::new(plan.clone()),
        });
        let out = json!({
            "planId": plan.id,
            "estimate": plan.estimate,
            "next": "The plan card is shown; the user confirms, edits or rejects it in Ecru. Now summarise it in one or two sentences.",
        });
        self.turn.lock().unwrap().plan = Some(plan);
        Ok(Output::json(out))
    }
}

impl ChatTools for Session {
    fn call<'a>(
        &'a self,
        server: &'a Server,
        name: &'a str,
        args: Value,
    ) -> BoxFut<'a, Result<Output, String>> {
        Box::pin(self.run_tool(server, None, name, args))
    }
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|x| x.as_str().map(str::to_owned))
        .collect()
}

/* Plans */

/// `{{step:N}}` / `{{step:N:last_frame}}` → (N, last frame).
fn step_ref(s: &str) -> Option<(usize, bool)> {
    let inner = s.trim().strip_prefix("{{step:")?.strip_suffix("}}")?;
    let (n, tail) = inner.split_once(':').unwrap_or((inner, ""));
    let n = n.trim().parse().ok().filter(|n| *n > 0)?;
    match tail {
        "" => Some((n, false)),
        "last_frame" => Some((n, true)),
        _ => None,
    }
}

fn placeholder(n: usize, last: bool) -> String {
    format!("{STEP_ID}{n}{}", if last { "-last" } else { "" })
}

/// Placeholder id back to the chain's step reference.
fn unplace(id: &str) -> Option<String> {
    let rest = id.strip_prefix(STEP_ID)?;
    let (n, last) = match rest.strip_suffix("-last") {
        Some(n) => (n, true),
        None => (rest, false),
    };
    let n: usize = n.parse().ok()?;
    Some(if last {
        format!("{{{{step:{n}:last_frame}}}}")
    } else {
        format!("{{{{step:{n}}}}}")
    })
}

/// Every step reference in `v` must point to an earlier step.
fn check_refs(v: &Value, at: usize) -> Result<(), String> {
    match v {
        Value::String(s) if s.contains("{{step:") => match step_ref(s) {
            Some((n, _)) if n < at => Ok(()),
            Some((n, _)) => Err(format!("can only use earlier steps, not step {n}")),
            None => Err(format!("`{s}` is not a step reference ({{{{step:N}}}})")),
        },
        Value::Array(l) => l.iter().try_for_each(|x| check_refs(x, at)),
        Value::Object(m) => m.values().try_for_each(|x| check_refs(x, at)),
        _ => Ok(()),
    }
}

/// Steps referred to anywhere in `v`.
fn used_steps(v: &Value) -> Vec<usize> {
    match v {
        Value::String(s) => step_ref(s).map(|(n, _)| n).into_iter().collect(),
        Value::Array(l) => l.iter().flat_map(used_steps).collect(),
        Value::Object(m) => m.values().flat_map(used_steps).collect(),
        _ => Vec::new(),
    }
}

fn modality(task: &str) -> &'static str {
    if task.contains("video") {
        "video"
    } else {
        "image"
    }
}

/// The bridge's `prepare_generate` arguments of a generate step: plan-only fields out, step
/// references as placeholder asset ids.
fn bridge_args(step: &Map<String, Value>) -> Value {
    let mut a = step.clone();
    for k in ["action", "label", "reason"] {
        a.remove(k);
    }
    if let Some(refs) = a.get_mut("references").and_then(Value::as_array_mut) {
        for r in refs {
            if let Some((n, last)) = r.as_str().and_then(step_ref) {
                *r = json!(placeholder(n, last));
            }
        }
    }
    Value::Object(a)
}

/// Validates and prices a plan (the same estimate path as `estimate_cost`); errors name the steps.
pub async fn build_plan(
    s: &Server,
    pinned: &Map<String, Value>,
    id: Option<String>,
    title: &str,
    summary: Option<String>,
    steps: Vec<Map<String, Value>>,
    template: Option<crate::templates::TemplateUse>,
) -> Result<Plan, String> {
    let core = s.host.core();
    if title.trim().is_empty() {
        return Err("the plan needs a title".into());
    }
    let limit = chains::MAX_STEPS;
    if steps.is_empty() || steps.len() > limit {
        return Err(format!("a plan has 1 to {limit} steps"));
    }
    let multi = steps.len() > 1;
    let mut errors = Vec::new();
    let mut out = Vec::new();
    let mut est = Estimate::default();
    let mut project: Option<String> = None;
    // Which steps make a video (local edits only take images) and which make no media at all.
    let mut videos: Vec<bool> = Vec::new();
    let mut no_media: Vec<bool> = Vec::new();
    let (characters, fonts, templates, brands) = {
        let conn = core.db.lock().unwrap();
        (
            db::characters(&conn).map_err(|e| e.to_string())?,
            crate::fonts::all(&conn, &core.data).map_err(|e| e.to_string())?,
            crate::templates::templates(&conn).map_err(|e| e.to_string())?,
            crate::templates::brands(&conn).map_err(|e| e.to_string())?,
        )
    };
    // Brand kits that earlier steps of this plan create (a template step may already name them).
    let mut planned_brands: Vec<String> = Vec::new();
    let mut installs: Vec<FontInstall> = Vec::new();
    for (i, mut args) in steps.into_iter().enumerate() {
        let at = i + 1;
        let action = args
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("generate")
            .to_owned();
        let action = action.as_str();
        videos.push(match action {
            "generate" => args
                .get("task")
                .and_then(Value::as_str)
                .is_some_and(|t| t.contains("video")),
            "edit" => args
                .get("op")
                .and_then(Value::as_str)
                .is_some_and(|op| ["concat", "trim", "mux_audio"].contains(&op)),
            _ => false,
        });
        no_media.push(
            [
                crate::character_step::OP,
                crate::templates::TEMPLATE_STEP,
                crate::templates::BRAND_STEP,
            ]
            .contains(&action),
        );
        if action == "local_edit"
            && let Some(ops) = args.get_mut("ops").and_then(Value::as_array_mut)
        {
            match resolve_fonts_in(core, ops, &fonts) {
                Ok(found) => {
                    for f in found {
                        if !installs.contains(&f) {
                            installs.push(f);
                        }
                    }
                }
                Err(e) => errors.push(format!("step {at}: {e}")),
            }
            crate::local_edit::assign_ids(ops);
        }
        // A template definition holds its own `{{step:N}}`s, which are not this plan's steps.
        let mut refs = args.clone();
        refs.remove("definition");
        let refs = Value::Object(refs);
        let mut quote = Quote {
            count: 1,
            ..Quote::default()
        };
        let checked: Result<(), String> = async {
            check_refs(&refs, at)?;
            if let Some(n) = used_steps(&refs)
                .into_iter()
                .find(|n| no_media.get(n - 1).copied().unwrap_or(false))
            {
                return Err(format!("step {n} makes no image to use"));
            }
            match action {
                "generate" => {
                    let model = args.get("model").and_then(Value::as_str).unwrap_or("");
                    if model.is_empty() || model == "auto" {
                        return Err("needs a model id from list_models".into());
                    }
                    let task = args
                        .get("task")
                        .and_then(Value::as_str)
                        .unwrap_or("text-to-image");
                    let pin = pinned
                        .get(task)
                        .or_else(|| pinned.get(modality(task)))
                        .and_then(Value::as_str);
                    if let Some(p) = pin.filter(|p| *p != model) {
                        return Err(format!("the user pinned {p} for {task}; use it"));
                    }
                    let count = args.get("count").and_then(Value::as_u64).unwrap_or(1);
                    if multi && count > 1 {
                        return Err(
                            "in a plan with several steps every step makes one result (count 1)"
                                .into(),
                        );
                    }
                    let p = mcp_tools::plan(s, &bridge_args(&args)).await?;
                    project = project.take().or(p.request.project.clone());
                    quote = Quote {
                        model_name: Some(p.model.name),
                        content: Some(p.model.content),
                        count: p.count,
                        per_job_usd: p.request.estimated_cost_usd,
                        lower_bound: p.floor,
                        price_source: p.price_source,
                    };
                    match quote.per_job_usd {
                        Some(u) => est.total_usd += u * f64::from(p.count),
                        None => est.unknown = true,
                    }
                    est.lower_bound |= p.floor;
                    Ok(())
                }
                "edit" => {
                    let op = args.get("op").and_then(Value::as_str).unwrap_or("");
                    if !crate::tools::OPS.contains(&op) {
                        return Err(format!(
                            "needs a media tool `op`: {}",
                            crate::tools::OPS.join(", ")
                        ));
                    }
                    if !args.get("params").is_some_and(Value::is_object) {
                        return Err("needs the tool's `params`".into());
                    }
                    quote.per_job_usd = Some(0.0);
                    Ok(())
                }
                "vectorize" => {
                    if args
                        .get("source")
                        .and_then(Value::as_str)
                        .is_none_or(str::is_empty)
                    {
                        return Err("needs a `source` image (asset id or {{step:N}})".into());
                    }
                    quote.per_job_usd = Some(0.0);
                    Ok(())
                }
                "local_edit" => {
                    crate::local_edit::check(&args)?;
                    let source = args.get("source").and_then(Value::as_str).unwrap_or("");
                    let video = match step_ref(source) {
                        Some((n, last)) => !last && videos.get(n - 1).copied().unwrap_or(false),
                        None => crate::local_edit::is_video(core, source),
                    };
                    if video {
                        crate::local_edit::check_video(&args)?;
                        if core.ffmpeg.ffmpeg.is_none() {
                            return Err(crate::local_edit::NO_FFMPEG.into());
                        }
                    }
                    quote.per_job_usd = Some(0.0);
                    Ok(())
                }
                crate::editor_step::OP => {
                    crate::editor_step::check(&args)?;
                    let source = args.get("source").and_then(Value::as_str).unwrap_or("");
                    if let Some((n, last)) = step_ref(source)
                        && !last
                        && videos.get(n - 1).copied().unwrap_or(false)
                    {
                        return Err(format!("step {n} makes a video; the editor takes images"));
                    }
                    let ops = args.get("ops").cloned().unwrap_or_default();
                    let q = crate::editor_step::quote(&s.host, &s.shared, source, &ops).await?;
                    let usd = q["totalUsd"].as_f64();
                    quote = Quote {
                        model_name: crate::editor_step::quote_models(&q),
                        count: 1,
                        per_job_usd: usd,
                        price_source: usd.filter(|u| *u > 0.0).map(|_| "catalog".to_owned()),
                        ..Quote::default()
                    };
                    match usd {
                        Some(u) => est.total_usd += u,
                        None => est.unknown = true,
                    }
                    Ok(())
                }
                crate::templates::TEMPLATE_STEP => {
                    crate::templates::build_template(&args, &templates, &brands, &planned_brands)?;
                    quote.per_job_usd = Some(0.0);
                    Ok(())
                }
                crate::templates::BRAND_STEP => {
                    let b = crate::templates::build_brand(&args, &brands, &fonts)?;
                    for id in [&b.logos.default, &b.logos.dark, &b.logos.light]
                        .into_iter()
                        .flatten()
                        .chain(&b.style_refs)
                    {
                        if step_ref(id).is_none() {
                            crate::character_step::library_image(core, id)?;
                        }
                    }
                    if args.get("brand_op").and_then(Value::as_str) == Some("create") {
                        planned_brands.push(b.name);
                    }
                    quote.per_job_usd = Some(0.0);
                    Ok(())
                }
                "character" => {
                    let media = |id: &str| match step_ref(id) {
                        Some((n, last)) if !last && videos.get(n - 1).copied().unwrap_or(false) => {
                            Err(format!("step {n} makes a video; use {{{{step:{n}:last_frame}}}} or an image step"))
                        }
                        Some(_) => Ok(()),
                        None => crate::character_step::library_image(core, id),
                    };
                    crate::character_step::check(&args, &characters, &media)?;
                    quote.per_job_usd = Some(0.0);
                    Ok(())
                }
                "svg" => {
                    if multi {
                        return Err("an svg step is the plan's only step".into());
                    }
                    let code = args.get("code").and_then(Value::as_str).unwrap_or("");
                    crate::svg::sanitize::parse(code).map_err(|e| format!("svg `code`: {e}"))?;
                    quote.per_job_usd = Some(0.0);
                    Ok(())
                }
                a => Err(format!("unknown action `{a}`")),
            }
        }
        .await;
        if let Err(e) = checked {
            errors.push(format!(
                "step {at}: {}",
                e.trim_start_matches("bridge:")
                    .trim_start_matches("content:")
            ));
        }
        out.push(PlanStep { args, quote });
    }
    if !errors.is_empty() {
        return Err(errors.join("; "));
    }
    let project = project.or_else(|| current_project(core));
    match jobs::budgets(core, project.as_deref()).await {
        Ok(b) => {
            let check = jobs::check_budgets(
                (!est.unknown || est.total_usd > 0.0).then_some(est.total_usd),
                &b,
            );
            est.allowed = Some(check.is_ok());
            est.problem = check.err();
        }
        Err(e) => log::info!("chat plan: budgets not checked: {e}"),
    }
    Ok(Plan {
        id: id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        title: title.trim().to_owned(),
        summary,
        steps: out,
        estimate: est,
        project,
        run_id: None,
        template,
        installs,
    })
}

/// Text fonts of `ops` resolved to ids: installed fonts by loose name, else the online catalog (the
/// font is installed when the plan runs). Returns the catalog fonts the ops need.
fn resolve_fonts_in(
    core: &Core,
    ops: &mut [Value],
    fonts: &[crate::fonts::FontInfo],
) -> Result<Vec<FontInstall>, String> {
    let mut errors = Vec::new();
    for o in ops.iter_mut().filter_map(Value::as_object_mut) {
        if let Err(e) = crate::fonts::canonicalize(o, fonts) {
            let name = o
                .get("font")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            match crate::fontsource::resolve_name(core, &name) {
                Some(id) => {
                    o.insert("font".into(), json!(id));
                }
                None => errors.push(format!("{e} or search_fonts")),
            }
        }
    }
    if !errors.is_empty() {
        return Err(errors.join("; "));
    }
    let cat = crate::fontsource::cached(core);
    Ok(crate::fontsource::missing_in(core, ops, fonts)
        .into_iter()
        .map(|font| FontInstall {
            name: cat
                .as_ref()
                .and_then(|c| crate::fontsource::by_font_id(c, &font).map(|f| f.family.clone()))
                .unwrap_or_else(|| font.clone()),
            font,
        })
        .collect())
}

fn resolve_fonts(core: &Core, ops: &mut [Value]) -> Result<Vec<FontInstall>, String> {
    let fonts = {
        let conn = core.db.lock().unwrap();
        crate::fonts::all(&conn, &core.data).map_err(|e| e.to_string())?
    };
    resolve_fonts_in(core, ops, &fonts)
}

/// A plan from a template: expanded in the core (slot values, brand kit, overrides), then validated
/// and priced like any plan.
#[allow(clippy::too_many_arguments)]
pub async fn template_plan(
    s: &Server,
    pinned: &Map<String, Value>,
    id: Option<String>,
    title: Option<&str>,
    summary: Option<String>,
    template: &str,
    brand: Option<&str>,
    vars: Map<String, Value>,
    overrides: Map<String, Value>,
    quality: Option<&str>,
) -> Result<Plan, String> {
    let (t, b, mut steps) = {
        let conn = s.host.core().db.lock().unwrap();
        let (t, b) = crate::templates::resolve(&conn, template, brand)?;
        let steps = crate::templates::expand(&t, b.as_ref(), &vars, &overrides)?;
        (t, b, steps)
    };
    resolve_models(s, pinned, quality, &mut steps).await?;
    let use_ = crate::templates::TemplateUse {
        id: t.id.clone(),
        name: t.name.clone(),
        brand: b.as_ref().map(|b| b.id.clone()),
        brand_name: b.map(|b| b.name),
        vars,
        overrides,
        free: false,
    };
    let title = title
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .unwrap_or(&t.name);
    build_plan(s, pinned, id, title, summary, steps, Some(use_)).await
}

/// The model the user pinned for a task, else for its modality (image, video).
pub fn pinned_model<'a>(pinned: &'a Map<String, Value>, task: &str) -> Option<&'a str> {
    pinned
        .get(task)
        .or_else(|| pinned.get(modality(task)))
        .and_then(Value::as_str)
}

/// The id of the model with the highest Elo in a `list_models` answer (none rated: none).
pub fn best_by_elo(list: &Value) -> Option<String> {
    list["models"]
        .as_array()?
        .iter()
        .filter(|m| m["elo"].is_number())
        .max_by(|a, b| {
            a["elo"]
                .as_f64()
                .unwrap_or(0.0)
                .total_cmp(&b["elo"].as_f64().unwrap_or(0.0))
        })
        .and_then(|m| m["id"].as_str().map(str::to_owned))
}

/// Task of a generate step: given, else image-to-image with references, else text-to-image.
pub fn step_task(a: &Map<String, Value>) -> String {
    a.get("task")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| {
            let refs = a
                .get("references")
                .and_then(Value::as_array)
                .is_some_and(|r| !r.is_empty());
            if refs {
                "image-to-image"
            } else {
                "text-to-image"
            }
            .into()
        })
}

/// Templates may leave a generate step's model open (`auto` or none): like a chat plan it becomes
/// the user's pin for the task, else (quality preference) the best rated model, else Ecru's `auto`
/// (the Composer's last model for the task, the provider default, the cheapest).
async fn resolve_models(
    s: &Server,
    pinned: &Map<String, Value>,
    quality: Option<&str>,
    steps: &mut [Map<String, Value>],
) -> Result<(), String> {
    let mut chosen: HashMap<String, String> = HashMap::new();
    for st in steps.iter_mut() {
        if st
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("generate")
            != "generate"
        {
            continue;
        }
        if st
            .get("model")
            .and_then(Value::as_str)
            .is_some_and(|m| !m.is_empty() && m != "auto")
        {
            continue;
        }
        let task = step_task(st);
        let model = match chosen.get(&task) {
            Some(m) => m.clone(),
            None => {
                let pick = match pinned_model(pinned, &task) {
                    Some(p) => Some(p.to_owned()),
                    None if quality == Some("quality") => s
                        .host
                        .bridge(
                            &s.shared,
                            "list_models",
                            json!({ "task": task, "limit": 30 }),
                            Duration::from_secs(45),
                        )
                        .await
                        .ok()
                        .and_then(|l| best_by_elo(&l)),
                    None => None,
                };
                let m = match pick {
                    Some(m) => m,
                    None => {
                        let mut a = st.clone();
                        a.insert("model".into(), json!("auto"));
                        a.insert("task".into(), json!(task));
                        mcp_tools::plan(s, &bridge_args(&a))
                            .await
                            .map_err(|e| format!("no model for {task}: {e}"))?
                            .model
                            .id
                    }
                };
                chosen.insert(task.clone(), m.clone());
                m
            }
        };
        st.insert("task".into(), json!(task));
        st.insert("model".into(), json!(model));
    }
    Ok(())
}

fn current_project(core: &Core) -> Option<String> {
    db::settings(&core.db.lock().unwrap())
        .ok()?
        .remove("project.current")
        .filter(|p| !p.is_empty())
}

/// `{{asset:chatstep-N}}` → `{{step:N}}` everywhere in a generation input.
fn restore_refs(v: &mut Value) {
    match v {
        Value::String(s) => {
            if let Some(id) = s
                .strip_prefix("{{asset:")
                .and_then(|r| r.strip_suffix("}}"))
                && let Some(r) = unplace(id)
            {
                *s = r;
            }
        }
        Value::Array(l) => l.iter_mut().for_each(restore_refs),
        Value::Object(m) => m.values_mut().for_each(restore_refs),
        _ => {}
    }
}

/// The chain steps of a multi-step plan; generations are built by the Composer's logic (bridge).
pub async fn chain_steps(s: &Server, plan: &Plan) -> Result<Vec<chains::Step>, String> {
    let mut out = Vec::new();
    for (i, st) in plan.steps.iter().enumerate() {
        let a = &st.args;
        let label = a
            .get("label")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .unwrap_or_else(|| format!("Step {}", i + 1));
        let step = match a
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("generate")
        {
            "edit" => chains::Step {
                label,
                kind: "edit".into(),
                provider: None,
                model: None,
                op: a.get("op").and_then(Value::as_str).map(str::to_owned),
                input: a
                    .get("params")
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default(),
                estimated_cost_usd: Some(0.0),
                roles: Map::new(),
            },
            "local_edit" => {
                let mut input = Map::new();
                for k in ["source", "ops"] {
                    input.insert(k.into(), a.get(k).cloned().unwrap_or_default());
                }
                if let Some(r) = a.get("revision_of") {
                    input.insert("revision_of".into(), r.clone());
                }
                chains::Step {
                    label,
                    kind: "edit".into(),
                    provider: None,
                    model: None,
                    op: Some(crate::local_edit::OP.into()),
                    input,
                    estimated_cost_usd: Some(0.0),
                    roles: Map::new(),
                }
            }
            crate::editor_step::OP => {
                let mut input = Map::new();
                for k in ["source", "ops"] {
                    input.insert(k.into(), a.get(k).cloned().unwrap_or_default());
                }
                chains::Step {
                    label,
                    kind: "edit".into(),
                    provider: None,
                    model: None,
                    op: Some(crate::editor_step::OP.into()),
                    input,
                    estimated_cost_usd: st.quote.per_job_usd,
                    roles: Map::new(),
                }
            }
            "character" => {
                let mut input = a.clone();
                for k in ["action", "label", "reason"] {
                    input.remove(k);
                }
                chains::Step {
                    label,
                    kind: "edit".into(),
                    provider: None,
                    model: None,
                    op: Some(crate::character_step::OP.into()),
                    input,
                    estimated_cost_usd: Some(0.0),
                    roles: Map::new(),
                }
            }
            op @ (crate::templates::TEMPLATE_STEP | crate::templates::BRAND_STEP) => {
                let mut input = a.clone();
                for k in ["label", "reason"] {
                    input.remove(k);
                }
                // A template's definition carries its own `{{step:N}}`s: as text the chain leaves it alone.
                if let Some(d) = input.remove("definition") {
                    input.insert("definition_json".into(), json!(d.to_string()));
                }
                chains::Step {
                    label,
                    kind: "edit".into(),
                    provider: None,
                    model: None,
                    op: Some(op.into()),
                    input,
                    estimated_cost_usd: Some(0.0),
                    roles: Map::new(),
                }
            }
            "vectorize" => {
                let mut input = Map::new();
                input.insert(
                    "asset_id".into(),
                    a.get("source").cloned().unwrap_or_default(),
                );
                input.insert(
                    "preset".into(),
                    a.get("preset").cloned().unwrap_or(json!("logo")),
                );
                chains::Step {
                    label,
                    kind: "edit".into(),
                    provider: None,
                    model: None,
                    op: Some(chains::VECTORIZE.into()),
                    input,
                    estimated_cost_usd: Some(0.0),
                    roles: Map::new(),
                }
            }
            _ => {
                let p = mcp_tools::plan(s, &bridge_args(a))
                    .await
                    .map_err(|e| format!("step {}: {e}", i + 1))?;
                let mut input = Value::Object(p.request.input);
                restore_refs(&mut input);
                let roles: Map<String, Value> = p
                    .request
                    .threads
                    .iter()
                    .filter_map(|t| t.slot_field.clone().map(|f| (f, json!(t.role))))
                    .collect();
                chains::Step {
                    label,
                    kind: "generate".into(),
                    provider: Some(p.request.provider),
                    model: Some(p.request.model),
                    op: None,
                    input: input.as_object().cloned().unwrap_or_default(),
                    estimated_cost_usd: p.request.estimated_cost_usd,
                    roles,
                }
            }
        };
        out.push(step);
    }
    chains::check_steps(&out)?;
    Ok(out)
}

/// Runs a `template` or `brand` plan step (a chain step's input has the definition as text).
pub fn apply_data_step(core: &Core, args: &Map<String, Value>) -> Result<String, String> {
    let mut a = args.clone();
    if let Some(d) = a.remove("definition_json") {
        let d: Value = serde_json::from_str(d.as_str().unwrap_or_default())
            .map_err(|e| format!("definition: {e}"))?;
        a.insert("definition".into(), d);
    }
    let conn = core.db.lock().unwrap();
    let fonts = crate::fonts::all(&conn, &core.data).map_err(|e| e.to_string())?;
    crate::templates::apply_step(&conn, &fonts, &a)
}

/// Waits for router jobs to finish; returns the result assets and the errors of failed jobs.
pub async fn await_jobs(core: &Core, ids: &[String]) -> (Vec<String>, Vec<String>) {
    let mut assets = Vec::new();
    let mut errors = Vec::new();
    for id in ids {
        let path = format!("/v1/jobs/{}?wait_secs=25", library::encode(id));
        let mut tries = 0;
        loop {
            match jobs::router(core, reqwest::Method::GET, &path, None).await {
                Ok(job) => match jobs::Phase::of(&job) {
                    jobs::Phase::Done => {
                        assets.extend(
                            job["assets"]
                                .as_array()
                                .into_iter()
                                .flatten()
                                .filter_map(|a| a["id"].as_str().map(str::to_owned)),
                        );
                        break;
                    }
                    p if p.finished() => {
                        errors.push(job["error"].as_str().unwrap_or("the job failed").to_owned());
                        break;
                    }
                    _ => {}
                },
                Err(e) if e.contains("HTTP 404") || tries > 20 => {
                    errors.push(e);
                    break;
                }
                Err(_) => {
                    tries += 1;
                    tokio::time::sleep(Duration::from_secs(3)).await;
                }
            }
        }
    }
    (assets, errors)
}

/* The answer loop */

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendRequest {
    pub chat_id: String,
    pub text: String,
    #[serde(default)]
    pub attachments: Vec<String>,
    /// Saved on the chat when given; else the chat's choice.
    #[serde(default)]
    pub llm: Option<LlmChoice>,
    /// `quality`, `balanced` or `cheap`; saved on the chat when given.
    #[serde(default)]
    pub quality: Option<String>,
    /// `off` … `max`; saved on the chat when given, else the chat's (unset: off).
    #[serde(default)]
    pub thinking: Option<String>,
    /// Assets selected in Ecru right now (context for "this one").
    #[serde(default)]
    pub selected: Vec<String>,
    /// Soft model preferences the user showed earlier ("user preferred X over Y for t2i").
    #[serde(default)]
    pub preferences: Vec<String>,
}

enum Finish {
    Done,
    Cancelled,
}

fn system_prompt(
    chat: &ChatInfo,
    req: &SendRequest,
    last: &[String],
    design: Option<&str>,
    project: Option<&str>,
) -> String {
    let ids = |l: &[String]| {
        if l.is_empty() {
            "none".to_owned()
        } else {
            l.join(", ")
        }
    };
    let pins = if chat.pinned.is_empty() {
        "none".to_owned()
    } else {
        chat.pinned
            .iter()
            .map(|(k, v)| format!("{k} → {}", v.as_str().unwrap_or_default()))
            .collect::<Vec<_>>()
            .join("; ")
    };
    format!(
        "{SYSTEM}\n## Context\n\n- Quality preference: {}\n- Pinned models: {pins}\n- Attached to this message: {}\n- Selected in Ecru: {}\n- Last results of this chat: {}\n- Current design of this chat: {}\n- Current project: {}\n- Model preferences (soft, from earlier swaps): {}\n",
        chat.quality,
        ids(&req.attachments),
        ids(&req.selected),
        ids(last),
        design.unwrap_or("none"),
        project.unwrap_or("none"),
        if req.preferences.is_empty() {
            "none".to_owned()
        } else {
            req.preferences.join("; ")
        },
    )
}

/// An earlier message as the LLM sees it: text, plus what was planned, asked or made.
fn history_text(m: &ChatMessage) -> String {
    let mut t = m.content.text.clone();
    let mut note = |s: String| {
        if !t.is_empty() {
            t.push_str("\n\n");
        }
        t.push_str(&s);
    };
    if !m.content.attachments.is_empty() {
        note(format!("[Attached: {}]", m.content.attachments.join(", ")));
    }
    if let Some(t) = m.plan.as_ref().and_then(|p| p.template.as_ref()) {
        note(format!(
            "[Template \"{}\"{} with {}]",
            t.name,
            t.brand_name
                .as_deref()
                .map(|b| format!(" for brand kit {b}"))
                .unwrap_or_default(),
            Value::Object(t.vars.clone())
        ));
    }
    if let Some(p) = &m.plan {
        let models: Vec<&str> = p
            .steps
            .iter()
            .filter_map(|s| s.args.get("model").and_then(Value::as_str))
            .collect();
        note(format!(
            "[Plan \"{}\" ({} steps; models {}): {}]",
            p.title,
            p.steps.len(),
            if models.is_empty() {
                "none".into()
            } else {
                models.join(", ")
            },
            m.plan_status.as_deref().unwrap_or("proposed")
        ));
    }
    if let Some(a) = &m.content.ask {
        note(format!(
            "[Asked: {} ({})]",
            a.question,
            a.choices.join(" / ")
        ));
    }
    if !m.asset_ids.is_empty() {
        note(format!("[Results: {}]", m.asset_ids.join(", ")));
    }
    if let Some(e) = &m.content.error {
        note(format!("[Failed: {e}]"));
    }
    t
}

fn vision(core: &Core, ep: &Endpoint, model: &str) -> bool {
    if ep.api == Api::ClaudeCode {
        return true;
    }
    let flag = db::llm_vision(&core.db.lock().unwrap(), &ep.id)
        .ok()
        .and_then(|f| f.get(model).copied());
    flag.or_else(|| llm::cached_vision(core, &ep.id, model))
        .unwrap_or(false)
}

/// One user message → one assistant message. Always ends with one `done` or `error` event.
pub async fn send(
    host: &Host,
    shared: Arc<Shared>,
    version: &str,
    req: SendRequest,
    cancel: Arc<Cancel>,
    emit: Emit,
) -> Result<(), String> {
    let core = host.core();
    let text = req.text.trim().to_owned();
    if text.is_empty() && req.attachments.is_empty() {
        return Err("write a message first".into());
    }
    let (chat, history) = {
        let conn = core.db.lock().unwrap();
        let mut chat = info(&conn, &req.chat_id)?;
        if let Some(l) = &req.llm {
            set_llm(&conn, &chat.id, l)?;
            chat.llm = Some(l.clone());
        }
        if let Some(q) = &req.quality {
            set_quality(&conn, &chat.id, q)?;
            chat.quality = q.clone();
        }
        if let Some(t) = &req.thinking {
            set_thinking(&conn, &chat.id, t)?;
            chat.thinking = Some(t.clone());
        }
        let history = messages(&conn, &chat.id).map_err(|e| e.to_string())?;
        (chat, history)
    };
    let llm = chat
        .llm
        .clone()
        .ok_or("pick a chat model (provider and model) first")?;
    let user = ChatMessage {
        id: uuid::Uuid::new_v4().to_string(),
        chat_id: chat.id.clone(),
        role: "user".into(),
        content: Content {
            text: text.clone(),
            attachments: req.attachments.clone(),
            ..Content::default()
        },
        plan: None,
        plan_status: None,
        job_ids: Vec::new(),
        asset_ids: Vec::new(),
        cost_usd: None,
        created_at: now_ms(),
    };
    {
        let conn = core.db.lock().unwrap();
        insert_message(&conn, &user).map_err(|e| e.to_string())?;
        if history.is_empty() && chat.title == DEFAULT_TITLE {
            let title = auto_title(&text);
            rename(&conn, &chat.id, &title)?;
            emit(ChatEvent::Title { title });
        }
    }
    let message_id = uuid::Uuid::new_v4().to_string();
    emit(ChatEvent::Started {
        user_message_id: user.id.clone(),
        message_id: message_id.clone(),
    });
    let session = Arc::new(Session::new(
        &chat.id,
        &chat.quality,
        chat.pinned.clone(),
        emit.clone(),
    ));
    let mut answer = String::new();
    let mut thought = Thought::default();
    let thinking = chat
        .thinking
        .as_deref()
        .and_then(llm::Thinking::parse)
        .unwrap_or(llm::Thinking::Off);
    let mut cost: Option<f64> = None;
    let last: Vec<String> = history
        .iter()
        .rev()
        .find(|m| !m.asset_ids.is_empty())
        .map(|m| m.asset_ids.iter().take(8).cloned().collect())
        .unwrap_or_default();
    let project = current_project(core);
    let results: Vec<String> = history
        .iter()
        .flat_map(|m| m.asset_ids.iter().cloned())
        .collect();
    let design = crate::design::current(&core.db.lock().unwrap(), &results);
    let system = system_prompt(&chat, &req, &last, design.as_deref(), project.as_deref());
    let recent = &history[history.len().saturating_sub(HISTORY)..];
    let result = run_answer(
        host,
        shared,
        version,
        &session,
        &llm,
        &system,
        recent,
        &user,
        &cancel,
        thinking,
        &mut answer,
        &mut thought,
        &mut cost,
    )
    .await;
    thought.pause();

    let turn = std::mem::take(&mut *session.turn.lock().unwrap());
    let (error, cancelled) = match &result {
        Ok(Finish::Done) => (None, false),
        Ok(Finish::Cancelled) => (None, true),
        Err(e) => (Some(keys::redact(e)), false),
    };
    let msg = ChatMessage {
        id: message_id.clone(),
        chat_id: chat.id.clone(),
        role: "assistant".into(),
        content: Content {
            text: answer,
            attachments: Vec::new(),
            tool_calls: turn.tools,
            ask: turn.ask,
            error: error.clone(),
            cancelled,
            thinking_ms: (!thought.text.is_empty()).then_some(thought.ms),
            thinking: thought.text,
        },
        plan_status: turn.plan.as_ref().map(|_| "proposed".into()),
        plan: turn.plan,
        job_ids: Vec::new(),
        asset_ids: Vec::new(),
        cost_usd: cost,
        created_at: now_ms(),
    };
    insert_message(&core.db.lock().unwrap(), &msg).map_err(|e| e.to_string())?;
    emit(match error {
        Some(message) => ChatEvent::Error {
            message_id,
            message,
        },
        None => ChatEvent::Done {
            message_id,
            cost_usd: cost,
            cancelled,
        },
    });
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn run_answer(
    host: &Host,
    shared: Arc<Shared>,
    version: &str,
    session: &Arc<Session>,
    llm: &LlmChoice,
    system: &str,
    history: &[ChatMessage],
    user: &ChatMessage,
    cancel: &Arc<Cancel>,
    thinking: llm::Thinking,
    answer: &mut String,
    thought: &mut Thought,
    cost: &mut Option<f64>,
) -> Result<Finish, String> {
    let core = host.core();
    let ep = llm::endpoint(core, &llm.provider_id)?;
    let model = match llm.model.trim() {
        "" if ep.api == Api::ClaudeCode => claude_code::CHAT_MODEL.to_owned(),
        "" => return Err("pick a chat model first".into()),
        m => m.to_owned(),
    };
    let sees = vision(core, &ep, &model);
    session.vision.store(sees, Ordering::SeqCst);
    let images = if !user.content.attachments.is_empty() && sees {
        let loaded = llm::load_images(core, &user.content.attachments).await?;
        user.content
            .attachments
            .iter()
            .filter_map(|id| loaded.get(id).cloned())
            .collect()
    } else {
        Vec::new()
    };
    log::info!(
        "chat {}: {} {} ({} images)",
        session.chat_id,
        ep.id,
        model,
        images.len()
    );
    let server = Server {
        shared: shared.clone(),
        host: host.clone(),
        port: 0,
        version: version.to_owned(),
        chat: Some(session.clone()),
    };
    if ep.api == Api::ClaudeCode {
        return claude_answer(
            &server, session, &model, system, history, user, &images, cancel, thinking, answer,
            thought,
        )
        .await;
    }
    let mut turns: Vec<Turn> = history
        .iter()
        .filter(|m| !m.content.cancelled || !m.content.text.is_empty())
        .map(|m| {
            let text = history_text(m);
            if m.role == "user" {
                Turn::User {
                    text,
                    images: Vec::new(),
                }
            } else {
                Turn::Assistant {
                    text,
                    tool_calls: Vec::new(),
                }
            }
        })
        .collect();
    turns.push(Turn::User {
        text: history_text(user),
        images,
    });
    let tools = llm_tools::functions(ep.api, &mcp_tools::chat_definitions());
    for round in 0..=MAX_ROUNDS {
        if cancel.is_set() {
            return Ok(Finish::Cancelled);
        }
        let mut body = match ep.api {
            Api::OpenaiResponses => llm_tools::responses_body(&model, system, &turns, &tools),
            _ => llm_tools::completions_body(&model, system, &turns, &tools),
        };
        if ep.api == Api::Openai && ep.package.is_some() && !ep.is_local() {
            body["stream_options"] = json!({ "include_usage": true });
        }
        if let Some(b) = body.as_object_mut() {
            b.extend(llm::thinking_fields(&ep, thinking));
        }
        let mut text = String::new();
        let streamed = stream_round(core, &ep, &body, cancel, &mut |e| match e {
            LlmEvent::Delta { text: t } => {
                thought.pause();
                if text.is_empty() && !answer.is_empty() {
                    (session.emit)(ChatEvent::TextDelta {
                        text: "\n\n".into(),
                    });
                    answer.push_str("\n\n");
                }
                text.push_str(&t);
                answer.push_str(&t);
                (session.emit)(ChatEvent::TextDelta { text: t });
            }
            LlmEvent::Reasoning { text: t } => thought.add(t, &session.emit),
            _ => {}
        })
        .await
        .map_err(|e| {
            if llm_tools::tools_unsupported(&e) {
                format!(
                    "{model} cannot call tools, which the chat needs: pick another chat model ({e})"
                )
            } else {
                e
            }
        })?;
        if !llm::is_oauth(&ep) {
            let out_len = text.len()
                + streamed
                    .tool_calls
                    .iter()
                    .map(|c| c.arguments.len())
                    .sum::<usize>();
            let usd = record_cost(
                host,
                &ep,
                &model,
                streamed.usage.as_ref(),
                body.to_string().len(),
                out_len,
            );
            *cost = Some(cost.unwrap_or(0.0) + usd);
        }
        thought.pause();
        if streamed.thinking_dropped && thinking != llm::Thinking::Off && !thought.ignored {
            thought.ignored = true;
            (session.emit)(ChatEvent::ThinkingIgnored);
        }
        if streamed.cancelled {
            return Ok(Finish::Cancelled);
        }
        if streamed.tool_calls.is_empty() {
            return Ok(Finish::Done);
        }
        if round == MAX_ROUNDS {
            return Err(format!(
                "stopped after {MAX_ROUNDS} tool rounds without an answer; try a narrower request"
            ));
        }
        turns.push(Turn::Assistant {
            text,
            tool_calls: streamed.tool_calls.clone(),
        });
        let mut seen = Vec::new();
        for c in streamed.tool_calls {
            if cancel.is_set() {
                return Ok(Finish::Cancelled);
            }
            let output = match serde_json::from_str::<Value>(&c.arguments) {
                Ok(args) => {
                    let r = session
                        .run_tool(&server, Some(c.id.clone()), &c.name, args)
                        .await;
                    if let Ok(Output {
                        image: Some((mime, b64)),
                        ..
                    }) = &r
                        && sees
                    {
                        seen.push((c.name.clone(), format!("data:{mime};base64,{b64}")));
                    }
                    tool_text(r)
                }
                Err(e) => format!("error: the arguments are not valid JSON ({e})"),
            };
            turns.push(Turn::Tool {
                call_id: c.id,
                output,
            });
        }
        // Tool results carry text only in both wire formats; pictures follow as a user turn.
        if !seen.is_empty() {
            let names: Vec<&str> = seen.iter().map(|(n, _)| n.as_str()).collect();
            turns.push(Turn::User {
                text: format!(
                    "[Images from your tool calls ({}), in order. Look at them, then continue.]",
                    names.join(", ")
                ),
                images: seen.into_iter().map(|(_, u)| u).collect(),
            });
        }
        if session.asked() {
            return Ok(Finish::Done);
        }
    }
    Ok(Finish::Done)
}

/// The thinking of one answer: its text (blocks of several rounds apart by a blank line) and the
/// time spent thinking, counted from a block's first delta to the answer text or the round's end.
#[derive(Default)]
pub struct Thought {
    pub text: String,
    pub ms: u64,
    since: Option<std::time::Instant>,
    /// `ThinkingIgnored` was sent.
    ignored: bool,
}

impl Thought {
    fn add(&mut self, t: String, emit: &Emit) {
        let t = if self.since.is_none() && !self.text.is_empty() {
            format!("\n\n{t}")
        } else {
            t
        };
        self.since.get_or_insert_with(std::time::Instant::now);
        self.text.push_str(&t);
        emit(ChatEvent::ThinkingDelta { text: t });
    }

    fn pause(&mut self) {
        if let Some(s) = self.since.take() {
            self.ms += s.elapsed().as_millis() as u64;
        }
    }
}

/// A tool result as the LLM reads it (images are only for MCP clients).
fn tool_text(r: Result<Output, String>) -> String {
    match r {
        Ok(o) => {
            let t = o.data.to_string();
            if t.len() > RESULT_MAX {
                format!("{}… (cut; narrow the query)", short(&t, RESULT_MAX))
            } else {
                t
            }
        }
        Err(e) => format!("error: {}", keys::redact(&e)),
    }
}

/// One streamed round with the user's credential (a sign-in token is refreshed once after a 401).
async fn stream_round(
    core: &Core,
    ep: &Endpoint,
    body: &Value,
    cancel: &Arc<Cancel>,
    on_event: &mut (dyn FnMut(LlmEvent) + Send),
) -> Result<llm::Streamed, String> {
    let mut force = false;
    loop {
        let key = llm::credential(core, ep, force).await?;
        let mut sent = false;
        let r = llm::stream_full(
            &core.llm.http,
            ep,
            key.as_deref(),
            body,
            cancel.notify.clone(),
            &mut |e| {
                sent = true;
                on_event(e);
            },
        )
        .await;
        match r {
            Err(e) if llm::is_oauth(ep) && !force && !sent && e.contains(": HTTP 401") => {
                force = true
            }
            r => return r.map_err(|e| keys::redact_with(&e, &key.into_iter().collect::<Vec<_>>())),
        }
    }
}

/// Ledger row of one LLM round; returns its USD.
fn record_cost(
    host: &Host,
    ep: &Endpoint,
    model: &str,
    usage: Option<&Value>,
    sent: usize,
    got: usize,
) -> f64 {
    let core = host.core();
    let price = llm::cached_price(core, &ep.id, model);
    let (usd, estimated) = crate::spend::llm_cost(
        usage,
        price,
        ep.is_local(),
        ((sent / 4) as u64, (got / 4) as u64),
    );
    let entry = crate::spend::Entry {
        key: format!("llm:{}", uuid::Uuid::new_v4()),
        at: crate::loras::now(),
        provider: ep.id.clone(),
        model: model.to_owned(),
        category: "text".into(),
        usd,
        estimated,
        source: None,
    };
    match crate::spend::record(&core.db.lock().unwrap(), &entry) {
        Ok(true) => host.emit("spend-changed", ()),
        Ok(false) => {}
        Err(e) => log::warn!("chat spend: {e}"),
    }
    usd
}

/// Claude Code: one CLI process runs the whole tool loop against a chat-scoped MCP server that only
/// lives for this answer, with its own token (the public MCP server may be off).
#[allow(clippy::too_many_arguments)]
async fn claude_answer(
    server: &Server,
    session: &Arc<Session>,
    model: &str,
    system: &str,
    history: &[ChatMessage],
    user: &ChatMessage,
    images: &[String],
    cancel: &Arc<Cancel>,
    thinking: llm::Thinking,
    answer: &mut String,
    thought: &mut Thought,
) -> Result<Finish, String> {
    let core = server.host.core();
    let mut transcript = String::new();
    for m in history {
        let who = if m.role == "user" { "User" } else { "You" };
        transcript.push_str(&format!("{who}: {}\n\n", history_text(m)));
    }
    let text = if transcript.is_empty() {
        history_text(user)
    } else {
        format!(
            "Conversation so far:\n\n{transcript}New message from the user:\n\n{}",
            history_text(user)
        )
    };
    let frame = claude_code::chat_frame(&text, images)?;
    let token = mcp::new_token();
    keys::remember([token.clone()]);
    let listener = mcp::listen(0)
        .await
        .map_err(|e| format!("chat tools: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let scoped = Arc::new(Server {
        shared: Arc::new(Shared::scoped(&server.shared, &token)),
        host: server.host.clone(),
        port,
        version: server.version.clone(),
        chat: Some(session.clone()),
    });
    let (stop, stopped) = tokio::sync::watch::channel(false);
    tokio::spawn(mcp::serve(listener, scoped, stopped));
    let settings = db::settings(&core.db.lock().unwrap()).map_err(|e| e.to_string())?;
    let mut cancelled = false;
    let r = claude_code::run_chat(
        core,
        &settings,
        model,
        system,
        &frame,
        (port, &token),
        MAX_ROUNDS as u32 + 1,
        thinking.cli_effort(),
        cancel.notify.clone(),
        &mut |e| match e {
            LlmEvent::Delta { text } => {
                thought.pause();
                answer.push_str(&text);
                (session.emit)(ChatEvent::TextDelta { text });
            }
            LlmEvent::Reasoning { text } => thought.add(text, &session.emit),
            LlmEvent::Done { cancelled: c, .. } => cancelled = c,
            LlmEvent::Error { .. } => {}
        },
    )
    .await;
    let _ = stop.send(true);
    match r {
        Err(e) if e.contains(claude_code::MAX_TURNS) => Err(format!(
            "stopped after {MAX_ROUNDS} tool rounds without an answer; try a narrower request"
        )),
        Err(e) => Err(e),
        Ok(()) if cancelled || cancel.is_set() => Ok(Finish::Cancelled),
        Ok(()) => Ok(Finish::Done),
    }
}

/* Plan runs */

/// Validates a (possibly edited) plan against the chat's pins and prices it again.
async fn reestimate(s: &Server, chat: &ChatInfo, plan: &Plan) -> Result<Plan, String> {
    let steps = plan.steps.iter().map(|st| st.args.clone()).collect();
    build_plan(
        s,
        &chat.pinned,
        Some(plan.id.clone()),
        &plan.title,
        plan.summary.clone(),
        steps,
        plan.template.clone(),
    )
    .await
}

/// The activity entry of a one-step plan that runs in the core.
fn plan_activity(kind: activity::Kind, plan: &Plan) -> activity::New {
    activity::New {
        kind,
        source: activity::Source::Chat,
        title: Some(plan.title.clone()),
        project: plan.project.clone(),
        request: plan.steps.first().map(|s| Value::Object(s.args.clone())),
        ..Default::default()
    }
}

/// Starts a confirmed plan: one step the Composer's way, several as a chain. Returns the job ids
/// (single step) or the chain run. `progress` gets every change until the plan is finished.
pub async fn run_plan(
    s: &Server,
    plan_id: &str,
    edited: Option<Plan>,
    app: Option<&AppHandle>,
    progress: Arc<dyn Fn(PlanProgress) + Send + Sync>,
) -> Result<PlanProgress, String> {
    let core = s.host.core();
    let (msg, chat) = {
        let conn = core.db.lock().unwrap();
        let msg = message_of_plan(&conn, plan_id)?;
        let chat = info(&conn, &msg.chat_id)?;
        (msg, chat)
    };
    match msg.plan_status.as_deref() {
        Some("running") => return Err("this plan is already running".into()),
        Some("done") => return Err("this plan already ran; ask for a new one".into()),
        _ => {}
    }
    let base = match edited {
        Some(p) if p.id != plan_id => return Err("the edited plan has another id".into()),
        Some(p) => p,
        None => msg.plan.clone().ok_or("the message has no plan")?,
    };
    let mut plan = reestimate(s, &chat, &base).await?;
    if plan.estimate.allowed == Some(false) {
        return Err(plan
            .estimate
            .problem
            .clone()
            .unwrap_or_else(|| "over budget".into()));
    }
    let fonts: Vec<String> = plan.installs.iter().map(|f| f.font.clone()).collect();
    crate::fontsource::install_all(core, &fonts).await?;
    if !fonts.is_empty() {
        s.host.emit("fonts-changed", ());
    }
    let report = |status: &str,
                  job_ids: Vec<String>,
                  assets: Vec<String>,
                  run: Option<&chains::Run>,
                  error: Option<String>| PlanProgress {
        message_id: msg.id.clone(),
        plan_id: plan_id.to_owned(),
        status: status.into(),
        job_ids,
        asset_ids: assets,
        run_id: run.map(|r| r.id.clone()),
        steps: run.map(|r| r.states.clone()),
        error,
    };
    let action = plan.steps[0]
        .args
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("generate");
    let data_step = [
        crate::character_step::OP,
        crate::templates::TEMPLATE_STEP,
        crate::templates::BRAND_STEP,
    ]
    .contains(&action);
    if plan.steps.len() == 1 && data_step {
        set_status(&core.db.lock().unwrap(), &msg.id, "running").map_err(|e| e.to_string())?;
        progress(report("running", Vec::new(), Vec::new(), None, None));
        let work = async {
            if action == crate::character_step::OP {
                crate::character_step::run(&s.host, &s.shared, &plan.steps[0].args).await
            } else {
                apply_data_step(core, &plan.steps[0].args)
            }
        };
        let made = activity::track(
            core,
            None,
            plan_activity(activity::Kind::Chat, &plan),
            activity::Step::new("toolRun").with(json!({ "tool": action })),
            work,
            |_| (activity::State::Done, Vec::new()),
        )
        .await;
        if made.is_ok() {
            s.host.emit("templates-changed", ());
        }
        let status = if made.is_ok() { "done" } else { "failed" };
        save_plan(&core.db.lock().unwrap(), &msg.id, &plan, status, &[])
            .map_err(|e| e.to_string())?;
        let out = report(status, Vec::new(), Vec::new(), None, made.err());
        progress(out.clone());
        return Ok(out);
    }
    let local = plan.steps.len() == 1 && action == "local_edit";
    let editor = plan.steps.len() == 1 && action == crate::editor_step::OP;
    if action == "svg" || local || editor {
        let a = &plan.steps[0].args;
        let text = |k: &str| a.get(k).and_then(Value::as_str).unwrap_or("");
        let prompt = [text("prompt"), text("label"), plan.title.as_str()]
            .into_iter()
            .find(|t| !t.is_empty())
            .unwrap_or_default();
        let made = if editor {
            set_status(&core.db.lock().unwrap(), &msg.id, "running").map_err(|e| e.to_string())?;
            progress(report("running", Vec::new(), Vec::new(), None, None));
            activity::track(
                core,
                None,
                plan_activity(activity::Kind::Edit, &plan),
                activity::Step::new("render"),
                crate::editor_step::run(
                    &s.host,
                    &s.shared,
                    text("source"),
                    a.get("ops").unwrap_or(&Value::Null),
                    plan.project.as_deref(),
                    prompt,
                ),
                |id| (activity::State::Done, vec![id.clone()]),
            )
            .await
        } else if local {
            set_status(&core.db.lock().unwrap(), &msg.id, "running").map_err(|e| e.to_string())?;
            progress(report("running", Vec::new(), Vec::new(), None, None));
            activity::track(
                core,
                None,
                plan_activity(activity::Kind::Edit, &plan),
                activity::Step::new("render"),
                crate::local_edit::run(
                    &s.host,
                    &s.shared,
                    text("source"),
                    a.get("ops").unwrap_or(&Value::Null),
                    plan.project.as_deref(),
                    prompt,
                    a.get("revision_of").and_then(Value::as_str),
                ),
                |id| (activity::State::Done, vec![id.clone()]),
            )
            .await
        } else {
            activity::track(
                core,
                None,
                plan_activity(activity::Kind::Chat, &plan),
                activity::Step::new("toolRun").with(json!({ "tool": "svg" })),
                crate::svg::create(core, text("code"), prompt, plan.project.as_deref()),
                |id| (activity::State::Done, vec![id.clone()]),
            )
            .await
        };
        let (status, assets, error) = match made {
            Ok(id) => ("done", vec![id], None),
            Err(e) => ("failed", Vec::new(), Some(e)),
        };
        {
            let conn = core.db.lock().unwrap();
            save_plan(&conn, &msg.id, &plan, status, &[]).map_err(|e| e.to_string())?;
            link_assets(&conn, &msg.id, &assets).map_err(|e| e.to_string())?;
        }
        let out = report(status, Vec::new(), assets, None, error);
        progress(out.clone());
        return Ok(out);
    }
    let single = plan.steps.len() == 1 && action == "generate";
    if single {
        let p = mcp_tools::plan(s, &bridge_args(&plan.steps[0].args)).await?;
        let ids = mcp_tools::send_jobs(s, CLIENT, &p).await?;
        save_plan(&core.db.lock().unwrap(), &msg.id, &plan, "running", &ids)
            .map_err(|e| e.to_string())?;
        let started = report("running", ids.clone(), Vec::new(), None, None);
        let (host, message_id) = (s.host.clone(), msg.id.clone());
        let started_c = started.clone();
        let follow = async move {
            let (assets, errors) = await_jobs(host.core(), &ids).await;
            let status = if assets.is_empty() { "failed" } else { "done" };
            {
                let conn = host.core().db.lock().unwrap();
                let _ = link_assets(&conn, &message_id, &assets);
                let _ = set_status(&conn, &message_id, status);
            }
            progress(PlanProgress {
                status: status.into(),
                asset_ids: assets,
                error: (!errors.is_empty()).then(|| errors.join("; ")),
                ..started_c
            });
        };
        match app {
            Some(_) => {
                tauri::async_runtime::spawn(follow);
            }
            None => follow.await,
        }
        return Ok(started);
    }
    let app = app.ok_or("multi-step plans need the app")?;
    let steps = chain_steps(s, &plan).await?;
    let run = chains::start(
        app,
        &plan.title,
        steps,
        plan.project.clone(),
        crate::activity::Source::Chat,
    )?;
    plan.run_id = Some(run.id.clone());
    save_plan(&core.db.lock().unwrap(), &msg.id, &plan, "running", &[])
        .map_err(|e| e.to_string())?;
    let started = report("running", Vec::new(), Vec::new(), Some(&run), None);
    let (app2, message_id, run_id) = (app.clone(), msg.id.clone(), run.id.clone());
    let report_c = started.clone();
    tauri::async_runtime::spawn(async move {
        let mut last_states = None;
        loop {
            tokio::time::sleep(Duration::from_millis(1500)).await;
            let core = app2.state::<Core>();
            let Ok(r) = chains::load_run(&core.db.lock().unwrap(), &run_id) else {
                break;
            };
            let finished = r.state != "running" || !chains::is_running(&run_id);
            if last_states.as_ref() != Some(&r.states) || finished {
                let assets: Vec<String> =
                    r.states.iter().flat_map(|s| s.asset_ids.clone()).collect();
                let jobs: Vec<String> = r.states.iter().filter_map(|s| s.job_id.clone()).collect();
                let status = match r.state.as_str() {
                    "running" if !finished => "running",
                    "done" => "done",
                    "cancelled" => "cancelled",
                    _ => "failed",
                };
                {
                    let conn = core.db.lock().unwrap();
                    let _ = link_assets(&conn, &message_id, &assets);
                    let _ = conn.execute(
                        "UPDATE chat_messages SET plan_status = ?2, job_ids = ?3 WHERE id = ?1",
                        params![
                            message_id,
                            status,
                            serde_json::to_string(&jobs).unwrap_or_default()
                        ],
                    );
                }
                let error = r.states.iter().find_map(|s| s.error.clone());
                progress(PlanProgress {
                    status: status.into(),
                    job_ids: jobs,
                    asset_ids: assets,
                    steps: Some(r.states.clone()),
                    error,
                    ..report_c.clone()
                });
                last_states = Some(r.states);
            }
            if finished {
                break;
            }
        }
    });
    Ok(started)
}

/* Commands */

fn server_for(app: &AppHandle, chat: Option<Arc<dyn ChatTools>>) -> Server {
    Server {
        shared: app.state::<mcp::Mcp>().shared.clone(),
        host: Host::App(app.clone()),
        port: 0,
        version: app.package_info().version.to_string(),
        chat,
    }
}

pub fn set_llm(conn: &Connection, id: &str, llm: &LlmChoice) -> Result<(), String> {
    if llm.provider_id.trim().is_empty() {
        return Err("pick a provider".into());
    }
    conn.execute(
        "UPDATE chats SET provider_id = ?2, model = ?3 WHERE id = ?1",
        params![id, llm.provider_id, llm.model],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

fn set_quality(conn: &Connection, id: &str, q: &str) -> Result<(), String> {
    if !QUALITIES.contains(&q) {
        return Err(format!("quality is one of {}", QUALITIES.join(", ")));
    }
    conn.execute(
        "UPDATE chats SET quality = ?2 WHERE id = ?1",
        params![id, q],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

fn set_thinking(conn: &Connection, id: &str, t: &str) -> Result<(), String> {
    if llm::Thinking::parse(t).is_none() {
        return Err("thinking is one of off, low, medium, high, max".into());
    }
    conn.execute(
        "UPDATE chats SET thinking = ?2 WHERE id = ?1",
        params![id, t],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

fn rename(conn: &Connection, id: &str, title: &str) -> Result<(), String> {
    let t = title.trim();
    if t.is_empty() || t.chars().count() > 120 {
        return Err("a chat title needs 1 to 120 characters".into());
    }
    conn.execute("UPDATE chats SET title = ?2 WHERE id = ?1", params![id, t])
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn chats_list(app: AppHandle) -> Result<Vec<ChatInfo>, String> {
    list(&app.state::<Core>().db.lock().unwrap()).map_err(|e| e.to_string())
}

/// Off the main thread: it reads every message.
#[tauri::command(async)]
pub fn chat_search(app: AppHandle, query: String) -> Result<Vec<ChatHit>, String> {
    search(&app.state::<Core>().db.lock().unwrap(), &query).map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatFull {
    pub chat: ChatInfo,
    pub messages: Vec<ChatMessage>,
    pub running: bool,
}

#[tauri::command]
pub fn chat_get(app: AppHandle, id: String) -> Result<ChatFull, String> {
    let core = app.state::<Core>();
    let conn = core.db.lock().unwrap();
    Ok(ChatFull {
        chat: info(&conn, &id)?,
        messages: messages(&conn, &id).map_err(|e| e.to_string())?,
        running: app
            .state::<ChatState>()
            .running
            .lock()
            .unwrap()
            .contains_key(&id),
    })
}

#[tauri::command]
pub fn chat_create(
    app: AppHandle,
    title: Option<String>,
    llm: Option<LlmChoice>,
) -> Result<ChatInfo, String> {
    create(
        &app.state::<Core>().db.lock().unwrap(),
        title.as_deref(),
        llm.as_ref(),
    )
}

#[tauri::command]
pub fn chat_rename(app: AppHandle, id: String, title: String) -> Result<(), String> {
    rename(&app.state::<Core>().db.lock().unwrap(), &id, &title)
}

/// The prompt AI's "chat-title" answer for a new chat (run by the frontend through `llm_chat`, which
/// also books its cost). Returns the title when it was applied.
#[tauri::command]
pub fn chat_title_apply(
    app: AppHandle,
    id: String,
    expected: String,
    answer: String,
) -> Result<Option<String>, String> {
    let Some(title) = clean_title(&answer) else {
        return Ok(None);
    };
    let core = app.state::<Core>();
    let conn = core.db.lock().unwrap();
    Ok(apply_ai_title(&conn, &id, &expected, &title)?.then_some(title))
}

#[tauri::command]
pub fn chat_delete(app: AppHandle, id: String) -> Result<(), String> {
    if let Some(c) = app.state::<ChatState>().running.lock().unwrap().get(&id) {
        c.cancel();
    }
    delete(&mut app.state::<Core>().db.lock().unwrap(), &id).map_err(|e| e.to_string())
}

/// Model, quality preference, thinking and pinned models of a chat; only the given ones change.
#[tauri::command]
pub fn chat_set_llm(
    app: AppHandle,
    id: String,
    llm: Option<LlmChoice>,
    quality: Option<String>,
    thinking: Option<String>,
    pinned: Option<Map<String, Value>>,
) -> Result<ChatInfo, String> {
    let core = app.state::<Core>();
    let conn = core.db.lock().unwrap();
    info(&conn, &id)?;
    if let Some(l) = &llm {
        set_llm(&conn, &id, l)?;
    }
    if let Some(q) = &quality {
        set_quality(&conn, &id, q)?;
    }
    if let Some(t) = &thinking {
        set_thinking(&conn, &id, t)?;
    }
    if let Some(p) = &pinned {
        if p.values().any(|v| !v.is_string()) {
            return Err("pinned models are model ids".into());
        }
        conn.execute(
            "UPDATE chats SET pinned = ?2 WHERE id = ?1",
            params![id, Value::Object(p.clone()).to_string()],
        )
        .map_err(|e| e.to_string())?;
    }
    info(&conn, &id)
}

#[tauri::command]
pub async fn chat_send(
    app: AppHandle,
    req: SendRequest,
    on_event: Channel<ChatEvent>,
) -> Result<(), String> {
    let cancel = Arc::new(Cancel::default());
    {
        let state = app.state::<ChatState>();
        let mut running = state.running.lock().unwrap();
        if running.contains_key(&req.chat_id) {
            return Err("this chat is still answering".into());
        }
        running.insert(req.chat_id.clone(), cancel.clone());
    }
    let emit: Emit = Arc::new(move |e| {
        let _ = on_event.send(e);
    });
    let server = server_for(&app, None);
    let chat_id = req.chat_id.clone();
    let r = send(
        &server.host,
        server.shared.clone(),
        &server.version,
        req,
        cancel,
        emit,
    )
    .await;
    app.state::<ChatState>()
        .running
        .lock()
        .unwrap()
        .remove(&chat_id);
    r
}

#[tauri::command]
pub fn chat_cancel(app: AppHandle, chat_id: String) {
    if let Some(c) = app
        .state::<ChatState>()
        .running
        .lock()
        .unwrap()
        .get(&chat_id)
    {
        c.cancel();
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanIn {
    pub id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub summary: Option<String>,
    pub steps: Vec<Map<String, Value>>,
    /// With no steps, the plan is expanded again from this template (a slot changed on the card).
    #[serde(default)]
    pub template: Option<crate::templates::TemplateUse>,
}

/// Prices an edited plan again (nothing is stored or started).
#[tauri::command]
pub async fn chat_plan_estimate(
    app: AppHandle,
    chat_id: String,
    plan: PlanIn,
) -> Result<Plan, String> {
    let chat = info(&app.state::<Core>().db.lock().unwrap(), &chat_id)?;
    let s = server_for(&app, None);
    let steps = plan
        .steps
        .into_iter()
        .map(|mut st| {
            // The UI sends steps back as it got them (`{args, quote}`).
            match st.remove("args") {
                Some(Value::Object(a)) => a,
                _ => st,
            }
        })
        .collect::<Vec<_>>();
    match plan.template {
        Some(t) if steps.is_empty() => {
            template_plan(
                &s,
                &chat.pinned,
                plan.id,
                Some(&plan.title),
                plan.summary,
                &t.id,
                t.brand.as_deref(),
                t.vars,
                t.overrides,
                Some(&chat.quality),
            )
            .await
        }
        t => {
            build_plan(
                &s,
                &chat.pinned,
                plan.id,
                &plan.title,
                plan.summary,
                steps,
                t,
            )
            .await
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateRun {
    pub template: String,
    #[serde(default)]
    pub brand: Option<String>,
    #[serde(default)]
    pub vars: Map<String, Value>,
    #[serde(default)]
    pub overrides: Map<String, Value>,
}

/// The plan of a template run from the Templates tab (expanded, validated, priced; nothing starts).
#[tauri::command]
pub async fn template_plan_cmd(app: AppHandle, req: TemplateRun) -> Result<Plan, String> {
    let s = server_for(&app, None);
    template_plan(
        &s,
        &Map::new(),
        None,
        None,
        None,
        &req.template,
        req.brand.as_deref(),
        req.vars,
        req.overrides,
        None,
    )
    .await
}

/// Runs a template from the Templates tab without the LLM: the same expansion and validation as a
/// chat plan, then a chain (results go to the timeline and library; progress via `chain-event`).
#[tauri::command]
pub async fn template_run(app: AppHandle, req: TemplateRun) -> Result<chains::Run, String> {
    let plan = template_plan_cmd(app.clone(), req).await?;
    if plan.estimate.allowed == Some(false) {
        return Err(plan
            .estimate
            .problem
            .unwrap_or_else(|| "over budget".into()));
    }
    let s = server_for(&app, None);
    let steps = chain_steps(&s, &plan).await?;
    chains::start(
        &app,
        &plan.title,
        steps,
        plan.project,
        crate::activity::Source::Chain,
    )
}

/// Runs a plan the user confirmed, optionally as edited; progress goes to `on_event`.
#[tauri::command]
pub async fn chat_plan_run(
    app: AppHandle,
    plan_id: String,
    edited_plan: Option<Plan>,
    on_event: Channel<PlanProgress>,
) -> Result<PlanProgress, String> {
    let s = server_for(&app, None);
    let progress: Arc<dyn Fn(PlanProgress) + Send + Sync> = Arc::new(move |p| {
        let _ = on_event.send(p);
    });
    run_plan(&s, &plan_id, edited_plan, Some(&app), progress).await
}

/// Cancels a running plan: its router jobs, or its chain.
#[tauri::command]
pub async fn chat_plan_cancel(app: AppHandle, plan_id: String) -> Result<(), String> {
    let core = app.state::<Core>();
    let msg = message_of_plan(&core.db.lock().unwrap(), &plan_id)?;
    if let Some(run) = msg.plan.as_ref().and_then(|p| p.run_id.clone()) {
        chains::chain_cancel(run);
        return Ok(());
    }
    for id in &msg.job_ids {
        let _ = jobs::job_cancel(app.clone(), id.clone()).await;
    }
    set_status(&core.db.lock().unwrap(), &msg.id, "cancelled").map_err(|e| e.to_string())
}

/// Links results made outside a plan run (the "Edit design" dialog) to a chat message.
#[tauri::command]
pub fn chat_link_assets(
    app: AppHandle,
    message_id: String,
    asset_ids: Vec<String>,
) -> Result<(), String> {
    let core = app.state::<Core>();
    let conn = core.db.lock().unwrap();
    message(&conn, &message_id)?;
    link_assets(&conn, &message_id, &asset_ids).map_err(|e| e.to_string())
}

/// Where an asset came from in the chat (`[chatId, messageId]`), if it did.
#[tauri::command]
pub fn chat_asset_origin(
    app: AppHandle,
    asset_id: String,
) -> Result<Option<(String, String)>, String> {
    origin_of(&app.state::<Core>().db.lock().unwrap(), &asset_id).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests;
