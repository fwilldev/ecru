use super::*;
use crate::mcp::fake::Fake;
use std::path::Path;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// A core without a router or window (the router "is not running").
fn test_core(dir: &Path) -> Core {
    core_with(dir, &dir.join("none"))
}

fn core_with(dir: &Path, providers: &Path) -> Core {
    let home = dir.join("router");
    std::fs::create_dir_all(&home).unwrap();
    let reg =
        crate::providers::Registry::discover(providers, &dir.join("none2"), false, &|_: &Path| {
            Ok(String::new())
        });
    let keys = Arc::new(crate::keys::KeyStore::file(dir.join("keys.json")));
    Core {
        keys,
        registry: std::sync::RwLock::new(Arc::new(reg)),
        engines: std::sync::RwLock::new(Default::default()),
        paths: crate::Paths {
            builtin: dir.join("none"),
            user: dir.join("providers"),
            router_home: home.clone(),
            binary: dir.join("no-router"),
        },
        catalog: crate::catalog::Cache::new(dir.join("catalog")),
        provider_http: reqwest::Client::new(),
        sidecar: crate::sidecar::Sidecar::start(crate::sidecar::Config {
            binary: dir.join("no-router"),
            home: home.clone(),
            log_file: dir.join("router.log"),
            clear_env: Box::new(Vec::new),
            env: Box::new(Vec::new),
        }),
        ffmpeg: crate::ffmpeg::detect(),
        http: reqwest::Client::new(),
        media: crate::media::Media::new(&home),
        jobs: Default::default(),
        library: Default::default(),
        log_dir: dir.join("logs"),
        pending_update: tokio::sync::Mutex::new(None),
        db: std::sync::Mutex::new(db::open(&dir.join("app.db")).unwrap()),
        llm: llm::LlmState::new(),
        data: dir.to_owned(),
        loras: Default::default(),
        comfy_http: crate::comfyui::client(),
        comfy_info: Default::default(),
        comfy_ws: Default::default(),
        local_env: Default::default(),
        activity: Default::default(),
    }
}

/// The window's answers: two mock models; `mock:bad` is unknown; references become `{{asset:…}}`.
fn answer(op: &str, args: &Value) -> Result<Value, String> {
    match op {
        "list_models" => Ok(json!({ "total": 2, "models": [
            { "id": "mock:mock/still-fast", "name": "Mock Still Fast", "tasks": ["text-to-image", "image-to-image"], "price": { "usd": 0.002, "unit": "image" } },
            { "id": "mock:mock/clip", "name": "Mock Clip", "tasks": ["image-to-video"], "price": { "usd": 0.01, "unit": "video" } },
        ] })),
        "list_characters" => Ok(json!({ "characters": [] })),
        "preview_design" => Ok(json!({
            "image": "data:image/jpeg;base64,/9j/AA==",
            "layout": { "width": 1080, "height": 1350, "layers": [
                { "id": "headline", "op": "text", "lines": ["Hallo"], "problems": ["weak contrast against the area behind it"] }
            ] },
            "ops": args["ops"],
        })),
        "local_edit" => Ok(
            json!({ "assetId": format!("edited-{}", args["source"].as_str().unwrap_or_default()) }),
        ),
        "character" => {
            Ok(json!({ "id": format!("id-{}", args["character"].as_str().unwrap_or_default()) }))
        }
        // The editor's answers: `fill` is paid (FLUX Fill on fal), selections run locally.
        "editor_quote" => {
            let fills = args["ops"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|o| o["action"] == "fill")
                .count();
            let paid: Vec<Value> = (0..fills)
                .map(|_| json!({ "op": 2, "action": "fill", "model": "fal:fal-ai/flux-pro/v1/fill", "name": "FLUX.1 Fill [pro]", "provider": "fal", "usd": 0.05 }))
                .collect();
            Ok(json!({ "paid": paid, "totalUsd": 0.05 * fills as f64, "unknown": false }))
        }
        "editor_get" => Ok(
            json!({ "assetId": args["asset_id"], "width": 1024, "height": 768,
            "layers": [{ "id": "bg", "name": "Background", "kind": "raster" }], "selection": null,
            "actions": { "fill": { "available": true, "models": [{ "id": "fal:fal-ai/flux-pro/v1/fill", "free": false, "usd": 0.05 }] } } }),
        ),
        "editor_preview" => Ok(json!({ "image": "data:image/jpeg;base64,/9j/AA==",
            "layers": [{ "id": "t1", "name": "Sale", "kind": "text" }, { "id": "bg", "name": "Background", "kind": "raster" }],
            "selection": { "x": 100, "y": 80, "w": 400, "h": 500, "coveragePct": 22.5 }, "skipped": [] })),
        "editor_step" => Ok(json!({
            "assetId": format!("doc-of-{}", args["source"].as_str().unwrap_or_default()),
            "docId": "d-1",
        })),
        "prepare_generate" => {
            // `auto` as the window resolves it: the mock model for the task.
            let model = match args["model"].as_str().unwrap_or_default() {
                "auto" if args["task"].as_str().is_some_and(|t| t.contains("video")) => {
                    "mock:mock/clip"
                }
                "auto" => "mock:mock/still-fast",
                m => m,
            };
            let Some(m) = model.strip_prefix("mock:").filter(|m| *m != "bad") else {
                return Err(format!(
                    "model {model} is not available (no key, hidden, or unknown); see list_models"
                ));
            };
            let refs = strings(&args["references"]);
            let image: Vec<Value> = refs
                .iter()
                .map(|r| json!(format!("{{{{asset:{r}}}}}")))
                .collect();
            let mut input = json!({ "prompt": args["prompt"] });
            if !image.is_empty() {
                input["image"] = json!(image);
            }
            Ok(json!({
                "request": { "provider": "mock", "model": m, "input": input,
                    "estimatedCostUsd": if m == "mock/clip" { 0.01 } else { 0.002 }, "project": "Chat Test",
                    "threads": refs.iter().map(|r| json!({ "sourceAssetId": r, "role": "first", "slotField": "image" })).collect::<Vec<_>>() },
                "count": args["count"].as_u64().unwrap_or(1),
                "tags": [],
                "model": { "id": model, "name": m, "content": "filtered" },
                "floor": false,
                "priceSource": "catalog",
            }))
        }
        _ => Err(format!("unexpected op {op}")),
    }
}

fn host(dir: &Path) -> Host {
    Host::Test(Arc::new(Fake {
        core: test_core(dir),
        answer: Box::new(answer),
    }))
}

#[derive(Clone)]
enum Reply {
    Sse(String),
    Status(u16, String),
    Stall,
}

fn text(t: &str) -> Reply {
    Reply::Sse(format!(
        "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
        json!({ "choices": [{ "delta": { "content": t } }] }),
        json!({ "choices": [{ "delta": {}, "finish_reason": "stop" }], "usage": { "prompt_tokens": 100, "completion_tokens": 10, "cost": 0.0001 } })
    ))
}

/// A tool call whose arguments arrive in two pieces.
fn tool(id: &str, name: &str, args: Value) -> Reply {
    let a = args.to_string();
    let (x, y) = a.split_at(a.len() / 2);
    Reply::Sse(format!(
        "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
        json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "id": id, "type": "function", "function": { "name": name, "arguments": x } }] } }] }),
        json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "function": { "arguments": y } }] }, "finish_reason": "tool_calls" }] })
    ))
}

/// An OpenAI-compatible chat server answering requests with `replies` in order (the last repeats);
/// returns the base URL and the request bodies it got.
async fn mock_llm(replies: Vec<Reply>) -> (String, Arc<Mutex<Vec<Value>>>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let bodies: Arc<Mutex<Vec<Value>>> = Arc::default();
    let got = bodies.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut s, _)) = listener.accept().await else {
                return;
            };
            let got = got.clone();
            let replies = replies.clone();
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut chunk = [0u8; 8192];
                let body = loop {
                    let n = s.read(&mut chunk).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                    let text = String::from_utf8_lossy(&buf).to_string();
                    if let Some(h) = text.find("\r\n\r\n") {
                        let len = text[..h]
                            .lines()
                            .find_map(|l| {
                                l.to_lowercase()
                                    .strip_prefix("content-length:")
                                    .map(|v| v.trim().parse::<usize>().unwrap())
                            })
                            .unwrap_or(0);
                        if buf.len() >= h + 4 + len {
                            break text[h + 4..].to_owned();
                        }
                    }
                };
                let i = {
                    let mut g = got.lock().unwrap();
                    g.push(serde_json::from_str(&body).unwrap_or(Value::Null));
                    g.len() - 1
                };
                let reply = replies.get(i).or(replies.last()).cloned().unwrap();
                match reply {
                    Reply::Sse(sse) => {
                        let _ = s.write_all(format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n{sse}").as_bytes()).await;
                    }
                    Reply::Status(code, body) => {
                        let _ = s.write_all(format!("HTTP/1.1 {code} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()).as_bytes()).await;
                    }
                    Reply::Stall => {
                        let _ = s.write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"Thinking\"}}]}\n\n").await;
                        tokio::time::sleep(Duration::from_secs(30)).await;
                    }
                }
            });
        }
    });
    (base, bodies)
}

/// A chat whose model is a keyless local endpoint at `base`.
fn chat_at(core: &Core, base: &str) -> ChatInfo {
    let conn = core.db.lock().unwrap();
    let ep = db::add_llm_endpoint(&conn, "Mock LLM", &format!("{base}/v1")).unwrap();
    create(
        &conn,
        None,
        Some(&LlmChoice {
            provider_id: ep,
            model: "mock-chat".into(),
        }),
    )
    .unwrap()
}

async fn run(h: &Host, chat: &ChatInfo, text: &str, cancel: Arc<Cancel>) -> Vec<ChatEvent> {
    let events: Arc<Mutex<Vec<ChatEvent>>> = Arc::default();
    let sink = events.clone();
    let emit: Emit = Arc::new(move |e| sink.lock().unwrap().push(e));
    let req = SendRequest {
        chat_id: chat.id.clone(),
        text: text.into(),
        attachments: Vec::new(),
        llm: None,
        quality: None,
        thinking: None,
        selected: Vec::new(),
        preferences: Vec::new(),
    };
    send(
        h,
        Arc::new(Shared::default()),
        "0.0.0-test",
        req,
        cancel,
        emit,
    )
    .await
    .unwrap();
    events.lock().unwrap().clone()
}

fn valid_plan() -> Value {
    json!({ "title": "Red lantern", "summary": "One still.", "steps": [
        { "action": "generate", "task": "text-to-image", "model": "mock:mock/still-fast",
          "reason": "cheap and good at simple stills", "prompt": "a red paper lantern", "count": 2 }
    ] })
}

#[test]
fn chat_tools_are_the_read_tools_plus_plan_and_ask() {
    let names: Vec<String> = mcp_tools::chat_definitions()
        .iter()
        .filter_map(|t| t["name"].as_str().map(str::to_owned))
        .collect();
    assert_eq!(
        names,
        [
            "list_models",
            "estimate_cost",
            "get_job",
            "search_library",
            "get_asset",
            "list_characters",
            "list_templates",
            "get_template",
            "list_brands",
            "get_brand",
            "list_fonts",
            "search_fonts",
            "get_design",
            "preview_design",
            "get_document",
            "preview_document",
            "list_projects",
            "propose_plan",
            "ask_user"
        ]
    );
    for paid_or_writing in ["generate", "tag_asset", "spend_status", "edit_document"] {
        assert!(!mcp_tools::in_scope(Scope::Chat, paid_or_writing));
        assert!(mcp_tools::validate_in(Scope::Chat, paid_or_writing, &json!({})).is_err());
    }
    // The public server gets the read-only template tools, no chat-only ones.
    assert!(!mcp_tools::in_scope(Scope::Mcp, "propose_plan"));
    assert_eq!(mcp_tools::definitions().len(), 20);
    assert!(mcp_tools::validate_in(Scope::Chat, "propose_plan", &valid_plan()).is_ok());
    assert!(
        mcp_tools::validate_in(
            Scope::Chat,
            "list_models",
            &json!({ "task": "remove-background" })
        )
        .is_ok()
    );
    assert!(
        mcp_tools::validate_in(
            Scope::Mcp,
            "list_models",
            &json!({ "task": "remove-background" })
        )
        .is_err()
    );
    let e = mcp_tools::validate_in(
        Scope::Chat,
        "ask_user",
        &json!({ "question": "Which?", "choices": ["a", "b", "c", "d", "e"] }),
    )
    .unwrap_err();
    assert!(e.contains("/choices"), "{e}");
}

#[tokio::test]
async fn a_tool_round_trip_ends_in_a_proposed_plan() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let (base, bodies) = mock_llm(vec![
        tool("call_1", "list_models", json!({ "task": "text-to-image" })),
        tool("call_2", "propose_plan", valid_plan()),
        text("One still with Mock Still Fast, about 0.004 USD."),
    ])
    .await;
    let chat = chat_at(h.core(), &base);
    let events = run(
        &h,
        &chat,
        "Make me a red paper lantern, twice",
        Arc::new(Cancel::default()),
    )
    .await;

    let kinds: Vec<&str> = events
        .iter()
        .map(|e| match e {
            ChatEvent::Started { .. } => "started",
            ChatEvent::Title { .. } => "title",
            ChatEvent::TextDelta { .. } => "text",
            ChatEvent::ThinkingDelta { .. } => "thinking",
            ChatEvent::ThinkingIgnored => "ignored",
            ChatEvent::ToolCall { .. } => "call",
            ChatEvent::ToolResult { ok: true, .. } => "ok",
            ChatEvent::ToolResult { ok: false, .. } => "failed",
            ChatEvent::Plan { .. } => "plan",
            ChatEvent::AskUser { .. } => "ask",
            ChatEvent::Done { .. } => "done",
            ChatEvent::Error { .. } => "error",
        })
        .collect();
    assert_eq!(
        kinds,
        [
            "title", "started", "call", "ok", "call", "plan", "ok", "text", "done"
        ],
        "{events:?}"
    );
    let ChatEvent::Plan { plan } = &events[5] else {
        unreachable!()
    };
    assert_eq!(plan.steps[0].quote.count, 2);
    assert_eq!(plan.estimate.total_usd, 0.004);
    assert_eq!(plan.project.as_deref(), Some("Chat Test"));

    let sent = bodies.lock().unwrap().clone();
    assert_eq!(sent.len(), 3);
    let tools: Vec<&str> = sent[0]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["function"]["name"].as_str())
        .collect();
    assert!(
        tools.contains(&"propose_plan") && !tools.contains(&"generate"),
        "{tools:?}"
    );
    assert!(
        sent[0]["messages"][0]["content"]
            .as_str()
            .unwrap()
            .contains("Quality preference: balanced")
    );
    // Round 2 carries the call and its result back.
    let msgs = sent[1]["messages"].as_array().unwrap();
    assert_eq!(msgs[2]["tool_calls"][0]["function"]["name"], "list_models");
    assert_eq!(msgs[3]["role"], "tool");
    assert_eq!(msgs[3]["tool_call_id"], "call_1");
    assert!(
        msgs[3]["content"]
            .as_str()
            .unwrap()
            .contains("mock:mock/still-fast")
    );

    let conn = h.core().db.lock().unwrap();
    let stored = messages(&conn, &chat.id).unwrap();
    assert_eq!(stored.len(), 2);
    assert_eq!(stored[1].plan_status.as_deref(), Some("proposed"));
    assert_eq!(stored[1].content.tool_calls.len(), 2);
    assert!(stored[1].content.text.starts_with("One still"));
    // Three ledger rounds; a local server is free even when it reports a cost.
    assert_eq!(stored[1].cost_usd, Some(0.0));
    assert_eq!(crate::spend::since(&conn, 0).unwrap().len(), 3);
    assert_eq!(
        info(&conn, &chat.id).unwrap().title,
        "Make me a red paper lantern, twice"
    );
    let plan_id = stored[1].plan.as_ref().unwrap().id.clone();
    assert_eq!(message_of_plan(&conn, &plan_id).unwrap().id, stored[1].id);
}

#[tokio::test]
async fn propose_plan_validates_steps_and_names_them() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let plans: Arc<Mutex<Vec<ChatEvent>>> = Arc::default();
    let sink = plans.clone();
    let mut pinned = Map::new();
    pinned.insert("video".into(), json!("mock:mock/clip"));
    let session = Session::new(
        "c",
        "balanced",
        pinned,
        Arc::new(move |e| sink.lock().unwrap().push(e)),
    );
    let s = Server {
        shared: Arc::new(Shared::default()),
        host: h.clone(),
        port: 0,
        version: "t".into(),
        chat: None,
    };
    let bad = [
        (
            json!({ "title": "x", "steps": [{ "action": "generate", "prompt": "p" }] }),
            "step 1: needs a model",
        ),
        (
            json!({ "title": "x", "steps": [{ "action": "generate", "model": "mock:bad", "prompt": "p" }] }),
            "step 1: model mock:bad is not available",
        ),
        (
            json!({ "title": "x", "steps": [{ "action": "generate", "model": "mock:mock/still-fast", "references": ["{{step:1}}"] }] }),
            "step 1: can only use earlier steps",
        ),
        (
            json!({ "title": "x", "steps": [
            { "action": "generate", "model": "mock:mock/still-fast", "prompt": "p", "count": 2 },
            { "action": "generate", "task": "image-to-video", "model": "mock:mock/still-fast", "references": ["{{step:1}}"] }
        ] }),
            "step 1: in a plan with several steps every step makes one result (count 1); step 2: the user pinned mock:mock/clip",
        ),
        (
            json!({ "title": "x", "steps": [{ "action": "edit", "op": "explode", "params": {} }] }),
            "invalid arguments",
        ),
        (
            json!({ "title": "x", "steps": [{ "action": "vectorize" }] }),
            "step 1: needs a `source`",
        ),
        (
            json!({ "title": "x", "steps": [{ "action": "svg", "code": "<svg" }] }),
            "step 1: svg `code`",
        ),
        (
            json!({ "title": "x", "steps": [
            { "action": "svg", "code": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 4 4\"/>" },
            { "action": "vectorize", "source": "a1" }
        ] }),
            "step 1: an svg step is the plan's only step",
        ),
    ];
    for (args, want) in bad {
        let e = session
            .run_tool(&s, None, "propose_plan", args.clone())
            .await
            .err()
            .unwrap_or_default();
        assert!(e.contains(want), "{args}: {e}");
    }
    assert!(
        !plans
            .lock()
            .unwrap()
            .iter()
            .any(|e| matches!(e, ChatEvent::Plan { .. }))
    );

    let ok = json!({ "title": "Lantern clip", "steps": [
        { "action": "generate", "model": "mock:mock/still-fast", "prompt": "a lantern", "reason": "cheap" },
        { "action": "generate", "task": "image-to-video", "model": "mock:mock/clip", "references": ["{{step:1}}"], "prompt": "it sways", "reason": "pinned" },
        { "action": "vectorize", "source": "{{step:1}}", "preset": "logo" }
    ] });
    let out = session
        .run_tool(&s, None, "propose_plan", ok)
        .await
        .unwrap();
    assert_eq!(out.data["estimate"]["totalUsd"], 0.012);
    let plan = session.turn.lock().unwrap().plan.clone().unwrap();
    assert_eq!(plan.steps[2].quote.per_job_usd, Some(0.0));

    // The chain the plan becomes: placeholders back to step references, roles kept.
    let steps = chain_steps(&s, &plan).await.unwrap();
    assert_eq!(steps[1].input["image"], json!(["{{step:1}}"]));
    assert_eq!(steps[1].roles["image"], "first");
    assert_eq!(
        (steps[1].provider.as_deref(), steps[1].model.as_deref()),
        (Some("mock"), Some("mock/clip"))
    );
    assert_eq!(steps[2].op.as_deref(), Some(chains::VECTORIZE));
    assert_eq!(steps[2].input["asset_id"], "{{step:1}}");

    let svg = json!({ "title": "Logo", "steps": [{ "action": "svg", "code": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 4 4\"><circle cx=\"2\" cy=\"2\" r=\"2\"/></svg>" }] });
    let out = session
        .run_tool(&s, None, "propose_plan", svg)
        .await
        .unwrap();
    assert_eq!(out.data["estimate"]["totalUsd"], 0.0);
}

#[tokio::test]
async fn local_edit_steps_are_free_validated_chained_and_run_in_the_window() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let session = Session::new("c", "balanced", Map::new(), Arc::new(|_| {}));
    let s = Server {
        shared: Arc::new(Shared::default()),
        host: h.clone(),
        port: 0,
        version: "t".into(),
        chat: None,
    };
    let text = json!({ "op": "text", "text": "test", "anchor": "bottom", "color": "white", "shadow": true });
    let bad = [
        (
            json!({ "title": "x", "steps": [{ "action": "local_edit", "source": "a1", "ops": [] }] }),
            "invalid arguments",
        ),
        (
            json!({ "title": "x", "steps": [{ "action": "local_edit", "source": "a1", "ops": [{ "op": "text", "text": "a", "anchor": "middle" }] }] }),
            "step 1: op 1 (text): `anchor` is one of",
        ),
        (
            json!({ "title": "x", "steps": [{ "action": "local_edit", "ops": [text] }] }),
            "step 1: needs a `source`",
        ),
        (
            json!({ "title": "x", "steps": [
                { "action": "generate", "task": "image-to-video", "model": "mock:mock/clip", "references": ["a1"], "prompt": "p" },
                { "action": "local_edit", "source": "{{step:1}}", "ops": [text, { "op": "adjust", "contrast": 10 }] }
            ] }),
            "step 2: op 2 (adjust): on a video a local edit only adds layers",
        ),
        (
            json!({ "title": "x", "steps": [{ "action": "local_edit", "source": "{{step:2}}", "ops": [text] }] }),
            "can only use earlier steps",
        ),
    ];
    for (args, want) in bad {
        let e = session
            .run_tool(&s, None, "propose_plan", args.clone())
            .await
            .err()
            .unwrap_or_default();
        assert!(e.contains(want), "{args}: {e}");
    }

    // After a generate step, from a video's last frame, with a logo from step 1: free and chained.
    let chained = json!({ "title": "Captioned", "steps": [
        { "action": "generate", "model": "mock:mock/still-fast", "prompt": "a lantern", "reason": "cheap" },
        { "action": "local_edit", "source": "{{step:1}}", "ops": [text, { "op": "overlay_image", "asset": "logo1" }, { "op": "crop", "aspect": "1:1" }] },
        { "action": "generate", "task": "image-to-video", "model": "mock:mock/clip", "references": ["{{step:2}}"], "prompt": "it sways", "reason": "i2v" }
    ] });
    let out = session
        .run_tool(&s, None, "propose_plan", chained)
        .await
        .unwrap();
    assert_eq!(out.data["estimate"]["totalUsd"], 0.012);
    let plan = session.turn.lock().unwrap().plan.clone().unwrap();
    assert_eq!(plan.steps[1].quote.per_job_usd, Some(0.0));
    assert_eq!(plan.steps[1].quote.model_name, None);
    let steps = chain_steps(&s, &plan).await.unwrap();
    assert_eq!(steps[1].kind, "edit");
    assert_eq!(steps[1].op.as_deref(), Some(crate::local_edit::OP));
    assert_eq!(steps[1].input["source"], "{{step:1}}");
    assert_eq!(steps[1].input["ops"][0]["text"], "test");
    assert_eq!(steps[2].input["image"], json!(["{{step:2}}"]));
    // The chain runner fills the source like any tool step.
    let states = vec![
        chains::StepState {
            state: "done".into(),
            asset_ids: vec!["img1".into()],
            ..Default::default()
        },
        chains::StepState::default(),
    ];
    let filled = chains::fill(&Value::Object(steps[1].input.clone()), &states, true).unwrap();
    assert_eq!(filled["source"], "img1");

    // One local edit runs right away through the window's bridge op, no job and no cost.
    let single = json!({ "title": "Text", "steps": [{ "action": "local_edit", "source": "a1", "ops": [text] }] });
    session
        .run_tool(&s, None, "propose_plan", single)
        .await
        .unwrap();
    let plan = session.turn.lock().unwrap().plan.clone().unwrap();
    assert_eq!(plan.estimate.total_usd, 0.0);
    let chat = create(&h.core().db.lock().unwrap(), Some("L"), None).unwrap();
    let msg = ChatMessage {
        id: "m1".into(),
        chat_id: chat.id.clone(),
        role: "assistant".into(),
        content: Content::default(),
        plan: Some(plan.clone()),
        plan_status: Some("proposed".into()),
        job_ids: Vec::new(),
        asset_ids: Vec::new(),
        cost_usd: None,
        created_at: 1,
    };
    insert_message(&h.core().db.lock().unwrap(), &msg).unwrap();
    let seen: Arc<Mutex<Vec<String>>> = Arc::default();
    let sink = seen.clone();
    let out = run_plan(
        &s,
        &plan.id,
        None,
        None,
        Arc::new(move |p| sink.lock().unwrap().push(p.status)),
    )
    .await
    .unwrap();
    assert_eq!(out.status, "done");
    assert_eq!(out.asset_ids, vec!["edited-a1".to_owned()]);
    assert_eq!(*seen.lock().unwrap(), vec!["running", "done"]);
    let stored = message(&h.core().db.lock().unwrap(), "m1").unwrap();
    assert_eq!(stored.plan_status.as_deref(), Some("done"));
    assert_eq!(stored.asset_ids, vec!["edited-a1".to_owned()]);
}

#[tokio::test]
async fn character_steps_are_free_validated_chained_and_run_in_the_window() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    db::save_character(
        &mut h.core().db.lock().unwrap(),
        None,
        "Ecru",
        "Ecru",
        "General: adult woman\nOutfit Casual: jeans",
        &[],
    )
    .unwrap();
    let session = Session::new("c", "balanced", Map::new(), Arc::new(|_| {}));
    let s = Server {
        shared: Arc::new(Shared::default()),
        host: h.clone(),
        port: 0,
        version: "t".into(),
        chat: None,
    };
    let save = |front: &str| json!({ "action": "character", "character_op": "add_outfit", "character": "Ecru", "outfit": "Handwerk", "outfit_prompt": "blue overalls", "images": { "front": front } });
    let bad = [
        (
            json!({ "title": "x", "steps": [{ "action": "character", "character_op": "update_outfit", "character": "Ecru", "outfit": "Gala", "outfit_prompt": "x" }] }),
            "step 1: Ecru has no outfit Gala; outfits: Casual",
        ),
        (
            json!({ "title": "x", "steps": [{ "action": "character", "character_op": "update", "character": "Mara", "phrase": "x" }] }),
            "step 1: unknown character Mara",
        ),
        (
            json!({ "title": "x", "steps": [
                { "action": "generate", "task": "image-to-video", "model": "mock:mock/clip", "references": ["a1"], "prompt": "p" },
                save("{{step:1}}")
            ] }),
            "step 2: `images.front`: step 1 makes a video",
        ),
        (
            json!({ "title": "x", "steps": [save("a1"), { "action": "local_edit", "source": "{{step:1}}", "ops": [{ "op": "flip", "axis": "h" }] }] }),
            "step 2: step 1 makes no image to use",
        ),
        (
            json!({ "title": "x", "steps": [save("a1"), { "action": "character", "character_op": "add_images", "character": "Ecru", "extras": ["{{step:1}}"] }] }),
            "step 2: step 1 makes no image to use",
        ),
    ];
    for (args, want) in bad {
        let e = session
            .run_tool(&s, None, "propose_plan", args.clone())
            .await
            .err()
            .unwrap_or_default();
        assert!(e.contains(want), "{args}: {e}");
    }

    // Generate the outfit's front, then save it: free step, placeholder filled by the chain.
    let chained = json!({ "title": "Outfit", "steps": [
        { "action": "generate", "model": "mock:mock/still-fast", "prompt": "Ecru in blue overalls", "character": "Ecru", "reason": "cheap" },
        save("{{step:1}}")
    ] });
    let out = session
        .run_tool(&s, None, "propose_plan", chained)
        .await
        .unwrap();
    assert_eq!(out.data["estimate"]["totalUsd"], 0.002);
    let plan = session.turn.lock().unwrap().plan.clone().unwrap();
    assert_eq!(plan.steps[1].quote.per_job_usd, Some(0.0));
    let steps = chain_steps(&s, &plan).await.unwrap();
    assert_eq!(steps[1].kind, "edit");
    assert_eq!(steps[1].op.as_deref(), Some(crate::character_step::OP));
    assert!(steps[1].input.get("action").is_none());
    assert!(chains::check_steps(&steps).is_ok());
    let states = vec![
        chains::StepState {
            state: "done".into(),
            asset_ids: vec!["img1".into()],
            ..Default::default()
        },
        chains::StepState::default(),
    ];
    let filled = chains::fill(&Value::Object(steps[1].input.clone()), &states, true).unwrap();
    assert_eq!(filled["images"]["front"], "img1");
    assert_eq!(filled["outfit_prompt"], "blue overalls");

    // A single character step runs right away through the window: done, no assets, no cost.
    session
        .run_tool(
            &s,
            None,
            "propose_plan",
            json!({ "title": "Save", "steps": [save("a1")] }),
        )
        .await
        .unwrap();
    let plan = session.turn.lock().unwrap().plan.clone().unwrap();
    assert_eq!(plan.estimate.total_usd, 0.0);
    let chat = create(&h.core().db.lock().unwrap(), Some("C"), None).unwrap();
    let msg = ChatMessage {
        id: "m1".into(),
        chat_id: chat.id.clone(),
        role: "assistant".into(),
        content: Content::default(),
        plan: Some(plan.clone()),
        plan_status: Some("proposed".into()),
        job_ids: Vec::new(),
        asset_ids: Vec::new(),
        cost_usd: None,
        created_at: 1,
    };
    insert_message(&h.core().db.lock().unwrap(), &msg).unwrap();
    let seen: Arc<Mutex<Vec<String>>> = Arc::default();
    let sink = seen.clone();
    let out = run_plan(
        &s,
        &plan.id,
        None,
        None,
        Arc::new(move |p| sink.lock().unwrap().push(p.status)),
    )
    .await
    .unwrap();
    assert_eq!(out.status, "done");
    assert!(out.asset_ids.is_empty());
    assert_eq!(*seen.lock().unwrap(), vec!["running", "done"]);
    let stored = message(&h.core().db.lock().unwrap(), "m1").unwrap();
    assert_eq!(stored.plan_status.as_deref(), Some("done"));
}

#[tokio::test]
async fn soft_preferences_reach_the_system_prompt() {
    let dir = tempfile::tempdir().unwrap();
    let core = test_core(dir.path());
    let chat = create(&core.db.lock().unwrap(), Some("P"), None).unwrap();
    let req: SendRequest = serde_json::from_value(json!({
        "chatId": chat.id, "text": "hi",
        "preferences": ["user preferred mock:a over mock:b for text-to-image"]
    }))
    .unwrap();
    let p = system_prompt(&chat, &req, &[], None, None);
    assert!(p.contains(
        "Model preferences (soft, from earlier swaps): user preferred mock:a over mock:b"
    ));
}

#[test]
fn step_references_survive_the_input_building() {
    assert_eq!(step_ref("{{step:2}}"), Some((2, false)));
    assert_eq!(step_ref("{{step:3:last_frame}}"), Some((3, true)));
    assert_eq!(step_ref("{{step:0}}"), None);
    assert_eq!(
        unplace(&placeholder(4, true)).as_deref(),
        Some("{{step:4:last_frame}}")
    );
    let mut step = Map::new();
    step.insert("references".into(), json!(["a1", "{{step:1:last_frame}}"]));
    step.insert("reason".into(), json!("x"));
    let b = bridge_args(&step);
    assert_eq!(b["references"], json!(["a1", "chatstep-1-last"]));
    assert!(b.get("reason").is_none());
    let mut input = json!({ "image": "{{asset:chatstep-1-last}}", "refs": ["{{asset:a1}}"] });
    restore_refs(&mut input);
    assert_eq!(
        input,
        json!({ "image": "{{step:1:last_frame}}", "refs": ["{{asset:a1}}"] })
    );
}

#[tokio::test]
async fn the_loop_stops_after_eight_tool_rounds() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let (base, bodies) = mock_llm(vec![tool("c", "list_characters", json!({}))]).await;
    let chat = chat_at(h.core(), &base);
    let events = run(&h, &chat, "loop forever", Arc::new(Cancel::default())).await;
    assert_eq!(bodies.lock().unwrap().len(), MAX_ROUNDS + 1);
    let calls = events
        .iter()
        .filter(|e| matches!(e, ChatEvent::ToolCall { .. }))
        .count();
    assert_eq!(calls, MAX_ROUNDS);
    let Some(ChatEvent::Error { message, .. }) = events.last() else {
        panic!("{events:?}")
    };
    assert!(message.contains("8 tool rounds"), "{message}");
    let stored = messages(&h.core().db.lock().unwrap(), &chat.id).unwrap();
    assert!(
        stored[1]
            .content
            .error
            .as_deref()
            .unwrap()
            .contains("8 tool rounds")
    );
}

#[tokio::test]
async fn cancel_stops_a_running_answer() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let (base, _) = mock_llm(vec![Reply::Stall]).await;
    let chat = chat_at(h.core(), &base);
    let cancel = Arc::new(Cancel::default());
    let c2 = cancel.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        c2.cancel();
    });
    let started = std::time::Instant::now();
    let events = run(&h, &chat, "slow", cancel).await;
    assert!(started.elapsed() < Duration::from_secs(10));
    assert!(
        matches!(
            events.last(),
            Some(ChatEvent::Done {
                cancelled: true,
                ..
            })
        ),
        "{events:?}"
    );
    let stored = messages(&h.core().db.lock().unwrap(), &chat.id).unwrap();
    assert!(stored[1].content.cancelled);
    assert_eq!(stored[1].content.text, "Thinking");
}

#[tokio::test]
async fn generate_is_not_callable_from_the_chat() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let (base, bodies) = mock_llm(vec![
        tool(
            "g",
            "generate",
            json!({ "prompt": "a cat", "model": "mock:mock/still-fast" }),
        ),
        text("I can only propose plans."),
    ])
    .await;
    let chat = chat_at(h.core(), &base);
    let events = run(&h, &chat, "just generate it", Arc::new(Cancel::default())).await;
    assert!(
        events.iter().any(|e| matches!(e, ChatEvent::ToolResult { name, ok: false, summary, .. } if name == "generate" && summary.contains("not available"))),
        "{events:?}"
    );
    let sent = bodies.lock().unwrap().clone();
    let back = sent[1]["messages"]
        .as_array()
        .unwrap()
        .last()
        .unwrap()
        .clone();
    assert!(
        back["content"]
            .as_str()
            .unwrap()
            .contains("not available in the chat"),
        "{back}"
    );
}

#[tokio::test]
async fn a_model_without_tools_gets_a_clear_error() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let (base, _) = mock_llm(vec![Reply::Status(
        404,
        r#"{"error":{"message":"No endpoints found that support tool use."}}"#.into(),
    )])
    .await;
    let chat = chat_at(h.core(), &base);
    let events = run(&h, &chat, "hi", Arc::new(Cancel::default())).await;
    let Some(ChatEvent::Error { message, .. }) = events.last() else {
        panic!("{events:?}")
    };
    assert!(message.contains("mock-chat cannot call tools"), "{message}");
}

#[tokio::test]
async fn ask_user_ends_the_answer() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let (base, bodies) = mock_llm(vec![
        tool(
            "a",
            "ask_user",
            json!({ "question": "Image or video?", "choices": ["Image", "Video"] }),
        ),
        text("never sent"),
    ])
    .await;
    let chat = chat_at(h.core(), &base);
    let events = run(
        &h,
        &chat,
        "something with my cat",
        Arc::new(Cancel::default()),
    )
    .await;
    assert_eq!(bodies.lock().unwrap().len(), 1);
    assert!(
        events
            .iter()
            .any(|e| matches!(e, ChatEvent::AskUser { choices, .. } if choices.len() == 2))
    );
    let stored = messages(&h.core().db.lock().unwrap(), &chat.id).unwrap();
    assert_eq!(
        stored[1].content.ask.as_ref().unwrap().question,
        "Image or video?"
    );
    // The next turn sees the question in the history.
    assert!(history_text(&stored[1]).contains("[Asked: Image or video? (Image / Video)]"));
}

#[test]
fn chats_are_stored_listed_renamed_and_deleted_without_their_assets() {
    let dir = tempfile::tempdir().unwrap();
    let mut conn = db::open(&dir.path().join("app.db")).unwrap();
    let a = create(&conn, None, None).unwrap();
    assert_eq!(
        (a.title.as_str(), a.quality.as_str(), a.llm.is_none()),
        (DEFAULT_TITLE, "balanced", true)
    );
    let b = create(
        &conn,
        Some("Logos"),
        Some(&LlmChoice {
            provider_id: "openrouter".into(),
            model: "x/y".into(),
        }),
    )
    .unwrap();
    assert!(set_quality(&conn, &b.id, "cheap").is_ok());
    assert!(set_quality(&conn, &b.id, "free").is_err());
    rename(&conn, &a.id, "  Cats ").unwrap();
    assert!(rename(&conn, &a.id, " ").is_err());
    let m = ChatMessage {
        id: "m1".into(),
        chat_id: a.id.clone(),
        role: "assistant".into(),
        content: Content {
            text: "hi".into(),
            ..Content::default()
        },
        plan: None,
        plan_status: None,
        job_ids: vec![],
        asset_ids: vec![],
        cost_usd: None,
        created_at: 1,
    };
    insert_message(&conn, &m).unwrap();
    link_assets(&conn, "m1", &["asset-1".into(), "asset-2".into()]).unwrap();
    assert_eq!(
        origin_of(&conn, "asset-2").unwrap(),
        Some((a.id.clone(), "m1".into()))
    );
    assert_eq!(
        messages(&conn, &a.id).unwrap()[0].asset_ids,
        ["asset-1", "asset-2"]
    );
    let listed = list(&conn).unwrap();
    assert_eq!(
        listed[0].title, "Cats",
        "the chat with the newest message comes first"
    );
    assert_eq!(listed.len(), 2);
    delete(&mut conn, &a.id).unwrap();
    assert_eq!(list(&conn).unwrap().len(), 1);
    assert_eq!(origin_of(&conn, "asset-2").unwrap(), None);
    assert_eq!(
        auto_title("  make   me a logo for my bakery called Sunny Crumbs please "),
        "make me a logo for my bakery called"
    );
    assert_eq!(auto_title(""), DEFAULT_TITLE);
}

#[test]
fn search_finds_messages_and_prompts_whatever_the_case() {
    let dir = tempfile::tempdir().unwrap();
    let conn = db::open(&dir.path().join("app.db")).unwrap();
    let a = create(&conn, Some("A"), None).unwrap();
    let b = create(&conn, Some("B"), None).unwrap();
    let msg = |id: &str, chat: &str, text: &str, plan: Option<Plan>| {
        let m = ChatMessage {
            id: id.into(),
            chat_id: chat.into(),
            role: "assistant".into(),
            content: Content {
                text: text.into(),
                thinking: "secret thought".into(),
                ..Content::default()
            },
            plan,
            plan_status: None,
            job_ids: vec![],
            asset_ids: vec![],
            cost_usd: None,
            created_at: 1,
        };
        insert_message(&conn, &m).unwrap();
    };
    let long = format!(
        "{} Ein \"BÄR\"\nim Wald {}",
        "x ".repeat(40),
        "y ".repeat(100)
    );
    msg("a1", &a.id, &long, None);
    msg("a2", &a.id, "Noch ein Bär", None);
    msg("a3", &a.id, "Etwas anderes", None);
    let plan: Plan = serde_json::from_value(serde_json::json!({
        "id": "p", "title": "Neon set",
        "steps": [{ "args": { "action": "generate", "prompt": "a rainy street at night" } }]
    }))
    .unwrap();
    msg("b1", &b.id, "Here is a plan", Some(plan));

    let hits = search(&conn, "bär").unwrap();
    assert_eq!(hits.len(), 1, "one hit per chat");
    assert_eq!(hits[0].message_id, "a2", "the newest message");
    assert_eq!(hits[0].snippet, "Noch ein Bär");

    let hits = search(&conn, " wald  BÄR ").unwrap();
    assert_eq!(hits[0].message_id, "a1");
    let s = &hits[0].snippet;
    assert!(
        s.starts_with('…') && s.ends_with('…') && s.contains("\"BÄR\" im Wald"),
        "{s}"
    );

    let hits = search(&conn, "street rainy").unwrap();
    assert_eq!(
        (hits[0].chat_id.as_str(), hits[0].message_id.as_str()),
        (b.id.as_str(), "b1")
    );
    assert_eq!(search(&conn, "neon").unwrap().len(), 1);
    assert!(search(&conn, "secret").unwrap().is_empty());
    assert!(search(&conn, "  ").unwrap().is_empty());
}

#[test]
fn ai_titles_are_cleaned_and_capped() {
    assert_eq!(
        clean_title("\"Bakery Logo Ideas\"\n").as_deref(),
        Some("Bakery Logo Ideas")
    );
    assert_eq!(
        clean_title("**Title:** „Logo für Bäckerei“.").as_deref(),
        Some("Logo für Bäckerei")
    );
    assert_eq!(
        clean_title("\n  ✨ Neon City Poster 🎨\nmore").as_deref(),
        Some("Neon City Poster")
    );
    assert_eq!(clean_title("  ''  "), None);
    assert_eq!(clean_title(""), None);
    let long =
        clean_title("A very long title that goes on and on about many different things").unwrap();
    assert!(long.chars().count() <= AI_TITLE_MAX, "{long}");
    assert_eq!(long, "A very long title that goes on and on");
    let one = clean_title(&"x".repeat(60)).unwrap();
    assert_eq!(one.chars().count(), AI_TITLE_MAX);
}

#[test]
fn ai_title_never_overwrites_a_manual_rename() {
    let dir = tempfile::tempdir().unwrap();
    let conn = db::open(&dir.path().join("app.db")).unwrap();
    let a = create(&conn, None, None).unwrap();
    let auto = auto_title("make me a logo for my bakery");
    rename(&conn, &a.id, &auto).unwrap();
    assert!(apply_ai_title(&conn, &a.id, &auto, "Bakery Logo").unwrap());
    assert_eq!(info(&conn, &a.id).unwrap().title, "Bakery Logo");

    let b = create(&conn, None, None).unwrap();
    rename(&conn, &b.id, &auto).unwrap();
    rename(&conn, &b.id, "My own name").unwrap();
    assert!(!apply_ai_title(&conn, &b.id, &auto, "Bakery Logo").unwrap());
    assert_eq!(info(&conn, &b.id).unwrap().title, "My own name");
}

#[test]
fn events_serialize_as_the_ts_api_expects() {
    let e = serde_json::to_value(ChatEvent::ToolResult {
        id: "1".into(),
        name: "list_models".into(),
        ok: true,
        summary: "x".into(),
        image: None,
    })
    .unwrap();
    assert_eq!(
        e,
        json!({ "type": "tool_result", "id": "1", "name": "list_models", "ok": true, "summary": "x" })
    );
    let e = serde_json::to_value(ChatEvent::Done {
        message_id: "m".into(),
        cost_usd: None,
        cancelled: false,
    })
    .unwrap();
    assert_eq!(
        e,
        json!({ "type": "done", "messageId": "m", "costUsd": null, "cancelled": false })
    );
    let e = serde_json::to_value(ChatEvent::TextDelta { text: "a".into() }).unwrap();
    assert_eq!(e["type"], "text_delta");
}

/// One real answer on the signed-in Claude subscription (haiku, one short prompt): the CLI reaches
/// the chat-scoped MCP server and calls an Ecru tool.
/// `cargo test --lib chat::tests::real_claude_code -- --ignored --nocapture`
#[tokio::test(flavor = "multi_thread")]
#[ignore = "real call: uses the signed-in Claude subscription"]
async fn real_claude_code_calls_an_ecru_tool() {
    let dir = tempfile::tempdir().unwrap();
    let h = Host::Test(Arc::new(Fake {
        core: core_with(dir.path(), &crate::providers::tests::repo_providers()),
        answer: Box::new(answer),
    }));
    let chat = {
        let conn = h.core().db.lock().unwrap();
        db::set_setting(&conn, claude_code::ENABLED_SETTING, "1").unwrap();
        create(
            &conn,
            None,
            Some(&LlmChoice {
                provider_id: "claude-code".into(),
                model: "haiku".into(),
            }),
        )
        .unwrap()
    };
    let events = run(
        &h,
        &chat,
        "Call list_models with task text-to-image. Then reply with only the id of the first model, nothing else.",
        Arc::new(Cancel::default()),
    )
    .await;
    println!("SMOKE events: {events:#?}");
    assert!(
        events
            .iter()
            .any(|e| matches!(e, ChatEvent::ToolCall { name, .. } if name == "list_models"))
    );
    let text: String = events
        .iter()
        .filter_map(|e| match e {
            ChatEvent::TextDelta { text } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert!(text.contains("mock:mock/still-fast"), "{text}");
    assert!(matches!(events.last(), Some(ChatEvent::Done { .. })));
}

fn reasoned(thought: &str, t: &str) -> Reply {
    Reply::Sse(format!(
        "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
        json!({ "choices": [{ "delta": { "reasoning_content": thought } }] }),
        json!({ "choices": [{ "delta": { "content": t }, "finish_reason": "stop" }] })
    ))
}

#[tokio::test]
async fn thinking_goes_on_the_wire_streams_apart_and_is_stored() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let (base, bodies) = mock_llm(vec![reasoned("Weighing options.", "Hello.")]).await;
    let chat = chat_at(h.core(), &base);
    set_thinking(&h.core().db.lock().unwrap(), &chat.id, "medium").unwrap();
    let events = run(&h, &chat, "hi", Arc::new(Cancel::default())).await;
    assert_eq!(bodies.lock().unwrap()[0]["reasoning_effort"], "medium");
    assert!(events.contains(&ChatEvent::ThinkingDelta {
        text: "Weighing options.".into()
    }));
    assert!(!events.contains(&ChatEvent::ThinkingIgnored));
    let msgs = messages(&h.core().db.lock().unwrap(), &chat.id).unwrap();
    let c = &msgs[1].content;
    assert_eq!(
        (c.text.as_str(), c.thinking.as_str()),
        ("Hello.", "Weighing options.")
    );
    assert!(c.thinking_ms.is_some());
    // The thinking never goes back to the model as part of the history.
    assert!(!history_text(&msgs[1]).contains("Weighing"));
    assert!(set_thinking(&h.core().db.lock().unwrap(), &chat.id, "xhigh").is_err());
}

#[tokio::test]
async fn a_rejected_thinking_field_is_dropped_and_reported_once() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let (base, bodies) = mock_llm(vec![
        Reply::Status(
            400,
            r#"{"error":{"message":"unknown field reasoning_effort"}}"#.into(),
        ),
        text("Plain answer."),
    ])
    .await;
    let chat = chat_at(h.core(), &base);
    set_thinking(&h.core().db.lock().unwrap(), &chat.id, "high").unwrap();
    let events = run(&h, &chat, "hi", Arc::new(Cancel::default())).await;
    let b = bodies.lock().unwrap().clone();
    assert_eq!(b[0]["reasoning_effort"], "high");
    assert!(b[1].get("reasoning_effort").is_none());
    let ignored = events
        .iter()
        .filter(|e| **e == ChatEvent::ThinkingIgnored)
        .count();
    assert_eq!(ignored, 1, "{events:?}");
    assert!(matches!(events.last(), Some(ChatEvent::Done { .. })));
}

/// Product templates: open models resolve (pin, else `auto`), a batch of product images makes one
/// step group each and the estimate sums up; nothing is submitted.
#[tokio::test]
async fn product_template_batches_resolve_models_and_sum_the_estimate() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    crate::templates::seed(&h.core().db.lock().unwrap()).unwrap();
    let s = Server {
        shared: Arc::new(Shared::default()),
        host: h.clone(),
        port: 0,
        version: "t".into(),
        chat: None,
    };
    let vars = |v: Value| v.as_object().cloned().unwrap();
    let plan = template_plan(
        &s,
        &Map::new(),
        None,
        None,
        None,
        "Product shot",
        None,
        vars(json!({ "product": ["p1", "p2", "p3"], "scene": "Marble" })),
        Map::new(),
        Some("balanced"),
    )
    .await
    .unwrap();
    assert_eq!(plan.steps.len(), 6);
    let shots: Vec<&PlanStep> = plan
        .steps
        .iter()
        .filter(|st| st.args["action"] == "generate")
        .collect();
    assert_eq!(shots.len(), 3);
    assert!(
        shots
            .iter()
            .all(|st| st.args["model"] == "mock:mock/still-fast")
    );
    assert!(
        (plan.estimate.total_usd - 0.006).abs() < 1e-9,
        "{:?}",
        plan.estimate
    );
    assert_eq!(plan.template.as_ref().unwrap().name, "Product shot");

    let pins = vars(json!({ "image-to-video": "mock:mock/clip" }));
    let video = template_plan(
        &s,
        &pins,
        None,
        None,
        None,
        "Product video",
        None,
        vars(json!({ "product": "p1", "motion": "Turntable", "headline": "New" })),
        Map::new(),
        None,
    )
    .await;
    match video {
        Ok(p) => {
            assert_eq!(p.steps[0].args["model"], "mock:mock/clip");
            assert!((p.estimate.total_usd - 0.01).abs() < 1e-9);
        }
        // Without ffmpeg the video layer step says so.
        Err(e) => assert!(e.contains("ffmpeg"), "{e}"),
    }
}

#[tokio::test]
async fn the_designer_previews_revises_from_the_original_and_bends_templates() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let ops = json!([
        { "op": "canvas", "width": 1080, "height": 1350, "id": "canvas" },
        { "op": "text", "text": "Hallo", "anchor": "bottom-left", "size_pct": 7, "id": "headline" },
        { "op": "overlay_image", "asset": "logo1", "anchor": "bottom-right", "id": "logo" },
    ]);
    let (base, bodies) = mock_llm(vec![
        tool("c1", "get_design", json!({ "asset_id": "d1" })),
        tool(
            "c2",
            "preview_design",
            json!({ "source": "photo", "ops": [{ "op": "canvas", "width": 1080, "height": 1350 }, { "op": "text", "text": "Hallo", "size_pct": 8.4 }] }),
        ),
        tool(
            "c3",
            "propose_plan",
            json!({ "title": "Bigger headline", "steps": [{ "action": "local_edit", "source": "photo", "revision_of": "d1",
                "ops": [{ "op": "canvas", "width": 1080, "height": 1350 }, { "op": "text", "text": "Hallo", "size_pct": 8.4 }, { "op": "overlay_image", "asset": "logo1" }] }] }),
        ),
        text("Headline 20 % bigger, rendered again from the original."),
    ])
    .await;
    let chat = chat_at(h.core(), &base);
    {
        let conn = h.core().db.lock().unwrap();
        db::set_setting(
            &conn,
            "editor.local.d1",
            &json!({ "v": 1, "kind": "local_edit", "ops": ops }).to_string(),
        )
        .unwrap();
        db::add_thread_roles(
            &conn,
            "d1",
            &[db::Thread {
                source_asset_id: "photo".into(),
                role: "edit".into(),
                slot_field: Some("edit".into()),
            }],
        )
        .unwrap();
        let ep = chat.llm.as_ref().unwrap().provider_id.clone();
        db::set_llm_vision(&conn, &ep, "mock-chat", true).unwrap();
        let earlier = ChatMessage {
            id: "m0".into(),
            chat_id: chat.id.clone(),
            role: "assistant".into(),
            content: Content::default(),
            plan: None,
            plan_status: None,
            job_ids: Vec::new(),
            asset_ids: Vec::new(),
            cost_usd: None,
            created_at: 1,
        };
        insert_message(&conn, &earlier).unwrap();
        link_assets(&conn, "m0", &["d1".into()]).unwrap();
    }
    let events = run(&h, &chat, "Headline größer", Arc::default()).await;
    let results: Vec<(String, bool, bool)> = events
        .iter()
        .filter_map(|e| match e {
            ChatEvent::ToolResult {
                name, ok, image, ..
            } => Some((name.clone(), *ok, image.is_some())),
            _ => None,
        })
        .collect();
    assert_eq!(
        results,
        [
            ("get_design".into(), true, false),
            ("preview_design".into(), true, true),
            ("propose_plan".into(), true, false),
        ]
    );
    let bodies = bodies.lock().unwrap().clone();
    // The context names the current design with its layers.
    let system = bodies[0]["messages"][0]["content"].as_str().unwrap();
    assert!(
        system.contains("Current design of this chat: d1 (source photo; layers: canvas: canvas"),
        "{system}"
    );
    // get_design gives the original source and the ops.
    let tool_out = |i: usize, call: &str| {
        bodies[i]["messages"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["tool_call_id"] == call)
            .map(|m| m["content"].as_str().unwrap_or_default().to_owned())
            .unwrap_or_default()
    };
    let design: Value = serde_json::from_str(&tool_out(1, "c1")).unwrap();
    assert_eq!(design["source"], "photo");
    assert_eq!(design["ops"][1]["id"], "headline");
    // The preview's layout goes back as text, its picture as a user turn right after (vision).
    let layout = tool_out(2, "c2");
    assert!(
        layout.contains("weak contrast") && !layout.contains("base64"),
        "{layout}"
    );
    let last = bodies[2]["messages"]
        .as_array()
        .unwrap()
        .last()
        .unwrap()
        .clone();
    assert_eq!(last["role"], "user");
    assert_eq!(
        last["content"][1]["image_url"]["url"],
        "data:image/jpeg;base64,/9j/AA=="
    );
    // The plan revises d1 from the original source; layers got ids.
    let stored = messages(&h.core().db.lock().unwrap(), &chat.id).unwrap();
    let plan = stored.last().unwrap().plan.clone().unwrap();
    let step = &plan.steps[0].args;
    assert_eq!(
        (step["source"].as_str(), step["revision_of"].as_str()),
        (Some("photo"), Some("d1"))
    );
    let ids: Vec<&str> = step["ops"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["canvas", "headline", "logo"]);
    let s = Server {
        shared: Arc::new(Shared::default()),
        host: h.clone(),
        port: 0,
        version: "t".into(),
        chat: None,
    };
    let chain = chain_steps(&s, &plan).await;
    // One step runs directly; as a chain the revision link would travel along too.
    assert!(chain.is_ok());

    // Without vision the picture stays out; at most 3 previews per answer.
    let session = Session::new("c", "balanced", Map::new(), Arc::new(|_| {}));
    for i in 0..4 {
        let r = session
            .run_tool(&s, None, "preview_design", json!({ "source": "photo" }))
            .await;
        assert_eq!(r.is_ok(), i < 3, "{i}: {:?}", r.err());
    }

    // A template bent freely: expanded steps changed and sent as steps, the template only named.
    crate::templates::seed(&h.core().db.lock().unwrap()).unwrap();
    let t = crate::templates::tool(
        h.core(),
        "get_template",
        &json!({ "template": "Instagram post 4:5", "vars": { "image": "photo", "headline": "Sommerfest" } }),
    )
    .unwrap();
    let mut steps = t["expanded"].as_array().unwrap().clone();
    let layers = steps[0]["ops"].as_array_mut().unwrap();
    layers.retain(|o| o["id"] != "scrim");
    layers.push(json!({ "op": "text", "text": "12. Juli", "anchor": "top" }));
    let session = Session::new("c", "balanced", Map::new(), Arc::new(|_| {}));
    session
        .run_tool(
            &s,
            None,
            "propose_plan",
            json!({ "title": "Post", "steps": steps, "based_on_template": "Instagram post 4:5", "vars": { "headline": "Sommerfest" } }),
        )
        .await
        .unwrap();
    let plan = session.turn.lock().unwrap().plan.clone().unwrap();
    let use_ = plan.template.clone().unwrap();
    assert!(use_.free);
    assert_eq!(use_.name, "Instagram post 4:5");
    let ids: Vec<&str> = plan.steps[0].args["ops"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o["id"].as_str().unwrap())
        .collect();
    // No brand kit: the template's logo layer is left out by the expansion.
    assert_eq!(ids, ["canvas", "headline", "text-2"]);
    // Re-estimating keeps the free steps (no re-expansion from the template).
    let again = reestimate(&s, &chat, &plan).await.unwrap();
    assert_eq!(again.steps.len(), 1);
    assert!(
        !again.steps[0].args["ops"]
            .as_array()
            .unwrap()
            .iter()
            .any(|o| o["id"] == "scrim")
    );
}

#[tokio::test]
async fn the_chat_drives_the_editor_with_layers_prices_and_follow_ups() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let fill = json!([
        { "op": "select", "by": "subject" },
        { "op": "select", "by": "invert" },
        { "op": "ai", "action": "fill", "prompt": "a beach at sunset" },
    ]);
    let (base, bodies) = mock_llm(vec![
        tool("c1", "get_document", json!({ "asset_id": "a1" })),
        tool(
            "c2",
            "preview_document",
            json!({ "asset_id": "a1", "ops": [{ "op": "select", "by": "subject" }, { "op": "text", "text": "Sale", "anchor": "top" }] }),
        ),
        tool(
            "c3",
            "propose_plan",
            json!({ "title": "Beach background", "steps": [{ "action": "editor", "source": "a1", "ops": fill }] }),
        ),
        text("Subject kept, background filled with a beach; Run to start (about $0.05)."),
    ])
    .await;
    let chat = chat_at(h.core(), &base);
    let events = run(&h, &chat, "Put her on a beach", Arc::default()).await;
    let results: Vec<(String, bool, bool)> = events
        .iter()
        .filter_map(|e| match e {
            ChatEvent::ToolResult {
                name, ok, image, ..
            } => Some((name.clone(), *ok, image.is_some())),
            _ => None,
        })
        .collect();
    assert_eq!(
        results,
        [
            ("get_document".into(), true, false),
            ("preview_document".into(), true, true),
            ("propose_plan".into(), true, false),
        ]
    );
    let bodies = bodies.lock().unwrap().clone();
    let tool_out = |i: usize, call: &str| {
        bodies[i]["messages"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["tool_call_id"] == call)
            .map(|m| m["content"].as_str().unwrap_or_default().to_owned())
            .unwrap_or_default()
    };
    assert!(tool_out(1, "c1").contains("flux-pro/v1/fill"));
    let preview = tool_out(2, "c2");
    assert!(
        preview.contains("coveragePct") && !preview.contains("base64"),
        "{preview}"
    );

    // The plan card shows model, provider and price; the step needs Run.
    let stored = messages(&h.core().db.lock().unwrap(), &chat.id).unwrap();
    let msg = stored
        .iter()
        .rev()
        .find(|m| m.plan.is_some())
        .unwrap()
        .clone();
    let plan = msg.plan.clone().unwrap();
    assert_eq!(msg.plan_status.as_deref(), Some("proposed"));
    assert_eq!(
        plan.steps[0].quote.model_name.as_deref(),
        Some("FLUX.1 Fill [pro] · fal")
    );
    assert_eq!(plan.steps[0].quote.per_job_usd, Some(0.05));
    assert_eq!(plan.estimate.total_usd, 0.05);

    let s = Server {
        shared: Arc::new(Shared::default()),
        host: h.clone(),
        port: 0,
        version: "t".into(),
        chat: None,
    };
    let out = run_plan(&s, &plan.id, None, None, Arc::new(|_| {}))
        .await
        .unwrap();
    assert_eq!(out.status, "done");
    assert_eq!(out.asset_ids, vec!["doc-of-a1".to_owned()]);

    // A follow-up edits the result's document (source = the editor result), free without AI.
    let session = Session::new(&chat.id, "balanced", Map::new(), Arc::new(|_| {}));
    let follow = json!({ "title": "Warmer", "steps": [
        { "action": "editor", "source": "doc-of-a1", "ops": [
            { "op": "adjustment", "type": "basic", "values": { "temperature": 25 } },
            { "op": "set_layer", "layer": "Fill", "opacity": 80 },
        ] },
    ] });
    session
        .run_tool(&s, None, "propose_plan", follow)
        .await
        .unwrap();
    let plan = session.turn.lock().unwrap().plan.clone().unwrap();
    assert_eq!(plan.estimate.total_usd, 0.0);
    assert_eq!(plan.steps[0].quote.model_name, None);
    let steps = chain_steps(&s, &plan).await.unwrap();
    assert_eq!(steps[0].op.as_deref(), Some(crate::editor_step::OP));
    assert_eq!(steps[0].input["source"], "doc-of-a1");

    // Bad ops are refused before anything runs, naming the op.
    let bad = json!({ "title": "x", "steps": [{ "action": "editor", "source": "a1", "ops": [{ "op": "ai", "action": "bg_replace" }] }] });
    let e = session
        .run_tool(&s, None, "propose_plan", bad)
        .await
        .err()
        .unwrap_or_default();
    assert!(
        e.contains("step 1: op 1 (ai): `bg_replace` needs a `prompt`"),
        "{e}"
    );
}
