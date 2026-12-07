# SVG studio

Tools › Vector studio. Vector graphics from a text model, a vector image model, the local vectorizer or a file, edited deterministically or by an LLM, exported as SVG or PNG. Code: `src/features/svg/` (UI), `src-tauri/src/svg/` (core).

## Security model

SVG can carry scripts, event handlers and external references, including in LLM output. So:

- **One sanitizer** (`src-tauri/src/svg/sanitize.rs`) for everything that enters Ecru: LLM answers, vector-model output, VTracer output, imported files, every edit (operations and fragments are re-sanitized as a whole document after applying).
- **Parsing in Rust** with `roxmltree` and `allow_dtd: false`: any DTD is an error, so external entities, XXE and entity expansion cannot happen; an undeclared entity is a parse error. Character references are decoded and the output is re-escaped.
- **Rebuilt from an allowlist**, not filtered: the output is written by Ecru's serializer from the allowed elements and attributes only. Unknown elements are dropped with their subtree; `<a>` and `<switch>` are unwrapped (children kept).
- **Never in the DOM.** The WebView sees SVG only as `<img>`: `media://asset/<id>` (served sanitized again on every read, `Content-Type: image/svg+xml`, `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:`, `nosniff`) or a PNG data URL rendered by resvg. No `dangerouslySetInnerHTML`, no inline `<svg>`, no iframe (the app CSP has `frame-src 'none'` anyway).
- **Click-to-select** is hit-tested in Rust: the sanitized tree gets each element's key as its `id`, usvg builds the render tree, and the topmost leaf whose absolute bounding box contains the click wins (`svg::hit`). Bounding boxes, not exact outlines: a click inside a ring's hole still selects the ring.
- **Size limits:** 5 MB input, 50 000 elements, nesting depth 128, 1 MB per attribute value; 20 000 characters per value set by an edit operation.

### Allowlist

Elements: `svg g defs symbol use title desc path rect circle ellipse line polyline polygon text tspan textPath linearGradient radialGradient stop clipPath mask pattern marker filter style image` and the filter primitives `feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA/B/G/R feGaussianBlur feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence`.

Not allowed: `script`, `foreignObject`, `iframe`/HTML of any namespace, `animate*`/`set` (animation is out of scope and can rewrite `href`), `feImage`, fonts, `cursor`, editor namespaces (Inkscape, Sodipodi, …).

Attributes: geometry, presentation, text, gradient, marker, clip/mask, filter-primitive attributes, `id`, `class`, `style`, `transform`, `role`, `aria-label`, `aria-hidden` (full list: `ATTRIBUTES` in `sanitize.rs`). Never: `on*` handlers or anything not listed.

Values:

- `href` / `xlink:href`: only a local `#id`; on `<image>` only `data:image/png|jpeg|gif|webp;base64,…` (no `data:image/svg+xml`, no files, no URLs).
- `id`: `[A-Za-z0-9_.:-]`, at most 200 characters, else dropped.
- Any value with `url(…)` must point at a local `#id` only; values containing `javascript:`, `vbscript:`, `data:text…`, `data:application…`, `data:image/svg`, `expression(`, `-moz-binding`, `behavior:` (checked with whitespace and control characters removed) are dropped.
- CSS (`style` attribute and `<style>`): dropped when it contains a backslash (CSS escapes could hide `url(`), `@import`, `@namespace`, `<`, or a non-local `url()`.

The sanitizer counts what it removes; the studio shows "Sanitized" and a warning when anything was removed.

## Asset type `svg`

- **Storage:** the file lives in the router library (`POST /v1/assets {path}` of a temp `.svg`), so projects, deletion, ratings and lineage work as for any asset. Router v0.1.0 has no MIME for `.svg` (its table: png, jpg, webp, gif, mp4, webm, mov, mp3, wav) and makes no preview for it (`previews::ensure` only for `image/*`/`video/*` MIME). Provider output typed `image/svg+xml` is stored as `<id>.bin` with that MIME.
- **Metadata:** `app.db` table `svg_assets` (migration 6): `asset_id`, `width`, `height`, `view_box`, `elements`, `source` (`llm`, `model`, `vectorize`, `import`, `edit`), `parent_asset_id`.
- **Decoration:** `svg::decorate_items` runs when the library loads and when a job finishes. It gives SVG assets `mime: image/svg+xml`, `width`, `height` and a preview marker. An SVG it does not know yet (vector-model output, files from before this feature) is **sanitized in place** and recorded first; a file that fails to sanitize is emptied.
- **Previews:** `media://preview/<id>` of an SVG is a 512 px PNG rendered by resvg, cached in `<app data>/svg-previews/<id>.png`.
- **Lineage:** edits and vectorizing record a thread (`thread_roles`) from the source asset with role `edit` and slot field = the source (`edit`, `vectorize`). The timeline draws unknown roles as reference threads.
- **Frontend:** `AssetKind` gained `svg` (`live.ts` sets it from the MIME). Library, timeline and Inspector show SVGs like images (thumbnail = PNG preview, full view = `<img src="media://asset/<id>">`). Upscale and Remove background are disabled for SVGs; the Inspector shows **Edit vector** (SVG) or **Vectorize** (images).

## Create

- **Text model:** provider/model of the prompt-AI task `svg` (chosen in the studio, saved in `llm_tasks` like the other tasks), system prompt `src/prompt-ai/prompts/svg.create.md` (editable in Settings › Prompt AI), style hint (free, flat icon, logo, line art, illustration) appended to the idea. 8 000 output tokens. Before running, the studio shows the token estimate (characters ÷ 4) and, when the provider lists prices (OpenRouter `pricing`), the upper cost bound (all input + full output budget). Streams; the answer is cut to `<svg…</svg>`, sanitized, rendered, and stays unsaved until **Save to library**.
- **Vector model:** catalog image models whose id or name says `vector` or `svg` (Recraft V4/V4.1 Vector on OpenRouter, Recraft V4 Vector, Recraft 20B SVG, Ideogram Vector 1.0 on SpicyAPI), run through the regular provider tool (preflight, budgets, cost estimate). The result is an SVG asset after `decorate_items`.
- **Import:** drop or pick an `.svg`; `asset_import` routes `.svg` through the sanitizer before the router stores it (also for SVGs dropped elsewhere, e.g. as references).

## Vectorize (VTracer)

`vtracer` 1.0.0 (MIT OR Apache-2.0), in Rust on a blocking thread. The source image (PNG, JPEG, WebP, GIF) is decoded by resvg's image support and scaled to at most 1024 px on the long side.

| Preset             | VTracer config                                        |
| ------------------ | ----------------------------------------------------- |
| Logo / flat colour | `Preset::Poster`, `max_colors` 8 (adjustable 2–64)    |
| Illustration       | `Preset::Poster`, `max_colors` 24, `filter_speckle` 6 |
| B&W / line art     | `Preset::Bw` (binary clustering)                      |

Exposed: colour count (colour presets), speckle filter 0–32 px, curve mode (smooth spline, polygon, pixel). The result is sanitized and stored with source `vectorize` and a thread from the image.

## Deterministic editing

All edits are JSON operations applied in the core (`svg_apply`); each result is a new state in the session's undo stack, Before/After compares with the last loaded or saved state, **Save as new version** stores a new asset with a thread `edit` from the previous one.

- **Palette:** every colour in `fill`, `stroke`, `stop-color`, `flood-color`, `lighting-color`, `color`, in inline `style` and in `<style>` (hex 3/4/6/8, `rgb()`/`rgba()`, common names), normalized to `#rrggbb`, most used first. Recolour with the native colour picker (one edit per pause), or pick two swatches and swap them (one `recolor` map, applied at once).
- **Text:** each `<text>` with its content, font family, size and weight (style wins over attributes, as in rendering). Editing text replaces the element's content with one text node (nested `tspan` styling is lost). Fonts must exist where the SVG is viewed; **Text to paths** on SVG export converts text with the fonts of this machine (usvg writer) so the file no longer needs them.
- **Elements:** shapes, groups, uses, texts and images in document order with depth; hide/show (`display: none` in `style`), delete; click in the preview or in the list selects (Shift adds). Root `width`, `height` and `viewBox` are editable.

### Element keys

The element's `id` when it is valid and unique, else `@<pre-order index>` (`@` never occurs in a valid id). Keys are never written to the file. A batch resolves all its targets before the first operation runs, so a delete does not shift later targets.

### JSON operations

```json
{
  "ops": [
    { "op": "set_attr", "id": "<key>", "name": "fill", "value": "#1a2b3c" },
    { "op": "set_attr", "id": "<key>", "name": "stroke", "value": null },
    { "op": "set_text", "id": "<key of text/tspan/textPath/title/desc>", "text": "New" },
    {
      "op": "set_style",
      "id": "<key>",
      "props": { "font-family": "Archivo, sans-serif", "font-size": null }
    },
    { "op": "replace", "id": "<key>", "svg": "<rect width=\"10\" height=\"10\" rx=\"2\"/>" },
    { "op": "insert", "parent": "<key>", "index": 0, "svg": "<circle r=\"2\"/>" },
    { "op": "delete", "id": "<key>" },
    { "op": "recolor", "map": { "#ff0000": "#0b1b3a", "#0b1b3a": "#ff0000" } }
  ]
}
```

Validation: the key must exist (and still exist when its turn comes); `set_attr` names and `set_style` properties must be on the allowlist and their values pass the attribute checks; fragments are sanitized (an empty result is rejected); the root cannot be replaced or deleted; colours must parse. Rejected operations are skipped and reported (`#n: reason`); the rest apply. A bare array or Markdown fences around the JSON are accepted.

## Editing via LLM

- **Small files** (< 30 KB and < 300 elements): whole file in, whole file out, system prompt `svg.edit.md`, 12 000 output tokens. Summary: elements, colours and size before → after.
- **Large files:** the core sends an outline (`svg_outline`: one line per element with key and attributes, path data cut to 40 characters and other values to 80, direct text) plus the selected elements in full; system prompt `svg.ops.md`; the model answers with JSON operations (4 000 output tokens), which the core validates and applies. Summary: n applied, m rejected.
- Both show the token estimate (and the cost bound when prices are known) before the run.

## Export

Writes into the Downloads folder (name `ecru-vector[-n]`): **SVG** (sanitized; optionally text to paths) or **PNG** at a chosen width (16–8192 px, height from the aspect ratio), rendered by resvg with system fonts.

## Commands

`svg_check {code}`, `svg_open {assetId}`, `svg_apply {code, ops}`, `svg_apply_answer {code, answer}`, `svg_outline {code, selected}`, `svg_hit {code, x, y}`, `svg_save {req}`, `svg_vectorize {assetId, trace, project}`, `svg_export {req}`. Every command that takes markup sanitizes it first; previews come back as PNG data URLs.

## Limits

- Hit-testing uses bounding boxes; elements inside `<use>` select the `use`.
- `set_text` flattens a text's `tspan`s.
- Text renders with the fonts installed where it is viewed (resvg previews: this machine's system fonts).
- Router-stored provider SVGs are sanitized right after the job finishes, not before the router writes them (the router is unmodified); they are never served unsanitized.
- No animation, no pen tool or node editing.
