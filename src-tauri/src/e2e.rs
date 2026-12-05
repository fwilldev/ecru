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

struct MockServer(Child);

impl Drop for MockServer {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

async fn start_mock() -> MockServer {
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../scripts/mock-provider.mjs");
    let child = Command::new("node")
        .arg(script)
        .stdout(Stdio::null())
        .spawn()
        .expect("node is needed for the mock provider");
    let server = MockServer(child);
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
            "mock/still-uncensored"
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
