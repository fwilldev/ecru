# Editor Pro

The advanced image and video editor that grows out of `src/features/editor/` and replaces today's
"Adjust" (shortcut **E**). One editor, one renderer, one selection model: layers with blend modes and
masks, selection tools, non-destructive adjustments and filters, AI actions on a selection (fill,
remove, expand, replace background, …) through any provider that can do them, local models for click
selection and erase, and later a clip editor ("Sequence") for video.

This document grows per phase. Decisions with their numbers are in [decisions.md](decisions.md),
the state of each phase in [PROGRESS.md](PROGRESS.md), phase reports in
`docs/phase-reports/editor-pro-p*.md`.

## Architecture in short

- **Document** (`EditorDocument` v1, `document.ts`): canvas, layers bottom to top
  (`raster`, `adjustment`, `text`, `shape`, `group`, `generative`), each with opacity, blend mode,
  transform, optional mask and clip-to-below. Stored in `app.db`; pixel data lives in library assets
  or app-data files referenced by id. Recipe v1 and local-edit op lists load as documents.
- **Compositor** (`src/features/editor/compositor/`): WebGL2. Each layer is a texture; layer passes
  blend through RGBA16F ping-pong framebuffers. The preview composites at view resolution, the export
  in 2048² tiles with the same passes (decisions D2).
- **Blend modes** (`compositor/blend.ts`): the 16 modes of W3C Compositing and Blending Level 1
  (normal, multiply, screen, overlay, soft light, hard light, darken, lighten, color dodge, color
  burn, difference, exclusion, hue, saturation, color, luminosity), blended in display space. The
  TypeScript functions are the reference; the GLSL string `BLEND_GLSL` implements the same maths and
  is checked against it on the GPU by `compositor/check.ts` (smoke test).
- **Selection**: one 8-bit coverage buffer at document resolution, 255 = selected.
- **AI actions** (`src/features/editor/ai/`, from P2): region around the selection, image and mask
  crops, a per-endpoint mask adapter, the normal job path, the result blended back through a feathered
  mask, variants, accepted variant = generative layer.
- **Local inference** (from P3): ONNX models run in the Rust core through `ort` on the CPU
  (decisions D1), downloaded on first use.
- **Video** (P5, P6): a Sequence document previewed by the same compositor, exported by ffmpeg
  (decisions D3).

## Mask adapters

`src/features/editor/ai/mask.ts` turns a coverage buffer into what an endpoint's `MaskSpec`
(`src/catalog/types.ts › MediaSlots.mask`) asks for, and back:

| `format`         | `polarity`              | Result                                         | Example                          |
| ---------------- | ----------------------- | ---------------------------------------------- | -------------------------------- |
| `bw` (default)   | `white_edits` (default) | opaque grey image, white = change              | BFL fill, fal flux fill, Recraft |
| `bw`             | `black_edits`           | opaque grey image, black = change              | Ideogram inpaint                 |
| `alpha`          | `black_edits`           | mask image, transparent = change               | OpenAI image edits               |
| `alpha_in_image` | `black_edits`           | the input image with the area made transparent | BFL alternative                  |

`decodeMask` reads a provider's mask (e.g. a segmentation result) back into coverage. Examples are
from the research notes; the wired endpoints are listed in the P2 report.

## Catalog capabilities

`Task` has the editor's capabilities: `erase`, `outpaint`, `segment`, `relight`, `bg_replace`,
`face_restore`, `interpolate`, `layer_decompose`, and for video `v_erase`, `v_segment`,
`v_bg_remove`. Inpaint stays `edit` + `media.mask`; prompt video edits stay `v2v`.
`media.mask_video` describes a mask video, `expand` (`ExpandSpec`) how an outpaint endpoint takes the
new canvas: pixels per side, canvas size + position, aspect ratio, ratio per side, or target size.

Packages declare them in the schema (`x-ecru: { polarity, format }` on the mask property,
`x-ecru: { expand }` on the schema root) or in an override (`media.mask`, `expand`); task labels such
as `inpainting`, `object-removal`, `outpainting`, `image-segmentation`, `relighting`,
`replace-background`, `face-restoration` and `layer-decomposition` map onto the tasks
(`docs/adding-a-provider.md`, "Editor capabilities"). `erase`, `outpaint` and `segment` need the
editor and stay off the Tools page.

## AI actions (P2)

`src/features/editor/ai/`: `actions.ts` (which models run an action, why one is unavailable, the job
input), `region.ts` (region, size snapping, the three masks, blending), `run.ts` (the runner),
`mask.ts` (adapters), `PromptBar.tsx` (prompt bar, variants strip, generative layer panel),
`state.ts` (phase and strip), `mock.ts` + `samples.ts` (browser preview only).

| Action              | Catalog task (own models) | Edit models stand in | Result                              |
| ------------------- | ------------------------- | -------------------- | ----------------------------------- |
| Fill                | `edit` with a mask        | yes                  | generative layer                    |
| Remove              | `erase`                   | yes (auto prompt)    | generative layer                    |
| Expand              | `outpaint` (`expand`)     | yes (mask on border) | canvas grows, generative layer      |
| Replace background  | `bg_replace`              | yes (inverted mask)  | generative layer                    |
| Remove background   | `bg_remove`               | no                   | copy with a mask from the cut-out   |
| Relight             | `relight`                 | yes                  | generative layer                    |
| Improve detail      | refiners (`refinerOf`)    | no                   | generative layer, strength 15–45 %  |
| Restore face        | `face_restore`            | no                   | generative layer                    |
| Upscale             | `upscale`                 | no                   | generative layer at the higher res. |
| Edit by instruction | `edit`                    | –                    | generative layer (whole canvas)     |
| Select by text      | `segment`                 | no                   | selection (replace/add/…)           |
| Extract to layer    | local, free               | –                    | raster layer (+ optional Remove)    |
| Split into layers   | `layer_decompose`         | no                   | one raster layer per result         |

Pipeline per run: selection bounds grown by half their longer side (at least 512 px where the canvas
allows) → crop size snapped to 16 px multiples, 512…2048 px sides, ≤ 2.1 MP → composite rendered,
cropped and resized → the grown mask (2 % of the region, ≥ 4 px) encoded for the endpoint's
`MaskSpec`, or kept by Ecru when the model has no mask field → crop and mask imported as library
assets and sent through `live.run` (preflight, budget, activity log with source `editor`, spend) →
results resized back and composited through the blend mask (half the growth, feathered by the other
half) → a generative layer at the region whose `gen` keeps action, prompt, model, region, the mask
file, every variant and the job ids. Regenerate re-renders the layers below from the document, never
from the flattened file.

## Local models (P3)

Free, offline selection and erase on this computer (decisions D7). Rust: `local_models.rs` (list
from `config/local-models.json`, download into `<app data>/models/<id>/` with progress events
`local-model-progress` and a SHA-256 check, delete) and `local_ai.rs` (`ort` sessions, one lock;
commands `local_matte`, `local_parts`, `local_depth`, `local_sam_embed` / `local_sam_has` /
`local_sam_decode`, `local_inpaint`; raw RGBA in, one byte per pixel out; a missing model answers
`model_missing:<id>`). Frontend: `src/features/editor/local/` (`models.ts` store and bindings,
`infer.ts` bindings and input sizes, `catalog.ts` picker offers, `refine.ts` depth range / refine
edge / decontaminate, `mock.ts` preview stand-ins, `ModelDownload.tsx` download button and Settings
section, `SelectDialogs.tsx`, `ObjectOptions.tsx`) and `tools/objectSelect.ts`.

| Feature                                             | Where                              | Model (default first)        |
| --------------------------------------------------- | ---------------------------------- | ---------------------------- |
| Object select (click, ⌥, box)                       | tool ⇧W, Select › Object select    | SAM 2.1 tiny                 |
| Select subject / background                         | prompt bar, Select › Subject…      | BiRefNet lite, MODNet, cloud |
| Remove background (local)                           | prompt bar                         | BiRefNet lite, MODNet, cloud |
| Face, hair, skin, clothes, bg                       | prompt bar, Select › Person parts… | MediaPipe selfie multiclass  |
| Depth range, depth as layer mask                    | Select › Depth range…              | Depth Anything V2 Small      |
| Remove (crop-and-stitch)                            | prompt bar                         | MI-GAN, LaMa, cloud          |
| Refine edge (smooth, feather, shift, decontaminate) | Select › Refine edge…              | – (pure TypeScript)          |
| Model manager                                       | Settings › Local › Editor models   | all of the above             |

## Classic tools, second round (P4)

Decisions D8. Everything runs in the WebView and the compositor; no new model, no new provider.

| Feature                                    | Where                               | Code                                                        |
| ------------------------------------------ | ----------------------------------- | ----------------------------------------------------------- |
| Editor page (main navigation)              | tab Editor, ⌘9                      | `home/EditorHome.tsx`, `Editor.tsx` (`openDraft`, …)        |
| Blank canvas, documents without a source   | Editor page                         | `Workspace.tsx › blankDocument`, `editor.rs › check`        |
| Clone stamp, healing brush                 | tools S, J                          | `tools/retouchStroke.ts`, `tools/retouch.ts › heal`         |
| Spot removal (local Remove)                | tool slot with clone / heal         | `tools/retouchTools.ts › spotRemove`                        |
| Dodge, burn, sponge, blur, sharpen, smudge | tools ⇧O, ⇧R                        | `tools/retouch.ts › applyDab`                               |
| Layer effects                              | Properties › Effects                | `panels/Effects.tsx`, `compositor.ts › effects`, `EFFECT`   |
| Distort, perspective                       | move tool options                   | `compositor/perspective.ts`, `CONTENT` shader               |
| Liquify                                    | tool ⌘⇧X                            | `tools/liquify.ts`, `pixels.ts` (fields), `CONTENT`         |
| Rulers, guides, grid, snapping             | View menu                           | `tools/guides.ts`, `tools/layout.ts`                        |
| Align, distribute                          | move tool options                   | `tools/layout.ts`, `actions.ts › alignPicked`               |
| Linked masks                               | Properties › Mask                   | `Stage.tsx` (move), `actions.ts › shiftLayer`               |
| PSD import / export                        | Editor page, Export                 | `psd.ts` (ag-psd)                                           |
| Export dialog                              | Image › Export…                     | `panels/ExportDialog.tsx`, `editor.rs › editor_export_file` |
| Batch adjustments                          | Image › Batch apply adjustments…    | `panels/BatchDialog.tsx`                                    |
| User presets (adjustments, AI actions)     | Properties › My presets, prompt bar | `userPresets.ts`, `panels/Presets.tsx`                      |

## Chat, MCP and follow-ups (P7)

- **Chat:** plan step `editor` (`source`, `ops`), validated in `src-tauri/src/editor_step.rs`, run in
  the window by `src/features/editor/chat.ts` (`editorStep`, `editorQuote`, `editorGet`,
  `editorPreview`; bridge ops `editor_step`, `editor_quote`, `editor_get`, `editor_preview` in
  `src/features/mcp/bridge.ts`). Tools from the shared registry (`mcp_tools.rs`): `get_document`,
  `preview_document` (chat + MCP), `edit_document` (MCP). Plan card body: `chat/EditorStep.tsx`.
  The LLM's instructions: `chat_prompt.md` › "Editing in the editor" and `editor_step::OPS_DOC`.
- **Editor inputs** (`EDITOR_INPUT_TAG` in `src/data/assets.ts`) are hidden from the library grid
  and the Studio.
- **Prompt bar:** `ai/LoraPick.tsx`, `ai/actions.ts › sizeRule`, `RunSpec.target` (layer scope),
  `RunSpec.loras`, `run.ts › priceInput` (estimate and provider quote), `cancelLocalRun`.
- **Object select** honours the wand's "All layers" switch (`actions.ts › sampleLayers`).
- **Snapping** for crop, marquee and handles: `Stage.tsx › snapPoint`.
- **Providers and ComfyUI:** Recraft, DeepInfra Bria, Runware, Kie, Segmind editor tools; seven
  ComfyUI templates with core nodes (`docs/providers/comfyui-local.md`, "Editor templates").
- Decisions D9. Smoke: `scripts/smoke-editor-p7.mjs` → `docs/report-editor-pro/p7/` (dev hooks
  `ecruEditor.chat()`, `ecruEditor.hideSampleTask()`).

## Guided AI edits (P8)

The owner's dev.13 test (2026-12-21): a lasso around plants, "Edit by instruction", "Remove these
plants", NanoGPT's Flux LoRA Inpainting: a whole new image. Two causes: Edit by instruction ignored
the selection (`selection: "none"`), and its model list offered an inpaint model (optional mask),
which got no mask and repainted everything from a "description" that was a command.

- **Selection always respected:** `instruct` uses the selection ("Edit selection"; "Edit image"
  without one). `run.ts › regionFor` gives the region every selection-using action sends; the blend
  mask (`region.ts › deriveMasks`) is cut at the model mask, so the feather's tail never reaches past
  the area the model was asked to repaint. The compositor's `CONTENT` shader takes its mip level from
  derivatives computed before its early returns (`textureGrad`); before, the 2 × 2 pixel quads on a
  layer's edge sampled a coarse mip level and a layer transparent at its border still tinted up to
  two pixels of the image under its edge (up to 19/255 in the smoke).
- **Edit styles and recommendation:** `ai/guide.ts` (`choicesFor`, `modelsFor`, `defaultChoice`,
  `effectKey`, `unavailable`), `ai/actions.ts › editStyle`, `standInPrompt` (descriptions → commands
  for instruction models, by mask mode); curated tags `instruct-edit` and `inpaint` in
  `config/model-capabilities.yaml` (rules may match the model id with `id:`); preferences
  `ai/prefs.ts` (app setting `editor.ai`: `showAll`, `last` per action). Picker: `ModelSelect`'s
  `pinned` (Recommended), `badge` (reason chip) and the new `header` (the switch).
- **Proof:** `p8.test.ts` (unit, CPU composite per action × mask mode) and `ai/preserve.ts` run by
  `scripts/smoke-editor-p8.mjs` through the real WebGL compositor (stand-in results that change every
  pixel; byte comparison of full-size exports).

## State per phase

- **P1 (done):** the layer editor itself, see [docs/editor.md](../editor.md) (document format,
  compositor, tools, selection, history, storage, shortcuts). Main files: `document.ts`, `legacy.ts`,
  `adjustments.ts`, `compositor/` (`compositor.ts`, `shaders.ts`, `transform.ts`, `blend.ts`),
  `selection/selection.ts`, `tools/` (`paint.ts`, `view.ts`), `pixels.ts`, `storage.ts`, `store.ts`,
  `actions.ts`, `Stage.tsx`, `Workspace.tsx`, `panels/`, `Editor.tsx` (entry points). Rust:
  `editor.rs` (document and file commands, WebP), `db.rs` (`editor_documents`).

- **P2 (done; its chat steps and ComfyUI templates followed in P7):** AI actions on the image, see above
  and `docs/phase-reports/editor-pro-p2.md`.

- **P3 (done):** local smart selection and erase, see "Local models (P3)" and
  `docs/phase-reports/editor-pro-p3.md`.

- **P4 (done):** classic tools, second round, see above and `docs/phase-reports/editor-pro-p4.md`.
  Document format v2.

- **P7 (done):** chat and MCP drive the editor, remaining providers, ComfyUI templates, prompt-bar
  options, see above and `docs/phase-reports/editor-pro-p7.md`. Document format still v2.

- **P8 (done):** AI edits change only the selection, edit styles, recommended models and the filter
  switch, see above and `docs/phase-reports/editor-pro-p8.md`. Document format still v2.

- **P9 (done):** brush strokes on tiles, hand cursor, wider model selector, alpha notice, see
  `docs/editor.md` "Brush performance" and `docs/phase-reports/editor-pro-p9.md`.

## Tools for re-measuring

- `docs/editor-pro/spikes/ort-bench/`: standalone Cargo project (not part of the app) timing SAM 2.1
  tiny and MI-GAN through `ort`, CPU vs CoreML. Models are not in the repo; the paths in `main.rs`
  point at a scratch directory.
- `scripts/smoke-editor-p4.mjs`: the Editor page and the P4 tools (incl. a PSD export → import
  round trip through the dev hook `ecruEditor.psd()`), screenshots in `docs/report-editor-pro/p4/`.
- `scripts/smoke-editor-p1.mjs`: the editor's main flows in Playwright WebKit, including all 16 blend
  modes through the real compositor vs the TypeScript reference. Start `pnpm exec vite --port 5651`,
  then `node scripts/smoke-editor-p1.mjs http://localhost:5651 docs/report-editor-pro/p1`. The P0
  compositor spike page was removed in P1 (its numbers stay in decisions D2).
- `src-tauri/src/local_ai.rs › tests::real_models` and `tests::bench` (`#[ignore]`): every local
  model on a synthetic image, with latencies. Download the files of `config/local-models.json` into
  `<dir>/<model id>/`, then `ECRU_TEST_MODELS=<dir> cargo test --release --lib local_ai:: --
--include-ignored --nocapture` (`bench` reads `ECRU_BENCH=sam:<file>,migan:<file>,…` relative to
  the directory).
- `scripts/smoke-editor-p3.mjs`: object select, select subject / parts, depth range, refine edge,
  local Remove and the Settings section against the preview's stand-ins (`pnpm exec vite --port
5653`, then `node scripts/smoke-editor-p3.mjs http://localhost:5653 docs/report-editor-pro/p3`).
- `scripts/smoke-editor-p2.mjs`: every AI action against the browser preview's stand-in results
  (`pnpm exec vite --port 5652`, then `node scripts/smoke-editor-p2.mjs http://localhost:5652
docs/report-editor-pro/p2`).
