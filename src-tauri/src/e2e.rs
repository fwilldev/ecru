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

/// Hard limit per mock test, including the wait for `MOCK_PORT` (the whole e2e suite takes ~3.5 min).
const E2E_LIMIT: Duration = Duration::from_secs(600);

/// Runs a test body under `E2E_LIMIT`; on timeout the body is dropped first, so its mocks and
/// sidecars stop before the panic.
async fn within<F: std::future::Future<Output = ()>>(body: F) {
    if tokio::time::timeout(E2E_LIMIT, body).await.is_err() {
        panic!("test hung: no result within {E2E_LIMIT:?}");
    }
}

/// Router long-polls wait at most 30 s; production code sets its own per-request timeouts.
fn client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
}

fn http_client() -> reqwest::Client {
    client_builder().build().unwrap()
}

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
        if http_client()
            .get("http://127.0.0.1:8799/v1/models")
            .send()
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
    within(async {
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
        let http = http_client();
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
                "mock/still-lora",
                "mock/upscale-2x",
                "mock/cutout"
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
            activity_id: None,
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
        let mut fractions = Vec::new();
        let progress = reg
            .get("mock")
            .unwrap()
            .manifest
            .as_ref()
            .unwrap()
            .progress
            .clone();
        let deadline = Instant::now() + Duration::from_secs(30);
        while Instant::now() < deadline {
            done = http
                .get(format!("{base}/v1/jobs/{id}?wait_secs=1&debug=true"))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            fractions.push(
                crate::jobs::trace_progress(&done, progress.as_ref().unwrap())["fraction"].clone(),
            );
            if !done["assets"].as_array().is_none_or(Vec::is_empty) || done["error"].is_string() {
                break;
            }
        }
        // The provider's own percentage, read from the router's poll trace (provider.yaml `progress`).
        assert!(fractions.contains(&serde_json::json!(0.4)), "{fractions:?}");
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
            crate::media::serve_file(std::path::Path::new(&path), "image/png", Some("bytes=0-3"))
                .await;
        assert_eq!(r.status(), tauri::http::StatusCode::PARTIAL_CONTENT);
        assert_eq!(r.body().as_slice(), b"\x89PNG");
        router.stop().await;
    })
    .await;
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
    let http = http_client();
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
        activity_id: None,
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
    let http = http_client();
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
        activity_id: None,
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
    within(async {
    let tmp = tempfile::tempdir().unwrap();
    let (router, base) = router_with(tmp.path(), &[("MOCK_API_KEY", "mock".into())]).await;
    let http = http_client();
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
        activity_id: None,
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
    })
    .await;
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
    let http = http_client();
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
            activity_id: None,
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
    within(async {
        let tmp = tempfile::tempdir().unwrap();
        // A placeholder key: preflight and uploads of type data_uri never reach NanoGPT.
        let (router, base) =
            router_with(tmp.path(), &[("NANOGPT_API_KEY", "nanogpt-test".into())]).await;
        let http = http_client();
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
                activity_id: None,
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
    })
    .await;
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
    let http = http_client();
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
            activity_id: None,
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

/// Novita inputs as the Composer builds them (src/catalog/packages.test.ts): Ming text-to-image,
/// MiniMax H3 Max text-to-video and MiniMax H3 with a first frame, at the cheapest settings.
fn novita_inputs(frame: &str) -> [(&'static str, Value, f64); 3] {
    use serde_json::json;
    let text = |t: &str| json!({ "type": "text", "text": t });
    [
        (
            "ming-image-0.1-design",
            json!({ "prompt": "a red paper lantern on a wooden table, soft window light, photo", "size": "1024x1024" }),
            0.0328,
        ),
        (
            "MiniMax-H3-Max",
            json!({ "content": [text("the lantern flame flickers, slow push-in")], "resolution": "480P", "duration": 5, "ratio": "16:9" }),
            0.25,
        ),
        (
            "MiniMax-H3",
            json!({
                "content": [
                    text("the lantern swings gently"),
                    { "type": "image_url", "image_url": { "url": frame }, "role": "first_frame" }
                ],
                "resolution": "768P", "duration": 4, "ratio": "16:9"
            }),
            0.32,
        ),
    ]
}

#[tokio::test(flavor = "multi_thread")]
async fn novita_jobs_preflight_through_the_real_router() {
    within(async {
        let tmp = tempfile::tempdir().unwrap();
        // A placeholder key: preflight and data_uri uploads never reach Novita.
        let (router, base) =
            router_with(tmp.path(), &[("NOVITA_API_KEY", "novita-test".into())]).await;
        let http = http_client();
        let sample = repo_providers().join("../public/sample/img");
        let asset = import(&http, &base, &sample.join("abstract-amber-1x1.webp")).await;
        for (model, input, usd) in novita_inputs(&format!("{{{{asset:{asset}}}}}")) {
            let req = crate::jobs::JobRequest {
                provider: "novita".into(),
                model: model.into(),
                input: input.as_object().unwrap().clone(),
                estimated_cost_usd: Some(usd),
                project: None,
                threads: vec![],
                loras: vec![],
                activity_id: None,
            };
            let pf: Value = http
                .post(format!("{base}/v1/jobs/preflight"))
                .json(&crate::jobs::router_body(&req, false))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            assert_eq!(pf["ready"], true, "{model}: {pf}");
            let text = pf.to_string();
            assert!(!text.contains("novita-test"), "{model}: key in preflight");
            let want = if model.starts_with("MiniMax") {
                "/v3/minimax-en/v2/video_generation"
            } else {
                "/openai/v1/images/generations"
            };
            assert!(text.contains(want), "{model}: {pf}");
        }
        router.stop().await;
    })
    .await;
}

/// The cheapest Novita image and video (about 0.28 USD: 0.033 + 0.25), run only with Fabian's OK.
/// `ECRU_TRACE_OUT` keeps the job traces for fixtures (sanitize first).
#[tokio::test(flavor = "multi_thread")]
#[ignore = "paid: needs NOVITA_API_KEY, about 0.28 USD (Ming 1024x1024 0.033 + H3 Max 480P 5 s 0.25)"]
async fn real_novita_run() {
    let tmp = tempfile::tempdir().unwrap();
    let key = env_key("NOVITA_API_KEY");
    let (router, base) = router_with(tmp.path(), &[("NOVITA_API_KEY", key)]).await;
    let http = http_client();
    // The image-to-video case stays out: it would add 0.32 USD.
    for (model, input, usd) in novita_inputs("").into_iter().take(2) {
        let req = crate::jobs::JobRequest {
            provider: "novita".into(),
            model: model.into(),
            input: input.as_object().unwrap().clone(),
            estimated_cost_usd: Some(usd),
            project: Some("Novita first run".into()),
            threads: vec![],
            loras: vec![],
            activity_id: None,
        };
        let done = run_job(&http, &base, &req).await;
        if let Some(dir) = std::env::var_os("ECRU_TRACE_OUT").map(PathBuf::from) {
            let id = done["id"].as_str().unwrap();
            let trace: Value = http
                .get(format!("{base}/v1/jobs/{id}?debug=true"))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join(format!("{model}.json")), trace.to_string()).unwrap();
        }
        assert_eq!(done["status"], "done", "{model}: {done}");
        println!(
            "{model}: {} {}",
            done["assets"][0]["mime"], done["assets"][0]["path"]
        );
    }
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
    within(async {
    let _mock = start_mock().await;
    let tmp = tempfile::tempdir().unwrap();
    let (_router, base) = router_with(tmp.path(), &[("MOCK_API_KEY", "mock-key-e2e".into())]).await;
    let http = http_client();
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
        comfy: None,
    };
    let uploads = || async {
        http_client().get("http://127.0.0.1:8799/v1/uploads").send()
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
    assert!(
        crate::library::merge(list, &[], None, &Default::default(), &Default::default()).is_empty()
    );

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
        activity_id: None,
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
    })
    .await;
}

/// Training without cost: the mock trainer gets the zip through a signed upload, runs, and the result
/// lands in the LoRA library linked to the character; a failing run ends `failed` with the reason.
#[tokio::test(flavor = "multi_thread")]
async fn training_runs_against_the_mock_trainer() {
    within(async {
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
        let http = http_client();
        let no_redirect = client_builder()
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
            emit: Box::new(move |t| {
                let q = &t.request["progress"]["queue"];
                let tag = if q.is_null() {
                    t.state.clone()
                } else {
                    format!("{}@{q}", t.state)
                };
                seen.lock().unwrap().push(tag)
            }),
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
            ["queued", "queued@2", "running", "downloading", "succeeded"],
            "the queue position is progress while the run waits"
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
    })
    .await;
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
    let http = http_client();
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
        comfy: None,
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
            activity_id: None,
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
    let http = http_client();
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
            activity_id: None,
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
    let http = http_client();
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
        activity_id: None,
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
    let http = http_client();
    let no_redirect = client_builder()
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

/// Mock ComfyUI (`scripts/mock-comfyui.mjs`) on a fixed test port with a token and a LoRA folder.
async fn start_mock_comfyui(port: u16, token: &str, loras: &Path) -> MockServer {
    let guard = MOCK_PORT.lock().await;
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../scripts/mock-comfyui.mjs");
    let child = Command::new("node")
        .arg(script)
        .args(["--port", &port.to_string(), "--token", token, "--loras"])
        .arg(loras)
        .stdout(Stdio::null())
        .spawn()
        .expect("node is needed for the mock ComfyUI");
    let server = MockServer(child, guard);
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if http_client()
            .get(format!("http://127.0.0.1:{port}/system_stats"))
            .send()
            .await
            .is_ok()
        {
            return server;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("mock ComfyUI did not start on 127.0.0.1:{port}");
}

async fn finished(http: &reqwest::Client, base: &str, id: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        let job: Value = http
            .get(format!("{base}/v1/jobs/{id}?wait_secs=5"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        if job["status"] == "done" || job["status"] == "failed" || Instant::now() > deadline {
            return job;
        }
    }
}

/// Local generation without a GPU: the comfyui-local package's router spec against the mock server
/// through the real router. The URL reaches the router as COMFYUI_URL (a change restarts it), the
/// optional token as Bearer; templates are typed by /object_info; the Composer's graphs
/// (`fixtures/raw/e2e-inputs.json`, written by src/catalog/workflow.test.ts) run with LoRAs resolved to
/// server files (one listed by the server, one copied into the LoRA folder), a reference image goes
/// through /upload/image, a video template returns an MP4, a cancel stops the prompt at the server,
/// and the token never shows up in an error.
#[tokio::test(flavor = "multi_thread")]
async fn comfyui_templates_run_through_the_real_router() {
    within(async {
        const PORT: u16 = 8794;
        const TOKEN: &str = "comfy-secret-e2e-7f3a";
        let tmp = tempfile::tempdir().unwrap();
        let lora_dir = tmp.path().join("models-loras");
        std::fs::create_dir(&lora_dir).unwrap();
        let _mock = start_mock_comfyui(PORT, TOKEN, &lora_dir).await;
        let url = format!("http://127.0.0.1:{PORT}");
        let http = http_client();

        let bin = router_binary();
        let check = router_spec_check(&bin);
        let reg = Registry::discover(&repo_providers(), Path::new("/none"), true, &check);
        let pkg = reg.get("comfyui-local").unwrap();
        assert!(pkg.is_valid(), "{:?}", pkg.errors);
        reg.sync_router_specs(&tmp.path().join("router")).unwrap();

        // Templates typed by the live /object_info; the token is required by the mock.
        let conn = crate::comfyui::Conn {
            url: url.clone(),
            token: Some(TOKEN.into()),
        };
        let cache = crate::comfyui::InfoCache::default();
        let client = crate::comfyui::client();
        let info = crate::comfyui::object_info(&client, &cache, "comfyui-local", &conn, true)
            .await
            .unwrap();
        let entries: Vec<_> = pkg
            .workflows
            .iter()
            .map(|t| crate::comfyui::entry(t, &info))
            .collect();
        assert_eq!(entries.len(), 26);
        assert!(
            entries
                .iter()
                .all(|e| e.workflow.as_ref().unwrap()["missingNodes"] == serde_json::json!([]))
        );
        let wrong = crate::comfyui::Conn {
            url: url.clone(),
            token: Some("wrong".into()),
        };
        let e = wrong.get(&client, "/object_info").await.unwrap_err();
        assert!(e.contains("check the token") && !e.contains("wrong"), "{e}");
        let off = crate::comfyui::Conn {
            url: "http://127.0.0.1:9".into(),
            token: Some(TOKEN.into()),
        };
        let e = off.get(&client, "/object_info").await.unwrap_err();
        assert!(e.contains("not reachable") && !e.contains(TOKEN), "{e}");

        // Router: first with a URL where nothing runs, then the real one: the env closure reads the
        // current URL, so a restart is all a change needs.
        let store = std::sync::Arc::new(KeyStore::file(tmp.path().join("keys.json")));
        store.set_names(reg.key_names());
        store.set("COMFYUI_TOKEN", TOKEN).unwrap();
        let client_id = ("COMFYUI_CLIENT_ID".to_owned(), "ecru-e2e".to_owned());
        let local = std::sync::Arc::new(std::sync::Mutex::new(crate::comfyui::LocalEnv {
            names: vec!["COMFYUI_URL".into(), "COMFYUI_CLIENT_ID".into()],
            vars: vec![
                ("COMFYUI_URL".into(), "http://127.0.0.1:9".into()),
                client_id.clone(),
            ],
        }));
        let (env_keys, name_keys, env_local) = (store.clone(), store.clone(), local.clone());
        let router = Sidecar::start(sidecar::Config {
            binary: bin.clone(),
            home: tmp.path().join("router"),
            log_file: tmp.path().join("router.log"),
            clear_env: Box::new(move || {
                let mut n = name_keys.names();
                n.push("COMFYUI_URL".into());
                n
            }),
            env: Box::new(move || {
                let mut env = env_keys.env().unwrap();
                env.extend(env_local.lock().unwrap().vars.clone());
                env
            }),
        });
        let mut rx = router.subscribe();
        let healthy = |rx: &mut tokio::sync::watch::Receiver<sidecar::RouterStatus>| {
            let mut rx = rx.clone();
            async move {
                tokio::time::timeout(
                    Duration::from_secs(40),
                    rx.wait_for(|s| s.state == State::Healthy),
                )
                .await
                .expect("router did not become healthy")
                .unwrap();
            }
        };
        healthy(&mut rx).await;
        let inputs: Value = serde_json::from_str(
            &std::fs::read_to_string(
                repo_providers().join("comfyui-local/fixtures/raw/e2e-inputs.json"),
            )
            .unwrap(),
        )
        .unwrap();
        let submit = |model: &str, input: &Value| {
            let (http, base) = (http.clone(), router.base_url().unwrap());
            let body =
                serde_json::json!({ "provider": "comfyui-local", "model": model, "input": input });
            async move {
                http.post(format!("{base}/v1/jobs"))
                    .json(&body)
                    .send()
                    .await
                    .unwrap()
                    .json::<Value>()
                    .await
                    .unwrap()
            }
        };
        let refused = submit(
            "sd15-t2i",
            &serde_json::json!({ "9": { "class_type": "SaveImage", "inputs": {} } }),
        )
        .await;
        let msg = refused.to_string();
        assert!(
            msg.contains("not reachable") || msg.contains("Connection refused"),
            "{msg}"
        );
        assert!(!msg.contains(TOKEN));

        *local.lock().unwrap() = crate::comfyui::LocalEnv {
            names: vec!["COMFYUI_URL".into(), "COMFYUI_CLIENT_ID".into()],
            vars: vec![("COMFYUI_URL".into(), url.clone()), client_id.clone()],
        };
        router.restart();
        tokio::time::sleep(Duration::from_millis(300)).await;
        healthy(&mut rx).await;
        let base = router.base_url().unwrap();

        // LoRAs: A is listed by the server under its file name, B is copied into the LoRA folder.
        let db = std::sync::Mutex::new(crate::db::open(&tmp.path().join("app.db")).unwrap());
        let src = tmp.path().join("b.safetensors");
        std::fs::write(&src, b"\x08\0\0\0\0\0\0\0{\"a\":1}  ").unwrap();
        let mut a = lora_entry("localFile");
        a.file_name = Some("MOCK-STYLE.safetensors".into());
        a.file_path = Some("/nonexistent/a.safetensors".into());
        let mut b = lora_entry("localFile");
        b.name = "Boat".into();
        b.file_name = Some("boat.safetensors".into());
        b.file_path = Some(src.to_string_lossy().into_owned());
        let (aid, bid) = {
            let c = db.lock().unwrap();
            (
                crate::db::insert_lora(&c, &a).unwrap(),
                crate::db::insert_lora(&c, &b).unwrap(),
            )
        };
        let files = crate::comfyui::lora_files(&info);
        let dir = lora_dir.clone();
        let cx = crate::loras::Ctx {
            http: &http,
            base: base.clone(),
            db: &db,
            policy: Box::new(move |_| {
                Ok(crate::loras::Mode::ServerFiles {
                    dir: Some(dir.clone()),
                    files: files.clone(),
                })
            }),
            comfy: None,
        };
        let mut t2i = inputs["t2i"].clone();
        let text = t2i
            .to_string()
            .replace("E2E_LORA_A", &aid)
            .replace("E2E_LORA_B", &bid);
        t2i = serde_json::from_str(&text).unwrap();
        crate::loras::resolve_with(&cx, "comfyui-local", &mut t2i)
            .await
            .unwrap();
        assert_eq!(t2i["10"]["inputs"]["lora_name"], "mock-style.safetensors");
        let copied = t2i["11"]["inputs"]["lora_name"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(
            copied.starts_with("ecru-boat-") && lora_dir.join(&copied).is_file(),
            "{copied}"
        );

        // Step progress: the router sends our client id, the mock streams the sampler's steps to it.
        let hub = crate::comfy_ws::Hub::default();
        let live = hub.watch(&conn, "ecru-e2e");
        let job = submit("sd15-t2i", &t2i).await;
        let jid = job["id"].as_str().unwrap().to_owned();
        let mut pid = None;
        let mut seen: Vec<f64> = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(30);
        while Instant::now() < deadline {
            if pid.is_none() {
                let j: Value = http
                    .get(format!("{base}/v1/jobs/{jid}?debug=true"))
                    .send()
                    .await
                    .unwrap()
                    .json()
                    .await
                    .unwrap();
                pid = crate::comfyui::prompt_id(&j);
            }
            if let Some(p) = pid.as_deref().and_then(|p| live.progress(p)) {
                if let Some(i) = crate::comfy_ws::info(&p, &t2i) {
                    assert_eq!(i["total"], t2i["3"]["inputs"]["steps"]);
                    seen.push(i["fraction"].as_f64().unwrap());
                }
                if p.finished {
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        assert!(
            seen.iter().any(|f| *f > 0.0 && *f < 1.0) && seen.last() == Some(&1.0),
            "websocket progress: {seen:?}"
        );
        assert!(seen.windows(2).all(|w| w[0] <= w[1]), "{seen:?}");
        let done = finished(&http, &base, &jid).await;
        assert_eq!(done["status"], "done", "{done}");
        assert_eq!(done["cost"].as_f64(), Some(0.0));
        assert_eq!(done["assets"][0]["mime"], "image/png");

        // A reference image through /upload/image into LoadImage.
        let ref_asset = import(
            &http,
            &base,
            &repo_providers().join("../public/sample/img/abstract-amber-1x1.webp"),
        )
        .await;
        let i2i: Value =
            serde_json::from_str(&inputs["i2i"].to_string().replace("E2E_ASSET", &ref_asset))
                .unwrap();
        let job = submit("checkpoint-i2i", &i2i).await;
        let done = finished(&http, &base, job["id"].as_str().unwrap()).await;
        assert_eq!(done["status"], "done", "{done}");

        // Video: core SaveVideo output (`images` + `animated`) arrives as an MP4.
        let job = submit("wan22-5b-t2v", &inputs["t2v"]).await;
        let done = finished(&http, &base, job["id"].as_str().unwrap()).await;
        assert_eq!(done["status"], "done", "{done}");
        assert_eq!(done["assets"][0]["mime"], "video/mp4", "{done}");

        // Cancel: the router stops watching, the core removes the prompt from the server's queue.
        let job = submit("sd15-t2i", &inputs["t2v"].clone()).await;
        let id = job["id"].as_str().unwrap().to_owned();
        let traced: Value = http
            .get(format!("{base}/v1/jobs/{id}?debug=true"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let pid = crate::comfyui::prompt_id(&traced).expect("prompt id in the trace");
        let queue = conn.get(&client, "/queue").await.unwrap();
        assert!(
            crate::comfyui::queue_position(&queue, &pid).is_some(),
            "{queue}"
        );
        http.post(format!("{base}/v1/jobs/{id}/cancel"))
            .send()
            .await
            .unwrap();
        crate::comfyui::cancel(&client, &conn, &pid).await.unwrap();
        let queue = conn.get(&client, "/queue").await.unwrap();
        assert_eq!(
            crate::comfyui::queue_position(&queue, &pid),
            None,
            "{queue}"
        );

        // An execution error names the node and the fix, never the token.
        let mut failing = inputs["t2i"].clone();
        failing["6"]["inputs"]["text"] = serde_json::json!("please fail");
        for n in ["10", "11"] {
            failing.as_object_mut().unwrap().remove(n);
        }
        failing["3"]["inputs"]["model"] = serde_json::json!(["4", 0]);
        failing["6"]["inputs"]["clip"] = serde_json::json!(["4", 1]);
        failing["7"]["inputs"]["clip"] = serde_json::json!(["4", 1]);
        let job = submit("sd15-t2i", &failing).await;
        let done = finished(&http, &base, job["id"].as_str().unwrap()).await;
        let err = done["error"].as_str().unwrap_or_default();
        assert!(
            err.contains("KSampler") && err.contains("GPU ran out of memory"),
            "{done}"
        );
        assert!(!done.to_string().contains(TOKEN));
        let log = std::fs::read_to_string(tmp.path().join("router.log")).unwrap_or_default();
        assert!(!log.contains(TOKEN), "token in the router log");
        router.stop().await;
    })
    .await;
}

/// A real ComfyUI server (e.g. Fabian's terra-pc over Tailscale): connection test, templates typed by
/// its /object_info, then the SD 1.5 template once at 256 px and 4 steps with the first installed
/// checkpoint, through the real router. Free (your GPU), takes seconds to a minute.
/// `COMFYUI_URL=http://terra-pc:8188 [COMFYUI_TOKEN=…] cargo test real_comfyui_remote -- --ignored --nocapture`
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a ComfyUI server in COMFYUI_URL with an SD 1.5 checkpoint"]
async fn real_comfyui_remote() {
    let url = std::env::var("COMFYUI_URL").expect("COMFYUI_URL");
    let token = std::env::var("COMFYUI_TOKEN")
        .ok()
        .filter(|t| !t.is_empty());
    let tmp = tempfile::tempdir().unwrap();
    let conn = crate::comfyui::Conn {
        url: crate::comfyui::normalize_url(&url).unwrap(),
        token: token.clone(),
    };
    let client = crate::comfyui::client();
    let stats = conn.get(&client, "/system_stats").await.unwrap();
    let info =
        crate::comfyui::object_info(&client, &Default::default(), "comfyui-local", &conn, true)
            .await
            .unwrap();
    let bin = router_binary();
    let reg = Registry::discover(
        &repo_providers(),
        Path::new("/none"),
        true,
        &router_spec_check(&bin),
    );
    let pkg = reg.get("comfyui-local").unwrap();
    let summary = crate::comfyui::summarize(&stats, &info, &pkg.workflows);
    println!("{}", serde_json::to_string_pretty(&summary).unwrap());
    let t = pkg.workflows.iter().find(|t| t.id == "sd15-t2i").unwrap();
    let mut g = crate::comfyui::entry(t, &info).workflow.unwrap()["graph"].clone();
    g["6"]["inputs"]["text"] = "a red paper lantern on a wooden table, photo".into();
    g["5"]["inputs"]["width"] = 256.into();
    g["5"]["inputs"]["height"] = 256.into();
    g["3"]["inputs"]["steps"] = 4.into();
    g["3"]["inputs"]["seed"] = 1234.into();

    reg.sync_router_specs(&tmp.path().join("router")).unwrap();
    let store = std::sync::Arc::new(KeyStore::file(tmp.path().join("keys.json")));
    store.set_names(reg.key_names());
    if let Some(t) = &token {
        store.set("COMFYUI_TOKEN", t).unwrap();
    }
    let (env_keys, name_keys) = (store.clone(), store.clone());
    let base_url = conn.url.clone();
    let router = Sidecar::start(sidecar::Config {
        binary: bin,
        home: tmp.path().join("router"),
        log_file: tmp.path().join("router.log"),
        clear_env: Box::new(move || name_keys.names()),
        env: Box::new(move || {
            let mut e = env_keys.env().unwrap();
            e.push(("COMFYUI_URL".into(), base_url.clone()));
            e
        }),
    });
    let mut rx = router.subscribe();
    tokio::time::timeout(
        Duration::from_secs(40),
        rx.wait_for(|s| s.state == State::Healthy),
    )
    .await
    .unwrap()
    .unwrap();
    let base = router.base_url().unwrap();
    let http = http_client();
    let job: Value = http
        .post(format!("{base}/v1/jobs"))
        .json(&serde_json::json!({ "provider": "comfyui-local", "model": "sd15-t2i", "input": g }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let id = job["id"].as_str().unwrap_or_else(|| panic!("{job}"));
    let deadline = Instant::now() + Duration::from_secs(600);
    let done = loop {
        let j = finished(&http, &base, id).await;
        if j["status"] != "running" || Instant::now() > deadline {
            break j;
        }
    };
    println!("{}", serde_json::to_string_pretty(&done["assets"]).unwrap());
    assert_eq!(done["status"], "done", "{done}");
    router.stop().await;
}

/// Local training without a GPU: the bundled ai-toolkit trainer (config template, args, output path)
/// run against `scripts/mock-ai-toolkit/run.py` (program `node`): dataset with captions, progress from
/// the tqdm bar, the result in the library linked to the character; a failing run reports the
/// trainer's last lines; Stop kills the process.
#[tokio::test(flavor = "multi_thread")]
async fn local_training_runs_against_the_mock_ai_toolkit() {
    within(async {
        use crate::training::{self, DatasetItem, State};
        let tmp = tempfile::tempdir().unwrap();
        let reg = Registry::discover(&repo_providers(), Path::new("/none"), true, &|p: &Path| {
            Ok(p.parent()
                .unwrap()
                .file_name()
                .unwrap()
                .to_str()
                .unwrap()
                .into())
        });
        let pkg = reg.get("local-ai-toolkit").unwrap().clone();
        // The engine's FLUX.1 trainer fed with the FLUX.1 dev starter (a repo id ai-toolkit downloads).
        let engines =
            crate::engines::Engines::load(&repo_providers().join("../engines"), Path::new("/none"));
        let spec = engines
            .trainers(pkg.training.as_ref().unwrap(), false)
            .into_iter()
            .find(|t| t["id"] == "ai-toolkit:flux")
            .unwrap();
        let base = engines
            .starter_models()
            .into_iter()
            .find(|m| m.id == "flux1-dev")
            .unwrap();
        crate::training::base_fits(&spec, &base, false).unwrap();
        let mut conn = crate::db::open(&tmp.path().join("app.db")).unwrap();
        let character =
            crate::db::save_character(&mut conn, None, "Mara", "Mara", "adult woman", &[]).unwrap();
        let db = std::sync::Mutex::new(conn);
        let http = http_client();
        let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::<(String, Value)>::new()));
        let seen = events.clone();
        let cx = training::Ctx {
            provider_http: &http,
            http: &http,
            db: &db,
            loras_dir: tmp.path().join("loras"),
            emit: Box::new(move |t| {
                seen.lock()
                    .unwrap()
                    .push((t.state.clone(), t.request["progress"].clone()))
            }),
        };
        let items = || {
            (0..4)
                .map(|i| DatasetItem {
                    ext: "png".into(),
                    bytes: format!("\u{89}PNG {i}").into_bytes(),
                    caption: format!("pose {i}"),
                })
                .collect::<Vec<_>>()
        };
        let start = |trigger: &str| {
            let row = crate::db::Training {
                id: uuid::Uuid::new_v4().to_string(),
                character_id: Some(character.clone()),
                provider: "local-ai-toolkit".into(),
                trainer: "ai-toolkit:flux".into(),
                name: "Mara LoRA".into(),
                trigger_word: trigger.into(),
                base_family: "flux.1".into(),
                state: State::Uploading.as_str().into(),
                request: serde_json::json!({ "steps": 1500, "baseModel": base }),
                estimate_usd: Some(0.0),
                error: None,
                lora_id: None,
                created_at: String::new(),
                updated_at: String::new(),
            };
            crate::db::save_training(&db.lock().unwrap(), &row).unwrap();
            row.id
        };
        let tool = |id: &str| crate::trainer_local::Tool {
            package: pkg.dir.clone(),
            dir: repo_providers().join("../scripts/mock-ai-toolkit"),
            program: "node".into(),
            run_dir: tmp.path().join("training").join(id),
            cache: tmp.path().join("cache"),
            secrets: vec![("HF_TOKEN".into(), "hf_e2e_secret".into())],
            ffmpeg: None,
        };

        let ok = start("mara_ecru");
        crate::trainer_local::run(&cx, &tool(&ok), &spec, &ok, items())
            .await
            .unwrap();
        let done = crate::db::training(&db.lock().unwrap(), &ok)
            .unwrap()
            .unwrap();
        assert_eq!(done.state, "succeeded", "{done:?}");
        let states: Vec<String> = events.lock().unwrap().iter().map(|e| e.0.clone()).collect();
        assert_eq!(states.first().map(String::as_str), Some("queued"));
        assert!(states.contains(&"running".to_owned()), "{states:?}");
        assert_eq!(&states[states.len() - 2..], ["downloading", "succeeded"]);
        let last_progress = events
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find(|e| e.0 == "running")
            .map(|e| e.1.clone())
            .unwrap();
        assert_eq!(last_progress["total"], 20, "{last_progress}");
        let config: Value = serde_yaml_ng::from_str(
            &std::fs::read_to_string(tmp.path().join("training").join(&ok).join("config.yaml"))
                .unwrap(),
        )
        .unwrap();
        let p = &config["config"]["process"][0];
        assert_eq!(
            (p["train"]["steps"].clone(), p["trigger_word"].clone()),
            (serde_json::json!(1500), serde_json::json!("mara_ecru"))
        );
        assert_eq!(p["model"]["name_or_path"], "black-forest-labs/FLUX.1-dev");
        assert_eq!(p["model"]["arch"], "flux");
        // Samples and checkpoints every `save_every` steps, prompts with the trigger word.
        assert_eq!(p["datasets"][0]["resolution"], serde_json::json!([1024]));
        assert_eq!(p["save"]["save_every"], p["sample"]["sample_every"]);
        assert!(
            p["sample"]["prompts"][0]
                .as_str()
                .unwrap()
                .starts_with("mara_ecru, ")
        );
        let samples = done.request["samplesDir"].as_str().unwrap();
        assert_eq!(
            crate::training::list_files(Path::new(samples), &crate::training::SAMPLE_EXTS).len(),
            4,
            "two samples halfway, two at the end"
        );
        assert_eq!(done.request["samplesCount"], 4);
        let cps = crate::training::checkpoints(Path::new(
            done.request["checkpointsDir"].as_str().unwrap(),
        ));
        assert_eq!(cps.iter().map(|c| c.0).collect::<Vec<_>>(), [10], "{cps:?}");
        assert_eq!(done.request["finalFile"], "mara_ecru.safetensors");
        let lora = crate::db::lora(&db.lock().unwrap(), done.lora_id.as_deref().unwrap())
            .unwrap()
            .unwrap();
        assert_eq!(lora.character_id.as_deref(), Some(character.as_str()));
        assert_eq!((lora.base_family.as_str(), lora.url), ("flux.1", None));
        assert_eq!(lora.trigger_words, ["mara_ecru"]);

        let bad = start("fail");
        let e = crate::trainer_local::run(&cx, &tool(&bad), &spec, &bad, items())
            .await
            .unwrap_err();
        assert!(
            e.contains("code 1") && e.contains("CUDA out of memory"),
            "{e}"
        );

        let slow = start("slow");
        let stop = async {
            tokio::time::sleep(Duration::from_millis(1500)).await;
            training::transition(&cx, &slow, State::Cancelled, |_| {}).unwrap();
        };
        let slow_tool = tool(&slow);
        let (res, ()) = tokio::join!(
            crate::trainer_local::run(&cx, &slow_tool, &spec, &slow, items()),
            stop
        );
        res.unwrap();
        let stopped = crate::db::training(&db.lock().unwrap(), &slow)
            .unwrap()
            .unwrap();
        assert_eq!(stopped.state, "cancelled");
        assert!(stopped.lora_id.is_none());
    })
    .await;
}

/// Mock RunPod (`scripts/mock-runpod.mjs`): SIGTERM first so it deletes its pods (and agents).
struct RunpodMock(Child);

impl Drop for RunpodMock {
    fn drop(&mut self) {
        #[cfg(unix)]
        unsafe {
            libc::kill(self.0.id() as i32, libc::SIGTERM);
        }
        std::thread::sleep(Duration::from_millis(300));
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

const RUNPOD_PORT: u16 = 8783;
const RUNPOD_KEY: &str = "rp-e2e-secret-4c1d";

async fn start_mock_runpod(extra: &[&str]) -> RunpodMock {
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../scripts/mock-runpod.mjs");
    let child = Command::new("node")
        .arg(script)
        .args([
            "--port",
            &RUNPOD_PORT.to_string(),
            "--key",
            RUNPOD_KEY,
            "--boot-ms",
            "400",
        ])
        .args(extra)
        .stdout(Stdio::null())
        .spawn()
        .expect("node is needed for the mock RunPod");
    let server = RunpodMock(child);
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if http_client()
            .get(format!("http://127.0.0.1:{RUNPOD_PORT}/mock/state"))
            .send()
            .await
            .is_ok()
        {
            return server;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("mock RunPod did not start");
}

fn bundled_engines() -> crate::engines::Engines {
    crate::engines::Engines::load(&repo_providers().join("../engines"), Path::new("/none"))
}

/// A pod trainer the package gets from the bundled engines.
fn pod_trainer(pkg: &crate::providers::Package, id: &str) -> Value {
    bundled_engines()
        .trainers(pkg.training.as_ref().unwrap(), true)
        .into_iter()
        .find(|t| t["id"] == id)
        .map(|mut t| {
            t["poll_secs"] = serde_json::json!(1);
            t
        })
        .unwrap_or_else(|| panic!("no trainer {id}"))
}

fn starter(id: &str) -> crate::engines::BaseModel {
    bundled_engines()
        .starter_models()
        .into_iter()
        .find(|m| m.id == id)
        .unwrap()
}

/// The bundled runpod package pointed at the mock (same pod_api shape, local URLs).
fn runpod_package() -> crate::providers::Package {
    let bin = router_binary();
    let check = router_spec_check(&bin);
    let reg = Registry::discover(&repo_providers(), Path::new("/none"), true, &check);
    let mut pkg = reg.get("runpod").unwrap().clone();
    assert!(pkg.is_valid(), "{:?}", pkg.errors);
    let host = format!("127.0.0.1:{RUNPOD_PORT}");
    pkg.manifest.as_mut().unwrap().hosts = vec![host.clone()];
    let text = serde_json::to_string(pkg.training.as_ref().unwrap())
        .unwrap()
        .replace("https://api.runpod.io", &format!("http://{host}"))
        .replace(
            "https://{{pod_id}}-8000.proxy.runpod.net",
            &format!("http://{host}/proxy/{{{{pod_id}}}}"),
        );
    pkg.training = Some(serde_json::from_str(&text).unwrap());
    pkg
}

async fn mock_runpod_state() -> Value {
    http_client()
        .get(format!("http://127.0.0.1:{RUNPOD_PORT}/mock/state"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap()
}

/// Rented-GPU training without a RunPod account: pods are created on the mock, the real agent.py
/// runs in them (decoded from the pod env like on RunPod) with the mock ai-toolkit; dataset and
/// config go through the proxy, progress comes back, the LoRA lands in the library, and the pod is
/// deleted on success, failure, Stop and the cost limit; a run interrupted by an "Ecru crash"
/// resumes; leftovers are found; the key never reaches events, errors, the pod env or the log.
#[tokio::test(flavor = "multi_thread")]
async fn runpod_training_runs_against_the_mock() {
    within(async {
    use crate::training::{self, DatasetItem, State};
    let _guard = MOCK_PORT.lock().await;
    let _mock = start_mock_runpod(&[
        "--orphan",
        "--full",
        "NVIDIA RTX A5000|COMMUNITY,NVIDIA RTX A5000|SECURE",
    ])
    .await;
    let tmp = tempfile::tempdir().unwrap();
    let pkg = runpod_package();
    let spec = pod_trainer(&pkg, "ai-toolkit:sdxl");
    let sdxl_base = starter("sdxl-base");
    crate::training::base_fits(&spec, &sdxl_base, true).unwrap();
    let api = pkg.training.as_ref().unwrap()["pod_api"].clone();

    let mut conn = crate::db::open(&tmp.path().join("app.db")).unwrap();
    let character =
        crate::db::save_character(&mut conn, None, "Mara", "Mara", "adult woman", &[]).unwrap();
    let db = std::sync::Mutex::new(conn);
    let http = http_client();
    let no_redirect = client_builder()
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
        emit: Box::new(move |t| {
            seen.lock().unwrap().push(serde_json::to_string(t).unwrap());
        }),
    };
    let items = || {
        vec![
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
        ]
    };
    let row = |trigger: &str, per_hr: f64, max_usd: f64| {
        let t = crate::db::Training {
            id: uuid::Uuid::new_v4().to_string(),
            character_id: Some(character.clone()),
            provider: "runpod".into(),
            trainer: "ai-toolkit:sdxl".into(),
            name: "Mara LoRA".into(),
            trigger_word: trigger.into(),
            base_family: "sdxl".into(),
            state: State::Uploading.as_str().into(),
            request: serde_json::json!({
                "steps": 500,
                "pod": { "gpu": "NVIDIA GeForce RTX 4090", "cloud": "COMMUNITY", "maxUsd": max_usd },
                "usdPerHr": per_hr,
                "maxUsd": max_usd,
                "baseModel": sdxl_base
            }),
            estimate_usd: Some(0.1),
            error: None,
            lora_id: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        crate::db::save_training(&db.lock().unwrap(), &t).unwrap();
        t.id
    };
    let get = |id: &str| {
        crate::db::training(&db.lock().unwrap(), id)
            .unwrap()
            .unwrap()
    };
    let secrets = vec![("HF_TOKEN".to_owned(), "hf_e2e_secret".to_owned())];

    // Live prices from the mock's catalog.
    let (s, text) = catalog::fetch(
        &no_redirect,
        &pkg,
        Some(RUNPOD_KEY),
        "GET",
        api["gpus_live"]["url"].as_str().unwrap(),
        None,
    )
    .await
    .unwrap();
    assert_eq!(s, 200);
    let live: Value = serde_json::from_str(&text).unwrap();
    let offers = crate::trainer_pod::offers(&api, &spec, Some(&live));
    let g = offers
        .iter()
        .find(|g| g.id == "NVIDIA GeForce RTX 4090")
        .unwrap();
    assert!(g.live && g.usd_per_hr["COMMUNITY"] == 0.34);
    assert_eq!(g.availability.as_deref(), Some("LOW"));
    let a40 = offers.iter().find(|g| g.id == "NVIDIA A40").unwrap();
    assert!(
        !a40.usd_per_hr.contains_key("COMMUNITY"),
        "not offered there"
    );

    // 1. Success (the slow mock trainer takes a few seconds, so its steps show up).
    let ok = row("slow", 0.34, 1.5);
    crate::trainer_pod::run(&cx, &pkg, &spec, RUNPOD_KEY, &ok, Some(items()), &secrets)
        .await
        .unwrap();
    let done = get(&ok);
    assert_eq!(done.state, "succeeded", "{done:?}");
    assert_eq!(done.request["podTerminated"], true);
    assert!(done.request["costUsd"].as_f64().is_some());
    let lora = crate::db::lora(&db.lock().unwrap(), done.lora_id.as_deref().unwrap())
        .unwrap()
        .unwrap();
    assert_eq!(lora.character_id.as_deref(), Some(character.as_str()));
    assert_eq!(lora.base_family, "sdxl");
    // Sample images came along during the run; the step checkpoint and the final file are kept.
    assert_eq!(done.request["samplesCount"], 4, "{:?}", done.request);
    let cps = crate::training::checkpoints(Path::new(
        done.request["checkpointsDir"].as_str().unwrap(),
    ));
    assert_eq!(cps.iter().map(|c| c.0).collect::<Vec<_>>(), [10]);
    assert_eq!(done.request["finalFile"], "slow.safetensors");
    let pod = done.request["podId"].as_str().unwrap().to_owned();
    let st = mock_runpod_state().await;
    assert!(
        st["deleted"]
            .as_array()
            .unwrap()
            .contains(&serde_json::json!({ "id": pod, "by": "ecru" })),
        "{st}"
    );
    let created = &st["created"][0];
    assert_eq!(created["ports"], serde_json::json!(["8000/http"]));
    assert_eq!(created["cloud"], "COMMUNITY");
    assert!(created["name"].as_str().unwrap().starts_with("ecru-train-"));
    let names: Vec<&str> = created["envNames"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert!(names.contains(&"ECRU_AGENT") && names.contains(&"ECRU_AGENT_TOKEN"));
    assert!(!names.contains(&"HF_TOKEN"), "SDXL does not ask for it");
    assert!(
        !names.iter().any(|n| n.contains("RUNPOD")),
        "the account key never goes into the pod"
    );
    {
        let ev = events.lock().unwrap();
        let all = ev.join("\n");
        for phase in ["\"pod\"", "\"boot\"", "\"upload\"", "\"start\""] {
            assert!(all.contains(phase), "phase {phase} missing");
        }
        assert!(all.contains("\"step\":"), "trainer steps reached the row");
        assert!(all.contains("\"downloading\"") && all.contains("\"succeeded\""));
        assert!(!all.contains(RUNPOD_KEY), "the key is never in an event");
        assert!(
            !all.contains("agentToken"),
            "the agent token stays out of the row"
        );
    }
    let tok = crate::db::settings(&db.lock().unwrap()).unwrap();
    assert_eq!(
        tok.get(&format!("training.{ok}.agentToken"))
            .map(String::as_str),
        Some(""),
        "token forgotten"
    );

    // 2. The trainer fails: the reason comes back, the pod is deleted.
    let bad = row("fail", 0.34, 1.5);
    let e = crate::trainer_pod::run(&cx, &pkg, &spec, RUNPOD_KEY, &bad, Some(items()), &secrets)
        .await
        .unwrap_err();
    assert!(
        e.contains("CUDA out of memory") && !e.contains(RUNPOD_KEY),
        "{e}"
    );
    assert_eq!(get(&bad).request["podTerminated"], true);

    // 3. Stop while it trains.
    let slow = row("slow", 0.34, 1.5);
    let run = crate::trainer_pod::run(&cx, &pkg, &spec, RUNPOD_KEY, &slow, Some(items()), &secrets);
    tokio::pin!(run);
    let until_running = async {
        loop {
            tokio::time::sleep(Duration::from_millis(200)).await;
            if get(&slow).state == "running" {
                return;
            }
        }
    };
    // A run that ends before it is seen running must fail the test, not leave it waiting forever.
    tokio::select! {
        res = &mut run => panic!("the run ended before it was running: {res:?} {:?}", get(&slow)),
        _ = until_running => {}
    }
    training::transition(&cx, &slow, State::Cancelled, |_| {}).unwrap();
    run.await.unwrap();
    let s = get(&slow);
    assert_eq!(
        (s.state.as_str(), s.request["podTerminated"].as_bool()),
        ("cancelled", Some(true))
    );

    // 4. The cost limit: a pod that costs more per hour than the limit allows stops right away.
    let dear = row("mara_tw", 3600.0, 0.5);
    let e = crate::trainer_pod::run(&cx, &pkg, &spec, RUNPOD_KEY, &dear, Some(items()), &secrets)
        .await
        .unwrap_err();
    assert!(e.contains("cost limit"), "{e}");
    assert_eq!(get(&dear).request["podTerminated"], true);

    // 4b. No capacity for the chosen GPU: the next fallback is used and shown on the row.
    let with_choice = |id: &str, gpu: &str, cloud: &str, max_usd: f64| {
        let choice = crate::trainer_pod::PodChoice {
            gpu: gpu.into(),
            cloud: cloud.into(),
            max_usd,
        };
        let mut t = get(id);
        t.request["pod"] = serde_json::to_value(&choice).unwrap();
        t.request["gpuName"] = serde_json::json!("RTX A5000");
        t.request["podFallbacks"] =
            serde_json::to_value(crate::trainer_pod::fallbacks(&offers, &spec, &choice, 500))
                .unwrap();
        crate::db::save_training(&db.lock().unwrap(), &t).unwrap();
        t.request["podFallbacks"].clone()
    };
    let fb = row("mara_tw", 0.17, 1.5);
    let list = with_choice(&fb, "NVIDIA RTX A5000", "COMMUNITY", 1.5);
    let list = list.as_array().unwrap().clone();
    assert!(
        list.iter().all(|o| o["gpu"] != "NVIDIA GeForce RTX 3090"),
        "out of stock: {list:?}"
    );
    assert!(
        list.windows(2)
            .all(|w| w[0]["usd"].as_f64() <= w[1]["usd"].as_f64()),
        "cheapest first"
    );
    crate::trainer_pod::run(&cx, &pkg, &spec, RUNPOD_KEY, &fb, Some(items()), &secrets)
        .await
        .unwrap();
    let done = get(&fb);
    assert_eq!(done.state, "succeeded", "{done:?}");
    let at = list
        .iter()
        .position(|o| o["gpu"] != "NVIDIA RTX A5000")
        .unwrap();
    let to = &list[at];
    assert_eq!(done.request["podFallback"]["from"], "RTX A5000");
    assert_eq!(done.request["podFallback"]["to"], to["gpuName"]);
    assert_eq!(done.request["usdPerHr"], to["usdPerHr"]);
    assert_eq!(done.request["pod"]["gpu"], to["gpu"]);
    let st = mock_runpod_state().await;
    let mut refused = vec![serde_json::json!({ "gpu": "NVIDIA RTX A5000", "cloud": "COMMUNITY" })];
    refused.extend(
        list[..at]
            .iter()
            .map(|o| serde_json::json!({ "gpu": o["gpu"], "cloud": o["cloud"] })),
    );
    assert_eq!(st["refused"], Value::Array(refused));
    assert_eq!(
        st["created"].as_array().unwrap().last().unwrap()["gpu"],
        to["gpu"]
    );

    // 4c. Every free fallback is above the cost limit: no pod, the cheapest one is named.
    let tight = row("mara_tw", 0.17, 0.05);
    with_choice(&tight, "NVIDIA RTX A5000", "COMMUNITY", 0.05);
    let created = st["created"].as_array().unwrap().len();
    let e = crate::trainer_pod::run(
        &cx,
        &pkg,
        &spec,
        RUNPOD_KEY,
        &tight,
        Some(items()),
        &secrets,
    )
    .await
    .unwrap_err();
    assert!(e.contains("raise the limit"), "{e}");
    let st = mock_runpod_state().await;
    assert_eq!(st["created"].as_array().unwrap().len(), created);

    // 4d. Any other create error is not retried on another GPU.
    let odd = row("mara_tw", 0.17, 1.5);
    with_choice(&odd, "NVIDIA Nope", "COMMUNITY", 1.5);
    let refused = st["refused"].as_array().unwrap().len();
    let e = crate::trainer_pod::run(&cx, &pkg, &spec, RUNPOD_KEY, &odd, Some(items()), &secrets)
        .await
        .unwrap_err();
    assert!(e.contains("unknown GPU"), "{e}");
    let st = mock_runpod_state().await;
    assert_eq!(st["created"].as_array().unwrap().len(), created);
    assert_eq!(st["refused"].as_array().unwrap().len(), refused);

    // 5. "Ecru crashes" mid-training (the future is dropped, the pod keeps running), then resumes.
    let crash = row("slow", 0.34, 1.5);
    let run = crate::trainer_pod::run(
        &cx,
        &pkg,
        &spec,
        RUNPOD_KEY,
        &crash,
        Some(items()),
        &secrets,
    );
    let until_running = async {
        loop {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if get(&crash).state == "running" {
                return;
            }
        }
    };
    tokio::select! {
        _ = run => panic!("the run should still be going"),
        _ = until_running => {}
    }
    let c = get(&crash);
    assert!(
        c.request["podTerminated"].is_null(),
        "no delete after a crash"
    );
    // Leftovers: the crashed run still owns its pod; the mock's orphan is offered.
    let (_, text) = catalog::fetch(
        &no_redirect,
        &pkg,
        Some(RUNPOD_KEY),
        "GET",
        api["list"]["url"].as_str().unwrap(),
        None,
    )
    .await
    .unwrap();
    let listed: Value = serde_json::from_str(&text).unwrap();
    let owned = vec![c.request["podId"].as_str().unwrap().to_owned()];
    let orphans = crate::trainer_pod::orphans(&api, &listed, &owned);
    assert_eq!(orphans.len(), 1, "{orphans:?}");
    assert_eq!(orphans[0]["id"], "orphan1");
    crate::trainer_pod::run(&cx, &pkg, &spec, RUNPOD_KEY, &crash, None, &secrets)
        .await
        .unwrap();
    let c = get(&crash);
    assert_eq!(c.state, "succeeded", "{c:?}");
    assert_eq!(c.request["podTerminated"], true);
    assert!(crate::trainer_pod::terminate(&cx, &pkg, &api, RUNPOD_KEY, "orphan1").await);

    // A resumed run whose dataset never reached the pod cannot continue: it fails and is deleted.
    let lost = row("mara_tw", 0.34, 1.5);
    let run = crate::trainer_pod::run(
        &cx,
        &pkg,
        &spec,
        RUNPOD_KEY,
        &lost,
        Some(Vec::new()),
        &secrets,
    );
    let until_pod = async {
        loop {
            tokio::time::sleep(Duration::from_millis(20)).await;
            if get(&lost).request["podId"].is_string() {
                return;
            }
        }
    };
    tokio::select! {
        _ = run => {}
        _ = until_pod => {}
    }
    let e = crate::trainer_pod::run(&cx, &pkg, &spec, RUNPOD_KEY, &lost, None, &secrets)
        .await
        .unwrap_err();
    assert!(e.contains("start again"), "{e}");
    assert_eq!(get(&lost).request["podTerminated"], true);

    // musubi-tuner with a base model the user added: a Comfy-Org Krea 2 file, its architecture
    // detected from the file's real header (fixture), fetched by the agent with the VAE and text
    // encoder, trained by the musubi script (stand-in tools), the LoRA tagged krea-2.
    let engines = bundled_engines();
    let header: Value = serde_json::from_str(
        &std::fs::read_to_string(repo_providers().join("../engines/fixtures/headers/krea2.json"))
            .unwrap(),
    )
    .unwrap();
    let ev = crate::engines::Evidence {
        names: vec!["krea2_raw_bf16.safetensors".into()],
        keys: header["keys"]
            .as_object()
            .unwrap()
            .iter()
            .map(|(k, t)| {
                (
                    k.clone(),
                    t[1].as_array()
                        .unwrap()
                        .iter()
                        .filter_map(Value::as_u64)
                        .collect(),
                )
            })
            .collect(),
        ..Default::default()
    };
    let found = crate::engines::detect(&engines.archs, &ev);
    assert_eq!(found[0].arch, "krea-2");
    let krea_base: crate::engines::BaseModel = serde_json::from_value(serde_json::json!({
        "id": "user-krea", "name": "My Krea 2 Raw", "arch": found[0].arch,
        "baseFamily": found[0].base_family,
        "source": crate::engines::parse_source(
            "https://huggingface.co/Comfy-Org/Krea-2/blob/main/diffusion_models/krea2_raw_bf16.safetensors"
        ).unwrap()
    }))
    .unwrap();
    let krea = pod_trainer(&pkg, "musubi-tuner:krea2");
    crate::training::base_fits(&krea, &krea_base, true).unwrap();
    assert!(
        crate::training::base_fits(&krea, &sdxl_base, true)
            .unwrap_err()
            .contains("sdxl"),
        "an SDXL base never feeds the Krea 2 trainer"
    );
    let mk = crate::db::Training {
        id: uuid::Uuid::new_v4().to_string(),
        character_id: Some(character.clone()),
        provider: "runpod".into(),
        trainer: "musubi-tuner:krea2".into(),
        name: "Mara Krea".into(),
        trigger_word: "slow".into(),
        base_family: "krea-2".into(),
        state: State::Uploading.as_str().into(),
        request: serde_json::json!({
            "steps": 500,
            "pod": { "gpu": "NVIDIA L40S", "cloud": "COMMUNITY", "maxUsd": 3.0 },
            "usdPerHr": 0.79,
            "maxUsd": 3.0,
            "baseModel": krea_base
        }),
        estimate_usd: Some(1.0),
        error: None,
        lora_id: None,
        created_at: String::new(),
        updated_at: String::new(),
    };
    crate::db::save_training(&db.lock().unwrap(), &mk).unwrap();
    events.lock().unwrap().clear();
    crate::trainer_pod::run(
        &cx,
        &pkg,
        &krea,
        RUNPOD_KEY,
        &mk.id,
        Some(items()),
        &secrets,
    )
    .await
    .unwrap();
    let k = get(&mk.id);
    assert_eq!(k.state, "succeeded", "{k:?}");
    assert_eq!(k.request["podTerminated"], true);
    let lora = crate::db::lora(&db.lock().unwrap(), k.lora_id.as_deref().unwrap())
        .unwrap()
        .unwrap();
    assert_eq!(lora.base_family, "krea-2");
    let st = mock_runpod_state().await;
    let created = st["created"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == k.request["podId"])
        .unwrap()
        .clone();
    assert!(created["args"].as_str().unwrap().contains("base64 -d"));
    let fetched: Vec<&str> = created["fetch"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert_eq!(
        fetched,
        [
            "https://huggingface.co/Comfy-Org/Krea-2/resolve/main/diffusion_models/krea2_raw_bf16.safetensors",
            "https://huggingface.co/Comfy-Org/Krea-2/resolve/main/vae/qwen_image_vae.safetensors",
            "https://huggingface.co/Comfy-Org/Krea-2/resolve/main/text_encoders/qwen3vl_4b_bf16.safetensors"
        ]
    );
    {
        let all = events.lock().unwrap().join("\n");
        assert!(all.contains("\"fetch\""), "the download phase shows");
        assert!(
            all.contains("\"step\":"),
            "musubi's steps bar is read, its caching bars are not"
        );
        assert!(!all.contains(RUNPOD_KEY));
    }

    // A Civitai checkpoint as the SDXL base (NoobAI from the Civitai version fixture): the agent
    // fetches its download link, the Civitai key goes into the pod, the Hugging Face token does not.
    let civ: Value = serde_json::from_str(
        &std::fs::read_to_string(
            repo_providers().join("../engines/fixtures/civitai/version-1116447.json"),
        )
        .unwrap(),
    )
    .unwrap();
    let found = crate::engines::civitai_detected(&engines, &civ).unwrap();
    assert_eq!(found.candidates[0].arch, "sdxl");
    let noob: crate::engines::BaseModel = serde_json::from_value(serde_json::json!({
        "id": "user-noob", "name": found.name, "arch": "sdxl", "baseFamily": "sdxl",
        "source": found.source, "civitaiBase": found.civitai_base,
    }))
    .unwrap();
    crate::training::base_fits(&spec, &noob, true).unwrap();
    let cv = row("mara_tw", 0.34, 1.5);
    {
        let mut t = get(&cv);
        t.request["baseModel"] = serde_json::json!(noob);
        crate::db::save_training(&db.lock().unwrap(), &t).unwrap();
    }
    let with_civitai = vec![
        ("HF_TOKEN".to_owned(), "hf_e2e_secret".to_owned()),
        ("CIVITAI_API_KEY".to_owned(), "civ_e2e_secret".to_owned()),
    ];
    crate::trainer_pod::run(&cx, &pkg, &spec, RUNPOD_KEY, &cv, Some(items()), &with_civitai)
        .await
        .unwrap();
    assert_eq!(get(&cv).state, "succeeded");
    let st = mock_runpod_state().await;
    let created = st["created"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == get(&cv).request["podId"])
        .unwrap()
        .clone();
    assert_eq!(
        created["fetch"],
        serde_json::json!([
            "https://civitai.com/api/download/models/1116447?fileId=1021349"
        ])
    );
    let names: Vec<&str> = created["envNames"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert!(names.contains(&"CIVITAI_API_KEY") && !names.contains(&"HF_TOKEN"), "{names:?}");

    // Nothing of Ecru's is left running on the mock.
    let (_, text) = catalog::fetch(
        &no_redirect,
        &pkg,
        Some(RUNPOD_KEY),
        "GET",
        api["list"]["url"].as_str().unwrap(),
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&text).unwrap()["pods"],
        serde_json::json!([])
    );
    })
    .await;
}

/// Paid, needs `~/.ecru-secrets/runpod.key`: a real SDXL LoRA on the cheapest 24 GB GPU (secure, with
/// the live fallbacks), deleted afterwards. First run (2026-12-06): A40 secure, 18.5 min, 0.1822 USD.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "paid: rents a RunPod GPU (needs ~/.ecru-secrets/runpod.key)"]
async fn real_runpod_sdxl_training() {
    use crate::training::{self, DatasetItem, State};
    let key = std::fs::read_to_string(
        std::env::var("HOME")
            .map(PathBuf::from)
            .unwrap()
            .join(".ecru-secrets/runpod.key"),
    )
    .expect("~/.ecru-secrets/runpod.key")
    .trim()
    .to_owned();
    let bin = router_binary();
    let check = router_spec_check(&bin);
    let reg = Registry::discover(&repo_providers(), Path::new("/none"), true, &check);
    let pkg = reg.get("runpod").unwrap().clone();
    let spec = pod_trainer(&pkg, "ai-toolkit:sdxl");
    let tmp = tempfile::tempdir().unwrap();
    let db = std::sync::Mutex::new(crate::db::open(&tmp.path().join("app.db")).unwrap());
    let http = http_client();
    let no_redirect = client_builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let cx = training::Ctx {
        provider_http: &no_redirect,
        http: &http,
        db: &db,
        loras_dir: tmp.path().join("loras"),
        emit: Box::new(|t| eprintln!("{} {}", t.state, t.request["progress"])),
    };
    let images: Vec<DatasetItem> = ["abstract-amber", "city-dusk", "city-neon", "landscape-ice"]
        .iter()
        .map(|n| DatasetItem {
            ext: "webp".into(),
            bytes: std::fs::read(
                repo_providers().join(format!("../public/sample/img/{n}-1x1.webp")),
            )
            .unwrap(),
            caption: "a picture".into(),
        })
        .collect();
    let ffmpeg = crate::ffmpeg::detect().ffmpeg.map(|t| t.path);
    let images =
        crate::trainer_local::converted(images, &["png".into(), "jpg".into()], ffmpeg.as_deref())
            .unwrap();
    // Free catalog GET: live prices, stock and the fallbacks a capacity error moves on to.
    let api = pkg.training.as_ref().unwrap()["pod_api"].clone();
    let (_, text) = catalog::fetch(
        &no_redirect,
        &pkg,
        Some(&key),
        "GET",
        api["gpus_live"]["url"].as_str().unwrap(),
        None,
    )
    .await
    .unwrap();
    let live: Value = serde_json::from_str(&text).unwrap();
    let offers = crate::trainer_pod::offers(&api, &spec, Some(&live));
    let choice = crate::trainer_pod::PodChoice {
        gpu: "NVIDIA RTX A5000".into(),
        cloud: "SECURE".into(),
        max_usd: 1.0,
    };
    let per_hr = offers
        .iter()
        .find(|g| g.id == choice.gpu)
        .and_then(|g| g.usd_per_hr.get("SECURE").copied())
        .unwrap_or(0.27);
    let id = uuid::Uuid::new_v4().to_string();
    let t = crate::db::Training {
        id: id.clone(),
        character_id: None,
        provider: "runpod".into(),
        trainer: "ai-toolkit:sdxl".into(),
        name: "Real RunPod test".into(),
        trigger_word: "ecru_rp".into(),
        base_family: "sdxl".into(),
        state: State::Uploading.as_str().into(),
        request: serde_json::json!({
            "steps": 1000,
            "pod": choice,
            "gpuName": "RTX A5000",
            "usdPerHr": per_hr,
            "maxUsd": 1.0,
            "podFallbacks": crate::trainer_pod::fallbacks(&offers, &spec, &choice, 1000),
            "baseModel": starter("sdxl-base")
        }),
        estimate_usd: None,
        error: None,
        lora_id: None,
        created_at: String::new(),
        updated_at: String::new(),
    };
    crate::db::save_training(&db.lock().unwrap(), &t).unwrap();
    let res = crate::trainer_pod::run(&cx, &pkg, &spec, &key, &id, Some(images), &[]).await;
    let done = crate::db::training(&db.lock().unwrap(), &id)
        .unwrap()
        .unwrap();
    eprintln!("result: {res:?}, cost {:?}", done.request["costUsd"]);
    assert_eq!(done.request["podTerminated"], true, "the pod must be gone");
    res.unwrap();
}

/// Phase 9 against the pinned router and the mock, no cost: tags, notes and review through PATCH and
/// `/v1/review`, full-text search, ZIP export of a selection (temporary collection gone afterwards),
/// the ffmpeg tools with lineage, a chain's placeholder substitution on real job outputs, and private
/// links whose token never appears in an error.
#[tokio::test(flavor = "multi_thread")]
async fn library_tools_and_private_links_through_the_real_router() {
    within(async {
    use crate::{chains, loras, organize, tools};
    use serde_json::json;
    let _mock = start_mock().await;
    let tmp = tempfile::tempdir().unwrap();
    let (router, base) = router_with(tmp.path(), &[("MOCK_API_KEY", "mock-key-p9".into())]).await;
    let http = http_client();
    let sample = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../public/sample");
    let img = import(&http, &base, &sample.join("img/city-neon-16x9.webp")).await;
    let img2 = import(&http, &base, &sample.join("img/portrait-red-3x4.webp")).await;
    let clip = import(&http, &base, &sample.join("video/city-dusk-16x9.mp4")).await;
    let call = |m: reqwest::Method, path: String, body: Option<Value>| {
        let http = http.clone();
        let base = base.clone();
        async move {
            crate::jobs::router_at(&http, &base, m, &path, body.as_ref())
                .await
                .unwrap_or_else(|e| panic!("{path}: {e}"))
        }
    };

    // Tags and notes (PATCH), review (rating + status), search over them.
    let tags = vec!["hero shot".to_string(), "neon".to_string()];
    let a = call(
        reqwest::Method::PATCH,
        format!("/v1/assets/{img}"),
        Some(organize::patch_body(
            Some(&tags),
            Some("keep the reflections"),
        )),
    )
    .await;
    assert_eq!(a["tags"], "hero-shot neon");
    assert_eq!(a["description"], "keep the reflections");
    let merged = organize::merge_tags(
        a["tags"].as_str().unwrap(),
        &["night".into()],
        &["neon".into()],
    );
    let a = call(
        reqwest::Method::PATCH,
        format!("/v1/assets/{img}"),
        Some(json!({ "tags": merged })),
    )
    .await;
    assert_eq!(a["tags"], "hero-shot night");
    let ids = vec![img.clone(), img2.clone()];
    let r = call(
        reqwest::Method::POST,
        "/v1/review".into(),
        Some(organize::review_body(&ids, Some("approved"), Some(4), None).unwrap()),
    )
    .await;
    assert!(
        r["assets"]
            .as_array()
            .unwrap()
            .iter()
            .all(|a| a["rating"] == 4 && a["status"] == "approved")
    );
    assert_eq!(
        organize::search_at(&http, &base, "reflections", None)
            .await
            .unwrap(),
        std::slice::from_ref(&img)
    );
    assert_eq!(
        organize::search_at(&http, &base, "hero-shot", None)
            .await
            .unwrap(),
        std::slice::from_ref(&img)
    );

    // Collections: add, members, remove (an emptied collection disappears).
    organize::collection_at(&http, &base, "Boards", &ids, true)
        .await
        .unwrap();
    let mut members = organize::collection_members_at(&http, &base, "Boards")
        .await
        .unwrap();
    members.sort();
    let mut want = ids.clone();
    want.sort();
    assert_eq!(members, want);
    organize::collection_at(&http, &base, "Boards", &ids, false)
        .await
        .unwrap();
    let listed = call(reqwest::Method::GET, "/v1/collections".into(), None).await;
    assert!(
        listed["collections"].as_array().unwrap().is_empty(),
        "{listed}"
    );

    // ZIP export of a selection.
    let out = tmp.path().join("downloads");
    let zip_path = organize::export_zip_at(&http, &base, &ids, &tmp.path().join("router"), &out)
        .await
        .unwrap();
    let mut zip = zip::ZipArchive::new(std::fs::File::open(&zip_path).unwrap()).unwrap();
    let names: Vec<String> = (0..zip.len())
        .map(|i| zip.by_index(i).unwrap().name().unwrap().into_owned())
        .collect();
    assert!(names.contains(&"collection.json".to_owned()), "{names:?}");
    assert_eq!(
        names.iter().filter(|n| n.starts_with("files/")).count(),
        2,
        "{names:?}"
    );
    let listed = call(reqwest::Method::GET, "/v1/collections".into(), None).await;
    assert!(
        listed["collections"].as_array().unwrap().is_empty(),
        "temporary collection left: {listed}"
    );
    let leftovers = std::fs::read_dir(tmp.path().join("router/exports"))
        .map(|d| d.count())
        .unwrap_or(0);
    assert_eq!(leftovers, 0, "the router's export copy is removed");

    // ffmpeg tools: last frame of the clip, lineage back to it, filed into the project.
    let params = json!({ "asset_id": clip, "at": "last" });
    let body = tools::media_body("extract_frame", params.as_object().unwrap(), Some("P9")).unwrap();
    let edited = call(
        reqwest::Method::POST,
        "/v1/media/extract_frame".into(),
        Some(body),
    )
    .await;
    let frame = edited["asset"]["id"].as_str().unwrap().to_owned();
    assert!(
        edited["asset"]["mime"]
            .as_str()
            .unwrap()
            .starts_with("image/")
    );
    let lineage = call(
        reqwest::Method::GET,
        format!("/v1/assets/{frame}/lineage"),
        None,
    )
    .await;
    assert!(lineage.to_string().contains(&clip), "{lineage}");
    let p9 = organize::collection_members_at(&http, &base, "P9")
        .await
        .unwrap();
    assert_eq!(p9, std::slice::from_ref(&frame));
    let trimmed = call(
        reqwest::Method::POST,
        "/v1/media/trim".into(),
        Some(json!({ "asset_id": clip, "start": 0.0, "end": 0.5 })),
    )
    .await;
    assert!(trimmed["asset"]["duration_secs"].as_f64().unwrap() <= 0.7);
    let square = call(
        reqwest::Method::POST,
        "/v1/media/reframe".into(),
        // A WebP source fails here: the router keeps the source format and Homebrew's ffmpeg cannot
        // encode WebP (docs/router-library-and-tools.md), so the PNG frame stands in.
        Some(json!({ "asset_id": frame, "aspect": "1:1", "mode": "pad" })),
    )
    .await;
    assert_eq!(square["asset"]["width"], square["asset"]["height"]);
    let stamped = call(
        reqwest::Method::POST,
        "/v1/media/overlay".into(),
        Some(
            json!({ "base_asset_id": clip, "overlay_asset_id": img2, "x": 4, "y": 4, "width": 64 }),
        ),
    )
    .await;
    assert_eq!(stamped["asset"]["mime"], "video/mp4");
    let tone = tmp.path().join("tone.mp4");
    let ff = crate::ffmpeg::detect().ffmpeg.expect("ffmpeg");
    let made = Command::new(&ff.path)
        .args([
            "-v",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=1",
            "-f",
            "lavfi",
        ])
        .args([
            "-i",
            "color=c=red:s=64x64:d=1",
            "-shortest",
            "-c:v",
            "libx264",
            "-c:a",
            "aac",
        ])
        .arg(&tone)
        .status()
        .unwrap();
    assert!(made.success());
    let tone = import(&http, &base, &tone).await;
    let muxed = call(
        reqwest::Method::POST,
        "/v1/media/mux_audio".into(),
        Some(json!({ "video_asset_id": clip, "audio_asset_id": tone })),
    )
    .await;
    assert_eq!(muxed["asset"]["has_audio"], true);
    assert_eq!(muxed["asset"]["mime"], "video/mp4");

    // A two-step chain on real outputs: T2I, then I2V from it (the core's substitution and threads).
    let t2i = crate::jobs::JobRequest {
        provider: "mock".into(),
        model: "mock/still-fast".into(),
        input: json!({ "prompt": "lantern" }).as_object().cloned().unwrap(),
        estimated_cost_usd: Some(0.002),
        project: None,
        threads: vec![],
        loras: vec![],
        activity_id: None,
    };
    let first = run_job(&http, &base, &t2i).await;
    let mut states = vec![chains::StepState {
        state: "done".into(),
        asset_ids: vec![first["assets"][0]["id"].as_str().unwrap().to_owned()],
        ..Default::default()
    }];
    let step2 = json!({ "prompt": "it sways", "start_image": "{{step:1}}", "duration": 2, "resolution": "480p" });
    let filled = chains::fill(&step2, &states, false).unwrap();
    let roles = json!({ "start_image": "first" })
        .as_object()
        .cloned()
        .unwrap();
    let threads = chains::threads_for(&filled, &roles);
    assert_eq!(threads[0].role, "first");
    let i2v = crate::jobs::JobRequest {
        model: "mock/motion-loop".into(),
        input: filled.as_object().cloned().unwrap(),
        threads,
        ..t2i
    };
    let second = run_job(&http, &base, &i2v).await;
    assert_eq!(second["status"], "done", "{second}");
    assert_eq!(second["assets"][0]["mime"], "video/mp4");
    states.push(chains::StepState {
        state: "done".into(),
        asset_ids: vec![second["assets"][0]["id"].as_str().unwrap().to_owned()],
        ..Default::default()
    });
    let concat = chains::fill(
        &json!({ "asset_ids": ["{{step:2}}", "{{step:2}}"] }),
        &states,
        true,
    )
    .unwrap();
    let joined = call(
        reqwest::Method::POST,
        "/v1/media/concat".into(),
        Some(concat),
    )
    .await;
    assert_eq!(joined["asset"]["mime"], "video/mp4");

    // Private links: the right token downloads (the CDN hop gets no token), a wrong one is refused
    // and appears nowhere, neither does the provider key on a refused import.
    let dest = tmp.path().join("lora.safetensors");
    let url = "http://127.0.0.1:8799/private/lora.safetensors";
    let n = loras::download_private(&http, url, "good-token-123", &dest)
        .await
        .unwrap();
    assert_eq!(n, std::fs::metadata(&dest).unwrap().len());
    let err = loras::download_private(&http, url, "wrong-secret-456", &dest)
        .await
        .unwrap_err();
    assert!(
        !err.contains("wrong-secret-456") && err.contains("refused"),
        "{err}"
    );
    let reg = Registry::discover(
        &repo_providers(),
        Path::new("/none"),
        true,
        &router_spec_check(&router_binary()),
    );
    let manifest = reg.get("mock").unwrap().manifest.clone().unwrap();
    let ok = loras::provider_import(
        &http,
        &manifest,
        "mock-key-p9",
        "https://huggingface.co/x/y",
        "good-token-123",
    )
    .await
    .unwrap();
    assert!(ok.starts_with("mock://f/import-"), "{ok}");
    let err = loras::provider_import(
        &http,
        &manifest,
        "mock-key-p9",
        "https://huggingface.co/x/y",
        "wrong-secret-456",
    )
    .await
    .unwrap_err();
    assert!(
        !err.contains("wrong-secret-456") && !err.contains("mock-key-p9"),
        "{err}"
    );
    assert!(err.contains("[REDACTED]"), "{err}");
    let log = std::fs::read_to_string(tmp.path().join("router.log")).unwrap_or_default();
    assert!(!log.contains("good-token-123") && !log.contains("wrong-secret-456"));
    router.stop().await;
    })
    .await;
}

/// The one paid Phase 9 run (about 0.018 USD): NanoGPT's background removal (a Tools-page provider
/// tool) with a reference over NanoGPT's 4 MB inline limit, sent as the core's downscaled JPEG.
/// Balance before and after; refuses to run above 80 % of the phase budget.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "paid: needs NANOGPT_API_KEY, about 0.018 USD on bria/rmbg-3"]
async fn real_nanogpt_tool_with_large_reference() {
    use base64::Engine;
    let key = env_key("NANOGPT_API_KEY");
    let tmp = tempfile::tempdir().unwrap();
    let (router, base) = router_with(tmp.path(), &[("NANOGPT_API_KEY", key.clone())]).await;
    let http = http_client();
    let before = nanogpt_balance(&http, &key).await;
    println!("balance before: {before} USD");
    let ff = crate::ffmpeg::detect().ffmpeg.expect("ffmpeg");
    let src = tmp.path().join("big.png");
    let made = Command::new(&ff.path)
        .args([
            "-v",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=3000x2000,noise=alls=40:allf=t",
            "-frames:v",
            "1",
        ])
        .arg(&src)
        .status()
        .unwrap();
    assert!(made.success());
    let size = std::fs::metadata(&src).unwrap().len();
    assert!(size > 4 << 20, "test image is only {size} bytes");
    // The core's plan for NanoGPT (limit 4 MB, router upload `data_uri`) with one reference.
    let plan = crate::jobs::inline_plan(
        size,
        "image/png",
        Some(4 << 20),
        true,
        crate::jobs::ROUTER_INLINE_BUDGET,
    );
    let crate::jobs::Inline::Shrink(target) = plan else {
        panic!("expected a shrink, got {plan:?}")
    };
    let (jpeg, side) = crate::ffmpeg::shrink(&ff.path, &src, target).await.unwrap();
    println!(
        "reference {size} bytes -> {} bytes JPEG at {side} px",
        jpeg.len()
    );
    let uri = format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&jpeg)
    );
    let input = serde_json::json!({ "imageDataUrl": uri, "size": "auto" });
    // NanoGPT's quote route refuses a multi-MB body ("Request body too large", 2026-12-06); the price of
    // this model does not depend on the image, so the quote gets a tiny stand-in.
    let tiny = serde_json::json!({ "imageDataUrl": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "size": "auto" });
    let quote = nanogpt_quote(&http, "bria/rmbg-3", &tiny).await;
    println!("quote: {quote} USD");
    assert!(
        quote > 0.0 && quote < 0.08,
        "quote {quote} is outside the budget"
    );
    let req = crate::jobs::JobRequest {
        provider: "nanogpt".into(),
        model: "bria/rmbg-3".into(),
        input: input.as_object().cloned().unwrap(),
        estimated_cost_usd: Some(quote),
        project: None,
        threads: vec![],
        loras: vec![],
        activity_id: None,
    };
    let job = run_job(&http, &base, &req).await;
    let after = nanogpt_balance(&http, &key).await;
    println!(
        "job {} {} cost {:?} {:?}; balance after: {after} USD (spent {:.4})",
        job["id"],
        job["status"],
        job["cost"],
        job["cost_unit"],
        before - after
    );
    assert_eq!(job["status"], "done", "{}", job["error"]);
    assert!(
        job["assets"][0]["mime"]
            .as_str()
            .unwrap_or("")
            .starts_with("image/")
    );
    router.stop().await;
}

/// The four-step chain of Phase 9b: T2I → I2V (start image = step 1) → I2V from the last frame of
/// step 2 ("Continue clip") → concat of steps 2 and 3. Inputs as the chain builder makes them.
fn chain_steps(
    provider: &str,
    t2i: Value,
    i2v: (&str, Value),
    start_field: &str,
) -> Vec<crate::chains::Step> {
    use crate::chains::Step;
    let obj = |v: Value| v.as_object().cloned().unwrap();
    let roles = obj(serde_json::json!({ start_field: "first" }));
    let video = |src: &str| {
        let mut v = i2v.1.clone();
        v[start_field] = src.into();
        Step {
            label: "I2V".into(),
            kind: "generate".into(),
            provider: Some(provider.into()),
            model: Some(i2v.0.into()),
            op: None,
            input: obj(v),
            estimated_cost_usd: None,
            roles: roles.clone(),
        }
    };
    vec![
        Step {
            label: "T2I".into(),
            kind: "generate".into(),
            provider: Some(provider.into()),
            model: Some(t2i["model"].as_str().unwrap().into()),
            op: None,
            input: obj(t2i["input"].clone()),
            estimated_cost_usd: None,
            roles: serde_json::Map::new(),
        },
        video("{{step:1}}"),
        video("{{step:2:last_frame}}"),
        Step {
            label: "Concat".into(),
            kind: "edit".into(),
            provider: None,
            model: None,
            op: Some("concat".into()),
            input: obj(serde_json::json!({ "asset_ids": ["{{step:2}}", "{{step:3}}"] })),
            estimated_cost_usd: Some(0.0),
            roles: serde_json::Map::new(),
        },
    ]
}

/// What the run left behind: every step done, the frame's lineage back to step 2's video, step 3's
/// start image = that frame, the concat made from both clips.
async fn check_chain(http: &reqwest::Client, base: &str, run: &crate::chains::Run) {
    assert_eq!(run.state, "done", "{:?}", run.states);
    let s = &run.states;
    assert!(
        s.iter()
            .all(|x| x.state == "done" && x.asset_ids.len() == 1),
        "{s:?}"
    );
    let frame = s[1].frame_id.clone().expect("last frame of step 2");
    let get = |p: String| {
        let (http, base) = (http.clone(), base.to_owned());
        async move {
            crate::jobs::router_at(&http, &base, reqwest::Method::GET, &p, None)
                .await
                .unwrap()
        }
    };
    let lineage = get(format!("/v1/assets/{frame}/lineage")).await;
    assert!(
        lineage.to_string().contains(&s[1].asset_ids[0]),
        "{lineage}"
    );
    let job3 = get(format!("/v1/jobs/{}", s[2].job_id.clone().unwrap())).await;
    assert!(
        job3["input"]
            .to_string()
            .contains(&format!("{{{{asset:{frame}}}}}")),
        "{}",
        job3["input"]
    );
    let joined = get(format!("/v1/assets/{}/lineage", s[3].asset_ids[0])).await;
    assert!(joined.to_string().contains(&s[2].asset_ids[0]), "{joined}");
    let concat = get(format!("/v1/assets/{}", s[3].asset_ids[0])).await;
    assert_eq!(concat["mime"], "video/mp4");
}

/// The app's chain runner (`chains::drive`) against the mock and the real router, no cost.
#[tokio::test(flavor = "multi_thread")]
async fn chain_runner_against_the_mock() {
    within(async {
    let _mock = start_mock().await;
    let tmp = tempfile::tempdir().unwrap();
    let (router, base) =
        router_with(tmp.path(), &[("MOCK_API_KEY", "mock-key-chain".into())]).await;
    let http = http_client();
    let steps = chain_steps(
        "mock",
        serde_json::json!({ "model": "mock/still-fast", "input": { "prompt": "a lantern", "aspect_ratio": "1:1" } }),
        (
            "mock/motion-loop",
            serde_json::json!({ "prompt": "it sways", "duration": 2, "resolution": "480p" }),
        ),
        "start_image",
    );
    crate::chains::check_steps(&steps).unwrap();
    let mut run = crate::chains::new_run("mock chain", None, steps, Some("Chains".into()));
    let engine = crate::chains::RouterEngine {
        http: http.clone(),
        base: base.clone(),
    };
    crate::chains::drive(&engine, &mut run).await;
    check_chain(&http, &base, &run).await;
    let filed = crate::organize::collection_members_at(&http, &base, "Chains")
        .await
        .unwrap();
    assert!(
        filed.contains(&run.states[3].asset_ids[0])
            && filed.contains(&run.states[1].frame_id.clone().unwrap())
    );
    router.stop().await;
    })
    .await;
}

/// Delegates to the router engine and stops the run when a step costs more than 1.5 × its quote or
/// the run passes the hard cap.
struct Guarded {
    inner: crate::chains::RouterEngine,
    quotes: Vec<f64>,
    cap: f64,
}

impl crate::chains::Engine for Guarded {
    fn submit(
        &self,
        req: crate::jobs::JobRequest,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<String, String>> + Send + '_>>
    {
        self.inner.submit(req)
    }
    fn job(
        &self,
        id: &str,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value, String>> + Send + '_>>
    {
        self.inner.job(id)
    }
    fn cancel(
        &self,
        id: &str,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send + '_>> {
        self.inner.cancel(id)
    }
    fn edit(
        &self,
        op: &str,
        params: serde_json::Map<String, Value>,
        project: Option<String>,
    ) -> std::pin::Pin<
        Box<dyn std::future::Future<Output = Result<(String, Option<String>), String>> + Send + '_>,
    > {
        self.inner.edit(op, params, project)
    }
    fn publish(&self, run: &crate::chains::Run) {
        let states: Vec<String> = run
            .states
            .iter()
            .map(|s| format!("{}:{:?}", s.state, s.cost_usd))
            .collect();
        println!("run {}: {}", run.state, states.join(" "));
    }
    fn after_step(&self, run: &crate::chains::Run, i: usize) -> Result<(), String> {
        let cost = run.states[i].cost_usd.unwrap_or(0.0);
        let quote = self.quotes[i];
        if cost > quote * 1.5 + 1e-9 {
            return Err(format!("step {} cost {cost} > 1.5 × quote {quote}", i + 1));
        }
        let spent: f64 = run.states.iter().filter_map(|s| s.cost_usd).sum();
        if spent > self.cap {
            return Err(format!("spent {spent} > cap {}", self.cap));
        }
        Ok(())
    }
}

/// The one paid chain of Phase 9b (about 0.042 USD): NanoGPT krea-2/turbo (square) → p-video I2V
/// (1 s, 720p) from it → p-video I2V from the last frame of that clip → local concat, through the
/// app's chain runner. Quotes first (≤ 0.06 total), hard cap 0.08, 1.5 × quote guard per step,
/// balance before and after, at most one retry of a failed step.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "paid: needs NANOGPT_API_KEY, about 0.042 USD (0.002 + 2 × 0.02)"]
async fn real_chain_run() {
    let key = env_key("NANOGPT_API_KEY");
    let tmp = tempfile::tempdir().unwrap();
    let (router, base) = router_with(tmp.path(), &[("NANOGPT_API_KEY", key.clone())]).await;
    let http = http_client();
    let read = |n: &str| -> Value {
        serde_json::from_str(
            &std::fs::read_to_string(
                repo_providers().join(format!("nanogpt/fixtures/raw/{n}.json")),
            )
            .unwrap(),
        )
        .unwrap()
    };
    let (t2i, i2v) = (read("e2e-t2i-input"), read("e2e-i2v-input"));
    let mut video = i2v["input"].clone();
    video.as_object_mut().unwrap().remove("imageDataUrl");
    let model = i2v["model"].as_str().unwrap().to_owned();
    let steps = chain_steps(
        "nanogpt",
        t2i.clone(),
        (&model, video.clone()),
        "imageDataUrl",
    );
    crate::chains::check_steps(&steps).unwrap();

    // Free quotes; the video price does not depend on the image, so a 1 px stand-in is quoted.
    let tiny = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    let mut v = video.clone();
    v["imageDataUrl"] = tiny.into();
    let q1 = nanogpt_quote(&http, t2i["model"].as_str().unwrap(), &t2i["input"]).await;
    let qv = nanogpt_quote(&http, &model, &v).await;
    let quotes = vec![q1, qv, qv, 0.0];
    let total: f64 = quotes.iter().sum();
    println!("quotes: {quotes:?}, total {total:.4} USD");
    assert!(
        total <= 0.06,
        "total quote {total} is above 0.06 USD; not running"
    );
    let mut steps = steps;
    for (s, q) in steps.iter_mut().zip(&quotes) {
        s.estimated_cost_usd = Some(*q);
    }

    let before = nanogpt_balance(&http, &key).await;
    println!("balance before: {before} USD");
    let engine = Guarded {
        inner: crate::chains::RouterEngine {
            http: http.clone(),
            base: base.clone(),
        },
        quotes,
        cap: 0.08,
    };
    let started = Instant::now();
    let mut run = crate::chains::new_run("real chain", None, steps, Some("Phase 9b".into()));
    crate::chains::drive(&engine, &mut run).await;
    let guard_stop = run.states.iter().any(|s| {
        s.error
            .as_deref()
            .is_some_and(|e| e.contains("quote") || e.contains("cap"))
    });
    if run.state == "failed" && !guard_stop {
        let spent: f64 = run.states.iter().filter_map(|s| s.cost_usd).sum();
        let left: f64 = run
            .states
            .iter()
            .zip(&engine.quotes)
            .filter(|(s, _)| s.state != "done")
            .map(|(_, q)| q)
            .sum();
        println!(
            "failed: {:?}; spent {spent}, still to pay {left}",
            run.states.iter().find_map(|s| s.error.clone())
        );
        if spent + left <= engine.cap
            && (before - nanogpt_balance(&http, &key).await) + left <= engine.cap
        {
            println!("one retry of the failed step");
            crate::chains::resume_states(&mut run.states);
            crate::chains::drive(&engine, &mut run).await;
        }
    }
    let after = nanogpt_balance(&http, &key).await;
    println!(
        "duration {:.1} s; costs {:?}; balance after: {after} USD (spent {:.4})",
        started.elapsed().as_secs_f64(),
        run.states.iter().map(|s| s.cost_usd).collect::<Vec<_>>(),
        before - after
    );
    check_chain(&http, &base, &run).await;
    router.stop().await;
}

/// Paid, manual only (about 0.08 USD, Recraft's list price for V4 Vector; SpicyAPI lists the same model
/// at 0.12 USD): a vector model through OpenRouter's image route. The output arrives typed
/// `image/svg+xml`, is stored by the router as `.bin`, and must come out of `svg::adopt` sanitized.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "paid: needs OPENROUTER_API_KEY and costs about 0.08 USD"]
async fn real_openrouter_vector() {
    use crate::jobs::{self, JobRequest, Phase};
    let expected_cost_usd = 0.08;
    let tmp = tempfile::tempdir().unwrap();
    let (router, base) = real_router(tmp.path()).await;
    let http = http_client();
    let json = |r: reqwest::Response| async move { r.json::<Value>().await.unwrap() };
    let req = JobRequest {
        provider: "openrouter".into(),
        model: "image:recraft/recraft-v4-vector".into(),
        input: serde_json::json!({ "prompt": "flat icon of a paper boat", "output_format": "svg" })
            .as_object()
            .unwrap()
            .clone(),
        estimated_cost_usd: Some(expected_cost_usd),
        project: Some("Vector real run".into()),
        threads: vec![],
        loras: vec![],
        activity_id: None,
    };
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
    while started.elapsed() < Duration::from_secs(180) {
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
    println!("vector run: cost {} {}", done["cost"], done["cost_unit"]);
    let asset = &done["assets"][0];
    assert!(crate::svg::is_svg(asset), "{asset}");
    let conn = crate::db::open(&tmp.path().join("app.db")).unwrap();
    let row = crate::svg::adopt(&conn, asset, "model").unwrap();
    println!("vector run: {}x{}", row.width, row.height);
    router.stop().await;
}

/// One JSON-RPC client session against Ecru's MCP server.
struct McpClient {
    http: reqwest::Client,
    url: String,
    token: String,
    session: Option<String>,
    next: i64,
}

impl McpClient {
    async fn post(&mut self, body: &Value) -> reqwest::Response {
        let mut req = self
            .http
            .post(&self.url)
            .bearer_auth(&self.token)
            .header("accept", "application/json, text/event-stream")
            .json(body);
        if let Some(s) = &self.session {
            req = req.header("mcp-session-id", s);
        }
        req.send().await.unwrap()
    }

    async fn rpc(&mut self, method: &str, params: Value) -> Value {
        self.next += 1;
        let body = serde_json::json!({ "jsonrpc": "2.0", "id": self.next, "method": method, "params": params });
        let res = self.post(&body).await;
        if let Some(s) = res.headers().get("mcp-session-id") {
            self.session = Some(s.to_str().unwrap().to_owned());
        }
        assert_eq!(res.status(), 200);
        res.json().await.unwrap()
    }

    /// `tools/call`; the tool's JSON (first text content) and whether it was an error.
    async fn tool(&mut self, name: &str, args: Value) -> (Value, bool, Value) {
        let r = self
            .rpc(
                "tools/call",
                serde_json::json!({ "name": name, "arguments": args }),
            )
            .await;
        let result = r["result"].clone();
        assert!(result.is_object(), "{name}: {r}");
        let text = result["content"][0]["text"].as_str().unwrap_or("");
        let data = serde_json::from_str(text).unwrap_or_else(|_| Value::String(text.into()));
        (data, result["isError"] == true, result)
    }
}

/// A core on the real router with the mock provider's key (the mock must be running).
async fn mock_core(tmp: &Path) -> (crate::Core, std::sync::Arc<Sidecar>, PathBuf) {
    let home = tmp.join("router");
    let bin = router_binary();
    let reg = Registry::discover(
        &repo_providers(),
        Path::new("/none"),
        true,
        &router_spec_check(&bin),
    );
    assert!(reg.sync_router_specs(&home).unwrap());
    let keys = std::sync::Arc::new(KeyStore::file(tmp.join("keys.json")));
    keys.set_names(reg.key_names());
    keys.set("MOCK_API_KEY", "mock-key-mcp").unwrap();
    let (env_keys, name_keys) = (keys.clone(), keys.clone());
    let router = Sidecar::start(sidecar::Config {
        binary: bin.clone(),
        home: home.clone(),
        log_file: tmp.join("router.log"),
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

    let core = crate::Core {
        keys,
        registry: std::sync::RwLock::new(std::sync::Arc::new(reg)),
        engines: std::sync::RwLock::new(Default::default()),
        paths: crate::Paths {
            builtin: repo_providers(),
            user: tmp.join("providers"),
            router_home: home.clone(),
            binary: bin,
        },
        catalog: Cache::new(tmp.join("catalog")),
        provider_http: http_client(),
        sidecar: router.clone(),
        ffmpeg: crate::ffmpeg::detect(),
        http: http_client(),
        media: crate::media::Media::new(&home),
        jobs: Default::default(),
        library: Default::default(),
        log_dir: tmp.join("logs"),
        pending_update: tokio::sync::Mutex::new(None),
        db: std::sync::Mutex::new(crate::db::open(&tmp.join("app.db")).unwrap()),
        llm: crate::llm::LlmState::new(),
        data: tmp.to_owned(),
        loras: Default::default(),
        comfy_http: crate::comfyui::client(),
        comfy_info: Default::default(),
        comfy_ws: Default::default(),
        local_env: Default::default(),
        activity: Default::default(),
    };
    (core, router, home)
}

/// Free: the MCP server over real HTTP (token, sessions, JSON-RPC, schemas) with the real tools on a
/// core driving the real router and the mock provider. The window's part of the bridge is played by
/// fixed answers shaped like `src/features/mcp/bridge.ts` (tested there). Also the stdio bridge.
#[tokio::test(flavor = "multi_thread")]
async fn mcp_server_round_trip_against_the_mock() {
    use crate::mcp::{self, Host, Server, Shared, fake::Fake};
    use serde_json::json;
    use std::sync::{Arc, Mutex};

    within(async {
        let _mock = start_mock().await;
        let tmp = tempfile::tempdir().unwrap();
        let (core, router, home) = mock_core(tmp.path()).await;

        // The window's answers: the Composer's request for the mock model (input = e2e-input.json,
        // which src/catalog/packages.test.ts proves buildInput makes), estimate 0.002 USD.
        let input: Value = serde_json::from_str(
            &std::fs::read_to_string(repo_providers().join("mock/fixtures/raw/e2e-input.json")).unwrap(),
        )
        .unwrap();
        let asked: Arc<Mutex<Vec<String>>> = Arc::default();
        let approve = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (log, ok) = (asked.clone(), approve.clone());
        let answer = move |op: &str, args: &Value| -> Result<Value, String> {
            log.lock().unwrap().push(op.to_owned());
            match op {
                "list_models" => Ok(json!({ "models": [{ "id": "mock:mock/still-fast", "name": "Mock Still Fast",
                    "provider": "mock", "tasks": ["text-to-image"], "price": { "usd": 0.002, "unit": "image" } }] })),
                "prepare_generate" => {
                    let mut input = input.clone();
                    input["prompt"] = args["prompt"].clone();
                    Ok(json!({
                        "request": { "provider": "mock", "model": "mock/still-fast", "input": input,
                            "estimatedCostUsd": 0.002, "project": args.get("project").cloned().unwrap_or(json!("MCP Test")),
                            "threads": [] },
                        "count": args["count"].as_u64().unwrap_or(1),
                        "tags": args["tags"].as_array().cloned().unwrap_or_default(),
                        "model": { "id": "mock:mock/still-fast", "name": "Mock Still Fast", "content": "filtered" },
                        "floor": false,
                        "priceSource": "catalog",
                    }))
                }
                "confirm" => Ok(json!({ "approved": ok.load(std::sync::atomic::Ordering::SeqCst) })),
                "spend_status" => Ok(json!({ "today": { "usd": 0.002 }, "month": { "usd": 0.002 } })),
                "list_characters" => Ok(json!({ "characters": [] })),
                _ => Err(format!("unexpected op {op}")),
            }
        };
        let fake = Arc::new(Fake { core, answer: Box::new(answer) });
        let listener = mcp::listen(0).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let shared = Arc::new(Shared::with_token("test-token-123"));
        let server = Arc::new(Server {
            shared: shared.clone(),
            host: Host::Test(fake.clone()),
            port,
            version: "0.0.0-test".into(),
            chat: None,
        });
        let (stop, stopped) = tokio::sync::watch::channel(false);
        tokio::spawn(mcp::serve(listener, server, stopped));
        let url = format!("http://127.0.0.1:{port}/mcp");
        let http = http_client();

        // Without the token, with a foreign Origin, without a session: refused.
        let init = json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {} });
        let r = http.post(&url).json(&init).send().await.unwrap();
        assert_eq!(r.status(), 401);
        let r = http.post(&url).bearer_auth("test-token-123").header("origin", "https://evil.example")
            .json(&init).send().await.unwrap();
        assert_eq!(r.status(), 403);
        let r = http.post(&url).bearer_auth("test-token-123")
            .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })).send().await.unwrap();
        assert_eq!(r.status(), 400);
        let r = http.get(&url).bearer_auth("test-token-123").send().await.unwrap();
        assert_eq!(r.status(), 405);

        let mut c = McpClient { http: http.clone(), url: url.clone(), token: "test-token-123".into(), session: None, next: 0 };
        let r = c
            .rpc("initialize", json!({ "protocolVersion": "2025-06-18", "capabilities": {},
                "clientInfo": { "name": "round-trip", "version": "1" } }))
            .await;
        println!("initialize: {r}");
        assert_eq!(r["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(r["result"]["serverInfo"]["name"], "ecru");
        assert!(c.session.is_some());
        let res = c.post(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).await;
        assert_eq!(res.status(), 202);
        assert_eq!(c.rpc("ping", json!({})).await["result"], json!({}));

        let r = c.rpc("tools/list", json!({})).await;
        let names: Vec<&str> = r["result"]["tools"].as_array().unwrap().iter()
            .filter_map(|t| t["name"].as_str()).collect();
        println!("tools/list: {names:?}");
        assert_eq!(names.len(), 20);
        assert!(names.contains(&"generate") && names.contains(&"search_library"));

        let (v, err, _) = c.tool("search_library", json!({})).await;
        println!("search_library (empty): {v}");
        assert!(!err && v["total"] == 0, "{v}");
        let (v, err, _) = c.tool("list_models", json!({ "task": "text-to-image" })).await;
        println!("list_models: {v}");
        assert!(!err && v["models"][0]["id"] == "mock:mock/still-fast");

        // Bad arguments are a JSON-RPC error naming the field.
        let r = c.rpc("tools/call", json!({ "name": "generate", "arguments": { "prompt": "x", "count": 9 } })).await;
        assert_eq!(r["error"]["code"], -32602, "{r}");
        assert!(r["error"]["message"].as_str().unwrap().contains("/count"));

        // The app's own budget (as in the Composer), then the confirmation the user declines.
        let budget = |usd: Option<f64>| crate::jobs::budget_rule(&fake.core, usd);
        budget(Some(0.001)).await.unwrap();
        let (v, err, _) = c.tool("generate", json!({ "prompt": "a red paper lantern" })).await;
        println!("generate over the budget: {v}");
        assert!(err && v.as_str().unwrap().contains("ecru-global"), "{v}");
        let (v, _, _) = c.tool("estimate_cost", json!({ "prompt": "a red paper lantern", "count": 2 })).await;
        println!("estimate_cost: {v}");
        assert_eq!((v["perJobUsd"].as_f64(), v["allowed"].as_bool()), (Some(0.002), Some(false)));
        budget(None).await.unwrap();
        crate::db::set_setting(&fake.core.db.lock().unwrap(), mcp::CONFIRM, "true").unwrap();
        let (v, err, _) = c.tool("generate", json!({ "prompt": "a red paper lantern" })).await;
        assert!(err && v.as_str().unwrap().starts_with("declined:"), "{v}");
        approve.store(true, std::sync::atomic::Ordering::SeqCst);

        let (v, err, _) = c
            .tool("generate", json!({ "prompt": "a red paper lantern", "tags": ["from-mcp"], "wait": true, "timeout_seconds": 60 }))
            .await;
        println!("generate: {v}");
        assert!(!err, "{v}");
        let job = &v["jobs"][0];
        assert_eq!(job["status"], "done", "{v}");
        assert_eq!(job["mcpClient"], "round-trip");
        assert_eq!(job["assets"][0]["tags"], json!(["from-mcp"]));
        let asset = job["assets"][0]["id"].as_str().unwrap().to_owned();
        let job_id = job["id"].as_str().unwrap().to_owned();

        // Activity log: the run over the budget failed at the router's preflight before any job
        // existed; the generation went through preflight, budget and submit. Tests have no watcher,
        // so its observations are fed as the watcher does (waiting, running with progress, done).
        {
            use crate::activity::{self, Query, Source, State};
            let all = activity::list(&fake.core.db.lock().unwrap(), &Query::default()).unwrap();
            println!("activities: {}", serde_json::to_string(&all).unwrap());
            let refused = all.iter().find(|a| a.state == State::Failed).expect("the refused run");
            assert_eq!(refused.error_step.as_deref(), Some("preflight"), "{refused:?}");
            assert!(refused.error.as_deref().unwrap_or("").contains("ecru-global"), "{refused:?}");
            assert!(refused.job_ids.is_empty() && refused.finished_at.is_some());
            let ran = all.iter().find(|a| a.job_ids == std::slice::from_ref(&job_id)).expect("the generation");
            assert_eq!((ran.source, ran.state), (Source::Mcp, State::Running));
            let keys: Vec<&str> = ran.steps.iter().map(|s| s.key.as_str())
                .filter(|k| ["preflight", "budget", "submit"].contains(k)).collect();
            assert_eq!(keys, ["preflight", "budget", "submit"]);
            assert_eq!(ran.steps.last().unwrap().job_id.as_deref(), Some(job_id.as_str()));
            let id = ran.id.clone();
            let path = format!("/v1/jobs/{job_id}");
            let done = crate::jobs::router(&fake.core, reqwest::Method::GET, &path, None).await.unwrap();
            let mut waiting = done.clone();
            waiting["status"] = json!("waiting");
            let mut running = done.clone();
            running["status"] = json!("running");
            running["progressInfo"] = json!({ "fraction": 0.5, "step": 2, "total": 4 });
            for j in [&waiting, &running, &done] {
                activity::on_job(&fake.core, &id, &job_id, j);
            }
            activity::snapshot_trace(&fake.core, &id, &job_id, false).await;
            let (a, _) = activity::load(&fake.core.db.lock().unwrap(), &id).unwrap().unwrap();
            let keys: Vec<&str> = a.steps.iter().map(|s| s.key.as_str()).collect();
            assert!(keys.ends_with(&["submit", "queued", "progress", "saved"]), "{keys:?}");
            assert_eq!(a.state, State::Done);
            assert_eq!(a.outputs, std::slice::from_ref(&asset));
            assert_eq!((a.cost_usd, a.cost_estimated), (Some(0.002), false));
            let trace: String = fake.core.db.lock().unwrap()
                .query_row("SELECT trace FROM activities WHERE id = ?1", [&id], |r| r.get(0))
                .unwrap();
            println!("trace snapshot: {} bytes", trace.len());
            assert!(trace.starts_with('[') && !trace.contains("mock-key-mcp"), "{trace}");
        }

        let (v, _, _) = c.tool("get_job", json!({ "id": job_id })).await;
        assert_eq!((v["status"].as_str(), v["costUsd"].as_f64()), (Some("done"), Some(0.002)));
        let (v, err, _) = c.tool("search_library", json!({ "query": "lantern", "tags": ["from-mcp"] })).await;
        println!("search_library: {v}");
        assert!(!err && v["total"] == 1 && v["items"][0]["id"] == asset.as_str(), "{v}");
        assert_eq!(v["items"][0]["projects"], json!(["MCP Test"]));
        assert_eq!(v["items"][0]["mcpClient"], "round-trip");
        let (v, _, raw) = c.tool("get_asset", json!({ "id": asset, "preview": true })).await;
        assert!(v["path"].as_str().unwrap().starts_with(home.to_str().unwrap()), "{v}");
        assert_eq!(raw["content"][1]["type"], "image", "{raw}");
        let (v, _, _) = c.tool("tag_asset", json!({ "ids": [asset], "add": ["keeper"], "remove": ["from-mcp"] })).await;
        assert_eq!(v["assets"][0]["tags"], json!(["keeper"]));
        let (v, _, _) = c.tool("list_projects", json!({})).await;
        assert!(v["projects"].as_array().unwrap().iter().any(|p| p["name"] == "MCP Test"), "{v}");
        let (v, _, _) = c.tool("spend_status", json!({})).await;
        println!("spend_status: {v}");
        assert_eq!(v["confirmInEcru"], true, "{v}");
        let (v, err, _) = c.tool("get_asset", json!({ "id": "nope" })).await;
        assert!(err && v == "asset not found", "{v}");
        assert_eq!(
            asked.lock().unwrap().iter().filter(|o| *o == "confirm").count(),
            2,
            "one declined, one approved"
        );

        // stdio bridge (Claude Desktop) against the same server: three requests, three answers.
        let lines = [
            json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": { "name": "stdio-test", "version": "1" } } }),
            json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
            json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
            json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "list_projects", "arguments": {} } }),
        ]
        .map(|l| l.to_string())
        .join("\n");
        let mut out = Vec::new();
        mcp::stdio(lines.as_bytes(), &mut out, &url, "test-token-123").await.unwrap();
        let out = String::from_utf8(out).unwrap();
        let replies: Vec<Value> = out.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        println!("stdio: {} replies, ids {:?}", replies.len(), replies.iter().map(|r| r["id"].clone()).collect::<Vec<_>>());
        assert_eq!(replies.len(), 3, "{out}");
        assert_eq!(replies[1]["result"]["tools"].as_array().unwrap().len(), 20);
        assert!(replies[2]["result"]["content"][0]["text"].as_str().unwrap().contains("MCP Test"));

        // Optional (network): the official MCP Inspector CLI as an independent client.
        if std::env::var_os("ECRU_MCP_INSPECTOR").is_some() {
            let calls: [(&str, Option<(&str, Value)>); 5] = [
                ("tools/list", None),
                ("tools/call", Some(("search_library", json!({ "query": "lantern" })))),
                ("tools/call", Some(("list_models", json!({})))),
                ("tools/call", Some(("generate", json!({ "prompt": "a blue paper lantern", "wait": true })))),
                ("tools/call", Some(("get_asset", json!({ "id": asset })))),
            ];
            for (method, tool) in calls {
                let mut cmd = tokio::process::Command::new("npx");
                cmd.args(["-y", "@modelcontextprotocol/inspector", "--cli", &url, "--transport", "http"])
                    .args(["--header", "Authorization: Bearer test-token-123", "--method", method]);
                if let Some((name, args)) = &tool {
                    cmd.args(["--tool-name", name, "--tool-args-json", &args.to_string()]);
                }
                let out = cmd.output().await.expect("npx");
                let text = String::from_utf8_lossy(&out.stdout);
                let short: String = text.chars().take(1200).collect();
                println!("inspector {method} {:?}: exit {:?}\n{short}", tool.as_ref().map(|t| t.0), out.status.code());
                assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
                assert!(!text.contains("\"isError\": true"), "{text}");
            }
        }

        let _ = stop.send(true);
        router.stop().await;
    })
    .await;
}

/// Free: a confirmed chat plan runs against the mock provider. One step goes the Composer's way
/// (`send_jobs`, ledger source and result link); a two-step plan becomes a chain whose steps the real
/// router accepts and runs. The window's answers are fixed, shaped like `bridge.ts`.
#[tokio::test(flavor = "multi_thread")]
async fn chat_plan_runs_against_the_mock() {
    use crate::chat;
    use crate::mcp::{Host, Server, Shared, fake::Fake};
    use serde_json::json;
    use std::sync::{Arc, Mutex};

    within(async {
        let _mock = start_mock().await;
        let tmp = tempfile::tempdir().unwrap();
        let (core, router, _home) = mock_core(tmp.path()).await;
        let input: Value = serde_json::from_str(
            &std::fs::read_to_string(repo_providers().join("mock/fixtures/raw/e2e-input.json")).unwrap(),
        )
        .unwrap();
        let answer = move |op: &str, args: &Value| -> Result<Value, String> {
            assert_eq!(op, "prepare_generate");
            let mut input = input.clone();
            input["prompt"] = args["prompt"].clone();
            Ok(json!({
                "request": { "provider": "mock", "model": "mock/still-fast", "input": input,
                    "estimatedCostUsd": 0.002, "project": "Chat Test", "threads": [] },
                "count": args["count"].as_u64().unwrap_or(1),
                "tags": [],
                "model": { "id": "mock:mock/still-fast", "name": "Mock Still Fast", "content": "filtered" },
                "floor": false,
                "priceSource": "catalog",
            }))
        };
        let fake = Arc::new(Fake { core, answer: Box::new(answer) });
        let s = Server {
            shared: Arc::new(Shared::default()),
            host: Host::Test(fake.clone()),
            port: 0,
            version: "0.0.0-test".into(),
            chat: None,
        };
        let step = |prompt: &str, count: u64| {
            json!({ "action": "generate", "model": "mock:mock/still-fast", "prompt": prompt, "count": count, "reason": "cheap" })
                .as_object()
                .cloned()
                .unwrap()
        };
        let chat_info = chat::create(&fake.core.db.lock().unwrap(), Some("E2E"), None).unwrap();
        let plan = chat::build_plan(&s, &Default::default(), None, "Lanterns", None, vec![step("a red paper lantern", 2)], None)
            .await
            .unwrap();
        println!("plan estimate: {:?}", plan.estimate);
        assert_eq!(plan.estimate.total_usd, 0.004);
        assert_eq!(plan.estimate.allowed, Some(true));
        let msg = chat::ChatMessage {
            id: "m1".into(),
            chat_id: chat_info.id.clone(),
            role: "assistant".into(),
            content: Default::default(),
            plan_status: Some("proposed".into()),
            plan: Some(plan.clone()),
            job_ids: vec![],
            asset_ids: vec![],
            cost_usd: None,
            created_at: 1,
        };
        chat::insert_message(&fake.core.db.lock().unwrap(), &msg).unwrap();

        let seen: Arc<Mutex<Vec<chat::PlanProgress>>> = Arc::default();
        let sink = seen.clone();
        let started = chat::run_plan(&s, &plan.id, None, None, Arc::new(move |p| sink.lock().unwrap().push(p)))
            .await
            .unwrap();
        println!("started: {started:?}");
        assert_eq!(started.job_ids.len(), 2);
        let acts = crate::activity::list(&fake.core.db.lock().unwrap(), &Default::default()).unwrap();
        assert_eq!(acts.len(), 1, "{acts:?}");
        assert_eq!((acts[0].source, acts[0].count), (crate::activity::Source::Chat, 2));
        assert_eq!(acts[0].job_ids, started.job_ids);
        let last = seen.lock().unwrap().last().cloned().unwrap();
        println!("finished: {last:?}");
        assert_eq!(last.status, "done", "{last:?}");
        assert_eq!(last.asset_ids.len(), 2);
        {
            let conn = fake.core.db.lock().unwrap();
            let m = chat::message(&conn, "m1").unwrap();
            assert_eq!(m.plan_status.as_deref(), Some("done"));
            assert_eq!(m.job_ids, started.job_ids);
            assert_eq!(m.asset_ids, last.asset_ids);
            assert_eq!(
                chat::origin_of(&conn, &last.asset_ids[0]).unwrap(),
                Some((chat_info.id.clone(), "m1".into()))
            );
            assert_eq!(crate::mcp::clients(&conn).unwrap()[&started.job_ids[0]], chat::CLIENT);
        }
        let again = chat::run_plan(&s, &plan.id, None, None, Arc::new(|_| {})).await.unwrap_err();
        assert!(again.contains("already ran"), "{again}");

        // Two steps: the chain the plan becomes runs on the real router.
        let two = chat::build_plan(
            &s,
            &Default::default(),
            None,
            "Two lanterns",
            None,
            vec![step("a red paper lantern", 1), step("a blue paper lantern", 1)],
            None,
        )
        .await
        .unwrap();
        let steps = chat::chain_steps(&s, &two).await.unwrap();
        let engine = crate::chains::RouterEngine {
            http: http_client(),
            base: fake.core.sidecar.base_url().unwrap(),
        };
        let mut run = crate::chains::new_run("Two lanterns", None, steps, Some("Chat Test".into()));
        crate::chains::drive(&engine, &mut run).await;
        println!("chain: {} {:?}", run.state, run.states.iter().map(|s| &s.state).collect::<Vec<_>>());
        assert_eq!(run.state, "done", "{:?}", run.states);
        assert!(run.states.iter().all(|s| s.asset_ids.len() == 1));

        router.stop().await;
    })
    .await;
}

/// Free: a library with generated media (one with lineage), an upload, a character with its router
/// reference, a snippet, a project, a chat and a template goes through `.ecru` export and import:
/// into an empty library (all present), again (nothing duplicated), and into one with a different
/// character and snippet of the same names (renamed, placeholders rewritten).
#[tokio::test(flavor = "multi_thread")]
async fn data_export_import_round_trip_through_the_real_router() {
    use crate::data_transfer::{self as dt, Ctl, ExportOptions};
    use serde_json::json;
    use std::sync::{Arc, atomic::AtomicBool};

    within(async {
        let _mock = start_mock().await;
        let tmp = tempfile::tempdir().unwrap();
        let http = http_client();
        let ctl = || Ctl {
            cancel: Arc::new(AtomicBool::new(false)),
            progress: Box::new(|_| {}),
        };
        let call = |base: String, m: reqwest::Method, path: &str, body: Option<Value>| {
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
        let req = |model: &str, input: Value, project: Option<&str>| crate::jobs::JobRequest {
            provider: "mock".into(),
            model: model.into(),
            input: input.as_object().unwrap().clone(),
            estimated_cost_usd: Some(0.002),
            project: project.map(Into::into),
            threads: vec![],
            loras: vec![],
            activity_id: None,
        };

        // Library A.
        let (a, router_a, _) = mock_core(&tmp.path().join("a")).await;
        let base_a = router_a.base_url().unwrap();
        let j1 = run_job(&http, &base_a, &req("mock/still-fast",
            json!({ "prompt": "red lantern", "aspect_ratio": "1:1" }), Some("Night Shift"))).await;
        let img = j1["assets"][0]["id"].as_str().unwrap().to_owned();
        let j2 = run_job(&http, &base_a, &req("mock/motion-loop",
            json!({ "prompt": "lantern sways", "start_image": format!("{{{{asset:{img}}}}}") }), None)).await;
        let clip = j2["assets"][0]["id"].as_str().unwrap().to_owned();
        let sample = repo_providers().join("../public/sample/img");
        let upload = import(&http, &base_a, &sample.join("city-dusk-1x1.webp")).await;
        call(base_a.clone(), reqwest::Method::POST, "/v1/review",
            Some(json!({ "asset_ids": [img], "status": "approved", "rating": 4, "notes": "keeper" }))).await;
        call(base_a.clone(), reqwest::Method::PATCH, &format!("/v1/assets/{img}"),
            Some(json!({ "tags": "hero Mara", "description": "the first one" }))).await;
        call(base_a.clone(), reqwest::Method::PUT, "/v1/snippets",
            Some(json!({ "name": "style", "text": "neon noir", "description": "Style" }))).await;
        let images = [crate::references::RefImage { asset_id: img.clone(), role: Some("face".into()) }];
        crate::references::save_reference(&a, "Mara", "character", "adult woman", &images).await.unwrap();
        let mara = crate::db::save_character(&mut a.db.lock().unwrap(), None, "Mara", "Mara", "adult woman",
            &[crate::db::CharacterImage { view: "face".into(), asset_id: img.clone() }]).unwrap();
        {
            let conn = a.db.lock().unwrap();
            conn.execute(
                "INSERT INTO templates (id, name, data, created_at, updated_at) VALUES ('t1', 'Poster', ?1, 1, 2)",
                [json!({ "steps": [{ "prompt": "{{ref:Mara.description}} in {{snippet:style}}" }] }).to_string()],
            ).unwrap();
            conn.execute("INSERT INTO chats (id, title, created_at, updated_at) VALUES ('c1', 'Chat', 1, 2)", []).unwrap();
            conn.execute(
                "INSERT INTO chat_messages (id, chat_id, seq, role, content, plan_id, plan, created_at) VALUES ('m1', 'c1', 0, 'assistant', '{}', 'p1', ?1, 1)",
                [json!({ "prompt": "{{ref:Mara}}" }).to_string()],
            ).unwrap();
            conn.execute("INSERT INTO chat_message_assets (message_id, asset_id) VALUES ('m1', ?1)", [&img]).unwrap();
        }

        let all = ExportOptions { videos: true, loras: true, chats: true };
        let est = dt::estimate(&a).await.unwrap();
        assert_eq!((est.images.count, est.videos.count, est.chats), (2, 1, 1), "{est:?}");
        let file = tmp.path().join("library.ecru");
        let out = dt::export(&a, &all, &file, &ctl()).await.unwrap();
        assert_eq!(out.counts["assets"], 3);
        assert_eq!(out.counts["jobs"], 2);
        assert!(!tmp.path().join("library.ecru.part").exists());

        // Video files carry the job too: a fresh router restores job and lineage from the clip alone.
        let probe = tmp.path().join("probe");
        let (_, router_p, _) = mock_core(&probe).await;
        let archive = dt::open_archive(&file).unwrap();
        assert_eq!(archive.manifest.format, dt::FORMAT);
        let clip_file = archive.router.assets.iter().find(|x| x.id == clip).unwrap().file.clone();
        let mut zipped = Vec::new();
        {
            let mut z = zip::ZipArchive::new(std::fs::File::open(&file).unwrap()).unwrap();
            std::io::Read::read_to_end(&mut z.by_name(&clip_file).unwrap(), &mut zipped).unwrap();
        }
        let loose = probe.join("clip.mp4");
        std::fs::write(&loose, zipped).unwrap();
        let restored = call(router_p.base_url().unwrap(), reqwest::Method::POST, "/v1/assets",
            Some(json!({ "path": loose, "prompt": "x" }))).await;
        assert_eq!(restored["job_id"], j2["id"], "{restored}");
        router_p.stop().await;

        // Empty library B: everything arrives.
        let (b, router_b, _) = mock_core(&tmp.path().join("b")).await;
        let base_b = router_b.base_url().unwrap();
        let plan = dt::analyze(&b, &file).await.unwrap();
        assert_eq!(plan.kinds["media"].new, 3, "{plan:?}");
        assert_eq!(plan.kinds["characters"].new, 1);
        assert!(plan.renames.is_empty());
        let sum = dt::apply(&b, &file, false, &ctl()).await.unwrap();
        assert!(!sum.cancelled && sum.warnings.is_empty(), "{sum:?}");
        let backup = sum.backup.clone().unwrap();
        assert!(tmp.path().join("b/backups").join(&backup).join("app.db").is_file());
        assert!(tmp.path().join("b/backups").join(&backup).join("ai-media-router.db").is_file());

        let assets = call(base_b.clone(), reqwest::Method::GET, "/v1/assets?limit=100", None).await;
        let list = assets["assets"].as_array().unwrap();
        assert_eq!(list.len(), 3);
        let first = list.iter().find(|x| x["id"] == img.as_str()).unwrap();
        assert_eq!((first["status"].as_str(), first["rating"].as_i64()), (Some("approved"), Some(4)));
        assert_eq!((first["review_notes"].as_str(), first["description"].as_str()), (Some("keeper"), Some("the first one")));
        assert_eq!(first["tags"], "hero Mara");
        assert_eq!(first["prompt"], "red lantern");
        assert!(list.iter().any(|x| x["id"] == upload.as_str()));
        let job2 = call(base_b.clone(), reqwest::Method::GET, &format!("/v1/jobs/{}", j2["id"].as_str().unwrap()), None).await;
        assert_eq!(job2["inputs"][0]["asset_id"], img.as_str(), "lineage: {job2}");
        let members = crate::organize::collection_members_at(&http, &base_b, "Night Shift").await.unwrap();
        assert_eq!(members, vec![img.clone()]);
        let refs = call(base_b.clone(), reqwest::Method::GET, "/v1/references", None).await;
        assert_eq!(refs["references"][0]["name"], "Mara");
        assert_eq!(refs["references"][0]["assets"][0]["role"], "face");
        let snippets = call(base_b.clone(), reqwest::Method::GET, "/v1/snippets", None).await;
        assert_eq!(snippets["snippets"][0]["text"], "neon noir");
        {
            let conn = b.db.lock().unwrap();
            let chars = crate::db::characters(&conn).unwrap();
            assert_eq!((chars[0].id.as_str(), chars[0].images.len()), (mara.as_str(), 1));
            let n = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
            assert_eq!(n("SELECT count(*) FROM templates WHERE id = 't1'"), 1);
            assert_eq!(n("SELECT count(*) FROM chat_messages"), 1);
            assert_eq!(n("SELECT count(*) FROM imported_jobs"), 2);
            assert_eq!(n("SELECT count(*) FROM imported_assets"), 3);
            assert_eq!(n("SELECT count(*) FROM spend"), 0, "imported costs stay out of the ledger");
        }
        // The Library shows the original cost and time.
        let items = crate::library::load_all(&b).await.unwrap();
        let it = items.iter().find(|i| i.id == img).unwrap();
        let job = it.job.as_ref().unwrap();
        assert_eq!(job["cost"].as_f64(), Some(0.002));
        assert_eq!(job["created_at"], j1["created_at"]);
        assert_eq!(it.created_at, j1["assets"][0]["created_at"].as_i64().unwrap() * 1000);

        // Again into B: nothing new, nothing duplicated.
        let plan = dt::analyze(&b, &file).await.unwrap();
        for (k, c) in &plan.kinds {
            assert_eq!((c.new, c.renamed, c.updated), (0, 0, 0), "{k}: {c:?}");
        }
        dt::apply(&b, &file, false, &ctl()).await.unwrap();
        let count = |base: String, path: &'static str, key: &'static str| {
            let f = call(base, reqwest::Method::GET, path, None);
            async move { f.await[key].as_array().unwrap().len() }
        };
        assert_eq!(count(base_b.clone(), "/v1/assets?limit=100", "assets").await, 3);
        assert_eq!(count(base_b.clone(), "/v1/references", "references").await, 1);
        assert_eq!(count(base_b.clone(), "/v1/snippets", "snippets").await, 1);
        assert_eq!(crate::db::characters(&b.db.lock().unwrap()).unwrap().len(), 1);

        // C has its own Mara and its own `style`: the imported ones are renamed.
        let (c, router_c, _) = mock_core(&tmp.path().join("c")).await;
        let base_c = router_c.base_url().unwrap();
        let own = import(&http, &base_c, &sample.join("city-neon-1x1.webp")).await;
        let images = [crate::references::RefImage { asset_id: own.clone(), role: Some("face".into()) }];
        crate::references::save_reference(&c, "Mara", "character", "someone else", &images).await.unwrap();
        crate::db::save_character(&mut c.db.lock().unwrap(), None, "Mara", "Mara", "someone else",
            &[crate::db::CharacterImage { view: "face".into(), asset_id: own.clone() }]).unwrap();
        call(base_c.clone(), reqwest::Method::PUT, "/v1/snippets",
            Some(json!({ "name": "style", "text": "pastel" }))).await;
        let plan = dt::analyze(&c, &file).await.unwrap();
        assert_eq!(plan.kinds["characters"].renamed, 1, "{plan:?}");
        let kinds: Vec<(&str, &str)> = plan.renames.iter().map(|r| (r.kind, r.to.as_str())).collect();
        assert_eq!(kinds, [("character", "Mara (2)"), ("snippet", "style_2")]);
        let sum = dt::apply(&c, &file, false, &ctl()).await.unwrap();
        assert!(!sum.cancelled);
        {
            let conn = c.db.lock().unwrap();
            let mut names: Vec<String> = crate::db::characters(&conn).unwrap().into_iter().map(|x| x.ref_name).collect();
            names.sort();
            assert_eq!(names, ["Mara", "Mara (2)"]);
            let data: String = conn.query_row("SELECT data FROM templates WHERE id = 't1'", [], |r| r.get(0)).unwrap();
            assert!(data.contains("{{ref:Mara (2).description}} in {{snippet:style_2}}"), "{data}");
            let plan: String = conn.query_row("SELECT plan FROM chat_messages WHERE id = 'm1'", [], |r| r.get(0)).unwrap();
            assert!(plan.contains("{{ref:Mara (2)}}"), "{plan}");
        }
        let snippets = call(base_c.clone(), reqwest::Method::GET, "/v1/snippets", None).await;
        let mut got: Vec<(String, String)> = snippets["snippets"].as_array().unwrap().iter()
            .map(|s| (s["name"].as_str().unwrap().into(), s["text"].as_str().unwrap().into())).collect();
        got.sort();
        assert_eq!(got, [("style".into(), "pastel".into()), ("style_2".into(), "neon noir".into())]);
        let assets = call(base_c.clone(), reqwest::Method::GET, "/v1/assets?limit=100", None).await;
        let tags = assets["assets"].as_array().unwrap().iter().find(|x| x["id"] == img.as_str()).unwrap()["tags"].clone();
        assert_eq!(tags, "hero Mara-(2)", "the renamed character's tag");
        // The renamed reference works in prompts.
        let pf = call(base_c.clone(), reqwest::Method::POST, "/v1/jobs/preflight", Some(crate::jobs::router_body(
            &req("mock/still-fast", json!({ "prompt": "{{ref:Mara (2).description}}, {{snippet:style_2}}", "aspect_ratio": "1:1" }), None),
            false,
        ))).await;
        assert_eq!(pf["input"]["prompt"], "adult woman, neon noir", "{pf}");
        // And a second run into C is quiet as well.
        let plan = dt::analyze(&c, &file).await.unwrap();
        assert!(plan.renames.is_empty(), "{plan:?}");
        assert_eq!(plan.kinds["characters"].present, 1);

        for r in [router_a, router_b, router_c] {
            r.stop().await;
        }
    })
    .await;
}
