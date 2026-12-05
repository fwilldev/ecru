//! Supervises the pinned ai-media-router: spawn on a free loopback port, health-check via
//! `/v1/doctor`, restart with backoff on crash, and stop it with the app.

use std::{
    fs::OpenOptions,
    path::PathBuf,
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use serde::Serialize;
use tokio::{
    process::{Child, Command},
    sync::{mpsc, watch},
    task::JoinHandle,
};

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const HEALTH_TIMEOUT: Duration = Duration::from_secs(30);
const STOP_GRACE: Duration = Duration::from_secs(5);
/// A run this long resets the crash counter.
const STABLE_AFTER: Duration = Duration::from_secs(60);
const MAX_CRASHES: u32 = 5;
const LOG_ROTATE_BYTES: u64 = 5 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Starting,
    Healthy,
    Restarting,
    Failed,
    Stopped,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RouterStatus {
    pub state: State,
    pub port: Option<u16>,
    pub version: Option<String>,
    pub error: Option<String>,
    /// Where the router home was backed up before this router version first ran.
    pub backup: Option<String>,
}

pub type EnvFn = Box<dyn Fn() -> Vec<(String, String)> + Send + Sync>;

pub struct Config {
    pub binary: PathBuf,
    pub home: PathBuf,
    pub log_file: PathBuf,
    /// Env vars stripped before spawn, so a shell-profile key cannot override the key store.
    /// Evaluated on every (re)start: the names come from the provider packages.
    pub clear_env: Box<dyn Fn() -> Vec<String> + Send + Sync>,
    /// Evaluated on every (re)start, so key changes apply after `restart()`.
    pub env: EnvFn,
}

enum Ctl {
    Restart,
    Shutdown,
}

pub struct Sidecar {
    status: watch::Receiver<RouterStatus>,
    ctl: mpsc::UnboundedSender<Ctl>,
    task: Mutex<Option<JoinHandle<()>>>,
}

impl Sidecar {
    /// Must be called inside a tokio runtime.
    pub fn start(cfg: Config) -> Arc<Self> {
        let (status_tx, status) = watch::channel(RouterStatus {
            state: State::Starting,
            port: None,
            version: None,
            error: None,
            backup: None,
        });
        let (ctl, ctl_rx) = mpsc::unbounded_channel();
        let task = tokio::spawn(supervise(cfg, status_tx, ctl_rx));
        Arc::new(Self {
            status,
            ctl,
            task: Mutex::new(Some(task)),
        })
    }

    pub fn status(&self) -> RouterStatus {
        self.status.borrow().clone()
    }

    pub fn subscribe(&self) -> watch::Receiver<RouterStatus> {
        self.status.clone()
    }

    /// Base URL while healthy.
    pub fn base_url(&self) -> Option<String> {
        let s = self.status.borrow();
        (s.state == State::Healthy)
            .then_some(s.port)
            .flatten()
            .map(|p| format!("http://127.0.0.1:{p}"))
    }

    pub fn restart(&self) {
        let _ = self.ctl.send(Ctl::Restart);
    }

    /// Stops the router and waits until it has exited.
    pub async fn stop(&self) {
        let _ = self.ctl.send(Ctl::Shutdown);
        let task = self.task.lock().unwrap().take();
        if let Some(task) = task {
            let _ = task.await;
        }
    }
}

async fn supervise(
    cfg: Config,
    status: watch::Sender<RouterStatus>,
    mut ctl: mpsc::UnboundedReceiver<Ctl>,
) {
    let version = read_version(&cfg.binary).await;
    kill_stale(&cfg.home).await;
    let backup = match backup_on_version_change(&cfg.home, version.as_deref()) {
        Ok(b) => b.map(|p| p.to_string_lossy().into_owned()),
        Err(e) => {
            let error = format!(
                "router version changed but backing up {} failed: {e}; not starting it",
                cfg.home.display()
            );
            log::error!("{error}");
            status.send_replace(RouterStatus {
                state: State::Failed,
                port: None,
                version,
                error: Some(error),
                backup: None,
            });
            return;
        }
    };
    let set = |state, port, error: Option<String>| {
        if let Some(e) = &error {
            log::warn!("router {state:?}: {e}");
        } else {
            log::info!("router {state:?} (port {port:?})");
        }
        status.send_replace(RouterStatus {
            state,
            port,
            version: version.clone(),
            error,
            backup: backup.clone(),
        });
    };
    let mut crashes = 0u32;

    loop {
        set(State::Starting, None, None);
        let spawned = free_port().and_then(|port| Ok((port, spawn(&cfg, port)?)));
        let (port, mut child) = match spawned {
            Ok(x) => x,
            Err(e) => {
                set(
                    State::Failed,
                    None,
                    Some(format!("cannot start {}: {e}", cfg.binary.display())),
                );
                match ctl.recv().await {
                    Some(Ctl::Restart) => continue,
                    _ => return set(State::Stopped, None, None),
                }
            }
        };

        let started = Instant::now();
        let outcome = tokio::select! {
            healthy = wait_healthy(port) => {
                if healthy {
                    set(State::Healthy, Some(port), None);
                    tokio::select! {
                        _ = child.wait() => None,
                        c = ctl.recv() => Some(c.unwrap_or(Ctl::Shutdown)),
                    }
                } else {
                    None
                }
            }
            _ = child.wait() => None,
            c = ctl.recv() => Some(c.unwrap_or(Ctl::Shutdown)),
        };

        stop_child(&mut child).await;
        let _ = std::fs::remove_file(pid_file(&cfg.home));
        match outcome {
            Some(Ctl::Shutdown) => return set(State::Stopped, None, None),
            Some(Ctl::Restart) => {
                crashes = 0;
                continue;
            }
            None => {}
        }

        if started.elapsed() > STABLE_AFTER {
            crashes = 0;
        }
        crashes += 1;
        let exit = child.try_wait().ok().flatten().map(|s| s.to_string());
        let reason = format!(
            "router exited or never became healthy ({}); see router.log",
            exit.unwrap_or_else(|| "killed after health timeout".into())
        );
        if crashes >= MAX_CRASHES {
            set(State::Failed, None, Some(reason));
            match ctl.recv().await {
                Some(Ctl::Restart) => {
                    crashes = 0;
                    continue;
                }
                _ => return set(State::Stopped, None, None),
            }
        }
        set(State::Restarting, None, Some(reason));
        let backoff = Duration::from_secs((1u64 << (crashes - 1)).min(30));
        tokio::select! {
            _ = tokio::time::sleep(backoff) => {}
            c = ctl.recv() => match c {
                Some(Ctl::Restart) => crashes = 0,
                _ => return set(State::Stopped, None, None),
            },
        }
    }
}

/// The router has no DB migrations yet, so a new pinned version must never touch the only copy
/// of an older home. Copies `<home>` to `<home>-backups/<old>-<unix time>` when the version
/// recorded in `<home>/ecru-router.version` differs (or is missing for a non-empty home).
fn backup_on_version_change(
    home: &std::path::Path,
    version: Option<&str>,
) -> std::io::Result<Option<PathBuf>> {
    let Some(version) = version else {
        return Ok(None);
    };
    let marker = home.join("ecru-router.version");
    let old = std::fs::read_to_string(&marker).ok();
    let mut backup = None;
    if old.as_deref().map(str::trim) != Some(version) && dir_has_entries(home) {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or_default();
        let mut dest = home.as_os_str().to_owned();
        dest.push("-backups");
        let dest = PathBuf::from(dest).join(format!(
            "{}-{stamp}",
            old.as_deref().map_or("unknown", str::trim)
        ));
        copy_dir(home, &dest)?;
        log::warn!(
            "router version changed ({} -> {version}); backed up {} to {}",
            old.as_deref().map_or("unknown", str::trim),
            home.display(),
            dest.display()
        );
        backup = Some(dest);
    }
    std::fs::create_dir_all(home)?;
    std::fs::write(&marker, version)?;
    Ok(backup)
}

fn dir_has_entries(dir: &std::path::Path) -> bool {
    std::fs::read_dir(dir).is_ok_and(|mut d| d.next().is_some())
}

fn copy_dir(src: &std::path::Path, dst: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let to = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &to)?;
        } else {
            std::fs::copy(entry.path(), to)?;
        }
    }
    Ok(())
}

async fn read_version(binary: &PathBuf) -> Option<String> {
    let mut cmd = Command::new(binary);
    cmd.arg("--version").kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().await.ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    text.split_whitespace().last().map(str::to_owned)
}

fn free_port() -> std::io::Result<u16> {
    Ok(std::net::TcpListener::bind("127.0.0.1:0")?
        .local_addr()?
        .port())
}

fn pid_file(home: &std::path::Path) -> PathBuf {
    home.join("ecru-router.pid")
}

fn spawn(cfg: &Config, port: u16) -> std::io::Result<Child> {
    std::fs::create_dir_all(&cfg.home)?;
    if let Some(dir) = cfg.log_file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    if std::fs::metadata(&cfg.log_file).is_ok_and(|m| m.len() > LOG_ROTATE_BYTES) {
        let _ = std::fs::rename(&cfg.log_file, cfg.log_file.with_extension("log.1"));
    }
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&cfg.log_file)?;

    let mut cmd = Command::new(&cfg.binary);
    cmd.arg("serve")
        .arg("--bind")
        .arg(format!("127.0.0.1:{port}"))
        .arg("--home")
        .arg(&cfg.home)
        .env_remove("AI_MEDIA_ROUTER_HOME")
        .env_remove("AI_MEDIA_ROUTER_TOKEN")
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log)
        .kill_on_drop(true);
    for name in (cfg.clear_env)() {
        cmd.env_remove(name);
    }
    cmd.envs((cfg.env)());
    #[cfg(target_os = "linux")]
    // SAFETY: prctl is async-signal-safe. The router dies with the spawning thread, a tokio worker that lives as long as the app.
    unsafe {
        cmd.pre_exec(|| {
            libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
            Ok(())
        });
    }
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let child = cmd.spawn()?;
    #[cfg(windows)]
    job::assign(&child);
    if let Some(pid) = child.id() {
        let _ = std::fs::write(pid_file(&cfg.home), pid.to_string());
    }
    Ok(child)
}

async fn wait_healthy(port: u16) -> bool {
    let client = reqwest::Client::new();
    let url = format!("http://127.0.0.1:{port}/v1/doctor");
    let deadline = Instant::now() + HEALTH_TIMEOUT;
    while Instant::now() < deadline {
        let ok = client
            .get(&url)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .is_ok_and(|r| r.status().is_success());
        if ok {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    false
}

/// SIGINT triggers the router's graceful shutdown; it is killed if it lingers.
async fn stop_child(child: &mut Child) {
    if child.try_wait().ok().flatten().is_some() {
        return;
    }
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        // SAFETY: plain syscall on our own child's pid.
        unsafe { libc::kill(pid as i32, libc::SIGINT) };
    }
    if tokio::time::timeout(STOP_GRACE, child.wait())
        .await
        .is_err()
    {
        let _ = child.kill().await;
    }
}

/// A router left behind by a crashed or force-killed Ecru (macOS has no parent-death signal) holds the
/// router database; kill it before starting a new one.
async fn kill_stale(home: &std::path::Path) {
    let Ok(pid) = std::fs::read_to_string(pid_file(home)) else {
        return;
    };
    let _ = std::fs::remove_file(pid_file(home));
    #[cfg(unix)]
    {
        let Ok(pid) = pid.trim().parse::<i32>() else {
            return;
        };
        let comm = std::process::Command::new("ps")
            .args(["-p", &pid.to_string(), "-o", "comm="])
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
            .unwrap_or_default();
        if !comm.contains("ai-media-router") {
            return;
        }
        log::warn!("killing orphaned router (pid {pid})");
        // SAFETY: pid verified above to be an ai-media-router process.
        unsafe { libc::kill(pid, libc::SIGTERM) };
        for _ in 0..40 {
            // SAFETY: signal 0 only probes for existence.
            if unsafe { libc::kill(pid, 0) } != 0 {
                return;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        // SAFETY: as above.
        unsafe { libc::kill(pid, libc::SIGKILL) };
    }
    #[cfg(windows)]
    let _ = pid; // the job object already killed it with the old Ecru process
}

/// Windows: every router joins a job object that kills its members when Ecru's last handle closes,
/// i.e. when Ecru exits for any reason.
#[cfg(windows)]
mod job {
    use std::sync::OnceLock;

    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };

    static JOB: OnceLock<usize> = OnceLock::new();

    pub fn assign(child: &tokio::process::Child) {
        let job = *JOB.get_or_init(|| {
            // SAFETY: plain Win32 calls; the handle is intentionally never closed.
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const _,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                job as usize
            }
        });
        if let Some(handle) = child.raw_handle() {
            // SAFETY: both handles are valid for the duration of the call.
            if unsafe { AssignProcessToJobObject(job as _, handle as _) } == 0 {
                log::warn!("cannot assign router to job object; it may outlive a crashed Ecru");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn binary() -> PathBuf {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
        let path = dir.join(format!(
            "ai-media-router-{}{}",
            env!("TARGET_TRIPLE"),
            std::env::consts::EXE_SUFFIX
        ));
        assert!(
            path.is_file(),
            "run `pnpm fetch-router` first: {} missing",
            path.display()
        );
        path
    }

    #[test]
    fn backs_up_home_only_when_router_version_changes() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("router");
        let backups = tmp.path().join("router-backups");

        assert_eq!(
            backup_on_version_change(&home, Some("0.1.0")).unwrap(),
            None
        );
        std::fs::create_dir_all(home.join("db")).unwrap();
        std::fs::write(home.join("db/lib.sqlite"), "v1").unwrap();
        assert_eq!(
            backup_on_version_change(&home, Some("0.1.0")).unwrap(),
            None
        );
        assert!(!backups.exists());

        let dest = backup_on_version_change(&home, Some("0.2.0"))
            .unwrap()
            .unwrap();
        assert!(dest.starts_with(&backups));
        assert!(
            dest.file_name()
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("0.1.0-")
        );
        assert_eq!(
            std::fs::read_to_string(dest.join("db/lib.sqlite")).unwrap(),
            "v1"
        );
        assert_eq!(
            std::fs::read_to_string(home.join("ecru-router.version")).unwrap(),
            "0.2.0"
        );
        assert_eq!(
            backup_on_version_change(&home, Some("0.2.0")).unwrap(),
            None
        );
    }

    async fn wait_for(rx: &mut watch::Receiver<RouterStatus>, state: State) -> RouterStatus {
        tokio::time::timeout(Duration::from_secs(40), rx.wait_for(|s| s.state == state))
            .await
            .unwrap_or_else(|_| panic!("timed out waiting for {state:?}"))
            .unwrap()
            .clone()
    }

    #[cfg(unix)]
    fn alive(pid: i32) -> bool {
        // SAFETY: existence probe only.
        unsafe { libc::kill(pid, 0) == 0 }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn start_healthy_restart_shutdown_against_real_router() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("router");
        let sidecar = Sidecar::start(Config {
            binary: binary(),
            home: home.clone(),
            log_file: dir.path().join("logs/router.log"),
            clear_env: Box::new(|| vec!["OPENROUTER_API_KEY".into()]),
            env: Box::new(|| vec![("OPENROUTER_API_KEY".into(), "sk-or-fake-test".into())]),
        });
        let mut rx = sidecar.subscribe();
        let status = wait_for(&mut rx, State::Healthy).await;
        assert_eq!(status.version.as_deref(), Some("0.1.0"));
        let base = sidecar.base_url().unwrap();

        // The key from the env closure reaches the router, and its home holds no keys.
        let keys: serde_json::Value = reqwest::get(format!("{base}/v1/keys"))
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let entry = keys["keys"]
            .as_array()
            .and_then(|a| a.iter().find(|k| k["name"] == "OPENROUTER_API_KEY"))
            .unwrap_or_else(|| panic!("no OPENROUTER_API_KEY in {keys}"));
        assert_eq!(
            (entry["set"].as_bool(), entry["source"].as_str()),
            (Some(true), Some("environment"))
        );
        assert!(
            !keys.to_string().contains("sk-or-fake-test"),
            "router echoed the key"
        );
        assert!(!home.join("config.toml").exists());

        let pid: i32 = std::fs::read_to_string(home.join("ecru-router.pid"))
            .unwrap()
            .parse()
            .unwrap();
        sidecar.restart();
        wait_for(&mut rx, State::Starting).await;
        wait_for(&mut rx, State::Healthy).await;
        #[cfg(unix)]
        assert!(!alive(pid), "old router survived a restart");

        let pid: i32 = std::fs::read_to_string(home.join("ecru-router.pid"))
            .unwrap()
            .parse()
            .unwrap();
        sidecar.stop().await;
        assert_eq!(sidecar.status().state, State::Stopped);
        #[cfg(unix)]
        assert!(!alive(pid), "router survived shutdown");
        assert!(!home.join("ecru-router.pid").exists());
    }

    #[tokio::test]
    async fn missing_binary_fails() {
        let dir = tempfile::tempdir().unwrap();
        let sidecar = Sidecar::start(Config {
            binary: dir.path().join("nope"),
            home: dir.path().join("router"),
            log_file: dir.path().join("router.log"),
            clear_env: Box::new(Vec::new),
            env: Box::new(Vec::new),
        });
        let status = wait_for(&mut sidecar.subscribe(), State::Failed).await;
        assert!(status.error.unwrap().contains("cannot start"));
        sidecar.stop().await;
    }
}
