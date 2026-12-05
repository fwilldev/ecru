//! End-to-end without cost: mock provider package → registry → router spec in the router home →
//! catalog from the mock server → job through the real router sidecar → asset in the library.
//! The job input is `providers/mock/fixtures/raw/e2e-input.json`, which the frontend test proves
//! `buildInput` produces from the translated catalog (src/catalog/packages.test.ts).

use std::{
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

use serde_json::Value;

use crate::{
    catalog::{self, Cache},
    keys::KeyStore,
    providers::{
        Registry, router_spec_check,
        tests::{repo_providers, router_binary},
    },
    sidecar::{self, Sidecar, State},
};

/// Holds the mock's fixed port (8799) for one test at a time.
struct MockServer(
    Child,
    #[allow(dead_code)] tokio::sync::MutexGuard<'static, ()>,
);

static MOCK_PORT: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

impl Drop for MockServer {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

async fn start_mock() -> MockServer {
    let guard = MOCK_PORT.lock().await;
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../scripts/mock-provider.mjs");
    let child = Command::new("node")
        .arg(script)
        .stdout(Stdio::null())
        .spawn()
        .expect("node is needed for the mock provider");
    let server = MockServer(child, guard);
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if reqwest::get("http://127.0.0.1:8799/v1/models")
            .await
            .is_ok_and(|r| r.status().is_success())
        {
            return server;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("mock provider did not start on 127.0.0.1:8799");
}

#[tokio::test(flavor = "multi_thread")]
async fn mock_provider_end_to_end_through_the_real_router() {
    let _mock = start_mock().await;
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("router");

    let bin = router_binary();
    let check = router_spec_check(&bin);
    let reg = Registry::discover(&repo_providers(), Path::new("/none"), true, &check);
    let pkg = reg.get("mock").unwrap();
    assert!(pkg.is_valid(), "{:?}", pkg.errors);
    assert!(reg.sync_router_specs(&home).unwrap());

    // Catalog: declarative source, no key needed.
    let http = reqwest::Client::new();
    let state = catalog::load(
        &http,
        &Cache::new(tmp.path().join("catalog")),
        pkg,
        None,
        true,
    )
    .await;
    assert_eq!(state.error, None);
    let ids: Vec<&str> = state.entries.iter().map(|e| e.id.as_str()).collect();
    assert_eq!(
        ids,
        [
            "mock/still-fast",
            "mock/motion-loop",
            "mock/still-uncensored",
            "mock/still-lora"
        ]
    );

    // Router: the key store's names come from the packages.
    let keys = std::sync::Arc::new(KeyStore::file(tmp.path().join("keys.json")));
    keys.set_names(reg.key_names());
    keys.set("MOCK_API_KEY", "mock-key-e2e").unwrap();
    let (env_keys, name_keys) = (keys.clone(), keys.clone());
    let router = Sidecar::start(sidecar::Config {
        binary: bin.clone(),
        home: home.clone(),
        log_file: tmp.path().join("router.log"),
        clear_env: Box::new(move || name_keys.names()),
        env: Box::new(move || env_keys.env().unwrap()),
    });
    let mut rx = router.subscribe();
    tokio::time::timeout(
        Duration::from_secs(40),
        rx.wait_for(|s| s.state == State::Healthy),
    )
    .await
    .expect("router did not become healthy")
    .unwrap();
    let base = router.base_url().unwrap();

    let input: Value = serde_json::from_str(
        &std::fs::read_to_string(repo_providers().join("mock/fixtures/raw/e2e-input.json"))
            .unwrap(),
    )
    .unwrap();
    // The request Ecru's job_submit sends: estimate and project travel along.
    let req = crate::jobs::JobRequest {
        provider: "mock".into(),
        model: "mock/still-fast".into(),
        input: input.as_object().unwrap().clone(),
        estimated_cost_usd: Some(0.002),
        project: Some("E2E Project".into()),
        threads: vec![],
        loras: vec![],
    };
    let body = crate::jobs::router_body(&req, false);
    let pf: Value = http
        .post(format!("{base}/v1/jobs/preflight"))
        .json(&body)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(pf["ready"], true, "{pf}");
    let job: Value = http
        .post(format!("{base}/v1/jobs"))
        .json(&body)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let id = job["id"]
        .as_str()
        .unwrap_or_else(|| panic!("no job id: {job}"));

    let mut done = Value::Null;
    let deadline = Instant::now() + Duration::from_secs(30);
    while Instant::now() < deadline {
        done = http
            .get(format!("{base}/v1/jobs/{id}?wait_secs=5"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        if !done["assets"].as_array().is_none_or(Vec::is_empty) || done["error"].is_string() {
            break;
        }
    }
    let asset = done["assets"][0]["id"]
        .as_str()
        .unwrap_or_else(|| panic!("job did not finish with an asset: {done}"));
    assert_eq!(done["cost"].as_f64(), Some(0.002), "{done}");

    let file = http
        .get(format!("{base}/v1/assets/{asset}/file"))
        .send()
        .await
        .unwrap()
        .bytes()
        .await
        .unwrap();
    assert!(file.starts_with(b"\x89PNG"), "asset is not the mock PNG");

    // Library: the project's assets and jobs merge into one item with its job.
    let q = format!(
        "limit=100&collection={}",
        crate::library::encode("E2E Project")
    );
    let get = |path: String| {
        let http = http.clone();
        async move {
            http.get(path)
                .send()
                .await
                .unwrap()
                .json::<Value>()
                .await
                .unwrap()
        }
    };
    let assets = get(format!("{base}/v1/assets?{q}")).await;
    let jobs = get(format!("{base}/v1/jobs?{q}")).await;
    let items = crate::library::merge(
        assets["assets"].as_array().unwrap(),
        jobs["jobs"].as_array().unwrap(),
        Some("e2e project"),
        &Default::default(),
    );
    assert_eq!(items.len(), 1, "{items:?}");
    assert_eq!(items[0].id, asset);
    assert_eq!(items[0].job.as_ref().unwrap()["id"], id);
    let path = items[0].asset.as_ref().unwrap()["path"]
        .as_str()
        .unwrap()
        .to_owned();

    // media:// reads the file from disk in ranges.
    let r =
        crate::media::serve_file(std::path::Path::new(&path), "image/png", Some("bytes=0-3")).await;
    assert_eq!(r.status(), tauri::http::StatusCode::PARTIAL_CONTENT);
    assert_eq!(r.body().as_slice(), b"\x89PNG");
    router.stop().await;
}

/// Paid, manual only: `OPENROUTER_API_KEY=… cargo test real_openrouter_image -- --ignored --nocapture`.
/// One image with the cheapest flat-priced OpenRouter model, through the same pieces job_submit uses:
/// global router budget, Ecru's budget check, the preflight skip rule, router_body, the job phase
/// machine and the library merge. Input = what the Composer builds (src/catalog/packages.test.ts).
#[tokio::test(flavor = "multi_thread")]
#[ignore = "paid: needs OPENROUTER_API_KEY and costs about 0.007 USD"]
async fn real_openrouter_image() {
    use crate::jobs::{self, BudgetView, JobRequest, Phase};
    let tmp = tempfile::tempdir().unwrap();
    let (router, base) = real_router(tmp.path()).await;
    let http = reqwest::Client::new();
    let json = |r: reqwest::Response| async move { r.json::<Value>().await.unwrap() };

    let put = http
        .put(format!("{base}/v1/budgets"))
        .json(&serde_json::json!({ "name": jobs::GLOBAL_BUDGET, "limit_usd": 0.05 }))
        .send()
        .await
        .unwrap();
    assert!(put.status().is_success());
    let listed = json(http.get(format!("{base}/v1/budgets")).send().await.unwrap()).await;
    let b = &listed["budgets"][0];
    let global = BudgetView {
        scope: "global".into(),
        limit_usd: b["limit_usd"].as_f64().unwrap(),
        spent_usd: b["spent_usd"].as_f64().unwrap(),
    };

    let input: Value = serde_json::from_str(
        &std::fs::read_to_string(
            repo_providers().join("openrouter/fixtures/raw/e2e-composer-input.json"),
        )
        .unwrap(),
    )
    .unwrap();
    let req = JobRequest {
        provider: "openrouter".into(),
        model: "image:recraft/recraft-v4.1-flash".into(),
        input: input.as_object().unwrap().clone(),
        estimated_cost_usd: Some(0.007),
        project: Some("Phase 4 real run".into()),
        threads: vec![],
        loras: vec![],
    };
    jobs::check_budgets(req.estimated_cost_usd, &[global]).unwrap();
    assert!(jobs::skip_preflight(&req.provider, &req.model));
    let started = Instant::now();
    let job = json(
        http.post(format!("{base}/v1/jobs"))
            .json(&jobs::router_body(&req, true))
            .send()
            .await
            .unwrap(),
    )
    .await;
    let id = job["id"]
        .as_str()
        .unwrap_or_else(|| panic!("{job}"))
        .to_owned();
    let mut done = Value::Null;
    while started.elapsed() < Duration::from_secs(120) {
        done = json(
            http.get(format!("{base}/v1/jobs/{id}?wait_secs=20"))
                .send()
                .await
                .unwrap(),
        )
        .await;
        if Phase::of(&done).finished() {
            break;
        }
    }
    assert_eq!(Phase::of(&done), Phase::Done, "{done}");
    println!(
        "real run: job {id} done in {:.1}s, cost {} {}, estimate {}",
        started.elapsed().as_secs_f64(),
        done["cost"],
        done["cost_unit"],
        done["estimate_usd"]
    );
    let q = format!(
        "limit=10&collection={}",
        crate::library::encode("Phase 4 real run")
    );
    let assets = json(
        http.get(format!("{base}/v1/assets?{q}"))
            .send()
            .await
            .unwrap(),
    )
    .await;
    let list = json(
        http.get(format!("{base}/v1/jobs?{q}"))
            .send()
            .await
            .unwrap(),
    )
    .await;
    let items = crate::library::merge(
        assets["assets"].as_array().unwrap(),
        list["jobs"].as_array().unwrap(),
        Some("Phase 4 real run"),
        &Default::default(),
    );
    assert_eq!(items.len(), 1);
    let a = items[0].asset.as_ref().unwrap();
    println!(
        "real run: asset {} {} {}x{}",
        a["id"], a["mime"], a["width"], a["height"]
    );
    let r = crate::media::serve_file(
        std::path::Path::new(a["path"].as_str().unwrap()),
        a["mime"].as_str().unwrap_or("image/webp"),
        Some("bytes=0-15"),
    )
    .await;
    assert_eq!(r.status(), tauri::http::StatusCode::PARTIAL_CONTENT);
    let after = json(http.get(format!("{base}/v1/budgets")).send().await.unwrap()).await;
    println!("real run: global budget after {}", after["budgets"][0]);
    router.stop().await;
}

/// Router with the OpenRouter key from the environment, in its own temporary home.
async fn real_router(dir: &Path) -> (std::sync::Arc<Sidecar>, String) {
    const KEY: &str = "OPENROUTER_API_KEY";
    let key = std::env::var(KEY).expect("set OPENROUTER_API_KEY");
    let keys = std::sync::Arc::new(KeyStore::file(dir.join("keys.json")));
    keys.set_names(vec![KEY.into()]);
    keys.set(KEY, &key).unwrap();
    let (env_keys, name_keys) = (keys.clone(), keys.clone());
    let router = Sidecar::start(sidecar::Config {
        binary: router_binary(),
        home: dir.join("router"),
        log_file: dir.join("router.log"),
        clear_env: Box::new(move || name_keys.names()),
        env: Box::new(move || env_keys.env().unwrap()),
    });
    let mut rx = router.subscribe();
    tokio::time::timeout(
        Duration::from_secs(40),
        rx.wait_for(|s| s.state == State::Healthy),
    )
    .await
    .expect("router did not become healthy")
    .unwrap();
    let base = router.base_url().unwrap();
    (router, base)
}

/// Paid, manual only (about 0.015 USD): image-to-video with a local start frame. OpenRouter's built-in
/// spec has no `[upload]`, so the reference goes in as a `data:` URI, exactly as `jobs::prepare` does.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "paid: needs OPENROUTER_API_KEY and costs about 0.015 USD"]
async fn real_openrouter_i2v_local_start_frame() {
    use crate::jobs::{self, JobRequest, Phase};
    use base64::Engine;
    let tmp = tempfile::tempdir().unwrap();
    let (router, base) = real_router(tmp.path()).await;
    let http = reqwest::Client::new();
    let json = |r: reqwest::Response| async move { r.json::<Value>().await.unwrap() };

    let frame =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../public/sample/img/city-neon-16x9.webp");
    let imported = json(
        http.post(format!("{base}/v1/assets"))
            .json(&serde_json::json!({ "path": frame }))
            .send()
            .await
            .unwrap(),
    )
    .await;
    let start = imported["id"]
        .as_str()
        .unwrap_or_else(|| panic!("{imported}"))
        .to_owned();
    let provider = json(
        http.get(format!("{base}/v1/providers/openrouter"))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert!(
        provider["upload"].is_null(),
        "OpenRouter gained [upload]: {provider}"
    );

    let text = std::fs::read_to_string(
        repo_providers().join("openrouter/fixtures/raw/e2e-composer-i2v-input.json"),
    )
    .unwrap()
    .replace("{{asset:START}}", &format!("{{{{asset:{start}}}}}"));
    let mut input: Value = serde_json::from_str(&text).unwrap();
    let uri = format!(
        "data:image/webp;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(std::fs::read(&frame).unwrap())
    );
    let uris = std::collections::HashMap::from([(start.clone(), uri)]);
    assert_eq!(jobs::inline_assets(&mut input, &uris), 1);
    let req = JobRequest {
        provider: "openrouter".into(),
        model: "video:tbc/mischief-1".into(),
        input: input.as_object().unwrap().clone(),
        estimated_cost_usd: Some(0.015),
        project: Some("Phase 4 real run".into()),
        threads: vec![],
        loras: vec![],
    };
    assert!(!jobs::skip_preflight(&req.provider, &req.model));
    let pf = json(
        http.post(format!("{base}/v1/jobs/preflight"))
            .json(&jobs::router_body(&req, false))
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(pf["ready"], true, "{}", pf["checks"]);
    let started = Instant::now();
    let job = json(
        http.post(format!("{base}/v1/jobs"))
            .json(&jobs::router_body(&req, false))
            .send()
            .await
            .unwrap(),
    )
    .await;
    let id = job["id"]
        .as_str()
        .unwrap_or_else(|| panic!("{job}"))
        .to_owned();
    let mut done = Value::Null;
    while started.elapsed() < Duration::from_secs(300) {
        done = json(
            http.get(format!("{base}/v1/jobs/{id}?wait_secs=30"))
                .send()
                .await
                .unwrap(),
        )
        .await;
        if Phase::of(&done).finished() {
            break;
        }
    }
    assert_eq!(Phase::of(&done), Phase::Done, "{}", done["error"]);
    let a = &done["assets"][0];
    println!(
        "real run: i2v job {id} done in {:.1}s, cost {} {}, asset {} {} {}x{} {}s",
        started.elapsed().as_secs_f64(),
        done["cost"],
        done["cost_unit"],
        a["id"],
        a["mime"],
        a["width"],
        a["height"],
        a["duration_secs"]
    );
    router.stop().await;
}

/// Router with the given keys and the repo's package specs, in its own temporary home.
async fn router_with(dir: &Path, keys: &[(&str, String)]) -> (std::sync::Arc<Sidecar>, String) {
    let bin = router_binary();
    let check = router_spec_check(&bin);
    let reg = Registry::discover(&repo_providers(), Path::new("/none"), true, &check);
    reg.sync_router_specs(&dir.join("router")).unwrap();
    let store = std::sync::Arc::new(KeyStore::file(dir.join("keys.json")));
    store.set_names(reg.key_names());
    for (k, v) in keys {
        store.set(k, v).unwrap();
    }
    let (env_keys, name_keys) = (store.clone(), store.clone());
    let router = Sidecar::start(sidecar::Config {
        binary: bin.clone(),
        home: dir.join("router"),
        log_file: dir.join("router.log"),
        clear_env: Box::new(move || name_keys.names()),
        env: Box::new(move || env_keys.env().unwrap()),
    });
    let mut rx = router.subscribe();
    tokio::time::timeout(
        Duration::from_secs(40),
        rx.wait_for(|s| s.state == State::Healthy),
    )
    .await
    .expect("router did not become healthy")
    .unwrap();
    let base = router.base_url().unwrap();
    (router, base)
}

async fn import(http: &reqwest::Client, base: &str, file: &Path) -> String {
    let v: Value = http
        .post(format!("{base}/v1/assets"))
        .json(&serde_json::json!({ "path": file, "prompt": "e2e import" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    v["asset"]["id"]
        .as_str()
        .or(v["id"].as_str())
        .unwrap_or_else(|| panic!("{v}"))
        .to_owned()
}

/// Presets and references against the pinned router, no cost: snippets expand in the provider input
/// (preflight shows it), references keep order and roles, characters land in app.db.
#[tokio::test(flavor = "multi_thread")]
async fn presets_and_references_through_the_real_router() {
    let tmp = tempfile::tempdir().unwrap();
    let (router, base) = router_with(tmp.path(), &[("MOCK_API_KEY", "mock".into())]).await;
    let http = reqwest::Client::new();
    let send = |m: reqwest::Method, path: &str, body: Option<Value>| {
        let mut r = http.request(m, format!("{base}{path}"));
        if let Some(b) = body {
            r = r.json(&b);
        }
        async move {
            let res = r.send().await.unwrap();
            let status = res.status();
            let v: Value = res.json().await.unwrap_or(Value::Null);
            assert!(status.is_success(), "{status}: {v}");
            v
        }
    };

    // Preset = snippet (`PUT /v1/snippets`), listed with its description as the label.
    send(
        reqwest::Method::PUT,
        "/v1/snippets",
        Some(serde_json::json!({ "name": "camera_orbit", "text": "smooth orbiting camera move", "description": "Orbit" })),
    )
    .await;
    let list = send(reqwest::Method::GET, "/v1/snippets", None).await;
    assert_eq!(list["snippets"][0]["name"], "camera_orbit");
    assert_eq!(list["snippets"][0]["description"], "Orbit");

    // Reference with two images and roles, as Character Studio saves it.
    let sample = repo_providers().join("../public/sample/img");
    let a = import(&http, &base, &sample.join("portrait-red-1x1.webp")).await;
    let b = import(&http, &base, &sample.join("portrait-red-3x4.webp")).await;
    let images = [
        crate::references::RefImage {
            asset_id: a.clone(),
            role: Some("face".into()),
        },
        crate::references::RefImage {
            asset_id: b.clone(),
            role: Some("body".into()),
        },
    ];
    send(
        reqwest::Method::POST,
        "/v1/references",
        Some(crate::references::save_body(
            "Mara",
            "character",
            "adult woman, red jacket",
            &images,
        )),
    )
    .await;
    for img in &images {
        send(
            reqwest::Method::POST,
            "/v1/references/Mara/assets",
            Some(serde_json::json!({ "asset_ids": [img.asset_id], "role": img.role })),
        )
        .await;
    }
    let refs = send(reqwest::Method::GET, "/v1/references?limit=1000", None).await;
    let r = &refs["references"][0];
    assert_eq!(r["name"], "Mara");
    assert_eq!(r["kind"], "character");
    let held: Vec<(&str, &str)> = r["assets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| (x["id"].as_str().unwrap(), x["role"].as_str().unwrap()))
        .collect();
    assert_eq!(held, [(a.as_str(), "face"), (b.as_str(), "body")]);

    // Text placeholders expand before the provider sees the input.
    let req = crate::jobs::JobRequest {
        provider: "mock".into(),
        model: "mock/still-fast".into(),
        input: serde_json::json!({
            "prompt": "A portrait {{snippet:camera_orbit}}, {{ref:Mara.description}}",
            "aspect_ratio": "1:1"
        })
        .as_object()
        .unwrap()
        .clone(),
        estimated_cost_usd: None,
        project: None,
        threads: vec![],
        loras: vec![],
    };
    let pf = send(
        reqwest::Method::POST,
        "/v1/jobs/preflight",
        Some(crate::jobs::router_body(&req, false)),
    )
    .await;
    assert_eq!(
        pf["input"]["prompt"], "A portrait smooth orbiting camera move, adult woman, red jacket",
        "{pf}"
    );

    // Unknown snippet: the preflight says so instead of sending.
    let mut bad = req.clone();
    bad.input.insert("prompt".into(), "{{snippet:nope}}".into());
    let pf = send(
        reqwest::Method::POST,
        "/v1/jobs/preflight",
        Some(crate::jobs::router_body(&bad, false)),
    )
    .await;
    assert_eq!(pf["ready"], false, "{pf}");

    // Characters: views in app.db next to the router reference.
    let mut conn = crate::db::open(&tmp.path().join("app.db")).unwrap();
    let id = crate::db::save_character(
        &mut conn,
        None,
        "Mara",
        "Mara",
        "adult woman, red jacket",
        &[
            crate::db::CharacterImage {
                view: "face".into(),
                asset_id: a.clone(),
            },
            crate::db::CharacterImage {
                view: "body".into(),
                asset_id: b.clone(),
            },
        ],
    )
    .unwrap();
    assert_eq!(crate::db::characters(&conn).unwrap()[0].id, id);

    send(reqwest::Method::DELETE, "/v1/references/Mara", None).await;
    send(reqwest::Method::DELETE, "/v1/snippets/camera_orbit", None).await;
    let refs = send(reqwest::Method::GET, "/v1/references", None).await;
    assert!(refs["references"].as_array().unwrap().is_empty());
    // Deleting a reference keeps its images in the library.
    send(reqwest::Method::GET, &format!("/v1/assets/{a}"), None).await;
    router.stop().await;
}

fn env_key(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("set {name}"))
}

/// Paid prompt-AI calls through the core's client: enhance, describe (vision) and a character
/// expansion on OpenRouter and SpicyAPI with the packages' default models.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "paid: needs OPENROUTER_API_KEY and SPICYAPI_API_KEY, well under 0.01 USD"]
async fn real_prompt_ai_calls() {
    use crate::llm::{self, ChatRequest, Endpoint, LlmEvent};
    use base64::Engine;
    let reg = Registry::discover(&repo_providers(), Path::new("/none"), false, &|_: &Path| {
        Ok(String::new())
    });
    let enhance = include_str!("../../src/prompt-ai/prompts/enhance.image.md");
    let describe = include_str!("../../src/prompt-ai/prompts/describe.image.md");
    let expand = format!(
        "{}\n\n{}",
        include_str!("../../src/prompt-ai/prompts/character.expand.md"),
        llm::ADULT_RULE
    );
    let image =
        std::fs::read(repo_providers().join("../public/sample/img/city-neon-1x1.webp")).unwrap();
    let data_url = format!(
        "data:image/webp;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(image)
    );
    let http = llm::LlmState::new().http;
    for (pkg, env) in [
        ("openrouter", "OPENROUTER_API_KEY"),
        ("spicyapi", "SPICYAPI_API_KEY"),
    ] {
        let ep = Endpoint::from_package(reg.get(pkg).unwrap()).unwrap();
        let key = env_key(env);
        let model = ep.default_model.clone().unwrap();
        let started = Instant::now();
        let models = llm::fetch_models(&http, &ep, Some(&key)).await.unwrap();
        let m = models
            .iter()
            .find(|m| m.id == model)
            .expect("default model listed");
        println!(
            "{pkg}: {} models, {model} vision {:?} ({:.1}s)",
            models.len(),
            m.vision,
            started.elapsed().as_secs_f64()
        );
        let calls = [
            (
                "enhance",
                enhance.to_owned(),
                serde_json::json!("Prompt: a lighthouse at dusk"),
            ),
            (
                "describe",
                describe.to_owned(),
                serde_json::json!([{ "type": "text", "text": "Describe this image." }, { "type": "image", "assetId": "img" }]),
            ),
            (
                "character",
                expand.clone(),
                serde_json::json!("Description: a retired ship captain"),
            ),
        ];
        for (task, system, user) in calls {
            let req: ChatRequest = serde_json::from_value(serde_json::json!({
                "id": task, "providerId": pkg, "model": model, "task": task, "maxTokens": 1500,
                "messages": [{ "role": "system", "content": system }, { "role": "user", "content": user }]
            }))
            .unwrap();
            let images = std::collections::HashMap::from([("img".to_owned(), data_url.clone())]);
            let body = req.body(&images).unwrap();
            let started = Instant::now();
            let mut text = String::new();
            let mut done = None;
            let mut first = None;
            llm::stream_chat(
                &http,
                &ep,
                Some(&key),
                &body,
                std::sync::Arc::new(tokio::sync::Notify::new()),
                &mut |e| match e {
                    LlmEvent::Delta { text: t } => {
                        first.get_or_insert(started.elapsed());
                        text.push_str(&t);
                    }
                    other => done = Some(other),
                },
            )
            .await
            .unwrap_or_else(|e| {
                panic!(
                    "{pkg} {task}: {}",
                    crate::keys::redact_with(&e, std::slice::from_ref(&key))
                )
            });
            assert!(
                matches!(
                    done,
                    Some(LlmEvent::Done {
                        cancelled: false,
                        ..
                    })
                ),
                "{done:?}"
            );
            assert!(text.trim().len() > 20, "{pkg} {task}: {text}");
            println!(
                "{pkg} {task}: first token {:.1}s, total {:.1}s, {done:?}\n  {}",
                first.unwrap_or_default().as_secs_f64(),
                started.elapsed().as_secs_f64(),
                text.trim().replace('\n', " ")
            );
        }
    }
}

/// The paid Character Studio run: portrait → full body (face as reference) → side view (face and
/// body), with the inputs the wizard builds (`providers/spicyapi/fixtures/raw/character-run-inputs.json`,
/// pinned by src/characters/studio.test.ts), saved as a router reference with views.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "paid: needs SPICYAPI_API_KEY, about 0.035 USD on openai/gpt-image-2"]
async fn real_character_run_spicyapi() {
    use crate::jobs::{JobRequest, Phase};
    let tmp = tempfile::tempdir().unwrap();
    let key = env_key("SPICYAPI_API_KEY");
    let (router, base) = router_with(tmp.path(), &[("SPICYAPI_API_KEY", key)]).await;
    let http = reqwest::Client::new();
    let inputs: Value = serde_json::from_str(
        &std::fs::read_to_string(
            repo_providers().join("spicyapi/fixtures/raw/character-run-inputs.json"),
        )
        .unwrap(),
    )
    .unwrap();
    let out_dir = std::env::var("ECRU_RUN_OUT")
        .ok()
        .map(std::path::PathBuf::from);
    let mut ids: std::collections::HashMap<&str, String> = Default::default();
    let mut total = 0.0;
    for (view, model, placeholder) in [
        ("face", "openai/gpt-image-2/text-to-image", "FACE_ASSET"),
        ("body", "openai/gpt-image-2/edit", "BODY_ASSET"),
        ("side", "openai/gpt-image-2/edit", "SIDE_ASSET"),
    ] {
        let mut text = inputs[view].to_string();
        for (k, v) in &ids {
            text = text.replace(k, v);
        }
        let input: Value = serde_json::from_str(&text).unwrap();
        let req = JobRequest {
            provider: "spicyapi".into(),
            model: model.into(),
            input: input.as_object().unwrap().clone(),
            estimated_cost_usd: None,
            project: Some("Phase 5 character run".into()),
            threads: vec![],
            loras: vec![],
        };
        let body = crate::jobs::router_body(&req, false);
        let pf: Value = http
            .post(format!("{base}/v1/jobs/preflight"))
            .json(&body)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(pf["ready"], true, "{view} preflight: {pf}");
        let est = pf["estimate_usd"].as_f64().unwrap_or(0.0);
        assert!(
            total + est < 0.16,
            "would pass 80 % of the phase budget: {total} + {est}"
        );
        let started = Instant::now();
        let job: Value = http
            .post(format!("{base}/v1/jobs"))
            .json(&body)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let id = job["id"]
            .as_str()
            .unwrap_or_else(|| panic!("{job}"))
            .to_owned();
        let mut done = Value::Null;
        while started.elapsed() < Duration::from_secs(300) {
            done = http
                .get(format!("{base}/v1/jobs/{id}?wait_secs=30"))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            if Phase::of(&done).finished() {
                break;
            }
        }
        assert_eq!(Phase::of(&done), Phase::Done, "{view}: {done}");
        let asset = &done["assets"][0];
        let cost = done["cost"].as_f64().unwrap_or(0.0);
        total += cost;
        println!(
            "{view}: job {id} {model} done in {:.1}s, cost {cost} {} (preflight estimate {est}), {}x{} {}",
            started.elapsed().as_secs_f64(),
            done["cost_unit"],
            asset["width"],
            asset["height"],
            asset["mime"],
        );
        if let (Some(dir), Some(path)) = (&out_dir, asset["path"].as_str()) {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::copy(
                path,
                dir.join(format!(
                    "{view}.{}",
                    path.rsplit('.').next().unwrap_or("png")
                )),
            )
            .unwrap();
        }
        ids.insert(placeholder, asset["id"].as_str().unwrap().to_owned());
    }
    // Saved like Character Studio's "Save": one reference, a role per view.
    let images: Vec<crate::references::RefImage> = [
        ("face", "FACE_ASSET"),
        ("body", "BODY_ASSET"),
        ("side", "SIDE_ASSET"),
    ]
    .iter()
    .map(|(v, k)| crate::references::RefImage {
        asset_id: ids[k].clone(),
        role: Some((*v).into()),
    })
    .collect();
    let save = crate::references::save_body(
        "Phase 5 test character",
        "character",
        "a man in his forties",
        &images,
    );
    assert!(
        http.post(format!("{base}/v1/references"))
            .json(&save)
            .send()
            .await
            .unwrap()
            .status()
            .is_success()
    );
    for img in &images {
        let r = http
            .post(format!(
                "{base}/v1/references/{}/assets",
                crate::library::encode("Phase 5 test character")
            ))
            .json(&serde_json::json!({ "asset_ids": [img.asset_id], "role": img.role }))
            .send()
            .await
            .unwrap();
        assert!(r.status().is_success());
    }
    let r: Value = http
        .get(format!(
            "{base}/v1/references/{}",
            crate::library::encode("Phase 5 test character")
        ))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let roles: Vec<&str> = r["assets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["role"].as_str().unwrap())
        .collect();
    assert_eq!(roles, ["face", "body", "side"]);
    // Lineage: the side view descends from face and body.
    let lineage: Value = http
        .get(format!("{base}/v1/assets/{}/lineage", ids["SIDE_ASSET"]))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    println!(
        "side lineage ancestors: {}",
        lineage["ancestors"].as_array().map_or(0, Vec::len)
    );
    println!("character run total: {total} USD");
    router.stop().await;
}

/// NanoGPT through the real router without cost: preflight sends nothing. Image jobs (synchronous,
/// no poll step) and `video:` jobs both pass preflight, `{{asset:…}}` references become `data:`
/// URIs through the spec's `data_uri` upload, and `quote_input`'s router upload returns the same.
#[tokio::test(flavor = "multi_thread")]
async fn nanogpt_jobs_preflight_through_the_real_router() {
    let tmp = tempfile::tempdir().unwrap();
    // A placeholder key: preflight and uploads of type data_uri never reach NanoGPT.
    let (router, base) =
        router_with(tmp.path(), &[("NANOGPT_API_KEY", "nanogpt-test".into())]).await;
    let http = reqwest::Client::new();
    let sample = repo_providers().join("../public/sample/img");
    let asset = import(&http, &base, &sample.join("abstract-amber-1x1.webp")).await;
    let fixture = |name: &str| -> Value {
        let text = std::fs::read_to_string(
            repo_providers().join(format!("nanogpt/fixtures/raw/{name}.json")),
        )
        .unwrap()
        .replace("START_ASSET", &asset);
        serde_json::from_str(&text).unwrap()
    };
    for name in ["e2e-t2i-input", "e2e-edit-input", "e2e-i2v-input"] {
        let f = fixture(name);
        let req = crate::jobs::JobRequest {
            provider: "nanogpt".into(),
            model: f["model"].as_str().unwrap().into(),
            input: f["input"].as_object().unwrap().clone(),
            estimated_cost_usd: Some(0.02),
            project: None,
            threads: vec![],
            loras: vec![],
        };
        assert!(!crate::jobs::skip_preflight(&req.provider, &req.model));
        let pf: Value = http
            .post(format!("{base}/v1/jobs/preflight"))
            .json(&crate::jobs::router_body(&req, false))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(pf["ready"], true, "{name}: {pf}");
        let text = pf.to_string();
        assert!(!text.contains("nanogpt-test"), "{name}: key in preflight");
        if name != "e2e-t2i-input" {
            assert!(
                text.contains("1 file(s) to upload") || text.contains("upload"),
                "{name}: {pf}"
            );
        }
    }
    let up: Value = http
        .post(format!("{base}/v1/assets/{asset}/upload"))
        .json(&serde_json::json!({ "provider": "nanogpt" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(up["kind"], "data_uri", "{up}");
    assert!(
        up["reference"]
            .as_str()
            .unwrap()
            .starts_with("data:image/webp;base64,")
    );
    router.stop().await;
}

/// POST /check-balance with the key (x-api-key), in USD.
async fn nanogpt_balance(http: &reqwest::Client, key: &str) -> f64 {
    let v: Value = http
        .post("https://api.nano-gpt.com/api/check-balance")
        .header("x-api-key", key)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    crate::catalog::parse_usd(&v, "/usd_balance").unwrap_or_else(|| panic!("balance: {v}"))
}

/// Free quote from the endpoints in providers/nanogpt/catalog.yaml.
async fn nanogpt_quote(http: &reqwest::Client, model: &str, input: &Value) -> f64 {
    let (url, body) = match model.strip_prefix("video:") {
        Some(id) => (
            "estimate-video-cost",
            serde_json::json!({ "model": id, "settings": input }),
        ),
        None => {
            let mut b = input.clone();
            b["model"] = model.into();
            b["nImages"] = 1.into();
            ("estimate-image-cost", b)
        }
    };
    let v: Value = http
        .post(format!("https://api.nano-gpt.com/api/{url}"))
        .json(&body)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    v["cost"].as_f64().unwrap_or_else(|| panic!("quote: {v}"))
}

/// The cheapest NanoGPT T2I, edit with one reference and image-to-video (inputs = what the
/// Composer builds, pinned by src/catalog/nanogpt.test.ts). Stops before 80 % of 0.10 USD.
/// `ECRU_RUN_OUT` keeps the outputs, `ECRU_TRACE_OUT` the job traces for fixtures (sanitize first).
#[tokio::test(flavor = "multi_thread")]
#[ignore = "paid: needs NANOGPT_API_KEY, about 0.027 USD (0.002 + 0.005 + 0.02)"]
async fn real_nanogpt_run() {
    use crate::jobs::{JobRequest, Phase};
    let tmp = tempfile::tempdir().unwrap();
    let key = env_key("NANOGPT_API_KEY");
    let (router, base) = router_with(tmp.path(), &[("NANOGPT_API_KEY", key.clone())]).await;
    let http = reqwest::Client::new();
    let before = nanogpt_balance(&http, &key).await;
    println!("balance before: {before} USD");
    let out = |var: &str| std::env::var(var).ok().map(PathBuf::from);
    let mut start: Option<String> = None;
    // Spend of earlier runs in this phase counts toward the same 0.10 USD budget.
    let spent: f64 = std::env::var("ECRU_SPENT_USD")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0.0);
    let mut total = 0.0;
    for name in ["e2e-t2i-input", "e2e-edit-input", "e2e-i2v-input"] {
        let mut text = std::fs::read_to_string(
            repo_providers().join(format!("nanogpt/fixtures/raw/{name}.json")),
        )
        .unwrap();
        if let Some(id) = &start {
            text = text.replace("START_ASSET", id);
        }
        let f: Value = serde_json::from_str(&text).unwrap();
        let model = f["model"].as_str().unwrap();
        let quote = nanogpt_quote(&http, model, &f["input"]).await;
        assert!(
            spent + total + quote < 0.08,
            "would pass 80 % of the 0.10 USD budget: {spent} + {total} + {quote}"
        );
        let req = JobRequest {
            provider: "nanogpt".into(),
            model: model.into(),
            input: f["input"].as_object().unwrap().clone(),
            estimated_cost_usd: Some(quote),
            project: Some("Phase 6 NanoGPT run".into()),
            threads: vec![],
            loras: vec![],
        };
        let started = Instant::now();
        let job: Value = http
            .post(format!("{base}/v1/jobs"))
            .json(&crate::jobs::router_body(&req, false))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let id = job["id"]
            .as_str()
            .unwrap_or_else(|| panic!("{job}"))
            .to_owned();
        let mut done = Value::Null;
        while started.elapsed() < Duration::from_secs(600) {
            done = http
                .get(format!("{base}/v1/jobs/{id}?wait_secs=30"))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            if Phase::of(&done).finished() {
                break;
            }
        }
        if let Some(dir) = out("ECRU_TRACE_OUT") {
            let trace: Value = http
                .get(format!("{base}/v1/jobs/{id}?debug=true"))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join(format!("{name}.json")), trace.to_string()).unwrap();
        }
        assert_eq!(Phase::of(&done), Phase::Done, "{name}: {done}");
        let cost = done["cost"].as_f64().unwrap_or(0.0);
        total += cost;
        let asset = &done["assets"][0];
        println!(
            "{name}: job {id} {model} done in {:.1}s, cost {cost} (quote {quote}), {}x{} {}",
            started.elapsed().as_secs_f64(),
            asset["width"],
            asset["height"],
            asset["mime"]
        );
        if let (Some(dir), Some(path)) = (out("ECRU_RUN_OUT"), asset["path"].as_str()) {
            std::fs::create_dir_all(&dir).unwrap();
            let ext = path.rsplit('.').next().unwrap_or("bin");
            std::fs::copy(path, dir.join(format!("{name}.{ext}"))).unwrap();
        }
        if start.is_none() {
            start = asset["id"].as_str().map(str::to_owned);
        }
    }
    let after = nanogpt_balance(&http, &key).await;
    println!(
        "balance after: {after} USD (difference {:.6}, router costs {total:.6})",
        before - after
    );
    router.stop().await;
}

/// A tiny valid `.safetensors` file for upload tests (header only, no tensors).
pub fn tiny_safetensors(path: &Path) {
    let head = br#"{"__metadata__":{"format":"pt"}}"#;
    let mut b = (head.len() as u64).to_le_bytes().to_vec();
    b.extend_from_slice(head);
    std::fs::write(path, b).unwrap();
}

fn lora_entry(kind: &str) -> crate::db::Lora {
    crate::db::Lora {
        id: String::new(),
        name: format!("e2e {kind}"),
        base_family: "mock-still".into(),
        source_kind: kind.into(),
        url: None,
        file_name: None,
        file_path: None,
        file_size: None,
        router_asset_id: None,
        provider: None,
        provider_ref: None,
        trigger_words: vec![],
        default_scale: 1.0,
        preview_asset_id: None,
        notes: String::new(),
        character_id: None,
        created_at: String::new(),
        updated_at: String::new(),
    }
}

/// LoRAs without cost: a local file is imported into the router (hidden from the library by its tag),
/// uploaded through the mock's `[upload]`, cached with its expiry, uploaded again when the cache runs out
/// and the router lost the file, and a link passes through; the job then runs with the resolved input.
#[tokio::test(flavor = "multi_thread")]
async fn loras_resolve_through_the_real_router() {
    let _mock = start_mock().await;
    let tmp = tempfile::tempdir().unwrap();
    let (_router, base) = router_with(tmp.path(), &[("MOCK_API_KEY", "mock-key-e2e".into())]).await;
    let http = reqwest::Client::new();
    let db = std::sync::Mutex::new(crate::db::open(&tmp.path().join("app.db")).unwrap());
    let file = tmp.path().join("film.safetensors");
    tiny_safetensors(&file);

    let mut local = lora_entry("localFile");
    local.file_path = Some(file.to_string_lossy().into_owned());
    let mut link = lora_entry("url");
    link.url = Some("https://huggingface.co/a/b/resolve/main/c.safetensors".into());
    let mut elsewhere = lora_entry("providerRef");
    elsewhere.provider = Some("spicyapi".into());
    elsewhere.provider_ref = Some("spicy://f/fil_x".into());
    let (lid, uid, rid) = {
        let c = db.lock().unwrap();
        (
            crate::db::insert_lora(&c, &local).unwrap(),
            crate::db::insert_lora(&c, &link).unwrap(),
            crate::db::insert_lora(&c, &elsewhere).unwrap(),
        )
    };
    let cx = crate::loras::Ctx {
        http: &http,
        base: base.clone(),
        db: &db,
        policy: Box::new(|p| {
            Ok(if p == "mock" {
                crate::loras::Mode::Upload(120)
            } else {
                crate::loras::Mode::Links
            })
        }),
    };
    let uploads = || async {
        reqwest::get("http://127.0.0.1:8799/v1/uploads")
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap()["uploads"]
            .as_u64()
            .unwrap()
    };
    let before = uploads().await;
    let template = serde_json::json!({
        "prompt": "a lantern",
        "loras": [{ "path": format!("{{{{lora:{lid}}}}}"), "scale": 0.5 }, { "path": format!("{{{{lora:{uid}}}}}"), "scale": 1 }],
    });

    let mut input = template.clone();
    crate::loras::resolve_with(&cx, "mock", &mut input)
        .await
        .unwrap();
    let first = input["loras"][0]["path"].as_str().unwrap().to_owned();
    assert!(first.starts_with("mock://f/"), "{input}");
    assert_eq!(input["loras"][1]["path"], link.url.clone().unwrap());
    assert_eq!(uploads().await, before + 1);

    // Cached: no second upload.
    let mut again = template.clone();
    crate::loras::resolve_with(&cx, "mock", &mut again)
        .await
        .unwrap();
    assert_eq!(again, input);
    assert_eq!(uploads().await, before + 1);

    // The router library does not show LoRA files.
    let assets: Value = http
        .get(format!("{base}/v1/assets?limit=50"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let list = assets["assets"].as_array().unwrap();
    assert_eq!(list.len(), 1, "{assets}");
    assert!(crate::library::merge(list, &[], None, &Default::default()).is_empty());

    // The cache runs out and the router lost its copy: imported and uploaded again.
    let asset = crate::db::lora(&db.lock().unwrap(), &lid)
        .unwrap()
        .unwrap()
        .router_asset_id
        .unwrap();
    http.delete(format!("{base}/v1/assets/{asset}"))
        .send()
        .await
        .unwrap();
    crate::db::put_upload(
        &db.lock().unwrap(),
        &lid,
        "mock",
        &first,
        crate::loras::now() + 10,
    )
    .unwrap();
    let mut fresh = template.clone();
    crate::loras::resolve_with(&cx, "mock", &mut fresh)
        .await
        .unwrap();
    let second = fresh["loras"][0]["path"].as_str().unwrap().to_owned();
    assert_ne!(second, first, "a new upload");
    assert_eq!(uploads().await, before + 2);
    let (r, exp) = crate::db::upload_of(&db.lock().unwrap(), &lid, "mock")
        .unwrap()
        .unwrap();
    assert_eq!(r, second);
    assert!(exp > crate::loras::now() + 100, "fresh expiry");

    // Wrong provider or no upload support: clear errors instead of a silent failure.
    let mut other = serde_json::json!({ "loras": [{ "path": format!("{{{{lora:{rid}}}}}") }] });
    let e = crate::loras::resolve_with(&cx, "mock", &mut other)
        .await
        .unwrap_err();
    assert!(e.contains("stored at spicyapi"), "{e}");
    let mut no_upload = template.clone();
    let e = crate::loras::resolve_with(&cx, "fal", &mut no_upload)
        .await
        .unwrap_err();
    assert!(e.contains("only as links"), "{e}");

    // The job runs with the resolved input (the mock refuses unresolved paths).
    let req = crate::jobs::JobRequest {
        provider: "mock".into(),
        model: "mock/still-lora".into(),
        input: fresh.as_object().unwrap().clone(),
        estimated_cost_usd: Some(0.003),
        project: None,
        threads: vec![],
        loras: vec![],
    };
    let job: Value = http
        .post(format!("{base}/v1/jobs"))
        .json(&crate::jobs::router_body(&req, false))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let id = job["id"].as_str().unwrap_or_else(|| panic!("{job}"));
    let mut done = Value::Null;
    for _ in 0..10 {
        done = http
            .get(format!("{base}/v1/jobs/{id}?wait_secs=5"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        if done["status"] == "done" || done["status"] == "failed" {
            break;
        }
    }
    assert_eq!(done["status"], "done", "{done}");
}

/// Training without cost: the mock trainer gets the zip through a signed upload, runs, and the result
/// lands in the LoRA library linked to the character; a failing run ends `failed` with the reason.
#[tokio::test(flavor = "multi_thread")]
async fn training_runs_against_the_mock_trainer() {
    use crate::training::{self, DatasetItem, State};
    let _mock = start_mock().await;
    let tmp = tempfile::tempdir().unwrap();
    let bin = router_binary();
    let check = router_spec_check(&bin);
    let reg = Registry::discover(&repo_providers(), Path::new("/none"), true, &check);
    let pkg = reg.get("mock").unwrap().clone();
    assert!(pkg.is_valid(), "{:?}", pkg.errors);
    let spec = pkg.training.as_ref().unwrap()["trainers"][0].clone();
    assert_eq!(
        training::estimate(&spec, training::steps_for(&spec, None)),
        Some(0.5)
    );

    let mut conn = crate::db::open(&tmp.path().join("app.db")).unwrap();
    let character =
        crate::db::save_character(&mut conn, None, "Mara", "Mara", "adult woman", &[]).unwrap();
    let db = std::sync::Mutex::new(conn);
    let http = reqwest::Client::new();
    let no_redirect = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let seen = events.clone();
    let cx = training::Ctx {
        provider_http: &no_redirect,
        http: &http,
        db: &db,
        loras_dir: tmp.path().join("loras"),
        emit: Box::new(move |t| seen.lock().unwrap().push(t.state.clone())),
    };
    let items = vec![
        DatasetItem {
            ext: "png".into(),
            bytes: b"\x89PNG a".to_vec(),
            caption: "standing".into(),
        },
        DatasetItem {
            ext: "png".into(),
            bytes: b"\x89PNG b".to_vec(),
            caption: "smiling".into(),
        },
    ];
    let start = |trigger: &str| crate::db::Training {
        id: uuid::Uuid::new_v4().to_string(),
        character_id: Some(character.clone()),
        provider: "mock".into(),
        trainer: "mock/trainer".into(),
        name: "Mara LoRA".into(),
        trigger_word: trigger.into(),
        base_family: "mock-still".into(),
        state: State::Uploading.as_str().into(),
        request: serde_json::json!({ "steps": 500 }),
        estimate_usd: Some(0.5),
        error: None,
        lora_id: None,
        created_at: String::new(),
        updated_at: String::new(),
    };

    let ok = start("mara_tw");
    crate::db::save_training(&db.lock().unwrap(), &ok).unwrap();
    let zip = training::dataset_zip(&items, "mara_tw").unwrap();
    training::run(&cx, &pkg, &spec, "mock-key", ok.id.clone(), Some(zip))
        .await
        .unwrap();
    let done = crate::db::training(&db.lock().unwrap(), &ok.id)
        .unwrap()
        .unwrap();
    assert_eq!(done.state, "succeeded", "{done:?}");
    assert!(
        done.request["request_id"]
            .as_str()
            .unwrap()
            .starts_with("tr")
    );
    assert_eq!(
        *events.lock().unwrap(),
        ["queued", "running", "downloading", "succeeded"]
    );
    let lora = crate::db::lora(&db.lock().unwrap(), done.lora_id.as_deref().unwrap())
        .unwrap()
        .unwrap();
    assert_eq!(lora.character_id.as_deref(), Some(character.as_str()));
    assert_eq!(
        (lora.source_kind.as_str(), lora.base_family.as_str()),
        ("localFile", "mock-still")
    );
    assert_eq!(lora.trigger_words, ["mara_tw"]);
    assert!(
        lora.url
            .as_deref()
            .unwrap()
            .ends_with("/files/trained.safetensors")
    );
    assert!(std::path::Path::new(lora.file_path.as_deref().unwrap()).is_file());

    // The key store registers the key for redaction, as in the app.
    let keys = KeyStore::file(tmp.path().join("keys.json"));
    keys.set_names(vec!["MOCK_API_KEY".into()]);
    keys.set("MOCK_API_KEY", "mock-key-train-secret").unwrap();
    let key = keys.get("MOCK_API_KEY").unwrap().unwrap();
    let bad = start("fail");
    crate::db::save_training(&db.lock().unwrap(), &bad).unwrap();
    let zip = training::dataset_zip(&items, "fail").unwrap();
    let e = training::run(&cx, &pkg, &spec, &key, bad.id.clone(), Some(zip))
        .await
        .unwrap_err();
    assert!(e.contains("too few images"), "{e}");
    training::finish_failed(&cx, &bad.id, &e);
    let failed = crate::db::training(&db.lock().unwrap(), &bad.id)
        .unwrap()
        .unwrap();
    assert_eq!(failed.state, "failed");
    let msg = failed.error.unwrap();
    assert!(
        msg.contains("too few images") && !msg.contains("mock-key-train-secret"),
        "{msg}"
    );
    assert!(
        training::transition(&cx, &bad.id, State::Running, |_| {}).is_err(),
        "stays failed"
    );
}

/// SpicyAPI balance in USD (free), for the spend check of the paid runs.
async fn spicy_balance(http: &reqwest::Client, key: &str) -> f64 {
    let v: Value = http
        .get("https://api.spicyapi.ai/api/v1/chat/credit")
        .bearer_auth(key)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    v["data"]["available"].as_str().unwrap().parse().unwrap()
}

/// Submits one job through the router and waits for it; returns the finished job.
async fn run_job(http: &reqwest::Client, base: &str, req: &crate::jobs::JobRequest) -> Value {
    let body = crate::jobs::router_body(req, false);
    let pf: Value = http
        .post(format!("{base}/v1/jobs/preflight"))
        .json(&body)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(pf["ready"], true, "preflight: {pf}");
    let job: Value = http
        .post(format!("{base}/v1/jobs"))
        .json(&body)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let id = job["id"]
        .as_str()
        .unwrap_or_else(|| panic!("{job}"))
        .to_owned();
    let deadline = Instant::now() + Duration::from_secs(300);
    loop {
        let done: Value = http
            .get(format!("{base}/v1/jobs/{id}?wait_secs=30"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        if done["status"] == "done" || done["status"] == "failed" || Instant::now() > deadline {
            return done;
        }
    }
}

/// The paid LoRA runs (Phase 7, about 0.012 USD): FLUX.1 schnell with a small public LoRA from a
/// link, then the same file as a local upload (spicy://f/…, cached for the second resolve).
/// LoRA: goofyai/3D_Render_for_Flux (Apache-2.0, 19 MB, trigger "3D render").
#[tokio::test(flavor = "multi_thread")]
#[ignore = "paid: needs SPICYAPI_API_KEY, about 0.012 USD (2 × 0.006) on flux-1-schnell-lora"]
async fn real_spicyapi_lora_runs() {
    const URL: &str =
        "https://huggingface.co/goofyai/3D_Render_for_Flux/resolve/main/3D_render_flux.safetensors";
    const MODEL: &str = "black-forest-labs/flux-1-schnell-lora/text-to-image";
    let tmp = tempfile::tempdir().unwrap();
    let key = env_key("SPICYAPI_API_KEY");
    let http = reqwest::Client::new();
    let before = spicy_balance(&http, &key).await;
    let (_router, base) = router_with(tmp.path(), &[("SPICYAPI_API_KEY", key.clone())]).await;
    let db = std::sync::Mutex::new(crate::db::open(&tmp.path().join("app.db")).unwrap());
    let cx = crate::loras::Ctx {
        http: &http,
        base: base.clone(),
        db: &db,
        policy: Box::new(|p| {
            Ok(if p == "spicyapi" {
                crate::loras::Mode::Upload(86_400)
            } else {
                crate::loras::Mode::Links
            })
        }),
    };

    let mut link = lora_entry("url");
    link.url = Some(URL.into());
    // The scratch copy of the same LoRA for the upload run; deleted with the temp dir.
    let file = tmp.path().join("3D_render_flux.safetensors");
    let bytes = http.get(URL).send().await.unwrap().bytes().await.unwrap();
    crate::loras::check_safetensors("3D_render_flux.safetensors", bytes.len() as u64, &bytes)
        .unwrap();
    std::fs::write(&file, &bytes).unwrap();
    let mut local = lora_entry("localFile");
    local.file_path = Some(file.to_string_lossy().into_owned());
    let (uid, lid) = {
        let c = db.lock().unwrap();
        (
            crate::db::insert_lora(&c, &link).unwrap(),
            crate::db::insert_lora(&c, &local).unwrap(),
        )
    };

    let mut total = 0.0;
    for (label, id) in [("link", &uid), ("upload", &lid)] {
        let mut input = serde_json::json!({
            "prompt": "3D render, a red paper lantern on a wooden table, soft window light",
            "aspect_ratio": "1:1",
            "loras": [{ "path": format!("{{{{lora:{id}}}}}"), "scale": 1 }],
        });
        crate::loras::resolve_with(&cx, "spicyapi", &mut input)
            .await
            .unwrap();
        let path = input["loras"][0]["path"].as_str().unwrap().to_owned();
        if label == "upload" {
            assert!(path.starts_with("spicy://f/"), "{path}");
            let mut again =
                serde_json::json!({ "loras": [{ "path": format!("{{{{lora:{id}}}}}") }] });
            crate::loras::resolve_with(&cx, "spicyapi", &mut again)
                .await
                .unwrap();
            assert_eq!(again["loras"][0]["path"], path.as_str(), "cached reference");
        } else {
            assert_eq!(path, URL);
        }
        assert!(total + 0.006 < 0.16, "would pass 80 % of the phase budget");
        let req = crate::jobs::JobRequest {
            provider: "spicyapi".into(),
            model: MODEL.into(),
            input: input.as_object().unwrap().clone(),
            estimated_cost_usd: Some(0.006),
            project: Some("Phase 7 LoRA run".into()),
            threads: vec![],
            loras: vec![],
        };
        let started = Instant::now();
        let done = run_job(&http, &base, &req).await;
        assert_eq!(done["status"], "done", "{label}: {done}");
        let cost = done["cost"].as_f64().unwrap_or(0.0);
        total += cost;
        let a = &done["assets"][0];
        println!(
            "{label}: job {} done in {:.1}s, cost {cost} USD, {} {}x{}, lora path {}",
            done["id"],
            started.elapsed().as_secs_f64(),
            a["mime"],
            a["width"],
            a["height"],
            if label == "upload" {
                "spicy://f/…"
            } else {
                URL
            },
        );
        if let Ok(dir) = std::env::var("ECRU_RUN_OUT") {
            let src = a["path"].as_str().unwrap();
            std::fs::copy(
                src,
                std::path::Path::new(&dir).join(format!("lora-{label}.png")),
            )
            .unwrap();
        }
    }
    let after = spicy_balance(&http, &key).await;
    println!("balance {before} -> {after}, jobs {total}");
    assert!(before - after < 0.02, "spent {}", before - after);
}

/// The paid dataset-builder run (Phase 7, about 0.04 USD): one portrait as the character's face, then
/// four dataset images with the wizard's pinned inputs (`fixtures/raw/dataset-run-inputs.json`, Muse
/// Image 1.0 edit, flat 0.0085), zipped with captions as the trainer gets them.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "paid: needs SPICYAPI_API_KEY, about 0.04 USD (portrait + 4 × 0.0085)"]
async fn real_dataset_run_spicyapi() {
    use crate::jobs::JobRequest;
    let tmp = tempfile::tempdir().unwrap();
    let key = env_key("SPICYAPI_API_KEY");
    let spent: f64 = std::env::var("ECRU_SPENT_USD")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0.0);
    let http = reqwest::Client::new();
    let before = spicy_balance(&http, &key).await;
    let (_router, base) = router_with(tmp.path(), &[("SPICYAPI_API_KEY", key.clone())]).await;
    let read = |name: &str| -> Value {
        serde_json::from_str(
            &std::fs::read_to_string(
                repo_providers().join(format!("spicyapi/fixtures/raw/{name}")),
            )
            .unwrap(),
        )
        .unwrap()
    };
    let face_input = read("character-run-inputs.json")["face"].clone();
    let inputs = read("dataset-run-inputs.json");
    let mut total = 0.0;
    let mut run = |model: &str, input: Value, est: f64| {
        assert!(
            spent + total + est < 0.16,
            "would pass 80 % of the phase budget: {spent} + {total} + {est}"
        );
        total += est;
        JobRequest {
            provider: "spicyapi".into(),
            model: model.into(),
            input: input.as_object().unwrap().clone(),
            estimated_cost_usd: Some(est),
            project: Some("Phase 7 dataset run".into()),
            threads: vec![],
            loras: vec![],
        }
    };
    let face_req = run("openai/gpt-image-2/text-to-image", face_input, 0.0051);
    let face = run_job(&http, &base, &face_req).await;
    assert_eq!(face["status"], "done", "{face}");
    let face_id = face["assets"][0]["id"].as_str().unwrap().to_owned();
    println!("face: cost {} USD", face["cost"]);
    let mut items = Vec::new();
    let mut cost = face["cost"].as_f64().unwrap_or(0.0);
    let reqs: Vec<JobRequest> = inputs
        .as_array()
        .unwrap()
        .iter()
        .map(|i| {
            let text = i.to_string().replace("FACE_ASSET", &face_id);
            run(
                "meta/muse-image-1.0/edit",
                serde_json::from_str(&text).unwrap(),
                0.0085,
            )
        })
        .collect();
    let started = Instant::now();
    let mut done = Vec::new();
    for r in &reqs {
        done.push(run_job(&http, &base, r).await);
    }
    for (k, d) in done.iter().enumerate() {
        assert_eq!(d["status"], "done", "image {k}: {d}");
        cost += d["cost"].as_f64().unwrap_or(0.0);
        let a = &d["assets"][0];
        println!(
            "image {k}: cost {} USD, {} {}x{}",
            d["cost"], a["mime"], a["width"], a["height"]
        );
        items.push(crate::training::DatasetItem {
            ext: match a["mime"].as_str() {
                Some("image/jpeg") => "jpg".into(),
                Some("image/webp") => "webp".into(),
                _ => "png".into(),
            },
            bytes: std::fs::read(a["path"].as_str().unwrap()).unwrap(),
            caption: format!("dataset image {}", k + 1),
        });
    }
    println!("4 images in {:.1}s", started.elapsed().as_secs_f64());
    let zip = crate::training::dataset_zip(&items, "testchar_ecru").unwrap();
    if let Ok(dir) = std::env::var("ECRU_RUN_OUT") {
        std::fs::write(std::path::Path::new(&dir).join("dataset.zip"), &zip).unwrap();
    }
    let after = spicy_balance(&http, &key).await;
    println!("balance {before} -> {after}, jobs {cost}");
    assert!(before - after < 0.06, "spent {}", before - after);
}

/// The paid fal LoRA image (about 0.035 USD): FLUX.1 [dev] LoRA through the router's built-in spec with
/// the same public LoRA link. Not run in Phase 7 (no fal key).
#[tokio::test(flavor = "multi_thread")]
#[ignore = "paid: needs FAL_KEY, about 0.035 USD on fal-ai/flux-lora (1 MP)"]
async fn real_fal_lora_image() {
    let tmp = tempfile::tempdir().unwrap();
    let (_router, base) = router_with(tmp.path(), &[("FAL_KEY", env_key("FAL_KEY"))]).await;
    let http = reqwest::Client::new();
    let req = crate::jobs::JobRequest {
        provider: "fal".into(),
        model: "fal-ai/flux-lora".into(),
        input: serde_json::json!({
            "prompt": "3D render, a red paper lantern on a wooden table",
            "image_size": "landscape_4_3",
            "loras": [{ "path": "https://huggingface.co/goofyai/3D_Render_for_Flux/resolve/main/3D_render_flux.safetensors", "scale": 1 }],
        })
        .as_object()
        .unwrap()
        .clone(),
        estimated_cost_usd: Some(0.035),
        project: None,
        threads: vec![],
        loras: vec![],
    };
    let done = run_job(&http, &base, &req).await;
    assert_eq!(done["status"], "done", "{done}");
    println!("fal flux-lora: {}", done["assets"][0]);
}

/// The paid fal LoRA training (about 2 USD at 1000 steps, minutes): FLUX.1 fast training on a dataset
/// zip (`ECRU_DATASET_ZIP`, e.g. the one `real_dataset_run_spicyapi` writes to `ECRU_RUN_OUT`), through
/// the same runner as the app; the LoRA lands as a local file. Not run in Phase 7 (no key, no OK).
#[tokio::test(flavor = "multi_thread")]
#[ignore = "paid: needs FAL_KEY and ECRU_DATASET_ZIP, about 2 USD on fal-ai/flux-lora-fast-training"]
async fn real_fal_training() {
    use crate::training::{self, State};
    let tmp = tempfile::tempdir().unwrap();
    let zip = std::fs::read(env_key("ECRU_DATASET_ZIP")).unwrap();
    let bin = router_binary();
    let check = router_spec_check(&bin);
    let reg = Registry::discover(&repo_providers(), Path::new("/none"), true, &check);
    let pkg = reg.get("fal").unwrap().clone();
    let spec = pkg.training.as_ref().unwrap()["trainers"][0].clone();
    assert_eq!(spec["id"], "fal-ai/flux-lora-fast-training");
    assert_eq!(training::estimate(&spec, Some(1000)), Some(2.0));
    let keys = KeyStore::file(tmp.path().join("keys.json"));
    keys.set_names(vec!["FAL_KEY".into()]);
    keys.set("FAL_KEY", &env_key("FAL_KEY")).unwrap();
    let db = std::sync::Mutex::new(crate::db::open(&tmp.path().join("app.db")).unwrap());
    let http = reqwest::Client::new();
    let no_redirect = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let cx = training::Ctx {
        provider_http: &no_redirect,
        http: &http,
        db: &db,
        loras_dir: tmp.path().join("loras"),
        emit: Box::new(|t| println!("training: {}", t.state)),
    };
    let row = crate::db::Training {
        id: uuid::Uuid::new_v4().to_string(),
        character_id: None,
        provider: "fal".into(),
        trainer: "fal-ai/flux-lora-fast-training".into(),
        name: "Phase 7 test LoRA".into(),
        trigger_word: "testchar_ecru".into(),
        base_family: "flux.1".into(),
        state: State::Uploading.as_str().into(),
        request: serde_json::json!({ "steps": 1000 }),
        estimate_usd: Some(2.0),
        error: None,
        lora_id: None,
        created_at: String::new(),
        updated_at: String::new(),
    };
    crate::db::save_training(&db.lock().unwrap(), &row).unwrap();
    let started = Instant::now();
    let key = keys.get("FAL_KEY").unwrap().unwrap();
    training::run(&cx, &pkg, &spec, &key, row.id.clone(), Some(zip))
        .await
        .unwrap();
    let t = crate::db::training(&db.lock().unwrap(), &row.id)
        .unwrap()
        .unwrap();
    println!(
        "training {} in {:.0}s, lora {:?}",
        t.state,
        started.elapsed().as_secs_f64(),
        t.lora_id
    );
    assert_eq!(t.state, "succeeded");
}
