# Templates and brand kits

ComfyUI workflow templates (including the hires templates) are described in
[`providers/comfyui-local.md`](providers/comfyui-local.md) and [`hires.md`](hires.md).

Reusable layouts for posts, stories, quote cards and video overlays, always in the same look: “With
image X make an Instagram post for account Y, logo bottom right, the text Z in Fraunces.”

- **Brand kit** (one per account or brand): name, handle, logos (default plus optional variants for
  dark and light backgrounds), colours (`primary`, `secondary`, `text`, `background` and free extras),
  fonts, text styles (`headline`, `body`, `caption`, …), an optional style phrase and style reference
  images for generate steps, and an optional default logo placement.
- **Template**: a saved plan with slots: name, description, format (`width` × `height` px), kind
  `image` or `video`, optional brand kit, typed slots and steps in the chat's plan step schema
  (`generate`, `edit`, `local_edit`, `vectorize`) with placeholders.

A run **expands in the core** (`src-tauri/src/templates.rs`, `expand`) to ordinary plan steps, so the
plan card, estimate, confirmation, chains, timeline and library behave as for any plan. Layout-only
templates are free; generate steps cost what they cost and go through the normal estimate.

## Where

- **Templates tab** (`mod+7`): templates and brand kits, the form to run a template without the LLM
  (live preview, batches), the form editor, the brand kit editor and the font manager.
- **Chat**: the LLM looks up `list_templates` / `list_brands`, proposes `propose_plan` with
  `template`, `vars`, `overrides` and `brand`; the plan card shows the slots and re-expands when one
  changes. Free `template` and `brand` steps create and change them (no delete from the chat). A
  finished layout plan has **Save as template**.
- **MCP**: `list_templates`, `get_template`, `list_brands`, `get_brand`, `list_fonts` (read-only).

## Placeholders

| Placeholder                                             | Becomes                                                                     |
| ------------------------------------------------------- | --------------------------------------------------------------------------- |
| `{{slot:<key>}}`                                        | The slot's value (asset id, text, choice, colour); also inside text.        |
| `{{brand.logo}}`, `{{brand.logo.dark}}`, `.light`       | The kit's logo (variant, else the default). No logo: the layer is left out. |
| `{{brand.color.<name>}}`                                | A kit colour; without a kit the neutral default of the standard names.      |
| `{{brand.font.<style>}}`                                | The font of a text style.                                                   |
| `{{brand.style}}`, `{{brand.name}}`, `{{brand.handle}}` | The style phrase, name, handle (empty without a kit).                       |
| `"{{brand.refs}}"` (as a list item)                     | The kit's style reference images, spread into `references`.                 |
| `style: "<text style>"` on a text op                    | The whole text style; fields on the op win.                                 |
| `{{step:N}}`                                            | As in every plan (renumbered per batch item).                               |

Layers (ops) may have an `id` (`canvas`, `scrim`, `headline`, `logo`, …). A canvas op without
`width`/`height` takes the template's format. Text layers whose text is empty and logo layers without
a logo are dropped, so templates work without a brand kit.

## Generate steps, optional steps

- A generate step may leave `model` out (or `auto`) and fix only `task`. When the plan is made the
  model is resolved like a chat plan: the user's pin for the task (or its modality), with the chat's
  quality preference "quality" the best rated model of `list_models`, else Ecru's `auto` (the
  Composer's last model for the task, the provider default, the cheapest). Starters never name a
  provider or model.
- `aspect_hint` (e.g. `{{format.aspect}}`) picks the model's nearest aspect ratio, and nothing when
  the model has no such setting; the `canvas` layer then crops to the exact format.
- `if` on a step makes it optional: an empty value or no/false/off/none/0 leaves it out, and a
  reference to it (`{{step:N}}`) passes its own input through (first reference or source).
- `choice` slots can carry `prompts` (option → fragment), e.g. scenes or camera motions.

## Runs: vars, batches, overrides

- `vars`: slot key → value. Required slots must be filled; defaults fill the rest.
- **Batch**: a list for one image, video or text slot makes one result per value (up to 20, and at
  most 20 plan steps in total), as one chain; the estimate is the sum.
- `overrides` change this run only: `format: {width, height}`, `step:N` patches of a template step
  (e.g. `{"step:2": {"model": "<id>"}}`, which the Use form sets from its model selects) and patches
  per layer id, e.g.
  `{"logo": {"anchor": "bottom-left"}, "headline": {"color": "#ffcc00", "uppercase": null}}` (`null`
  removes a field).

**Free changes**: a template is a starting point. `get_template` with `vars` (and `brand`) returns the
`expanded` plan steps; the chat changes them freely (add, remove, reorder layers, any field, another
format) and sends them as ordinary `steps` with `based_on_template`. The plan card names the
template but does not expand it again; batches and the Use form keep working through `template`.

## Designs and revisions

A local edit's result keeps its ops (`editor.local.<id>`) and an `edit` thread to the image it was
drawn on. `get_design` returns that original source and the ops (older results stacked on an earlier
design are folded back while the later edits only add layers). A revision is a `local_edit` on the
original source with changed ops and `revision_of` = the previous version: the new asset gets an
`edit` thread with the slot `revision` from it, so the timeline shows the versions; the previous
version stays. The chat context names the chat's current design with its layers; "Edit design" on a
result does the same without the LLM.

## Local edit ops (also outside templates)

`canvas` (fixed size, `fit` cover | contain, `anchor`, `background` colour or `blur`), `shape` (`kind`
rect | ellipse | line, box by anchor or position, `fill` with alpha, linear `gradient`, `stroke` +
`stroke_pct`, `radius_pct`, `opacity`), `overlay_image` (logos and photos: `x_pct`/`y_pct` centre or
anchor, `width_pct`, with `height_pct` a box with `fit` cover | contain, `radius_pct`, `mask: circle`,
`border` + `border_pct`, `shadow`), text extras (`line_height`, `letter_spacing`, `uppercase`,
`italic`, `opacity`, `max_lines`, explicit `\n` line breaks, `fit` with `max_height_pct` and
`min_size_pct`, numeric `weight`), plus adjust, crop, rotate, flip and resize. Layers (shape, image,
text) also take `offset_x_pct` / `offset_y_pct` and a free `rotation` in degrees. Layer order is op
order; every op gets an `id` (`headline`, `logo`, `text-2`, … when missing). Up to 40 ops.

**Fonts** (`src/data/fonts.json`, shared by core and renderer): the six earlier ids, 12 bundled OFL
fonts (Fraunces, Inter, Playfair Display, Bebas Neue, Montserrat, Poppins, Oswald, DM Serif Display,
Space Grotesk, Caveat, Anton, Lora; latin subset, loaded only when used; licences in
`public/licenses/`) and user fonts (TTF, OTF, WOFF, WOFF2 in `fonts/` of the app data dir). Loose
names are resolved in the core (`fonts::lookup`). A missing font is drawn with Archivo and the step
says so.

**Online catalog** (`fontsource.rs`): `search_fonts` and Templates → Fonts → Find fonts search the
installed fonts and the free Fontsource catalog by name (typos forgiven) or description
(handwritten, elegant serif, bold condensed, rounded, monospace). The list comes from
`api.fontsource.org` (cached in the app data dir, refreshed at most weekly); only open licences (OFL,
Apache, UFL, CC0, MIT, Unlicense) are offered. A catalog font gets the id `user-fs<name>` and is
downloaded on use (the plan card says so; a draft preview installs it at once): latin and latin-ext
from `cdn.jsdelivr.net`, the variable file if there is one, else the needed weights, registered like
an imported font. All requests go through the core; the window gets the bytes via `font_bytes`.

## Video

A `local_edit` on a video takes only `canvas`, `shape`, `overlay_image` and `text`. The window draws
the layers as one transparent PNG at the output size; the core reframes the clip with the app's
ffmpeg (cover crop, or contain on a colour or a blurred copy) and lays the PNG over the whole clip in
one pass (`video_layers.rs`), then saves it like other edits (new asset, `edit` thread to the clip,
reference threads to logos). The router's `overlay` tool was not used: it places an asset at
x/y/width without reframing and would need the layer PNG as a library asset. Without ffmpeg the step
fails with the ffmpeg hint.

## Files

`.ecru-template.json`:

```json
{ "ecru": "template", "version": 1, "template": { "name": "…", "kind": "image", "width": 1080,
  "height": 1350, "brand_id": null, "slots": [{ "key": "image", "label": "Image", "type": "image",
  "required": true }], "steps": [{ "action": "local_edit", "source": "{{slot:image}}", "ops": [ … ] }],
  "caption_hint": "" } }
```

`.ecru-brand.json`: `{ "ecru": "brand", "version": 1, "brand": { "name", "handle", "logos",
"colors", "fonts", "text_styles", "style_phrase", "style_refs", "logo_placement" } }`.

Assets are referenced by id. An import gets a new id and a free name and reports missing assets,
fonts and brand kit instead of failing. Exports go to the Downloads folder.

## Starters

Seeded once per id (setting `templates.starters`), so new starters arrive with updates and deleted
ones stay deleted: Instagram post 4:5, Instagram square, Story 9:16, Quote card, Reel / video
overlay 9:16, Product shot, Product ad 4:5, Product ad 9:16, Product video. They work without a brand
kit and pick one up when set.

Product templates: the product image is the reference of an image edit (or the start frame of an
image-to-video) step whose English prompt keeps the product unchanged (shape, label, colours) and
places it in the chosen scene or motion, plus `{{brand.style}}`; headline, subline, price and logo are
layers, never generated text. "Cut out the product first" adds the catalog's background-removal task
(a model, with its normal price; Ecru has no free local cut-out tool).
