//! Partner links: `config/affiliates.yaml` holds the affiliate id per provider, separate from the
//! packages so forks can replace or delete them. An id is filled into `{{affiliate_id}}` of a
//! package's `signup.url` only when the package says `affiliate: true`; otherwise the placeholder
//! is stripped and the plain link is used. Partner links are always on (no user switch; an old
//! `partnerLinks.show` value in app.db is ignored).
//! The UI marks a provider with a resolved partner link "Recommended" and lists it first in
//! Settings and onboarding; model order and prices never see it. `recommend_in` limits the badge
//! to media (Settings › Providers, onboarding) or text (Prompt AI); without it both count.

use std::{collections::BTreeMap, sync::LazyLock};

use serde_json::Value;

use crate::providers::Signup;

const FILE: &str = include_str!("../../config/affiliates.yaml");
const SCHEMA: &str = include_str!("../../config/schemas/affiliates.schema.json");
const PLACEHOLDER: &str = "{{affiliate_id}}";

const SCOPES: [&str; 2] = ["media", "text"];

#[derive(Debug, Clone, PartialEq)]
pub struct Affiliate {
    pub id: String,
    pub recommend_in: Vec<String>,
}

pub type Affiliates = BTreeMap<String, Affiliate>;

static BUNDLED: LazyLock<Affiliates> = LazyLock::new(|| {
    parse(FILE).unwrap_or_else(|e| {
        log::warn!("config/affiliates.yaml: {e}; using plain sign-up links");
        Affiliates::new()
    })
});

/// Validates against the schema and returns the non-empty ids.
pub fn parse(text: &str) -> Result<Affiliates, String> {
    let value: Value = serde_yaml_ng::from_str(text).map_err(|e| e.to_string())?;
    let schema: Value = serde_json::from_str(SCHEMA).expect("schema is JSON");
    let validator = jsonschema::draft202012::new(&schema).expect("schema compiles");
    if let Some(e) = validator.iter_errors(&value).next() {
        return Err(format!("{}: {e}", e.instance_path()));
    }
    Ok(value
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(k, v)| {
            let id = v["affiliate_id"].as_str()?;
            let recommend_in = match v["recommend_in"].as_array() {
                Some(list) => list
                    .iter()
                    .filter_map(|s| s.as_str().map(str::to_owned))
                    .collect(),
                None => SCOPES.map(str::to_owned).to_vec(),
            };
            (!id.is_empty()).then(|| {
                (
                    k.clone(),
                    Affiliate {
                        id: id.to_owned(),
                        recommend_in,
                    },
                )
            })
        })
        .collect())
}

/// The link the UI opens and whether it is labelled as a partner link.
pub fn resolve(provider: &str, signup: &Signup) -> Signup {
    resolve_with(&BUNDLED, provider, signup)
}

pub fn resolve_with(ids: &Affiliates, provider: &str, signup: &Signup) -> Signup {
    match ids.get(provider) {
        Some(a) if signup.affiliate && signup.url.contains(PLACEHOLDER) => Signup {
            url: signup.url.replace(PLACEHOLDER, &a.id),
            affiliate: true,
            recommend_in: a.recommend_in.clone(),
        },
        _ => Signup {
            url: plain(&signup.url),
            affiliate: false,
            recommend_in: Vec::new(),
        },
    }
}

/// Drops what still holds `{{affiliate_id}}`: query parameters (with the partner link's `utm_*`
/// tags) and the fragment are removed; a
/// path-style link (`/r/{{affiliate_id}}`) falls back to the site's root, since the path without
/// the id rarely exists.
pub fn plain(url: &str) -> String {
    if !url.contains(PLACEHOLDER) {
        return url.to_owned();
    }
    let Ok(mut u) = reqwest::Url::parse(url) else {
        return url.to_owned();
    };
    let marker = |s: &str| s.contains(PLACEHOLDER) || s.contains("%7B%7Baffiliate_id%7D%7D");
    if marker(u.path()) {
        u.set_path("/");
        u.set_query(None);
        u.set_fragment(None);
        return u.to_string();
    }
    if u.fragment().is_some_and(marker) {
        u.set_fragment(None);
    }
    let kept: Vec<(String, String)> = u
        .query_pairs()
        .filter(|(k, v)| !v.contains(PLACEHOLDER) && !k.starts_with("utm_"))
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    if kept.is_empty() {
        u.set_query(None);
    } else {
        u.query_pairs_mut().clear().extend_pairs(kept);
    }
    u.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn signup(url: &str, affiliate: bool) -> Signup {
        Signup {
            url: url.into(),
            affiliate,
            recommend_in: Vec::new(),
        }
    }

    fn ids() -> Affiliates {
        [(
            "acme".to_owned(),
            Affiliate {
                id: "abc123".to_owned(),
                recommend_in: vec!["media".into(), "text".into()],
            },
        )]
        .into()
    }

    #[test]
    fn bundled_file_is_valid_and_holds_runpod() {
        let ids = parse(FILE).unwrap();
        assert_eq!(ids["runpod"].id, "oivzn8ov");
        assert_eq!(ids["runpod"].recommend_in, ["media", "text"]);
        // Novita offers a single image model: recommended for text only.
        assert_eq!(ids["novita"].recommend_in, ["text"]);
    }

    #[test]
    fn recommend_in_limits_the_scope() {
        let ids = parse("acme: { affiliate_id: x, recommend_in: [text] }").unwrap();
        let s = signup("https://acme.test/?ref={{affiliate_id}}", true);
        assert_eq!(resolve_with(&ids, "acme", &s).recommend_in, ["text"]);
        assert!(parse("acme: { affiliate_id: x, recommend_in: [video] }").is_err());
        assert!(parse("acme: { affiliate_id: x, recommend_in: [] }").is_err());
    }

    #[test]
    fn rejects_bad_files() {
        assert!(parse("acme: { affiliate_id: 'a b' }").is_err());
        assert!(parse("acme: { id: x }").is_err());
        assert!(parse("Acme: { affiliate_id: x }").is_err());
        assert!(parse("acme: { affiliate_id: x, extra: 1 }").is_err());
        assert!(parse("- acme").is_err());
    }

    #[test]
    fn empty_ids_and_empty_files_mean_no_ids() {
        assert!(parse("acme: { affiliate_id: '' }").unwrap().is_empty());
        assert!(parse("# only comments\n").unwrap().is_empty());
    }

    #[test]
    fn fills_the_id_only_for_affiliate_packages() {
        let s = signup("https://acme.test/?ref={{affiliate_id}}", true);
        let on = resolve_with(&ids(), "acme", &s);
        assert_eq!(on.url, "https://acme.test/?ref=abc123");
        assert!(on.affiliate);

        let not_affiliate = resolve_with(&ids(), "acme", &signup(&s.url, false));
        assert_eq!(not_affiliate.url, "https://acme.test/");
        assert!(!not_affiliate.affiliate);

        let no_id = resolve_with(&ids(), "other", &s);
        assert_eq!(no_id.url, "https://acme.test/");
        assert!(!no_id.affiliate);
    }

    #[test]
    fn a_link_without_placeholder_is_never_labelled() {
        let s = signup("https://acme.test/register", true);
        let r = resolve_with(&ids(), "acme", &s);
        assert_eq!(r.url, "https://acme.test/register");
        assert!(!r.affiliate);
    }

    #[test]
    fn strips_every_url_shape() {
        for (input, want) in [
            (
                "https://x.test/join?ref={{affiliate_id}}",
                "https://x.test/join",
            ),
            (
                "https://x.test/join?ref={{affiliate_id}}&lang=en",
                "https://x.test/join?lang=en",
            ),
            (
                "https://x.test/join?lang=en&ref={{affiliate_id}}",
                "https://x.test/join?lang=en",
            ),
            (
                "https://x.test/join?lang=en&via=ecru-{{affiliate_id}}&utm=a",
                "https://x.test/join?lang=en&utm=a",
            ),
            (
                "https://x.test/?ref={{affiliate_id}}&utm_source=affiliate",
                "https://x.test/",
            ),
            ("https://x.test/r/{{affiliate_id}}", "https://x.test/"),
            (
                "https://x.test/invite/{{affiliate_id}}/signup?x=1",
                "https://x.test/",
            ),
            (
                "https://x.test/signup#ref={{affiliate_id}}",
                "https://x.test/signup",
            ),
            ("https://x.test/register", "https://x.test/register"),
            (
                "https://x.test/register?plan=pro",
                "https://x.test/register?plan=pro",
            ),
        ] {
            assert_eq!(plain(input), want, "{input}");
        }
    }

    #[test]
    fn filled_links_keep_their_shape() {
        for (input, want) in [
            (
                "https://x.test/?ref={{affiliate_id}}",
                "https://x.test/?ref=abc123",
            ),
            (
                "https://x.test/r/{{affiliate_id}}",
                "https://x.test/r/abc123",
            ),
            (
                "https://x.test/?lang=en&fpr={{affiliate_id}}",
                "https://x.test/?lang=en&fpr=abc123",
            ),
        ] {
            assert_eq!(resolve_with(&ids(), "acme", &signup(input, true)).url, want);
        }
    }

    #[test]
    fn bundled_partner_links_are_always_on() {
        let reg = crate::providers::Registry::discover(
            &crate::providers::tests::repo_providers(),
            std::path::Path::new("/none"),
            false,
            &|_| Err("not checked".into()),
        );
        let runpod = reg.get("runpod").unwrap();
        let on = runpod.info(&[]).signup.unwrap();
        assert_eq!(
            on.url,
            "https://console.runpod.io/signup?ref=oivzn8ov&skip_onboarding=1"
        );
        assert!(on.affiliate);
        let comet = reg.get("cometapi").unwrap();
        let on = comet.info(&[]).signup.unwrap();
        assert_eq!(on.url, "https://www.cometapi.com/?ref=wss");
        assert!(on.affiliate);
        let nano = reg.get("nanogpt").unwrap();
        let on = nano.info(&[]).signup.unwrap();
        assert_eq!(on.url, "https://nano-gpt.com/r/bwcMYpjq");
        assert!(on.affiliate);
        // A resolved partner link is what marks a provider "Recommended" (onboarding and Settings).
        let novita = reg.get("novita").unwrap();
        let on = novita.info(&[]).signup.unwrap();
        assert_eq!(
            on.url,
            "https://novita.ai/?ref=yjuwyza&utm_source=affiliate"
        );
        assert!(on.affiliate);
        assert_eq!(on.recommend_in, ["text"]);
        let no_id = resolve_with(
            &Affiliates::new(),
            "novita",
            novita.manifest.as_ref().unwrap().signup.as_ref().unwrap(),
        );
        assert_eq!(no_id.url, "https://novita.ai/");
        assert!(!no_id.affiliate);
        let wavespeed = reg.get("wavespeed").unwrap();
        let on = wavespeed.info(&[]).signup.unwrap();
        assert_eq!(on.url, "https://wavespeed.ai/?ref=wss");
        assert!(on.affiliate);
        // Every other bundled package has no id yet: plain, unlabelled links.
        for p in reg.packages.iter().filter(|p| {
            !["runpod", "cometapi", "nanogpt", "novita", "wavespeed"].contains(&p.id.as_str())
        }) {
            if let Some(s) = p.info(&[]).signup {
                assert!(!s.affiliate, "{}", p.id);
                assert!(!s.url.contains("affiliate_id"), "{}", p.id);
            }
        }
    }
}
