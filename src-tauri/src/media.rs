//! `media://asset/<id>` and `media://preview/<id>`: router asset files for the WebView, read straight from
//! disk with HTTP Range support. Router v0.1.0's `/file` and `/preview` ignore Range and return whole files,
//! so Ecru asks the router only for the file path (`GET /v1/assets/{id}`, cached) and slices the file itself.
//! Nothing is buffered beyond one chunk per request, and at most `PARALLEL` requests read at once.

use std::{
    collections::HashMap,
    io::SeekFrom,
    path::{Path, PathBuf},
    sync::Mutex,
};

use tauri::http::{Request, Response, StatusCode, Uri, header};
use tokio::{
    io::{AsyncReadExt, AsyncSeekExt},
    sync::Semaphore,
};

/// Longest slice per response. Players ask for open ranges (`bytes=0-`) and request the rest as they go.
pub const CHUNK: u64 = 4 * 1024 * 1024;
/// Files above this are only served in ranges, so a stray full request cannot pull a video into RAM.
const WHOLE_MAX: u64 = 32 * 1024 * 1024;
const PARALLEL: usize = 6;
/// ponytail: cleared when full; an LRU only if thumbnails of more than this many assets churn.
const PATHS_MAX: usize = 20_000;

#[derive(Clone)]
struct Located {
    file: PathBuf,
    mime: String,
    preview: Option<PathBuf>,
}

pub struct Media {
    paths: Mutex<HashMap<String, Located>>,
    gate: Semaphore,
    /// Files outside this directory are never served, whatever the router answers.
    root: PathBuf,
}

impl Media {
    pub fn new(router_home: &Path) -> Self {
        Self {
            paths: Mutex::default(),
            gate: Semaphore::new(PARALLEL),
            root: router_home.to_path_buf(),
        }
    }

    pub fn forget(&self, id: &str) {
        self.paths.lock().unwrap().remove(id);
    }

    async fn locate(
        &self,
        id: &str,
        base: &str,
        http: &reqwest::Client,
    ) -> Result<Located, StatusCode> {
        if let Some(l) = self.paths.lock().unwrap().get(id) {
            return Ok(l.clone());
        }
        let res = http
            .get(format!("{base}/v1/assets/{id}"))
            .send()
            .await
            .map_err(|_| StatusCode::BAD_GATEWAY)?;
        if !res.status().is_success() {
            return Err(res.status());
        }
        let v: serde_json::Value = res.json().await.map_err(|_| StatusCode::BAD_GATEWAY)?;
        let file = v["path"].as_str().ok_or(StatusCode::NOT_FOUND)?;
        let l = Located {
            file: file.into(),
            mime: v["mime"]
                .as_str()
                .unwrap_or("application/octet-stream")
                .into(),
            preview: v["preview"].as_str().map(PathBuf::from),
        };
        let mut paths = self.paths.lock().unwrap();
        if paths.len() >= PATHS_MAX {
            paths.clear();
        }
        paths.insert(id.to_owned(), l.clone());
        Ok(l)
    }
}

/// `(router endpoint, asset id)`. Accepts `media://asset/<id>` and Windows' `http://media.localhost/asset/<id>`.
pub fn parse_uri(uri: &Uri) -> Option<(&'static str, String)> {
    let host = uri.host().filter(|h| !h.ends_with("localhost"));
    let parts: Vec<&str> = host
        .into_iter()
        .chain(uri.path().split('/').filter(|s| !s.is_empty()))
        .collect();
    let [kind, id] = parts[..] else { return None };
    let endpoint = match kind {
        "asset" => "file",
        "preview" => "preview",
        _ => return None,
    };
    let id_ok = !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    id_ok.then(|| (endpoint, id.to_owned()))
}

/// Single `bytes=` range → inclusive `(start, end)`. `Ok(None)`: serve the whole body (no, multi or malformed
/// range, as RFC 9110 allows). `Err(())`: unsatisfiable (416).
pub fn parse_range(header: &str, len: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(spec) = header.trim().strip_prefix("bytes=") else {
        return Ok(None);
    };
    if spec.contains(',') {
        return Ok(None);
    }
    let Some((a, b)) = spec.trim().split_once('-') else {
        return Ok(None);
    };
    let (a, b) = (a.trim(), b.trim());
    match (a.parse::<u64>(), b.parse::<u64>()) {
        (Ok(start), Ok(end)) if start <= end => (start < len)
            .then(|| Some((start, end.min(len - 1))))
            .ok_or(()),
        (Ok(start), Err(_)) if b.is_empty() => {
            (start < len).then(|| Some((start, len - 1))).ok_or(())
        }
        (Err(_), Ok(n)) if a.is_empty() => (n > 0 && len > 0)
            .then(|| Some((len - n.min(len), len - 1)))
            .ok_or(()),
        _ => Ok(None),
    }
}

/// Error answers carry CORS too: without it the window's `fetch` sees only an opaque network
/// error ("Load failed") instead of the status.
fn status(code: StatusCode) -> Response<Vec<u8>> {
    Response::builder()
        .status(code)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(Vec::new())
        .unwrap()
}

/// Serves `path` for a request with an optional Range header, reading only the bytes it sends.
pub async fn serve_file(path: &Path, mime: &str, range: Option<&str>) -> Response<Vec<u8>> {
    let Ok(mut f) = tokio::fs::File::open(path).await else {
        return status(StatusCode::NOT_FOUND);
    };
    let Ok(len) = f.metadata().await.map(|m| m.len()) else {
        return status(StatusCode::NOT_FOUND);
    };
    let builder = Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        // The image editor reads pixels into WebGL, which needs CORS from the app origin.
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "max-age=31536000, immutable");
    let parsed = match range.map_or(Ok(None), |r| parse_range(r, len)) {
        // A big file without a range still goes out in ranges: the player retries with `Range`.
        Ok(None) if len > WHOLE_MAX => Ok(Some((0, len - 1))),
        p => p,
    };
    match parsed {
        Ok(Some((start, end))) => {
            let end = end.min(start + CHUNK - 1);
            let mut buf = vec![0; (end - start + 1) as usize];
            if f.seek(SeekFrom::Start(start)).await.is_err()
                || f.read_exact(&mut buf).await.is_err()
            {
                return status(StatusCode::INTERNAL_SERVER_ERROR);
            }
            builder
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
                .header(header::CONTENT_LENGTH, buf.len())
                .body(buf)
                .unwrap()
        }
        Ok(None) => {
            let mut buf = Vec::with_capacity(len as usize);
            if f.read_to_end(&mut buf).await.is_err() {
                return status(StatusCode::INTERNAL_SERVER_ERROR);
            }
            builder
                .header(header::CONTENT_LENGTH, buf.len())
                .body(buf)
                .unwrap()
        }
        Err(()) => builder
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{len}"))
            .body(Vec::new())
            .unwrap(),
    }
}

pub async fn handle(
    req: Request<Vec<u8>>,
    base_url: Option<String>,
    http: &reqwest::Client,
    media: &Media,
) -> Response<Vec<u8>> {
    let Some((endpoint, id)) = parse_uri(req.uri()) else {
        return status(StatusCode::NOT_FOUND);
    };
    let range = req
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok());
    let Ok(_permit) = media.gate.acquire().await else {
        return status(StatusCode::SERVICE_UNAVAILABLE);
    };
    let Some(base) = base_url else {
        return status(StatusCode::SERVICE_UNAVAILABLE);
    };
    let l = match media.locate(&id, &base, http).await {
        Ok(l) => l,
        Err(code) => return status(code),
    };
    if crate::svg::is_svg_file(&l.file, &l.mime) {
        return crate::svg::serve(endpoint, &id, &l.file, &media.root).await;
    }
    let (path, mime) = match endpoint {
        "preview" => match l.preview {
            Some(p) => (p, "image/jpeg".to_owned()),
            None => return status(StatusCode::NOT_FOUND),
        },
        _ => (l.file, l.mime),
    };
    let inside = match (path.canonicalize(), media.root.canonicalize()) {
        (Ok(p), Ok(root)) => p.starts_with(root),
        _ => false,
    };
    if !inside {
        log::warn!("media {id}: path outside the router home refused");
        return status(StatusCode::FORBIDDEN);
    }
    serve_file(&path, &mime, range).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_uris_on_all_platforms() {
        let p = |s: &str| parse_uri(&s.parse().unwrap());
        assert_eq!(
            p("media://asset/ab12_cd-3"),
            Some(("file", "ab12_cd-3".into()))
        );
        assert_eq!(p("media://preview/ab12"), Some(("preview", "ab12".into())));
        assert_eq!(
            p("http://media.localhost/asset/ab12"),
            Some(("file", "ab12".into()))
        );
        assert_eq!(
            p("media://localhost/preview/ab12"),
            Some(("preview", "ab12".into()))
        );
        assert_eq!(p("media://asset/..%2Fkeys"), None);
        assert_eq!(p("media://asset/a/b"), None);
        assert_eq!(p("media://other/ab12"), None);
    }

    #[test]
    fn range_parsing() {
        assert_eq!(parse_range("bytes=0-99", 1000), Ok(Some((0, 99))));
        assert_eq!(parse_range("bytes=900-", 1000), Ok(Some((900, 999))));
        assert_eq!(parse_range("bytes=-100", 1000), Ok(Some((900, 999))));
        assert_eq!(parse_range("bytes=-5000", 1000), Ok(Some((0, 999))));
        assert_eq!(parse_range("bytes=500-5000", 1000), Ok(Some((500, 999))));
        assert_eq!(parse_range("bytes=1000-", 1000), Err(()));
        assert_eq!(parse_range("bytes=-0", 1000), Err(()));
        assert_eq!(parse_range("bytes=0-1,5-6", 1000), Ok(None));
        assert_eq!(parse_range("bytes=9-1", 1000), Ok(None));
        assert_eq!(parse_range("items=0-1", 1000), Ok(None));
        assert_eq!(parse_range("bytes=0-", 0), Err(()));
    }

    #[tokio::test]
    async fn streams_ranges_from_disk() {
        let dir = tempfile::tempdir().unwrap();
        let small = dir.path().join("small.bin");
        let body: Vec<u8> = (0..=255).collect();
        std::fs::write(&small, &body).unwrap();

        let r = serve_file(&small, "video/mp4", Some("bytes=10-19")).await;
        assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(r.headers()[header::CONTENT_RANGE], "bytes 10-19/256");
        assert_eq!(r.headers()[header::CONTENT_LENGTH], "10");
        assert_eq!(r.body(), &(10..20).collect::<Vec<u8>>());

        let r = serve_file(&small, "image/png", None).await;
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(r.headers()[header::ACCEPT_RANGES], "bytes");
        assert_eq!(r.body().len(), 256);

        let r = serve_file(&small, "video/mp4", Some("bytes=300-")).await;
        assert_eq!(r.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(r.headers()[header::CONTENT_RANGE], "bytes */256");

        // Open ranges and range-less requests of big files are capped at one chunk.
        let big = dir.path().join("big.bin");
        let f = std::fs::File::create(&big).unwrap();
        f.set_len(WHOLE_MAX + 10).unwrap();
        let len = WHOLE_MAX + 10;
        let r = serve_file(&big, "video/mp4", Some("bytes=0-")).await;
        assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(r.body().len() as u64, CHUNK);
        assert_eq!(
            r.headers()[header::CONTENT_RANGE],
            format!("bytes 0-{}/{len}", CHUNK - 1).as_str()
        );
        let r = serve_file(&big, "video/mp4", None).await;
        assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(r.body().len() as u64, CHUNK);
        let r = serve_file(&big, "video/mp4", Some(&format!("bytes={}-", len - 5))).await;
        assert_eq!(r.body().len(), 5);

        let r = serve_file(&dir.path().join("missing"), "image/png", None).await;
        assert_eq!(r.status(), StatusCode::NOT_FOUND);
    }
}
