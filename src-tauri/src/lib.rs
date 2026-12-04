mod db;
mod diagnostics;
mod ffmpeg;
mod keys;
mod media;
mod sidecar;

use std::{path::PathBuf, sync::Arc};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};
use tauri_plugin_updater::{Update, UpdaterExt};

struct Core {
    keys: Arc<keys::KeyStore>,
    sidecar: Arc<sidecar::Sidecar>,
    ffmpeg: ffmpeg::FfmpegStatus,
    http: reqwest::Client,
    media: media::MediaCache,
    log_dir: PathBuf,
    pending_update: tokio::sync::Mutex<Option<Update>>,
    // Held for the app's lifetime; later phases query it.
    _db: std::sync::Mutex<rusqlite::Connection>,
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
    log::info!("key {name} set; restarting router");
    core.sidecar.restart();
    Ok(())
}

#[tauri::command]
fn key_delete(core: State<Core>, name: String) -> Result<(), String> {
    core.keys.delete(&name)?;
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

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let data = app.path().app_data_dir()?;
    let log_dir = app.path().app_log_dir()?;
    std::fs::create_dir_all(&data)?;

    let db = db::open(&data.join("app.db"))?;
    let keys = Arc::new(keys::KeyStore::open(data.join("keys.json")));
    let ffmpeg = ffmpeg::detect();
    log::info!(
        "ffmpeg: {:?}, ffprobe: {:?}",
        ffmpeg.ffmpeg.as_ref().map(|t| &t.path),
        ffmpeg.ffprobe.as_ref().map(|t| &t.path)
    );

    let env_keys = keys.clone();
    let ffmpeg_env = ffmpeg.router_env();
    let cfg = sidecar::Config {
        binary: sidecar_binary()?,
        home: data.join("router"),
        log_file: log_dir.join("router.log"),
        clear_env: keys::KNOWN_KEYS.iter().map(|k| (*k).to_owned()).collect(),
        env: Box::new(move || {
            let mut env = env_keys.env().unwrap_or_else(|e| {
                log::error!("{e}");
                Vec::new()
            });
            env.extend(ffmpeg_env.clone());
            env
        }),
    };
    let sidecar = tauri::async_runtime::block_on(async { sidecar::Sidecar::start(cfg) });

    let handle = app.handle().clone();
    let mut rx = sidecar.subscribe();
    tauri::async_runtime::spawn(async move {
        while rx.changed().await.is_ok() {
            let status = rx.borrow_and_update().clone();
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

    app.manage(Core {
        keys,
        sidecar,
        ffmpeg,
        http: reqwest::Client::new(),
        media: media::MediaCache::default(),
        log_dir,
        pending_update: tokio::sync::Mutex::new(None),
        _db: std::sync::Mutex::new(db),
    });
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let log = tauri_plugin_log::Builder::new()
        .clear_targets()
        .target(Target::new(TargetKind::LogDir {
            file_name: Some("app".into()),
        }))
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
        .setup(setup)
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
            router_status,
            keys_status,
            key_set,
            key_delete,
            ffmpeg_status,
            export_diagnostics,
            app_info,
            update_check,
            update_install
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let RunEvent::Exit = event
                && let Some(core) = app.try_state::<Core>()
            {
                tauri::async_runtime::block_on(core.sidecar.stop());
            }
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
