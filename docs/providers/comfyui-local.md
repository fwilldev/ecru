# Local generation: ComfyUI, local LoRA training, local prompt AI

Phase 8 (Phase 8b additions marked). Package `providers/comfyui-local/` (workflow templates on a
ComfyUI server the user runs), `providers/local-ai-toolkit/` (LoRA training on this computer), and the
existing `ollama/` and `lmstudio/` text packages. Facts checked on 2026-12-05 and 2026-12-06 (8b).
Rented-GPU training: [`runpod.md`](runpod.md).

## How it fits together

```
Settings › Local ── URL ──> app.db local.comfyui-local.url ──> router env COMFYUI_URL (restart on change)
                 ── token ─> key store COMFYUI_TOKEN (optional) ──> router env + core requests (Bearer)
                 ── LoRA folder (same machine only) ──> copy of library LoRAs before a job

catalog_list ──> comfyui.rs: GET {url}/object_info (memory cache, refresh button)
             ──> one entry per workflows/<id>.yaml: flat JSON Schema (choices/ranges from /object_info),
                 `workflow` = graph with installed defaults + mapping + LoRA point + missing nodes/models
frontend: schema.ts → CatalogModel (Composer group "Local · ComfyUI", price "local · $0")
          buildInput → renderWorkflow: controls → <node>.inputs.<name>, random seed, s → frames,
          {{asset:…}} into LoadImage, one LoraLoader per LoRA ({{lora:<id>}} as lora_name)
core: loras::resolve → server file name (listed by the server, or copied into the LoRA folder and
      then checked against a fresh /object_info; not listed → the job fails before submit, naming
      the folders from /internal/folder_paths)
router: POST {url}/prompt {prompt: graph, client_id: COMFYUI_CLIENT_ID} → poll /history/{id} → /view → library
core: while running, websocket {url}/ws?clientId=<Ecru's id> → percent from the sampler steps (8b);
      before the first step or without the socket: GET {url}/queue → "Running" / "Queued · position n";
      Cancel → router cancel + POST /queue {delete} or POST /interrupt {prompt_id}
```

Without a URL, or while the server does not answer, the package contributes no models and no error
(Settings › Local shows the reason); the Composer and the "no provider" check ignore it.

## ai-media-router v0.1.0 (pinned): verified behaviour

Checked with `ai-media-router spec show comfyui` and live runs of the router against
`scripts/mock-comfyui.mjs` and a real ComfyUI 0.47.0.

| Topic     | Router v0.1.0                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spec      | Built in as `comfyui` (`providers/comfyui.toml`): `base_url = "{{env.COMFYUI_URL}}"`, `fixed_cost = 0`, `[auth] bearer COMFYUI_TOKEN optional = true`. Ecru ships a copy as `providers/comfyui-local/router.toml` (only `key`/`name` changed) so the package id is the router key and our fixtures replay.                                                                                                                                                                          |
| Env       | `COMFYUI_URL` comes from the process env, which the router reads once at start (see architecture › key precedence). Ecru passes the Settings URL and **restarts the router transparently** when it changes (`comfyui::apply_env`, covered by `e2e::comfyui_templates_run_through_the_real_router`). Without the variable a job fails at "rendering url".                                                                                                                            |
| Token     | Sent as `Authorization: Bearer <COMFYUI_TOKEN>` only when set (fixtures `t2i-image` with, the others without); traces show `<COMFYUI_TOKEN>`. ComfyUI itself has no auth; the token is for a reverse proxy.                                                                                                                                                                                                                                                                         |
| Input     | `input` is passed through as `{"prompt": input}` to `POST /prompt`, no client id. `{{asset:…}}` anywhere (Ecru: LoadImage `image`) is uploaded with multipart `POST /upload/image` field `image`; `/name` replaces the placeholder (cached 30 days).                                                                                                                                                                                                                                |
| Outputs   | `/*/outputs/*/{images,gifs,videos,audio}/*[type=output]`, downloaded through `/view?filename=&subfolder=&type=`. Covers SaveImage, core SaveVideo/SaveWEBM/SaveAnimatedWEBP (all report `images` + `animated`), VideoHelperSuite `VHS_VideoCombine` (`gifs`); PreviewImage (`type: temp`) is skipped. Fixtures: `t2i-image`, `t2v-savevideo`, `video-vhs-combine`.                                                                                                                  |
| Progress  | The router itself reports none (until ComfyUI writes its history the job's `progress` reads "provider returned an empty response; still running"). **8b:** our spec copy sends `client_id = "{{env.COMFYUI_CLIENT_ID}}"` with each prompt (the router renders env in bodies; `spec check` replays the fixtures with it), Ecru sets that env to its per-install id (`local.clientId`) and reads the steps from the websocket (`comfy_ws.rs`); the queue position stays the fallback. |
| Cancel    | `POST /v1/jobs/{id}/cancel` only stops the router's polling. Ecru reads the prompt id from the job's debug trace (`trace[step=submit].response.body.prompt_id`) and removes it from the queue or interrupts it.                                                                                                                                                                                                                                                                     |
| Errors    | `[errors]` pointers + hints: validation (`Value not in list: ckpt_name: …` + "put it into the matching ComfyUI/models/ folder"), missing node ("install the custom node pack …"), execution error (`KSampler; Allocation on device` + "GPU ran out of memory"), editor format ("has no class_type"). Server down: "tcp connect error: Connection refused", retryable.                                                                                                               |
| Preflight | Works (fixed $0, "2 step(s) rendered"); budgets admit the jobs without an estimate.                                                                                                                                                                                                                                                                                                                                                                                                 |

## ComfyUI HTTP API (current source)

ComfyUI master @ `5df1b045` (version 0.47.0, 2026-12-05):
<https://github.com/Comfy-Org/ComfyUI/blob/5df1b045e7283696b4e1072792fd84e5a5e2e16a/server.py>,
`execution.py`, `nodes.py`, `comfy_extras/nodes_video.py`, `folder_paths.py`; docs
<https://docs.comfy.org/development/comfyui-server/comms_routes>.

- **`GET /object_info`**: `{Class: {input: {required, optional, hidden}, input_order, output, output_name, name, display_name, category, output_node, …}}` (2.7 MB with 1,107 classes on a fresh 0.47.0). Inputs are `[TYPE, {opts}]`; combos come in two forms that coexist: legacy nodes (CheckpointLoaderSimple, UNETLoader, LoraLoader, LoadImage, KSampler) send the list itself (`[["a.safetensors"], {…}]`), newer nodes send `["COMBO", {"options": […]}]`; `COMFY_DYNAMICCOMBO_V3` (e.g. SaveVideo `format`) has nested inputs. INT/FLOAT carry `default/min/max/step`. Ecru reads both combo forms (`comfyui::combo`).
- **`POST /prompt`** `{prompt, client_id?, prompt_id?}` → `{prompt_id, number, node_errors}`; 400 → `{error: {type, message, details, extra_info}, node_errors: {id: {errors: [{type, message, details, extra_info}], dependent_outputs, class_type}}}`; `prompt_outputs_failed_validation` has the reasons newline-joined in `details`.
- **`GET /history/{id}`**: `{}` until finished, then `{id: {prompt, outputs, status: {status_str: success|error, completed, messages: [[event, data]…]}, meta}}`; an interrupt is also `status_str: error` (event `execution_interrupted`).
- **`GET /queue`** `{queue_running: [[number, prompt_id, prompt, extra, outputs]], queue_pending: […]}` (pending unsorted); **`POST /queue`** `{delete: [ids]}` / `{clear: true}`; **`POST /interrupt`** `{prompt_id}` interrupts only that prompt when it runs (since 0.3.57, PR #9607; older servers stop whatever runs, so Ecru sends it only while the prompt is the running one).
- **`POST /upload/image`** multipart `image` (+ `subfolder`, `type`, `overwrite`) → `{name, subfolder, type}`; **`GET /view?filename=&subfolder=&type=`**.
- **`GET /system_stats`** `{system: {os, ram_total, ram_free, comfyui_version, python_version, pytorch_version, embedded_python, argv}, devices: [{name, type, index, vram_total, vram_free, torch_vram_total, torch_vram_free}]}`.
- **Websocket `/ws?clientId=`**: `progress {value, max, prompt_id, node}`, `progress_state`, `status` and `execution_interrupted` are broadcast to every socket when the prompt has no client id; `executing`, `executed`, `execution_*` are then not sent at all. With a `client_id` everything goes to that one socket (a second socket with the same id replaces the first). Binary frames are previews.
- **8b, Ecru's websocket client** (`src-tauri/src/comfy_ws.rs`, crate `tokio-tungstenite`): one socket per server URL, opened when a local job runs, closed after a minute without jobs, reconnect with backoff 1…30 s, the optional token as `Authorization: Bearer` (same as the router; also through a proxy, `wss://` for https URLs). Overall percent = (finished sampler nodes + current node's value/max) ÷ the graph's samplers (`KSampler*`/`SamplerCustom*`, not `*Select`), so the two Wan 14B experts count as halves; an extra stepping node (upscaler) widens the total instead of passing 100 %. `progress_state` (newer servers) is read too. Until the first step or while the socket is down the card shows the queue position.
- **Auth/network**: none built in; `--listen [IP]` (bare = all interfaces), `--port` (8188), `--tls-keyfile/--tls-certfile`, `--enable-cors-header` (native clients without `Origin` pass the origin check). Every route also exists under `/api/…`.
- **LoRA files**: `lora_name` values are paths relative to `models/loras` with the **OS separator** (`sub\x.safetensors` on Windows); validation compares strings, so Ecru uses the server's names verbatim. The file list cache is invalidated by the folder's mtime: a file copied into `models/loras` is seen by the next `/object_info` or `/prompt` without a restart (`folder_paths.get_filename_list`).
- **`GET /internal/folder_paths`** (`api_server/routes/internal/internal_routes.py`, frontend-internal, may change): `{"loras": ["<path>", …], "checkpoints": […], …}`, only the paths (`folder_names_and_paths[key][0]`), including `extra_model_paths.yaml` entries; mounted at `/internal` only, not under `/api`. Older servers answer 404. Ecru (`comfyui::lora_folders`) also reads a `[[paths], [exts]]` tuple. ComfyUI Desktop and the portable build keep `models/loras` in different places on Windows, so a LoRA folder typed by hand is easily one ComfyUI does not scan; Settings › Local reads this route for a server on `localhost`/`127.0.0.1`/`[::1]`, offers the single existing folder when none is set and warns (with a one-click fix) when the set folder is neither a reported folder nor below one. After copying a LoRA, the core force-refreshes `/object_info` and fails the job with "Copied … but ComfyUI does not list it. ComfyUI reads LoRAs from: …" instead of ComfyUI's `invalid_input` 400; a LoRA folder that is Ecru's own data folder or inside it (e.g. `<app data>/loras`, where library LoRAs live; the cause of the first report) is refused when saving, flagged in the field with ComfyUI's folder offered, and fails a LoRA job up front (`comfyui::check_loras_dir`); a job error that still names `LoraLoader`/`LoraLoaderModelOnly` with a validation failure gets a hint to Settings › Local appended (`jobs::explain_lora_error`).
- **Editor vs API format**: the editor file has top-level `nodes` + `links` (+ `version`, `last_node_id`, often subgraphs); API format is an object of node ids with `class_type` and `inputs`. Export in the current frontend: **File → Export (API)** (older frontends: Workflow → Export (API)); dev mode is no longer needed (ComfyUI_frontend `src/constants/coreMenuCommands.ts`, <https://docs.comfy.org/development/api-development/workflow-api-format>).

## Templates (`providers/comfyui-local/workflows/`)

Core nodes only, after the official templates (<https://github.com/Comfy-Org/workflow_templates>,
<https://comfyanonymous.github.io/ComfyUI_examples/>). All node classes exist on ComfyUI 0.47.0
(`fixtures/raw/object_info-comfyui-0.47.json`).

| Template                       | Graph                                                                                                                                                                                                                                                                                                                                                        | Models (ComfyUI `models/…`)                                                                                                                                          | LoRA point                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `sd15-t2i`, `sdxl-t2i`         | `checkpoint-t2i.json`: CheckpointLoaderSimple → CLIPTextEncode ×2 → EmptyLatentImage → KSampler → VAEDecode → SaveImage                                                                                                                                                                                                                                      | `checkpoints/v1-5-pruned-emaonly-fp16.safetensors` (<https://huggingface.co/Comfy-Org/stable-diffusion-v1-5-archive>), `sd_xl_base_1.0.safetensors`                  | LoraLoader on `4` (MODEL 0, CLIP 1)           |
| `checkpoint-i2i`               | LoadImage → VAEEncode → KSampler (denoise 0.6)                                                                                                                                                                                                                                                                                                               | any SD 1.5 / SDXL checkpoint                                                                                                                                         | LoraLoader on `4`                             |
| `flux-dev-t2i`                 | UNETLoader + DualCLIPLoader (flux) + VAELoader, FluxGuidance 3.5, ConditioningZeroOut, EmptySD3LatentImage, KSampler cfg 1                                                                                                                                                                                                                                   | `diffusion_models/flux1-dev.safetensors`, `text_encoders/clip_l` + `t5xxl_fp16`, `vae/ae.safetensors`                                                                | LoraLoader on `46`/`47`                       |
| `z-image-turbo-t2i`            | UNETLoader + CLIPLoader (lumina2) + VAELoader, ModelSamplingAuraFlow (shift 3), 8 steps cfg 1 res_multistep (ComfyUI's default workflow)                                                                                                                                                                                                                     | `diffusion_models/z_image_turbo_bf16`, `text_encoders/qwen_3_4b`, `vae/ae` (<https://huggingface.co/Comfy-Org/z_image_turbo>)                                        | LoraLoaderModelOnly on `28`                   |
| `wan22-5b-t2v`, `wan22-5b-i2v` | UNETLoader + CLIPLoader (wan) + VAELoader, ModelSamplingSD3 (shift 8), Wan22ImageToVideoLatent, KSampler uni_pc cfg 5, CreateVideo 24 fps, SaveVideo; i2v adds LoadImage → `start_image`                                                                                                                                                                     | `diffusion_models/wan2.2_ti2v_5B_fp16`, `vae/wan2.2_vae` (<https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged>), `text_encoders/umt5_xxl_fp8_e4m3fn_scaled` | LoraLoaderModelOnly on `37`                   |
| **8b** `wan22-14b-i2v`         | UNETLoader ×2 (high/low noise) + CLIPLoader (wan) + VAELoader (wan_2.1), WanImageToVideo 832×480, ModelSamplingSD3 shift 8 ×2, KSamplerAdvanced high 0→switch (leftover noise) + low switch→end, 20 steps cfg 3.5 euler/simple, CreateVideo 16 fps (official template, flat 2025-08 path without speed LoRAs; the current one uses shift 5 on its LoRA path) | `diffusion_models/wan2.2_i2v_{high,low}_noise_14B_fp8_scaled` (14.3 GB each), `text_encoders/umt5_xxl_fp8_e4m3fn_scaled`, `vae/wan_2.1_vae`                          | none (a Wan 14B LoRA must patch both experts) |
| **8b** `qwen-image-t2i`        | UNETLoader (fp8) + CLIPLoader (qwen_image) + VAELoader, ModelSamplingAuraFlow 3.1, EmptySD3LatentImage 1328², KSampler 20 steps cfg 4 euler/simple (official `image_qwen_image`)                                                                                                                                                                             | `diffusion_models/qwen_image_fp8_e4m3fn` (20.4 GB), `text_encoders/qwen_2.5_vl_7b_fp8_scaled`, `vae/qwen_image_vae` (<https://huggingface.co/Comfy-Org/Qwen-Image>)  | LoraLoaderModelOnly on `37`                   |
| **8b** `qwen-image-edit`       | Qwen-Image-Edit 2509: LoadImage → FluxKontextImageScale → VAEEncode + TextEncodeQwenImageEditPlus ×2 (image1), ModelSamplingAuraFlow 3 → CFGNorm → KSampler 20 steps cfg 4 (official `image_qwen_image_edit_2509`, Lightning off)                                                                                                                            | `diffusion_models/qwen_image_edit_2509_fp8_e4m3fn` (<https://huggingface.co/Comfy-Org/Qwen-Image-Edit>) + the Qwen text encoder and VAE                              | LoraLoaderModelOnly on `37`                   |
| **8b** `checkpoint-inpaint`    | CheckpointLoaderSimple, LoadImage (picture) + **LoadImageMask channel red** (the mask painted in the Composer, white = repaint), InpaintModelConditioning (noise_mask on) → KSampler 25 steps                                                                                                                                                                | any SD 1.5 / SDXL checkpoint, or `checkpoints/512-inpainting-ema` (SD 2.x inpainting, ComfyUI's example, <https://huggingface.co/Comfy-Org/stable-diffusion-2.1>)    | LoraLoader on `4`                             |

- Duration (Wan): frames = 24 × seconds + 1 (1–5 s → 25…121, the 4k+1 lengths Wan needs); Wan 14B: 16 × seconds + 1.
- **8b, inputs of the new nodes** checked in ComfyUI master: `TextEncodeQwenImageEditPlus` (clip, prompt, vae, image1–3, `comfy_extras/nodes_qwen.py`), `CFGNorm` (model, strength, `nodes_cfg.py`), `FluxKontextImageScale` (image, `nodes_flux.py`), `WanImageToVideo` (positive, negative, vae, width, height, length step 4, batch_size, start_image, `nodes_wan.py`), `InpaintModelConditioning` (… pixels, mask, noise_mask) and `LoadImageMask` (image, channel) in `nodes.py`. They are not in the trimmed real 0.47.0 fixture (checked against the mock only); the first real run with these templates is on your server.
- **8b, inpaint choice:** InpaintModelConditioning works with inpainting and normal checkpoints (noise_mask keeps the rest untouched; with a normal checkpoint lower Denoise to ≈ 0.8); VAEEncodeForInpaint greys the masked area and works badly with normal models. A separate black/white mask (LoadImageMask, red channel) instead of the alpha channel because the Composer paints it on top of any library picture. SD 1.5 inpainting exists only as a pickle `.ckpt` (not offered); FLUX.1 Fill would fit the same node later (`Comfy-Org/Flux-1-Dev` has an ungated `flux1-fill-dev`).
- SaveVideo gets `format`, `codec` and `format.codec` (the DynamicCombo since 0.44.0, the flat inputs before); the real 0.47.0 validation accepts the graph (only the absent model files were reported).
- Not shipped: **LTX-Video / LTX-2**, **FLUX.1 Fill** (possible with the same inpaint wiring).

### Hires templates (2026-12-17)

`krea2-hires`, `z-image-turbo-hires`, `flux-dev-hires`, `sdxl-hires`, `qwen-image-hires` (task
`hires`): LoadImage → UpscaleModelLoader + ImageUpscaleWithModel → ImageScale (lanczos, `height`,
`width` from the source ratio on /16, crop center) → VAEEncodeTiled (tile 1024) → KSampler (Krea 2 8
steps cfg 1 euler/simple denoise 0.12; Z-Image 8 res_multistep 0.2; FLUX.1 20 euler 0.25 with
FluxGuidance 3.5; SDXL 15 dpmpp_2m/karras cfg 6 0.3; Qwen-Image 8 euler cfg 4 0.2) → VAEDecodeTiled →
SaveImage. Loader node ids equal the t2i template's, so `composeHires` merges them when the Composer
runs both passes in one graph. `seedvr2-upscale` (task `upscale`): the official
`utility_seedvr2_3b_int8_upscale_image` (UNETLoader + VAELoader, SeedVR2Preprocess → VAEEncode →
SeedVR2Conditioning → KSampler 1 step → VAEDecode → SeedVR2PostProcessing lab), resized by target
height instead of ×4; ComfyUI ≥ 0.28. Node inputs checked in ComfyUI master (`nodes.py`,
`comfy_extras/nodes_upscale_model.py`, `nodes_seedvr.py`) on 2026-12-17; not run on a real server.
`models[].folder` takes `upscale_models`; any file the server lists there is selectable. Progress
counts ImageUpscaleWithModel and the tiled VAE nodes as steppers (`comfy_ws::expected_steppers`).
Concept and licences: [`../hires.md`](../hires.md).

### Model files and download links (8b)

Every template lists its files in `models:` (file, folder, official Hugging Face page, bytes, the input
that selects it; checked with `HEAD` on 2026-12-06: all 19 pages answer 200 and every size matches
`x-linked-size`). The Composer names the files the server does not list — name, size, `models/<folder>`
and **Open download page** (system browser via `model_page_open`, the URL comes from the template, never
from the frontend). Several files for one input are alternatives (one installed one is enough). Nothing
is downloaded automatically. Generate stays blocked only when a model input has no file at all; a
missing recommended file with another file installed is a note (you may run your own variant).

Repos (renamed by Comfy-Org since Phase 8, old names redirect): `Comfy-Org/stable-diffusion-1.5`,
`Comfy-Org/stable-diffusion-2.1`, `Comfy-Org/Flux-1-Dev` (ungated mirror; the FLUX.1 [dev] non-commercial
license still applies), `comfyanonymous/flux_text_encoders`, `Comfy-Org/Z-Image-Turbo`, `Comfy-Org/Wan-2.2`,
`Comfy-Org/Qwen-Image`, `Comfy-Org/Qwen-Image-Edit`, `stabilityai/stable-diffusion-xl-base-1.0`.

### Mask brush (8b)

A model with a `mask` media field (ComfyUI templates with `media.mask`, cloud models whose schema has a
mask field, e.g. NanoGPT's `flux-lora/inpainting` `maskDataUrl`) gets a **Mask** slot after its picture
slot. It opens the image editor's mask mode (`docs/editor.md`): any selection tool (selection brush,
lasso, rectangle, ellipse, magic wand; Shift adds, Alt subtracts) at the picture's pixel size; **Use
mask** writes a black/white PNG (white = repaint), which is imported like a dropped file and goes into
the job as `{{asset:<id>}}` (ComfyUI: uploaded into LoadImageMask; cloud: whatever the router's upload
does for that provider). Pickers never drop pictures into the mask slot; Generate is blocked until a
required mask is painted.

- A server that lacks a template's node classes or model files still lists it; the Composer names what is missing ("lacks these nodes: …", "no model file for: unet_name") and blocks Generate.

### Editor templates (Editor Pro P7, 2026-12-18)

Core nodes only, for the image editor's AI actions. **None of them was run against a ComfyUI server**:
node classes, input names, types and output order come from ComfyUI's source at commit `c4af008`
(master, 2026-12-18), the wiring and model files from Comfy-Org's official blueprints at
`workflow_templates@305e40b`. Sizes and licences from the Hugging Face model API / cards.

| Template                     | Editor action(s)                                | Default model files (licence)                                                                        |
| ---------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `sdxl-inpaint`               | Fill, Remove, Replace bg, Relight (mask)        | SDXL Inpainting 0.1 UNet + SDXL base (CreativeML OpenRAIL++-M)                                       |
| `qwen-image-edit-inpaint`    | same                                            | Qwen-Image-Edit 2509 fp8, 2511 as alternative (Apache-2.0)                                           |
| `flux2-klein-inpaint`        | same                                            | FLUX.2 [klein] 4B distilled, qwen_3_4b, flux2-vae (Apache-2.0)                                       |
| `flux1-fill-dev-inpaint`     | same, **non-commercial**                        | FLUX.1 Fill [dev] (FLUX.1 [dev] Non-Commercial License), clip_l, t5xxl, ae                           |
| `sdxl-outpaint`              | Expand (`outpaint`, `pixels_per_side`)          | SDXL Inpainting 0.1 UNet + SDXL base (OpenRAIL++-M)                                                  |
| `birefnet-remove-background` | Remove background, Select subject (`bg_remove`) | `birefnet.safetensors` in `models/background_removal` (MIT)                                          |
| `sam3-select`                | Select by text (`segment`)                      | `sam3.1_multiplex_fp16.safetensors` in `models/checkpoints` (**SAM License**, Meta; not open source) |

- Mask: `LoadImageMask` channel red, white = repaint (the editor's default `white_edits`, `bw`), then
  `GrowMask` → `MaskToImage` → `ImageBlur` → `ImageToMask` (ComfyUI's "Grow and Blur Mask" blueprint;
  `grow` / `blur` under Advanced) so `DifferentialDiffusion` fades the edit into the picture. `FeatherMask`
  is not used: it feathers from the image borders, not the mask edge.
- Tasks the template schema cannot hold (`outpaint`, `bg_remove`, `segment`) and the expand shape come
  from `providers/comfyui-local/overrides/*.yaml`; the YAML says `tasks: [edit]` only to satisfy the schema.
- Results: inpaint/outpaint save the picture; BiRefNet saves an RGBA PNG (alpha = subject, via
  `InvertMask` + `JoinImageWithAlpha`, as the official blueprint); SAM 3 saves a black/white mask
  (`MaskToImage` of the union of matches).
- `models[].folder` gained `background_removal` (`config/schemas/workflow.schema.json`).
- The mock `/object_info` fixture (`fixtures/raw/object_info.json`) got the 15 new classes typed as in the
  source (not regenerated from the mock script, which would only guess types from values).

Node sources (all read 2026-12-18):

- `https://github.com/Comfy-Org/ComfyUI/blob/c4af008f71b4fc03ee2c9c168895dc0816355c55/nodes.py`: `LoadImage`, `LoadImageMask`, `CheckpointLoaderSimple`, `UNETLoader`, `CLIPLoader`
  (type `flux2`, `qwen_image`), `DualCLIPLoader` (type `flux`), `VAELoader`, `CLIPTextEncode`,
  `ConditioningZeroOut`, `VAEEncode`, `VAEDecode`, `KSampler`, `SaveImage`, `InpaintModelConditioning`
  (outputs positive, negative, latent), `SetLatentNoiseMask`, `ImagePadForOutpaint` (outputs IMAGE, MASK).
- `https://github.com/Comfy-Org/ComfyUI/blob/c4af008f71b4fc03ee2c9c168895dc0816355c55/comfy_extras/nodes_differential_diffusion.py`: `DifferentialDiffusion` (`model`, optional `strength`).
- `https://github.com/Comfy-Org/ComfyUI/blob/c4af008f71b4fc03ee2c9c168895dc0816355c55/comfy_extras/nodes_mask.py`: `GrowMask`, `MaskToImage`, `ImageToMask`, `InvertMask`.
- `https://github.com/Comfy-Org/ComfyUI/blob/c4af008f71b4fc03ee2c9c168895dc0816355c55/comfy_extras/nodes_post_processing.py`: `ImageBlur` (`blur_radius` 1…31, `sigma`).
- `https://github.com/Comfy-Org/ComfyUI/blob/c4af008f71b4fc03ee2c9c168895dc0816355c55/comfy_extras/nodes_compositing.py`: `JoinImageWithAlpha`.
- `https://github.com/Comfy-Org/ComfyUI/blob/c4af008f71b4fc03ee2c9c168895dc0816355c55/comfy_extras/nodes_bg_removal.py`: `LoadBackgroundRemovalModel` (`bg_removal_name`, folder
  `background_removal` per `folder_paths.py`), `RemoveBackground` (`bg_removal_model`, `image`, optional
  `resolution`; output a foreground mask).
- `https://github.com/Comfy-Org/ComfyUI/blob/c4af008f71b4fc03ee2c9c168895dc0816355c55/comfy_extras/nodes_sam3.py`: `SAM3_Detect` (`model`, `image`, optional `conditioning`, `threshold`,
  `refine_iterations`, `individual_masks`; outputs `masks`, `bboxes`).
- `https://github.com/Comfy-Org/ComfyUI/blob/c4af008f71b4fc03ee2c9c168895dc0816355c55/comfy_extras/nodes_flux.py`: `FluxGuidance`, `Flux2Scheduler`. `https://github.com/Comfy-Org/ComfyUI/blob/c4af008f71b4fc03ee2c9c168895dc0816355c55/comfy_extras/nodes_edit_model.py`:
  `ReferenceLatent`. `https://github.com/Comfy-Org/ComfyUI/blob/c4af008f71b4fc03ee2c9c168895dc0816355c55/comfy_extras/nodes_custom_sampler.py`: `RandomNoise`, `CFGGuider`,
  `KSamplerSelect`, `SamplerCustomAdvanced`. `https://github.com/Comfy-Org/ComfyUI/blob/c4af008f71b4fc03ee2c9c168895dc0816355c55/comfy_extras/nodes_images.py`: `GetImageSize`.
  `https://github.com/Comfy-Org/ComfyUI/blob/c4af008f71b4fc03ee2c9c168895dc0816355c55/comfy_extras/nodes_qwen.py`: `TextEncodeQwenImageEditPlus`. `https://github.com/Comfy-Org/ComfyUI/blob/c4af008f71b4fc03ee2c9c168895dc0816355c55/comfy_extras/nodes_model_advanced.py`:
  `ModelSamplingAuraFlow`. `https://github.com/Comfy-Org/ComfyUI/blob/c4af008f71b4fc03ee2c9c168895dc0816355c55/comfy_extras/nodes_cfg.py`: `CFGNorm`.
- `https://github.com/Comfy-Org/ComfyUI/blob/c4af008f71b4fc03ee2c9c168895dc0816355c55/comfy/model_detection.py`: diffusers SDXL inpaint UNets load as `SDXL_diffusers_inpaint`.
- Blueprints: `https://github.com/Comfy-Org/workflow_templates/blob/305e40b481a4cde9d62d2bf9a3b7d1756bac2ed4/blueprints/image_inpainting_flux_1_fill_dev.json`, `https://github.com/Comfy-Org/workflow_templates/blob/305e40b481a4cde9d62d2bf9a3b7d1756bac2ed4/blueprints/image_edit_flux_2_klein_4b.json`,
  `https://github.com/Comfy-Org/workflow_templates/blob/305e40b481a4cde9d62d2bf9a3b7d1756bac2ed4/blueprints/image_outpainting_qwen_image.json` (ImagePadForOutpaint, Grow and Blur Mask),
  `https://github.com/Comfy-Org/workflow_templates/blob/305e40b481a4cde9d62d2bf9a3b7d1756bac2ed4/blueprints/remove_background_birefnet.json`, `https://github.com/Comfy-Org/workflow_templates/blob/305e40b481a4cde9d62d2bf9a3b7d1756bac2ed4/blueprints/image_segmentation_sam3.json`.

## LoRAs on ComfyUI

provider.yaml `lora.files: server`. A library LoRA resolves (`loras::server_file`) to: the server's
own file with the same name (case-insensitive, also in a subfolder, Windows `\` kept); else, with
a LoRA folder set in Settings › Local (ComfyUI on this computer), a copy
`ecru-<name>-<id8>.safetensors` there; else a clear error. A provider reference (`lora_add_ref`
with provider `comfyui-local`) is a server file name. The Composer checks the same rules before
the job (`loraProblem` → "Not on the ComfyUI server: put … into ComfyUI/models/loras, or set the
LoRA folder in Settings › Local"). Base families come from the template (`family` / `lora.families`).

## Workflow import

Settings › Local › Import workflow: pick an API-format JSON (the editor format is refused with the
export hint), Ecru suggests the mapping (prompt/negative through the sampler's conditioning wiring,
also through FluxGuidance, a zeroed negative is skipped; seed/steps/cfg/denoise/sampler/scheduler
from the sampler; width/height; `ckpt_name`/`unet_name`; LoadImage; LoRA loaders after the
checkpoint or UNET loader; video when a video output node exists), the user corrects it, and the core
validates (schema, API format, every target) and writes `workflows/<id>.yaml` + `<id>.json` into
`<app data>/providers/comfyui-local/`. That folder holds only `workflows/`, so it **adds** to the
bundled package instead of replacing it.

## Settings › Local and remote servers (Tailscale)

- URL (`http://127.0.0.1:8188` or `http://terra-pc:8188`), optional token, optional LoRA folder,
  Test connection (ComfyUI version, GPU + VRAM from `/system_stats`, model counts from
  `/object_info`, templates with missing nodes). Saving a new URL restarts the router.
- **ComfyUI on another machine over Tailscale** (e.g. the Windows PC `terra-pc`): start ComfyUI with
  `--listen` (all interfaces; or `--listen <tailscale IP>`) and the port (`--port 8188`). For the
  portable Windows build edit `run_nvidia_gpu.bat`: `python_embeded\python.exe -s ComfyUI\main.py
--windows-standalone-build --listen --port 8188`. Allow inbound TCP 8188 in Windows Defender
  Firewall (private profile or the Tailscale interface; Tailscale itself needs no extra ACL in a
  default tailnet). In Ecru: URL `http://terra-pc:8188` (MagicDNS) or `http://100.x.y.z:8188`. Plain
  HTTP is fine inside the tailnet (WireGuard encrypts it); do not expose `--listen` to the internet.
  The LoRA folder only works when ComfyUI runs on the same computer as Ecru; otherwise copy LoRAs
  into `ComfyUI\models\loras` on terra-pc (they are matched by file name).
- **Ollama / LM Studio** keep their packages (`ollama/`, `lmstudio/`); Settings › Local lists them with
  the same rows as Prompt AI. A server on another machine is a custom endpoint in Prompt AI.

## Local LoRA training (`providers/local-ai-toolkit/`)

| Option                                                             | Interface                                                                                                                                                                                                  | OS / GPU                                                                                | Fit for the data-driven runner                                                                                 |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **ostris/ai-toolkit** (MIT) <https://github.com/ostris/ai-toolkit> | `python run.py config.yaml`; tqdm bar on stderr (`N/M [`, CR redraws); output `<training_folder>/<name>/<name>.safetensors`; Next.js UI on 8675 with an unversioned `/api/jobs` (Bearer `AI_TOOLKIT_AUTH`) | NVIDIA CUDA (configs named `*_24gb`); Apple silicon "experimental" (`run_mac.zsh`, MPS) | **Yes: shipped** (FLUX.1 dev, SDXL, Z-Image Turbo)                                                             |
| kohya-ss/sd-scripts <https://github.com/kohya-ss/sd-scripts>       | `accelerate launch {train_network,sdxl_train_network,flux_train_network}.py --config_file`; dataset TOML; tqdm `steps: … N/M`                                                                              | Windows/Linux NVIDIA (FLUX.1 from 8 GB with block swap); macOS undocumented             | Good; FLUX needs four separate model paths. Could be a second package with the same runner.                    |
| kohya-ss/musubi-tuner                                              | three commands per run (cache latents, cache text encoder, train)                                                                                                                                          | Windows NVIDIA, 12 GB+ VRAM, 64 GB RAM                                                  | Poor (multi-step); no FLUX.1/SDXL                                                                              |
| Nerogar/OneTrainer                                                 | `run-cmd train --config-path config.json`, nested epoch/step bars                                                                                                                                          | CUDA/ROCm; macOS CPU only                                                               | Workable, awkward progress                                                                                     |
| ComfyUI core training nodes (`comfy_extras/nodes_train.py`)        | `/prompt` graph: LoadImageTextDataSetFromFolder → MakeTrainingDataset → TrainLoraNode → SaveLoRA (experimental)                                                                                            | wherever ComfyUI runs                                                                   | Possible later (dataset via `/upload/image` into an input subfolder, result in `output/loras`, not in history) |

**Since the 8b follow-up** the package lists `engines: [ai-toolkit]` instead of three presets: every
ai-toolkit architecture is a local trainer, fed with the base model picked in the wizard (a diffusers
repo id, or a local checkpoint), see [`../training.md`](../training.md). The mechanics below are unchanged.
The package's `training.yaml` trainers have a `local` block (config template next to it, `args`,
`progress: tqdm`, `output`, accepted image formats). The runner (`trainer_local.rs`) writes
`<app data>/training/<run>/dataset/0001.png` + `0001.txt` (trigger word first; WebP converted to PNG
with ffmpeg because ai-toolkit's examples read PNG/JPEG), fills the config (`device` = `mps` on
macOS, else `cuda:0`; quoted placeholders become YAML values, Windows paths need no escapes), runs
`<python> run.py <config>` in the ai-toolkit folder from Settings › Local, maps the bar to
queued → running (step n of m) → saving → done, and imports the file as a library LoRA of the
character. Stop kills the process; an app restart fails a running local run. Only bundled packages
may run programs. Tested against `scripts/mock-ai-toolkit/run.py` (a JavaScript stand-in started with
`node`), never with a real training.

Install on the trainer machine: `git clone https://github.com/ostris/ai-toolkit`, `python -m venv
venv`, install PyTorch for the GPU and `pip install -r requirements.txt`; FLUX.1 dev additionally
needs the accepted Hugging Face license and `huggingface-cli login`. In Settings › Local: folder =
the clone, Python = `venv/bin/python` (Windows `venv\Scripts\python.exe`), Check prints the version.
Time and VRAM are not documented officially; community numbers: FLUX.1 dev ≈ 1–2 h for 1,500 steps on
a 24 GB card, SDXL less. A remote run over the tailnet (ai-toolkit's UI API) is not built: the API is
internal and unversioned; heavy runs go to RunPod instead ([`runpod.md`](runpod.md)).

**8b, presets by GPU memory.** ai-toolkit states no minimum VRAM per model (the README's old "at least
24GB" line for FLUX.1 is gone, <https://github.com/ostris/ai-toolkit/blob/main/README.md>); the only
figures are config names (`train_lora_flux_24gb.yaml`, `train_lora_qwen_image_24gb.yaml`,
`train_lora_wan22_14b_24gb.yaml`, `…qwen_image_edit…_32gb.yaml`). Low-VRAM keys
(`toolkit/config_modules.py`, `extensions_built_in/diffusion_models/ui.tsx`): `model.quantize`,
`model.qtype` (`qfloat8`, `uint4|<ARA>`, `uint3|<ARA>`), `model.quantize_te`, `model.low_vram`,
`model.layer_offloading` (+ percents, experimental), `train.gradient_checkpointing`,
`train.cache_text_embeddings` / `train.unload_text_encoder`; the UI defaults Z-Image Turbo to
`low_vram` + `qfloat8` and SDXL to no quantization. Ecru's presets carry `vram_gb` (SDXL 12, Z-Image
Turbo 16, FLUX.1 dev 24 — the last two not reachable on 12 GB without unverified tricks). Settings ›
Local has **GPU memory (GB)** with **Detect** (`nvidia-smi --query-gpu=name,memory.total`); the wizard
marks presets that need more ("needs ≥ 24 GB GPU memory · use RunPod"), picks a fitting one first, and
the core refuses a start that does not fit.

## Local prompt AI (Ollama, LM Studio)

- Ollama (<https://docs.ollama.com/api/openai-compatibility>, `/api/tags`, `/api/show`): base
  `http://localhost:11434/v1` and `GET /v1/models` (OpenAI list: `id`, `owned_by`) are current; vision
  shows only in `POST /api/show` → `capabilities: ["vision"]`, not in the list. Remote: `OLLAMA_HOST=0.0.0.0:11434`.
- LM Studio (<https://lmstudio.ai/docs/developer>): `GET /v1/models` (OpenAI list) is current; the
  native `/api/v1/models` (LM Studio 0.4+, `capabilities.vision`, `loaded_instances`) replaces
  `/api/v0`. Port 1234; "Serve on Local Network" or `lms server start --bind 0.0.0.0`; optional API token since 0.4.
- Ecru keeps `/v1/models` (works for both). Polish: with only a local server, the default model of a
  task is an installed one when the package's suggestion is not pulled (a vision model for Describe),
  and a server that is not running says "… is not running at http://localhost:11434/v1 (connection
  refused): start the server, then try again".

## Tests

- 8b: `comfy_ws::tests` (steps → percent, two experts, `progress_state`, numeric node ids, extra
  stepper, ws URLs), `comfyui::tests::every_template_lists_its_model_files_with_a_download_page`,
  `missing_model_files_are_named_with_their_download`, `nvidia_smi_lines_give_name_and_gigabytes`,
  `training::tests::local_presets_need_their_gpu_memory`, the e2e checks step progress over the
  websocket through the real router; `src/catalog/workflow.test.ts` (new templates, downloads, mask
  slots), `src/features/composer/mask.test.ts`, `src/data/progress.test.ts`; smoke `smoke progress`,
  `smoke missing models`, `smoke inpaint`.
- Rust: `comfyui::tests` (format detection, both combo forms, template checks, entries from
  `/object_info` incl. the real 0.47.0 fixture, defaults written into the graph, router env,
  URL normalization, queue positions, LoRA name matching and copies, import round trip + overlay),
  `trainer_local::tests` (config filling, tqdm parsing with CR, dataset layout),
  `e2e::comfyui_templates_run_through_the_real_router` (mock server: restart on URL change, token,
  LoRAs, upload, video, cancel, errors without the token), `e2e::local_training_runs_against_the_mock_ai_toolkit`,
  `llm::tests::an_offline_local_server_says_it_is_not_running`; ignored: `e2e::real_comfyui_remote`
  (`COMFYUI_URL=… cargo test real_comfyui_remote -- --ignored --nocapture`).
- Frontend: `src/catalog/workflow.test.ts` (catalog models, rendering, 0/1/3 LoRAs, model-only chain,
  `{{asset:…}}`, read-back, LoRA checks, the e2e inputs), `src/catalog/workflow-import.test.ts`,
  `src/catalog/__snapshots__/comfyui-local.models.json`, prompt AI default choice.
- `pnpm check:specs`: 6 comfyui-local fixtures. Real window: `scripts/smoke-tauri.sh` (Phase 8 steps).
