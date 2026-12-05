//! "Export diagnostics": a ZIP with logs, router doctor output, versions and OS info.
//! Never keys (redacted), prompts or media (not collected).

use std::{io::Write, path::Path};

use crate::keys::redact_with;

pub struct Inputs<'a> {
    pub log_dir: &'a Path,
    pub doctor: String,
    pub versions: serde_json::Value,
    pub secrets: &'a [String],
}

pub fn write_zip(out: &Path, inputs: &Inputs) -> std::io::Result<()> {
    let mut zip = zip::ZipWriter::new(std::fs::File::create(out)?);
    let opts = zip::write::SimpleFileOptions::default();
    let mut add = |name: &str, text: &str| -> std::io::Result<()> {
        zip.start_file(name, opts)?;
        zip.write_all(redact_with(text, inputs.secrets).as_bytes())
    };

    let mut logs: Vec<_> = std::fs::read_dir(inputs.log_dir)
        .map(|d| d.flatten().map(|e| e.path()).collect())
        .unwrap_or_default();
    logs.retain(|p| {
        p.is_file()
            && p.file_name()
                .is_some_and(|n| n.to_string_lossy().contains(".log"))
    });
    logs.sort();
    for path in logs {
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        add(
            &format!("logs/{name}"),
            &String::from_utf8_lossy(&std::fs::read(&path)?),
        )?;
    }
    add("doctor.json", &inputs.doctor)?;
    add(
        "versions.json",
        &serde_json::to_string_pretty(&inputs.versions).unwrap(),
    )?;
    add(
        "system.json",
        &serde_json::to_string_pretty(&system()).unwrap(),
    )?;
    zip.finish()?;
    Ok(())
}

fn system() -> serde_json::Value {
    let (program, args): (&str, &[&str]) = match std::env::consts::OS {
        "macos" => ("sw_vers", &[]),
        "windows" => ("cmd", &["/C", "ver"]),
        _ => ("uname", &["-srv"]),
    };
    let mut cmd = std::process::Command::new(program);
    cmd.args(args);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(
        &mut cmd,
        crate::sidecar::CREATE_NO_WINDOW,
    );
    let os_version = cmd
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
        .unwrap_or_default();
    serde_json::json!({
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "family": std::env::consts::FAMILY,
        "osVersion": os_version,
    })
}

#[cfg(test)]
mod tests {
    use std::io::Read;

    use super::*;
    use crate::keys::KeyStore;

    #[test]
    fn zip_never_contains_a_stored_key() {
        const KEY: &str = "sk-or-v1-THIS-MUST-NOT-LEAK-0123456789";
        let dir = tempfile::tempdir().unwrap();
        let store = KeyStore::file(dir.path().join("keys.json"));
        store.set_names(vec!["OPENROUTER_API_KEY".into()]);
        store.set("OPENROUTER_API_KEY", KEY).unwrap();

        let logs = dir.path().join("logs");
        std::fs::create_dir_all(&logs).unwrap();
        std::fs::write(logs.join("app.log"), format!("starting with key {KEY}\n")).unwrap();
        std::fs::write(
            logs.join("router.log"),
            format!("Authorization: Bearer {KEY}\n"),
        )
        .unwrap();

        let secrets: Vec<String> = store.env().unwrap().into_iter().map(|(_, v)| v).collect();
        let out = dir.path().join("diag.zip");
        write_zip(
            &out,
            &Inputs {
                log_dir: &logs,
                doctor: format!("{{\"echo\":\"{KEY}\"}}"),
                versions: serde_json::json!({ "ecru": "0.1.0" }),
                secrets: &secrets,
            },
        )
        .unwrap();

        let mut zip = zip::ZipArchive::new(std::fs::File::open(&out).unwrap()).unwrap();
        let mut names = Vec::new();
        for i in 0..zip.len() {
            let mut f = zip.by_index(i).unwrap();
            let name = f.name().unwrap().into_owned();
            let mut text = String::new();
            f.read_to_string(&mut text).unwrap();
            assert!(!text.contains(KEY), "{name} leaks the key");
            names.push(name);
        }
        for expected in [
            "logs/app.log",
            "logs/router.log",
            "doctor.json",
            "versions.json",
            "system.json",
        ] {
            assert!(
                names.iter().any(|n| n == expected),
                "{expected} missing in {names:?}"
            );
        }
        let raw = std::fs::read(&out).unwrap();
        assert!(!raw.windows(KEY.len()).any(|w| w == KEY.as_bytes()));
    }
}
