//! Local LoRA trainers (training.yaml `local`, bundled packages with `local.api: command`, e.g.
//! ostris/ai-toolkit): the dataset goes into a run folder, the package's config template is filled,
//! the configured program runs in the configured folder, its progress bar (tqdm on stderr, redrawn
//! with CR) moves the run forward, and the output `.safetensors` lands in the LoRA library like a
//! downloaded one. Free, so there is no price to confirm; Stop kills the process.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    time::{Duration, Instant},
};

use serde_json::{Value, json};
use tokio::io::AsyncReadExt;

use crate::{
    db,
    training::{Ctx, DatasetItem, State, caption_with_trigger, save_lora, transition},
};

/// Where and with what a local trainer runs (Settings › Local).
#[derive(Debug, Clone)]
pub struct Tool {
    /// The package folder (config templates).
    pub package: PathBuf,
    /// The tool's folder, the working directory (ai-toolkit checkout).
    pub dir: PathBuf,
    /// Interpreter or executable, e.g. the venv's python.
    pub program: String,
    /// `<app data>/training/<run id>`.
    pub run_dir: PathBuf,
    /// `<app data>/cache/base-models`: single-file base models downloaded for local runs.
    pub cache: PathBuf,
    /// Stored tokens (HF_TOKEN, CIVITAI_API_KEY): each only to its own host; HF_TOKEN also into the
    /// trainer's environment (ai-toolkit downloads gated repos itself).
    pub secrets: Vec<(String, String)>,
    pub ffmpeg: Option<PathBuf>,
}

impl Tool {
    fn secret(&self, name: &str) -> Option<&str> {
        self.secrets
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }
}

/// A single-file base model in the cache (downloaded once, reused by later runs), with the run's
/// fetch phase shown on its row.
async fn fetch_base(
    cx: &Ctx<'_>,
    tool: &Tool,
    id: &str,
    base: &crate::engines::BaseModel,
) -> Result<PathBuf, String> {
    let url = base
        .source
        .url()
        .ok_or("the base model has no download link")?;
    let file = base
        .source
        .file_name()
        .unwrap_or_else(|| "model.safetensors".into());
    let key = match &base.source {
        crate::engines::Source::Civitai { version_id, .. } => format!("civitai-{version_id}"),
        _ => format!("{:x}", md5_like(&url)),
    };
    let path = tool.cache.join(key).join(&file);
    if path.is_file() {
        return Ok(path);
    }
    std::fs::create_dir_all(path.parent().unwrap_or(&tool.cache)).map_err(|e| e.to_string())?;
    let token = if url.starts_with("https://huggingface.co/") {
        tool.secret("HF_TOKEN")
    } else if url.starts_with("https://civitai.com/") {
        tool.secret("CIVITAI_API_KEY")
    } else {
        None
    };
    let mut req = cx.http.get(&url).timeout(Duration::from_secs(6 * 3600));
    if let Some(t) = token {
        // reqwest drops it on the redirect to another host (the file CDN).
        req = req.bearer_auth(t);
    }
    let mut res = req
        .send()
        .await
        .map_err(|e| format!("downloading {}: {}", base.name, e.without_url()))?;
    let status = res.status().as_u16();
    if url.starts_with("https://civitai.com/") {
        crate::training::civitai_refused(status, token.is_some(), &base.name)?;
    }
    if status == 401 || status == 403 {
        return Err(format!(
            "{} is gated: accept its license on Hugging Face and add HF_TOKEN under RunPod in Settings › Providers",
            base.name
        ));
    }
    if !res.status().is_success() {
        return Err(format!("downloading {}: HTTP {status}", base.name));
    }
    let total = res.content_length();
    let part = path.with_extension("part");
    let mut out = std::fs::File::create(&part).map_err(|e| e.to_string())?;
    let mut done = 0u64;
    let mut shown = Instant::now() - Duration::from_secs(10);
    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|e| format!("downloading {}: {}", base.name, e.without_url()))?
    {
        std::io::Write::write_all(&mut out, &chunk).map_err(|e| e.to_string())?;
        done += chunk.len() as u64;
        if shown.elapsed() >= Duration::from_secs(1) {
            shown = Instant::now();
            let fraction = total.map(|t| (done as f64 / t.max(1) as f64).min(1.0));
            let run_dir = tool.run_dir.to_string_lossy().into_owned();
            if transition(cx, id, State::Queued, |t| {
                t.request["runDir"] = json!(run_dir);
                t.request["progress"] = json!({ "phase": "fetch", "fraction": fraction });
            })
            .is_err()
            {
                let _ = std::fs::remove_file(&part);
                return Err("stopped".into());
            }
        }
    }
    drop(out);
    std::fs::rename(&part, &path).map_err(|e| e.to_string())?;
    Ok(path)
}

/// A short stable name for a URL's cache folder (FNV-1a, not for security).
fn md5_like(s: &str) -> u64 {
    s.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| {
        (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
    })
}

pub fn device() -> &'static str {
    if cfg!(target_os = "macos") {
        "mps"
    } else {
        "cuda:0"
    }
}

/// A value as YAML: numbers bare, text single-quoted (`'` doubled), so Windows paths need no escapes.
fn yaml_value(v: &Value) -> String {
    match v {
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        Value::String(s) => format!("'{}'", s.replace('\'', "''")),
        other => format!("'{}'", other.to_string().replace('\'', "''")),
    }
}

/// Every quoted placeholder (`'{{name}}'` or `"{{name}}"`) of a config template becomes the YAML
/// value, so templates stay valid YAML for formatters and editors.
pub fn fill_config(text: &str, vars: &HashMap<&str, Value>) -> String {
    vars.iter().fold(text.to_owned(), |t, (k, v)| {
        let value = yaml_value(v);
        t.replace(&format!("'{{{{{k}}}}}'"), &value)
            .replace(&format!("\"{{{{{k}}}}}\""), &value)
    })
}

/// `{{name}}` inside an argument or path becomes the plain value.
pub fn fill_text(text: &str, vars: &HashMap<&str, Value>) -> String {
    vars.iter().fold(text.to_owned(), |t, (k, v)| {
        let plain = v.as_str().map_or_else(|| v.to_string(), str::to_owned);
        t.replace(&format!("{{{{{k}}}}}"), &plain)
    })
}

/// `step/total` of a tqdm line: the last `N/M [` (e.g. `name:  12%|██ | 120/1000 [01:02<…`).
pub fn tqdm_progress(line: &str) -> Option<(u64, u64)> {
    line.rmatch_indices(" [").find_map(|(at, _)| {
        let head = &line[..at];
        let start = head
            .rfind(|c: char| !(c.is_ascii_digit() || c == '/'))
            .map_or(0, |i| i + 1);
        let (step, total) = head[start..].split_once('/')?;
        let (s, t) = (step.parse().ok()?, total.parse().ok()?);
        (t > 0 && s <= t).then_some((s, t))
    })
}

/// Splits a byte stream on CR and LF (tqdm redraws with CR), keeping a partial line for later.
#[derive(Default)]
pub struct Lines(Vec<u8>);

impl Lines {
    pub fn feed(&mut self, bytes: &[u8]) -> Vec<String> {
        let mut out = Vec::new();
        for &b in bytes {
            if b == b'\r' || b == b'\n' {
                if !self.0.is_empty() {
                    out.push(String::from_utf8_lossy(&self.0).into_owned());
                    self.0.clear();
                }
            } else {
                self.0.push(b);
            }
        }
        out
    }
}

/// Writes `0001.<ext>` + `0001.txt` (trigger word first) per image; formats the trainer does not
/// read become PNG through ffmpeg.
pub fn write_dataset(
    dir: &Path,
    items: &[DatasetItem],
    trigger: &str,
    formats: &[String],
    ffmpeg: Option<&Path>,
) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    for (i, it) in items.iter().enumerate() {
        let stem = format!("{:04}", i + 1);
        let ok = formats.is_empty() || formats.iter().any(|f| f == &it.ext);
        let src = dir.join(format!("{stem}.{}", it.ext));
        std::fs::write(&src, &it.bytes).map_err(|e| e.to_string())?;
        if !ok {
            let ffmpeg = ffmpeg.ok_or(
                "this trainer reads PNG or JPEG only; install ffmpeg so Ecru can convert the images",
            )?;
            let out = std::process::Command::new(ffmpeg)
                .args(["-y", "-loglevel", "error", "-i"])
                .arg(&src)
                .arg(dir.join(format!("{stem}.png")))
                .output()
                .map_err(|e| format!("ffmpeg: {e}"))?;
            if !out.status.success() {
                return Err(format!(
                    "ffmpeg could not convert image {stem}: {}",
                    String::from_utf8_lossy(&out.stderr).trim()
                ));
            }
            let _ = std::fs::remove_file(&src);
        }
        std::fs::write(
            dir.join(format!("{stem}.txt")),
            caption_with_trigger(&it.caption, trigger),
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The dataset with images the trainer does not read converted to PNG (through `write_dataset` in a
/// scratch folder), e.g. before zipping it for a rented pod.
pub fn converted(
    items: Vec<DatasetItem>,
    formats: &[String],
    ffmpeg: Option<&Path>,
) -> Result<Vec<DatasetItem>, String> {
    if items
        .iter()
        .all(|it| formats.is_empty() || formats.contains(&it.ext))
    {
        return Ok(items);
    }
    let dir = std::env::temp_dir().join(format!("ecru-dataset-{}", uuid::Uuid::new_v4()));
    let res = write_dataset(&dir, &items, "", formats, ffmpeg).and_then(|()| {
        items
            .iter()
            .enumerate()
            .map(|(i, it)| {
                let stem = format!("{:04}", i + 1);
                let ext = if formats.contains(&it.ext) {
                    it.ext.clone()
                } else {
                    "png".into()
                };
                Ok(DatasetItem {
                    bytes: std::fs::read(dir.join(format!("{stem}.{ext}")))
                        .map_err(|e| e.to_string())?,
                    ext,
                    caption: it.caption.clone(),
                })
            })
            .collect()
    });
    let _ = std::fs::remove_dir_all(&dir);
    res
}

/// Dataset → config → process → progress → LoRA. Errors carry the last lines of the program output.
pub async fn run(
    cx: &Ctx<'_>,
    tool: &Tool,
    spec: &Value,
    id: &str,
    items: Vec<DatasetItem>,
) -> Result<(), String> {
    let row = db::training(&cx.db.lock().unwrap(), id)
        .map_err(|e| e.to_string())?
        .ok_or("training not found")?;
    let local = &spec["local"];
    let dataset = tool.run_dir.join("dataset");
    let output = tool.run_dir.join("output");
    std::fs::create_dir_all(&output).map_err(|e| e.to_string())?;
    let formats: Vec<String> = local["images"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(str::to_owned))
        .collect();
    write_dataset(
        &dataset,
        &items,
        &row.trigger_word,
        &formats,
        tool.ffmpeg.as_deref(),
    )?;

    let config_path = tool.run_dir.join("config.yaml");
    let mut vars: HashMap<&str, Value> = HashMap::new();
    vars.insert("name", json!(safe_name(&row.trigger_word)));
    vars.insert("trigger_word", json!(row.trigger_word));
    vars.insert("dataset_dir", json!(dataset.to_string_lossy()));
    vars.insert("output_dir", json!(output.to_string_lossy()));
    vars.insert("config", json!(config_path.to_string_lossy()));
    vars.insert("device", json!(device()));
    crate::training::run_vars(&row, &mut vars);
    let text = if spec.get("engine").is_some() {
        // Engine trainers: the base model the user picked (a repo id ai-toolkit downloads, a local
        // file, or a single file downloaded into the cache first).
        let base: crate::engines::BaseModel =
            serde_json::from_value(row.request["baseModel"].clone())
                .map_err(|_| "the run has no base model")?;
        let model = match &base.source {
            crate::engines::Source::HfRepo { repo } => repo.clone(),
            crate::engines::Source::File { path } => path.clone(),
            _ => match fetch_base(cx, tool, id, &base).await {
                Ok(p) => p.to_string_lossy().into_owned(),
                // Stopped during the download: the row is already cancelled.
                Err(e) if e == "stopped" => return Ok(()),
                Err(e) => return Err(e),
            },
        };
        vars.insert("base_model", json!(model));
        crate::engines::section_vars(local, &mut vars);
        crate::engines::render_config(local, &vars)?
    } else {
        let template = local["config"].as_str().unwrap_or_default();
        let text = std::fs::read_to_string(tool.package.join(template))
            .map_err(|e| format!("config template {template}: {e}"))?;
        fill_config(&text, &vars)
    };
    std::fs::write(&config_path, text).map_err(|e| e.to_string())?;

    if !tool.dir.is_dir() {
        return Err(format!(
            "the trainer folder {} does not exist; check Settings › Local",
            tool.dir.display()
        ));
    }
    let args: Vec<String> = local["args"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|a| fill_text(a, &vars))
        .collect();
    let mut cmd = tokio::process::Command::new(&tool.program);
    cmd.args(&args)
        .current_dir(&tool.dir)
        .env("PYTHONUNBUFFERED", "1")
        .envs(tool.secret("HF_TOKEN").map(|t| ("HF_TOKEN", t.to_owned())))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("cannot start {}: {e}", tool.program))?;
    log::info!("training {id}: {} {}", tool.program, args.join(" "));
    let dir_of = |k: &str| {
        local[k]
            .as_str()
            .map(|d| PathBuf::from(fill_text(d, &vars)))
    };
    let (samples_dir, checkpoints_dir) = (dir_of("samples"), dir_of("checkpoints"));
    let final_file = PathBuf::from(fill_text(
        local["output"].as_str().unwrap_or_default(),
        &vars,
    ));
    transition(cx, id, State::Queued, |t| {
        t.request["runDir"] = json!(tool.run_dir.to_string_lossy());
        if let Some(d) = &samples_dir {
            t.request["samplesDir"] = json!(d.to_string_lossy());
        }
        if let Some(d) = &checkpoints_dir {
            t.request["checkpointsDir"] = json!(d.to_string_lossy());
            if final_file.parent() == Some(d.as_path()) {
                t.request["finalFile"] = json!(final_file.file_name().map(|n| n.to_string_lossy()));
            }
        }
    })?;

    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    for stream in [
        child
            .stdout
            .take()
            .map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>),
        child
            .stderr
            .take()
            .map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>),
    ]
    .into_iter()
    .flatten()
    {
        let tx = tx.clone();
        tokio::spawn(async move {
            let mut stream = stream;
            let mut lines = Lines::default();
            let mut buf = [0u8; 8192];
            while let Ok(n) = stream.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                for l in lines.feed(&buf[..n]) {
                    let _ = tx.send(l);
                }
            }
        });
    }
    drop(tx);

    let mut tail: Vec<String> = Vec::new();
    let mut last_emit = Instant::now() - Duration::from_secs(10);
    let mut last_step = None;
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    let status = loop {
        tokio::select! {
            line = rx.recv() => {
                // Both streams closed: the process is ending (no busy loop on a closed channel).
                let Some(line) = line else {
                    break child.wait().await.map_err(|e| e.to_string())?;
                };
                if let Some((step, total)) = tqdm_progress(&line) {
                    if Some(step) != last_step && last_emit.elapsed() >= Duration::from_secs(1) {
                        last_step = Some(step);
                        last_emit = Instant::now();
                        let samples = samples_dir
                            .as_deref()
                            .map(|d| crate::training::list_files(d, &crate::training::SAMPLE_EXTS).len());
                        let Ok(_) = transition(cx, id, State::Running, |t| {
                            t.request["progress"] = json!({ "step": step, "total": total });
                            if let Some(n) = samples {
                                t.request["samplesCount"] = json!(n);
                            }
                        }) else {
                            // The run was stopped in the meantime.
                            let _ = child.kill().await;
                            return Ok(());
                        };
                    }
                } else {
                    tail.push(crate::keys::redact(&line));
                    if tail.len() > 12 {
                        tail.remove(0);
                    }
                }
            }
            status = child.wait() => break status.map_err(|e| e.to_string())?,
            _ = tick.tick() => {
                let state = db::training(&cx.db.lock().unwrap(), id)
                    .ok()
                    .flatten()
                    .and_then(|t| State::parse(&t.state));
                if state == Some(State::Cancelled) {
                    let _ = child.kill().await;
                    log::info!("training {id}: stopped");
                    return Ok(());
                }
            }
        }
    };
    // Drain what the program printed last (the error usually comes right before the exit).
    while let Ok(line) = rx.try_recv() {
        if tqdm_progress(&line).is_none() {
            tail.push(crate::keys::redact(&line));
        }
    }
    if !status.success() {
        let last: Vec<&String> = tail.iter().rev().take(6).collect::<Vec<_>>();
        let lines: Vec<&str> = last.into_iter().rev().map(String::as_str).collect();
        return Err(format!(
            "the trainer exited with {}: {}",
            status
                .code()
                .map_or_else(|| "a signal".to_owned(), |c| format!("code {c}")),
            lines.join(" / ").chars().take(600).collect::<String>()
        ));
    }
    let samples = samples_dir
        .as_deref()
        .map(|d| crate::training::list_files(d, &crate::training::SAMPLE_EXTS).len());
    transition(cx, id, State::Downloading, |t| {
        if let Some(n) = samples {
            t.request["samplesCount"] = json!(n);
        }
    })?;
    let out = final_file;
    let bytes = std::fs::read(&out)
        .map_err(|e| format!("the trainer finished without {}: {e}", out.display()))?;
    let lora = save_lora(cx, &row, &bytes, None)?;
    transition(cx, id, State::Succeeded, |t| t.lora_id = Some(lora))?;
    log::info!("training {id} succeeded");
    Ok(())
}

/// ai-toolkit uses `name` as folder and file name.
fn safe_name(trigger: &str) -> String {
    let s: String = trigger
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if s.is_empty() { "lora".into() } else { s }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_placeholders_become_yaml_values() {
        let vars: HashMap<&str, Value> = HashMap::from([
            ("steps", json!(1500)),
            ("dataset_dir", json!("C:\\Users\\it's me\\data")),
            ("name", json!("anna_ecru")),
        ]);
        let text = "steps: \"{{steps}}\"\nfolder_path: '{{dataset_dir}}'\nname: '{{name}}'\nkeep: '{{other}}'\n";
        assert_eq!(
            fill_config(text, &vars),
            "steps: 1500\nfolder_path: 'C:\\Users\\it''s me\\data'\nname: 'anna_ecru'\nkeep: '{{other}}'\n"
        );
        assert_eq!(
            fill_text(
                "{{output_dir}}/{{name}}/{{name}}.safetensors",
                &HashMap::from([
                    ("output_dir", json!("/runs/1")),
                    ("name", json!("anna_ecru"))
                ])
            ),
            "/runs/1/anna_ecru/anna_ecru.safetensors"
        );
    }

    #[test]
    fn tqdm_lines_and_cr_redraws_parse() {
        assert_eq!(
            tqdm_progress(
                "anna_ecru:  12%|█▏        | 120/1000 [01:02<07:40,  1.91it/s, lr: 1.0e-04 loss: 3.456e-01]"
            ),
            Some((120, 1000))
        );
        assert_eq!(
            tqdm_progress("steps: 100%|██████████| 1000/1000 [08:42<00:00]"),
            Some((1000, 1000))
        );
        assert_eq!(tqdm_progress("Loading model [1/3]"), None);
        // musubi-tuner's training bar (trainer_base.py, desc "steps").
        assert_eq!(
            tqdm_progress(
                "steps:  12%|█▏        | 120/1000 [02:01<14:48,  1.01s/it, avr_loss=0.123]"
            ),
            Some((120, 1000))
        );
        assert_eq!(tqdm_progress("caching latents 5/12 [00:01]"), Some((5, 12)));
        assert_eq!(tqdm_progress("no progress here"), None);
        let mut l = Lines::default();
        assert_eq!(l.feed(b"a 1/10 [x]\ra 2/10 ["), vec!["a 1/10 [x]"]);
        assert_eq!(
            l.feed(b"y]\r\nerror line\n"),
            vec!["a 2/10 [y]", "error line"]
        );
    }

    #[test]
    fn datasets_get_captions_and_png_where_needed() {
        let tmp = tempfile::tempdir().unwrap();
        let items = vec![
            DatasetItem {
                ext: "png".into(),
                bytes: b"png".to_vec(),
                caption: "a portrait".into(),
            },
            DatasetItem {
                ext: "webp".into(),
                bytes: b"webp".to_vec(),
                caption: "".into(),
            },
        ];
        let all = vec!["png".to_owned(), "webp".to_owned()];
        write_dataset(tmp.path(), &items, "anna_ecru", &all, None).unwrap();
        assert_eq!(
            std::fs::read_to_string(tmp.path().join("0001.txt")).unwrap(),
            "anna_ecru, a portrait"
        );
        assert!(tmp.path().join("0002.webp").is_file());
        let e =
            write_dataset(&tmp.path().join("x"), &items, "t", &["png".into()], None).unwrap_err();
        assert!(e.contains("ffmpeg"), "{e}");
    }
}
