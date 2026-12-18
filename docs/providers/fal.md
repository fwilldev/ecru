# fal

Provider package: `providers/fal/` (`provider.yaml`, `catalog.yaml`, `training.yaml`, `overrides/`, `fixtures/`). Docs: https://fal.ai/docs. **No fal key was available in Phase 7**: every fact below comes from fal's public docs, model pages and OpenAPI (checked 2026-12-05); the paid paths exist as ignored tests (`e2e::real_fal_lora_image`, `e2e::real_fal_training`).

## API facts

| Step    | Request                                                                                                                                                | Notes                                                                                                                                                                                                           |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth    | `Authorization: Key $FAL_KEY`                                                                                                                          | provider.yaml `auth.prefix: "Key "`. https://fal.ai/docs/api-reference/inference-api                                                                                                                            |
| Submit  | `POST https://queue.fal.run/{endpoint_id}` with the input as body                                                                                      | Returns `request_id`, `status_url`, `response_url`, `cancel_url` (`IN_QUEUE`).                                                                                                                                  |
| Status  | `GET …/requests/{id}/status`                                                                                                                           | 202 while `IN_QUEUE`/`IN_PROGRESS`, 200 when `COMPLETED`; a failed request is also `COMPLETED` (with `error`), the result call returns the error. Status/result URLs use only owner/app: use the returned URLs. |
| Result  | `GET …/requests/{id}`                                                                                                                                  | Model-specific body (`images[].url`, `video.url`, `diffusers_lora_file.url` for trainers). Kept 1 h (6 min when ≥ 10 KB) unless payload storage is on (default on).                                             |
| Upload  | `POST https://rest.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3 {content_type, file_name}` → `{upload_url, file_url}`, then `PUT upload_url` | Not in the REST docs; taken from fal's official JS client (https://github.com/fal-ai/fal-js/blob/main/libs/client/src/storage.ts). Files over 90 MB use a multipart variant (not used by Ecru).                 |
| Models  | `GET https://api.fal.ai/v1/models`                                                                                                                     | Keyless (a key raises limits); `kind` inference/training, `status`, `retires_at`; **no input schemas**. https://fal.ai/docs/platform-apis/v1/models                                                             |
| Pricing | `GET https://api.fal.ai/v1/models/pricing?endpoint_id=…`                                                                                               | Needs a key (401 keyless). Not used: the package carries the model-page prices.                                                                                                                                 |
| OpenAPI | `https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=<id>`                                                                                       | Public, per endpoint; the source of `catalog.yaml` (`fixtures/raw/openapi/`).                                                                                                                                   |

The router (v0.1.0) ships a **built-in fal spec** (`providers/fal.toml` in the router: submit → status → result, outputs `/images`, `/image`, `/video`, `/audio`, `[upload] type = "data_uri"`), so the package declares `router_spec: builtin` and adds one docs-derived replay fixture (`fixtures/flux-lora-t2i.json`).

## LoRAs

- Input on every LoRA endpoint: `loras: [{path, scale}]`, `path` = URL (Hugging Face `resolve` links work, the model pages use one), `scale` 0…4, default 1. https://fal.ai/models/fal-ai/flux-lora
- Limits: `fal-ai/flux-2/lora` and `fal-ai/qwen-image-2512/lora` state `maxItems: 3`; `fal-ai/flux-lora` and `fal-ai/wan/v2.2-a14b/text-to-video/lora` state none (override: 3); `fal-ai/z-image/turbo/lora` "up to 3" in its readme. Wan items add `transformer` (`high`/`low`/`both`, default `high`) and `weight_name`; Ecru sends `both`.
- **Links only.** The router's fal spec uploads local files as data URIs, which is wrong for LoRA weights (tens of MB to GB). provider.yaml says `lora: { upload: false }`; the Composer marks local LoRAs without a link as "needs a link" for fal. A LoRA trained at fal keeps its fal download link, so it works here.
- Prices (model pages): `fal-ai/flux-lora` and `/image-to-image` $0.035 per megapixel, rounded up to whole megapixels; `fal-ai/flux-2/lora` $0.021/MP (LoRAs over 2 GB in total +50 % per GB, max 5 GB); `fal-ai/qwen-image-2512/lora` $0.035/MP; `fal-ai/z-image/turbo/lora` $0.0085/MP (readme; the page box shows sibling prices, not cleanly verified); `fal-ai/wan/v2.2-a14b/text-to-video/lora` $0.10 per second; siblings `fal-ai/flux/dev` $0.025/MP, `fal-ai/flux/schnell` $0.003/MP. LoRAs do not add a charge (except FLUX.2's large-LoRA surcharge).
- Endpoint ids corrected against the handover: `fal-ai/qwen-image/lora` does not exist (current: `fal-ai/qwen-image-2512/lora`); the generic SDXL `fal-ai/lora` (up to 10 LoRAs, needs `model_name`, billed by GPU time) is left out of the curated set.

## Catalog in Ecru

`catalog.yaml` is **static**: fal's model list has no input schemas and its pricing API needs a key. Eight endpoints: the five LoRA image endpoints above, Wan 2.2 A14B T2V LoRA, and FLUX.1 [dev]/[schnell] without LoRAs. Schemas are the OpenAPI inputs with `$ref`/`anyOf` flattened and `sync_mode` dropped (`src/catalog/packages.test.ts` checks every field against the OpenAPI). Prices are tiers per `image_size` (megapixels of the preset × the per-MP price), marked as lower bounds (`floor`) because `num_images`, custom sizes and large LoRAs cost more. Content: `filtered` (fal's safety checker, `enable_safety_checker` in every image schema).

**Editor endpoints (Editor Pro P2, 2026-12-18):** FLUX.1 Fill [pro] and Qwen Image Edit Inpaint (`edit` + mask), FLUX.1 Erase [pro], Object Removal and Bria Eraser (`erase`), Bria Expand (`canvas_and_position`) and FLUX.2 [pro] Outpaint (`pixels_per_side`), BiRefNet v2 (`bg_remove`), IC-Light v2 (`relight`, its conditioning mask hidden), Bria Replace Background (`bg_replace`, reference image hidden), CodeFormer (`face_restore`) and Qwen-Image-Layered (`layer_decompose`). Same OpenAPI source (`fixtures/raw/openapi/`); prices from the model pages (Bria's page lists only group prices: $0.04 per image assumed). SAM 3 (`fal-ai/sam-3/image`, fixture kept) is not listed: its mask comes back in `masks`, which the pinned router's fal result does not read.

## Training (`training.yaml`)

fal's trainers are managed: fal's base model, a price per step, no GPU choice (GPU choice exists only
through fal Serverless or fal Compute, both with extra account permission: not used). Each trainer
names the starters it trains on (`bases`); the wizard offers it only for exactly those. All: zip of
images (+ same-name `.txt` captions) → CDN upload → queue → the LoRA URL. Optional inputs (`{{lr}}`,
`{{resolution}}`) are sent only when the user sets them under Advanced.

| Trainer                               | Input (OpenAPI, 2026-12-11)                                                                                     | Price (model page, 2026-12-11)                | Base (`bases`)                         | Result                |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | -------------------------------------- | --------------------- |
| `fal-ai/flux-lora-fast-training`      | `images_data_url`, `trigger_word`, `steps` 1…10000                                                              | "$2 per run, scales with steps" → $0.002/step | flux.1 (`flux1-dev`)                   | `diffusers_lora_file` |
| `fal-ai/flux-lora-portrait-trainer`   | `images_data_url`, `trigger_phrase`, `steps` 1…10000 (default 2500), `learning_rate`                            | $2.40 per 1000 steps, minimum $2.40           | flux.1 (`flux1-dev`)                   | `diffusers_lora_file` |
| `fal-ai/z-image-trainer`              | `image_data_url`, `training_type`, `steps` 100…10000, `default_caption`, `learning_rate`                        | $2.26 per 1000 steps, minimum 100 steps       | z-image (`zimage-turbo`)               | `diffusers_lora_file` |
| `fal-ai/flux-2-trainer-v2`            | `image_data_url`, `steps` 100…20000, `default_caption`, `learning_rate`                                         | $6.40 per 1000 steps                          | flux.2 (`flux2-dev`)                   | `diffusers_lora_file` |
| `fal-ai/flux-2-trainer`               | same, `steps` 100…10000                                                                                         | $6.40 per 1000 steps                          | flux.2 (`flux2-dev`)                   | `diffusers_lora_file` |
| `fal-ai/flux-2-klein-9b-base-trainer` | `image_data_url`, `steps` 100…20000, `default_caption`, `learning_rate`                                         | $4.30 per 1000 steps                          | flux.2-klein-9b (`flux2-klein-9b`)     | `diffusers_lora_file` |
| `fal-ai/krea-2-trainer`               | `images_data_url`, `trigger_phrase`, `steps` 50…10000 (fal default 100), `learning_rate`, `resolution` 768/1024 | $0.003 per step, minimum 100 steps            | krea-2 (`krea2-raw`, `krea2-raw-file`) | `lora_file`           |

`GET https://api.fal.ai/v1/models?q=trainer` (2026-12-11): `flux-lora-fast-training` is no longer
listed, but its page and OpenAPI answer, so it stays. Deprecated and removed: `flux-krea-trainer`,
`qwen-image-trainer`, `-v2`, `qwen-image-2512-trainer-v2`, `z-image-base-trainer`,
`flux-2-klein-4b-base-trainer`, `wan-22-image-trainer`, `wan-trainer`. Not added: `wan-22-trainer/*`
(OpenAPI 404, result field unknown), `ltx23-trainer-v2/t2v` (needs clips of ≥ 9 frames, a still dataset
does not fit), FLUX.3 klein and Krea 3 trainers (no architecture in `engines/architectures.yaml` yet).
OpenAPI fixtures: `fixtures/raw/openapi/fal-ai__*-trainer*.json`. No fal key: nothing was run.

Sources: <https://fal.ai/models/fal-ai/flux-lora-fast-training>, <https://fal.ai/models/fal-ai/flux-lora-portrait-trainer>,
<https://fal.ai/models/fal-ai/z-image-trainer>, <https://fal.ai/models/fal-ai/flux-2-trainer-v2>,
<https://fal.ai/models/fal-ai/flux-2-klein-9b-base-trainer>, <https://fal.ai/models/fal-ai/krea-2-trainer>,
`https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=<id>`.

## Others (short note)

- **Replicate:** `ostris/flux-dev-lora-trainer` on H200 at $0.001525/s, zip of images with `.txt` captions, `trigger_word` (default `TOK`); `black-forest-labs/flux-dev-lora` $0.032/image, `lora_weights` takes Hugging Face, Civitai or any `.safetensors` URL, `lora_scale` −1…3. https://replicate.com/ostris/flux-dev-lora-trainer, https://replicate.com/black-forest-labs/flux-dev-lora
- **Civitai links:** `https://civitai.com/api/download/models/{versionId}` redirects to a short-lived signed URL; some files need `?token=` (401) or are Early Access (403). Ecru accepts model pages, AIR URNs and version ids for base models (docs/training.md › Civitai checkpoints); LoRA links stay download links.
- **Hugging Face links:** `https://huggingface.co/{repo}/resolve/{rev}/{file}`; a HEAD answers 302 with the size in `x-linked-size`. Ecru rewrites `…/blob/…` page links to `…/resolve/…`.
