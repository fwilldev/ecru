//! Browser sign-in for `auth.type: oauth` packages: "Sign in with ChatGPT" for open-source apps
//! (https://developers.openai.com/siwc/token-sharing-open-source). The core runs everything: PKCE with
//! a loopback listener on 127.0.0.1, dynamic client registration, ID-token validation against the
//! issuer's JWKS, token storage in the key store (never the router, never the frontend), refresh
//! before expiry and on 401, revocation on sign-out. One account per package.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::Notify,
};

use crate::{Core, db, keys, providers::Manifest, providers::Package};

/// First-registration client id of the open-source flow; never saved or used for the code exchange.
const DYNAMIC_CLIENT: &str = "dynamic_agent_client";
const CALLBACK_PATH: &str = "/auth/callback";
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const HTTP_TIMEOUT: Duration = Duration::from_secs(20);
/// Refresh this long before the access token runs out.
const REFRESH_MARGIN: u64 = 120;
const CLOCK_SKEW: u64 = 5;
const HOST_ID_SETTING: &str = "oauth.hostId";
const CANCELLED: &str = "sign-in cancelled";

/// provider.yaml `auth.oauth`.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct OAuthSpec {
    pub flow: String,
    pub issuer: String,
    pub resource: String,
    pub scopes: Vec<String>,
    pub required_scope: String,
    pub agent_name: Option<String>,
    pub manage_url: Option<String>,
}

/// The saved registration of one package: kept after sign-out so the next sign-in reuses the
/// issued client id; `tokens` is cleared on sign-out.
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
pub struct Record {
    pub client_id: String,
    pub subject: String,
    pub email: Option<String>,
    pub tokens: Option<Tokens>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
pub struct Tokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    /// Kept for `id_token_hint` on the next sign-in.
    pub id_token: Option<String>,
    /// Unix seconds.
    pub expires_at: u64,
    pub scopes: Vec<String>,
}

impl Tokens {
    fn secrets(&self) -> Vec<String> {
        [
            Some(&self.access_token),
            self.refresh_token.as_ref(),
            self.id_token.as_ref(),
        ]
        .into_iter()
        .flatten()
        .cloned()
        .collect()
    }
}

#[derive(Debug, Clone, Deserialize)]
struct Discovery {
    issuer: String,
    authorization_endpoint: String,
    token_endpoint: String,
    jwks_uri: String,
    revocation_endpoint: Option<String>,
}

/// Serializes refreshes (rotating refresh tokens must not race) and tracks running sign-ins.
#[derive(Default)]
pub struct OAuthState {
    refresh: tokio::sync::Mutex<()>,
    pending: Mutex<HashMap<String, Arc<Notify>>>,
    /// Last failed sign-in per package, so a row that was re-mounted meanwhile still shows it.
    last_error: Mutex<HashMap<String, String>>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn b64url(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn b64url_decode(s: &str) -> Result<Vec<u8>, String> {
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(s.trim_end_matches('='))
        .map_err(|_| "malformed base64url".to_owned())
}

/// 256 random bits from the OS generator (two v4 UUIDs), base64url: state, nonce, PKCE verifier.
fn random() -> String {
    let mut b = uuid::Uuid::new_v4().into_bytes().to_vec();
    b.extend(uuid::Uuid::new_v4().into_bytes());
    b64url(&b)
}

pub fn pkce_challenge(verifier: &str) -> String {
    b64url(&Sha256::digest(verifier.as_bytes()))
}

/// `application/x-www-form-urlencoded` body without the `form` feature of reqwest.
fn form(pairs: &[(&str, &str)]) -> String {
    let mut u = reqwest::Url::parse("http://x/").expect("static URL");
    u.query_pairs_mut().extend_pairs(pairs);
    u.query().unwrap_or_default().to_owned()
}

fn key_name(provider: &str) -> String {
    format!("oauth.{provider}")
}

pub fn load(keys: &keys::KeyStore, provider: &str) -> Result<Option<Record>, String> {
    match keys.get_private(&key_name(provider))? {
        Some(text) => {
            let r: Record = serde_json::from_str(&text)
                .map_err(|e| format!("saved sign-in for {provider} is unreadable: {e}"))?;
            keys::remember(r.tokens.iter().flat_map(Tokens::secrets));
            Ok(Some(r))
        }
        None => Ok(None),
    }
}

fn save(keys: &keys::KeyStore, provider: &str, r: &Record) -> Result<(), String> {
    keys::remember(r.tokens.iter().flat_map(Tokens::secrets));
    keys.set_private(
        &key_name(provider),
        &serde_json::to_string(r).expect("record"),
    )
}

/// A stable, opaque `ext_agent_host_id` for this installation, created once.
fn host_id(core: &Core) -> Result<String, String> {
    let conn = core.db.lock().unwrap();
    if let Some(id) = db::settings(&conn)
        .map_err(|e| e.to_string())?
        .remove(HOST_ID_SETTING)
    {
        return Ok(id);
    }
    let id = format!("urn:uuid:{}", uuid::Uuid::new_v4());
    db::set_setting(&conn, HOST_ID_SETTING, &id).map_err(|e| e.to_string())?;
    Ok(id)
}

async fn get_json(http: &reqwest::Client, url: reqwest::Url) -> Result<Value, String> {
    let res = http
        .get(url)
        .timeout(HTTP_TIMEOUT)
        .send()
        .await
        .map_err(|e| e.without_url().to_string())?;
    let status = res.status();
    if !status.is_success() {
        return Err(format!("HTTP {}", status.as_u16()));
    }
    res.json().await.map_err(|e| e.without_url().to_string())
}

async fn discover(
    http: &reqwest::Client,
    spec: &OAuthSpec,
    m: &Manifest,
) -> Result<Discovery, String> {
    let base = spec.issuer.trim_end_matches('/');
    let url = crate::catalog::allowed_url(m, &format!("{base}/.well-known/openid-configuration"))?;
    let d: Discovery = serde_json::from_value(get_json(http, url).await?)
        .map_err(|e| format!("sign-in discovery is incomplete: {e}"))?;
    if d.issuer != spec.issuer {
        return Err(format!(
            "sign-in discovery names issuer {}, expected {}",
            d.issuer, spec.issuer
        ));
    }
    for u in [&d.authorization_endpoint, &d.token_endpoint, &d.jwks_uri]
        .into_iter()
        .chain(d.revocation_endpoint.as_ref())
    {
        crate::catalog::allowed_url(m, u)?;
    }
    Ok(d)
}

/// What the token endpoint answered: the tokens, or the OAuth `error` code and description.
async fn token_request(
    http: &reqwest::Client,
    url: &str,
    body: String,
) -> Result<Value, (Option<String>, String)> {
    let res = http
        .post(url)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("Accept", "application/json")
        .timeout(HTTP_TIMEOUT)
        .body(body)
        .send()
        .await
        .map_err(|e| (None, e.without_url().to_string()))?;
    let status = res.status();
    let v: Value = res.json().await.unwrap_or(Value::Null);
    if status.is_success() && v["access_token"].is_string() {
        return Ok(v);
    }
    let code = v["error"].as_str().map(str::to_owned);
    let desc = v["error_description"]
        .as_str()
        .or(v["detail"].as_str())
        .unwrap_or_default();
    Err((
        code.clone(),
        format!(
            "HTTP {} {} {desc}",
            status.as_u16(),
            code.unwrap_or_default()
        ),
    ))
}

fn tokens_of(v: &Value, previous: Option<&Tokens>) -> Result<Tokens, String> {
    let scopes = match v["scope"].as_str() {
        Some(s) => s.split_whitespace().map(str::to_owned).collect(),
        None => previous.map(|p| p.scopes.clone()).unwrap_or_default(),
    };
    Ok(Tokens {
        access_token: v["access_token"]
            .as_str()
            .ok_or("no access token")?
            .to_owned(),
        // Rotating: a refresh returns the replacement; keep the old one only if none came back.
        refresh_token: v["refresh_token"]
            .as_str()
            .map(str::to_owned)
            .or_else(|| previous.and_then(|p| p.refresh_token.clone())),
        id_token: v["id_token"]
            .as_str()
            .map(str::to_owned)
            .or_else(|| previous.and_then(|p| p.id_token.clone())),
        expires_at: now() + v["expires_in"].as_u64().unwrap_or(3600),
        scopes,
    })
}

/// Granted scopes when the token response carries no `scope`: the callback's, else the claim of the
/// access token (a JWT in the documented flow; read, not trusted for anything but the plan hint).
fn fallback_scopes(callback: Option<&String>, access_token: &str) -> Vec<String> {
    let split = |s: &str| s.split_whitespace().map(str::to_owned).collect::<Vec<_>>();
    if let Some(s) = callback.filter(|s| !s.trim().is_empty()) {
        return split(s);
    }
    let claims = access_token
        .split('.')
        .nth(1)
        .and_then(|p| b64url_decode(p).ok())
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok());
    match claims.as_ref().map(|c| (&c["scope"], &c["scp"])) {
        Some((Value::String(s), _)) => split(s),
        Some((_, Value::Array(a))) => a
            .iter()
            .filter_map(|x| x.as_str().map(str::to_owned))
            .collect(),
        _ => Vec::new(),
    }
}

/// DER prefix of a SHA-256 DigestInfo (RFC 8017 §9.2, note 1).
const SHA256_DIGEST_INFO: [u8; 19] = [
    0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05,
    0x00, 0x04, 0x20,
];

/// RSASSA-PKCS1-v1_5 with SHA-256 (RFC 8017 §8.2.2): the whole encoded block is rebuilt and compared,
/// never parsed, so malformed paddings cannot slip through. Keys below 2048 bits are refused.
pub fn verify_rs256(n: &[u8], e: &[u8], message: &[u8], sig: &[u8]) -> bool {
    use num_bigint::BigUint;
    let n = BigUint::from_bytes_be(n);
    let e = BigUint::from_bytes_be(e);
    let k = n.bits().div_ceil(8) as usize;
    if k < 256 || sig.len() != k || e.bits() < 2 {
        return false;
    }
    let s = BigUint::from_bytes_be(sig);
    if s >= n {
        return false;
    }
    let m = s.modpow(&e, &n).to_bytes_be();
    let mut em = vec![0u8; k - m.len()];
    em.extend(m);
    let mut expected = vec![0x00, 0x01];
    expected.resize(k - SHA256_DIGEST_INFO.len() - 32 - 1, 0xff);
    expected.push(0x00);
    expected.extend(SHA256_DIGEST_INFO);
    expected.extend(Sha256::digest(message));
    em == expected
}

/// Checks signature, issuer, audience, expiry, issued-at, nonce and subject; returns the claims.
pub fn validate_id_token(
    token: &str,
    jwks: &Value,
    issuer: &str,
    client_id: &str,
    nonce: &str,
    at: u64,
) -> Result<Value, String> {
    let bad = |why: &str| Err(format!("the ID token is not valid ({why})"));
    let parts: Vec<&str> = token.split('.').collect();
    let [h, p, s] = parts[..] else {
        return bad("not a JWT");
    };
    let header: Value = serde_json::from_slice(&b64url_decode(h)?).map_err(|_| "bad header")?;
    if header["alg"] != "RS256" {
        return bad("signing algorithm");
    }
    let kid = header["kid"].as_str().filter(|k| !k.is_empty());
    let usable: Vec<&Value> = jwks["keys"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|k| {
            k["kty"] == "RSA"
                && k.get("alg").is_none_or(|a| a == "RS256")
                && k.get("use").is_none_or(|u| u == "sig")
        })
        .collect();
    // Without a `kid` only an unambiguous key set is usable (RFC 7515 §4.1.4); the signature is still checked.
    let key = match kid {
        Some(kid) => usable.into_iter().find(|k| k["kid"].as_str() == Some(kid)),
        None if usable.len() == 1 => usable.first().copied(),
        None => None,
    };
    let Some(key) = key else {
        return bad("unknown signing key");
    };
    let (Some(n), Some(e)) = (key["n"].as_str(), key["e"].as_str()) else {
        return bad("signing key");
    };
    let signed = format!("{h}.{p}");
    if !verify_rs256(
        &b64url_decode(n)?,
        &b64url_decode(e)?,
        signed.as_bytes(),
        &b64url_decode(s)?,
    ) {
        return bad("signature");
    }
    let claims: Value = serde_json::from_slice(&b64url_decode(p)?).map_err(|_| "bad claims")?;
    if claims["iss"] != issuer {
        return bad("issuer");
    }
    let aud_ok = match &claims["aud"] {
        Value::String(a) => a == client_id,
        Value::Array(a) => {
            a.iter().any(|x| x == client_id) && (a.len() == 1 || claims["azp"] == client_id)
        }
        _ => false,
    };
    if !aud_ok || claims.get("azp").is_some_and(|z| z != client_id) {
        return bad("audience");
    }
    match claims["exp"].as_f64() {
        Some(exp) if exp + CLOCK_SKEW as f64 > at as f64 => {}
        _ => return bad("expired"),
    }
    if !claims["iat"].is_number() {
        return bad("issued-at");
    }
    if claims["nonce"].as_str() != Some(nonce) {
        return bad("nonce");
    }
    if claims["sub"].as_str().is_none_or(|s| s.trim().is_empty()) {
        return bad("subject");
    }
    if claims
        .get("sid")
        .is_some_and(|s| s.as_str().is_none_or(|s| s.trim().is_empty()))
    {
        return bad("session id");
    }
    Ok(claims)
}

/// One parsed loopback request: path and query pairs.
fn parse_request(head: &str) -> Option<(String, HashMap<String, String>)> {
    let target = head
        .lines()
        .next()?
        .strip_prefix("GET ")?
        .split(' ')
        .next()?;
    let u = reqwest::Url::parse(&format!("http://127.0.0.1{target}")).ok()?;
    Some((u.path().to_owned(), u.query_pairs().into_owned().collect()))
}

const DONE_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Ecru</title><body style=\"font-family:system-ui;background:#0f1a2e;color:#f3ead8;display:grid;place-items:center;height:90vh\"><p>Sign-in finished. You can close this tab and return to Ecru.</p>";

/// Waits for the browser's redirect to `CALLBACK_PATH`; other requests (favicon) get a 404.
async fn wait_callback(
    listener: tokio::net::TcpListener,
    cancel: Arc<Notify>,
) -> Result<HashMap<String, String>, String> {
    let wait = async {
        loop {
            let (mut s, _) = listener.accept().await.map_err(|e| e.to_string())?;
            let mut buf = vec![0u8; 16 * 1024];
            let mut n = 0;
            while n < buf.len() {
                let r = tokio::time::timeout(Duration::from_secs(5), s.read(&mut buf[n..]))
                    .await
                    .unwrap_or(Ok(0))
                    .unwrap_or(0);
                if r == 0 {
                    break;
                }
                n += r;
                if buf[..n].windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
            }
            let head = String::from_utf8_lossy(&buf[..n]).into_owned();
            match parse_request(&head) {
                Some((path, query)) if path == CALLBACK_PATH => {
                    let _ = s
                        .write_all(
                            format!(
                                "HTTP/1.1 200 OK\r\ncontent-type: text/html; charset=utf-8\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{DONE_PAGE}",
                                DONE_PAGE.len()
                            )
                            .as_bytes(),
                        )
                        .await;
                    return Ok(query);
                }
                _ => {
                    let _ = s
                        .write_all(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")
                        .await;
                }
            }
        }
    };
    tokio::select! {
        r = tokio::time::timeout(SIGN_IN_TIMEOUT, wait) => r.map_err(|_| "sign-in timed out; try again".to_owned())?,
        _ = cancel.notified() => Err(CANCELLED.into()),
    }
}

/// Everything one sign-in needs besides the network.
pub struct SignIn<'a> {
    pub spec: &'a OAuthSpec,
    pub manifest: &'a Manifest,
    pub host_id: &'a str,
    pub saved: Option<&'a Record>,
    /// Ask again for every scope (`prompt=consent`), e.g. to enable plan use after a decline.
    pub consent: bool,
}

/// A failed sign-in; `registration` is the client id OpenAI issued before the failure, so the retry
/// reuses it instead of registering Ecru once more.
#[derive(Debug)]
pub struct SignInError {
    pub message: String,
    pub registration: Option<String>,
}

impl<T: Into<String>> From<T> for SignInError {
    fn from(message: T) -> Self {
        Self {
            message: message.into(),
            registration: None,
        }
    }
}

/// Runs the browser flow and returns the validated record to save. `open` gets the authorization URL.
pub async fn sign_in(
    http: &reqwest::Client,
    p: SignIn<'_>,
    open: impl FnOnce(&str) -> Result<(), String>,
    cancel: Arc<Notify>,
) -> Result<Record, SignInError> {
    let d = discover(http, p.spec, p.manifest).await?;
    log::info!("chatgpt sign-in: discovery ok");
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("cannot open the sign-in callback port: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect = format!("http://127.0.0.1:{port}{CALLBACK_PATH}");
    let (state, nonce, verifier) = (random(), random(), random());
    // A registration without a client id is useless: register again.
    let saved = p.saved.filter(|r| !r.client_id.is_empty());
    let mut url = reqwest::Url::parse(&d.authorization_endpoint).map_err(|e| e.to_string())?;
    {
        let challenge = pkce_challenge(&verifier);
        let scope = p.spec.scopes.join(" ");
        let mut q = url.query_pairs_mut();
        q.append_pair("response_type", "code")
            .append_pair("client_id", saved.map_or(DYNAMIC_CLIENT, |r| &r.client_id))
            .append_pair("redirect_uri", &redirect)
            .append_pair("scope", &scope)
            .append_pair("resource", &p.spec.resource)
            .append_pair("state", &state)
            .append_pair("nonce", &nonce)
            .append_pair("code_challenge", &challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("ext_agent_host_id", p.host_id);
        match saved {
            None => {
                q.append_pair(
                    "agent_name_hint",
                    p.spec.agent_name.as_deref().unwrap_or("Ecru"),
                );
            }
            Some(r) => {
                if let Some(t) = r.tokens.as_ref().and_then(|t| t.id_token.as_deref()) {
                    q.append_pair("id_token_hint", t);
                }
                if let Some(e) = &r.email {
                    q.append_pair("login_hint", e);
                }
            }
        }
        if p.consent {
            q.append_pair("prompt", "consent");
        }
    }
    open(url.as_str())?;
    log::info!(
        "chatgpt sign-in: browser opened (registered client: {}, consent prompt: {}), waiting on port {port}",
        saved.is_some(),
        p.consent
    );
    let cb = wait_callback(listener, cancel).await?;
    let mut names: Vec<&str> = cb.keys().map(String::as_str).collect();
    names.sort_unstable();
    log::info!("chatgpt sign-in: callback received with params {names:?}");
    if cb.get("state") != Some(&state) {
        return Err("the sign-in answer does not belong to this attempt; try again".into());
    }
    if cb.get("iss").is_some_and(|i| *i != d.issuer) {
        return Err("the sign-in answer comes from another issuer; try again".into());
    }
    if let Some(err) = cb.get("error") {
        return Err(if err == "access_denied" {
            "sign-in declined in the browser".into()
        } else {
            format!(
                "sign-in failed: {err} {}",
                cb.get("error_description").map_or("", String::as_str)
            )
            .into()
        });
    }
    let client_id = match (saved, cb.get("client_id")) {
        (None, Some(id)) if !id.is_empty() && id != DYNAMIC_CLIENT => id.clone(),
        (None, _) => {
            return Err("registration incomplete: no client id came back; try again".into());
        }
        (Some(r), Some(id)) if *id != r.client_id => {
            return Err(
                "the sign-in came back for another registration; nothing was changed".into(),
            );
        }
        (Some(r), _) => r.client_id.clone(),
    };
    let registered = saved.is_none().then(|| client_id.clone());
    exchange(http, &p, &d, &cb, &client_id, &redirect, &verifier, &nonce)
        .await
        .map(|(tokens, claims)| {
            let email = claims["email"]
                .as_str()
                .filter(|e| !e.is_empty())
                .map(str::to_owned)
                .or_else(|| saved.and_then(|r| r.email.clone()));
            Record {
                client_id: client_id.clone(),
                subject: claims["sub"].as_str().unwrap_or_default().to_owned(),
                email,
                tokens: Some(tokens),
            }
        })
        .map_err(|message| SignInError {
            message,
            registration: registered,
        })
}

/// Step 3 onward: code exchange and ID-token validation; returns the tokens and the ID-token claims.
#[allow(clippy::too_many_arguments)]
async fn exchange(
    http: &reqwest::Client,
    p: &SignIn<'_>,
    d: &Discovery,
    cb: &HashMap<String, String>,
    client_id: &str,
    redirect: &str,
    verifier: &str,
    nonce: &str,
) -> Result<(Tokens, Value), String> {
    let saved = p.saved.filter(|r| !r.client_id.is_empty());
    let code = cb.get("code").ok_or("the sign-in answer has no code")?;
    let v = token_request(
        http,
        &d.token_endpoint,
        form(&[
            ("grant_type", "authorization_code"),
            ("client_id", client_id),
            ("code", code),
            ("code_verifier", verifier),
            ("redirect_uri", redirect),
            ("resource", &p.spec.resource),
        ]),
    )
    .await
    .map_err(|(code, msg)| {
        // The server's own description is the only clue to why; it carries no secret.
        log::warn!("chatgpt sign-in: code exchange rejected: {msg}");
        match code.as_deref() {
            Some("invalid_grant") => {
                format!("the sign-in code was not accepted ({msg}); sign in again")
            }
            _ => format!("code exchange failed: {msg}"),
        }
    })?;
    let mut tokens = tokens_of(&v, None)?;
    keys::remember(tokens.secrets());
    if v["scope"].as_str().is_none() {
        tokens.scopes = fallback_scopes(cb.get("scope"), &tokens.access_token);
    }
    log::info!(
        "chatgpt sign-in: token exchange ok (scope in response: {}, refresh token: {}, granted: {:?})",
        v["scope"].is_string(),
        tokens.refresh_token.is_some(),
        tokens.scopes
    );
    let id_token = tokens
        .id_token
        .as_deref()
        .ok_or("the sign-in returned no ID token")?;
    let jwks = get_json(
        http,
        reqwest::Url::parse(&d.jwks_uri).map_err(|e| e.to_string())?,
    )
    .await?;
    let claims = validate_id_token(id_token, &jwks, &d.issuer, client_id, nonce, now())?;
    log::info!("chatgpt sign-in: ID token ok");
    if let Some(r) = saved
        && !r.subject.is_empty()
        && claims["sub"] != r.subject.as_str()
    {
        return Err(
            "signed in with a different account than the saved one; nothing was changed".into(),
        );
    }
    Ok((tokens, claims))
}

/// Machine-readable refresh errors that mean "sign in again" (errors-and-recovery › Refresh errors).
fn terminal_refresh(code: Option<&str>) -> bool {
    matches!(
        code,
        Some(
            "invalid_grant"
                | "invalid_refresh_token"
                | "token_expired"
                | "refresh_token_expired"
                | "refresh_token_invalidated"
                | "refresh_token_reused"
        )
    )
}

/// A current access token for requests: refreshed when it runs out within two minutes or `force`
/// (a 401). Refreshes are serialized. A dead refresh token clears the tokens (registration stays).
pub async fn access_token(
    http: &reqwest::Client,
    state: &OAuthState,
    keys: &keys::KeyStore,
    pkg: &Package,
    force: bool,
) -> Result<String, String> {
    let m = pkg.manifest.as_ref().ok_or("invalid package")?;
    let spec = m.auth.oauth.as_ref().ok_or("package has no sign-in")?;
    let _g = state.refresh.lock().await;
    let mut rec = load(keys, &pkg.id)?.unwrap_or_default();
    let Some(t) = rec.tokens.clone() else {
        return Err(format!(
            "{}: not signed in; sign in under Settings › Prompt AI",
            m.name
        ));
    };
    if !t.scopes.contains(&spec.required_scope) {
        return Err(format!(
            "{}: plan use isn't enabled for this sign-in; enable it under Settings › Prompt AI",
            m.name
        ));
    }
    if !force && t.expires_at > now() + REFRESH_MARGIN {
        return Ok(t.access_token);
    }
    let Some(refresh) = t.refresh_token.clone() else {
        return Err(format!("{}: the sign-in expired; sign in again", m.name));
    };
    let d = discover(http, spec, m).await?;
    match token_request(
        http,
        &d.token_endpoint,
        form(&[
            ("grant_type", "refresh_token"),
            ("client_id", &rec.client_id),
            ("refresh_token", &refresh),
            ("resource", &spec.resource),
        ]),
    )
    .await
    {
        Ok(v) => {
            let fresh = tokens_of(&v, Some(&t))?;
            let access = fresh.access_token.clone();
            rec.tokens = Some(fresh);
            save(keys, &pkg.id, &rec)?;
            Ok(access)
        }
        Err((code, _)) if terminal_refresh(code.as_deref()) => {
            rec.tokens = None;
            save(keys, &pkg.id, &rec)?;
            Err(format!(
                "{}: the sign-in is no longer valid; sign in again",
                m.name
            ))
        }
        Err((Some(c), _)) if c == "invalid_client" => Err(format!(
            "{}: the saved registration was rejected (invalid_client); sign out and sign in again",
            m.name
        )),
        Err((_, msg)) => Err(format!("{}: token refresh failed: {msg}", m.name)),
    }
}

/// Revokes the refresh token (with retries on network errors and 5xx), then clears the tokens and
/// keeps the registration. Returns whether the revocation was confirmed.
pub async fn sign_out(
    http: &reqwest::Client,
    keys: &keys::KeyStore,
    pkg: &Package,
) -> Result<bool, String> {
    let m = pkg.manifest.as_ref().ok_or("invalid package")?;
    let spec = m.auth.oauth.as_ref().ok_or("package has no sign-in")?;
    let Some(mut rec) = load(keys, &pkg.id)? else {
        return Ok(true);
    };
    let mut revoked = rec
        .tokens
        .as_ref()
        .is_none_or(|t| t.refresh_token.is_none());
    if let (false, Some(refresh)) = (
        revoked,
        rec.tokens.as_ref().and_then(|t| t.refresh_token.clone()),
    ) && let Ok(Some(url)) = discover(http, spec, m).await.map(|d| d.revocation_endpoint)
    {
        let body = form(&[
            ("token", &refresh),
            ("token_type_hint", "refresh_token"),
            ("client_id", &rec.client_id),
        ]);
        for wait in [0u64, 500, 1500] {
            tokio::time::sleep(Duration::from_millis(wait)).await;
            let res = http
                .post(&url)
                .header("Content-Type", "application/x-www-form-urlencoded")
                .timeout(HTTP_TIMEOUT)
                .body(body.clone())
                .send()
                .await;
            match res {
                Ok(r) if r.status().is_success() => {
                    revoked = true;
                    break;
                }
                Ok(r) if !r.status().is_server_error() => break,
                _ => {}
            }
        }
    }
    rec.tokens = None;
    save(keys, &pkg.id, &rec)?;
    Ok(revoked)
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OAuthStatus {
    pub signed_in: bool,
    pub email: Option<String>,
    /// The required scope (ChatGPT plan use) was granted.
    pub plan: bool,
    /// A sign-in is waiting for the browser right now.
    pub pending: bool,
    /// Why the last sign-in failed (redacted); cleared by the next attempt. Cancelling is no error.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Revocation on the last sign-out was not confirmed (sign_out only).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revoked: Option<bool>,
}

pub fn status_of(spec: &OAuthSpec, rec: Option<&Record>) -> OAuthStatus {
    let t = rec.and_then(|r| r.tokens.as_ref());
    OAuthStatus {
        signed_in: t.is_some(),
        email: rec.and_then(|r| r.email.clone()),
        plan: t.is_some_and(|t| t.scopes.contains(&spec.required_scope)),
        pending: false,
        error: None,
        revoked: None,
    }
}

fn live_status(core: &Core, spec: &OAuthSpec, id: &str) -> Result<OAuthStatus, String> {
    let mut s = status_of(spec, load(&core.keys, id)?.as_ref());
    s.pending = core.llm.oauth.pending.lock().unwrap().contains_key(id);
    s.error = core.llm.oauth.last_error.lock().unwrap().get(id).cloned();
    Ok(s)
}

fn oauth_package(core: &Core, id: &str) -> Result<(Package, OAuthSpec), String> {
    let pkg = core
        .registry()
        .get(id)
        .filter(|p| p.is_valid())
        .cloned()
        .ok_or_else(|| format!("unknown provider `{id}`"))?;
    let spec = pkg
        .manifest
        .as_ref()
        .and_then(|m| m.auth.oauth.clone())
        .ok_or_else(|| format!("{id} has no sign-in"))?;
    Ok((pkg, spec))
}

#[tauri::command]
pub fn oauth_status(core: State<Core>, provider_id: String) -> Result<OAuthStatus, String> {
    let (_, spec) = oauth_package(&core, &provider_id)?;
    live_status(&core, &spec, &provider_id)
}

/// Opens the system browser and waits for the redirect (up to 10 minutes, `oauth_cancel` stops it).
/// Every failure except a cancel is kept for `oauth_status`, so the row shows it even after a remount.
#[tauri::command]
pub async fn oauth_sign_in(
    app: AppHandle,
    provider_id: String,
    consent: bool,
) -> Result<OAuthStatus, String> {
    let core = app.state::<Core>();
    let oauth = &core.llm.oauth;
    oauth.last_error.lock().unwrap().remove(&provider_id);
    let cancel = Arc::new(Notify::new());
    // A second click replaces the running attempt; the old one stops instead of idling 10 minutes.
    if let Some(old) = oauth
        .pending
        .lock()
        .unwrap()
        .insert(provider_id.clone(), cancel.clone())
    {
        old.notify_one();
    }
    let result = run_sign_in(&app, &core, &provider_id, consent, cancel.clone()).await;
    {
        let mut pending = oauth.pending.lock().unwrap();
        if pending
            .get(&provider_id)
            .is_some_and(|c| Arc::ptr_eq(c, &cancel))
        {
            pending.remove(&provider_id);
        }
    }
    result.map_err(|e| {
        let e = keys::redact(&e);
        log::warn!("{provider_id} sign-in failed: {e}");
        if e != CANCELLED {
            oauth
                .last_error
                .lock()
                .unwrap()
                .insert(provider_id, e.clone());
        }
        e
    })
}

async fn run_sign_in(
    app: &AppHandle,
    core: &Core,
    provider_id: &str,
    consent: bool,
    cancel: Arc<Notify>,
) -> Result<OAuthStatus, String> {
    use tauri_plugin_opener::OpenerExt;
    let (pkg, spec) = oauth_package(core, provider_id)?;
    let m = pkg.manifest.clone().ok_or("invalid package")?;
    let saved = load(&core.keys, provider_id)?;
    let host = host_id(core)?;
    let opener = app.clone();
    let result = sign_in(
        &core.llm.http,
        SignIn {
            spec: &spec,
            manifest: &m,
            host_id: &host,
            saved: saved.as_ref(),
            consent,
        },
        // The URL may carry an `id_token_hint`: never logged.
        move |url| {
            opener
                .opener()
                .open_url(url, None::<&str>)
                .map_err(|e| format!("cannot open the browser: {e}"))
        },
        cancel,
    )
    .await;
    let rec = match result {
        Ok(rec) => rec,
        Err(e) => {
            if let Some(client_id) = e.registration {
                let partial = Record {
                    client_id,
                    ..saved.unwrap_or_default()
                };
                match save(&core.keys, provider_id, &partial) {
                    Ok(()) => log::info!("chatgpt sign-in: issued client id kept for the retry"),
                    Err(s) => log::warn!("chatgpt sign-in: cannot keep the issued client id: {s}"),
                }
            }
            return Err(e.message);
        }
    };
    save(&core.keys, provider_id, &rec)
        .map_err(|e| format!("signed in, but the sign-in could not be saved: {e}"))?;
    core.llm.forget_models(provider_id);
    let status = status_of(&spec, Some(&rec));
    log::info!(
        "{provider_id}: signed in and saved (plan use {})",
        status.plan
    );
    Ok(status)
}

#[tauri::command]
pub fn oauth_cancel(core: State<Core>, provider_id: String) {
    if let Some(n) = core.llm.oauth.pending.lock().unwrap().get(&provider_id) {
        n.notify_one();
    }
}

#[tauri::command]
pub async fn oauth_sign_out(app: AppHandle, provider_id: String) -> Result<OAuthStatus, String> {
    let core = app.state::<Core>();
    let (pkg, spec) = oauth_package(&core, &provider_id)?;
    let revoked = sign_out(&core.llm.http, &core.keys, &pkg).await?;
    core.llm.forget_models(&provider_id);
    log::info!("{provider_id}: signed out (revocation confirmed: {revoked})");
    core.llm
        .oauth
        .last_error
        .lock()
        .unwrap()
        .remove(&provider_id);
    let mut s = live_status(&core, &spec, &provider_id)?;
    s.revoked = Some(revoked);
    Ok(s)
}

/// Opens the package's `manage_url` (ChatGPT usage settings); the URL never comes from the frontend.
#[tauri::command]
pub fn oauth_manage_open(app: AppHandle, provider_id: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let (_, spec) = oauth_package(&app.state::<Core>(), &provider_id)?;
    let url = spec.manage_url.ok_or("no usage page")?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use num_bigint::BigUint;

    /// Throwaway 2048-bit RSA key made for these tests only (e = 65537); signs mock ID tokens.
    const TEST_N: &str = concat!(
        "b4232578ac766ccd206f8d6917c5080ef6780d77f8b3496e6b4fbd4af17f8205",
        "9a8bf9c7d84763fdc62ec2a47b94e5d8dd60efefbda4b90f6475e6d01b2b7dc3",
        "00c0bc39de8db59019b9f5438f827ce699a3245fd2fd09519feab345cae88860",
        "bf43f9fdb881049c805b55c9de5c756dc35c96ac2b4d1b7c7f220fb4c227f652",
        "26cf287f939923b982fc108621b10040bc071b67353b33e258edb481ebe2b0a1",
        "41bd4171e1ab50c0816181e615098e503454e44440b69f58f1fc57bb92f37453",
        "524547f725429375cc8ed4c45548e506d0f1e86ff1d2b9b62415fea3b460c748",
        "68dc09105cdb9871b1e98ee74b32224927e5180b60713df3a981dee185fa76a9",
    );
    const TEST_D: &str = concat!(
        "19d78beddca1ed985ccd9c060652ae06057e320272c377a6974efc6b26ab81e1",
        "df6ab2c5e465537729c9f602e636b5658fd6b2fd1be1e86988a2305f4cf2878b",
        "64cd818334c5f414ccd8045331a088de050ee62e3804b464491280aee3bdc9a8",
        "c56f914ac08003c316d7e37dff0019198ac3fada8ea8b4677f0e8a1dc697b88a",
        "9163c582044a9870f6af5ab5a5fd8f7f35515714e249fd861842507b3630a7c9",
        "a610df9108c6921fe75e8825d690a63ef397150a989e10cad3823168e7c62768",
        "9047cb4eb4a8fb8ad680c3c338663ee4555a4e6caa389fdb27ae312c4266e87d",
        "07e17bff4fe1d4a7ca0a93d7896623faa010ab4f10030863f124f6c08c7f834d",
    );

    fn key() -> (BigUint, BigUint) {
        let hex = |s: &str| BigUint::parse_bytes(s.as_bytes(), 16).unwrap();
        (hex(TEST_N), hex(TEST_D))
    }

    fn jwks() -> Value {
        let (n, _) = key();
        serde_json::json!({ "keys": [
            { "kty": "RSA", "kid": "other", "n": "AQAB", "e": "AQAB" },
            { "kty": "RSA", "kid": "k1", "alg": "RS256", "use": "sig", "n": b64url(&n.to_bytes_be()), "e": "AQAB" }
        ]})
    }

    /// An RS256 JWT signed with the test key.
    fn sign(header: &Value, claims: &Value) -> String {
        let (n, d) = key();
        let input = format!(
            "{}.{}",
            b64url(header.to_string().as_bytes()),
            b64url(claims.to_string().as_bytes())
        );
        let k = n.bits().div_ceil(8) as usize;
        let mut em = vec![0x00, 0x01];
        em.resize(k - SHA256_DIGEST_INFO.len() - 32 - 1, 0xff);
        em.push(0);
        em.extend(SHA256_DIGEST_INFO);
        em.extend(Sha256::digest(input.as_bytes()));
        let s = BigUint::from_bytes_be(&em).modpow(&d, &n).to_bytes_be();
        let mut sig = vec![0u8; k - s.len()];
        sig.extend(s);
        format!("{input}.{}", b64url(&sig))
    }

    fn claims(nonce: &str) -> Value {
        serde_json::json!({
            "iss": "https://auth.test", "aud": "oaiapp_1", "sub": "user-1", "email": "first-user",
            "exp": now() + 600, "iat": now(), "nonce": nonce
        })
    }

    fn rs256() -> Value {
        serde_json::json!({ "alg": "RS256", "kid": "k1", "typ": "JWT" })
    }

    #[test]
    fn pkce_and_random_values() {
        assert_eq!(
            pkce_challenge("ecru-pkce-verifier"),
            "9ejIS2G_UA1247sQRNCo8nS9d6KSWntsjODSlOtHOFw"
        );
        let r = random();
        assert!(r.len() >= 43, "{r}");
        assert!(
            r.chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_".contains(c))
        );
        assert_ne!(random(), r);
        assert_eq!(form(&[("a", "x y&z")]), "a=x+y%26z");
    }

    #[test]
    fn id_token_validation() {
        let at = now();
        let ok = sign(&rs256(), &claims("n1"));
        let c = validate_id_token(&ok, &jwks(), "https://auth.test", "oaiapp_1", "n1", at).unwrap();
        assert_eq!(c["sub"], "user-1");

        let fails = |token: &str, nonce: &str, client: &str| {
            validate_id_token(token, &jwks(), "https://auth.test", client, nonce, at).unwrap_err()
        };
        assert!(fails(&ok, "other", "oaiapp_1").contains("nonce"));
        assert!(fails(&ok, "n1", "oaiapp_2").contains("audience"));
        let with = |k: &str, v: Value| {
            let mut c = claims("n1");
            c[k] = v;
            sign(&rs256(), &c)
        };
        assert!(
            fails(&with("iss", "https://evil.test".into()), "n1", "oaiapp_1").contains("issuer")
        );
        assert!(fails(&with("exp", (at - 60).into()), "n1", "oaiapp_1").contains("expired"));
        assert!(fails(&with("sub", "".into()), "n1", "oaiapp_1").contains("subject"));
        assert!(fails(&with("sid", " ".into()), "n1", "oaiapp_1").contains("session"));
        let two = with("aud", serde_json::json!(["oaiapp_1", "x"]));
        assert!(fails(&two, "n1", "oaiapp_1").contains("audience"));
        // Tampered payload, `alg: none`, unknown key id.
        let parts: Vec<&str> = ok.split('.').collect();
        let mut c = claims("n1");
        c["sub"] = "someone-else".into();
        let forged = format!(
            "{}.{}.{}",
            parts[0],
            b64url(c.to_string().as_bytes()),
            parts[2]
        );
        assert!(fails(&forged, "n1", "oaiapp_1").contains("signature"));
        let none = format!("{}.{}.", b64url(br#"{"alg":"none","kid":"k1"}"#), parts[1]);
        assert!(fails(&none, "n1", "oaiapp_1").contains("algorithm"));
        let unknown = sign(
            &serde_json::json!({ "alg": "RS256", "kid": "k9" }),
            &claims("n1"),
        );
        assert!(fails(&unknown, "n1", "oaiapp_1").contains("unknown signing key"));
        // No `kid`: refused while two RSA keys are published, accepted with a single one.
        let no_kid = sign(&serde_json::json!({ "alg": "RS256" }), &claims("n1"));
        assert!(fails(&no_kid, "n1", "oaiapp_1").contains("unknown signing key"));
        let single = serde_json::json!({ "keys": [jwks()["keys"][1].clone()] });
        assert!(
            validate_id_token(&no_kid, &single, "https://auth.test", "oaiapp_1", "n1", at).is_ok()
        );
        // Keys below 2048 bits are refused outright.
        assert!(!verify_rs256(&[0xff; 128], &[1, 0, 1], b"x", &[1; 128]));
    }

    /// The mock issuer's state: what the "browser" saw and what the token endpoint should answer.
    #[derive(Default)]
    struct Issuer {
        nonce: Mutex<String>,
        challenge: Mutex<String>,
        verifier_ok: Mutex<Option<bool>>,
        scope: Mutex<String>,
        refreshes: Mutex<u32>,
        dead_refresh: Mutex<bool>,
        dead_code: Mutex<bool>,
        revoked: Mutex<Vec<String>>,
    }

    pub type Handler = Arc<dyn Fn(&str, &str, &str, &str) -> (u16, String, String) + Send + Sync>;

    /// Minimal HTTP/1.1 server: `handler(method, path, authorization, body)` → status, type, body.
    pub async fn serve(handler: Handler) -> (String, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            loop {
                let Ok((mut s, _)) = listener.accept().await else {
                    return;
                };
                let handler = handler.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 1 << 20];
                    let mut n = 0;
                    loop {
                        let r = s.read(&mut buf[n..]).await.unwrap_or(0);
                        if r == 0 {
                            break;
                        }
                        n += r;
                        let text = String::from_utf8_lossy(&buf[..n]);
                        if let Some(h) = text.find("\r\n\r\n") {
                            let len = text[..h]
                                .lines()
                                .find_map(|l| {
                                    l.to_lowercase()
                                        .strip_prefix("content-length:")
                                        .map(|v| v.trim().parse::<usize>().unwrap())
                                })
                                .unwrap_or(0);
                            if n >= h + 4 + len {
                                break;
                            }
                        }
                    }
                    let text = String::from_utf8_lossy(&buf[..n]).into_owned();
                    let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
                    let mut first = head.lines().next().unwrap_or_default().split(' ');
                    let (method, path) = (first.next().unwrap_or(""), first.next().unwrap_or(""));
                    let auth = head
                        .lines()
                        .find_map(|l| {
                            l.split_once(':')
                                .filter(|(k, _)| k.eq_ignore_ascii_case("authorization"))
                                .map(|(_, v)| v.trim().to_owned())
                        })
                        .unwrap_or_default();
                    let (status, ctype, out) = handler(method, path, &auth, body);
                    let _ = s
                        .write_all(
                            format!(
                                "HTTP/1.1 {status} X\r\ncontent-type: {ctype}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{out}",
                                out.len()
                            )
                            .as_bytes(),
                        )
                        .await;
                });
            }
        });
        (base, task)
    }

    fn query(body: &str) -> HashMap<String, String> {
        reqwest::Url::parse(&format!("http://x/?{body}"))
            .unwrap()
            .query_pairs()
            .into_owned()
            .collect()
    }

    async fn mock_issuer(issuer: Arc<Issuer>) -> (String, tokio::task::JoinHandle<()>) {
        let base = Arc::new(Mutex::new(String::new()));
        let b2 = base.clone();
        let json = || "application/json".to_owned();
        let (url, task) = serve(Arc::new(move |method, path, _auth, body| {
            let base = b2.lock().unwrap().clone();
            match (method, path) {
                ("GET", "/.well-known/openid-configuration") => (
                    200,
                    json(),
                    serde_json::json!({
                        "issuer": base,
                        "authorization_endpoint": format!("{base}/api/accounts/authorize"),
                        "token_endpoint": format!("{base}/api/accounts/oauth/token"),
                        "jwks_uri": format!("{base}/.well-known/jwks.json"),
                        "revocation_endpoint": format!("{base}/api/accounts/oauth/revoke"),
                    })
                    .to_string(),
                ),
                ("GET", "/.well-known/jwks.json") => (200, json(), jwks().to_string()),
                ("POST", "/api/accounts/oauth/token") => {
                    let q = query(body);
                    if q.get("resource").map(String::as_str) != Some("https://api.test/v1") {
                        return (400, json(), r#"{"error":"invalid_request"}"#.into());
                    }
                    if q["grant_type"] == "refresh_token" {
                        if *issuer.dead_refresh.lock().unwrap() {
                            return (400, json(), r#"{"error":"invalid_grant"}"#.into());
                        }
                        let mut n = issuer.refreshes.lock().unwrap();
                        *n += 1;
                        assert_eq!(q["client_id"], "oaiapp_1");
                        assert_eq!(q["refresh_token"], format!("rt-{}", *n - 1));
                        assert!(!q.contains_key("scope"), "refresh keeps the grant");
                        return (
                            200,
                            json(),
                            serde_json::json!({
                                "access_token": format!("at-{n}"), "refresh_token": format!("rt-{n}"),
                                "token_type": "Bearer", "expires_in": 3600
                            })
                            .to_string(),
                        );
                    }
                    assert_eq!(q["grant_type"], "authorization_code");
                    if *issuer.dead_code.lock().unwrap() {
                        return (
                            400,
                            json(),
                            r#"{"error":"invalid_grant","error_description":"code expired"}"#.into(),
                        );
                    }
                    assert_eq!(q["client_id"], "oaiapp_1");
                    assert!(q["redirect_uri"].starts_with("http://127.0.0.1:"));
                    *issuer.verifier_ok.lock().unwrap() = Some(
                        pkce_challenge(&q["code_verifier"]) == *issuer.challenge.lock().unwrap(),
                    );
                    let mut c = claims(&issuer.nonce.lock().unwrap());
                    c["iss"] = base.clone().into();
                    let scope = issuer.scope.lock().unwrap().clone();
                    let mut out = serde_json::json!({
                        "access_token": "at-0", "refresh_token": "rt-0",
                        "id_token": sign(&rs256(), &c), "token_type": "Bearer", "expires_in": 3600
                    });
                    if scope == "@jwt" {
                        out["access_token"] = format!(
                            "h.{}.s",
                            b64url(br#"{"scope":"openid chatgpt.tokens.use.direct"}"#)
                        )
                        .into();
                    } else if !scope.is_empty() {
                        out["scope"] = scope.into();
                    }
                    (200, json(), out.to_string())
                }
                ("POST", "/api/accounts/oauth/revoke") => {
                    issuer
                        .revoked
                        .lock()
                        .unwrap()
                        .push(query(body)["token"].clone());
                    (200, json(), String::new())
                }
                _ => (404, json(), "{}".into()),
            }
        }))
        .await;
        *base.lock().unwrap() = url.clone();
        (url, task)
    }

    pub fn manifest(issuer: &str, api: &str) -> Manifest {
        serde_json::from_value(serde_json::json!({
            "id": "chatgpt", "name": "ChatGPT (subscription)", "docs": "https://x.test",
            "capabilities": ["text"],
            "hosts": [issuer.trim_start_matches("http://"), api.trim_start_matches("http://")],
            "auth": { "type": "oauth", "oauth": {
                "flow": "openai-siwc", "issuer": issuer, "resource": "https://api.test/v1",
                "scopes": ["openid", "email", "offline_access", "chatgpt.tokens.use.direct"],
                "required_scope": "chatgpt.tokens.use.direct", "agent_name": "Ecru"
            }}
        }))
        .unwrap()
    }

    type Answer = Box<dyn Fn(&HashMap<String, String>) -> Vec<(String, String)> + Send>;

    /// Plays the browser: records nonce and challenge, then calls the loopback redirect (after a
    /// stray favicon request the listener must ignore).
    fn browser(issuer: Arc<Issuer>, answer: Answer) -> impl FnOnce(&str) -> Result<(), String> {
        move |url: &str| {
            let u = reqwest::Url::parse(url).unwrap();
            assert!(u.path().ends_with("/api/accounts/authorize"));
            let q: HashMap<String, String> = u.query_pairs().into_owned().collect();
            *issuer.nonce.lock().unwrap() = q["nonce"].clone();
            *issuer.challenge.lock().unwrap() = q["code_challenge"].clone();
            let mut back = reqwest::Url::parse(&q["redirect_uri"]).unwrap();
            back.query_pairs_mut().extend_pairs(answer(&q));
            tokio::spawn(async move {
                let _ = reqwest::get(back.join("/favicon.ico").unwrap()).await;
                let page = reqwest::get(back).await.unwrap().text().await.unwrap();
                assert!(page.contains("Sign-in finished"));
            });
            Ok(())
        }
    }

    fn reply(q: &HashMap<String, String>, client: Option<&str>) -> Vec<(String, String)> {
        let mut v = vec![
            ("code".to_owned(), "c1".to_owned()),
            ("state".to_owned(), q["state"].clone()),
        ];
        v.extend(client.map(|c| ("client_id".to_owned(), c.to_owned())));
        v
    }

    fn package(m: &Manifest) -> Package {
        Package {
            manifest: Some(m.clone()),
            ..crate::providers::tests::empty_package("chatgpt")
        }
    }

    #[tokio::test]
    async fn sign_in_registers_validates_refreshes_and_signs_out() {
        let issuer = Arc::new(Issuer::default());
        *issuer.scope.lock().unwrap() =
            "chatgpt.tokens.use.direct email offline_access openid".into();
        let (base, server) = mock_issuer(issuer.clone()).await;
        let m = manifest(&base, "http://api.test");
        let spec = m.auth.oauth.clone().unwrap();
        let http = crate::llm::LlmState::new().http;
        let p = |saved, consent| SignIn {
            spec: &spec,
            manifest: &m,
            host_id: "urn:uuid:h1",
            saved,
            consent,
        };

        // First sign-in: dynamic registration with host id and agent name; the issued id comes back.
        let first: Answer = Box::new(|q| {
            assert_eq!(q["client_id"], DYNAMIC_CLIENT);
            assert_eq!(q["ext_agent_host_id"], "urn:uuid:h1");
            assert_eq!(q["agent_name_hint"], "Ecru");
            assert_eq!(q["code_challenge_method"], "S256");
            assert_eq!(q["resource"], "https://api.test/v1");
            assert!(q["scope"].contains("chatgpt.tokens.use.direct"));
            assert!(!q.contains_key("id_token_hint") && !q.contains_key("prompt"));
            reply(q, Some("oaiapp_1"))
        });
        let rec = sign_in(
            &http,
            p(None, false),
            browser(issuer.clone(), first),
            Arc::new(Notify::new()),
        )
        .await
        .unwrap();
        assert_eq!(*issuer.verifier_ok.lock().unwrap(), Some(true));
        assert_eq!(
            (rec.client_id.as_str(), rec.subject.as_str()),
            ("oaiapp_1", "user-1")
        );
        assert_eq!(rec.email.as_deref(), Some("first-user"));
        assert!(status_of(&spec, Some(&rec)).plan);

        // Kept only as a private secret; refreshed when it runs out or on demand, rotating.
        let dir = tempfile::tempdir().unwrap();
        let store = keys::KeyStore::file(dir.path().join("keys.json"));
        let pkg = package(&m);
        save(&store, "chatgpt", &rec).unwrap();
        assert!(store.env().unwrap().is_empty());
        let state = OAuthState::default();
        let token = |force| access_token(&http, &state, &store, &pkg, force);
        assert_eq!(token(false).await.unwrap(), "at-0");
        assert_eq!(token(true).await.unwrap(), "at-1");
        let mut r = load(&store, "chatgpt").unwrap().unwrap();
        assert_eq!(
            r.tokens.as_ref().unwrap().refresh_token.as_deref(),
            Some("rt-1")
        );
        r.tokens.as_mut().unwrap().expires_at = now() + 30;
        save(&store, "chatgpt", &r).unwrap();
        assert_eq!(token(false).await.unwrap(), "at-2");
        assert!(keys::redact("x at-2 rt-2").contains("[REDACTED] [REDACTED]"));

        // Returning sign-in reuses the issued client id, sends hints, no agent name.
        let saved = load(&store, "chatgpt").unwrap().unwrap();
        let again: Answer = Box::new(|q| {
            assert_eq!(q["client_id"], "oaiapp_1");
            assert!(!q.contains_key("agent_name_hint"));
            assert!(q.contains_key("id_token_hint"));
            assert_eq!(q["login_hint"], "first-user");
            assert_eq!(q["prompt"], "consent");
            reply(q, None)
        });
        let rec2 = sign_in(
            &http,
            p(Some(&saved), true),
            browser(issuer.clone(), again),
            Arc::new(Notify::new()),
        )
        .await
        .unwrap();
        assert_eq!(rec2.client_id, "oaiapp_1");
        // A callback for another registration is rejected.
        let other: Answer = Box::new(|q| reply(q, Some("oaiapp_9")));
        let e = sign_in(
            &http,
            p(Some(&saved), false),
            browser(issuer.clone(), other),
            Arc::new(Notify::new()),
        )
        .await
        .unwrap_err()
        .message;
        assert!(e.contains("another registration"), "{e}");

        // Sign-out revokes the refresh token and keeps the registration.
        assert!(sign_out(&http, &store, &pkg).await.unwrap());
        assert_eq!(issuer.revoked.lock().unwrap().as_slice(), ["rt-2"]);
        let kept = load(&store, "chatgpt").unwrap().unwrap();
        assert_eq!(
            (kept.client_id.as_str(), kept.tokens.is_none()),
            ("oaiapp_1", true)
        );
        assert!(token(false).await.unwrap_err().contains("not signed in"));
        server.abort();
    }

    #[tokio::test]
    async fn granted_scopes_fall_back_to_callback_then_access_token() {
        let issuer = Arc::new(Issuer::default());
        let (base, server) = mock_issuer(issuer.clone()).await;
        let m = manifest(&base, "http://api.test");
        let spec = m.auth.oauth.clone().unwrap();
        let http = crate::llm::LlmState::new().http;
        let run = |token_scope: &str, callback_scope: Option<&'static str>| {
            *issuer.scope.lock().unwrap() = token_scope.into();
            let answer: Answer = Box::new(move |q| {
                let mut v = reply(q, Some("oaiapp_1"));
                v.extend(callback_scope.map(|s| ("scope".to_owned(), s.to_owned())));
                v
            });
            sign_in(
                &http,
                SignIn {
                    spec: &spec,
                    manifest: &m,
                    host_id: "urn:uuid:h1",
                    saved: None,
                    consent: false,
                },
                browser(issuer.clone(), answer),
                Arc::new(Notify::new()),
            )
        };
        let plan = |r: Record| status_of(&spec, Some(&r)).plan;
        // Callback only; the token response has no scope.
        assert!(plan(
            run("", Some("openid chatgpt.tokens.use.direct"))
                .await
                .unwrap()
        ));
        assert!(!plan(run("", Some("openid email")).await.unwrap()));
        // Neither: the access token's own claim.
        assert!(plan(run("@jwt", None).await.unwrap()));
        // Nothing says plan use was granted: signed in, plan off, and the row can offer to enable it.
        let r = run("", None).await.unwrap();
        assert!(status_of(&spec, Some(&r)).signed_in && !plan(r));
        // The response's scope wins over the callback's.
        assert!(!plan(
            run("openid", Some("chatgpt.tokens.use.direct"))
                .await
                .unwrap()
        ));
        server.abort();
    }

    #[tokio::test]
    async fn rejected_code_keeps_the_registration_and_its_reason() {
        let issuer = Arc::new(Issuer::default());
        *issuer.scope.lock().unwrap() = "openid email".into();
        *issuer.dead_code.lock().unwrap() = true;
        let (base, server) = mock_issuer(issuer.clone()).await;
        let m = manifest(&base, "http://api.test");
        let spec = m.auth.oauth.clone().unwrap();
        let http = crate::llm::LlmState::new().http;
        let p = |saved| SignIn {
            spec: &spec,
            manifest: &m,
            host_id: "urn:uuid:h1",
            saved,
            consent: false,
        };
        let e = sign_in(
            &http,
            p(None),
            browser(issuer.clone(), Box::new(|q| reply(q, Some("oaiapp_1")))),
            Arc::new(Notify::new()),
        )
        .await
        .unwrap_err();
        assert!(e.message.contains("not accepted") && e.message.contains("code expired"));
        assert_eq!(e.registration.as_deref(), Some("oaiapp_1"));

        // The retry reuses the kept client id: no second registration, and the callback may omit it.
        *issuer.dead_code.lock().unwrap() = false;
        let partial = Record {
            client_id: "oaiapp_1".into(),
            ..Record::default()
        };
        let retry: Answer = Box::new(|q| {
            assert_eq!(q["client_id"], "oaiapp_1");
            assert!(!q.contains_key("agent_name_hint") && !q.contains_key("id_token_hint"));
            reply(q, None)
        });
        let rec = sign_in(
            &http,
            p(Some(&partial)),
            browser(issuer.clone(), retry),
            Arc::new(Notify::new()),
        )
        .await
        .unwrap();
        let st = status_of(&spec, Some(&rec));
        assert!(st.signed_in && !st.plan && rec.subject == "user-1");

        // A failure before the registration exists has nothing to keep; a foreign issuer is refused.
        let e = sign_in(
            &http,
            p(None),
            browser(
                issuer.clone(),
                Box::new(|q| {
                    let mut v = reply(q, Some("oaiapp_1"));
                    v.push(("iss".into(), "https://evil.test".into()));
                    v
                }),
            ),
            Arc::new(Notify::new()),
        )
        .await
        .unwrap_err();
        assert!(e.message.contains("another issuer") && e.registration.is_none());
        server.abort();
    }

    #[test]
    fn status_serializes_pending_and_error_for_the_row() {
        let m = manifest("http://i.test", "http://api.test");
        let spec = m.auth.oauth.clone().unwrap();
        let s = status_of(&spec, None);
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!(v["pending"], false);
        assert!(v.get("error").is_none());
        let v = serde_json::to_value(OAuthStatus {
            error: Some("sign-in declined in the browser".into()),
            ..s
        })
        .unwrap();
        assert_eq!(v["error"], "sign-in declined in the browser");
    }

    #[tokio::test]
    async fn declined_consent_forged_state_and_dead_refresh() {
        let issuer = Arc::new(Issuer::default());
        *issuer.scope.lock().unwrap() = "email openid offline_access".into();
        let (base, server) = mock_issuer(issuer.clone()).await;
        let m = manifest(&base, "http://api.test");
        let spec = m.auth.oauth.clone().unwrap();
        let http = crate::llm::LlmState::new().http;
        let p = || SignIn {
            spec: &spec,
            manifest: &m,
            host_id: "urn:uuid:h1",
            saved: None,
            consent: false,
        };
        let run = |a: Answer| {
            sign_in(
                &http,
                p(),
                browser(issuer.clone(), a),
                Arc::new(Notify::new()),
            )
        };

        let e = run(Box::new(|q| {
            vec![
                ("error".into(), "access_denied".into()),
                ("state".into(), q["state"].clone()),
            ]
        }))
        .await
        .unwrap_err()
        .message;
        assert!(e.contains("declined"), "{e}");
        let e = run(Box::new(|_| {
            vec![
                ("code".into(), "c".into()),
                ("state".into(), "forged".into()),
                ("client_id".into(), "oaiapp_1".into()),
            ]
        }))
        .await
        .unwrap_err()
        .message;
        assert!(e.contains("does not belong"), "{e}");
        let e = run(Box::new(|q| reply(q, None))).await.unwrap_err().message;
        assert!(e.contains("no client id"), "{e}");

        // Signed in without plan use: the sign-in is kept, but no token is handed out for requests.
        let rec = run(Box::new(|q| reply(q, Some("oaiapp_1")))).await.unwrap();
        let st = status_of(&spec, Some(&rec));
        assert!(st.signed_in && !st.plan);
        let dir = tempfile::tempdir().unwrap();
        let store = keys::KeyStore::file(dir.path().join("keys.json"));
        let pkg = package(&m);
        save(&store, "chatgpt", &rec).unwrap();
        let state = OAuthState::default();
        let e = access_token(&http, &state, &store, &pkg, false)
            .await
            .unwrap_err();
        assert!(e.contains("plan use isn't enabled"), "{e}");

        // A dead refresh token clears the tokens and asks for a new sign-in.
        let mut rec = rec;
        rec.tokens
            .as_mut()
            .unwrap()
            .scopes
            .push("chatgpt.tokens.use.direct".into());
        save(&store, "chatgpt", &rec).unwrap();
        *issuer.dead_refresh.lock().unwrap() = true;
        let e = access_token(&http, &state, &store, &pkg, true)
            .await
            .unwrap_err();
        assert!(e.contains("sign in again"), "{e}");
        assert!(load(&store, "chatgpt").unwrap().unwrap().tokens.is_none());

        // Cancel stops a sign-in whose browser never comes back.
        let cancel = Arc::new(Notify::new());
        let c2 = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            c2.notify_one();
        });
        let e = sign_in(&http, p(), |_| Ok(()), cancel)
            .await
            .unwrap_err()
            .message;
        assert!(e.contains("cancelled"), "{e}");
        server.abort();
    }
}
