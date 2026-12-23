mod activity;
mod affiliates;
mod catalog;
mod chains;
mod character_step;
mod chat;
mod claude_code;
mod comfy_ws;
mod comfyui;
mod data_transfer;
mod db;
mod design;
mod diagnostics;
#[cfg(test)]
mod e2e;
mod editor;
mod editor_step;
mod engines;
mod ffmpeg;
mod fonts;
mod fontsource;
mod intel;
mod jobs;
mod keys;
mod library;
mod llm;
mod llm_tools;
mod local_ai;
mod local_edit;
mod local_models;
mod loras;
mod mcp;
mod mcp_tools;
mod media;
mod model_notes;
mod models_dev;
mod oauth;
mod organize;
mod providers;
mod references;
mod sidecar;
mod spend;
mod svg;
mod templates;
mod tools;
mod trainer_local;
mod trainer_pod;
mod training;
mod trash;
mod tray;
mod upscale_local;
mod video_layers;

use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{Arc, RwLock},
};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};
use tauri_plugin_updater::{Update, UpdaterExt};

struct Core {
    keys: Arc<keys::KeyStore>,
    registry: RwLock<Arc<providers::Registry>>,
    /// Training engines, architectures and starter base models (engines/ next to providers/).
    engines: RwLock<Arc<engines::Engines>>,
    paths: Paths,
    catalog: catalog::Cache,
    /// No redirects: a redirect could carry a provider key to a host outside the allowlist.
    provider_http: reqwest::Client,
    sidecar: Arc<sidecar::Sidecar>,
    ffmpeg: ffmpeg::FfmpegStatus,
    http: reqwest::Client,
    media: media::Media,
    jobs: jobs::Tracker,
    library: library::Library,
    log_dir: PathBuf,
    pending_update: tokio::sync::Mutex<Option<Update>>,
    db: std::sync::Mutex<rusqlite::Connection>,
    llm: llm::LlmState,
    /// App data dir (`ECRU_DATA_DIR` in debug profiles); LoRA files live in `loras/` below it.
    data: PathBuf,
    loras: loras::Imports,
    /// ComfyUI: no redirects, short connect timeout; /object_info per package; router env (URLs).
    comfy_http: reqwest::Client,
    comfy_info: comfyui::InfoCache,
    comfy_ws: comfy_ws::Hub,
    local_env: Arc<std::sync::Mutex<comfyui::LocalEnv>>,
    activity: activity::Hub,
}

struct Paths {
    builtin: PathBuf,
    user: PathBuf,
    router_home: PathBuf,
    binary: PathBuf,
}

impl Core {
    fn registry(&self) -> Arc<providers::Registry> {
        self.registry.read().unwrap().clone()
    }

    fn engines(&self) -> Arc<engines::Engines> {
        self.engines.read().unwrap().clone()
    }

    fn package(&self, id: &str) -> Result<providers::Package, String> {
        self.registry()
            .get(id)
            .cloned()
            .ok_or_else(|| format!("unknown provider `{id}`"))
    }

    /// The first stored key of a package, for catalog requests.
    fn key_for(&self, pkg: &providers::Package) -> Result<Option<String>, String> {
        for name in pkg.key_names() {
            if let Some(v) = self.keys.get(name)? {
                return Ok(Some(v));
            }
        }
        Ok(None)
    }

    /// Prices can be per account, so a key change drops the catalogs that used the key.
    fn forget_catalogs_using(&self, key: &str) {
        for p in &self.registry().packages {
            if p.key_names().iter().any(|n| n == key) {
                self.catalog.forget(&p.id);
            }
        }
    }
}

/// Built-in packages: the repo's `providers/` in debug builds (live edits), app resources otherwise.
fn builtin_providers(app: &tauri::App) -> tauri::Result<PathBuf> {
    if cfg!(debug_assertions) {
        return Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../providers"));
    }
    Ok(app.path().resource_dir()?.join("providers"))
}

/// Bundled engines sit next to the bundled providers, the user's next to the user packages.
fn load_engines(paths: &Paths) -> engines::Engines {
    let side = |p: &std::path::Path| p.parent().map(|d| d.join("engines")).unwrap_or_default();
    let e = engines::Engines::load(&side(&paths.builtin), &side(&paths.user));
    for err in &e.errors {
        log::warn!("training engines: {err}");
    }
    e
}

fn discover(paths: &Paths) -> providers::Registry {
    let check = providers::router_spec_check(&paths.binary);
    let reg =
        providers::Registry::discover(&paths.builtin, &paths.user, cfg!(debug_assertions), &check);
    for p in &reg.packages {
        if !p.errors.is_empty() {
            log::warn!("provider package {}: {}", p.id, p.errors.join("; "));
        }
    }
    log::info!(
        "provider packages: {}",
        reg.packages
            .iter()
            .map(|p| p.id.as_str())
            .collect::<Vec<_>>()
            .join(", ")
    );
    reg
}

/// The first view is ready: show the main window, close the startup window.
#[tauri::command]
fn app_ready(app: AppHandle) {
    tray::app_ready(&app);
}

/// Frontend errors (render crashes, uncaught exceptions) go to app.log, so a bug report can include them.
#[tauri::command]
fn frontend_error(kind: String, message: String, stack: Option<String>) {
    let stack: String = stack.unwrap_or_default().chars().take(8000).collect();
    let message: String = message.chars().take(2000).collect();
    log::error!("frontend {kind}: {message}\n{stack}");
}

#[tauri::command]
fn providers_list(core: State<Core>) -> Result<Vec<providers::ProviderInfo>, String> {
    let stored: Vec<String> = core.keys.env()?.into_iter().map(|(k, _)| k).collect();
    Ok(core
        .registry()
        .packages
        .iter()
        .map(|p| p.info(&stored))
        .collect())
}

/// Re-reads all packages (the Refresh button); restarts the router when its specs or key names changed.
#[tauri::command]
async fn providers_rescan(app: AppHandle) -> Result<Vec<providers::ProviderInfo>, String> {
    rescan(&app).await?;
    providers_list(app.state::<Core>())
}

/// Rereads the packages; restarts the router when specs, key names or local URLs changed.
pub(crate) async fn rescan(app: &AppHandle) -> Result<(), String> {
    let core = app.state::<Core>();
    let paths = Paths {
        builtin: core.paths.builtin.clone(),
        user: core.paths.user.clone(),
        router_home: core.paths.router_home.clone(),
        binary: core.paths.binary.clone(),
    };
    let reg = tauri::async_runtime::spawn_blocking(move || discover(&paths))
        .await
        .map_err(|e| e.to_string())?;
    let synced = reg
        .sync_router_specs(&core.paths.router_home)
        .map_err(|e| format!("cannot write router specs: {e}"))?;
    let names = reg.key_names();
    let renamed = names != core.keys.names();
    core.keys.set_names(names);
    *core.registry.write().unwrap() = Arc::new(reg);
    *core.engines.write().unwrap() = Arc::new(load_engines(&core.paths));
    if synced || renamed {
        log::info!("provider packages changed; restarting router");
        core.sidecar.restart();
    }
    comfyui::apply_env(&core)?;
    Ok(())
}

/// Catalogs of all packages (or one), from the 24 h cache unless `force`.
#[tauri::command]
async fn catalog_list(
    app: AppHandle,
    provider: Option<String>,
    force: bool,
) -> Result<Vec<catalog::CatalogState>, String> {
    let core = app.state::<Core>();
    let reg = core.registry();
    let mut out = Vec::new();
    // ponytail: one provider after the other; join the loads once there are many packages.
    for pkg in reg
        .packages
        .iter()
        .filter(|p| provider.as_ref().is_none_or(|id| *id == p.id))
    {
        if pkg.catalog_kind == providers::CatalogKind::Workflows {
            let state = comfyui::catalog(&core, pkg, force).await;
            if let Some(e) = &state.error {
                log::info!("catalog {}: {e}", state.provider);
            }
            out.push(state);
            continue;
        }
        let key = core.key_for(pkg)?;
        let state = catalog::load(
            &core.provider_http,
            &core.catalog,
            pkg,
            key.as_deref(),
            force,
        )
        .await;
        if let Some(e) = &state.error {
            log::warn!("catalog {}: {e}", state.provider);
        }
        out.push(state);
    }
    Ok(out)
}

/// One model's lazy details (catalog.yaml source `detail`), cached with the catalog; `None` when
/// the model has none pending.
#[tauri::command]
async fn catalog_detail(
    app: AppHandle,
    provider: String,
    model: String,
) -> Result<Option<catalog::Entry>, String> {
    let core = app.state::<Core>();
    let pkg = core.package(&provider)?;
    let key = core.key_for(&pkg)?;
    catalog::detail(
        &core.provider_http,
        &core.catalog,
        &pkg,
        key.as_deref(),
        &model,
    )
    .await
    .map_err(|e| keys::redact(&e))
}

/// Stores what a bundled `catalog.ts` loaded, so script catalogs share the cache.
#[tauri::command]
fn catalog_store(
    core: State<Core>,
    provider: String,
    entries: Vec<catalog::Entry>,
) -> Result<(), String> {
    let pkg = core.package(&provider)?;
    if pkg.catalog_kind != providers::CatalogKind::Script {
        return Err(format!("{provider} has no catalog.ts"));
    }
    core.catalog.write(&provider, &entries).map(|_| ())
}

#[derive(Serialize)]
struct FetchResponse {
    status: u16,
    body: String,
}

/// HTTP for bundled catalog loaders and quotes: allowlisted hosts only, key attached here.
#[tauri::command]
async fn provider_fetch(
    app: AppHandle,
    provider: String,
    url: String,
    method: Option<String>,
    body: Option<serde_json::Value>,
) -> Result<FetchResponse, String> {
    let core = app.state::<Core>();
    let pkg = core.package(&provider)?;
    let method = method.as_deref().unwrap_or("GET");
    if method != "GET" && !catalog::is_quote_url(&pkg, &url) {
        return Err(format!(
            "{provider}: only the catalog's quote URL takes {method}"
        ));
    }
    let key = core.key_for(&pkg)?;
    let (status, body) = catalog::fetch(
        &core.provider_http,
        &pkg,
        key.as_deref(),
        method,
        &url,
        body.as_ref(),
    )
    .await?;
    Ok(FetchResponse { status, body })
}

/// The account balance in USD (provider.yaml `balance`); `None` without a balance request or key.
#[tauri::command]
async fn provider_balance(app: AppHandle, provider: String) -> Result<Option<f64>, String> {
    let core = app.state::<Core>();
    let pkg = core.package(&provider)?;
    let key = core.key_for(&pkg)?;
    catalog::balance(&core.provider_http, &pkg, key.as_deref())
        .await
        .map_err(|e| keys::redact(&e))
}

/// Onboarding's free key check (balance or provider.yaml `key_check`); errors are redacted.
#[tauri::command]
async fn provider_key_check(
    app: AppHandle,
    provider: String,
) -> Result<catalog::KeyCheckResult, String> {
    let core = app.state::<Core>();
    let pkg = core.package(&provider)?;
    let key = core.key_for(&pkg)?;
    Ok(
        match catalog::key_check(&core.provider_http, &pkg, key.as_deref()).await {
            catalog::KeyCheckResult::Invalid { error } => catalog::KeyCheckResult::Invalid {
                error: keys::redact(&error),
            },
            r => r,
        },
    )
}

/// Opens a package's sign-up, docs or terms link; the URL comes from provider.yaml, never the frontend.
#[tauri::command]
fn provider_open(app: AppHandle, provider: String, link: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let core = app.state::<Core>();
    let pkg = core.package(&provider)?;
    let m = pkg.manifest.as_ref().ok_or("invalid package")?;
    let url = match link.as_str() {
        "signup" => m
            .signup
            .as_ref()
            .map(|s| affiliates::resolve(&provider, s).url),
        "docs" => Some(m.docs.clone()),
        "terms" => m.terms.clone(),
        _ => None,
    }
    .ok_or_else(|| format!("{provider} has no {link} link"))?;
    // Smoke runs check the resolved link instead of opening a browser.
    if smoke_mode().is_some() {
        log::info!("smoke open {link} {url}");
        return Ok(());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

#[derive(Serialize)]
struct DevStress {
    assets: u32,
    secs: u32,
}

/// Debug builds: `ECRU_STRESS=<assets>` (and `ECRU_STRESS_SECS`) start the timeline stress run.
#[tauri::command]
fn dev_stress() -> Option<DevStress> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let num = |k: &str| std::env::var(k).ok().and_then(|v| v.parse().ok());
    Some(DevStress {
        assets: num("ECRU_STRESS")?,
        secs: num("ECRU_STRESS_SECS").unwrap_or(300),
    })
}

/// Debug builds: `ECRU_SMOKE=1` runs the live smoke test against the mock provider.
#[tauri::command]
fn dev_smoke() -> bool {
    smoke_mode().is_some_and(|m| m != "onboarding")
}

/// Debug builds: `ECRU_SMOKE=onboarding` runs the first-run onboarding smoke (scripts/smoke-onboarding.sh).
#[tauri::command]
fn dev_smoke_onboarding() -> bool {
    smoke_mode().is_some_and(|m| m == "onboarding")
}

fn smoke_mode() -> Option<String> {
    cfg!(debug_assertions)
        .then(|| std::env::var("ECRU_SMOKE").ok())
        .flatten()
}

#[tauri::command]
fn dev_log(line: String) {
    if cfg!(debug_assertions) {
        log::info!("{line}");
    }
}

/// "Open providers folder": the user packages folder in the OS file manager, created when missing.
#[tauri::command]
fn providers_folder_open(app: AppHandle) -> Result<String, String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = app.state::<Core>().paths.user.clone();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}

/// Links in Settings, Help and the top bar; fixed URLs so the frontend never passes one to the opener.
#[tauri::command]
fn about_open(app: AppHandle, link: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let url = match link.as_str() {
        "repo" => "https://github.com/fwilldev/ecru",
        "website" => "https://willsoftwaresolutions.de",
        "issues" => "https://github.com/fwilldev/ecru/issues",
        "kofi" => "https://ko-fi.com/fwilldev",
        _ => return Err(format!("unknown link {link}")),
    };
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn settings_get(core: State<Core>) -> Result<BTreeMap<String, String>, String> {
    db::settings(&core.db.lock().unwrap()).map_err(|e| e.to_string())
}

#[tauri::command]
fn model_favorites(core: State<Core>) -> Result<Vec<db::Favorite>, String> {
    db::favorites(&core.db.lock().unwrap()).map_err(|e| e.to_string())
}

#[tauri::command]
fn model_favorite_set(
    core: State<Core>,
    kind: String,
    key: String,
    on: bool,
) -> Result<(), String> {
    db::set_favorite(&core.db.lock().unwrap(), &kind, &key, on)
}

#[tauri::command]
fn setting_set(core: State<Core>, key: String, value: String) -> Result<(), String> {
    db::set_setting(&core.db.lock().unwrap(), &key, &value).map_err(|e| e.to_string())
}

#[tauri::command]
fn router_status(core: State<Core>) -> sidecar::RouterStatus {
    core.sidecar.status()
}

#[tauri::command]
fn keys_status(core: State<Core>) -> Result<keys::KeysStatus, String> {
    core.keys.status()
}

#[tauri::command]
fn key_set(core: State<Core>, name: String, value: String) -> Result<(), String> {
    core.keys.set(&name, &value)?;
    core.forget_catalogs_using(&name);
    log::info!("key {name} set; restarting router");
    core.sidecar.restart();
    Ok(())
}

#[tauri::command]
fn key_delete(core: State<Core>, name: String) -> Result<(), String> {
    core.keys.delete(&name)?;
    core.forget_catalogs_using(&name);
    log::info!("key {name} deleted; restarting router");
    core.sidecar.restart();
    Ok(())
}

#[tauri::command]
fn ffmpeg_status(core: State<Core>) -> ffmpeg::FfmpegStatus {
    core.ffmpeg.clone()
}

/// Writes the ZIP to the Downloads folder and returns its path.
#[tauri::command]
async fn export_diagnostics(app: AppHandle) -> Result<String, String> {
    let core = app.state::<Core>();
    let doctor = match core.sidecar.base_url() {
        Some(base) => match core.http.get(format!("{base}/v1/doctor")).send().await {
            Ok(r) => r
                .text()
                .await
                .unwrap_or_else(|e| format!("doctor body unreadable: {e}")),
            Err(e) => format!("doctor request failed: {e}"),
        },
        None => format!("router not healthy: {:?}", core.sidecar.status()),
    };
    let versions = serde_json::json!({
        "ecru": app.package_info().version.to_string(),
        "tauri": tauri::VERSION,
        "router": core.sidecar.status().version,
        "ffmpeg": core.ffmpeg,
    });
    let secrets: Vec<String> = core.keys.env()?.into_iter().map(|(_, v)| v).collect();
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().app_data_dir())
        .map_err(|e| e.to_string())?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or_default();
    let out = dir.join(format!("ecru-diagnostics-{stamp}.zip"));
    diagnostics::write_zip(
        &out,
        &diagnostics::Inputs {
            log_dir: &core.log_dir,
            doctor,
            versions,
            secrets: &secrets,
        },
    )
    .map_err(|e| format!("cannot write {}: {e}", out.display()))?;
    log::info!("diagnostics exported to {}", out.display());
    Ok(out.to_string_lossy().into_owned())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    version: String,
    commit: &'static str,
    channel: &'static str,
}

/// `ECRU_COMMIT` and `ECRU_CHANNEL` are set by `scripts/release-dev` (or CI) at build time;
/// the update endpoint comes from the channel's config overlay, so local builds have none.
#[tauri::command]
fn app_info(app: AppHandle) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        commit: option_env!("ECRU_COMMIT").unwrap_or("unknown"),
        channel: option_env!("ECRU_CHANNEL").unwrap_or("local"),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateInfo {
    version: String,
    notes: Option<String>,
    date: Option<String>,
}

#[tauri::command]
async fn update_check(app: AppHandle) -> Result<Option<UpdateInfo>, String> {
    let result = app
        .updater_builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string());
    let update = match result {
        Ok(u) => u,
        Err(e) => {
            log::warn!("update check failed: {e}");
            return Err(e);
        }
    };
    let info = update.as_ref().map(|u| UpdateInfo {
        version: u.version.clone(),
        notes: u.body.clone(),
        date: u.date.map(|d| d.to_string()),
    });
    match &info {
        Some(i) => log::info!("update available: {}", i.version),
        None => log::info!("update check: up to date"),
    }
    *app.state::<Core>().pending_update.lock().await = update;
    Ok(info)
}

/// Downloads (signature-verified by the plugin), installs and relaunches.
#[tauri::command]
async fn update_install(app: AppHandle) -> Result<(), String> {
    let core = app.state::<Core>();
    let update = core
        .pending_update
        .lock()
        .await
        .take()
        .ok_or("no update pending; check for updates first")?;
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    log::info!("update {} downloaded; installing", update.version);
    // The NSIS installer exits this process right away and must be able to replace the sidecar.
    if cfg!(windows) {
        core.sidecar.stop().await;
    }
    update.install(bytes).map_err(|e| {
        log::error!("update install failed: {e}");
        e.to_string()
    })?;
    app.restart();
}

/// The bundled sidecar sits next to the main executable (Tauri strips the target triple).
/// `tauri dev` does not copy it there, so debug builds fall back to the fetched binary.
fn sidecar_binary() -> std::io::Result<PathBuf> {
    let exe = std::env::current_exe()?;
    let bundled = exe.with_file_name(format!("ai-media-router{}", std::env::consts::EXE_SUFFIX));
    if cfg!(debug_assertions) && !bundled.exists() {
        return Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(format!(
            "binaries/ai-media-router-{}{}",
            env!("TARGET_TRIPLE"),
            std::env::consts::EXE_SUFFIX
        )));
    }
    Ok(bundled)
}

/// Debug builds only: `ECRU_DATA_DIR` gives a separate profile (app.db, router home, file key store), so
/// a development or stress run never touches the installed app's data or the OS keychain.
fn data_dirs(app: &tauri::App) -> tauri::Result<(PathBuf, PathBuf)> {
    if cfg!(debug_assertions)
        && let Some(dir) = std::env::var_os("ECRU_DATA_DIR")
    {
        let dir = PathBuf::from(dir);
        std::fs::create_dir_all(&dir)?;
        let keys = dir.join("keys.json");
        if !keys.exists() {
            std::fs::write(&keys, "{}")?;
        }
        return Ok((dir.clone(), dir.join("logs")));
    }
    Ok((app.path().app_data_dir()?, app.path().app_log_dir()?))
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let (data, log_dir) = data_dirs(app)?;
    std::fs::create_dir_all(&data)?;
    data_transfer::restore_pending(&data);

    let db = db::open(&data.join("app.db"))?;
    if !db::settings(&db)?.contains_key(comfyui::CLIENT_ID_KEY) {
        db::set_setting(
            &db,
            comfyui::CLIENT_ID_KEY,
            &format!("ecru-{}", uuid::Uuid::new_v4().simple()),
        )?;
    }
    if let Err(e) = templates::seed(&db) {
        log::error!("starter templates: {e}");
    }
    let keys = Arc::new(keys::KeyStore::open(data.join("keys.json")));
    let paths = Paths {
        builtin: builtin_providers(app)?,
        user: data.join("providers"),
        router_home: data.join("router"),
        binary: sidecar_binary()?,
    };
    std::fs::create_dir_all(&paths.user)?;
    let registry = discover(&paths);
    keys.set_names(registry.key_names());
    if let Err(e) = registry.sync_router_specs(&paths.router_home) {
        log::error!("cannot write router specs: {e}");
    }
    let ffmpeg = ffmpeg::detect();
    log::info!(
        "ffmpeg: {:?}, ffprobe: {:?}",
        ffmpeg.ffmpeg.as_ref().map(|t| &t.path),
        ffmpeg.ffprobe.as_ref().map(|t| &t.path)
    );

    let env_keys = keys.clone();
    let names_keys = keys.clone();
    let ffmpeg_env = ffmpeg.router_env();
    let local_env = Arc::new(std::sync::Mutex::new(comfyui::router_env(
        &registry,
        &db::settings(&db)?,
    )));
    let (env_local, names_local) = (local_env.clone(), local_env.clone());
    let cfg = sidecar::Config {
        binary: paths.binary.clone(),
        home: paths.router_home.clone(),
        log_file: log_dir.join("router.log"),
        clear_env: Box::new(move || {
            let mut names = names_keys.names();
            names.extend(names_local.lock().unwrap().names.clone());
            names
        }),
        env: Box::new(move || {
            let mut env = env_keys.env().unwrap_or_else(|e| {
                log::error!("{e}");
                Vec::new()
            });
            env.extend(ffmpeg_env.clone());
            env.extend(env_local.lock().unwrap().vars.clone());
            env
        }),
    };
    let sidecar = tauri::async_runtime::block_on(async { sidecar::Sidecar::start(cfg) });

    let handle = app.handle().clone();
    let mut rx = sidecar.subscribe();
    tauri::async_runtime::spawn(async move {
        let mut resumed = false;
        while rx.changed().await.is_ok() {
            let status = rx.borrow_and_update().clone();
            if !resumed && status.state == sidecar::State::Healthy {
                resumed = true;
                tauri::async_runtime::spawn(jobs::resume(handle.clone()));
                training::resume(handle.clone());
                tauri::async_runtime::spawn(spend::backfill_once(handle.clone()));
                tauri::async_runtime::spawn(references::tag_backfill_once(handle.clone()));
            }
            let _ = handle.emit("router-status", status);
        }
    });

    #[cfg(unix)]
    {
        // SIGTERM/SIGINT/SIGHUP go through the normal exit path, which stops the router.
        use tokio::signal::unix::{SignalKind, signal};
        let handle = app.handle().clone();
        tauri::async_runtime::spawn(async move {
            let (Ok(mut term), Ok(mut int), Ok(mut hup)) = (
                signal(SignalKind::terminate()),
                signal(SignalKind::interrupt()),
                signal(SignalKind::hangup()),
            ) else {
                return;
            };
            tokio::select! { _ = term.recv() => {}, _ = int.recv() => {}, _ = hup.recv() => {} }
            handle.exit(0);
        });
    }

    app.on_menu_event(|app, event| {
        if event.id().as_ref() == SETTINGS_MENU_ID {
            let _ = app.emit("open-settings", ());
        }
    });

    app.manage(Core {
        keys,
        registry: RwLock::new(Arc::new(registry)),
        engines: RwLock::new(Arc::new(load_engines(&paths))),
        paths,
        catalog: catalog::Cache::new(data.join("catalog")),
        provider_http: reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()?,
        sidecar,
        ffmpeg,
        http: reqwest::Client::new(),
        media: media::Media::new(&data.join("router")),
        jobs: jobs::Tracker::default(),
        library: library::Library::default(),
        log_dir,
        pending_update: tokio::sync::Mutex::new(None),
        db: std::sync::Mutex::new(db),
        llm: llm::LlmState::new(),
        data: data.clone(),
        loras: loras::Imports::default(),
        comfy_http: comfyui::client(),
        comfy_info: comfyui::InfoCache::default(),
        comfy_ws: comfy_ws::Hub::default(),
        local_env,
        activity: activity::Hub::new(Some(app.handle().clone())),
    });
    let handle = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        loop {
            activity::prune_now(&handle.state::<Core>());
            tokio::time::sleep(activity::PRUNE_EVERY).await;
        }
    });
    let handle = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        let _ = mcp::apply(&handle).await;
    });
    let handle = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(tray::SPLASH_MAX).await;
        if handle.get_webview_window("splash").is_some() {
            log::warn!(
                "startup window still open after {:?}; showing the app",
                tray::SPLASH_MAX
            );
            tray::app_ready(&handle);
        }
    });
    Ok(())
}

const SETTINGS_MENU_ID: &str = "settings";

/// macOS: "Ecru › Settings… ⌘," in the standard app menu, labelled by the UI. Other platforms have no
/// menu bar (custom title bar); Ctrl+, is handled in the UI there.
#[tauri::command]
fn app_menu(app: AppHandle, settings: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem};
        let e = |e: tauri::Error| e.to_string();
        let menu = Menu::default(&app).map_err(e)?;
        if let Some(MenuItemKind::Submenu(first)) = menu.items().map_err(e)?.into_iter().next() {
            let item =
                MenuItem::with_id(&app, SETTINGS_MENU_ID, settings, true, Some("CmdOrCtrl+,"))
                    .map_err(e)?;
            // After "About Ecru", as in other Mac apps.
            first
                .insert_items(
                    &[&PredefinedMenuItem::separator(&app).map_err(e)?, &item],
                    1,
                )
                .map_err(e)?;
        }
        app.set_menu(menu).map_err(e)?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, settings);
    Ok(())
}

/// `ecru mcp-stdio`: the stdio bridge to the running app's MCP server (Claude Desktop starts it).
pub fn mcp_stdio() -> i32 {
    mcp::stdio_main()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // An isolated debug profile (ECRU_DATA_DIR) also keeps its own log.
    let log_target = match std::env::var_os("ECRU_DATA_DIR").filter(|_| cfg!(debug_assertions)) {
        Some(dir) => TargetKind::Folder {
            path: PathBuf::from(dir).join("logs"),
            file_name: Some("app".into()),
        },
        None => TargetKind::LogDir {
            file_name: Some("app".into()),
        },
    };
    let log = tauri_plugin_log::Builder::new()
        .clear_targets()
        .target(Target::new(log_target))
        .target(Target::new(TargetKind::Stderr))
        .level(log::LevelFilter::Info)
        .max_file_size(5 * 1024 * 1024)
        .rotation_strategy(RotationStrategy::KeepSome(3))
        .format(|out, message, record| {
            out.finish(format_args!(
                "{} [{}] {}: {}",
                TimezoneStrategy::UseUtc.get_now(),
                record.level(),
                record.target(),
                keys::redact(&message.to_string())
            ))
        })
        .build();

    tauri::Builder::default()
        .plugin(log)
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .manage(tray::TrayState::default())
        .manage(mcp::Mcp::default())
        .manage(chat::ChatState::default())
        .setup(setup)
        .on_window_event(tray::on_window_event)
        .register_asynchronous_uri_scheme_protocol("media", |ctx, req, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                let core = app.state::<Core>();
                let res =
                    media::handle(req, core.sidecar.base_url(), &core.http, &core.media).await;
                responder.respond(res);
            });
        })
        .invoke_handler(tauri::generate_handler![
            app_ready,
            frontend_error,
            router_status,
            keys_status,
            key_set,
            key_delete,
            ffmpeg_status,
            export_diagnostics,
            app_info,
            update_check,
            update_install,
            providers_list,
            providers_rescan,
            catalog_list,
            catalog_detail,
            catalog_store,
            provider_fetch,
            provider_balance,
            provider_key_check,
            provider_open,
            settings_get,
            intel::model_intel,
            intel::intel_source_open,
            model_notes::model_notes,
            model_notes::model_notes_check,
            setting_set,
            model_favorites,
            model_favorite_set,
            providers_folder_open,
            about_open,
            dev_stress,
            dev_smoke,
            dev_smoke_onboarding,
            dev_log,
            activity::activity_list,
            activity::activity_get,
            activity::activity_begin,
            activity::activity_step,
            activity::activity_finish,
            activity::activity_dismiss,
            activity::activity_delete,
            activity::activity_clear,
            jobs::job_preflight,
            jobs::quote_input,
            jobs::job_submit,
            jobs::job_cancel,
            jobs::job_retry,
            jobs::jobs_running,
            jobs::budgets_get,
            spend::spend_entries,
            jobs::budget_set,
            library::library_page,
            trash::assets_trash,
            trash::trash_list,
            trash::trash_restore,
            trash::trash_purge,
            app_menu,
            library::jobs_dismiss,
            library::assets_rate,
            library::asset_reveal,
            library::asset_import,
            editor::asset_edit_save,
            video_layers::video_layers_save,
            fonts::fonts_list,
            fonts::font_import,
            fonts::font_remove,
            fonts::font_bytes,
            fontsource::font_search,
            fontsource::font_install,
            fontsource::font_sample,
            design::design_get,
            templates::templates_list,
            templates::template_save,
            templates::template_delete,
            templates::template_duplicate,
            templates::template_expand,
            templates::template_export,
            templates::template_import,
            templates::brands_list,
            templates::brand_save,
            templates::brand_delete,
            templates::brand_duplicate,
            templates::brand_export,
            templates::brand_import,
            chat::template_plan_cmd,
            chat::template_run,
            library::projects_list,
            library::project_create,
            organize::asset_update,
            organize::assets_tag,
            organize::assets_review,
            organize::collection_assets,
            organize::collection_rename,
            organize::collection_delete,
            organize::assets_search,
            mcp_tools::library_search,
            organize::assets_similar,
            organize::assets_export_zip,
            tools::media_tool,
            upscale_local::local_upscale,
            upscale_local::local_upscale_available,
            svg::svg_check,
            svg::svg_open,
            svg::svg_apply,
            svg::svg_apply_answer,
            svg::svg_outline,
            svg::svg_hit,
            svg::svg_save,
            svg::svg_vectorize,
            svg::svg_export,
            chains::chains_list,
            chains::chain_save,
            chains::chain_delete,
            chains::chain_runs,
            chains::chain_start,
            chains::chain_cancel,
            chains::chain_resume,
            chains::chain_run_delete,
            tray::tray_labels,
            llm::llm_providers,
            oauth::oauth_status,
            oauth::oauth_sign_in,
            oauth::oauth_cancel,
            oauth::oauth_sign_out,
            oauth::oauth_manage_open,
            claude_code::claude_code_status,
            llm::llm_models,
            llm::llm_chat,
            llm::llm_cancel,
            llm::llm_endpoint_add,
            llm::llm_endpoint_delete,
            llm::llm_vision_set,
            llm::llm_tasks_get,
            llm::llm_task_set,
            llm::prompt_overrides_get,
            llm::prompt_override_set,
            references::snippets_list,
            references::snippet_save,
            references::snippet_delete,
            references::references_list,
            references::reference_save,
            references::reference_delete,
            references::characters_list,
            references::character_save,
            references::character_delete,
            loras::loras_list,
            loras::lora_drafts_list,
            loras::lora_draft_save,
            loras::lora_draft_delete,
            editor::editor_docs_list,
            editor::editor_doc_get,
            editor::editor_doc_put,
            editor::editor_doc_saved,
            editor::editor_doc_copy,
            editor::editor_doc_delete,
            editor::editor_blob_put,
            editor::editor_blob_get,
            editor::editor_export_file,
            local_models::local_models_list,
            local_models::local_models_dir,
            local_models::local_model_download,
            local_models::local_model_cancel,
            local_models::local_model_delete,
            local_ai::local_matte,
            local_ai::local_parts,
            local_ai::local_depth,
            local_ai::local_sam_embed,
            local_ai::local_sam_has,
            local_ai::local_sam_decode,
            local_ai::local_inpaint,
            loras::lora_add_url,
            loras::lora_add_private,
            loras::lora_add_ref,
            loras::lora_import_begin,
            loras::lora_import_chunk,
            loras::lora_import_finish,
            loras::lora_import_cancel,
            loras::lora_update,
            loras::lora_delete,
            loras::lora_reveal,
            loras::lora_usage,
            training::trainers_list,
            training::trainings_list,
            training::training_start,
            training::training_files,
            training::training_use_checkpoint,
            training::training_cancel,
            training::dataset_export,
            training::dataset_zip_import,
            training::pod_offers,
            training::pod_orphans,
            training::pod_terminate,
            comfyui::local_list,
            comfyui::local_set,
            comfyui::local_test,
            comfyui::local_lora_folders,
            comfyui::local_check,
            comfyui::local_vram_detect,
            comfyui::workflow_save,
            comfyui::model_page_open,
            engines::engines_list,
            engines::base_models_list,
            engines::base_model_detect,
            engines::base_model_save,
            engines::base_model_delete,
            mcp::mcp_status,
            mcp::mcp_configure,
            mcp::mcp_token,
            mcp::mcp_client_config,
            mcp::mcp_bridge_reply,
            chat::chats_list,
            chat::chat_search,
            chat::chat_get,
            chat::chat_create,
            chat::chat_rename,
            chat::chat_title_apply,
            chat::chat_delete,
            chat::chat_set_llm,
            chat::chat_send,
            chat::chat_cancel,
            chat::chat_plan_estimate,
            chat::chat_plan_run,
            chat::chat_plan_cancel,
            chat::chat_asset_origin,
            chat::chat_link_assets,
            data_transfer::data_export_estimate,
            data_transfer::data_export,
            data_transfer::data_export_reveal,
            data_transfer::data_transfer_cancel,
            data_transfer::data_import_begin,
            data_transfer::data_import_chunk,
            data_transfer::data_import_finish,
            data_transfer::data_import_discard,
            data_transfer::data_import_analyze,
            data_transfer::data_import_apply,
            data_transfer::data_backups_list,
            data_transfer::data_backup_restore,
            data_transfer::data_backup_delete
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| match event {
            RunEvent::Exit => {
                if let Some(core) = app.try_state::<Core>() {
                    tauri::async_runtime::block_on(core.sidecar.stop());
                }
            }
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => tray::show_main(app),
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    const LOCK: &str = include_str!("../../scripts/router.lock.json");

    #[test]
    fn router_lock_pins_all_shipped_targets() {
        let lock: serde_json::Value = serde_json::from_str(LOCK).unwrap();
        for target in [
            "aarch64-apple-darwin",
            "x86_64-apple-darwin",
            "x86_64-unknown-linux-gnu",
            "x86_64-pc-windows-msvc",
        ] {
            let sha = lock["targets"][target]["sha256"].as_str().unwrap_or("");
            assert_eq!(sha.len(), 64, "missing or malformed sha256 for {target}");
            assert!(sha.chars().all(|c| c.is_ascii_hexdigit()));
        }
    }
}
