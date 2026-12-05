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

## Training (`training.yaml`)

All trainers: zip of images (+ same-name `.txt` captions) → CDN upload → queue → `diffusers_lora_file.url` (+ `config_file`).

| Trainer                          | Input                                                                                                    | Price (model page)                                     | Base    |
| -------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------- |
| `fal-ai/flux-lora-fast-training` | `images_data_url` (zip, ≥ 4 images), `trigger_word`, `steps` 1…10000, `is_style`, `create_masks`         | "$2 per run, scales linearly with steps" → $0.002/step | flux.1  |
| `fal-ai/z-image-trainer`         | `image_data_url`, `training_type` content/style/balanced, `steps` 100…10000, `default_caption`           | $2.26 per 1000 steps, minimum 100 steps ($0.226)       | z-image |
| `fal-ai/flux-2-trainer`          | `image_data_url` (zip, ≥ 10 images, `[trigger]` token in captions), `steps` 100…10000, `default_caption` | 0.0064 × steps ($6.40 for 1000)                        | flux.2  |

Also listed in `GET /v1/models?q=trainer` but not in the package: `flux-lora-portrait-trainer` ($2.40 per 1000 steps, min $2.40), `flux-2-klein-{4b,9b}-base-trainer`, `z-image-base-trainer`, `flux-krea-trainer`, `ltx23-trainer-v2/*`, Qwen 2512 trainers; Wan trainers are listed active but retiring 2027-01-04 and their pages/OpenAPI return 404. Durations are not published ("minutes, not hours"); the package shows estimates.

Sources: https://fal.ai/models/fal-ai/flux-lora-fast-training, https://fal.ai/models/fal-ai/z-image-trainer, https://fal.ai/models/fal-ai/flux-2-trainer, https://fal.ai/models/fal-ai/flux-lora-portrait-trainer.

## Others (short note)

- **Replicate:** `ostris/flux-dev-lora-trainer` on H200 at $0.001525/s, zip of images with `.txt` captions, `trigger_word` (default `TOK`); `black-forest-labs/flux-dev-lora` $0.032/image, `lora_weights` takes Hugging Face, Civitai or any `.safetensors` URL, `lora_scale` −1…3. https://replicate.com/ostris/flux-dev-lora-trainer, https://replicate.com/black-forest-labs/flux-dev-lora
- **Civitai links:** `https://civitai.com/api/download/models/{versionId}` redirects to a short-lived signed URL; some files need `?token=` (401) or are Early Access (403). Ecru accepts the download link, not the model page.
- **Hugging Face links:** `https://huggingface.co/{repo}/resolve/{rev}/{file}`; a HEAD answers 302 with the size in `x-linked-size`. Ecru rewrites `…/blob/…` page links to `…/resolve/…`.
