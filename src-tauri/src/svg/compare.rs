//! Paid, manual only: the H6 comparison of cheap text models for SVG work (create, whole-file edit,
//! JSON operations), every answer through the real sanitizer and applier. Reads the OpenRouter key
//! from `~/.ecru-secrets/openrouter.key` at run time and stops once 0.08 USD are spent.
//! `cargo test --lib svg::compare -- --ignored --nocapture`; PNGs land in the temp dir.

use serde_json::{Value, json};

use super::{edit, sanitize, tree};

const MODELS: [&str; 2] = ["deepseek/deepseek-v4.1-flash", "qwen/qwen3.7-flash"];
const STOP_AT_USD: f64 = 0.08;

const CREATE: &str = include_str!("../../../src/prompt-ai/prompts/svg.create.md");
const EDIT: &str = include_str!("../../../src/prompt-ai/prompts/svg.edit.md");
const OPS: &str = include_str!("../../../src/prompt-ai/prompts/svg.ops.md");

const ICON: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect id="bg" width="64" height="64" fill="#ffffff"/><path id="hull" d="M8 40 L56 40 L48 52 L16 52 Z" fill="#d62828"/><path id="sail" d="M32 8 L32 38 L14 38 Z" fill="#1d4ed8"/><line x1="32" y1="8" x2="32" y2="40" stroke="#222222" stroke-width="2"/></svg>"##;
const LOGO: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 80"><circle cx="40" cy="40" r="28" fill="#7c2d12"/><text id="name" x="80" y="50" font-family="Georgia, serif" font-size="28" fill="#1c1917">Ember &amp; Oak</text></svg>"##;
const SHAPE: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#f3ead8"/><circle id="dot" cx="50" cy="50" r="30" fill="#0b1b3a"/></svg>"##;

fn large() -> String {
    let mut s = String::from(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 460"><text id="title" x="10" y="30" font-size="24" font-family="Arial">Summer Sale</text><g id="grid">"##,
    );
    for i in 0..400 {
        let (x, y) = (15 + (i % 20) * 20, 55 + (i / 20) * 20);
        let fill = if i % 3 == 0 { "#e11d48" } else { "#2563eb" };
        s.push_str(&format!(
            r#"<circle cx="{x}" cy="{y}" r="8" fill="{fill}"/>"#
        ));
    }
    s.push_str("</g></svg>");
    s
}

const ICON_HINT: &str = "Style: flat icon, few solid shapes, no gradients, readable at 24 px.";
const LOGO_HINT: &str =
    "Style: logo, simple geometric marks, at most three colours, any wording as real <text>.";
const ILLU_HINT: &str =
    "Style: flat illustration with a small harmonious palette and layered shapes.";

fn key() -> String {
    let p = std::path::PathBuf::from(std::env::var("HOME").unwrap())
        .join(".ecru-secrets/openrouter.key");
    std::fs::read_to_string(p).unwrap().trim().to_owned()
}

async fn usage(http: &reqwest::Client, key: &str) -> f64 {
    let v: Value = http
        .get("https://openrouter.ai/api/v1/key")
        .bearer_auth(key)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    v["data"]["usage"].as_f64().unwrap()
}

struct Answer {
    text: String,
    cost: f64,
    tokens: (u64, u64),
}

async fn chat(
    http: &reqwest::Client,
    key: &str,
    model: &str,
    system: &str,
    user: &str,
    max: u32,
) -> Result<Answer, String> {
    let mut body = json!({
        "model": model,
        "max_tokens": max,
        "messages": [{ "role": "system", "content": system }, { "role": "user", "content": user }],
        "reasoning": { "enabled": false },
        "usage": { "include": true },
    });
    for attempt in 0..2 {
        let r = http
            .post("https://openrouter.ai/api/v1/chat/completions")
            .bearer_auth(key)
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let status = r.status();
        let v: Value = r.json().await.map_err(|e| e.to_string())?;
        if status.as_u16() == 400 && attempt == 0 {
            body.as_object_mut().unwrap().remove("reasoning");
            continue;
        }
        if !status.is_success() {
            return Err(format!("HTTP {status}: {}", v["error"]["message"]));
        }
        return Ok(Answer {
            text: v["choices"][0]["message"]["content"]
                .as_str()
                .unwrap_or_default()
                .to_owned(),
            cost: v["usage"]["cost"].as_f64().unwrap_or(0.0),
            tokens: (
                v["usage"]["prompt_tokens"].as_u64().unwrap_or(0),
                v["usage"]["completion_tokens"].as_u64().unwrap_or(0),
            ),
        });
    }
    unreachable!()
}

/// Checks an answer the way the app does; returns `(valid, dropped, elements, KB, note)`.
fn judge(
    task: &str,
    input: &str,
    answer: &str,
    png: &std::path::Path,
) -> (bool, usize, usize, f64, String) {
    let (root, dropped, note) = if task == "ops-large" {
        let mut r = sanitize::parse(input).unwrap();
        let ops = match edit::extract_ops(answer) {
            Ok(o) => o,
            Err(e) => return (false, 0, 0, 0.0, e),
        };
        let applied = edit::apply(&mut r, &ops);
        let r = sanitize::parse(&sanitize::serialize(&r)).unwrap();
        let title = edit::texts(&r)
            .first()
            .map(|t| t.text.clone())
            .unwrap_or_default();
        let red = edit::palette(&r).iter().any(|s| s.color == "#e11d48");
        let note = format!(
            "{} ops applied, {} rejected; title `{title}`; red left: {red}",
            applied.applied,
            applied.rejected.len()
        );
        (r, 0, note)
    } else {
        let Some(src) = edit::extract_svg(answer) else {
            return (false, 0, 0, 0.0, "no <svg> in the answer".into());
        };
        match sanitize::parse_counted(src) {
            Ok((r, dropped)) => {
                let note = match task {
                    "recolor" => {
                        let p: Vec<String> =
                            edit::palette(&r).into_iter().map(|s| s.color).collect();
                        format!(
                            "navy: {}, cream: {}",
                            p.contains(&"#0b1b3a".into()),
                            p.contains(&"#f3ead8".into())
                        )
                    }
                    "font-swap" => format!(
                        "font: {:?}",
                        edit::texts(&r).first().and_then(|t| t.font_family.clone())
                    ),
                    "shape" => {
                        let names: Vec<String> =
                            edit::elements(&r).into_iter().map(|e| e.name).collect();
                        format!(
                            "circle left: {}, rects: {}",
                            names.contains(&"circle".into()),
                            names.iter().filter(|n| *n == "rect").count()
                        )
                    }
                    _ => format!("texts: {}", edit::texts(&r).len()),
                };
                (r, dropped, note)
            }
            Err(e) => return (false, 0, 0, 0.0, e),
        }
    };
    let code = sanitize::serialize(&root);
    let rendered = tree(&code).and_then(|t| {
        let (w, h) = super::fit(t.size(), 384);
        super::render(&t, w, h)?
            .encode_png()
            .map_err(|e| e.to_string())
    });
    let ok = match rendered {
        Ok(b) => {
            std::fs::write(png, b).unwrap();
            true
        }
        Err(_) => false,
    };
    (ok, dropped, root.count(), code.len() as f64 / 1024.0, note)
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "paid: OpenRouter text models, stops at 0.08 USD"]
async fn llm_compare() {
    let http = reqwest::Client::new();
    let key = key();
    let start = usage(&http, &key).await;
    println!("OpenRouter usage before: {start:.6} USD");
    let big = large();
    let big_outline = edit::outline(&sanitize::parse(&big).unwrap(), &[]);
    let tasks: Vec<(&str, &str, String, u32, &str)> = vec![
        (
            "icon",
            CREATE,
            format!("A paper boat\n\n{ICON_HINT}"),
            8000,
            "",
        ),
        (
            "logo-text",
            CREATE,
            format!("Logo for a coffee roastery called \"Ember & Oak\"\n\n{LOGO_HINT}"),
            8000,
            "",
        ),
        (
            "illustration",
            CREATE,
            format!("A lighthouse on a cliff at dusk\n\n{ILLU_HINT}"),
            8000,
            "",
        ),
        (
            "recolor",
            EDIT,
            format!(
                "Instruction: Recolour it to navy #0b1b3a and cream #f3ead8 only.\n\nSVG:\n{ICON}"
            ),
            12000,
            ICON,
        ),
        (
            "font-swap",
            EDIT,
            format!("Instruction: Replace the font with Archivo.\n\nSVG:\n{LOGO}"),
            12000,
            LOGO,
        ),
        (
            "shape",
            EDIT,
            format!(
                "Instruction: Make the circle a rounded square of the same size.\n\nSVG:\n{SHAPE}"
            ),
            12000,
            SHAPE,
        ),
        (
            "ops-large",
            OPS,
            format!(
                "Instruction: Change the title to \"Spring Sale\" and make every red circle green.\n\nOutline:\n{big_outline}"
            ),
            4000,
            &big,
        ),
    ];
    let dir = std::env::temp_dir().join("ecru-h6");
    std::fs::create_dir_all(&dir).unwrap();
    println!(
        "| Model | Task | Valid SVG | Sanitizer removed | Elements | KB | Tokens in/out | USD | Check |"
    );
    println!("|---|---|---|---|---|---|---|---|---|");
    'outer: for (task, system, user, max, input) in &tasks {
        for model in MODELS {
            let spent = usage(&http, &key).await - start;
            if spent >= STOP_AT_USD {
                println!("stopped: {spent:.4} USD spent");
                break 'outer;
            }
            let short = model.split('/').nth(1).unwrap_or(model);
            match chat(&http, &key, model, system, user, *max).await {
                Ok(a) => {
                    std::fs::write(dir.join(format!("{short}-{task}.txt")), &a.text).unwrap();
                    let png = dir.join(format!("{short}-{task}.png"));
                    let (ok, dropped, n, kb, note) = judge(task, input, &a.text, &png);
                    println!(
                        "| {short} | {task} | {ok} | {dropped} | {n} | {kb:.1} | {}/{} | {:.5} | {note} |",
                        a.tokens.0, a.tokens.1, a.cost
                    );
                }
                Err(e) => println!("| {short} | {task} | error | | | | | | {e} |"),
            }
        }
    }
    let end = usage(&http, &key).await;
    println!(
        "OpenRouter usage after: {end:.6} USD (this run {:.6})",
        end - start
    );
    println!("outputs: {}", dir.display());
}
