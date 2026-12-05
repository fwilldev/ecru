//! End-to-end without cost: mock provider package → registry → router spec in the router home →
//! catalog from the mock server → job through the real router sidecar → asset in the library.
//! The job input is `providers/mock/fixtures/raw/e2e-input.json`, which the frontend test proves
//! `buildInput` produces from the translated catalog (src/catalog/packages.test.ts).

use std::{
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

use serde_json::{Value, json};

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
    let job: Value = http
        .post(format!("{base}/v1/jobs"))
        .json(&json!({
            "provider": "mock",
            "model": "mock/still-fast",
            "input": input,
            "estimated_cost_usd": 0.002,
        }))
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
    router.stop().await;
}
