//! Provider API keys: OS keychain via `keyring`, or a 0600 JSON file when no keychain is usable.
//! Values never leave the Rust core except as env vars for the router sidecar.

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{Mutex, RwLock},
};

use serde::Serialize;

const SERVICE: &str = "de.wss.ecru";

/// Every key value seen in this process, for log redaction.
static SECRETS: RwLock<Vec<String>> = RwLock::new(Vec::new());

enum Backend {
    Keyring,
    File(PathBuf),
}

pub struct KeyStore {
    backend: Backend,
    file_lock: Mutex<()>,
    /// Env var names the store accepts: the valid provider packages' `auth.env`. Restricting names
    /// keeps the frontend from injecting arbitrary env vars (e.g. `DYLD_*`) into the sidecar.
    names: RwLock<Vec<String>>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KeyStatus {
    pub name: String,
    pub set: bool,
    /// provider.yaml `auth.optional_env`: not needed for the provider to work.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub optional: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeysStatus {
    /// `keychain` or `file`.
    pub backend: &'static str,
    pub keys: Vec<KeyStatus>,
}

impl KeyStore {
    /// Uses the OS keychain when it answers, else `fallback`. An existing fallback file wins so keys are never stranded.
    pub fn open(fallback: PathBuf) -> Self {
        let keychain_ok = !fallback.exists()
            && keyring::Entry::new(SERVICE, "__probe")
                .is_ok_and(|e| matches!(e.get_password(), Ok(_) | Err(keyring::Error::NoEntry)));
        let backend = if keychain_ok {
            Backend::Keyring
        } else {
            Backend::File(fallback)
        };
        Self {
            backend,
            file_lock: Mutex::new(()),
            names: RwLock::new(Vec::new()),
        }
    }

    #[cfg(test)]
    pub fn file(path: PathBuf) -> Self {
        Self {
            backend: Backend::File(path),
            file_lock: Mutex::new(()),
            names: RwLock::new(Vec::new()),
        }
    }

    pub fn set_names(&self, names: Vec<String>) {
        *self.names.write().unwrap() = names;
    }

    pub fn names(&self) -> Vec<String> {
        self.names.read().unwrap().clone()
    }

    /// The stored value of one key.
    pub fn get(&self, name: &str) -> Result<Option<String>, String> {
        Ok(self
            .env()?
            .into_iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v))
    }

    pub fn status(&self) -> Result<KeysStatus, String> {
        let present = self.env()?;
        Ok(KeysStatus {
            backend: match self.backend {
                Backend::Keyring => "keychain",
                Backend::File(_) => "file",
            },
            keys: self
                .names()
                .into_iter()
                .map(|n| KeyStatus {
                    set: present.iter().any(|(k, _)| *k == n),
                    name: n,
                    optional: false,
                })
                .collect(),
        })
    }

    /// Stored keys of the accepted names as `(ENV_NAME, value)`.
    pub fn env(&self) -> Result<Vec<(String, String)>, String> {
        let names = self.names();
        let mut out = Vec::new();
        match &self.backend {
            Backend::Keyring => {
                for name in &names {
                    match entry(name)?.get_password() {
                        Ok(v) => out.push((name.clone(), v)),
                        Err(keyring::Error::NoEntry) => {}
                        Err(e) => return Err(format!("keychain read failed for {name}: {e}")),
                    }
                }
            }
            Backend::File(path) => {
                let _g = self.file_lock.lock().unwrap();
                out.extend(
                    read_file(path)?
                        .into_iter()
                        .filter(|(k, _)| names.contains(k)),
                );
            }
        }
        remember(out.iter().map(|(_, v)| v.clone()));
        Ok(out)
    }

    pub fn set(&self, name: &str, value: &str) -> Result<(), String> {
        self.validate_name(name)?;
        if value.is_empty() || value.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err("a key is one line without spaces".into());
        }
        remember([value.to_owned()]);
        match &self.backend {
            Backend::Keyring => entry(name)?
                .set_password(value)
                .map_err(|e| format!("keychain refused to store {name}: {e}")),
            Backend::File(path) => {
                let _g = self.file_lock.lock().unwrap();
                let mut map = read_file(path)?;
                map.insert(name.to_owned(), value.to_owned());
                write_file(path, &map)
            }
        }
    }

    pub fn delete(&self, name: &str) -> Result<(), String> {
        self.validate_name(name)?;
        match &self.backend {
            Backend::Keyring => match entry(name)?.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(e) => Err(format!("keychain could not delete {name}: {e}")),
            },
            Backend::File(path) => {
                let _g = self.file_lock.lock().unwrap();
                let mut map = read_file(path)?;
                map.remove(name);
                write_file(path, &map)
            }
        }
    }

    /// A secret the core keeps for itself (sign-in tokens): outside the accepted names, so it is never
    /// listed, never passed to the router and never settable from the frontend.
    pub fn get_private(&self, name: &str) -> Result<Option<String>, String> {
        let v = match &self.backend {
            Backend::Keyring => match entry(name)?.get_password() {
                Ok(v) => Some(v),
                Err(keyring::Error::NoEntry) => None,
                Err(e) => return Err(format!("keychain read failed for {name}: {e}")),
            },
            Backend::File(path) => {
                let _g = self.file_lock.lock().unwrap();
                read_file(path)?.remove(name)
            }
        };
        remember(v.clone());
        Ok(v)
    }

    pub fn set_private(&self, name: &str, value: &str) -> Result<(), String> {
        match &self.backend {
            Backend::Keyring => entry(name)?
                .set_password(value)
                .map_err(|e| format!("keychain refused to store {name}: {e}")),
            Backend::File(path) => {
                let _g = self.file_lock.lock().unwrap();
                let mut map = read_file(path)?;
                map.insert(name.to_owned(), value.to_owned());
                write_file(path, &map)
            }
        }
    }

    pub fn delete_private(&self, name: &str) -> Result<(), String> {
        match &self.backend {
            Backend::Keyring => match entry(name)?.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(e) => Err(format!("keychain could not delete {name}: {e}")),
            },
            Backend::File(path) => {
                let _g = self.file_lock.lock().unwrap();
                let mut map = read_file(path)?;
                map.remove(name);
                write_file(path, &map)
            }
        }
    }

    fn validate_name(&self, name: &str) -> Result<(), String> {
        if self.names.read().unwrap().iter().any(|n| n == name) {
            Ok(())
        } else {
            Err(format!("unknown key name `{name}`"))
        }
    }
}

fn entry(name: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, name).map_err(|e| format!("keychain unavailable: {e}"))
}

fn read_file(path: &Path) -> Result<BTreeMap<String, String>, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => {
            serde_json::from_str(&text).map_err(|e| format!("{} is corrupt: {e}", path.display()))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(e) => Err(format!("cannot read {}: {e}", path.display())),
    }
}

/// Written to a 0600 temp file and renamed, so the keys are never briefly world-readable.
fn write_file(path: &Path, map: &BTreeMap<String, String>) -> Result<(), String> {
    use std::io::Write;
    let err = |e: std::io::Error| format!("cannot write {}: {e}", path.display());
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(err)?;
    }
    let tmp = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4().simple()));
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    let mut f = opts.open(&tmp).map_err(err)?;
    f.write_all(serde_json::to_string_pretty(map).unwrap().as_bytes())
        .and_then(|()| f.sync_all())
        .map_err(err)?;
    std::fs::rename(&tmp, path).map_err(err)
}

/// Adds values (e.g. fresh sign-in tokens) to the log redaction list.
pub fn remember(values: impl IntoIterator<Item = String>) {
    let mut secrets = SECRETS.write().unwrap();
    for v in values {
        if !v.is_empty() && !secrets.contains(&v) {
            secrets.push(v);
        }
    }
}

/// Replaces every key value seen in this process with `[REDACTED]`.
pub fn redact(text: &str) -> String {
    redact_with(text, &SECRETS.read().unwrap())
}

pub fn redact_with(text: &str, secrets: &[String]) -> String {
    secrets
        .iter()
        .filter(|s| !s.is_empty())
        .fold(text.to_owned(), |t, s| t.replace(s.as_str(), "[REDACTED]"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_backend_set_list_delete() {
        let dir = tempfile::tempdir().unwrap();
        let store = KeyStore::file(dir.path().join("keys.json"));
        store.set_names(vec!["OPENROUTER_API_KEY".into()]);
        assert!(store.status().unwrap().keys.iter().all(|k| !k.set));

        store.set("OPENROUTER_API_KEY", "sk-or-test-1234").unwrap();
        let status = store.status().unwrap();
        assert_eq!(status.backend, "file");
        assert!(status.keys.contains(&KeyStatus {
            name: "OPENROUTER_API_KEY".into(),
            set: true,
            optional: false
        }));
        assert_eq!(
            store.env().unwrap(),
            vec![(
                "OPENROUTER_API_KEY".to_owned(),
                "sk-or-test-1234".to_owned()
            )]
        );
        let json = serde_json::to_string(&status).unwrap();
        assert!(
            !json.contains("sk-or-test-1234"),
            "status leaks the value: {json}"
        );

        store.delete("OPENROUTER_API_KEY").unwrap();
        assert!(store.env().unwrap().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn file_backend_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("keys.json");
        let store = KeyStore::file(path.clone());
        store.set_names(vec!["NANOGPT_API_KEY".into()]);
        store.set("NANOGPT_API_KEY", "abc").unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }

    #[test]
    fn rejects_unknown_names_and_bad_values() {
        let dir = tempfile::tempdir().unwrap();
        let store = KeyStore::file(dir.path().join("keys.json"));
        store.set_names(vec!["NANOGPT_API_KEY".into()]);
        assert!(store.set("DYLD_INSERT_LIBRARIES", "x").is_err());
        assert!(store.set("NANOGPT_API_KEY", "").is_err());
        assert!(store.set("NANOGPT_API_KEY", "a b").is_err());
        assert!(store.delete("PATH").is_err());
    }

    #[test]
    fn private_secrets_stay_out_of_env_and_status() {
        let dir = tempfile::tempdir().unwrap();
        let store = KeyStore::file(dir.path().join("keys.json"));
        store.set_names(vec!["NANOGPT_API_KEY".into()]);
        store.set_private("oauth.chatgpt", "{\"a\":1}").unwrap();
        assert_eq!(
            store.get_private("oauth.chatgpt").unwrap().as_deref(),
            Some("{\"a\":1}")
        );
        assert!(store.env().unwrap().is_empty());
        assert!(store.set("oauth.chatgpt", "x").is_err());
        store.delete_private("oauth.chatgpt").unwrap();
        assert_eq!(store.get_private("oauth.chatgpt").unwrap(), None);
    }

    #[test]
    fn redacts_known_values() {
        let s = vec!["sk-secret".to_owned()];
        assert_eq!(redact_with("key=sk-secret end", &s), "key=[REDACTED] end");
    }
}
