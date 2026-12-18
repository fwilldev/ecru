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
from the research notes and are verified per endpoint when P2 wires it.

## Catalog capabilities

`Task` has the editor's capabilities: `erase`, `outpaint`, `segment`, `relight`, `bg_replace`,
`face_restore`, `interpolate`, `layer_decompose`, and for video `v_erase`, `v_segment`,
`v_bg_remove`. Inpaint stays `edit` + `media.mask`; prompt video edits stay `v2v`.
`media.mask_video` describes a mask video, `expand` (`ExpandSpec`) how an outpaint endpoint takes the
new canvas: pixels per side, canvas size + position, aspect ratio, ratio per side, or target size.

## State per phase

- **P1 (done):** the layer editor itself, see [docs/editor.md](../editor.md) (document format,
  compositor, tools, selection, history, storage, shortcuts). Main files: `document.ts`, `legacy.ts`,
  `adjustments.ts`, `compositor/` (`compositor.ts`, `shaders.ts`, `transform.ts`, `blend.ts`),
  `selection/selection.ts`, `tools/` (`paint.ts`, `view.ts`), `pixels.ts`, `storage.ts`, `store.ts`,
  `actions.ts`, `Stage.tsx`, `Workspace.tsx`, `panels/`, `Editor.tsx` (entry points). Rust:
  `editor.rs` (document and file commands, WebP), `db.rs` (`editor_documents`).

## Tools for re-measuring

- `docs/editor-pro/spikes/ort-bench/`: standalone Cargo project (not part of the app) timing SAM 2.1
  tiny and MI-GAN through `ort`, CPU vs CoreML. Models are not in the repo; the paths in `main.rs`
  point at a scratch directory.
- `scripts/smoke-editor-p1.mjs`: the editor's main flows in Playwright WebKit, including all 16 blend
  modes through the real compositor vs the TypeScript reference. Start `pnpm exec vite --port 5651`,
  then `node scripts/smoke-editor-p1.mjs http://localhost:5651 docs/report-editor-pro/p1`. The P0
  compositor spike page was removed in P1 (its numbers stay in decisions D2).
