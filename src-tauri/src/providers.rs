//! Provider packages: one folder per provider, discovered at startup (built-in ones from the app
//! resources, the user's own from `<app-data>/providers/`, a user folder replacing a built-in one of
//! the same name). Every YAML file is validated against `config/schemas/`; a broken package is
//! listed as invalid with its reasons and never blocks the start. No provider id appears in code.

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::LazyLock,
};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::catalog::CatalogDef;

const PROVIDER_SCHEMA: &str = include_str!("../../config/schemas/provider.schema.json");
const CATALOG_SCHEMA: &str = include_str!("../../config/schemas/catalog.schema.json");
const OVERRIDE_SCHEMA: &str = include_str!("../../config/schemas/override.schema.json");
const LLM_SCHEMA: &str = include_str!("../../config/schemas/llm.schema.json");
const TRAINING_SCHEMA: &str = include_str!("../../config/schemas/training.schema.json");

static VALIDATORS: LazyLock<[jsonschema::Validator; 5]> = LazyLock::new(|| {
    [
        PROVIDER_SCHEMA,
        CATALOG_SCHEMA,
        OVERRIDE_SCHEMA,
        LLM_SCHEMA,
        TRAINING_SCHEMA,
    ]
    .map(|s| {
        jsonschema::draft202012::new(&serde_json::from_str(s).expect("schema is JSON"))
            .expect("schema compiles")
    })
});

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub id: String,
    pub name: String,
    pub logo: Option<String>,
    pub docs: String,
    pub terms: Option<String>,
    pub capabilities: Vec<String>,
    pub content: Option<String>,
    pub auth: Auth,
    #[serde(default)]
    pub hosts: Vec<String>,
    pub signup: Option<Signup>,
    #[serde(default, alias = "router_spec")]
    pub router_spec: Option<String>,
    #[serde(default, alias = "dev_only")]
    pub dev_only: bool,
    /// One of the required providers, listed first in onboarding.
    #[serde(default)]
    pub required: bool,
    /// Built from public docs without a real key.
    #[serde(default)]
    pub untested: bool,
    pub balance: Option<Balance>,
    /// A free request that only succeeds with a valid key (onboarding's key check).
    #[serde(default, alias = "key_check")]
    pub key_check: Option<KeyCheck>,
    pub lora: Option<LoraPolicy>,
    pub local: Option<LocalSpec>,
    /// Pointers into the provider's poll response (router debug trace) for real progress fields.
    #[serde(default)]
    pub progress: Option<serde_json::Value>,
    /// How the provider takes reference images when it has a size limit for inline (data URI) files.
    #[serde(default)]
    pub references: Option<ReferencePolicy>,
}

/// provider.yaml `lora.import`: `POST url {url, token?}` with the key; `result` points at the reference.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct LoraImport {
    pub url: String,
    pub result: String,
}

/// provider.yaml `references`: images larger than `max_inline_bytes` go as a downscaled JPEG.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ReferencePolicy {
    pub max_inline_bytes: u64,
}

/// provider.yaml `local`: a server the user runs; its URL comes from Settings › Local.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSpec {
    pub api: String,
    /// `comfyui`: env var of the server URL for the router spec.
    #[serde(default, alias = "url_env")]
    pub url_env: Option<String>,
    #[serde(default, alias = "default_url")]
    pub default_url: Option<String>,
    /// `comfyui`: env var of Ecru's websocket client id (`client_id` in the router spec's submit).
    #[serde(default, alias = "client_env")]
    pub client_env: Option<String>,
    /// `command`: default program (e.g. `python`) and the file the configured folder must hold.
    #[serde(default)]
    pub program: Option<String>,
    #[serde(default)]
    pub entry: Option<String>,
}

/// provider.yaml `lora`: how the provider takes LoRA weights beyond plain links.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct LoraPolicy {
    /// Local `.safetensors` files can go through the router's `[upload]` (spicy://f/… etc.).
    #[serde(default)]
    pub upload: bool,
    /// How long an uploaded reference stays valid; Ecru uploads again before it runs out.
    pub upload_ttl_secs: Option<u64>,
    /// `server`: LoRAs are file names on the provider's own server (ComfyUI `models/loras`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<String>,
    /// Server-side import of private links with a one-time token (SpicyAPI `POST /api/v1/files/import`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub import: Option<LoraImport>,
}

/// provider.yaml `balance`: a free request that returns the account balance in USD.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Balance {
    pub url: String,
    #[serde(default = "get")]
    pub method: String,
    /// JSON Pointer to the USD balance (number or decimal string).
    pub value: String,
    /// Header for the key when this route wants another one than `auth.header`; no prefix.
    pub header: Option<String>,
    /// USD = value / divisor, for answers in smaller units.
    pub divisor: Option<f64>,
}

/// provider.yaml `key_check`: any 2xx answer means the key works.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct KeyCheck {
    pub url: String,
}

fn get() -> String {
    "GET".into()
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Auth {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub env: Vec<String>,
    /// Optional secrets the key store keeps for the package; never the provider key.
    #[serde(default, alias = "optional_env")]
    pub optional_env: Vec<String>,
    pub header: Option<String>,
    pub prefix: Option<String>,
    /// `type: oauth`: the browser sign-in (oauth.rs).
    #[serde(default)]
    pub oauth: Option<crate::oauth::OAuthSpec>,
}

impl Auth {
    /// `(header, value)` carrying `key`, as declared in provider.yaml.
    pub fn header_for(&self, key: &str) -> (String, String) {
        let header = self
            .header
            .clone()
            .unwrap_or_else(|| "Authorization".into());
        let prefix = self.prefix.clone().unwrap_or_else(|| {
            if header.eq_ignore_ascii_case("authorization") {
                "Bearer ".into()
            } else {
                String::new()
            }
        });
        (header, format!("{prefix}{key}"))
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Signup {
    pub url: String,
    #[serde(default)]
    pub affiliate: bool,
    /// Where the UI shows "Recommended" ("media", "text"); filled from `config/affiliates.yaml`.
    #[serde(default, skip_deserializing, rename = "recommendIn")]
    pub recommend_in: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    Builtin,
    User,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum RouterSpec {
    /// Own `router.toml`, checked offline by the pinned router and copied to its home.
    Package {
        #[serde(skip)]
        file: PathBuf,
    },
    /// The pinned router ships a spec with this key.
    Builtin,
    None,
    Invalid {
        error: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CatalogKind {
    /// `catalog.yaml` with `models`.
    Static,
    /// `catalog.yaml` with `sources`, run by the Rust core.
    Declarative,
    /// Bundled `catalog.ts`, run in the frontend through `provider_fetch`.
    Script,
    /// `workflows/` templates of a `local.api: comfyui` package, typed by the server's /object_info.
    Workflows,
    None,
}

#[derive(Debug, Clone)]
pub struct Package {
    pub id: String,
    pub dir: PathBuf,
    pub origin: Origin,
    pub manifest: Option<Manifest>,
    pub catalog: Option<CatalogDef>,
    pub catalog_kind: CatalogKind,
    /// Validated `overrides/*.yaml`, sorted by file name; applied by the frontend translation.
    pub overrides: Vec<Value>,
    /// Validated `llm.yaml` (text models for the prompt AI, Phase 5); shown only, no client yet.
    pub llm: Option<Value>,
    /// Validated `training.yaml`: LoRA trainers (Phase 7).
    pub training: Option<Value>,
    /// ComfyUI workflow templates (`workflows/*.yaml`).
    pub workflows: Vec<crate::comfyui::Template>,
    pub router: RouterSpec,
    /// Reasons the package is unusable or partly ignored. Empty = valid.
    pub errors: Vec<String>,
    /// Workflow templates that were skipped (the package stays valid).
    pub template_errors: Vec<String>,
}

impl Package {
    /// Imported templates from `<app data>/providers/<id>/workflows/`; same id replaces a bundled one.
    pub fn add_user_templates(&mut self, dir: &Path) {
        if self.catalog_kind != CatalogKind::Workflows && self.workflows.is_empty() {
            let is_comfy = self
                .manifest
                .as_ref()
                .and_then(|m| m.local.as_ref())
                .is_some_and(|l| l.api == "comfyui");
            if !is_comfy {
                return;
            }
        }
        let (list, errs) = crate::comfyui::load_templates(dir);
        self.template_errors
            .extend(errs.into_iter().map(|e| format!("{}: {e}", dir.display())));
        for t in list {
            self.workflows.retain(|x| x.id != t.id);
            self.workflows.push(t);
        }
        if !self.workflows.is_empty() && self.catalog_kind == CatalogKind::None {
            self.catalog_kind = CatalogKind::Workflows;
        }
    }

    pub fn is_valid(&self) -> bool {
        self.errors.is_empty() && self.manifest.is_some()
    }

    pub fn key_names(&self) -> &[String] {
        match &self.manifest {
            Some(m) if self.is_valid() => &m.auth.env,
            _ => &[],
        }
    }

    /// Every name the key store keeps for the package: the keys, then the optional secrets.
    pub fn secret_names(&self) -> Vec<String> {
        match &self.manifest {
            Some(m) if self.is_valid() => m
                .auth
                .env
                .iter()
                .chain(&m.auth.optional_env)
                .cloned()
                .collect(),
            _ => Vec::new(),
        }
    }
}

/// What Settings › Providers shows for one package.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    pub id: String,
    pub name: String,
    pub origin: Origin,
    pub path: String,
    pub docs: Option<String>,
    pub terms: Option<String>,
    pub capabilities: Vec<String>,
    pub auth: Option<String>,
    pub keys: Vec<crate::keys::KeyStatus>,
    pub signup: Option<Signup>,
    pub required: bool,
    pub untested: bool,
    pub dev_only: bool,
    pub router_spec: RouterSpec,
    pub catalog: CatalogKind,
    pub quote: Option<Value>,
    /// provider.yaml declares a balance request (`provider_balance`).
    pub balance: bool,
    /// A free key check exists (balance or `key_check`).
    pub key_check: bool,
    /// provider.yaml `lora`: LoRA upload policy.
    pub lora: Option<LoraPolicy>,
    /// provider.yaml `references`: inline size limit for reference images.
    pub references: Option<ReferencePolicy>,
    pub overrides: Vec<Value>,
    pub content: Option<String>,
    pub llm: Option<Value>,
    /// training.yaml: LoRA trainers.
    pub training: Option<Value>,
    /// provider.yaml `local`: a server the user runs (Settings › Local).
    pub local: Option<LocalSpec>,
    pub workflows: usize,
    pub errors: Vec<String>,
    pub warnings: Vec<String>,
}

impl Package {
    pub fn info(&self, stored: &[String]) -> ProviderInfo {
        let m = self.manifest.as_ref();
        ProviderInfo {
            id: self.id.clone(),
            name: m.map_or_else(|| self.id.clone(), |m| m.name.clone()),
            origin: self.origin,
            path: self.dir.to_string_lossy().into_owned(),
            docs: m.map(|m| m.docs.clone()),
            terms: m.and_then(|m| m.terms.clone()),
            capabilities: m.map(|m| m.capabilities.clone()).unwrap_or_default(),
            auth: m.map(|m| m.auth.kind.clone()),
            keys: self
                .secret_names()
                .iter()
                .map(|n| crate::keys::KeyStatus {
                    optional: !self.key_names().contains(n),
                    name: n.clone(),
                    set: stored.contains(n),
                })
                .collect(),
            signup: m
                .and_then(|m| m.signup.as_ref())
                .map(|s| crate::affiliates::resolve(&self.id, s)),
            required: m.is_some_and(|m| m.required),
            untested: m.is_some_and(|m| m.untested),
            dev_only: m.is_some_and(|m| m.dev_only),
            router_spec: self.router.clone(),
            catalog: self.catalog_kind,
            quote: self.catalog.as_ref().and_then(|c| c.quote.clone()),
            balance: m.is_some_and(|m| m.balance.is_some()),
            key_check: m.is_some_and(|m| m.balance.is_some() || m.key_check.is_some()),
            lora: m.and_then(|m| m.lora.clone()),
            references: m.and_then(|m| m.references.clone()),
            overrides: self.overrides.clone(),
            content: m.and_then(|m| m.content.clone()),
            llm: self.llm.clone(),
            training: self.training.clone(),
            local: m.and_then(|m| m.local.clone()),
            workflows: self.workflows.len(),
            errors: self.errors.clone(),
            warnings: self.template_errors.clone(),
        }
    }
}

/// Runs `ai-media-router spec check` on a `router.toml`; returns the spec's `key` or the error.
pub type SpecCheck<'a> = &'a dyn Fn(&Path) -> Result<String, String>;

#[derive(Debug, Default)]
pub struct Registry {
    pub packages: Vec<Package>,
}

impl Registry {
    /// `include_dev` admits `dev_only` packages (debug builds, tests).
    pub fn discover(builtin: &Path, user: &Path, include_dev: bool, check: SpecCheck) -> Self {
        let mut found: BTreeMap<String, (PathBuf, Origin)> = BTreeMap::new();
        // A user folder with only `workflows/` (imported ComfyUI templates) adds to the package of the
        // same name instead of replacing it.
        let mut overlays: BTreeMap<String, PathBuf> = BTreeMap::new();
        for (root, origin) in [(builtin, Origin::Builtin), (user, Origin::User)] {
            let Ok(dirs) = std::fs::read_dir(root) else {
                continue;
            };
            for entry in dirs.flatten() {
                if entry.file_type().is_ok_and(|t| t.is_dir())
                    && let Some(name) = entry.file_name().to_str()
                    && !name.starts_with('.')
                {
                    let path = entry.path();
                    if origin == Origin::User
                        && !path.join("provider.yaml").exists()
                        && found.contains_key(name)
                    {
                        overlays.insert(name.to_owned(), path);
                        continue;
                    }
                    found.insert(name.to_owned(), (path, origin));
                }
            }
        }
        let packages = found
            .into_iter()
            .filter_map(|(id, (dir, origin))| {
                let mut pkg = load(&id, &dir, origin, check);
                if let Some(extra) = overlays.get(&id) {
                    pkg.add_user_templates(extra);
                }
                let dev = pkg.manifest.as_ref().is_some_and(|m| m.dev_only);
                (include_dev || !dev).then_some(pkg)
            })
            .collect();
        Self { packages }
    }

    pub fn get(&self, id: &str) -> Option<&Package> {
        self.packages.iter().find(|p| p.id == id)
    }

    /// Env var names of every valid package's keys: the only names the key store accepts.
    pub fn key_names(&self) -> Vec<String> {
        let mut names: Vec<String> = self
            .packages
            .iter()
            .flat_map(|p| p.secret_names())
            .collect();
        names.sort();
        names.dedup();
        names
    }

    /// Mirrors the valid packages' `router.toml` into `<router home>/providers/<id>.toml` and
    /// removes every other spec there (Ecru owns that home). Returns whether anything changed.
    pub fn sync_router_specs(&self, router_home: &Path) -> std::io::Result<bool> {
        let dir = router_home.join("providers");
        std::fs::create_dir_all(&dir)?;
        let mut changed = false;
        let mut keep = Vec::new();
        for p in &self.packages {
            let RouterSpec::Package { file } = &p.router else {
                continue;
            };
            let text = std::fs::read(file)?;
            let dest = dir.join(format!("{}.toml", p.id));
            if std::fs::read(&dest).ok().as_deref() != Some(&text[..]) {
                std::fs::write(&dest, &text)?;
                changed = true;
            }
            keep.push(dest);
        }
        for entry in std::fs::read_dir(&dir)?.flatten() {
            let path = entry.path();
            if path.extension().is_some_and(|e| e == "toml") && !keep.contains(&path) {
                std::fs::remove_file(&path)?;
                changed = true;
            }
        }
        Ok(changed)
    }
}

fn read_yaml(path: &Path) -> Result<Option<Value>, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => serde_yaml_ng::from_str::<Value>(&text)
            .map(Some)
            .map_err(|e| format!("{}: {e}", file_name(path))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{}: {e}", file_name(path))),
    }
}

fn file_name(path: &Path) -> String {
    let parent = path
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .filter(|n| *n == "overrides");
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("?");
    parent.map_or_else(|| name.to_owned(), |p| format!("{p}/{name}"))
}

/// Schema errors as `file: /pointer: message`, at most five.
fn validate(which: usize, value: &Value, path: &Path) -> Vec<String> {
    VALIDATORS[which]
        .iter_errors(value)
        .take(5)
        .map(|e| {
            let at = e.instance_path().to_string();
            let at = if at.is_empty() { "/".into() } else { at };
            format!("{}: {at}: {e}", file_name(path))
        })
        .collect()
}

fn load(id: &str, dir: &Path, origin: Origin, check: SpecCheck) -> Package {
    let mut pkg = Package {
        id: id.to_owned(),
        dir: dir.to_owned(),
        origin,
        manifest: None,
        catalog: None,
        catalog_kind: CatalogKind::None,
        overrides: Vec::new(),
        llm: None,
        training: None,
        workflows: Vec::new(),
        router: RouterSpec::None,
        errors: Vec::new(),
        template_errors: Vec::new(),
    };

    let manifest_path = dir.join("provider.yaml");
    match read_yaml(&manifest_path) {
        Ok(None) => pkg.errors.push("provider.yaml is missing".into()),
        Err(e) => pkg.errors.push(e),
        Ok(Some(v)) => {
            let errs = validate(0, &v, &manifest_path);
            if errs.is_empty() {
                match serde_json::from_value::<Manifest>(v) {
                    Ok(m) if m.id != id => pkg.errors.push(format!(
                        "provider.yaml: id `{}` must equal the folder name `{id}`",
                        m.id
                    )),
                    Ok(m) => pkg.manifest = Some(m),
                    Err(e) => pkg.errors.push(format!("provider.yaml: {e}")),
                }
            } else {
                pkg.errors.extend(errs);
            }
        }
    }

    let catalog_path = dir.join("catalog.yaml");
    match read_yaml(&catalog_path) {
        Ok(None) => {}
        Err(e) => pkg.errors.push(e),
        Ok(Some(v)) => {
            let errs = validate(1, &v, &catalog_path);
            if errs.is_empty() {
                match serde_json::from_value::<CatalogDef>(v) {
                    Ok(def) => {
                        pkg.catalog_kind = if !def.sources.is_empty() {
                            CatalogKind::Declarative
                        } else if !def.models.is_empty() {
                            CatalogKind::Static
                        } else {
                            // Only a `quote`: the models come from a bundled catalog.ts.
                            CatalogKind::None
                        };
                        if let Some(m) = &pkg.manifest {
                            for src in &def.sources {
                                let detail = src.detail.as_ref().map(|d| d.url_for("x"));
                                for url in std::iter::once(&src.url).chain(&detail) {
                                    if let Err(e) = crate::catalog::allowed_url(m, url) {
                                        pkg.errors.push(format!("catalog.yaml: {e}"));
                                    }
                                }
                            }
                        }
                        pkg.catalog = Some(def);
                    }
                    Err(e) => pkg.errors.push(format!("catalog.yaml: {e}")),
                }
            } else {
                pkg.errors.extend(errs);
            }
        }
    }
    if dir.join("catalog.ts").is_file() {
        if origin == Origin::User {
            // User packages are data only: Ecru never runs code it did not ship.
            pkg.errors
                .push("catalog.ts is ignored in user packages; use catalog.yaml".into());
        } else if pkg.catalog_kind == CatalogKind::None {
            pkg.catalog_kind = CatalogKind::Script;
        }
    }

    let mut files: Vec<PathBuf> = std::fs::read_dir(dir.join("overrides"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "yaml" || e == "yml"))
        .collect();
    files.sort();
    for path in files {
        match read_yaml(&path) {
            Ok(Some(v)) => {
                let errs = validate(2, &v, &path);
                if errs.is_empty() {
                    pkg.overrides.push(v);
                } else {
                    pkg.errors.extend(errs);
                }
            }
            Ok(None) => {}
            Err(e) => pkg.errors.push(e),
        }
    }

    let llm_path = dir.join("llm.yaml");
    match read_yaml(&llm_path) {
        Ok(None) => {}
        Err(e) => pkg.errors.push(e),
        Ok(Some(v)) => {
            let mut errs = validate(3, &v, &llm_path);
            if let (true, Some(m)) = (errs.is_empty(), &pkg.manifest) {
                errs = llm_errors(&v, m);
            }
            if errs.is_empty() {
                pkg.llm = Some(v);
            } else {
                pkg.errors.extend(errs);
            }
        }
    }

    let training_path = dir.join("training.yaml");
    match read_yaml(&training_path) {
        Ok(None) => {}
        Err(e) => pkg.errors.push(e),
        Ok(Some(v)) => {
            let mut errs = validate(4, &v, &training_path);
            if let (true, Some(m)) = (errs.is_empty(), &pkg.manifest) {
                errs = training_errors(&v, m);
            }
            if errs.is_empty() {
                pkg.training = Some(v);
            } else {
                pkg.errors.extend(errs);
            }
        }
    }

    if pkg
        .manifest
        .as_ref()
        .and_then(|m| m.local.as_ref())
        .is_some_and(|l| l.api == "comfyui")
    {
        let (list, errs) = crate::comfyui::load_templates(dir);
        // A broken template is skipped with its reason; the others stay usable.
        for e in errs {
            log::warn!("provider package {id}: {e}");
            pkg.template_errors.push(e);
        }
        if !list.is_empty() && pkg.catalog_kind == CatalogKind::None {
            pkg.catalog_kind = CatalogKind::Workflows;
        }
        pkg.workflows = list;
    }

    let declared = pkg.manifest.as_ref().and_then(|m| m.router_spec.as_deref());
    let toml = dir.join("router.toml");
    pkg.router = if declared == Some("builtin") {
        RouterSpec::Builtin
    } else if toml.is_file() {
        match check(&toml) {
            Ok(key) if key == id => RouterSpec::Package { file: toml },
            Ok(key) => RouterSpec::Invalid {
                error: format!("router.toml: key `{key}` must equal the folder name `{id}`"),
            },
            Err(e) => RouterSpec::Invalid {
                error: format!("router.toml: {e}"),
            },
        }
    } else if declared.is_some() {
        RouterSpec::Invalid {
            error: "router.toml is missing".into(),
        }
    } else {
        RouterSpec::None
    };
    if let RouterSpec::Invalid { error } = &pkg.router {
        pkg.errors.push(error.clone());
    }
    pkg
}

/// `llm.yaml` may only send the key to declared hosts and only use a declared key name.
fn llm_errors(llm: &Value, m: &Manifest) -> Vec<String> {
    let mut errs = Vec::new();
    if let Some(env) = llm["key_env"].as_str()
        && !m.auth.env.iter().any(|e| e == env)
    {
        errs.push(format!(
            "llm.yaml: key_env `{env}` is not listed in provider.yaml auth.env"
        ));
    }
    let oauth = m.auth.oauth.as_ref();
    if llm["api"] == "openai-responses" && oauth.is_none() {
        errs.push("llm.yaml: api `openai-responses` needs provider.yaml auth.type `oauth`".into());
    }
    for url in [
        llm["base_url"].as_str(),
        llm["models"]["url"].as_str(),
        oauth.map(|o| o.issuer.as_str()),
        oauth.map(|o| o.resource.as_str()),
    ]
    .into_iter()
    .flatten()
    {
        if let Err(e) = crate::catalog::allowed_url(m, url) {
            errs.push(format!("llm.yaml: {e}"));
        }
    }
    errs
}

/// `training.yaml` sends the key only to declared hosts (status and result URLs are checked when a
/// run returns them).
fn training_errors(t: &Value, m: &Manifest) -> Vec<String> {
    let mut errs = Vec::new();
    for tr in t["trainers"].as_array().into_iter().flatten() {
        for url in [
            tr["dataset"]["upload"]["url"].as_str(),
            tr["submit"]["url"].as_str(),
        ]
        .into_iter()
        .flatten()
        {
            if let Err(e) = crate::catalog::allowed_url(m, url) {
                errs.push(format!("training.yaml: {e}"));
            }
        }
        if tr.get("pod").is_some() && t.get("pod_api").is_none() {
            errs.push(format!(
                "training.yaml: {} runs on a pod but there is no pod_api",
                tr["id"].as_str().unwrap_or("a trainer")
            ));
        }
        for name in ["env_keys", "needs_env"]
            .iter()
            .flat_map(|k| tr["pod"][k].as_array().into_iter().flatten())
            .filter_map(Value::as_str)
        {
            if !m
                .auth
                .optional_env
                .iter()
                .chain(&m.auth.env)
                .any(|n| n == name)
            {
                errs.push(format!(
                    "training.yaml: {name} is not in provider.yaml auth.optional_env"
                ));
            }
        }
    }
    let api = &t["pod_api"];
    for url in ["create", "get", "terminate", "list", "gpus_live"]
        .iter()
        .filter_map(|k| api[k]["url"].as_str())
    {
        if let Err(e) = crate::catalog::allowed_url(m, url) {
            errs.push(format!("training.yaml pod_api: {e}"));
        }
    }
    errs
}

/// The pinned router's offline `spec check` in a throwaway home (no network, no keys).
pub fn router_spec_check(binary: &Path) -> impl Fn(&Path) -> Result<String, String> + '_ {
    move |file: &Path| {
        let home = std::env::temp_dir().join(format!("ecru-spec-{}", uuid::Uuid::new_v4()));
        let mut cmd = std::process::Command::new(binary);
        cmd.args(["spec", "check", "_", "--file"])
            .arg(file)
            .env("AI_MEDIA_ROUTER_HOME", &home)
            .stdin(std::process::Stdio::null());
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(
            &mut cmd,
            crate::sidecar::CREATE_NO_WINDOW,
        );
        let out = cmd.output();
        let _ = std::fs::remove_dir_all(&home);
        let out = out.map_err(|e| format!("cannot run the router's spec check: {e}"))?;
        let v: Value = serde_json::from_slice(&out.stdout).map_err(|_| {
            format!(
                "spec check failed: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            )
        })?;
        if v["valid"] == true {
            Ok(v["key"].as_str().unwrap_or_default().to_owned())
        } else {
            Err(v["error"].as_str().unwrap_or("invalid").trim().to_owned())
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub fn repo_providers() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../providers")
    }

    pub fn router_binary() -> PathBuf {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(format!(
            "binaries/ai-media-router-{}{}",
            env!("TARGET_TRIPLE"),
            std::env::consts::EXE_SUFFIX
        ));
        assert!(path.is_file(), "run `pnpm fetch-router` first");
        path
    }

    fn write(dir: &Path, file: &str, text: &str) {
        let path = dir.join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    /// A package with nothing loaded, for tests that build the manifest themselves.
    pub fn empty_package(id: &str) -> Package {
        Package {
            id: id.to_owned(),
            dir: PathBuf::new(),
            origin: Origin::Builtin,
            manifest: None,
            catalog: None,
            catalog_kind: CatalogKind::None,
            overrides: Vec::new(),
            llm: None,
            training: None,
            workflows: Vec::new(),
            router: RouterSpec::None,
            errors: Vec::new(),
            template_errors: Vec::new(),
        }
    }

    const MINIMAL: &str = "id: demo\nname: Demo\ndocs: https://demo.test\ncapabilities: [image]\nauth: { type: key, env: [DEMO_API_KEY] }\n";

    #[test]
    fn repo_packages_are_valid() {
        let bin = router_binary();
        let check = router_spec_check(&bin);
        let reg = Registry::discover(&repo_providers(), Path::new("/nonexistent"), true, &check);
        let ids: Vec<&str> = reg.packages.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(
            ids,
            [
                "ai302",
                "anthropic",
                "apimart",
                "bfl",
                "byteplus",
                "chatgpt",
                "civitai",
                "claude-code",
                "cometapi",
                "comfyui-local",
                "deepinfra",
                "deepseek",
                "fal",
                "gemini",
                "groq",
                "huggingface",
                "ideogram",
                "kie",
                "kling",
                "lmstudio",
                "local-ai-toolkit",
                "ltx",
                "luma",
                "makernice",
                "minimax",
                "mistral",
                "mock",
                "mock-live",
                "nanogpt",
                "novita",
                "ollama",
                "openai",
                "openrouter",
                "piapi",
                "pixverse",
                "pollo",
                "recraft",
                "replicate",
                "runpod",
                "runware",
                "runway",
                "segmind",
                "spicyapi",
                "together",
                "venice",
                "vercel",
                "vidu",
                "wavespeed",
                "xai",
            ]
        );
        for p in &reg.packages {
            assert!(p.is_valid(), "{}: {:?}", p.id, p.errors);
        }
        assert_eq!(reg.get("openrouter").unwrap().router, RouterSpec::Builtin);
        let fal = reg.get("fal").unwrap();
        assert_eq!(
            (fal.router.clone(), fal.catalog_kind),
            (RouterSpec::Builtin, CatalogKind::Static)
        );
        let trainers = fal.training.as_ref().unwrap()["trainers"]
            .as_array()
            .unwrap();
        assert_eq!(trainers.len(), 7);
        assert!(
            trainers.iter().all(|x| x["bases"].is_array()),
            "every fal trainer names the base it trains"
        );
        assert!(!fal.manifest.as_ref().unwrap().lora.as_ref().unwrap().upload);
        assert!(
            reg.get("spicyapi").unwrap().training.is_none(),
            "SpicyAPI has no trainer"
        );
        assert_eq!(
            reg.get("openrouter").unwrap().catalog_kind,
            CatalogKind::Script
        );
        assert_eq!(
            reg.get("spicyapi").unwrap().catalog_kind,
            CatalogKind::Declarative
        );
        assert!(matches!(
            reg.get("spicyapi").unwrap().router,
            RouterSpec::Package { .. }
        ));
        let comfy = reg.get("comfyui-local").unwrap();
        assert_eq!(comfy.catalog_kind, CatalogKind::Workflows);
        assert!(matches!(comfy.router, RouterSpec::Package { .. }));
        assert!(
            comfy.template_errors.is_empty(),
            "{:?}",
            comfy.template_errors
        );
        assert_eq!(comfy.workflows.len(), 13);
        assert_eq!(comfy.manifest.as_ref().unwrap().auth.kind, "none");
        let toolkit = reg.get("local-ai-toolkit").unwrap();
        assert!(toolkit.errors.is_empty(), "{:?}", toolkit.errors);
        assert_eq!(
            toolkit.training.as_ref().unwrap()["engines"],
            serde_json::json!(["ai-toolkit"]),
            "no per-model trainer list"
        );
        assert_eq!(toolkit.router, RouterSpec::None);
        // Every engine a package lists exists in engines/.
        let root = repo_providers().join("../engines");
        let engines = crate::engines::Engines::load(&root, Path::new("/none"));
        for p in &reg.packages {
            for e in p
                .training
                .as_ref()
                .and_then(|t| t["engines"].as_array())
                .into_iter()
                .flatten()
            {
                assert!(
                    engines.engines.contains_key(e.as_str().unwrap()),
                    "{}: {e}",
                    p.id
                );
            }
        }
        let pod = reg.get("runpod").unwrap();
        assert!(pod.errors.is_empty(), "{:?}", pod.errors);
        assert_eq!(pod.router, RouterSpec::None);
        assert_eq!(
            pod.key_names(),
            ["RUNPOD_API_KEY"],
            "HF_TOKEN is never the key"
        );
        assert_eq!(
            pod.secret_names(),
            ["RUNPOD_API_KEY", "HF_TOKEN", "CIVITAI_API_KEY"]
        );
        assert_eq!(
            pod.training.as_ref().unwrap()["engines"],
            serde_json::json!(["ai-toolkit", "musubi-tuner"])
        );
        assert_eq!(
            reg.key_names(),
            [
                "AI302_API_KEY",
                "AI_GATEWAY_API_KEY",
                "ANTHROPIC_API_KEY",
                "APIMART_API_KEY",
                "BFL_API_KEY",
                "BYTEPLUS_API_KEY",
                "CIVITAI_API_KEY",
                "COMETAPI_API_KEY",
                "COMFYUI_TOKEN",
                "DEEPINFRA_API_KEY",
                "DEEPSEEK_API_KEY",
                "FAL_KEY",
                "GEMINI_API_KEY",
                "GROQ_API_KEY",
                "HF_TOKEN",
                "IDEOGRAM_API_KEY",
                "KIE_API_KEY",
                "KLING_API_KEY",
                "LTX_API_KEY",
                "LUMA_API_KEY",
                "MAKERNICE_API_KEY",
                "MINIMAX_API_KEY",
                "MISTRAL_API_KEY",
                "MOCK_API_KEY",
                "NANOGPT_API_KEY",
                "NOVITA_API_KEY",
                "OPENAI_API_KEY",
                "OPENROUTER_API_KEY",
                "PIAPI_API_KEY",
                "PIXVERSE_API_KEY",
                "POLLO_API_KEY",
                "RECRAFT_API_TOKEN",
                "REPLICATE_API_TOKEN",
                "RUNPOD_API_KEY",
                "RUNWARE_API_KEY",
                "RUNWAYML_API_SECRET",
                "SEGMIND_API_KEY",
                "SPICYAPI_API_KEY",
                "TOGETHER_API_KEY",
                "VENICE_API_KEY",
                "VIDU_API_KEY",
                "WAVESPEED_API_KEY",
                "XAI_API_KEY",
            ]
        );
        for id in [
            "openrouter",
            "spicyapi",
            "nanogpt",
            "novita",
            "openai",
            "ollama",
            "lmstudio",
            "anthropic",
            "chatgpt",
            "claude-code",
            "deepinfra",
            "deepseek",
            "groq",
            "huggingface",
            "mistral",
            "together",
            "venice",
            "vercel",
        ] {
            let pkg = reg.get(id).unwrap();
            assert!(pkg.errors.is_empty(), "{id}: {:?}", pkg.errors);
            let llm = pkg.llm.as_ref().expect("llm.yaml");
            assert!(llm["default_model"].is_string(), "{id}");
        }

        let release =
            Registry::discover(&repo_providers(), Path::new("/nonexistent"), false, &check);
        assert!(
            release.get("mock").is_none(),
            "dev_only package in a release build"
        );
    }

    #[test]
    fn user_package_replaces_builtin_and_broken_ones_are_listed() {
        let tmp = tempfile::tempdir().unwrap();
        let (builtin, user) = (tmp.path().join("builtin"), tmp.path().join("user"));
        write(&builtin.join("demo"), "provider.yaml", MINIMAL);
        write(
            &user.join("demo"),
            "provider.yaml",
            &MINIMAL.replace("name: Demo", "name: Mine"),
        );
        write(&user.join("broken"), "provider.yaml", "id: broken\nname: [");
        write(
            &user.join("wrongid"),
            "provider.yaml",
            &MINIMAL.replace("id: demo", "id: other"),
        );
        write(
            &user.join("evil"),
            "provider.yaml",
            &MINIMAL
                .replace("id: demo", "id: evil")
                .replace("DEMO_API_KEY", "DYLD_INSERT_LIBRARIES"),
        );
        write(
            &user.join("script"),
            "provider.yaml",
            &MINIMAL.replace("id: demo", "id: script"),
        );
        write(&user.join("script"), "catalog.ts", "export {}");
        std::fs::create_dir_all(user.join("empty")).unwrap();

        let reg = Registry::discover(&builtin, &user, false, &|_| Ok("x".into()));
        let demo = reg.get("demo").unwrap();
        assert_eq!(demo.origin, Origin::User);
        assert_eq!(demo.manifest.as_ref().unwrap().name, "Mine");
        assert!(demo.is_valid());

        let err = |id: &str| reg.get(id).unwrap().errors.join("\n");
        assert!(err("broken").contains("provider.yaml"), "{}", err("broken"));
        assert!(err("wrongid").contains("must equal the folder name"));
        assert!(err("evil").contains("/auth/env/0"), "{}", err("evil"));
        assert!(err("script").contains("catalog.ts is ignored"));
        assert!(err("empty").contains("provider.yaml is missing"));
        // Only valid packages contribute key names.
        assert_eq!(reg.key_names(), ["DEMO_API_KEY"]);
    }

    #[test]
    fn invalid_catalog_override_and_router_spec_are_reported() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("demo");
        write(&dir, "provider.yaml", MINIMAL);
        write(&dir, "catalog.yaml", "sources: [{ url: x }]\n");
        write(&dir, "overrides/a.yaml", "content: explicit\n");
        write(&dir, "router.toml", "key = 'demo'\n");
        let reg = Registry::discover(tmp.path(), Path::new("/none"), false, &|_| {
            Err("missing field `base_url`".into())
        });
        let errors = reg.get("demo").unwrap().errors.join("\n");
        assert!(errors.contains("catalog.yaml: /sources/0"), "{errors}");
        assert!(
            errors.contains("overrides/a.yaml: /: \"match\" is a required property"),
            "{errors}"
        );
        assert!(
            errors.contains("router.toml: missing field `base_url`"),
            "{errors}"
        );
    }

    #[test]
    fn training_yaml_sends_the_key_only_to_declared_hosts() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("demo");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("provider.yaml"),
            format!("{MINIMAL}hosts: [api.demo.test]\n"),
        )
        .unwrap();
        let trainer = |submit: &str| {
            format!(
                "trainers:\n  - id: t\n    name: T\n    base_family: flux.1\n    min_images: 4\n    price: {{ usd: 2, per: run }}\n    dataset: {{ upload: {{ url: https://api.demo.test/up, upload_url: /u, file_url: /f }} }}\n    submit: {{ url: {submit}, body: {{}}, request_id: /id }}\n    status: {{ url: \"{{{{status_url}}}}\", state: /s, done: [ok] }}\n    result: {{ url: \"{{{{response_url}}}}\", lora_url: /l }}\n"
            )
        };
        let check = |_: &Path| Ok("demo".to_string());
        std::fs::write(
            dir.join("training.yaml"),
            trainer("https://api.demo.test/run"),
        )
        .unwrap();
        let reg = Registry::discover(Path::new("/nonexistent"), tmp.path(), false, &check);
        let pkg = reg.get("demo").unwrap();
        assert!(pkg.errors.is_empty(), "{:?}", pkg.errors);
        assert!(pkg.training.is_some());
        std::fs::write(dir.join("training.yaml"), trainer("https://evil.test/run")).unwrap();
        let reg = Registry::discover(Path::new("/nonexistent"), tmp.path(), false, &check);
        let pkg = reg.get("demo").unwrap();
        assert!(pkg.training.is_none());
        assert!(
            pkg.errors.iter().any(|e| e.contains("evil.test")),
            "{:?}",
            pkg.errors
        );
    }

    #[test]
    fn llm_yaml_is_validated_against_hosts_and_key_names() {
        let tmp = tempfile::tempdir().unwrap();
        let manifest = format!("{MINIMAL}hosts: [api.demo.test, localhost:11434]\n");
        let llm = "api: openai\nbase_url: https://api.demo.test/v1\nkey_env: DEMO_API_KEY\nmodels: { url: https://api.demo.test/v1/models }\ndefault_model: a/b\n";
        let cases = [
            ("ok", llm.to_owned()),
            ("local", "api: openai\nbase_url: http://localhost:11434/v1\nmodels: { url: http://localhost:11434/v1/models }\ndefault_model: llava\n".into()),
            ("schema", llm.replace("api: openai", "api: soap")),
            ("host", llm.replace("https://api.demo.test/v1/models", "https://evil.test/models")),
            ("plain", llm.replace("https://api.demo.test/v1\n", "http://api.demo.test/v1\n")),
            ("key", llm.replace("key_env: DEMO_API_KEY", "key_env: OTHER_API_KEY")),
        ];
        for (id, text) in &cases {
            let dir = tmp.path().join(id);
            write(
                &dir,
                "provider.yaml",
                &manifest.replace("id: demo", &format!("id: {id}")),
            );
            write(&dir, "llm.yaml", text);
        }
        let reg = Registry::discover(tmp.path(), Path::new("/none"), false, &|_| Ok("x".into()));
        let err = |id: &str| reg.get(id).unwrap().errors.join("\n");
        assert!(reg.get("ok").unwrap().llm.is_some(), "{}", err("ok"));
        assert!(reg.get("local").unwrap().llm.is_some(), "{}", err("local"));
        assert!(
            err("schema").contains("llm.yaml: /api"),
            "{}",
            err("schema")
        );
        assert!(
            err("host").contains("evil.test is not in the hosts"),
            "{}",
            err("host")
        );
        assert!(err("plain").contains("only https"), "{}", err("plain"));
        assert!(err("key").contains("OTHER_API_KEY"), "{}", err("key"));
        assert!(reg.get("host").unwrap().llm.is_none());
    }

    #[test]
    fn real_spec_check_rejects_broken_toml_and_foreign_keys() {
        let tmp = tempfile::tempdir().unwrap();
        let bin = router_binary();
        let check = router_spec_check(&bin);
        write(tmp.path(), "bad.toml", "key = [");
        assert!(
            check(&tmp.path().join("bad.toml"))
                .unwrap_err()
                .contains("TOML parse error")
        );
        let spicy = repo_providers().join("spicyapi/router.toml");
        assert_eq!(check(&spicy).unwrap(), "spicyapi");

        let dir = tmp.path().join("pkgs/other");
        write(
            &dir,
            "provider.yaml",
            &MINIMAL.replace("id: demo", "id: other"),
        );
        std::fs::copy(&spicy, dir.join("router.toml")).unwrap();
        let reg = Registry::discover(&tmp.path().join("pkgs"), Path::new("/none"), false, &check);
        assert!(matches!(
            &reg.get("other").unwrap().router,
            RouterSpec::Invalid { error } if error.contains("key `spicyapi`")
        ));
    }

    #[test]
    fn syncs_router_specs_into_the_router_home() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("router");
        write(&home, "providers/stale.toml", "key = 'stale'");
        let pkgs = tmp.path().join("pkgs");
        write(&pkgs.join("demo"), "provider.yaml", MINIMAL);
        write(&pkgs.join("demo"), "router.toml", "key = 'demo'\n");
        let reg = Registry::discover(&pkgs, Path::new("/none"), false, &|_| Ok("demo".into()));

        assert!(reg.sync_router_specs(&home).unwrap());
        assert_eq!(
            std::fs::read_to_string(home.join("providers/demo.toml")).unwrap(),
            "key = 'demo'\n"
        );
        assert!(!home.join("providers/stale.toml").exists());
        assert!(
            !reg.sync_router_specs(&home).unwrap(),
            "unchanged sync reports a change"
        );
    }

    /// The step-by-step example in docs/adding-a-provider.md, read from the page itself.
    #[test]
    fn docs_example_is_a_valid_package() {
        let doc = std::fs::read_to_string(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../docs/adding-a-provider.md"),
        )
        .unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let mut files = 0;
        for part in doc.split("<!-- file: ").skip(1) {
            let (path, rest) = part.split_once(" -->").unwrap();
            let body = rest.split("```").nth(1).unwrap();
            let body = body.split_once('\n').unwrap().1;
            write(tmp.path(), path, body);
            files += 1;
        }
        assert_eq!(files, 3);
        let bin = router_binary();
        let check = router_spec_check(&bin);
        let reg = Registry::discover(tmp.path(), Path::new("/none"), false, &check);
        let acme = reg.get("acme").unwrap();
        assert!(acme.is_valid(), "{:?}", acme.errors);
        assert!(matches!(acme.router, RouterSpec::Package { .. }));
        assert_eq!(acme.catalog_kind, CatalogKind::Static);
        assert_eq!(acme.catalog.as_ref().unwrap().models[0].id, "acme/sketch");
        assert_eq!(reg.key_names(), ["ACME_API_KEY"]);
    }

    #[test]
    fn auth_header_defaults_to_bearer() {
        let auth = |header: Option<&str>, prefix: Option<&str>| Auth {
            kind: "key".into(),
            env: vec![],
            optional_env: vec![],
            header: header.map(Into::into),
            prefix: prefix.map(Into::into),
            oauth: None,
        };
        assert_eq!(
            auth(None, None).header_for("k"),
            ("Authorization".into(), "Bearer k".into())
        );
        assert_eq!(
            auth(Some("X-Key"), None).header_for("k"),
            ("X-Key".into(), "k".into())
        );
        assert_eq!(
            auth(Some("Authorization"), Some("Key ")).header_for("k"),
            ("Authorization".into(), "Key k".into())
        );
    }
}
