//! The MCP server's tools. Library, projects, tags and jobs are answered here from the router and
//! app.db; models, estimates, input building and characters come from the open window
//! (`Host::bridge`), so they follow exactly what the Composer does. Generation goes the Composer's way
//! too (preflight, budgets, `jobs::send`), plus the optional confirmation.

use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
    time::{Duration, Instant},
};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    Core, db, jobs,
    library::{self, Item},
    mcp::{self, Output, Server},
};

const BRIDGE_WAIT: Duration = Duration::from_secs(45);
const CONFIRM_WAIT: Duration = Duration::from_secs(120);
const PREVIEW_MAX: u64 = 2 * 1024 * 1024;
const PROMPT_MAX: usize = 500;

const TASKS: [&str; 5] = [
    "text-to-image",
    "image-to-image",
    "text-to-video",
    "image-to-video",
    "upscale",
];

/// The chat may also plan background removal and hires (tasks MCP clients don't get).
pub const CHAT_TASKS: [&str; 7] = [
    "text-to-image",
    "image-to-image",
    "text-to-video",
    "image-to-video",
    "upscale",
    "hires",
    "remove-background",
];

/// Who sees a tool: the public MCP server, the chat LLM (`chat.rs`), or both. One registry, so a
/// tool the chat must not call (`generate`, anything paid or writing) is simply not in its scope.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Scope {
    Mcp,
    Chat,
}

fn tool(name: &str, title: &str, description: &str, schema: Value, read_only: bool) -> Value {
    json!({
        "name": name,
        "title": title,
        "description": description,
        "inputSchema": schema,
        "annotations": {
            "title": title,
            "readOnlyHint": read_only,
            "destructiveHint": false,
            "openWorldHint": !read_only,
        },
    })
}

fn object(properties: Value, required: &[&str]) -> Value {
    json!({
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": false,
    })
}

/// Fields shared by `estimate_cost`, `generate` and the chat's plan steps.
fn plan_properties(tasks: &[&str]) -> serde_json::Map<String, Value> {
    let v = json!({
        "prompt": { "type": "string", "maxLength": 8000, "description": "What to create. Optional for upscale." },
        "model": { "type": "string", "maxLength": 300, "description": "Model id from list_models (`provider:model`), or `auto`: the model last used in Ecru's Composer when it fits the task, else the user's default, else the cheapest one." },
        "task": { "enum": tasks, "description": "Default: text-to-image, or image-to-image when references are given." },
        "aspect_ratio": { "type": "string", "maxLength": 20, "description": "One of the model's ratios, e.g. `16:9` (list_models shows them)." },
        "resolution": { "type": "string", "maxLength": 20, "description": "One of the model's resolutions, e.g. `1080p`." },
        "duration": { "type": "number", "minimum": 0, "maximum": 120, "description": "Video length in seconds, within the model's range." },
        "negative_prompt": { "type": "string", "maxLength": 4000 },
        "seed": { "type": "integer", "minimum": 0, "maximum": 4294967295u64 },
        "count": { "type": "integer", "minimum": 1, "maximum": 4, "description": "How many results (one job each). Default 1." },
        "references": { "type": "array", "maxItems": 8, "items": { "type": "string", "maxLength": 100 }, "description": "Library asset ids used as input images (start frame first for image-to-video)." },
        "character": { "type": "string", "maxLength": 100, "description": "Name of a character from list_characters: its reference images fill the model's slots and its phrase joins the prompt." },
        "outfit": { "type": "string", "maxLength": 100, "description": "Outfit of that character (list_characters)." },
    });
    v.as_object().cloned().unwrap_or_default()
}

/// The public MCP server's tools.
pub fn definitions() -> Vec<Value> {
    defs(Scope::Mcp)
}

/// The chat LLM's tools: the read tools plus `propose_plan` and `ask_user`; never `generate`.
pub fn chat_definitions() -> Vec<Value> {
    defs(Scope::Chat)
}

pub fn in_scope(scope: Scope, name: &str) -> bool {
    VALIDATORS.contains_key(&(scope, name.to_owned()))
}

fn defs(scope: Scope) -> Vec<Value> {
    use Scope::{Chat, Mcp};
    let tasks: &[&str] = if scope == Chat { &CHAT_TASKS } else { &TASKS };
    let task = json!({ "enum": tasks });
    let (list_desc, list_limit) = match scope {
        Mcp => (
            "Models Ecru can use right now (providers with a key), with price in USD, content label and the values aspect_ratio, resolution and duration accept. Cheapest first.",
            "Default 30.",
        ),
        Chat => (
            "A shortlist of models Ecru can use right now (providers with a key) for a task, with price in USD, content label and the values aspect_ratio, resolution and duration accept. Cheapest first unless the user prefers quality. Always pick plan models from here.",
            "Default 8.",
        ),
    };
    let mut generate = plan_properties(&TASKS);
    generate.insert(
        "project".into(),
        json!({ "type": "string", "maxLength": 80, "description": "Project to file the results in. Default: Ecru's current project." }),
    );
    generate.insert(
        "tags".into(),
        json!({ "type": "array", "maxItems": 10, "items": { "type": "string", "minLength": 1, "maxLength": 60 }, "description": "Tags added to the results." }),
    );
    generate.insert(
        "wait".into(),
        json!({ "type": "boolean", "description": "Wait until the jobs finish (default false: return job ids for get_job)." }),
    );
    generate.insert(
        "timeout_seconds".into(),
        json!({ "type": "integer", "minimum": 10, "maximum": 600, "description": "How long `wait` waits. Default 120." }),
    );
    let all: Vec<(&[Scope], Value)> = vec![
        (
            &[Mcp, Chat],
            tool(
                "list_models",
                "List models",
                list_desc,
                object(
                    json!({
                        "task": task,
                        "provider": { "type": "string", "maxLength": 60, "description": "Provider id, e.g. `spicyapi`." },
                        "query": { "type": "string", "maxLength": 200, "description": "Words in the model name or id." },
                        "limit": { "type": "integer", "minimum": 1, "maximum": 100, "description": list_limit },
                    }),
                    &[],
                ),
                true,
            ),
        ),
        (
            &[Mcp, Chat],
            tool(
                "estimate_cost",
                "Estimate cost",
                "Price of a planned generation in USD, as Ecru's Composer computes it (provider quote when available, else the catalog price), and whether Ecru's budgets allow it. Costs nothing.",
                object(Value::Object(plan_properties(tasks)), &[]),
                true,
            ),
        ),
        (
            &[Mcp],
            tool(
                "generate",
                "Generate image or video",
                "Starts a paid generation in Ecru. Results appear in Ecru's Studio, timeline and library. Refused when over the budgets set in Ecru; the user may have to confirm it in Ecru. Returns job ids (or the results with `wait`).",
                object(Value::Object(generate), &[]),
                false,
            ),
        ),
        (
            &[Mcp, Chat],
            tool(
                "get_job",
                "Get job",
                "Status, progress, cost and result assets of a generation job.",
                object(
                    json!({ "id": { "type": "string", "minLength": 1, "maxLength": 100 } }),
                    &["id"],
                ),
                true,
            ),
        ),
        (
            &[Mcp, Chat],
            tool(
                "search_library",
                "Search library",
                "Finds images and videos in Ecru's library by words in prompt, tags, notes, provider or model, with filters. Newest first. Dates are UTC.",
                object(
                    json!({
                        "query": { "type": "string", "maxLength": 200 },
                        "kind": { "enum": ["image", "video", "svg"] },
                        "provider": { "type": "string", "maxLength": 60 },
                        "model": { "type": "string", "maxLength": 300, "description": "Part of the model id." },
                        "project": { "type": "string", "maxLength": 80 },
                        "tags": { "type": "array", "maxItems": 10, "items": { "type": "string", "maxLength": 60 }, "description": "All must be present." },
                        "from": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "YYYY-MM-DD, inclusive." },
                        "to": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "YYYY-MM-DD, inclusive." },
                        "sort": { "enum": ["newest", "oldest"] },
                        "offset": { "type": "integer", "minimum": 0 },
                        "limit": { "type": "integer", "minimum": 1, "maximum": 100, "description": "Default 20." },
                    }),
                    &[],
                ),
                true,
            ),
        ),
        (
            &[Mcp, Chat],
            tool(
                "get_asset",
                "Get asset",
                "Metadata and file path of one library asset; with `preview` also a small JPEG (at most 512 px) to look at.",
                object(
                    json!({
                        "id": { "type": "string", "minLength": 1, "maxLength": 100 },
                        "preview": { "type": "boolean" },
                    }),
                    &["id"],
                ),
                true,
            ),
        ),
        (
            &[Mcp, Chat],
            tool(
                "list_characters",
                "List characters",
                "Characters saved in Ecru with their outfits and reference asset ids; pass a name to generate as `character`.",
                object(json!({}), &[]),
                true,
            ),
        ),
        (
            &[Mcp, Chat],
            tool(
                "list_templates",
                "List templates",
                "Saved templates (Instagram posts, stories, quote cards, video overlays, …) with format, slots to fill, layer ids for overrides, brand kit and caption hint.",
                object(json!({}), &[]),
                true,
            ),
        ),
        (
            &[Mcp, Chat],
            tool(
                "get_template",
                "Get template",
                "One template by id or name with its slots and its steps (placeholders `{{slot:key}}`, `{{brand.…}}`). With `vars` (and `brand`) also `expanded`: the plan steps with the values filled in, to change freely and send as `steps` with `based_on_template`.",
                object(
                    json!({
                        "template": { "type": "string", "minLength": 1, "maxLength": 100, "description": "Id or name." },
                        "vars": { "type": "object", "description": "Slot values to expand the template with." },
                        "brand": { "type": "string", "maxLength": 100, "description": "Brand kit (id or name) for the expansion; default the template's own." },
                    }),
                    &["template"],
                ),
                true,
            ),
        ),
        (
            &[Mcp, Chat],
            tool(
                "list_brands",
                "List brand kits",
                "Brand kits (one per account or brand): handle, logos (asset ids), colours, fonts and text style names.",
                object(json!({}), &[]),
                true,
            ),
        ),
        (
            &[Mcp, Chat],
            tool(
                "get_brand",
                "Get brand kit",
                "One brand kit by id or name with logos, colours, fonts, text styles, style phrase, style references and logo placement.",
                object(
                    json!({ "brand": { "type": "string", "minLength": 1, "maxLength": 100, "description": "Id or name." } }),
                    &["brand"],
                ),
                true,
            ),
        ),
        (
            &[Mcp, Chat],
            tool(
                "list_fonts",
                "List fonts",
                "Fonts for text in local edits and templates (bundled, system and the user's own). With `query` (a loose name like \"fraunces bold\") also the matching font id and weight.",
                object(
                    json!({ "query": { "type": "string", "maxLength": 100 } }),
                    &[],
                ),
                true,
            ),
        ),
        (
            &[Mcp, Chat],
            tool(
                "search_fonts",
                "Search fonts",
                "Fonts by name (typos forgiven) or by description (\"handwritten\", \"elegant serif\", \"bold condensed\", \"rounded\", \"monospace\"): installed fonts first, then the free online catalog (open licences). Returns the `font` id to use in text ops and whether it is installed; a catalog font is downloaded when it is used.",
                object(
                    json!({
                        "query": { "type": "string", "maxLength": 100, "description": "A font name or a description." },
                        "category": { "enum": ["sans-serif", "serif", "display", "handwriting", "monospace"] },
                    }),
                    &[],
                ),
                true,
            ),
        ),
        (
            &[Mcp, Chat],
            tool(
                "get_design",
                "Get design",
                "The design behind a layout result (a local edit): the original `source` it was drawn on, the `ops` (layers with ids) as they ran, and the template and brand kit if one was used. To change the design, re-render from that source with changed ops instead of editing the finished image.",
                object(
                    json!({ "asset_id": { "type": "string", "minLength": 1, "maxLength": 100 } }),
                    &["asset_id"],
                ),
                true,
            ),
        ),
        (
            &[Chat],
            tool(
                "preview_design",
                "Preview design",
                "Renders a draft locally (free, nothing saved) and returns the layout of every layer (box in px and %, text lines, overflow, overlaps, contrast and how busy the area behind text is), plus the picture when you can see images. Without `ops` it shows the source itself (a video: its first frame). At most 3 per answer.",
                object(
                    json!({
                        "source": { "type": "string", "minLength": 1, "maxLength": 100, "description": "Asset id of the image or video." },
                        "ops": { "type": "array", "maxItems": crate::local_edit::MAX_OPS, "items": { "type": "object" }, "description": "The local_edit ops to try (as in propose_plan)." },
                    }),
                    &["source"],
                ),
                true,
            ),
        ),
        (
            &[Mcp, Chat],
            tool(
                "get_document",
                "Get editor document",
                "The layered editor document an image opens as (an editor result reopens its layers; any other image opens as one background layer): size, layers top first (id, name, kind, opacity, blend, mask, text, adjustment type, and for generated layers action, prompt, provider, model, variants), the selection the last editor step ended with, and per editor action whether it can run and which models, recommended first (`id` for an op's `model`, `style`: instruct = follows commands, inpaint = needs a description of the new content, else the reason it fits; `recommended`; free = local, usd = catalog estimate on the whole canvas).",
                object(
                    json!({ "asset_id": { "type": "string", "minLength": 1, "maxLength": 100 } }),
                    &["asset_id"],
                ),
                true,
            ),
        ),
        (
            &[Mcp, Chat],
            tool(
                "preview_document",
                "Preview editor document",
                "Applies the FREE editor ops (selections, local models, layers, adjustments) to a throwaway copy of the image's document and returns the layers, the selection and a small picture (when you can see images); paid ops are skipped and listed. Nothing is saved. At most 3 per answer in the chat.",
                object(
                    json!({
                        "asset_id": { "type": "string", "minLength": 1, "maxLength": 100 },
                        "ops": { "type": "array", "maxItems": crate::editor_step::MAX_OPS, "items": { "type": "object" }, "description": "Editor ops as in an `editor` step." },
                    }),
                    &["asset_id"],
                ),
                true,
            ),
        ),
        (
            &[Mcp],
            tool(
                "edit_document",
                "Edit image in the editor",
                crate::editor_step::OPS_DOC,
                object(
                    json!({
                        "source": { "type": "string", "minLength": 1, "maxLength": 100, "description": "Asset id of the image (an earlier editor result continues its layers)." },
                        "ops": { "type": "array", "minItems": 1, "maxItems": crate::editor_step::MAX_OPS, "items": { "type": "object" } },
                        "project": { "type": "string", "maxLength": 80 },
                    }),
                    &["source", "ops"],
                ),
                false,
            ),
        ),
        (
            &[Mcp, Chat],
            tool(
                "list_projects",
                "List projects",
                "Projects (collections) with asset counts and budgets, and the one Ecru has open.",
                object(json!({}), &[]),
                true,
            ),
        ),
        (
            &[Mcp],
            tool(
                "tag_asset",
                "Tag assets",
                "Adds and removes tags on library assets (their other tags stay).",
                object(
                    json!({
                        "ids": { "type": "array", "minItems": 1, "maxItems": 100, "items": { "type": "string", "minLength": 1, "maxLength": 100 } },
                        "add": { "type": "array", "maxItems": 20, "items": { "type": "string", "minLength": 1, "maxLength": 60 } },
                        "remove": { "type": "array", "maxItems": 20, "items": { "type": "string", "minLength": 1, "maxLength": 60 } },
                    }),
                    &["ids"],
                ),
                false,
            ),
        ),
        (
            &[Mcp],
            tool(
                "spend_status",
                "Spend status",
                "Spending today and this month (Ecru's ledger), budgets, and whether Ecru asks before paid MCP generations.",
                object(json!({}), &[]),
                true,
            ),
        ),
        (
            &[Chat],
            tool(
                "propose_plan",
                "Propose plan",
                "Shows the user a plan of paid or local steps to confirm. Nothing runs before the user confirms it in Ecru. One plan per answer; it is validated and priced, and the result says what to fix. Returns the plan id and the estimate.",
                propose_plan_schema(),
                true,
            ),
        ),
        (
            &[Chat],
            tool(
                "ask_user",
                "Ask the user",
                "Asks the user one short question with up to 4 answer choices, when the request is unclear. End your answer after calling it; the reply comes as the next message.",
                object(
                    json!({
                        "question": { "type": "string", "minLength": 1, "maxLength": 500 },
                        "choices": { "type": "array", "maxItems": 4, "items": { "type": "string", "minLength": 1, "maxLength": 120 } },
                    }),
                    &["question"],
                ),
                true,
            ),
        ),
    ];
    all.into_iter()
        .filter(|(scopes, _)| scopes.contains(&scope))
        .map(|(_, t)| t)
        .collect()
}

const LOCAL_OPS: &str = "local_edit: edits applied in one pass to one new image. Each item has `op`; layer order is op order (later ops draw on top): \
{op:'adjust', <keys>} with exposure (-3..3 EV) or brightness, contrast, highlights, shadows, whites, blacks, temperature, tint, saturation, vibrance, vignette (-100..100), sharpness, grain (0..100); \
{op:'crop', aspect:'1:1'|'16:9'|…, anchor?} or {op:'crop', rect:{x,y,w,h} 0..1}; {op:'rotate', degrees:90|180|270}; {op:'flip', axis:'h'|'v'}; \
{op:'resize', max:px} or {op:'resize', width?, height?} (both: cropped to that ratio, no stretching); \
{op:'canvas', width, height (px), fit? cover|contain (default cover), anchor? (what cover keeps), background? colour or 'blur' (around a contained image)}: a fixed output format, first op for posts and stories; \
{op:'shape', kind? rect|ellipse|line, w_pct, h_pct, anchor? or x_pct+y_pct (top-left corner, % of the image), fill? colour (#rrggbbaa for alpha), gradient? {from, to, direction: top|bottom|left|right (where `to` ends)}, stroke? colour, stroke_pct? (% of the short side), radius_pct?, opacity?}: bars, boxes, frames, dark fades behind text; a line runs from the box's top-left to its bottom-right (h_pct 0: horizontal); \
{op:'overlay_image', asset:<image or logo asset id or {{step:N}}>, anchor? or x_pct+y_pct (centre), width_pct? (of image width, default 20), height_pct? (with it the image fits a box: fit cover|contain, default contain), margin_pct? (default 3), opacity?, radius_pct?, mask? 'circle', border? colour, border_pct?, shadow?}: logos, photos in a collage, product cut-outs, round avatars; \
{op:'text', text:<exact text; \\n breaks lines>, anchor? or x_pct+y_pct (block centre), size_pct? (of image height, default 6), color? (#hex or name, default white), font? (a font id from search_fonts or list_fonts; loose names are resolved), weight? normal|bold|100..900, italic?, line_height? (default 1.2), letter_spacing? (em, -0.2..1), uppercase?, align? left|center|right, max_width_pct? (wraps), max_lines? (cut with …), fit? (shrink until it fits max_width_pct × max_height_pct, down to min_size_pct), shadow?, outline? colour, background? colour, padding_pct?, radius_pct?, opacity?, margin_pct?}. \
Layers (shape, overlay_image, text) also take offset_x_pct / offset_y_pct (shift after placing; negative y = up) and rotation (degrees, clockwise). \
Every op has an `id` (layer name; given automatically when missing: headline, logo, text-2, shape, …). Anchors: top-left, top, top-right, left, center, right, bottom-left, bottom, bottom-right. Geometry and adjustments apply first, then the layers in order. \
On a video `source` only canvas, shape, overlay_image and text work (free, ffmpeg): the layers stay for the whole clip.";

const TEMPLATE_OPS: &str = "template steps (free; no delete): create (template = new name, definition {description?, kind image|video, width, height, brand? (brand kit name), slots [{key, label, type image|video|text|choice|color, required, default?, choices?}], steps [plan steps with {{slot:key}}, {{brand.logo}}, {{brand.logo.dark}}, {{brand.color.<name>}}, {{brand.font.<style>}}, {{brand.style}}, {{brand.handle}}; text ops may use style: headline|body|caption; give layers an id], caption_hint?}); \
update (template, definition with only the fields to change); rename (template, rename); duplicate (template, rename? = name of the copy).";

const BRAND_OPS: &str = "brand steps (free; no delete): create (brand = new name, any fields below); update; add_logo (logos {default?, dark?, light?} → asset id or {{step:N}}); set_fonts (fonts: names); set_colors (colors {primary, secondary, text, background, …} → #hex; empty string removes); \
set_text_style (text_style {name: headline|body|caption|…, font, weight, size_pct, color, letter_spacing, line_height, uppercase, shadow, outline, background}). Any op also takes handle, rename, style_phrase, style_refs (asset ids), logo_placement {anchor, width_pct, margin_pct, opacity}.";

const CHARACTER_OPS: &str = "character steps (free; never delete a character): \
create (character = new name, fields, phrase?, images face/body…, extras?); \
update (fields and/or phrase and/or rename); \
add_outfit (outfit, outfit_prompt, images front/side/back); update_outfit (outfit, outfit_prompt and/or images: only the given sides change); \
rename_outfit (outfit, rename); remove_outfit (outfit; its images stay with the character as extras); \
add_images (images by view and/or extras).";

/// One step of a chat plan: a generation, a character edit, a local edit, a media tool (`edit`) or a vectorization (SVG).
fn propose_plan_schema() -> Value {
    let mut step = plan_properties(&CHAT_TASKS);
    step.insert(
        "references".into(),
        json!({ "type": "array", "maxItems": 8, "items": { "type": "string", "maxLength": 100 }, "description": "Library asset ids used as input images (start frame first for image-to-video), or `{{step:N}}` for the result of an earlier step, `{{step:N:last_frame}}` for the last frame of its video." }),
    );
    step.insert(
        "model".into(),
        json!({ "type": "string", "minLength": 1, "maxLength": 300, "description": "Model id from list_models (`provider:model`). Required for generate steps." }),
    );
    for (k, v) in [
        (
            "action",
            json!({ "enum": ["generate", "edit", "local_edit", "editor", "vectorize", "svg", "character", "template", "brand"], "description": "generate: a model creates or changes media (also upscale, hires, remove-background). editor: layered edits in Ecru's image editor on `source` with editor `ops` (select by box/subject/background/person part/depth/text, AI actions like fill/remove/expand/replace background on a selection, text, shapes, adjustment layers, layer changes); the result keeps its layers, so a follow-up changes them. character: create or edit a saved character or its outfits (free, `character_op`). local_edit: free deterministic edits without a model (text, logo/watermark, shapes, canvas/format, crop, rotate, flip, resize, brightness/contrast/colour) on `source` with `ops`; on a video only layers. edit: a free local media tool (ffmpeg, also video). vectorize: turn a raster image into SVG (free, local). svg: an SVG you write yourself in `code` (free; only as the plan's single step). template / brand: create or change a template or brand kit (free, `template_op` / `brand_op`)." }),
        ),
        (
            "label",
            json!({ "type": "string", "maxLength": 80, "description": "Short step title shown on the plan card, always in English." }),
        ),
        (
            "reason",
            json!({ "type": "string", "maxLength": 300, "description": "One line, always in English: why this model for this step." }),
        ),
        (
            "op",
            json!({ "enum": crate::tools::OPS, "description": "Media tool of an edit step." }),
        ),
        (
            "params",
            json!({ "type": "object", "description": "Parameters of the media tool; asset fields may be `{{step:N}}`." }),
        ),
        (
            "source",
            json!({ "type": "string", "maxLength": 100, "description": "vectorize, local_edit and editor: the input image, an asset id or `{{step:N}}`. A revision uses the design's ORIGINAL source (get_design), never the finished result." }),
        ),
        (
            "revision_of",
            json!({ "type": "string", "maxLength": 100, "description": "local_edit: the design result (asset id) this step changes; the new image becomes its next version." }),
        ),
        (
            "ops",
            json!({ "type": "array", "minItems": 1, "maxItems": crate::local_edit::MAX_OPS, "items": { "type": "object" }, "description": format!("{LOCAL_OPS} || {}", crate::editor_step::OPS_DOC) }),
        ),
        (
            "character",
            json!({ "type": "string", "maxLength": 100, "description": "generate: name of a character from list_characters (its reference images fill the model's slots, its phrase joins the prompt). character steps: the character to edit, or the new character's name for `create`." }),
        ),
        (
            "outfit",
            json!({ "type": "string", "maxLength": 100, "description": "generate: outfit of that character (list_characters). character steps: the outfit to add, change, rename or remove." }),
        ),
        (
            "character_op",
            json!({ "enum": crate::character_step::OPS, "description": CHARACTER_OPS }),
        ),
        (
            "rename",
            json!({ "type": "string", "maxLength": 100, "description": "character steps: new character name (`update`) or new outfit name (`rename_outfit`)." }),
        ),
        (
            "fields",
            json!({ "type": "object", "properties": crate::character_step::FIELDS.iter().map(|k| (k.to_string(), json!({ "type": "string", "maxLength": 2000 }))).collect::<serde_json::Map<_, _>>(), "additionalProperties": false, "description": "character create/update: description fields in English (general: age, ethnicity, vibe; face; hair; body; features: distinctive marks). Only the given fields change; an empty string clears one." }),
        ),
        (
            "phrase",
            json!({ "type": "string", "maxLength": 300, "description": "character create/update: short English phrase added to prompts; empty: derived from the fields." }),
        ),
        (
            "outfit_prompt",
            json!({ "type": "string", "maxLength": 2000, "description": "add_outfit/update_outfit: the clothing in English, e.g. `blue work overalls over a grey t-shirt, brown leather boots`." }),
        ),
        (
            "images",
            json!({ "type": "object", "additionalProperties": { "type": "string", "maxLength": 100 }, "description": "character steps: view → image (asset id or `{{step:N}}`). Outfit ops: front, side, back. create/add_images: face, body, three_quarter, side, back, profile. An image that held the view becomes an extra." }),
        ),
        (
            "extras",
            json!({ "type": "array", "maxItems": 8, "items": { "type": "string", "maxLength": 100 }, "description": "create/add_images: extra reference images without a view (asset ids or `{{step:N}}`)." }),
        ),
        (
            "preset",
            json!({ "enum": ["logo", "illustration", "lineart"], "description": "Vectorize style. Default logo." }),
        ),
        (
            "template_op",
            json!({ "enum": crate::templates::TEMPLATE_OPS, "description": TEMPLATE_OPS }),
        ),
        (
            "template",
            json!({ "type": "string", "maxLength": 100, "description": "template steps: the template to change, or the new template's name." }),
        ),
        (
            "definition",
            json!({ "type": "object", "description": "template create/update: {description, kind, width, height, brand, slots, steps, caption_hint}." }),
        ),
        (
            "brand_op",
            json!({ "enum": crate::templates::BRAND_OPS, "description": BRAND_OPS }),
        ),
        (
            "brand",
            json!({ "type": "string", "maxLength": 100, "description": "brand steps: the brand kit to change, or the new kit's name." }),
        ),
        ("handle", json!({ "type": "string", "maxLength": 60 })),
        (
            "logos",
            json!({ "type": "object", "additionalProperties": { "type": "string", "maxLength": 100 } }),
        ),
        (
            "colors",
            json!({ "type": "object", "additionalProperties": { "type": "string", "maxLength": 30 } }),
        ),
        (
            "fonts",
            json!({ "type": "array", "maxItems": 10, "items": { "type": "string", "maxLength": 100 } }),
        ),
        ("text_style", json!({ "type": "object" })),
        (
            "style_phrase",
            json!({ "type": "string", "maxLength": 500 }),
        ),
        (
            "style_refs",
            json!({ "type": "array", "maxItems": 8, "items": { "type": "string", "maxLength": 100 } }),
        ),
        ("logo_placement", json!({ "type": "object" })),
        (
            "code",
            json!({ "type": "string", "maxLength": 100000, "description": "svg: complete SVG markup with a viewBox; no scripts, no external links." }),
        ),
    ] {
        step.insert(k.into(), v);
    }
    object(
        json!({
            "title": { "type": "string", "minLength": 1, "maxLength": 120, "description": "Short title, always in English." },
            "summary": { "type": "string", "maxLength": 1000, "description": "What the plan makes, in one or two sentences, always in English." },
            "steps": { "type": "array", "minItems": 1, "maxItems": crate::chains::MAX_STEPS, "items": object(Value::Object(step), &["action"]), "description": "The steps; leave out when running a `template` as it is." },
            "template": { "type": "string", "maxLength": 100, "description": "Run a saved template (id or name from list_templates) as it is instead of `steps`: Ecru expands it with `vars`, the brand kit and `overrides`." },
            "based_on_template": { "type": "string", "maxLength": 100, "description": "With `steps`: the template (id or name) these freely changed steps started from (get_template `expanded`); shown on the plan card. Give `vars` and `brand` as used." },
            "vars": { "type": "object", "description": "Template slot values by key: asset ids for image/video slots, text exactly as the user wrote it, a choice, a colour. A list of values for ONE image, video or text slot makes a batch (one result per value, up to 20)." },
            "overrides": { "type": "object", "description": "One-off changes for this run only: `format: {width, height}` and patches per layer id, e.g. `{\"logo\": {\"anchor\": \"bottom-left\"}, \"headline\": {\"color\": \"#ffcc00\"}}` (null removes a field)." },
            "brand": { "type": "string", "maxLength": 100, "description": "Run the template with this brand kit (id or name) instead of its own." },
        }),
        &["title"],
    )
}

static VALIDATORS: LazyLock<HashMap<(Scope, String), jsonschema::Validator>> =
    LazyLock::new(|| {
        [Scope::Mcp, Scope::Chat]
            .into_iter()
            .flat_map(|scope| defs(scope).into_iter().map(move |t| (scope, t)))
            .map(|(scope, t)| {
                let name = t["name"].as_str().unwrap_or_default().to_owned();
                let v =
                    jsonschema::draft202012::new(&t["inputSchema"]).expect("tool schema compiles");
                ((scope, name), v)
            })
            .collect()
    });

/// Checks `args` against the tool's input schema in `scope`; the error names the field.
pub fn validate_in(scope: Scope, name: &str, args: &Value) -> Result<(), String> {
    let v = VALIDATORS
        .get(&(scope, name.to_owned()))
        .ok_or_else(|| format!("unknown tool: {name}"))?;
    match v.iter_errors(args).next() {
        None => Ok(()),
        Some(e) => {
            let at = e.instance_path().to_string();
            Err(if at.is_empty() {
                format!("invalid arguments: {e}")
            } else {
                format!("invalid arguments at {at}: {e}")
            })
        }
    }
}

pub async fn call(s: &Server, client: &str, name: &str, args: Value) -> Result<Output, String> {
    let core = s.host.core();
    match name {
        "list_models" | "list_characters" => s
            .host
            .bridge(&s.shared, name, args, BRIDGE_WAIT)
            .await
            .map(Output::json),
        "estimate_cost" => estimate(s, args).await,
        "generate" => generate(s, client, args).await,
        "get_job" => {
            let id = args["id"].as_str().unwrap_or_default();
            let path = format!("/v1/jobs/{}", library::encode(id));
            let mut job = jobs::router(core, reqwest::Method::GET, &path, None)
                .await
                .map_err(not_found("job"))?;
            mcp::label(&core.db.lock().unwrap(), &mut job);
            Ok(Output::json(job_view(&job)))
        }
        "search_library" => search(core, &args).await.map(Output::json),
        "list_templates" | "get_template" | "list_brands" | "get_brand" | "list_fonts" => {
            crate::templates::tool(core, name, &args).map(Output::json)
        }
        "search_fonts" => crate::fontsource::tool(core, &args).await.map(Output::json),
        "get_design" => crate::design::tool(core, &args).map(Output::json),
        "get_document" => crate::editor_step::get(&s.host, &s.shared, &args)
            .await
            .map(Output::json),
        "preview_document" => crate::editor_step::preview(&s.host, &s.shared, &args, 768)
            .await
            .map(|(data, image)| Output { data, image }),
        "edit_document" => edit_document(s, client, &args).await.map(Output::json),
        "get_asset" => asset(core, &args).await,
        "list_projects" => {
            let current = db::settings(&core.db.lock().unwrap())
                .map_err(|e| e.to_string())?
                .remove("project.current")
                .filter(|p| !p.is_empty());
            let projects = library::projects(core).await?;
            Ok(Output::json(
                json!({ "current": current, "projects": projects }),
            ))
        }
        "tag_asset" => {
            let strings = |k: &str| -> Vec<String> {
                args[k]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect()
            };
            let ids = visible(core, strings("ids"))?;
            let patched = crate::organize::tag(core, &ids, &strings("add"), &strings("remove"))
                .await
                .map_err(not_found("asset"))?;
            s.host.emit("assets-patched", patched.clone());
            let out: Vec<Value> = patched
                .iter()
                .map(|a| json!({ "id": a["id"], "tags": tags_of(a) }))
                .collect();
            Ok(Output::json(json!({ "assets": out })))
        }
        "spend_status" => {
            let mut v = s
                .host
                .bridge(&s.shared, "spend_status", json!({}), BRIDGE_WAIT)
                .await?;
            let project = db::settings(&core.db.lock().unwrap())
                .map_err(|e| e.to_string())?
                .remove("project.current")
                .filter(|p| !p.is_empty());
            v["budgets"] = json!(jobs::budgets(core, project.as_deref()).await?);
            v["confirmInEcru"] = json!(mcp::config(core)?.confirm);
            Ok(Output::json(v))
        }
        _ => Err(format!("unknown tool: {name}")),
    }
}

fn not_found(what: &'static str) -> impl Fn(String) -> String {
    move |e| {
        if e.contains("(HTTP 404)") {
            format!("{what} not found")
        } else {
            e
        }
    }
}

fn tags_of(a: &Value) -> Vec<&str> {
    a["tags"]
        .as_str()
        .unwrap_or("")
        .split_whitespace()
        .collect()
}

/// Ids outside the trash; a trashed asset does not exist for MCP.
fn visible(core: &Core, ids: Vec<String>) -> Result<Vec<String>, String> {
    let trashed = db::trashed_ids(&core.db.lock().unwrap()).map_err(|e| e.to_string())?;
    if let Some(id) = ids.iter().find(|id| trashed.contains(*id)) {
        return Err(format!("asset not found: {id}"));
    }
    Ok(ids)
}

/* Generation */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanModel {
    pub id: String,
    pub name: String,
    pub content: String,
}

/// What the window built for a planned generation: the Composer's request, its estimate per job
/// (`request.estimatedCostUsd`), the tags for the results and how the price was found.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub request: jobs::JobRequest,
    pub count: u32,
    #[serde(default)]
    pub tags: Vec<String>,
    pub model: PlanModel,
    #[serde(default)]
    pub floor: bool,
    #[serde(default)]
    pub price_source: Option<String>,
}

pub async fn plan(s: &Server, args: &Value) -> Result<Plan, String> {
    let v = s
        .host
        .bridge(&s.shared, "prepare_generate", args.clone(), BRIDGE_WAIT)
        .await?;
    let mut p: Plan =
        serde_json::from_value(v).map_err(|e| format!("bridge:unexpected answer: {e}"))?;
    p.count = p.count.clamp(1, 4);
    let hide = db::settings(&s.host.core().db.lock().unwrap())
        .map_err(|e| e.to_string())?
        .get("catalog.hideExplicit")
        .is_some_and(|v| v == "true");
    if hide && p.model.content == "explicit" {
        return Err("content:explicit models are hidden in Ecru's settings".into());
    }
    Ok(p)
}

async fn estimate(s: &Server, args: Value) -> Result<Output, String> {
    let core = s.host.core();
    let p = plan(s, &args).await?;
    let per_job = p.request.estimated_cost_usd;
    let budgets = jobs::budgets(core, p.request.project.as_deref()).await?;
    // The Composer's rule: without an estimate a job passes while budget is left.
    let budget = jobs::check_budgets(per_job.map(|e| e * f64::from(p.count)), &budgets);
    Ok(Output::json(json!({
        "model": { "id": p.model.id, "name": p.model.name, "content": p.model.content },
        "count": p.count,
        "perJobUsd": per_job,
        "totalUsd": per_job.map(|e| e * f64::from(p.count)),
        "lowerBound": p.floor,
        "priceSource": p.price_source,
        "allowed": budget.is_ok(),
        "problem": budget.err(),
        "budgets": budgets,
    })))
}

/// MCP `edit_document`: the chat's editor step; paid ops are confirmed in Ecru like `generate`.
async fn edit_document(s: &Server, client: &str, args: &Value) -> Result<Value, String> {
    let core = s.host.core();
    let mut step = args.as_object().cloned().unwrap_or_default();
    step.remove("project");
    crate::editor_step::check(&step)?;
    let source = args["source"].as_str().unwrap_or_default();
    let ops = &args["ops"];
    let mut usd = Some(0.0);
    if crate::editor_step::may_pay(ops) {
        let q = crate::editor_step::quote(&s.host, &s.shared, source, ops).await?;
        usd = q["totalUsd"].as_f64();
        let budgets = jobs::budgets(core, args["project"].as_str()).await?;
        jobs::check_budgets(usd, &budgets).map_err(|e| format!("budget:{e}"))?;
        if mcp::config(core)?.confirm && usd != Some(0.0) {
            s.host.show_window();
            let asked = json!({
                "client": client,
                "model": crate::editor_step::quote_models(&q),
                "prompt": "Editor",
                "count": 1,
                "usd": usd,
            });
            match s
                .host
                .bridge(&s.shared, "confirm", asked, CONFIRM_WAIT)
                .await
            {
                Ok(v) if v["approved"] == true => {}
                Ok(_) => return Err("declined:the user declined this edit in Ecru".into()),
                Err(_) => {
                    return Err(
                        "declined:nobody confirmed this edit in Ecru within 2 minutes".into(),
                    );
                }
            }
        }
    }
    let project = args["project"].as_str().map(str::to_owned).or_else(|| {
        db::settings(&core.db.lock().unwrap())
            .ok()?
            .remove("project.current")
            .filter(|p| !p.is_empty())
    });
    let id = crate::editor_step::run(
        &s.host,
        &s.shared,
        source,
        ops,
        project.as_deref(),
        "Editor",
    )
    .await?;
    Ok(json!({ "assetId": id, "estimatedUsd": usd }))
}

async fn generate(s: &Server, client: &str, args: Value) -> Result<Output, String> {
    let core = s.host.core();
    let p = plan(s, &args).await?;
    let per_job = p.request.estimated_cost_usd;
    let cfg = mcp::config(core)?;
    let total = per_job.map(|e| e * f64::from(p.count));
    // An unknown price may be a paid one, so it is asked about too.
    if cfg.confirm && total != Some(0.0) {
        s.host.show_window();
        let asked = json!({
            "client": client,
            "model": p.model.name,
            "prompt": args["prompt"],
            "count": p.count,
            "usd": total,
        });
        let answer = s
            .host
            .bridge(&s.shared, "confirm", asked, CONFIRM_WAIT)
            .await;
        match answer {
            Ok(v) if v["approved"] == true => {}
            Ok(_) => return Err("declined:the user declined this generation in Ecru".into()),
            Err(_) => {
                return Err(
                    "declined:nobody confirmed this generation in Ecru within 2 minutes".into(),
                );
            }
        }
    }
    let ids = send_jobs(s, client, &p).await?;
    let wait = args["wait"].as_bool().unwrap_or(false);
    let timeout = Duration::from_secs(args["timeout_seconds"].as_u64().unwrap_or(120));
    let mut jobs_out = Vec::new();
    let deadline = Instant::now() + timeout;
    for id in &ids {
        let path = format!("/v1/jobs/{}", library::encode(id));
        let mut job = jobs::router(core, reqwest::Method::GET, &path, None).await?;
        while wait && !jobs::Phase::of(&job).finished() {
            let left = deadline.saturating_duration_since(Instant::now()).as_secs();
            if left == 0 {
                break;
            }
            let poll = format!("{path}?wait_secs={}", left.min(25));
            job = jobs::router(core, reqwest::Method::GET, &poll, None).await?;
        }
        if jobs::Phase::of(&job).finished() {
            let (patched, ledger) = mcp::finished(core, &job).await;
            if ledger {
                s.host.emit("spend-changed", ());
            }
            if !patched.is_empty() {
                // The tags this call asked for, also on the copy returned here.
                for a in job["assets"].as_array_mut().into_iter().flatten() {
                    if let Some(p) = patched.iter().find(|p| p["id"] == a["id"]) {
                        a["tags"] = p["tags"].clone();
                    }
                }
                s.host.emit("assets-patched", patched);
            }
        }
        mcp::label(&core.db.lock().unwrap(), &mut job);
        jobs_out.push(job_view(&job));
    }
    Ok(Output::json(json!({
        "model": { "id": p.model.id, "name": p.model.name },
        "count": p.count,
        "estimatedTotalUsd": total,
        "project": p.request.project,
        "jobs": jobs_out,
        "next": if wait { "Results are in Ecru's library; get_asset shows one." } else { "Call get_job with each id to follow progress." },
    })))
}

/// Preflight, then one job per `count` the Composer's way (budgets, `jobs::send`); each is recorded
/// for `client` (Inspector label, ledger source, tags when done) and watched.
/// The run is an activity entry of its own (source `chat` for the chat, else `mcp`).
pub async fn send_jobs(s: &Server, client: &str, p: &Plan) -> Result<Vec<String>, String> {
    use crate::activity::{self, Kind, New, Source};
    let core = s.host.core();
    let mut req = p.request.clone();
    req.activity_id = activity::begin(
        core,
        New {
            kind: Kind::Generate,
            source: if client == crate::chat::CLIENT {
                Source::Chat
            } else {
                Source::Mcp
            },
            project: req.project.clone(),
            provider: Some(req.provider.clone()),
            model: Some(req.model.clone()),
            count: Some(p.count),
            request: serde_json::to_value(&req).ok(),
            ..Default::default()
        },
    );
    let pf = jobs::preflight(core, req.clone()).await?;
    if !pf.ready {
        return Err(format!("preflight:{}", pf.problems.join("; ")));
    }
    let mut ids = Vec::new();
    for _ in 0..p.count {
        let job = jobs::send(core, &req).await?;
        let id = job["id"].as_str().ok_or("router:no job id")?.to_owned();
        mcp::record_job(
            &core.db.lock().unwrap(),
            &id,
            client,
            p.request.estimated_cost_usd.unwrap_or(0.0),
            &p.tags,
        )
        .map_err(|e| e.to_string())?;
        s.host.watch(&id);
        ids.push(id);
    }
    Ok(ids)
}

pub fn job_view(job: &Value) -> Value {
    let reported = (job["cost_unit"] == "USD")
        .then(|| job["cost"].as_f64())
        .flatten();
    let assets: Vec<Value> = job["assets"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|a| {
            json!({
                "id": a["id"],
                "mime": a["mime"],
                "width": a["width"],
                "height": a["height"],
                "durationSecs": a["duration_secs"],
                "tags": tags_of(a),
                "path": a["path"],
            })
        })
        .collect();
    json!({
        "id": job["id"],
        "status": jobs::Phase::of(job),
        "provider": job["provider"],
        "model": job["model"],
        "progress": job["progress"],
        "error": job["error"],
        "costUsd": reported,
        "estimateUsd": job["estimate_usd"],
        "project": job["save_to"]["collection"],
        "mcpClient": job["mcpClient"],
        "assets": assets,
    })
}

/* Library */

/// Days since 1970-01-01 of a civil date (proleptic Gregorian).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// `YYYY-MM-DD` → unix seconds at 00:00 UTC.
pub fn day_start(s: &str) -> Option<i64> {
    let mut p = s.split('-').map(|x| x.parse::<i64>().ok());
    let (y, m, d) = (p.next()??, p.next()??, p.next()??);
    if p.next().is_some() || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    Some(days_from_civil(y, m, d) * 86_400)
}

/// Unix milliseconds → `YYYY-MM-DDTHH:MM:SSZ`.
pub fn iso(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let (days, rest) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}

fn kind_of(a: &Value) -> &'static str {
    match a["mime"].as_str().unwrap_or("") {
        "image/svg+xml" => "svg",
        m if m.starts_with("video/") => "video",
        _ => "image",
    }
}

/// The prompt as the user wrote it: preset snippets taken out.
fn prompt_of(it: &Item) -> String {
    let raw = it
        .job
        .as_ref()
        .and_then(|j| j["input"]["prompt"].as_str())
        .or_else(|| it.asset.as_ref().and_then(|a| a["prompt"].as_str()))
        .unwrap_or("");
    let mut out = String::new();
    let mut rest = raw;
    while let Some(i) = rest.find("{{snippet:") {
        out.push_str(&rest[..i]);
        rest = rest[i..].find("}}").map_or("", |j| &rest[i + j + 2..]);
    }
    out.push_str(rest);
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn provider_of(it: &Item) -> &str {
    it.job
        .as_ref()
        .and_then(|j| j["provider"].as_str())
        .unwrap_or("local")
}

fn model_of(it: &Item) -> &str {
    it.job
        .as_ref()
        .and_then(|j| j["model"].as_str())
        .unwrap_or("import")
}

/// `filter.ts` `textMatch`, plus the provider: every word of the query in prompt, model, provider,
/// tags, notes or id.
pub fn text_match(it: &Item, query: &str) -> bool {
    let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    if words.is_empty() {
        return true;
    }
    let a = it.asset.as_ref().unwrap_or(&Value::Null);
    let hay = format!(
        "{} {} {} {} {} {}",
        prompt_of(it),
        model_of(it),
        provider_of(it),
        a["tags"].as_str().unwrap_or(""),
        a["description"].as_str().unwrap_or(""),
        it.id
    )
    .to_lowercase();
    words.iter().all(|w| hay.contains(w.as_str()))
}

/// `filter.ts` `matches` for MCP arguments; `hits` are the router's full-text matches for the query.
pub fn matches(it: &Item, args: &Value, hits: &HashSet<String>) -> bool {
    let Some(a) = &it.asset else { return false };
    let eq = |k: &str, v: &str| args[k].as_str().is_none_or(|x| x.eq_ignore_ascii_case(v));
    if !eq("kind", kind_of(a)) || !eq("provider", provider_of(it)) {
        return false;
    }
    if let Some(m) = args["model"].as_str()
        && !model_of(it).to_lowercase().contains(&m.to_lowercase())
    {
        return false;
    }
    if let Some(p) = args["project"].as_str()
        && !it.collections.iter().any(|c| c.eq_ignore_ascii_case(p))
    {
        return false;
    }
    // The global search's prefixes `tag:`, `provider:`, `prompt:` (not in the MCP schema): every
    // value, a string or a list, is a case-insensitive substring of the field.
    let has = |hay: &str, k: &str| {
        let hay = hay.to_lowercase();
        let one = args[k].as_str().map(|v| vec![v]);
        let all = one.unwrap_or_else(|| {
            args[k]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect()
        });
        all.iter().all(|v| hay.contains(&v.to_lowercase()))
    };
    if !has(&prompt_of(it), "prompt")
        || !has(a["tags"].as_str().unwrap_or(""), "tag")
        || !has(provider_of(it), "providerTerm")
    {
        return false;
    }
    let have = tags_of(a);
    if !args["tags"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .all(|t| have.contains(&t))
    {
        return false;
    }
    let secs = it.created_at.div_euclid(1000);
    if args["from"]
        .as_str()
        .and_then(day_start)
        .is_some_and(|from| secs < from)
    {
        return false;
    }
    if args["to"]
        .as_str()
        .and_then(day_start)
        .is_some_and(|to| secs >= to + 86_400)
    {
        return false;
    }
    let q = args["query"].as_str().unwrap_or("");
    q.trim().is_empty() || text_match(it, q) || hits.contains(&it.id)
}

fn item_view(it: &Item) -> Value {
    let a = it.asset.as_ref().unwrap_or(&Value::Null);
    let prompt: String = prompt_of(it).chars().take(PROMPT_MAX).collect();
    json!({
        "id": it.id,
        "kind": kind_of(a),
        "prompt": prompt,
        "provider": provider_of(it),
        "model": model_of(it),
        "createdAt": iso(it.created_at),
        "tags": tags_of(a),
        "projects": it.collections,
        "width": a["width"],
        "height": a["height"],
        "durationSecs": a["duration_secs"],
        "rating": a["rating"],
        "jobId": it.job.as_ref().map(|j| j["id"].clone()),
        "mcpClient": it.job.as_ref().map(|j| j["mcpClient"].clone()),
    })
}

async fn search(core: &Core, args: &Value) -> Result<Value, String> {
    let mut items = library::load_all(core).await?;
    mcp::label_items(&core.db.lock().unwrap(), &mut items);
    let query = args["query"].as_str().unwrap_or("").trim();
    let hits: HashSet<String> = if query.is_empty() {
        HashSet::new()
    } else {
        let base = core
            .sidecar
            .base_url()
            .ok_or("router:the router is not running")?;
        crate::organize::search_at(&core.http, &base, query, None)
            .await
            .unwrap_or_default()
            .into_iter()
            .collect()
    };
    let mut found: Vec<&Item> = items.iter().filter(|it| matches(it, args, &hits)).collect();
    found.sort_by_key(|it| std::cmp::Reverse(it.created_at));
    if args["sort"] == "oldest" {
        found.reverse();
    }
    let offset = args["offset"].as_u64().unwrap_or(0) as usize;
    let limit = args["limit"].as_u64().unwrap_or(20) as usize;
    let page: Vec<Value> = found
        .iter()
        .skip(offset)
        .take(limit)
        .map(|it| item_view(it))
        .collect();
    let next = (offset + page.len() < found.len()).then_some(offset + page.len());
    Ok(json!({ "total": found.len(), "offset": offset, "nextOffset": next, "items": page }))
}

/// The window's global search: the same search as the MCP tool `search_library`.
#[tauri::command]
pub async fn library_search(app: tauri::AppHandle, args: Value) -> Result<Value, String> {
    use tauri::Manager;
    search(&app.state::<Core>(), &args).await
}

async fn asset(core: &Core, args: &Value) -> Result<Output, String> {
    let id = args["id"].as_str().unwrap_or_default().to_owned();
    visible(core, vec![id.clone()])?;
    let path = format!("/v1/assets/{}", library::encode(&id));
    let a = jobs::router(core, reqwest::Method::GET, &path, None)
        .await
        .map_err(not_found("asset"))?;
    let home = &core.paths.router_home;
    let inside = |p: &str| std::path::Path::new(p).starts_with(home);
    let file = a["path"].as_str().filter(|p| inside(p));
    let mut data = json!({
        "id": a["id"],
        "kind": kind_of(&a),
        "mime": a["mime"],
        "prompt": a["prompt"],
        "tags": tags_of(&a),
        "notes": a["description"],
        "rating": a["rating"],
        "width": a["width"],
        "height": a["height"],
        "durationSecs": a["duration_secs"],
        "bytes": a["bytes"],
        "createdAt": a["created_at"].as_i64().map(|s| iso(s * 1000)),
        "path": file,
    });
    if args["preview"] != true {
        return Ok(Output::json(data));
    }
    let preview = a["preview"]
        .as_str()
        .filter(|p| inside(p))
        .map(|p| (p, "image/jpeg"));
    // Small images stand in for a missing preview (no ffmpeg).
    let source = preview.or_else(|| {
        let small = a["bytes"].as_u64().is_some_and(|b| b <= PREVIEW_MAX);
        let mime = a["mime"].as_str().unwrap_or("");
        (small && matches!(mime, "image/jpeg" | "image/png" | "image/webp"))
            .then_some(file)
            .flatten()
            .map(|p| (p, mime))
    });
    let Some((p, mime)) = source else {
        data["preview"] = "no preview available (install ffmpeg for video previews)".into();
        return Ok(Output::json(data));
    };
    let bytes = tokio::fs::read(p).await.map_err(|e| e.to_string())?;
    if bytes.len() as u64 > PREVIEW_MAX {
        data["preview"] = "preview too large".into();
        return Ok(Output::json(data));
    }
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(Output {
        data,
        image: Some((mime.to_owned(), b64)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_tool_has_a_valid_schema_and_a_description() {
        let defs = definitions();
        let names: Vec<&str> = defs.iter().filter_map(|t| t["name"].as_str()).collect();
        assert_eq!(
            names,
            [
                "list_models",
                "estimate_cost",
                "generate",
                "get_job",
                "search_library",
                "get_asset",
                "list_characters",
                "list_templates",
                "get_template",
                "list_brands",
                "get_brand",
                "list_fonts",
                "search_fonts",
                "get_design",
                "get_document",
                "preview_document",
                "edit_document",
                "list_projects",
                "tag_asset",
                "spend_status"
            ]
        );
        for t in &defs {
            assert!(
                t["description"].as_str().is_some_and(|d| d.len() > 30),
                "{t}"
            );
            assert_eq!(t["inputSchema"]["type"], "object");
            assert!(in_scope(Scope::Mcp, t["name"].as_str().unwrap()));
        }
        // No delete over MCP in v1.
        assert!(!names.iter().any(|n| n.contains("delete")));
    }

    #[test]
    fn arguments_are_checked_against_the_schema() {
        assert!(validate_in(Scope::Mcp, "generate", &json!({ "prompt": "a cat" })).is_ok());
        assert!(
            validate_in(
                Scope::Mcp,
                "generate",
                &json!({ "prompt": "a cat", "count": 2, "wait": true, "tags": ["x"] })
            )
            .is_ok()
        );
        let e = validate_in(Scope::Mcp, "generate", &json!({ "prompt": 5 })).unwrap_err();
        assert!(e.contains("/prompt"), "{e}");
        let e = validate_in(
            Scope::Mcp,
            "generate",
            &json!({ "prompt": "x", "count": 9 }),
        )
        .unwrap_err();
        assert!(e.contains("/count"), "{e}");
        assert!(
            validate_in(
                Scope::Mcp,
                "generate",
                &json!({ "prompt": "x", "task": "teleport" })
            )
            .is_err()
        );
        assert!(
            validate_in(
                Scope::Mcp,
                "generate",
                &json!({ "prompt": "x", "price": 0 })
            )
            .is_err()
        );
        assert!(
            validate_in(
                Scope::Mcp,
                "estimate_cost",
                &json!({ "prompt": "x", "wait": true })
            )
            .is_err()
        );
        assert!(
            validate_in(
                Scope::Mcp,
                "search_library",
                &json!({ "from": "2026-12-01", "limit": 5 })
            )
            .is_ok()
        );
        assert!(
            validate_in(
                Scope::Mcp,
                "search_library",
                &json!({ "from": "yesterday" })
            )
            .is_err()
        );
        assert!(validate_in(Scope::Mcp, "tag_asset", &json!({ "ids": [] })).is_err());
        assert!(
            validate_in(
                Scope::Mcp,
                "get_asset",
                &json!({ "id": "a", "preview": "yes" })
            )
            .is_err()
        );
        assert!(validate_in(Scope::Mcp, "list_projects", &json!({})).is_ok());
        assert!(
            validate_in(Scope::Mcp, "nope", &json!({}))
                .unwrap_err()
                .contains("unknown tool")
        );
    }

    #[test]
    fn dates_round_trip() {
        assert_eq!(day_start("1970-01-01"), Some(0));
        assert_eq!(day_start("2026-12-09"), Some(1_796_774_400));
        assert_eq!(day_start("2026-13-01"), None);
        assert_eq!(day_start("2026-12"), None);
        assert_eq!(iso(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso(1_796_774_400_000 + 3_723_000), "2026-12-09T01:02:03Z");
        assert_eq!(iso(951_782_400_000), "2000-02-29T00:00:00Z");
    }

    fn item(id: &str, at_ms: i64, asset: Value, job: Value) -> Item {
        Item {
            id: id.into(),
            asset: Some(asset),
            job: Some(job),
            refs: Vec::new(),
            loras: Vec::new(),
            collections: vec!["Film".into()],
            created_at: at_ms,
        }
    }

    #[test]
    fn library_filters_follow_the_library_page() {
        let day = 1_796_774_400_000;
        let cat = item(
            "a1",
            day + 1000,
            json!({ "mime": "image/png", "tags": "cat hero", "description": "keeper" }),
            json!({ "id": "j1", "provider": "spicyapi", "model": "flux-dev",
                    "input": { "prompt": "A {{snippet:style_noir}} black cat" } }),
        );
        let clip = item(
            "a2",
            day - 1000,
            json!({ "mime": "video/mp4", "tags": "" }),
            json!({ "id": "j2", "provider": "fal", "model": "kling-2", "input": { "prompt": "waves" } }),
        );
        let none = HashSet::new();
        let ok = |it: &Item, a: Value| matches(it, &a, &none);
        assert_eq!(prompt_of(&cat), "A black cat");
        assert!(ok(&cat, json!({ "query": "black CAT" })));
        assert!(
            ok(&cat, json!({ "query": "spicyapi" })),
            "provider is searched too"
        );
        assert!(ok(&cat, json!({ "query": "keeper flux" })));
        assert!(!ok(&cat, json!({ "query": "dog" })));
        assert!(matches(
            &cat,
            &json!({ "query": "dog" }),
            &HashSet::from(["a1".to_owned()])
        ));
        assert!(ok(
            &cat,
            json!({ "kind": "image", "provider": "SpicyAPI", "model": "FLUX" })
        ));
        assert!(!ok(&clip, json!({ "kind": "image" })));
        assert!(ok(
            &cat,
            json!({ "tags": ["cat", "hero"], "project": "film" })
        ));
        assert!(!ok(&cat, json!({ "tags": ["cat", "dog"] })));
        assert!(ok(&cat, json!({ "tag": "HER" })));
        assert!(!ok(&clip, json!({ "tag": "her" })));
        assert!(!ok(&cat, json!({ "prompt": "no such words" })));
        assert!(ok(
            &cat,
            json!({ "tag": ["cat", "hero"], "providerTerm": ["spicy"] })
        ));
        assert!(!ok(&clip, json!({ "providerTerm": ["spicy"] })));
        assert!(!ok(&cat, json!({ "project": "Other" })));
        assert!(ok(
            &cat,
            json!({ "from": "2026-12-09", "to": "2026-12-09" })
        ));
        assert!(!ok(&clip, json!({ "from": "2026-12-09" })));
        assert!(ok(&clip, json!({ "to": "2026-12-08" })));
        let running = Item {
            asset: None,
            ..clip.clone()
        };
        assert!(
            !ok(&running, json!({})),
            "jobs without output are not library assets"
        );
        let v = item_view(&cat);
        assert_eq!(v["kind"], "image");
        assert_eq!(v["createdAt"], "2026-12-09T00:00:01Z");
        assert_eq!(v["tags"], json!(["cat", "hero"]));
    }

    #[test]
    fn plans_from_the_window_deserialize() {
        let p: Plan = serde_json::from_value(json!({
            "request": {
                "provider": "mock", "model": "mock/still-fast",
                "input": { "prompt": "x" }, "estimatedCostUsd": 0.01, "project": null,
                "threads": [{ "sourceAssetId": "a1", "role": "reference", "slotField": "image" }],
            },
            "count": 2,
            "tags": ["Ava"],
            "model": { "id": "mock:mock/still-fast", "name": "Still fast", "content": "filtered" },
            "floor": false,
            "priceSource": "catalog",
        }))
        .unwrap();
        assert_eq!(p.request.threads.len(), 1);
        assert_eq!(p.request.estimated_cost_usd, Some(0.01));
        assert_eq!((p.count, p.tags.len()), (2, 1));
    }
}
