# Image editor

A layer editor for image assets: pixel, adjustment, text, shape and group layers with blend modes,
masks and clipping; selection tools; brushes, fill and gradient; non-destructive adjustments and
filters; undo history; autosaved drafts. It replaces the classic "Adjust" view (its sliders are the
**Basic** adjustment layer now). Code: `src/features/editor/`, Rust: `src-tauri/src/editor.rs`.
Feature overview and later phases (AI actions, local models, video): `docs/editor-pro/README.md`.

## Opening

- Inspector › **Edit image**, the asset menu, or **E** with an image selected (`asset.adjust`).
  Images only; running or failed jobs do not show the action.
- **Drafts.** Every change is autosaved (1.2 s after the last edit) as a draft in app.db. Opening an
  image that has a draft continues it; the Inspector then also shows **Continue editing**, and
  **Edit image** starts fresh. Close asks whether to keep or discard the draft.
- **Reopening a result.** An image the editor saved reopens its document (as a new draft copy, so the
  saved result never changes). An image saved by the classic Adjust (recipe v1) opens as its source
  plus a Basic adjustment layer; a chat design (`local_edit`) opens as its layers. Both keep their own
  formats; the chat's `local_edit` and templates render exactly as before (`localEdit.ts` is
  unchanged apart from exported helpers; `localEdit.test.ts` proves it).
- **Mask mode.** The Composer's mask slot opens the same editor with only the selection tools; **Use
  mask** returns the selection as a black/white PNG (white = repaint) into the slot.

## Workspace

Header (Image and Select menus, undo/redo, zoom, before/after, save), the tool options bar, the tool
column on the left, the stage, and on the right the Layers panel, the Properties of the active layer
and the History. The panel column can be hidden; at 960 × 600 everything still fits.

- **Zoom and pan:** wheel or pinch zooms around the cursor, two-finger scroll pans, Space or the Hand
  tool drags, ⌘= / ⌘− / ⌘0 (fit) / ⌘⌥0 (100 %). The maths is in `tools/view.ts`.
- **Before/after:** hold the eye button or `\` to see the opened image; the split button shows both.
- **Shortcuts:** `src/shortcuts/registry.ts`, group `editor`, listed in the shortcut overview (`?`).
  Photoshop's letters where they do not clash with the app's: V move, M / ⇧M marquee, ⇧L lasso, ⌥L
  polygon lasso, W wand, Q selection brush, C crop, ⇧I eyedropper, B brush, ⇧E eraser, G fill, ⇧G
  gradient, T text, U shape, H hand, Z zoom, ⌥[ / ⌥] brush size, X swap, D default colours, ⌘A / ⌘D /
  ⌘⇧I select all / deselect / invert, ⌘⇧N new layer, ⌘J duplicate, ⌘E merge down, ⌘G / ⌘⇧G group /
  ungroup, Delete (clears the selected pixels when there is a selection), ⌘S save, ⌘Z / ⌘⇧Z undo /
  redo.

## Document

`document.ts` defines `EditorDocument` v1: canvas size, seed, source asset and `layers` bottom to top.
Every layer has `id`, `name`, `visible`, `locked`, `opacity`, `blend` (16 modes, `compositor/blend.ts`),
`transform` (centre, scale, rotation, flips), optional `mask`, `clip` (to the layer below) and
`filters`. Kinds:

| Kind         | Data                                                                                |
| ------------ | ----------------------------------------------------------------------------------- |
| `raster`     | pixel ref + size; optional `look` (a chat overlay's radius, circle, border, shadow) |
| `adjustment` | one adjustment (`adjustments.ts`)                                                   |
| `text`       | a local-edit `TextOp` + the frame its percentages refer to                          |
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
| Text, shape                                                           | add text and shape layers (local-edit drawing); edit them in Properties                                                                                             |
| Rectangle, ellipse, lasso, polygon lasso, selection brush, magic wand | Shift adds, Alt subtracts, Shift+Alt intersects; the options bar sets the default mode                                                                              |
| Object select (⇧W)                                                    | local SAM 2.1: click adds, Alt-click removes, drag a box; the hover shows what a click would pick; Enter or Esc finishes; see "Local models"                        |

Painting tools work on pixel layers and masks only; other layers say "rasterize first". Every tool
respects the selection.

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

## AI actions

The prompt bar floats under the selection and docks to the bottom of the stage without one (hide it
with its arrow, reopen with **AI**). Pick an action, type the prompt, choose the model (one row per
model, providers as radio rows), the number of variants and press **Run**: the price is shown before
the click, and the run goes through the normal job path (preflight, budget, activity entry, spend).
Actions that no configured provider can do say which task they need and offer **Set up a provider**;
actions that need a selection are disabled without one.

A result becomes a **generative layer** above everything, transparent outside the blend mask. The
variants strip shows every variant (click to switch, hold the eye to compare, **Regenerate** for one
more, the bin to discard, **Accept** to close it). The layer's Properties show the action and model,
the prompt to change and **Regenerate** with its price. Select by text turns the segmentation into a
selection (with the current replace / add / subtract / intersect mode), Remove background adds a
copy with a mask, Split into layers adds one layer per result, Extract to layer copies the selected
pixels locally and can fill the hole with Remove. Details and the pipeline:
[editor-pro/README.md](editor-pro/README.md#ai-actions-p2).

## Local models

The editor can select and erase on this computer for free, offline once a model is downloaded
(details: [editor-pro/README.md](editor-pro/README.md#local-models-p3)). Each model downloads on
first use; where one is missing, the editor shows **Download _name_ (size)** in its place.
Settings › Local › Editor models lists them with size and licence, shows the folder and deletes
them.

- **Object select** (tool ⇧W or Select menu): click the object, Alt-click what should not belong,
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

## Tests

- Unit: `document.test.ts`, `legacy.test.ts`, `adjustments.test.ts`, `selection/selection.test.ts`,
  `tools/tools.test.ts`, `editor.test.ts`, `localEdit.test.ts`, `ai/ai.test.ts`, `local/local.test.ts`;
  Rust `editor::tests`, `db::tests`, `local_models::tests`, `local_ai::tests` (the real models run
  with `--include-ignored`, see the feature README).
- Browser: `scripts/smoke-editor-p1.mjs` (Playwright WebKit against `pnpm exec vite`), screenshots in
  `docs/report-editor-pro/p1/`. It also checks all 16 blend modes through the real compositor
  against the TypeScript reference (`compositor/check.ts`, dev builds only).
