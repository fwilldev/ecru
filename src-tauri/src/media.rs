//! `media://asset/<id>` and `media://preview/<id>`: router asset files for the WebView, with HTTP Range
//! support. Router v0.1.0 ignores Range, so whole files are fetched once, cached, and sliced here.

use std::{collections::VecDeque, sync::Mutex};

use tauri::http::{Request, Response, StatusCode, Uri, header};

/// ponytail: whole-file in-memory cache; stream from disk if videos outgrow this.
const CACHE_BYTES: usize = 256 * 1024 * 1024;

#[derive(Clone)]
struct Entry {
    key: String,
    mime: String,
    body: bytes::Bytes,
}

#[derive(Default)]
pub struct MediaCache(Mutex<VecDeque<Entry>>);

impl MediaCache {
    fn get(&self, key: &str) -> Option<Entry> {
        self.0
            .lock()
            .unwrap()
            .iter()
            .find(|e| e.key == key)
            .cloned()
    }

    fn put(&self, entry: Entry) {
        if entry.body.len() > CACHE_BYTES {
            return;
        }
        let mut q = self.0.lock().unwrap();
        q.push_front(entry);
        while q.iter().map(|e| e.body.len()).sum::<usize>() > CACHE_BYTES {
            q.pop_back();
        }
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

pub fn respond(body: &[u8], mime: &str, range: Option<&str>) -> Response<Vec<u8>> {
    let len = body.len() as u64;
    let builder = Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes");
    let parsed = range.map_or(Ok(None), |r| parse_range(r, len));
    match parsed {
        Ok(Some((start, end))) => builder
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
            .header(header::CONTENT_LENGTH, end - start + 1)
            .body(body[start as usize..=end as usize].to_vec()),
        Ok(None) => builder
            .header(header::CONTENT_LENGTH, len)
            .body(body.to_vec()),
        Err(()) => builder
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{len}"))
            .body(Vec::new()),
    }
    .unwrap()
}

fn status(code: StatusCode) -> Response<Vec<u8>> {
    Response::builder().status(code).body(Vec::new()).unwrap()
}

pub async fn handle(
    req: Request<Vec<u8>>,
    base_url: Option<String>,
    http: &reqwest::Client,
    cache: &MediaCache,
) -> Response<Vec<u8>> {
    let Some((endpoint, id)) = parse_uri(req.uri()) else {
        return status(StatusCode::NOT_FOUND);
    };
    let range = req
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok());
    let key = format!("{endpoint}/{id}");
    if let Some(e) = cache.get(&key) {
        return respond(&e.body, &e.mime, range);
    }
    let Some(base) = base_url else {
        return status(StatusCode::SERVICE_UNAVAILABLE);
    };
    let res = match http
        .get(format!("{base}/v1/assets/{id}/{endpoint}"))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => return status(r.status()),
        Err(e) => {
            log::warn!("media {key}: {e}");
            return status(StatusCode::BAD_GATEWAY);
        }
    };
    let mime = res
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_owned();
    let Ok(body) = res.bytes().await else {
        return status(StatusCode::BAD_GATEWAY);
    };
    let out = respond(&body, &mime, range);
    cache.put(Entry { key, mime, body });
    out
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

    #[test]
    fn responses() {
        let body: Vec<u8> = (0..=255).collect();
        let r = respond(&body, "video/mp4", Some("bytes=10-19"));
        assert_eq!(r.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(r.headers()[header::CONTENT_RANGE], "bytes 10-19/256");
        assert_eq!(r.headers()[header::CONTENT_LENGTH], "10");
        assert_eq!(r.body(), &(10..20).collect::<Vec<u8>>());

        let r = respond(&body, "video/mp4", None);
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(r.headers()[header::ACCEPT_RANGES], "bytes");
        assert_eq!(r.body().len(), 256);

        let r = respond(&body, "video/mp4", Some("bytes=300-"));
        assert_eq!(r.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(r.headers()[header::CONTENT_RANGE], "bytes */256");
    }
}
