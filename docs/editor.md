# Image editor

A layer editor for image assets: pixel, adjustment, text, shape and group layers with blend modes,
masks and clipping; selection tools; brushes, fill and gradient; non-destructive adjustments and
filters; undo history; autosaved drafts. It replaces the classic "Adjust" view (its sliders are the
**Basic** adjustment layer now). Code: `src/features/editor/`, Rust: `src-tauri/src/editor.rs`.
Feature overview and later phases (AI actions, local models, video): `docs/editor-pro/README.md`.

## Opening

- The **Editor** tab in the main navigation (⌘9, `#/editor`, `home/EditorHome.tsx`): **Continue
  editing** lists drafts and saved documents (thumbnail, name, date; Open, Duplicate, Delete), **Open
  image** takes one from the library or this computer (also drop or paste a file on the page; files
  are imported into the library first), **Open a PSD** imports a Photoshop file as layers, and **New
  blank canvas** has size presets or a custom size and a transparent, white or coloured background.
  Closing the workspace returns to the page it was opened from.
- **The editor is a page.** Opening an image from anywhere switches to `#/editor`. Going to another
  page (Settings, Library, …) only hides the workspace: it stays mounted with its undo history and
  GPU state, and the Editor tab shows it again. **E** on the same image returns to it; another image
  saves the open draft first (`flushWorkspace`) and replaces the session. The Composer's mask mode
  shows only on the page that asked for the mask.
- Inspector › **Open in Editor**, the asset menu, or **E** with an image selected (`asset.adjust`).
  Images only; running or failed jobs do not show the action.
- **Drafts.** Every change is autosaved (1.2 s after the last edit) as a draft in app.db, with a small
  thumbnail (`thumb.jpg`) for the Editor page. Opening an image that has a draft continues it; the
  Inspector then also shows **Continue editing**, and **Open in Editor** starts fresh. Close asks
  whether to keep or discard the draft. A blank canvas or an imported PSD has no source asset; its
  saved results have no `edit` thread.
- **Reopening a result.** An image the editor saved reopens its document (as a new draft copy, so the
  saved result never changes). An image saved by the classic Adjust (recipe v1) opens as its source
  plus a Basic adjustment layer; a chat design (`local_edit`) opens as its layers. Both keep their own
  formats; the chat's `local_edit` and templates render exactly as before (`localEdit.ts` is
  unchanged apart from exported helpers; `localEdit.test.ts` proves it).
- **Mask mode.** The Composer's mask slot opens the same editor with only the selection tools; **Use
  mask** returns the selection as a black/white PNG (white = repaint) into the slot.

## Workspace

Header (Edit, Image, Layer, Select and View menus, undo/redo, zoom, before/after, save), the tool options bar, the tool
column on the left, the stage, and on the right the Layers panel, the Properties of the active layer
and the History. The panel column can be hidden; at 960 × 600 everything still fits.

- **Zoom and pan:** wheel or pinch zooms around the cursor, two-finger scroll pans, Space or the Hand
  tool drags, ⌘= / ⌘− / ⌘0 (fit) / ⌘1 (100 %). The maths is in `tools/view.ts`.
- **Hand:** holding Space (or the middle button) shows the hand at once and hides the brush circle;
  releasing it, leaving the window or the page brings the tool back.
- **Alpha:** a badge next to the title explains that the editor is an early version; the Editor page
  has one line about it that can be dismissed (`AlphaNotice.tsx`, setting `editor.ai`).
- **Before/after:** hold the eye button or `\` to see the opened image; the split button shows both.
- **Shortcuts:** see "Keys and menus".
- **View menu:** rulers, guides, grid (8 to 256 px), snapping on or off, clear guides. Drag out of a
  ruler to add a guide; drag a guide (move tool) to move it, back into the ruler or off the canvas
  to remove it. Guides are saved with the document; rulers, grid and snapping are view settings.

## Keys and menus

The keys are Photoshop's defaults wherever Ecru has the function. They live in
`src/shortcuts/registry.ts` and are listed in the overview (`?`) as Tools, Selection, Layers, View and
Painting. One command table (`commands.ts`: label, key, enabled, run) feeds the menu bar, the context
menus (`menus.tsx`) and the keys.

- **Tools:** V move, M marquees, L lassos, W object select / magic wand, Q selection brush (Quick Mask in
  Photoshop), C crop, I eyedropper, J spot removal / Remove brush / healing brush, B brush, S clone stamp,
  E eraser, G gradient / fill, O dodge / burn / sponge, T text, U shape, H hand, Z zoom, ⌘⇧X liquify. A
  letter takes the tool of its group used last, ⇧ + letter the next one. Blur, sharpen and smudge have no
  key, as in Photoshop.
- **Held keys:** ⌘ Move, ⌥ with a painting tool Eyedropper, Space Hand, ⌘Space / ⌥Space zoom in / out.
  Releasing the key or leaving the window brings the tool back.
- **Painting:** `[` `]` size, ⇧ with them hardness, digits opacity (1 = 10 %, 0 = 100 %, two quick digits
  are exact; without a brush: the layer's opacity), ⇧ + digits flow, X and D colours, ⌥⌫ / ⌘⌫ fill with
  foreground / background, ⇧⌫ the Fill dialog. Ctrl+⌥-drag (Windows: Alt + right drag) resizes the brush.
- **German keyboard:** brackets work however they are typed (⌥5 / ⌥6, AltGr+8 / 9); Ö and # change the
  size, ⇧Ö and ⇧# the hardness, ⌘Ö and ⌘# the layer order. Guides (⌘; on US keys) are in the View menu.
- **Adjustments:** ⌘L, ⌘M, ⌘U, ⌘B, ⌘I and ⌘⇧U add an adjustment layer instead of changing the pixels; a
  selection becomes its mask. On a mask ⌘I inverts the mask.
- **Tab** hides the panels while the canvas has the focus; ⇧Tab moves the focus to the toolbar.
- **Right click** (Ctrl-click on macOS) opens a menu for what is under it: selection, canvas, layer, text,
  crop, a row or empty area of the Layers panel, a mask thumbnail. Brushes open a small popup with size,
  hardness and opacity. What cannot run now is greyed out. A right click never paints or deselects.
- **⌘C / ⌘X / ⌘V** copy pixels of the active layer (⌘⇧C of the whole picture) as an image other apps can
  read; an image from another app pastes as a layer.

## Document

`document.ts` defines `EditorDocument` v2 (v1 documents open unchanged): canvas size, seed, source
asset (none for a blank canvas or PSD), optional `guides` and `layers` bottom to top. Every layer has
`id`, `name`, `visible`, `locked`, `opacity`, `blend` (16 modes, `compositor/blend.ts`), `transform`
(centre, scale, rotation, flips, optional `quad` for distort / perspective), optional `mask` (with
`linked`), `clip` (to the layer below), `filters`, optional `effects` and optional `liquify` (a
displacement field file). Kinds:

| Kind         | Data                                                                                |
| ------------ | ----------------------------------------------------------------------------------- |
| `raster`     | pixel ref + size; optional `look` (a chat overlay's radius, circle, border, shadow) |
| `adjustment` | one adjustment (`adjustments.ts`)                                                   |
| `text`       | a `TextOp`, the frame its percentages refer to, and `block`, the text's own box     |
| `shape`      | a local-edit `ShapeOp` + frame                                                      |
| `group`      | children                                                                            |
| `generative` | generation settings, variants, pixel ref (written by the AI actions from P2)        |

Pixels never sit in the JSON: a ref is `{asset}` (a library asset, e.g. the source) or `{file}` (a
PNG in the document's folder). `parseDocument` clamps values, fills defaults, drops unknown keys and
bad layers, and renews duplicate ids. Masks live in canvas space (they stay put when the layer
moves, like an unlinked Photoshop mask); white reveals; `feather`, `density`, `invert`, `enabled`.

**Storage.** `editor_documents` in app.db (`id`, `source_asset_id`, `saved_asset_id`, `data`,
`updated_at`; draft = no saved asset) and the files in `<app data>/editor/<doc id>/`
(`editor_doc_*`, `editor_blob_put` / `editor_blob_get` in `editor.rs`; file bytes travel as the raw
IPC body). Documents are device data and are not part of the data export. The browser preview keeps
both in memory (`storage.ts`).

## Compositor

`compositor/compositor.ts` (WebGL2) with the shaders in `compositor/shaders.ts`; decisions D2 and D5.

- Every raster, text and shape layer is an RGBA8 texture with mipmaps; masks are R8; LUTs RGB16F 3D
  textures. Text and shape layers are drawn by the local-edit code on a 2D canvas (fonts as there)
  and uploaded when they change.
- Per frame, the layer tree is walked into view-size RGBA16F buffers (premultiplied, display space):
  **content pass** (the layer's texture through its transform) → **filter passes** → **blend pass**
  (mode, opacity, mask, clip). An adjustment layer is one **adjustment pass** on the composite below,
  mixed in by its opacity, mask and clip. Groups composite their children into their own buffer and
  then blend like a layer. The screen pass adds the checkerboard, the pasteboard, before/after and a
  dither.
- **Preview = export.** The preview composites at view resolution; export (`exportCanvas`) runs the
  same passes at scale 1 in 2048² tiles that overlap by the widest filter reach, read back as 8-bit
  and stitched. Merge down, flatten, rasterize, apply mask and the wand's "all layers" sample use the
  same export.
- `WORK_MAX` (8192) still limits a loaded image; texture bytes are counted and a note appears above
  the 1.5 GB budget.

## Adjustments and filters

Adjustment layers (one adjustment each): **Basic** (the classic sliders, presets and their shader
maths: exposure, white balance in linear light, tone, vibrance, saturation, sharpness, vignette,
grain), **Curves** (RGB and per channel; monotone spline, `curveTable`), **Levels**, **HSL** (eight
hue ranges), **Colour balance** (shadows/midtones/highlights, preserve luminosity), **Black and white**
(six-colour mix), **LUT** (`.cube` import, stored as a document file, 3D texture, intensity),
**Invert**, **Posterize**, **Threshold**.

Where to find them: the **Adjust** section in the right panel shows the Basic sliders without a click.
They edit the topmost top-level Basic adjustment layer without a mask (`quickAdjustLayer` in
`actions.ts`) and create it at the top of the stack on the first move; the active layer stays active.
The section hides while that layer is selected (its properties show the same sliders). Every type can
also be added from **Image › Adjustments** and from the layers panel's **+** menu (above the active
layer). Arrow keys on a focused slider change the slider, not the layer position.

Filters are entries on a layer, applied to its pixels before blending, editable and switchable:
Gaussian blur, sharpen (unsharp mask), noise, pixelate, vignette, grain.

## Tools

| Tool                                                                  | Notes                                                                                                                                                               |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Move and transform                                                    | drag to move with snapping to the canvas and other layers; corners scale (Shift: free), the dot rotates (Shift: 15°); arrows nudge; flips and numbers in Properties |
| Crop                                                                  | the box may reach beyond the image: the canvas grows (transparent); aspect presets; Enter applies                                                                   |
| Brush, eraser                                                         | size, hardness, opacity, flow, smoothing, pen pressure; on pixels or on the mask (grey of the colour)                                                               |
| Fill, gradient                                                        | bucket with tolerance and contiguous; linear or radial gradient, to the background colour or transparent                                                            |
| Eyedropper                                                            | samples the composite; Alt picks the background colour                                                                                                              |
| Text                                                                  | click for a line, drag for a box, click a text to edit it; see "Text"                                                                                               |
| Shape                                                                 | adds a shape layer (local-edit drawing); edit it in Properties                                                                                                      |
| Rectangle, ellipse, lasso, polygon lasso, selection brush, magic wand | Shift adds, Alt subtracts, Shift+Alt intersects; the options bar sets the default mode                                                                              |
| Object select (W)                                                     | local SAM 2.1: click adds, Alt-click removes, drag a box; the hover shows what a click would pick; Enter or Esc finishes; see "Local models"                        |
| Clone stamp (S), healing brush (J)                                    | Alt-click sets the source; Aligned keeps the offset across strokes; healing blends the patch into its surroundings when you let go                                  |
| Spot removal                                                          | paint over a spot; it is removed on this computer (the local Remove model) as a "Spot removal" layer                                                                |
| Remove brush (J)                                                      | paint over something; it goes when you let go. Uses the Remove model of the AI bar; a paid one asks once per session, again if it costs more                        |
| Dodge, burn, sponge (O)                                               | exposure and tonal range (shadows, midtones, highlights); sponge saturates or desaturates                                                                           |
| Blur, sharpen, smudge                                                 | strength per dab; smudge drags colour along the stroke                                                                                                              |
| Liquify (⌘⇧X)                                                         | push, bloat, pucker, reconstruct on pixel, text and shape layers; non-destructive (a displacement field), Remove liquify in the options bar                         |
| Move: distort, perspective                                            | the options bar switches the corner handles from Scale to Distort or Perspective; Remove distortion resets; align and distribute buttons for the picked layers      |

### Text

Click = point text, drag = text box, click on a text (or a double click with the Move tool) = edit it.
Typing happens on the layer itself, at its place, zoom, rotation and distortion. Esc, ⌘↵, a click
outside or another tool finish; the whole session is one undo step, ⌘Z while typing steps through the
text. An empty text leaves nothing; an old text that was emptied is deleted.

- **Style:** the options bar (font with search and preview, weight, style, size in px, colour,
  alignment, reset) and Properties (Character, Paragraph, Appearance) change the selected characters,
  or the whole text without a selection, or the next text when none is active. The last style of a
  whole text is remembered (setting `editor.ai`); a new text takes the foreground colour.
- **Keys while typing:** ⌘B / ⌘I / ⌘U, ⌘⇧< / ⌘⇧> size, ⌥← / ⌥→ spacing (kerning at the caret), ⌘⇧L /
  ⌘⇧C / ⌘⇧R alignment. The editor's single keys are letters.
- **Move tool:** the box hugs the text. A corner sets the font size (Shift: width too), so letters stay
  sharp; the side handles of a text box resize the box and the text flows anew.
- **Outline** is drawn around the letters with its own width; the **shadow** is the layer effect "Drop
  shadow". Warping uses Distort / Perspective.
- **Code:** `text/style.ts` (style runs), `text/layout.ts` (one layout for picture, caret and box),
  `text/layer.ts` (placement, handles), `text/session.ts`, `text/TextInput.tsx`, `text/TextPanel.tsx`.
  A text of an earlier build, a template or a plain chat op is drawn by the local-edit code until it
  is edited; then it becomes editor text at the same place. Decision D12.

Tools that share a toolbar slot (clone / heal / spot, dodge / burn / sponge, blur / sharpen / smudge)
switch in the options bar; the slot shows the one used last. Painting tools work on pixel layers and
masks only; other layers say "rasterize first", and so do distorted or liquified layers. Every tool
respects the selection.

**Layer effects** (Properties › Effects): drop shadow (angle, distance, size, spread), outer glow,
stroke (outside) and colour overlay, each with colour and opacity, switchable and editable at any
time. **Masks** move with their layer unless Properties › Mask › Moves with layer is off.

**Presets:** adjustment layers have **My presets** (save the current settings, apply with a click);
the prompt bar's bookmark menu saves and applies AI presets (action, prompt, variants, strength; the
model only as a preference).

**Brush performance (P9, D11).** A stroke works on 512 px tiles that are created when first touched
(`tools/tiles.ts`). Pointer events only add dabs; once per frame the stage composes the changed
rectangles, uploads them and updates that part of the mipmaps (`Compositor.uploadRects`). Nothing in
React renders during a stroke. Autosave waits for the end of a stroke and encodes PNGs in a worker
(`encode.worker.ts`). Measure with `scripts/perf-editor-brush.mjs`.

## Selection

One coverage buffer at canvas size (255 = selected), `selection/selection.ts`: rectangle, ellipse,
polygon fill, magic wand (tolerance, contiguous, all layers), colour range, combine modes, grow and
shrink (Euclidean distance transform), feather (three box blurs ≈ Gaussian), smooth, invert, load
from a mask or a layer's alpha, save as a layer mask. Shown as marching ants or a tinted overlay
(Select menu).

## History

`store.ts`: every edit pushes a document snapshot (structural sharing); strokes and fills add
before/after pixel patches of the touched rectangle; selections are part of a step. Slider drags fold
into one step. Steps are dropped oldest first beyond 200 or 512 MB. The History panel jumps to any
step.

## Saving

**Save as new image** renders the document at full size and stores it as a new asset with an `edit`
thread to the source, in the source's format family (PNG for lossless sources, JPEG otherwise); the
arrow next to it saves as PNG, JPEG or WebP (WebKit cannot encode WebP: the core re-encodes the PNG
losslessly, `editor::to_webp`). The asset's setting `editor.recipe.<id>` holds
`{"v":2,"kind":"document","doc":"<id>"}`, and the document row records the saved asset. Saving never
changes the source.

**Export…** (Image menu, the save arrow, ⌘⌥⇧W): PNG, JPEG (quality), WebP or PSD; the whole image,
the selection's bounds or the active layer; 5 to 200 %; transparency on or off. **Save to library**
makes a new image like Save (the document is kept); **Save to Downloads** writes the file into the
Downloads folder. PSD keeps layers, groups, masks, blend modes, clipping, opacity, the four effects
and the adjustment layers invert, posterize, threshold, levels and curves; text and shapes become
pixels, distortion, liquify and filters are applied to the pixels, and other adjustment layers are
left out (the export says what it dropped).

**Batch apply adjustments…** (Image menu): the document's top-level adjustment layers (LUTs too) on
other images; each result is a new image that reopens as layers. Masks of the adjustment layers are
not carried over.

## AI actions

The bar takes about three quarters of the stage (600 to 820 px, never more than fits). Its model list
is 760 px wide and uses the height of the window; why a model is listed stands once in the group's
heading when all its models share the reason, else in a column.

The prompt bar floats under the selection and docks to the bottom of the stage without one (hide it
with its arrow, reopen with **AI**). Pick an action, type the prompt, choose the model, the number of
variants and press **Run**: the price is shown before the click, and the run goes through the normal
job path (preflight, budget, activity entry, spend). Actions that no configured provider can do say
which task they need and offer **Set up a provider**; actions that need a selection are disabled
without one. A line under the bar says what will change.

**The selection is always respected.** With a selection, every action changes only the selected
area: the model gets the selection with some surroundings (a dashed rectangle on the stage, "The
model sees this area", marks what is sent), and the result is composited through a feathered blend
mask that never reaches past the area the model was asked to repaint. Pixels outside it stay
byte-identical, whatever the model returns. Without a selection an action works on the whole image
(Edit image and Upscale can also take the active layer alone). There is no way to run an edit on the
whole image while a selection exists: deselect first (**⌘D**).

The action list is grouped: **Generate and remove**, **Edit with words**, **Enhance**, **Select and cut
out**. "Which model for what?" (the question mark in the bar, or on the Editor page) lists every function
with one sentence, its model, the reason, the price and whether it is ready.

| Action                                                       | Prompt                                                                 | Models                                                                                                   |
| ------------------------------------------------------------ | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **Generative fill**                                          | Optional: a command or a description; empty continues the surroundings | Best instruction models by edit Elo, then inpaint models                                                 |
| **Remove**                                                   | None                                                                   | Local Remove (MI-GAN, LaMa), erasers, then instruction models with a fixed command; never inpaint models |
| **Generative expand**, **Replace background**, Relight       | Optional / description                                                 | The action's own models first, then the best instruction models                                          |
| **Edit selection** / **Edit image**                          | A command: "Make the jacket red"                                       | Instruction models only                                                                                  |
| **Harmonize**                                                | None                                                                   | Instruction models; the active layer gets a matched copy above it                                        |
| Upscale, Improve detail, Restore face, the selection actions | As before                                                              | The action's own models (and local ones)                                                                 |

**Auto.** The model field starts with "Auto · _model_": the best recommended model among your providers and
downloaded models, with the reason. A model picked by hand stays for that action until you choose Auto
again. The list starts with up to three picks: **Best quality** (highest Arena edit Elo), **Best value**
(the cheapest model at most 100 Elo points below it that costs at most 60 % of its price; left out when
there is none) and **Free, on this computer**.

**Prompt help.** The example in the prompt field fits the model: a command for instruction models, a
description for inpaint models. A command typed for a model that needs a description shows a warning
with a button to a fitting model.

**Generate similar** in the variants strip makes one more variant like the one shown, with the layer's own
model if it takes commands, else with Auto's; its price is on the button.

**Edit styles**, derived from data, never from a hand-kept list of offers
(`ai/actions.ts › editStyle`):

- **instruct**: follows commands. The model is on the Arena image edit board
  (`config/rankings/arena.json`, matched by `catalog/intel.ts`) or its family carries the curated tag
  `instruct-edit` in `config/model-capabilities.yaml`.
- **inpaint**: has a mask field and is not instruct, or carries the curated tag `inpaint` (fill /
  inpaint endpoints of any family, e.g. FLUX.1 Fill, NanoGPT's Flux LoRA Inpainting, the ComfyUI
  inpaint templates). Needs a description of the new content.
- **img2img**: any other edit model (repaints the crop from a description, no mask). Listed only for
  Fill, behind the switch.

**Recommended models.** After the picks comes the rest of the **Recommended** group: for Edit, Fill and
Harmonize the six best models by Arena edit Elo (then price; Edit fills a short list up to three with
unranked instruction models), for Fill also three inpaint models; for Remove, installed local models,
erasers, the three best instruction models and local models still to download. **Show all compatible
models** (off by default, remembered in `editor.ai`) shows the rest; a model that cannot do the action
is never listed. The chat's editor steps use the same lists and the same Auto model.

A result becomes a **generative layer** above everything, transparent outside the blend mask. The
variants strip shows every variant (click to switch, hold the eye to compare, **Regenerate** for one
more, the bin to discard, **Accept** to close it). The layer's Properties show the action and model,
the prompt to change and **Regenerate** with its price. Select by text turns the segmentation into a
selection (with the current replace / add / subtract / intersect mode), Remove background adds a
copy with a mask, Split into layers adds one layer per result, Extract to layer copies the selected
pixels locally and can fill the hole with Remove. Provider refusals and empty results show the
provider's message as it came. Details and the pipeline:
[editor-pro/README.md](editor-pro/README.md#ai-actions-p2).

## Local models

The editor can select and erase on this computer for free, offline once a model is downloaded
(details: [editor-pro/README.md](editor-pro/README.md#local-models-p3)). Each model downloads on
first use; where one is missing, the editor shows **Download _name_ (size)** in its place.
Settings › Local › Editor models lists them with size and licence, shows the folder and deletes
them.

- **Object select** (tool W or Select menu): click the object, Alt-click what should not belong,
  or drag a box around it. The first use analyses the image (about half a second), later clicks
  answer at once. The options bar's mode (new / add / subtract / intersect) applies to the result.
- **Select subject / background** and **Select person parts** (face, hair, skin, clothes,
  background) are prompt-bar actions (also under Select › Subject… and Person parts…). Local models
  are marked _Local_ and cost nothing; cloud background removers work too.
- **Remove** and **Remove background** offer MI-GAN / LaMa and BiRefNet lite / MODNet next to the
  provider models.
- **Select › Depth range…** selects by distance (nearest / farthest / softness) or adds the range
  as a mask to the active layer.
- **Select › Refine edge…** smooths, feathers or moves the selection's edge and can put the result
  into a new layer with a mask, with the edge colours decontaminated.

## Chat and MCP

The chat edits images in the editor with an `editor` plan step: selections (box, subject,
background, person part, depth; by text through a provider), AI actions, text (also text boxes,
outline width and words in another style), shapes, adjustment layers and layer changes. The result is a new image whose layers open in the Editor; a follow-up on
that image changes its layers. Paid ops show model, provider and price on the plan card and run only
after Run. `get_document` and `preview_document` let the chat read a document and try free ops; MCP
clients get the same through `edit_document`.

## Tests

- Unit: `document.test.ts`, `legacy.test.ts`, `adjustments.test.ts`, `selection/selection.test.ts`,
  `tools/tools.test.ts`, `editor.test.ts`, `localEdit.test.ts`, `ai/ai.test.ts`, `local/local.test.ts`,
  `p4.test.ts` (perspective, liquify, retouch, layout, document v2, presets, export, batch),
  `p8.test.ts` (edit styles on the catalog snapshots, models and recommendation per action,
  defaults, prompts, pixels outside the blend mask per action × mask mode);
  Rust `editor::tests`, `db::tests`, `local_models::tests`, `local_ai::tests` (the real models run
  with `--include-ignored`, see the feature README).
- Browser: `scripts/smoke-editor-p1.mjs` … `smoke-editor-p4.mjs` (Playwright WebKit against
  `pnpm exec vite`), screenshots in `docs/report-editor-pro/p1/` … `p4/`. It also checks all 16 blend modes through the real compositor
  against the TypeScript reference (`compositor/check.ts`, dev builds only).
  `scripts/smoke-editor-p8.mjs` runs every prompt action × mask mode through the real compositor
  with a stand-in that changes every pixel and checks that nothing outside the blend mask changed
  (`ai/preserve.ts`, dev builds only).
  `scripts/smoke-editor-p9.mjs` compares painted strokes with the plain algorithm
  (`tools/paintCheck.ts`, dev builds only) and checks undo, autosave, the hand cursor, the AI bar and
  model list at five window sizes and the alpha notice. Unit: `p9.test.ts`.
  `scripts/smoke-editor-p11.mjs` checks keys, held keys, context menus, runs every command on a real
  document, and Auto, picks, Harmonize, Generate similar and the Remove brush. Unit: `keymap.test.ts`
  (US and German keys on macOS and Windows), `commands.test.ts`, `p11.test.ts`.
