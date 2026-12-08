# PiAPI

Provider package: `providers/piapi/` (`provider.yaml`, `router.toml`, `catalog.yaml`, `fixtures/`). Docs: https://piapi.ai/docs (index: https://piapi.ai/docs/llms.txt). **Untested with a real key**: every fact below comes from PiAPI's public docs, checked 2026-12-08.

## API facts

| Step     | Request                                                                 | Notes                                                                                                                                                         |
| -------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth     | header `x-api-key: $PIAPI_API_KEY`                                      |                                                                                                                                                               |
| Submit   | `POST https://api.piapi.ai/api/v1/task` `{model, task_type, input}`    | Unified schema for every model (https://piapi.ai/docs/unified-api-schema.md). Returns `data.task_id`; envelope `code` 200 = ok, `message`.                    |
| Poll     | `GET /api/v1/task/{task_id}`                                            | `data.status` pending / processing / staged / completed / failed; media in `data.output.video`, `.image_url` or `.image_urls[]`; error `data.error.message`. |
| Upload   | `POST https://upload.theapi.app/api/ephemeral_resource` (JSON data URI) | Deleted after 24 h, max 10 MB, **not on the Free plan** (https://piapi.ai/docs/tools/file-upload.md).                                                         |
| Key info | `GET /account/info`                                                     | Free; name, id, credits, `equivalent_in_usd`. No response example in the docs, so it is the key check only, not a balance.                                   |
| Models   | none                                                                    | No model list endpoint; the catalog is static.                                                                                                                |

### Router spec

The router's built-in `piapi` spec sends `{model, ...input}`, so `task_type` and the nested `input` would have to come from the job input. Ecru's catalog cannot send fixed values (fields the user does not touch are not sent), so the package ships `router.toml`: a copy of the built-in spec plus one `[[route]]` per PiAPI `model` whose `strip_prefix` turns the catalog id `<route>:<task_type>` into `{model: <fixed>, task_type: <rest of the id>, input: <input>}`. Kling Omni selects the model with `input.version`, so it has one route per version (`kling-4.0:`, `kling-3.0:`) that adds the version. Bare ids keep the built-in behaviour. Three docs-derived replay fixtures (`fixtures/*.json`, ids and URLs invented).

## Catalog in Ecru

Static, transcribed from the per-model docs (`fixtures/raw/*.md`):

| Id                                | Name                  | Task          | Price (docs)                                              |
| --------------------------------- | --------------------- | ------------- | --------------------------------------------------------- |
| `gemini:nano-banana-pro`          | Nano Banana Pro       | T2I, edit     | $0.105 (1K, 2K), $0.18 (4K) per image                     |
| `gemini:nano-banana-2`            | Nano Banana 2         | T2I, edit     | $0.06 / $0.08 / $0.12 (1K / 2K / 4K)                      |
| `gemini:nano-banana-2.1`          | Nano Banana 2.1       | T2I, edit     | $0.03 / $0.04 / $0.09                                     |
| `seedream:seedream-5-pro`         | Seedream 5.0 Pro      | T2I, edit     | $0.068 (1K), $0.136 (2K); +$0.003 per reference after one |
| `seedream:seedream-5-lite`        | Seedream 5.0 Lite     | T2I, edit     | $0.052 (model page; see unverified)                       |
| `Qubico/z-image:txt2img`          | Z-Image               | T2I           | $0.002 per started 0.5 MP ($0.004 at 1024²)               |
| `Qubico/qwen-image-2.1:txt2img`   | Qwen Image 2.1 Turbo  | T2I           | $0.015                                                    |
| `Qubico/qwen-image:image-edit`    | Qwen Image Edit 2509  | edit          | $0.025                                                    |
| `seedance:seedance-2.5`           | Seedance 2.5          | T2V, I2V, R2V | per second: 480p $0.15, 720p $0.35, 1080p $0.80           |
| `seedance:seedance-2.5-flash`     | Seedance 2.5 Flash    | T2V, I2V, R2V | per second: 480p $0.14, 720p $0.30                        |
| `veo3.1:veo3.1-video`             | Veo 3.1               | T2V, I2V      | $0.12/s, $0.24/s with audio (4, 6 or 8 s)                 |
| `veo3.1:veo3.1-video-fast`        | Veo 3.1 Fast          | T2V, I2V      | $0.06/s, $0.09/s with audio                               |
| `Wan:wan26-txt2video`             | Wan 2.6               | T2V           | per second: 720P $0.08, 1080P $0.12                       |
| `Wan:wan26-img2video`             | Wan 2.6               | I2V           | same                                                      |
| `kling-4.0:omni_video_generation` | Kling 4.0 Omni        | T2V, R2V      | per second: 720p $0.1667, 1080p $0.25 (no reference video) |
| `kling-3.0:omni_video_generation` | Kling 3.0 Omni        | T2V, R2V      | per second: 720p $0.10 / $0.15 audio, 1080p $0.15 / $0.20 |

Also offered but not curated: Midjourney (bound accounts), Flux 1 (Qubico), GPT image, Sora 2, Hailuo, Hunyuan, WanX LoRA, Kling 2.x tasks (effects, lipsync, try-on), music, 3D, LLM.

## Content

`filtered`. Terms §7 (https://piapi.ai/terms-and-conditions) and the AI Content Safety Policy (https://piapi.ai/nsfw-policy): "You must not use the Services to request, create, modify, possess, publish, or facilitate: Pornographic, sexually explicit, or other adult sexual content". PiAPI nevertheless sells `-less-restriction` and `-nsfw` variants of Seedance and Seedream ("more permissive content review", https://piapi.ai/docs/seedance-api/less-restriction.md); they are left out of the catalog because the terms ban adult content regardless (question in `docs/phase-reports/providers-a.md`).

## Unverified

- Seedream 5.0 Lite price: the model page says $0.052 (2K and 3K), the less-restriction guide $0.028 (2K) / $0.042 (3K).
- Whether `data.output` carries both `image_url` and `image_urls` for the same image (the poll reads both, so one image could be saved twice); the docs' examples show only one of them per model.
- Seedream 5 is described as "delivered synchronously"; the spec still polls `GET /api/v1/task/{id}`.
- `/account/info` response shape (no example); the upload needs a paid plan.
- Sign-up: https://piapi.ai/workspace ("Sign up / Log in", free trial credits).
