# Editor Pro: decisions

Binding for the later phases unless a later entry here replaces one. Measured on an Apple M6
(macOS 27.0.1, 16 GB), 2026-12-18. P0 = the spikes of BRIEF phase P0.

## D1 Local inference runtime: `ort` in the Rust core, CPU execution provider (P0)

**Decision.** P3 adds `ort = "=2.0.0-rc.15"` (ONNX Runtime 1.31.0, MIT OR Apache-2.0) to
`src-tauri`, statically linked from pyke's prebuilt binaries (`download-binaries`, the default).
Sessions are built with `with_auto_device(AutoDevicePolicy::PreferCPU)`: without it ort's default
auto-device policy silently registers CoreML on macOS, which breaks or slows every model we tried.
macOS and Linux use the CPU EP; Windows tries DirectML and falls back to CPU (unmeasured, no Windows
machine here). onnxruntime-web was not evaluated further: `ort` fits, and the app's CSP has no
`'wasm-unsafe-eval'`, so any WASM runtime in the WebView would need a CSP change.

**Measurements** (release build; spike in `docs/editor-pro/spikes/ort-bench/`; fp32 models).

| Model                                      | CPU EP                     | CoreML EP                                                                                           |
| ------------------------------------------ | -------------------------- | --------------------------------------------------------------------------------------------------- |
| SAM 2.1 hiera-tiny, load encoder + decoder | 96 to 299 ms               | 11.5 s (NeuralNetwork format)                                                                       |
| SAM encoder, 1024², first run              | 544 to 573 ms              | 8.0 s (NeuralNetwork)                                                                               |
| SAM encoder, warm (mean of 5)              | 473 to 494 ms              | 81.5 s (NeuralNetwork); MLProgram fails to compile (error -14); static shapes fail (shape mismatch) |
| SAM decoder, one click, warm               | 10.2 to 10.5 ms            | rejected: empty `input_boxes` (zero-element dynamic shape)                                          |
| MI-GAN pipeline v2, load                   | 44 to 55 ms                | 6.1 s (NeuralNetwork)                                                                               |
| MI-GAN, 512², first / warm                 | 142 to 155 / 142 to 157 ms | 4.7 s / 1.75 s (NeuralNetwork); MLProgram fails ("Conv: Required param 'pad' is missing")           |

Output checked: SAM picks a red circle on a synthetic image (best `iou_scores` 0.994, clean mask);
MI-GAN fills a 128² hole plausibly.

**Bundle and signing.**

- macOS (aarch64, the only Mac target): static `libonnxruntime.a` (83.5 MB archive). A stripped LTO
  hello-world grows from 0.30 MB to 19.1 MB: **+18.8 MB** on the app binary. The binary links only
  system libraries (libc++, Foundation, CoreML, CoreFoundation, libobjc): nothing extra to bundle or
  sign. Two link quirks for P3:
  1. With `lto = true` (Ecru's release profile) the link fails on `___isPlatformVersionAtLeast`.
     Fix: link `libclang_rt.osx.a` (path from `clang --print-runtime-dir`) through `build.rs`
     (`cargo:rustc-link-arg`). Verified on the hello-world, not yet on the app's release build.
  2. ORT's objects target macOS 13.4; the linker warns while Rust targets 11.0. Set
     `bundle.macOS.minimumSystemVersion` and `MACOSX_DEPLOYMENT_TARGET` to `13.4` (or higher).
- Windows x86_64: pyke's dist is `x86_64-pc-windows-msvc+directml` (there is no CPU-only build):
  static `onnxruntime.lib` plus `DirectML.dll` (18.5 MB). ort-sys emits `rustc-link-lib=DirectML`
  without delay-loading, so `ecru.exe` will **not start** without `DirectML.dll` next to it. P3 ships
  it beside the exe (Tauri `bundle.resources` into the install dir) and tests the installer on
  Terra. `DirectML.dll` is Microsoft-signed; its licence (Microsoft Software License Terms,
  DirectML 1.15.4 NuGet) allows redistribution inside applications on Windows. It is not open
  source: it gets its own line in the third-party notices.
- Linux x86_64: static `libonnxruntime.a`, nothing extra.
- Build machines download the ORT binaries from `cdn.pyke.io` at build time (hash-checked) and
  cache them (`~/Library/Caches/ort.pyke.io` on macOS). CI and Terra need network for the first
  build, or `ORT_LIB_LOCATION` pointing at a cached copy.

**Model I/O facts for P3** (`onnx-community/sam2.1-hiera-tiny-ONNX`, `andraniksargsyan/migan`):

- SAM encoder: `pixel_values` f32 `[1,3,1024,1024]`, ImageNet mean/std; outputs
  `image_embeddings.0..2`. Decoder: `input_points` f32 `[1,1,n,2]` in 1024 space, `input_labels`
  i64 `[1,1,n]` (1 = add, 0 = remove), `input_boxes` f32 `[1,b,4]` (`[1,0,4]` = none), the three
  embeddings; outputs `iou_scores` `[1,1,3]`, `pred_masks` `[1,1,3,256,256]` logits (> 0 = inside):
  take the mask with the best IoU score and upscale it before thresholding. The encoder runs once per
  document state; clicks only rerun the 10 ms decoder, so hover preview is affordable.
- MI-GAN `migan_pipeline_v2.onnx`: `image` u8 `[1,3,H,W]`, `mask` u8 `[1,1,H,W]` with **0 = hole**
  (255 = keep), any size; output `result` u8 `[1,3,H,W]`. In `MaskSpec` terms: `black_edits`, `bw`.
- Download sizes: SAM fp32 134 + 21 MB, fp16 67 + 10.5 MB. P3 checks fp16 quality on the CPU EP
  before choosing the default download.

**Left open.** whisper.cpp (P6) was not part of the spike. Recommendation: the bundled-binary
pattern of `upscale_local.rs` (whisper.cpp is MIT) with the ggml model downloaded on first use,
since a speech decoder loop on `ort` would be our own code to maintain. MediaPipe (P3 face, hair,
skin, clothes): tasks-vision needs WASM in the WebView (CSP change), so P3 runs these in the core
through `ort` if an ONNX export with a usable licence exists, and otherwise hides the targets.

## D2 Compositor: WebGL2, composite at view resolution, blend in display space (P0)

**Measurements** (Playwright WebKit 27.2 = Safari 605.1.15, "Apple GPU", `MAX_TEXTURE_SIZE` 16384,
`EXT_color_buffer_float` present; `scripts/spike-compositor.mjs` (removed in P1), raw numbers in
`docs/report-editor-pro/p0/compositor-spike.json`). Each frame: all layer passes through RGBA16F
ping-pong framebuffers, 2 masked adjustment passes, draw to a 1600² canvas, 1 px readback to sync.
WebKit's `performance.now()` is clamped to 1 ms.

| Document | Layers | Adjust. | Composite at | Frame median / p95 | Allocate | Upload one layer | Estimated GPU bytes | WebKit RSS before → after |
| -------- | ------ | ------- | ------------ | ------------------ | -------- | ---------------- | ------------------- | ------------------------- |
| 4096²    | 12     | 2       | 4096²        | 17 / 18 ms         | 0.7 s    | 60 to 140 ms     | 1056 MB             | 351 → 1489 MB             |
| 4096²    | 12     | 2       | 1600² view   | 3 / 5 ms           | 0.6 s    | 60 to 70 ms      | 1106 MB (with mips) | 355 → 1321 MB             |
| 4096²    | 24     | 4       | 1600² view   | 6 / 7 ms           | 1.3 s    | 60 to 140 ms     | 2172 MB             | 355 → 2107 MB             |
| 8192²    | 4      | 1       | 1600² view   | 1 to 2 / 4 to 6 ms | 0.9 s    | 300 ms           | 1490 MB             | 341 → 2493 MB             |
| 8192²    | 12     | 2       | 1600² view   | 3 to 4 / 4 to 6 ms | 2.7 s    | 400 to 570 ms    | 4306 MB             | 343 → 2484 MB             |

Nothing failed, no context loss. RSS is a weak proxy on unified memory (the 4.3 GB scenario grew
the WebKit processes by only 2.1 GB), so the editor counts its texture bytes itself.
Blend check: all 16 modes on the GPU match the TypeScript reference (`compositor/blend.ts`) within
1.2e-7.

**Decisions.**

1. **Preview composites at view resolution.** The composite targets are canvas-sized; each layer pass
   samples its (mipmapped) texture through the view transform. Zooming in past 100 % samples level 0.
   This makes the preview cost depend on the canvas, not the document (3 ms vs 17 ms above), and is
   the tiling: no tile scheduler for the preview.
2. **Export renders in tiles of 2048² document pixels**, each tile one compositor run into an RGBA16F
   target, read back and stitched in the core; filters with a radius overlap tiles by that radius.
   No full-size 16F accumulators (8192² would need 1 GB for the pair). Preview and export run the same
   passes and shaders; only the target rectangle differs.
3. **Texture budget 1.5 GB** of layer and mask textures (counted analytically: w × h × bytes × 4/3 for
   mips). Layer textures are sized to the layer's bounds, not the canvas. Over budget, the largest
   layer textures drop one mip level for the preview, with a visible "Preview reduced" note; export
   always uploads full-resolution pixels tile by tile. `WORK_MAX` stays 8192.
4. **Blend in display space.** Layer textures are plain RGBA8 (not `SRGB8_ALPHA8`), blend maths run on
   sRGB-encoded values as in Photoshop, Affinity and Krita defaults, and the accumulator is RGBA16F
   premultiplied (no banding over many passes). Adjustments linearise inside their own maths where
   they need it (exposure, white balance), as the v1 shader does. Deviation from the brief ("linear
   light where the mode needs it"): none of the 16 modes needs linear light to match what users know;
   a per-document "blend in linear light" switch is left for later. Without
   `EXT_color_buffer_float` the accumulator falls back to RGBA8 with a note.
5. Uploads (60 ms for 4096², up to 0.6 s for 8192²) happen only when a layer's pixels change; text and
   shape layers are rasterised once per change and cached as textures.

## D3 ffmpeg: system ffmpeg, feature-detected; text and captions by the compositor (P0)

**Today.** Ecru does not bundle ffmpeg. `src-tauri/src/ffmpeg.rs › detect` looks for `ffmpeg` and
`ffprobe` in `PATH` plus `/opt/homebrew/bin`, `/usr/local/bin`, `/opt/local/bin` (macOS) or
`/usr/bin`, `/usr/local/bin`, `/snap/bin` (Linux), reads `-version`, and passes absolute paths to
the router (`FFMPEG` / `FFPROBE`). The UI shows an install hint when it is missing. The user's
ffmpeg is their own install, run as a separate process; Ecru distributes no ffmpeg, so its licence
puts no obligation on Ecru.

**This machine.** Homebrew ffmpeg 9.0.2, configured with `--enable-gpl --enable-version3` (a GPLv3
build), libx264, libx265, libsvtav1, libvpx, VideoToolbox, AudioToolbox; 488 filters.

- Present and usable by P5: `xfade`, `lut3d`, `overlay`, `amix`, `acrossfade`, `afade`, `fade`,
  `atempo`, `setpts`, `asetpts`, `reverse`, `areverse`, `trim`, `atrim`, `concat`, `apad`, `crop`, `pad`, `rotate`, `hflip`,
  `transpose`, `eq`, `hue`, `curves`, `colorbalance`, `colorchannelmixer`, `colortemperature`,
  `vibrance`, `gblur`, `unsharp`, `noise`, `vignette`, `alphamerge`, `zoompan`, `minterpolate`,
  `framerate`, `silencedetect`, `showwavespic`, `thumbnail`, `tile`, `loudnorm`, `volume`.
- **Missing: `subtitles`, `ass`, `drawtext`** (Homebrew's formula has no libass / freetype) and
  `rubberband`.
- Encoders: `libx264`, `h264_videotoolbox`, `libx265`, `hevc_videotoolbox`, `prores_videotoolbox`,
  `libsvtav1`, `libvpx-vp9`, `aac`, `aac_at`. Hardware decode: `videotoolbox`.

**Decisions for P5.**

1. Text overlays and burned-in captions never use `drawtext` / `subtitles`: the compositor renders
   them to PNG (or a PNG sequence for animated text) and ffmpeg overlays them. This works with every
   build and keeps preview = export.
2. Speed changes keep pitch with `atempo` (chained for factors outside its range); no rubberband.
3. `ffmpeg.rs` gets a cached capability probe (`-filters`, `-encoders`) beside `detect`. The export
   dialog offers only codecs whose encoder exists: H.264 via `libx264`, else `h264_videotoolbox`
   (macOS) / `h264_mf` (Windows, if the build has it); HEVC via `libx265`, else `hevc_videotoolbox` /
   `hevc_mf`. A missing
   required filter fails the export before it starts, with the filter's name.
4. No bundling change: the install hint stays. Windows and Linux builds (gyan.dev, BtbN, distro) were
   not inspected; the probe covers them.

## D4 Mask adapters and capability types (P0)

- Internal mask = **coverage**: 8 bits per pixel, 255 = selected = area to change (the selection
  buffer of the architecture). `src/features/editor/ai/mask.ts` converts it to and from what an
  endpoint takes: `encodeMask` (bw, alpha, alpha in the image; either polarity) and `decodeMask`
  (provider masks back into a selection). b/w ↔ alpha goes through coverage.
- `MaskSpec` in `src/catalog/types.ts`: `polarity` names which carrier value marks the edit area
  (`white_edits` = 255, `black_edits` = 0); the carrier is the grey value (`bw`), the alpha of a mask
  image (`alpha`; OpenAI = `alpha` + `black_edits`), or the alpha of the input image
  (`alpha_in_image`; BFL's alternative). Defaults `white_edits` + `bw` keep every existing catalog
  entry valid.
- New tasks: `erase`, `outpaint`, `segment`, `relight`, `bg_replace`, `face_restore`, `interpolate`,
  `layer_decompose`, `v_erase`, `v_segment`, `v_bg_remove`. **No `v_edit`:** `v2v` already covers
  prompt video edits (the schema heuristic maps `video-edit` to `v2v`). `media.mask_video` and
  `expand: ExpandSpec` (five shapes) are typed. Nothing sets them yet: P2 extends
  `config/schemas/override.schema.json` (task enum, mask fields, `expand`) and the override merge when
  it wires the first endpoint.

## D5 Editor foundation: document, storage, history and interaction rules (P1)

1. **Document v1** (`document.ts`): layers bottom to top, one adjustment per adjustment layer (as in
   Photoshop, not a stack inside one layer), filters as entries on a layer (applied to its pixels
   before blending). Text and shape layers keep the local-edit ops plus the `frame` their percentages
   refer to, so a canvas crop does not move them. `generative` is typed and parsed but only P2 writes
   it.
2. **Masks live in canvas space** with their own rectangle (an unlinked Photoshop mask): moving a
   layer leaves its mask in place, crop shifts it, canvas turns turn its pixels. Outside its
   rectangle a mask reveals. P2's AI masks are produced in the same space.
3. **Pixel refs**: `{asset}` until a layer is painted on, then `{file}` = `<layer id>` (masks
   `<layer id>.mask`) in `<app data>/editor/<doc id>/`, written by the autosave. Merge, flatten,
   rasterize and apply mask always create a new layer id, so undo never needs to restore a replaced
   file. Reopening a saved result copies the document and its folder (`editor_doc_copy`).
4. **History**: snapshots of the immutable document (structural sharing) + before/after pixel patches
   of the touched rectangle; full-canvas patches may change the canvas size (mask turns). Budget: 200
   steps or 512 MB of patches and selection buffers, oldest dropped first. The history is not stored
   with the draft (the brief asked for it): a reopened draft starts with a fresh history. See "Left
   for later" in the P1 report.
5. **Straighten** is no longer a crop option: a layer's rotation (Move tool handle or Properties)
   does it; old recipes with straighten load as a rotated, scaled source layer (exact, unit tested).
6. **Preview downscale over the texture budget** (D2.3) is not implemented: the editor counts texture
   bytes and shows a note above 1.5 GB. `WORK_MAX` still caps loaded images at 8192 px.
7. **Shortcuts** that would clash with the app's registry moved to a modified key: eraser ⇧E,
   eyedropper ⇧I, lasso ⇧L, polygon lasso ⌥L, brush size ⌥[ / ⌥] (matched by the physical key, so
   they work on non-US layouts and with ⌥ on macOS), save ⌘S. ⌘Z stays the editor's undo (the
   registry's `undoDelete` owns the combo globally; the editor stops it from reaching the app).
8. **WebP** is saved lossless: WebKit cannot encode WebP, the `image` crate has no lossy encoder.
9. The editor's dev hook `window.ecruEditor` (dev builds only) opens the mask mode, reads the state
   and runs the GPU blend check for the smoke test.

## D6 AI actions: one pipeline, edit models stand in, results as generative layers (P2)

1. **Region and masks** (`ai/region.ts`): the selection's bounds grow by half their longer side
   (CropAndStitch's context idea, reimplemented), widened to 512 px where the canvas allows; the crop
   is sent at a size snapped to multiples of 16 with sides 512…2048 and at most 2.1 MP (no catalog
   entry states its own size rule yet; a per-model rule is left for later). The model gets the
   selection grown by 2 % of the region (≥ 4 px); the result is composited through the selection
   grown by half that and feathered by the other half. A soft falloff mask is computed for templates
   with differential diffusion but not sent yet.
2. **Edit models stand in** for Fill, Remove, Expand, Replace background and Relight when no model
   with the action's own task is configured. Models with a mask field get the mask; models without
   get the crop only (Remove and Expand with an automatic instruction) and Ecru keeps everything
   outside the blend mask. No "marked copy" (a drawn outline on the image) is sent.
3. **Inputs are library assets.** The crop and the mask are imported through `asset_import` (activity
   source `editor`) so the router's per-provider upload resolves them like Composer references. They
   stay in the library (left for later: hide or clean up editor inputs).
4. **Generative layer** = the blended result as the layer's pixels (`{file}` once autosaved) plus
   `gen`: action, prompt, provider, model, region, `mask` (the repainted area at region size, file
   `<layer>-gmask`), every variant (`{asset}` = the raw job result; `{file}` in the preview), the
   chosen index and the job ids. Switching a variant re-blends the raw result (one undo step with
   pixel patches). Regenerate renders the layers below from the document. The seed is not stored
   (providers randomise when none is sent).
5. **Expand** grows the canvas first (its own undo step, `cropDocument` with negative offsets) and
   repaints the new border plus a 2 % overlap. Outpaint endpoints get the old image and the `expand`
   fields; edit models get the grown canvas with the new area filled grey and the border as the mask.
   Ratio-only endpoints (`aspect_ratio`, `target_size`) cannot grow every side alike, so "+25 %" is
   hidden for them. An endpoint's own aspect-ratio field is dropped when expand fields decide.
6. **Select by text** reads the endpoint's image output as a b/w mask. fal's SAM 3 returns `masks[]`,
   which the pinned router's fal result does not read (`/images`, `/image`, `/video`, `/audio`): not
   wired. WaveSpeed SAM 3 with `apply_mask: false` returns the mask as its output: wired.
7. **Price** before Run is the catalog estimate (with placeholder asset ids); the provider's free quote
   is not called because it would need the uploads first.
8. **Browser preview and sample scenarios** run `ai/mock.ts` (synthetic results, no uploads, no jobs)
   with `ai/samples.ts` models; the live scenario never does.

## D7 Local selection and erase: models, defaults, where things run (P3)

Measured on the same Apple M6 (CPU EP, release build, `local_ai::tests::bench` on a 1024 × 768
image, warm = mean of three runs after the first; `ECRU_TEST_MODELS` points at the downloads).

| Model (file)                             | Download | Cold   | Warm   | Used for                        |
| ---------------------------------------- | -------- | ------ | ------ | ------------------------------- |
| SAM 2.1 tiny encoder, fp32               | 134 MB   | 0.77 s | 0.51 s | Object select, once per state   |
| SAM 2.1 tiny encoder, fp16               | 67 MB    | 1.06 s | 0.92 s | rejected (slower on the CPU EP) |
| SAM 2.1 tiny decoder, fp32               | 21 MB    | ~0.1 s | ~10 ms | every click and the hover       |
| BiRefNet lite, fp16 (fixed 1024²)        | 115 MB   | 12.0 s | 14.4 s | Select subject, Remove bg       |
| BiRefNet lite, fp32                      | 224 MB   | 14.2 s | 10.7 s | rejected (2× download, same ~s) |
| MODNet, fp32 (512 long side)             | 26 MB    | 0.28 s | 58 ms  | portrait subject (fast option)  |
| MediaPipe selfie multiclass (256²)       | 16 MB    | 61 ms  | 26 ms  | face, hair, skin, clothes, bg   |
| Depth Anything V2 Small, fp16 (518 long) | 50 MB    | 0.64 s | 0.24 s | Depth range                     |
| MI-GAN pipeline v2 (any size)            | 28 MB    | 0.37 s | 0.20 s | Remove (default)                |
| LaMa, fp32 (fixed 512²)                  | 208 MB   | 4.0 s  | 1.15 s | Remove, higher quality          |

1. **Everything runs in the core on the CPU EP** (`local_ai.rs`, D1), on every OS. Windows does not
   try DirectML: one code path, and the CPU numbers above are acceptable for every model but
   BiRefNet. `DirectML.dll` still ships next to `ecru.exe` because pyke's static ONNX Runtime links
   it (`build.rs` copies it from the ort-sys output to `binaries/`; resource in
   `tauri.windows.conf.json`).
2. **Defaults per purpose** (`config/local-models.json`, one `default` each): SAM 2.1 tiny fp32
   (faster than fp16 on the CPU EP, which converts fp16 back to fp32 around most ops), BiRefNet lite
   fp16 (general subjects; slow, so the bar shows "Running on this computer…" and MODNet is the
   portrait option), MediaPipe selfie multiclass, Depth Anything V2 Small fp16, MI-GAN. Downloads are
   pinned to a Hugging Face commit and checked by SHA-256 while streaming (`.part`, renamed on
   success).
3. **MediaPipe runs through `ort` too**: Google's selfie multiclass weights exist as an ONNX
   conversion under Apache-2.0 (`senty-au/selfie_multiclass_256x256-ONNX`), so no WASM in the WebView
   and no CSP change. Face = class 3, hair = 1, skin = 2 + 3, clothes = 4, background = 0 (softmax
   in the core).
4. **SAM embedding cache**: key = document id + a serial per document object + the pixel tick
   (`tools/objectSelect.ts › embedKey`), so any edit re-embeds on the next click; the core keeps the
   last two embeddings. The image is the composite of all layers, stretched to 1024² as the SAM 2
   processor does. The decoder's logits are upscaled by hand (the `image` crate clamps f32 pixels to
   0…1 when resizing) and squashed with a sigmoid: soft one-pixel edges.
5. **Local offers in the pickers**: `local/catalog.ts` turns the list into catalog offers of provider
   `local` with a `purpose`; `ActionDef.local` names the purpose an action takes. Installed local
   models lead the list (free, offline), missing ones close it and the bar shows **Download (size)**
   in place of Run. They never reach the router, the price estimate or the job path.
6. **Remove runs the P2 pipeline**: region, snapping, masks and blending are the same as for cloud
   models; the crop (≤ 1536 px long side) goes with the model mask in its alpha, the core fills it
   (MI-GAN any size, LaMa resized to 512² and back) and returns the crop with only the hole changed.
   The result is a generative layer like any other (Regenerate works; free).
7. **Selections from mattes**: Select subject and person parts use the selection result path of P2
   and read the result's alpha (cloud `bg_remove` cut-outs work the same way, so cloud models are
   offered for Select subject too). Select by text keeps reading a b/w mask.
8. **Depth range and Refine edge are dialogs** that preview on the live selection (no history step)
   and commit one step; Cancel restores. Depth as a mask = the range's coverage added as the active
   layer's mask. Decontaminate grows the colours of fully selected pixels ring by ring over the edge
   band (12 px) into the new layer's pixels; alpha comes from the mask.
9. **macOS minimum 13.4** (`bundle.macOS.minimumSystemVersion`, `MACOSX_DEPLOYMENT_TARGET` in
   `src-tauri/.cargo/config.toml`) and `libclang_rt.osx.a` linked by `build.rs`, as D1 planned; ort
   needs Rust 1.92, so `rust-version` moved from 1.89 to 1.92.

## D8 Classic tools, second round (P4)

1. **Document format v2.** Optional fields only, so v1 documents open unchanged (`parseDocument`
   accepts both and writes v2): `layer.effects[]` (drop shadow, outer glow, stroke, colour overlay),
   `transform.quad` (distort / perspective: where the content corners land, content pixels, before
   the affine placement), `layer.liquify` (`{file, w, h}`: a displacement field stored as a raw
   `Float32Array` file of the document), `mask.linked` (default true, also for older masks) and
   `doc.guides[]`. Older app versions drop the new keys when they open a v2 document.
2. **Effects are compositor passes** on the layer's content buffer (after its filters): shadow and
   glow tint the alpha (offset by angle and distance for the shadow), blur it with the existing
   separable Gaussian (sigma = size / 2) and sit under the content; the outside stroke dilates the
   alpha with a ring sampler (16 rings × up to 24 directions, `EFFECT` shader) and sits under the
   content; colour overlay mixes the content's colour. Layer opacity, mask, blend mode and clipping
   apply to the result. Export tiles overlap by `effectReach` (distance + 2 × size). Clipped layers
   above a layer with effects clip to the alpha including its effects (Photoshop clips to the
   pixels only); left as is.
3. **Perspective is projective sampling, not resampling**: the content shader takes a projective
   `uInv` (content uv ← canvas) = (affine × square→quad homography)⁻¹ (Heckbert's square-to-quad).
   Distort moves one corner; perspective also moves the neighbour on the dominant axis the opposite
   way; non-convex quads are refused. Painting and the CPU-side maps stay affine, so painting tools
   refuse warped layers (rasterize first); masks are canvas space and unaffected.
4. **Liquify is a displacement field in the compositor** (`uDisp`, RG16F, linear): content point q
   shows the unwarped content at q + d(q). Brushes edit the field by backward advection (d'(q) =
   (q' − q) + d(q') with bilinear d), so strokes compose without tearing; reconstruct scales d
   towards 0. Field resolution = half the content size, at most 1024 per side. History stores the
   whole field before and after a stroke (`FieldPatch`).
5. **Clone stamp and healing are our own**: clone = the normal brush engine draws a coverage stroke;
   the layer's own pre-stroke pixels shifted by the source offset show through it (Photoshop's
   "current layer", aligned by default, Alt-click sets the source). Healing = clone + **frequency
   separation** on release: result = source − lowpass(source) + lowpass(destination), lowpass = three
   box blurs (≈ Gaussian, radius = brush / 3), mixed in by the coverage. No Poisson solve: it is
   O(n), runs in the WebView, and gives the same colour and light transfer for brush-sized patches;
   a real Poisson / PatchMatch healing is left for later.
6. **Dodge, burn, sponge, blur, sharpen, smudge** work dab by dab on a CPU copy of the layer
   (`retouch.ts › applyDab`), weighted by a smooth brush falloff and the selection. Dodge / burn by
   tonal range (shadows, midtones, highlights; per-dab exposure 9 % of the strength so one stroke at
   50 % moves about a third), sponge by saturation, blur / sharpen against the 3 × 3 mean, smudge
   with a finger buffer carried along the stroke.
7. **Spot removal uses P3's local Remove** (default local erase model, MI-GAN): the brushed spot is
   a temporary selection, the action runs through the normal pipeline and lands as a generative
   layer "Spot removal" (non-destructive, Regenerate free). Without a local model the tool offers
   the download.
8. **Rulers, grid, snapping are view state; guides are document state.** Snapping (move tool) to
   canvas, layers, guides and the grid can be switched off. Guides come from dragging out of a ruler
   and leave by dragging back into it or off the canvas.
9. **PSD through ag-psd (MIT)**, in the WebView. Export: each pixel-bearing layer rendered alone by
   the compositor (so filters, perspective and liquify are baked in), cropped to its alpha; groups,
   masks (inverted ones baked), blend modes, clipping, opacity, visibility, the four effects, and
   invert / posterize / threshold / levels / curves adjustment layers map. Other adjustment layers
   are left out and named. Import: the same set back; text layers, smart objects and unknown
   adjustment layers come in as their pixels or are dropped, with a notice. A PSD has no source
   asset: it opens as a draft without one (saving then has no `edit` thread).
10. **Documents without a source** (blank canvas, PSD): `Session.sourceId` is empty, the core's
    `asset_edit_save` accepts an empty source and adds no `edit` thread. Drafts keep a 320 px JPEG
    thumbnail (`thumb.jpg`) for the Editor page.
11. **Export** renders through the same compositor (whole image, selection bounds or active layer;
    5 to 200 %, at most 8192 px; transparency on or off; JPEG quality). Destinations: a new library
    image (the normal save path, document kept) or the Downloads folder (`editor_export_file`, no
    dialog, no new capability). PSD only to Downloads.
12. **Batch** applies the document's top-level adjustment layers (LUT files copied) to other images:
    one document per image, rendered by its own compositor, saved like a normal editor result. Masks
    of adjustment layers are dropped (they belong to the source canvas).
13. **User presets** live in one app.db setting (`editor.presets`; localStorage in the preview):
    adjustment presets per adjustment type (no LUTs, they need a file) and AI presets (action,
    prompt, variant count, strength, and the model only as a preference applied when available).
14. **The Editor page** is a top-level tab (`#/editor`, ⌘9): continue / duplicate / delete stored
    documents, open an image (library, this computer, drop, paste), open a PSD, new blank canvas.
    The editor workspace stays an overlay, so closing it returns to the page (or the asset) below.

## D9 Chat drives the editor, follow-up to the image phases (P7)

1. **One editor step, run in the window.** The chat's plan step `editor` (and the MCP tool
   `edit_document`) carries `source` + `ops` (`select`, `ai`, `text`, `shape`, `adjustment`,
   `set_layer`, `remove_layer`, `move_layer`). The core validates them (`editor_step.rs`); the window
   runs them headlessly with the workspace's own functions (`src/features/editor/chat.ts`: a
   compositor on a detached canvas, `runAction`, the selection maths) over the bridge op
   `editor_step`, then saves like the workspace: a new asset with an `edit` thread to the original
   source and the document behind it (`editor_doc_saved`). Same mechanism as the design `local_edit`
   steps, no second renderer.
2. **Follow-ups continue the document.** An editor result as `source` reopens its stored document
   (a copy, `sessionFor`), so a follow-up changes layers instead of stacking on the flat image. The
   selection the last step ended with is kept in the window (one entry, same asset) so "select the
   sky" and "fill it" can be two messages; it is not stored in app.db.
3. **Price before Run.** At proposal time the core asks the window for `editor_quote` (model,
   provider and catalog estimate per paid op, on the whole canvas as upper bound); the plan card
   shows the models and the total; paid ops then run through the window's normal job path
   (preflight, budget, activity log, ledger). Local ops are free and listed as free. Over MCP, paid
   ops are confirmed in Ecru like `generate`.
4. **Read tools:** `get_document` (layers, generated-layer settings, kept selection, per action the
   usable models with id, free flag and estimate) and `preview_document` (free ops applied to a
   throwaway copy; paid ops skipped and listed; small JPEG; counts against the chat's 3 previews).
5. **Editor inputs are hidden**: crops and masks uploaded for AI runs carry the tag `editor-input`
   (set right after the import); the library grid and the Studio leave them out unless the tag filter
   asks for them; the lineage view ("lineage only") and the activity log still show them.
6. **Prompt bar:** inpaint-only models (a required mask field) are not offered for actions without a
   selection mask (Edit by instruction); per-model size rules come from the catalog entry (largest
   resolution option, width / height limits, multiples of 8 for ComfyUI); Edit by instruction and
   Upscale can take the active pixel layer alone (the result sits above it, the original is hidden);
   LoRAs for models with LoRA support (the Composer's library and fit rules, `{{lora:id}}` refs); the
   provider's free quote replaces the catalog estimate when it answers.
7. **No CoreML / DirectML for BiRefNet lite.** Measured on this Mac (Apple M6, release, fp16 model,
   1024 × 768): CPU EP load 1.13 s, first run 7.45 to 7.71 s, warm 6.97 to 7.50 s. CoreML MLProgram
   fails to compile the model ("Conv: Required param 'pad' is missing", as MI-GAN in D1); CoreML
   NeuralNetwork loads (1.24 s) and gives the same matte (mean abs diff 0.00) but is slower warm
   (9.49 s): most of the graph falls back to the CPU. Not faster, so not kept (the brief's rule);
   DirectML could not be measured (no Windows machine) and was not added. Instead the local run
   shows elapsed seconds and can be cancelled (the window stops waiting and drops the result; the core
   finishes the inference in the background).
8. **Snapping** of crop edges, marquee corners and scale / distort handles uses the move tool's
   targets (canvas, guides, grid, other layers' boxes) as points.

## D10 Guided AI edits: selection always respected, edit styles, recommendation (P8)

1. **Every pixel-changing action uses the selection when there is one** (`instruct` included; only
   Expand, Remove background, Split and the selection actions ignore it). A whole-image edit over a
   selection is impossible by design: deselect first.
2. **Edit style is derived**: instruct = Arena image edit board entry or curated `instruct-edit`
   family tag; a curated `inpaint` tag (fill / inpaint endpoints) overrides both; inpaint = mask
   field; everything else img2img. No per-offer lists.
3. **Who may run what:** commands (Edit) only instruction models; Remove never inpaint or img2img
   models (an empty description); img2img models only Fill, behind "Show all compatible models".
4. **Recommended:** Edit by Arena edit Elo, then price (top 6, filled up to 3 with unranked
   instruction models); Fill inpaint models (catalog order, up to 4) then the top 3 instruction
   models; Remove local erase → erasers → top 3 instruction models → local models to download;
   own-task models first for the other actions. Default model = last choice per action while
   compatible, else the best recommended usable one. The switch and the last choices live in the
   app setting `editor.ai`.
5. **Instruction models get commands**: a Fill description becomes "Fill the masked area with: …"
   (mask field) or "In the centre of the image, show: …" (crop only); Remove, Replace background and
   Relight have the same pair. Inpaint and img2img models get the description as typed.
6. **Blend mask inside the model mask**; compositor layer sampling with explicit gradients (see the
   feature README, "Guided AI edits (P8)").

## D11 Brush strokes on tiles, one upload per frame (P9)

1. **Tiles of 512 px**, created when a stroke first touches them, hold the stroke, the pixels before
   it and the undo patches. Cost follows the painted area, not the document.
2. **One pass per animation frame**: pointer events (coalesced ones included) only add dabs; the frame
   composes and uploads the dirty rectangles. Cursor and overlay live outside React.
3. **Mipmaps are updated in place**: each level is blitted from the one above under a scissor. The
   result equals `generateMipmap`, so nothing has to be rebuilt, or jumps, when the stroke ends.
4. **Selection scans are carried over** (`deriveCaches`): bounds and outline are recomputed only near
   the stroke.
5. **Autosave waits for strokes** and encodes PNGs in a same-origin worker, fed in strips. No CSP
   change; without the worker it falls back to `toBlob`.
6. Accepted: soft dabs across tile borders differ by gradient dither noise (P9 report, section 3).

## D12 Text on the canvas: hidden input, own caret, one layout (P10)

1. **A hidden textarea at the caret, not a positioned editable element.** Spike in WebKit (4 fonts,
   three zooms, dpr 2): DOM and canvas text widths differ by only 0.01 to 0.10 px, so an element would
   match plain text. But it cannot show blend modes, effects, distortion or what lies above the layer.
   Now the layer itself is drawn while typing and commit changes nothing on screen. The field takes
   keys, input methods and the clipboard; caret and selection are drawn on the overlay.
2. **`TextOp` stays the model**, with optional fields (`point`, `box_w_pct`, `runs`, …). A text without
   `point` or `box_w_pct` is drawn by the local-edit code as before, until it is edited.
3. **A session is one history step.** The store's document runs ahead of the history; any other step
   ends the session first. The autosave waits for the end of the session.
4. **The texture covers the text, not the frame** (`TextLayer.block` plus a margin). Scale is moved into
   the font size, so letters are drawn at their real size.
5. **Without a selection a style change applies to the whole text.** Alignment, line height and
   paragraph spacing belong to the layer, not to single paragraphs.
6. **Shadow = the existing layer effect; outline = the text's own `outline` plus `outline_width`.** The
   stroke effect would follow the background box instead of the letters.

## D13 Photoshop keys, one command table, Auto model (P11)

1. **One command table** (`commands.ts`) for menu bar, context menus and keys. Tests require a label, a
   key that leads somewhere and a `run` for every entry.
2. **The typed character wins over the key's place**, then the place on a US keyboard counts. So ⌘+ on a
   German keyboard zooms although it sits where US keys have `]`.
3. **Adjustment keys add adjustment layers**, where Photoshop changes pixels in a dialog. The editor stays
   non-destructive; a selection becomes the mask.
4. **⌘M is Curves.** From wry's source the page should see the key before the macOS menu. Not verified in
   the app; Curves is also in the Image menu.
5. **Tab hides panels only while the canvas has the focus**, so keyboard users can still walk through the
   controls (⇧Tab gets there from the canvas).
6. **Auto is a state, not a stored model**: only manual choices are saved, so Auto follows new providers,
   prices and rankings.
7. **Best value**: at most 100 Elo points below the best and at most 60 % of its price, cheapest first.
   Left out rather than stretched.
8. **Fill leads with instruction models.** The blend mask still keeps everything outside the selection.
   Remove keeps its order (local, erasers, instruction models): those need no prompt and cost less.
9. **The Remove brush asks once per model and session**, again when a stroke costs more, every time when
   the price is unknown.
