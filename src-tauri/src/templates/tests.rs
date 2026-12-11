use super::*;

fn obj(v: Value) -> Map<String, Value> {
    v.as_object().cloned().unwrap()
}

fn kit() -> Brand {
    serde_json::from_value(json!({
        "id": "b1",
        "name": "Acme",
        "handle": "@acme",
        "logos": { "default": "logo1", "dark": "logo-dark" },
        "colors": { "primary": "#ff3300", "text": "#fafafa" },
        "fonts": ["fraunces"],
        "text_styles": { "headline": { "font": "fraunces", "weight": 800, "size_pct": 8, "color": "#ff3300", "uppercase": true } },
        "style_phrase": "warm film look",
        "style_refs": ["ref1", "ref2"],
        "logo_placement": { "anchor": "top-left", "width_pct": 12 }
    }))
    .unwrap()
}

fn post() -> Template {
    starters()
        .into_iter()
        .find(|t| t.id == "starter-ig-post")
        .unwrap()
}

fn ops(steps: &[Map<String, Value>], i: usize) -> Vec<Value> {
    steps[i]["ops"].as_array().unwrap().clone()
}

fn layer<'a>(ops: &'a [Value], id: &str) -> Option<&'a Value> {
    ops.iter().find(|o| o["id"] == id)
}

#[test]
fn every_starter_is_valid_with_and_without_a_brand_kit() {
    let all = starters();
    assert_eq!(all.len(), 9);
    for t in &all {
        check_template(t, None).unwrap_or_else(|e| panic!("{}: {e}", t.name));
        check_template(t, Some(&kit())).unwrap_or_else(|e| panic!("{} + kit: {e}", t.name));
    }
    assert!(all.iter().any(|t| t.kind == "video"));
}

#[test]
fn placeholders_styles_and_logo_resolve_from_the_brand_kit() {
    let b = kit();
    let vars = obj(json!({ "image": "img1", "headline": "Hallo Welt" }));
    let steps = expand(&post(), Some(&b), &vars, &Map::new()).unwrap();
    assert_eq!(steps.len(), 1);
    assert_eq!(steps[0]["source"], "img1");
    let o = ops(&steps, 0);
    assert_eq!(layer(&o, "canvas").unwrap()["width"], 1080);
    assert_eq!(layer(&o, "canvas").unwrap()["height"], 1350);
    let h = layer(&o, "headline").unwrap();
    assert_eq!(h["text"], "Hallo Welt");
    assert_eq!(h["font"], "fraunces");
    assert_eq!(h["color"], "#ff3300");
    assert_eq!(h["uppercase"], true);
    // Explicit fields of the template win over the style.
    assert_eq!(h["max_width_pct"], 70);
    assert!(h.get("style").is_none());
    let logo = layer(&o, "logo").unwrap();
    assert_eq!(logo["asset"], "logo-dark");
    // The template's own placement wins over the kit's default placement.
    assert_eq!(logo["anchor"], "bottom-right");
    crate::local_edit::check(&steps[0]).unwrap();
}

#[test]
fn without_a_brand_kit_neutral_defaults_apply_and_the_logo_layer_goes() {
    let vars = obj(json!({ "image": "img1" }));
    let steps = expand(&post(), None, &vars, &Map::new()).unwrap();
    let o = ops(&steps, 0);
    assert!(layer(&o, "logo").is_none(), "no logo without a kit");
    assert!(layer(&o, "headline").is_none(), "optional empty text goes");
    assert!(layer(&o, "scrim").is_some());
    let quote = starters()
        .into_iter()
        .find(|t| t.id == "starter-quote")
        .unwrap();
    let steps = expand(
        &quote,
        None,
        &obj(json!({ "image": "i", "quote": "Q" })),
        &Map::new(),
    )
    .unwrap();
    let o = ops(&steps, 0);
    assert_eq!(layer(&o, "shade").unwrap()["fill"], "#111111");
    assert_eq!(layer(&o, "quote").unwrap()["font"], "archivo");
}

#[test]
fn inline_placeholders_brand_refs_and_logo_placement() {
    let t = Template {
        name: "Gen".into(),
        slots: serde_json::from_value(
            json!([{ "key": "subject", "label": "Subject", "type": "text", "required": true }]),
        )
        .unwrap(),
        steps: vec![
            obj(
                json!({ "action": "generate", "model": "p:m", "prompt": "{{slot:subject}}, {{brand.style}}", "references": ["{{brand.refs}}"] }),
            ),
            obj(
                json!({ "action": "local_edit", "source": "{{step:1}}", "ops": [
                { "op": "canvas" },
                { "id": "logo", "op": "overlay_image", "asset": "{{brand.logo}}" },
                { "op": "text", "text": "{{brand.handle}}", "font": "{{brand.font.headline}}", "color": "{{brand.color.primary}}" }
            ] }),
            ),
        ],
        ..Template::default()
    };
    check_template(&t, Some(&kit())).unwrap();
    let steps = expand(
        &t,
        Some(&kit()),
        &obj(json!({ "subject": "a red bike" })),
        &Map::new(),
    )
    .unwrap();
    assert_eq!(steps[0]["prompt"], "a red bike, warm film look");
    assert_eq!(steps[0]["references"], json!(["ref1", "ref2"]));
    let o = ops(&steps, 1);
    assert_eq!(o[1]["asset"], "logo1");
    assert_eq!(o[1]["anchor"], "top-left");
    assert_eq!(o[1]["width_pct"], 12);
    assert_eq!(o[2]["text"], "@acme");
    assert_eq!(o[2]["font"], "fraunces");
    assert_eq!(o[2]["color"], "#ff3300");
    assert_eq!(steps[1]["source"], "{{step:1}}");
    let none = expand(&t, None, &obj(json!({ "subject": "x" })), &Map::new()).unwrap();
    assert_eq!(none[0]["prompt"], "x");
    assert_eq!(none[0]["references"], json!([]));
}

#[test]
fn overrides_patch_layers_and_the_format_only_for_this_run() {
    let t = post();
    let vars = obj(json!({ "image": "img1", "headline": "Hi" }));
    let ov = obj(json!({
        "logo": { "anchor": "bottom-left" },
        "headline": { "color": "#00ff00", "uppercase": null },
        "format": { "width": 1080, "height": 1920 }
    }));
    let steps = expand(&t, Some(&kit()), &vars, &ov).unwrap();
    let o = ops(&steps, 0);
    assert_eq!(layer(&o, "logo").unwrap()["anchor"], "bottom-left");
    assert_eq!(layer(&o, "headline").unwrap()["color"], "#00ff00");
    // `null` removed the field from the template's op; the style still fills it.
    assert_eq!(layer(&o, "headline").unwrap()["uppercase"], true);
    assert_eq!(layer(&o, "canvas").unwrap()["height"], 1920);
    assert_eq!(t, post(), "the template itself is unchanged");
    let e = expand(&t, None, &vars, &obj(json!({ "badge": { "x": 1 } }))).unwrap_err();
    assert!(
        e.contains("no layer `badge`") && e.contains("headline, logo"),
        "{e}"
    );
    assert!(expand(&t, None, &vars, &obj(json!({ "format": { "width": 3 } }))).is_err());
}

#[test]
fn batches_make_one_step_group_per_value() {
    let mut t = post();
    t.steps.push(obj(json!({ "action": "edit", "op": "reframe", "params": { "asset_id": "{{step:1}}", "aspect": "1:1" } })));
    let vars = obj(json!({ "image": ["a", "b", "c"], "headline": "Same" }));
    let steps = expand(&t, None, &vars, &Map::new()).unwrap();
    assert_eq!(steps.len(), 6);
    assert_eq!(steps[2]["source"], "b");
    assert_eq!(steps[3]["params"]["asset_id"], "{{step:3}}");
    assert_eq!(steps[5]["params"]["asset_id"], "{{step:5}}");
    let many = obj(json!({ "image": vec!["x"; 11] }));
    assert!(
        expand(&t, None, &many, &Map::new())
            .unwrap_err()
            .contains("at most 20")
    );
    let two = obj(json!({ "image": ["a"], "headline": ["x", "y"] }));
    assert!(
        expand(&post(), None, &two, &Map::new())
            .unwrap_err()
            .contains("only one slot")
    );
    let too_many = obj(json!({ "image": vec!["x"; 21] }));
    assert!(
        expand(&post(), None, &too_many, &Map::new())
            .unwrap_err()
            .contains("1 to 20")
    );
}

#[test]
fn slot_values_are_checked() {
    let t = post();
    assert!(
        expand(&t, None, &Map::new(), &Map::new())
            .unwrap_err()
            .contains("fill the slot `image`")
    );
    assert!(
        expand(&t, None, &obj(json!({ "image": "../x" })), &Map::new())
            .unwrap_err()
            .contains("asset id")
    );
    assert!(
        expand(
            &t,
            None,
            &obj(json!({ "image": "a", "logo": "x" })),
            &Map::new()
        )
        .unwrap_err()
        .contains("no slot `logo`")
    );
    let story = starters()
        .into_iter()
        .find(|t| t.id == "starter-story")
        .unwrap();
    let s = expand(&story, None, &obj(json!({ "image": "a" })), &Map::new()).unwrap();
    assert_eq!(ops(&s, 0)[0]["fit"], "contain", "choice default");
    assert!(
        expand(
            &story,
            None,
            &obj(json!({ "image": "a", "fit": "stretch" })),
            &Map::new()
        )
        .unwrap_err()
        .contains("one of contain, cover")
    );
}

#[test]
fn template_validation_names_the_problem() {
    let base = post();
    let bad = |f: &dyn Fn(&mut Template), want: &str| {
        let mut t = base.clone();
        f(&mut t);
        let e = check_template(&t, None).unwrap_err();
        assert!(e.contains(want), "{want}: {e}");
    };
    bad(&|t| t.name = " ".into(), "needs a name");
    bad(&|t| t.kind = "gif".into(), "image or video");
    bad(&|t| t.width = 5, "16 to 8192");
    bad(&|t| t.steps.clear(), "1 to 6 steps");
    bad(&|t| t.slots[0].kind = "audio".into(), "type is one of");
    bad(&|t| t.slots[1].key = "image".into(), "unique");
    bad(
        &|t| t.steps[0]["source"] = json!("{{slot:photo}}"),
        "no slot `photo`",
    );
    bad(
        &|t| t.steps[0]["ops"][2]["text"] = json!("{{brand.nope}}"),
        "unknown placeholder",
    );
    bad(
        &|t| t.steps[0]["ops"][2]["style"] = json!("fancy"),
        "no text style `fancy`",
    );
    bad(&|t| t.steps[0]["ops"][1]["fill"] = json!(5), "`fill`");
    bad(
        &|t| t.steps[0]["action"] = json!("character"),
        "a template step is one of",
    );
    bad(
        &|t| {
            t.kind = "video".into();
            t.steps[0]["ops"]
                .as_array_mut()
                .unwrap()
                .push(json!({ "op": "flip", "axis": "h" }));
        },
        "on a video",
    );
}

#[test]
fn seeding_adds_only_new_starters() {
    let all = starters();
    assert_eq!(to_seed(all.clone(), &[]).len(), 9);
    // An install that had the first five gets only the product starters.
    let first: Vec<String> = all.iter().take(5).map(|t| t.id.clone()).collect();
    let ids: Vec<String> = to_seed(all.clone(), &first)
        .into_iter()
        .map(|t| t.id)
        .collect();
    assert_eq!(
        ids,
        [
            "starter-product-shot",
            "starter-product-ad",
            "starter-product-ad-story",
            "starter-product-video"
        ]
    );
    let seeded = vec!["starter-ig-post".to_owned(), "starter-story".to_owned()];
    let ids: Vec<String> = to_seed(all.clone(), &seeded)
        .into_iter()
        .map(|t| t.id)
        .collect();
    assert_eq!(
        &ids[..3],
        ["starter-ig-square", "starter-quote", "starter-reel"]
    );
    let every: Vec<String> = all.iter().map(|t| t.id.clone()).collect();
    assert!(to_seed(all, &every).is_empty());
}

#[test]
fn seeding_keeps_deleted_starters_deleted() {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("app.db")).unwrap();
    seed(&conn).unwrap();
    assert_eq!(templates(&conn).unwrap().len(), 9);
    conn.execute("DELETE FROM templates WHERE id = 'starter-quote'", [])
        .unwrap();
    seed(&conn).unwrap();
    assert_eq!(templates(&conn).unwrap().len(), 8);
}

#[test]
fn names_are_free_and_unique() {
    assert_eq!(free_name("Post", &["Other"]), "Post");
    assert_eq!(free_name("Post", &["post", "Post (2)"]), "Post (3)");
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("app.db")).unwrap();
    let b = save_brand(&conn, kit()).unwrap();
    let mut other = kit();
    other.id = String::new();
    other.name = "ACME".into();
    assert!(
        save_brand(&conn, other)
            .unwrap_err()
            .contains("already exists")
    );
    let mut t = post();
    t.id = String::new();
    t.starter = None;
    t.brand_id = Some(b.id.clone());
    let saved = save_template(&conn, t.clone()).unwrap();
    assert!(!saved.id.is_empty());
    assert!(
        save_template(&conn, t)
            .unwrap_err()
            .contains("already exists")
    );
}

#[test]
fn chat_steps_create_and_change_brand_kits_and_templates() {
    let fonts = crate::fonts::builtin().to_vec();
    let kits = vec![kit()];
    let b = build_brand(&obj(json!({ "action": "brand", "brand_op": "create", "brand": "Studio Nord", "handle": "@nord", "colors": { "primary": "#123456" }, "fonts": ["Frauncet", "inter"], "logos": { "default": "{{step:1}}" } })), &kits, &fonts).unwrap();
    assert_eq!(b.fonts, ["fraunces", "inter"]);
    assert_eq!(b.logos.default.as_deref(), Some("{{step:1}}"));
    let s = build_brand(&obj(json!({ "brand_op": "set_text_style", "brand": "acme", "text_style": { "name": "Headline", "font": "playfair display bold" } })), &kits, &fonts).unwrap();
    assert_eq!(s.text_styles["headline"]["font"], "playfair-display");
    assert_eq!(
        s.text_styles["headline"]["weight"], 700,
        "\"bold\" in the name"
    );
    let c = build_brand(&obj(json!({ "brand_op": "set_colors", "brand": "Acme", "colors": { "text": "", "accent": "#00ff00" } })), &kits, &fonts).unwrap();
    assert!(!c.colors.contains_key("text") && c.colors["accent"] == "#00ff00");
    let err = |v: Value| build_brand(&obj(v), &kits, &fonts).unwrap_err();
    assert!(err(json!({ "brand_op": "create", "brand": "acme" })).contains("already exists"));
    assert!(err(json!({ "brand_op": "add_logo", "brand": "Acme" })).contains("needs `logos`"));
    assert!(
        err(json!({ "brand_op": "update", "brand": "Nope", "handle": "x" }))
            .contains("no brand kit")
    );
    assert!(
        err(json!({ "brand_op": "set_fonts", "brand": "Acme", "fonts": ["Wingdings"] }))
            .contains("list_fonts")
    );
    assert!(
        err(
            json!({ "brand_op": "set_colors", "brand": "Acme", "colors": { "primary": "red-ish" } })
        )
        .contains("not a colour")
    );
    assert!(err(json!({ "brand_op": "update", "brand": "Acme" })).contains("a field to change"));

    let all = vec![post()];
    let def = json!({ "kind": "image", "width": 1080, "height": 1350, "brand": "Studio Nord", "slots": [{ "key": "image", "label": "Image", "type": "image", "required": true }], "steps": [{ "action": "local_edit", "source": "{{slot:image}}", "ops": [{ "op": "canvas" }, { "op": "overlay_image", "asset": "{{brand.logo}}" }] }] });
    let t = build_template(
        &obj(json!({ "template_op": "create", "template": "Nord post", "definition": def })),
        &all,
        &kits,
        &["studio nord".into()],
    )
    .unwrap();
    assert_eq!(t.width, 1080);
    let e = build_template(
        &obj(json!({ "template_op": "create", "template": "Nord post", "definition": def })),
        &all,
        &kits,
        &[],
    )
    .unwrap_err();
    assert!(e.contains("no brand kit `Studio Nord`"), "{e}");
    let r = build_template(&obj(json!({ "template_op": "rename", "template": "instagram post 4:5", "rename": "IG Post" })), &all, &kits, &[]).unwrap();
    assert_eq!(
        (r.id.as_str(), r.name.as_str()),
        ("starter-ig-post", "IG Post")
    );
    let d = build_template(
        &obj(json!({ "template_op": "duplicate", "template": "Instagram post 4:5" })),
        &all,
        &kits,
        &[],
    )
    .unwrap();
    assert!(d.id.is_empty() && d.name == "Instagram post 4:5 copy" && d.starter.is_none());
    let u = build_template(&obj(json!({ "template_op": "update", "template": "Instagram post 4:5", "definition": { "brand": "Acme", "width": 1080, "height": 1080 } })), &all, &kits, &[]).unwrap();
    assert_eq!((u.brand_id.as_deref(), u.height), (Some("b1"), 1080));
    let bad = build_template(&obj(json!({ "template_op": "update", "template": "Instagram post 4:5", "definition": { "colour": 1 } })), &all, &kits, &[]).unwrap_err();
    assert!(bad.contains("unknown field `definition.colour`"));
}

#[test]
fn apply_step_saves_in_order() {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("app.db")).unwrap();
    let fonts = crate::fonts::builtin().to_vec();
    apply_step(&conn, &fonts, &obj(json!({ "action": "brand", "brand_op": "create", "brand": "Nord", "logos": { "default": "l1" } }))).unwrap();
    let id = apply_step(&conn, &fonts, &obj(json!({ "action": "template", "template_op": "create", "template": "Nord post", "definition": {
        "brand": "Nord",
        "slots": [{ "key": "image", "label": "Image", "type": "image", "required": true }],
        "steps": [{ "action": "local_edit", "source": "{{slot:image}}", "ops": [{ "op": "canvas" }, { "op": "overlay_image", "asset": "{{brand.logo}}" }] }]
    } }))).unwrap();
    let (t, b) = resolve(&conn, "nord post", None).unwrap();
    assert_eq!(t.id, id);
    let steps = expand(&t, b.as_ref(), &obj(json!({ "image": "img" })), &Map::new()).unwrap();
    assert_eq!(steps[0]["ops"][1]["asset"], "l1");
    assert!(
        resolve(&conn, "nord post", Some("Other"))
            .unwrap_err()
            .contains("brand kits: Nord")
    );
}

fn starter_of(id: &str) -> Template {
    starters().into_iter().find(|t| t.id == id).unwrap()
}

#[test]
fn product_starters_leave_the_model_open_and_hardcode_no_provider() {
    for t in starters()
        .iter()
        .filter(|t| t.id.starts_with("starter-product"))
    {
        for st in &t.steps {
            assert!(
                st.get("model").is_none(),
                "{}: no model in starters",
                t.name
            );
            assert!(!json!(st).to_string().contains("spicyapi"), "{}", t.name);
        }
        // In-image text only through text layers: prompts ask for none.
        for st in t.steps.iter().filter(|s| s.contains_key("prompt")) {
            assert!(st["prompt"].as_str().unwrap().contains("No "), "{}", t.name);
        }
    }
}

#[test]
fn choice_fragments_and_the_optional_cut_out_step() {
    let t = starter_of("starter-product-shot");
    let vars = obj(json!({ "product": "p1", "scene": "Marble" }));
    let steps = expand(&t, None, &vars, &Map::new()).unwrap();
    assert_eq!(steps.len(), 2, "no cut-out: the step is left out");
    let shot = &steps[0];
    assert_eq!(
        shot["references"],
        json!(["p1"]),
        "the skipped step passes the product through"
    );
    assert_eq!(shot["template_step"], 2);
    assert_eq!(shot["aspect_hint"], "4:5");
    let prompt = shot["prompt"].as_str().unwrap();
    assert!(prompt.contains("polished white marble surface"), "{prompt}");
    assert!(
        !prompt.contains("()") && !prompt.contains("{{") && !prompt.contains(". ."),
        "{prompt}"
    );
    assert!(shot.get("model").is_none());
    assert_eq!(steps[1]["source"], "{{step:1}}");

    let cut =
        obj(json!({ "product": "p1", "scene": "Wood table", "cutout": "Yes", "name": "Ecru Mug" }));
    let steps = expand(&t, Some(&kit()), &cut, &Map::new()).unwrap();
    assert_eq!(steps.len(), 3);
    assert_eq!(steps[0]["task"], "remove-background");
    assert!(steps[0].get("if").is_none());
    assert_eq!(
        steps[1]["references"],
        json!(["{{step:1}}", "ref1", "ref2"])
    );
    assert!(steps[1]["prompt"].as_str().unwrap().contains("(Ecru Mug)"));
    assert!(
        steps[1]["prompt"]
            .as_str()
            .unwrap()
            .contains("warm film look")
    );
    assert_eq!(steps[2]["source"], "{{step:2}}");

    let batch = obj(json!({ "product": ["a", "b"], "cutout": "Yes" }));
    let steps = expand(&t, None, &batch, &Map::new()).unwrap();
    assert_eq!(steps.len(), 6);
    assert_eq!(steps[3]["references"], json!(["b"]));
    assert_eq!(steps[4]["references"], json!(["{{step:4}}"]));
    assert_eq!(steps[5]["source"], "{{step:5}}");
    let e = expand(
        &t,
        None,
        &obj(json!({ "product": "p", "scene": "Moon" })),
        &Map::new(),
    )
    .unwrap_err();
    assert!(e.contains("one of Studio white"), "{e}");
}

#[test]
fn step_overrides_pick_a_model_and_the_format_sets_the_ratio() {
    let t = starter_of("starter-product-video");
    let ov = obj(
        json!({ "step:1": { "model": "p:video" }, "format": { "width": 1080, "height": 1350 } }),
    );
    let steps = expand(
        &t,
        None,
        &obj(json!({ "product": "p1", "motion": "Orbit" })),
        &ov,
    )
    .unwrap();
    assert_eq!(steps[0]["model"], "p:video");
    assert_eq!(steps[0]["aspect_hint"], "4:5");
    assert!(
        steps[0]["prompt"]
            .as_str()
            .unwrap()
            .contains("orbits around the product")
    );
    assert_eq!(steps[1]["ops"][0]["height"], 1350);
    let bad = obj(json!({ "step:7": { "model": "x" } }));
    assert!(
        expand(&t, None, &obj(json!({ "product": "p" })), &bad)
            .unwrap_err()
            .contains("step number 1 to 2")
    );
    assert_eq!(aspect_of((1080, 1920)), "9:16");
    assert_eq!(aspect_of((1920, 1080)), "16:9");
    assert_eq!(
        tidy("Photo of x (). Here , there ,, . end. . "),
        "Photo of x. Here, there. end."
    );
}

#[test]
fn open_models_resolve_like_a_chat_plan() {
    use crate::chat::{best_by_elo, pinned_model, step_task};
    let pins = obj(json!({ "image-to-video": "p:clip", "image": "p:still" }));
    assert_eq!(pinned_model(&pins, "image-to-video"), Some("p:clip"));
    assert_eq!(
        pinned_model(&pins, "image-to-image"),
        Some("p:still"),
        "modality pin"
    );
    assert_eq!(pinned_model(&pins, "text-to-video"), None);
    let list = json!({ "models": [{ "id": "a", "elo": 1100 }, { "id": "b" }, { "id": "c", "elo": 1250.5 }] });
    assert_eq!(best_by_elo(&list).as_deref(), Some("c"));
    assert_eq!(best_by_elo(&json!({ "models": [{ "id": "a" }] })), None);
    assert_eq!(
        step_task(&obj(json!({ "references": ["x"] }))),
        "image-to-image"
    );
    assert_eq!(step_task(&obj(json!({}))), "text-to-image");
    assert_eq!(
        step_task(&obj(json!({ "task": "image-to-video" }))),
        "image-to-video"
    );
}
