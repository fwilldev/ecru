//! Text-model capabilities from models.dev (MIT, public, no key) for provider model lists that
//! leave vision, tools, reasoning or the context window open. The subset in
//! `config/models-dev.json` is bundled (`pnpm models:update`); the full list refreshes at most once a
//! day from models.dev into app data. A provider's own flag always wins: only `None` is filled.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::llm::LlmModel;

const BUNDLED: &str = include_str!("../../config/models-dev.json");
const REMOTE: &str = "https://models.dev/api.json";
const EVERY: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct Caps {
    vision: Option<bool>,
    tools: Option<bool>,
    reasoning: Option<bool>,
    context: Option<u64>,
}

fn caps_of(m: &Value) -> Caps {
    let input = m.pointer("/modalities/input").and_then(Value::as_array);
    Caps {
        // `attachment` alone may mean PDFs; the input modalities say "image" when it sees images.
        vision: input
            .map(|a| a.iter().any(|x| x.as_str() == Some("image")))
            .or_else(|| m["attachment"].as_bool()),
        tools: m["tool_call"].as_bool(),
        reasoning: m["reasoning"].as_bool(),
        context: m.pointer("/limit/context").and_then(Value::as_u64),
    }
}

/// "anthropic/claude-sonnet-4.5" and "Anthropic: Claude Sonnet 4.5" → "claude-sonnet-4-5".
fn norm(s: &str) -> String {
    let s = s.to_lowercase();
    let s = s.rsplit('/').next().unwrap_or(&s);
    let s = s.split_once(": ").map_or(s, |(_, r)| r);
    // OpenRouter variants of the same model; ":8b"-style tags stay (sizes differ in vision).
    let s = [
        ":free",
        ":beta",
        ":nitro",
        ":floor",
        ":online",
        ":exacto",
        ":extended",
    ]
    .iter()
    .find_map(|t| s.strip_suffix(t))
    .unwrap_or(s);
    s.split(|c: char| !c.is_ascii_alphanumeric() && c != ':')
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

/// Fields all entries agree on; disagreement leaves the field unknown, the context is the smallest.
fn agreed(all: &[Caps]) -> Caps {
    let same = |f: fn(&Caps) -> Option<bool>| {
        let mut vals = all.iter().filter_map(f);
        let first = vals.next()?;
        vals.all(|v| v == first).then_some(first)
    };
    Caps {
        vision: same(|c| c.vision),
        tools: same(|c| c.tools),
        reasoning: same(|c| c.reasoning),
        context: all.iter().filter_map(|c| c.context).min(),
    }
}

#[derive(Default)]
struct Index {
    /// Ecru provider id → models.dev provider id.
    map: HashMap<String, String>,
    exact: HashMap<(String, String), Caps>,
    by_key: HashMap<String, Vec<Caps>>,
}

impl Index {
    fn add(&mut self, md: &str, id: &str, m: &Value) {
        let out = m.pointer("/modalities/output").and_then(Value::as_array);
        if out.is_some_and(|o| !o.iter().any(|x| x.as_str() == Some("text"))) {
            return;
        }
        let c = caps_of(m);
        self.exact.insert((md.to_owned(), id.to_owned()), c);
        let mut keys = vec![norm(id)];
        if let Some(name) = m["name"].as_str() {
            keys.push(norm(name));
        }
        keys.dedup();
        for k in keys {
            self.by_key.entry(k).or_default().push(c);
        }
    }

    /// From the bundled subset (`providers` + `models`) and, when given, the full models.dev list.
    fn build(bundled: &Value, full: Option<&Value>) -> Self {
        let mut ix = Index {
            map: serde_json::from_value(bundled["provider_map"].clone()).unwrap_or_default(),
            ..Self::default()
        };
        match full {
            Some(full) => {
                let makers = bundled["makers"].as_array().cloned().unwrap_or_default();
                let mut wanted: Vec<String> = ix.map.values().cloned().collect();
                wanted.extend(makers.iter().filter_map(|m| m.as_str().map(str::to_owned)));
                wanted.sort();
                wanted.dedup();
                for md in &wanted {
                    if let Some(models) = full[md.as_str()]["models"].as_object() {
                        for (id, m) in models {
                            ix.add(md, id, m);
                        }
                    }
                }
            }
            None => {
                let models = &bundled["models"];
                for (md, keys) in bundled["providers"].as_object().into_iter().flatten() {
                    for key in keys
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                    {
                        // "<id>@<provider>": this provider's entry differs from the id's first one.
                        let id = key.rsplit_once('@').map_or(key, |(id, _)| id);
                        ix.add(md, id, &models[key]);
                    }
                }
            }
        }
        ix
    }

    /// Same provider + id first, then any listed model with the same normalised id or name.
    fn lookup(&self, provider: &str, m: &LlmModel) -> Caps {
        let exact = self
            .map
            .get(provider)
            .and_then(|md| self.exact.get(&(md.clone(), m.id.clone())))
            .copied()
            .unwrap_or_default();
        let fuzzy = [norm(&m.id), norm(&m.name)]
            .iter()
            .find_map(|k| self.by_key.get(k))
            .map(|all| agreed(all))
            .unwrap_or_default();
        Caps {
            vision: exact.vision.or(fuzzy.vision),
            tools: exact.tools.or(fuzzy.tools),
            reasoning: exact.reasoning.or(fuzzy.reasoning),
            context: exact.context.or(fuzzy.context),
        }
    }
}

/// Fills the flags the provider's list leaves open and names them in `filled`.
fn fill_with(ix: &Index, provider: &str, models: &mut [LlmModel]) {
    for m in models {
        let c = ix.lookup(provider, m);
        let mut names = Vec::new();
        for (field, v, name) in [
            (&mut m.vision, c.vision, "vision"),
            (&mut m.tools, c.tools, "tools"),
            (&mut m.reasoning, c.reasoning, "reasoning"),
        ] {
            if field.is_none() && v.is_some() {
                *field = v;
                names.push(name.to_owned());
            }
        }
        if m.context.is_none() && c.context.is_some() {
            m.context = c.context;
            names.push("context".to_owned());
        }
        m.filled.extend(names);
    }
}

static INDEX: Mutex<Option<Arc<Index>>> = Mutex::new(None);

fn cache_file(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|d| d.join("models-dev.json"))
}

fn modified_unix(p: &Path) -> Option<u64> {
    let t = std::fs::metadata(p).and_then(|m| m.modified()).ok()?;
    t.duration_since(UNIX_EPOCH).ok().map(|d| d.as_secs())
}

/// The bundled subset, plus the cached full list when it is newer than the bundle.
fn load(cache: Option<&Path>) -> Index {
    let bundled: Value = serde_json::from_str(BUNDLED).unwrap_or(Value::Null);
    let full = cache
        .filter(|p| modified_unix(p) > bundled["fetched_unix"].as_u64())
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .filter(|v| v["openrouter"]["models"].is_object());
    Index::build(&bundled, full.as_ref())
}

fn is_stale(marker: &Path) -> bool {
    std::fs::metadata(marker)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| SystemTime::now().duration_since(t).ok())
        .is_none_or(|age| age >= EVERY)
}

/// Fetches models.dev at most once a day; a new file takes effect with the next model list.
async fn refresh(cache: PathBuf) {
    let marker = cache.with_extension("checked");
    if !is_stale(&marker) {
        return;
    }
    if let Some(dir) = cache.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(&marker, "");
    let fetched = async {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .ok()?;
        let res = client.get(REMOTE).send().await.ok()?;
        let text = res.error_for_status().ok()?.text().await.ok()?;
        let v: Value = serde_json::from_str(&text).ok()?;
        v["openrouter"]["models"].is_object().then_some(text)
    }
    .await;
    if let Some(text) = fetched
        && std::fs::write(&cache, text).is_ok()
    {
        *INDEX.lock().unwrap() = None;
    }
}

/// Fills open capability flags of a provider's model list; starts the daily refresh.
pub fn fill(app: &AppHandle, provider: &str, models: &mut [LlmModel]) {
    let cache = cache_file(app);
    if let Some(c) = cache.clone() {
        tauri::async_runtime::spawn(refresh(c));
    }
    let ix = {
        let mut slot = INDEX.lock().unwrap();
        slot.get_or_insert_with(|| Arc::new(load(cache.as_deref())))
            .clone()
    };
    fill_with(&ix, provider, models);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn model(id: &str, name: &str) -> LlmModel {
        LlmModel {
            id: id.into(),
            name: name.into(),
            vision: None,
            price: None,
            tools: None,
            reasoning: None,
            context: None,
            filled: vec![],
        }
    }

    #[test]
    fn norm_joins_id_and_name_spellings() {
        assert_eq!(norm("anthropic/claude-sonnet-4.5"), "claude-sonnet-4-5");
        assert_eq!(norm("Anthropic: Claude Sonnet 4.5"), "claude-sonnet-4-5");
        assert_eq!(norm("deepseek/deepseek-r1:free"), "deepseek-r1");
        assert_eq!(norm("gemma3:4b"), "gemma3:4b");
    }

    #[test]
    fn bundled_subset_is_usable() {
        let v: Value = serde_json::from_str(BUNDLED).unwrap();
        assert!(v["fetched_unix"].as_u64().is_some());
        let ix = Index::build(&v, None);
        assert!(ix.map.contains_key("openrouter"));
        assert!(ix.exact.len() > 500, "{}", ix.exact.len());
    }

    fn index() -> Index {
        let bundled = json!({
            "provider_map": {"nanogpt": "nano-gpt", "openai": "openai"},
            "providers": {
                "nano-gpt": ["acme/chat-1", "acme/chat-2@nano-gpt"],
                "openai": ["acme/chat-2", "lone-1"],
            },
            "models": {
                "acme/chat-1": {"name": "Chat 1", "attachment": true, "tool_call": true, "reasoning": false,
                                "modalities": {"input": ["text", "image"]}, "limit": {"context": 128000}},
                "acme/chat-2": {"name": "Chat 2", "tool_call": true},
                "acme/chat-2@nano-gpt": {"name": "Chat 2", "tool_call": false},
                "lone-1": {"name": "Lone", "tool_call": true, "modalities": {"input": ["text"]}},
            }
        });
        Index::build(&bundled, None)
    }

    #[test]
    fn fills_only_open_flags_and_names_them() {
        let ix = index();
        let mut m = vec![model("acme/chat-1", "Chat 1")];
        m[0].tools = Some(false);
        fill_with(&ix, "nanogpt", &mut m);
        // The provider's explicit `false` stays; the rest comes from models.dev.
        assert_eq!(m[0].tools, Some(false));
        assert_eq!(m[0].vision, Some(true));
        assert_eq!(m[0].reasoning, Some(false));
        assert_eq!(m[0].context, Some(128_000));
        assert_eq!(m[0].filled, ["vision", "reasoning", "context"]);
    }

    #[test]
    fn same_provider_beats_other_providers_and_disagreement_stays_unknown() {
        let ix = index();
        let mut nano = vec![model("acme/chat-2", "Chat 2")];
        fill_with(&ix, "nanogpt", &mut nano);
        assert_eq!(nano[0].tools, Some(false));
        // Another provider: by normalised id, where openai and nano-gpt disagree.
        let mut other = vec![model("vendor/chat-2", "Chat 2")];
        fill_with(&ix, "groq", &mut other);
        assert_eq!(other[0].tools, None);
        assert!(other[0].filled.is_empty());
        // By name when the id is unknown.
        let mut by_name = vec![model("x-123", "Lone")];
        fill_with(&ix, "custom", &mut by_name);
        assert_eq!(by_name[0].tools, Some(true));
        assert_eq!(by_name[0].vision, Some(false));
    }

    #[test]
    fn full_list_is_read_per_mapped_provider() {
        let bundled = json!({"provider_map": {"openrouter": "openrouter"}, "makers": ["zai"]});
        let full = json!({
            "openrouter": {"models": {"z/glm-9": {"name": "GLM 9", "tool_call": true,
                "modalities": {"input": ["text"], "output": ["text"]}}}},
            "zai": {"models": {"glm-9-image": {"name": "GLM 9 Image",
                "modalities": {"input": ["text"], "output": ["image"]}}}},
            "elsewhere": {"models": {"other": {"tool_call": true}}},
        });
        let ix = Index::build(&bundled, Some(&full));
        assert_eq!(ix.exact.len(), 1);
        let mut m = vec![model("z/glm-9", "GLM 9")];
        fill_with(&ix, "openrouter", &mut m);
        assert_eq!(m[0].tools, Some(true));
    }
}
