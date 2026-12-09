# Pollo AI

Provider package: `providers/pollo/` (`provider.yaml`, `catalog.yaml`, `fixtures/`). Docs: https://docs.pollo.ai (index: https://docs.pollo.ai/llms.txt). **Untested with a real key**: every fact below comes from Pollo's public docs and the pinned router's built-in spec (checked 2026-12-08).

## API facts

| Step    | Request                                                                                     | Notes                                                                                                                                                                      |
| ------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth    | `x-api-key: $POLLO_API_KEY`                                                                 | provider.yaml `auth.header: x-api-key` so the balance call carries it.                                                                                                     |
| Submit  | `POST https://pollo.ai/api/platform/v1/generation/{brand}/{model}/{video\|image}` `{input}` | Returns `{taskId, status}`. Per-model OpenAPI on each model page, e.g. https://docs.pollo.ai/kling-ai/kling-v3.md                                                          |
| Poll    | `GET /v1/generation/{taskId}/status`                                                        | `generations[].status` waiting / processing / succeed / failed, `url` (kept 14 days), `credit`, `costUsd` (credits × $0.06). https://docs.pollo.ai/task/get-task-status.md |
| Balance | `GET /v1/credit/balance`                                                                    | `availableCredits`, `availableAmountUsd`; free. provider.yaml `balance` (also onboarding's key check). https://docs.pollo.ai/credits/balance.md                            |
| Models  | `GET https://api.pollo.ai/api/v1/model-specs`                                               | Public, keyless: `[{brand, model, type, path, deprecated?}]`, 430 items (2026-12-08). No schemas, no prices.                                                               |
| Upload  | none documented                                                                             | Reference image fields take only HTTP(S) URLs ("base64 not allowed").                                                                                                      |

Errors are non-2xx with `{errorCode, message, code, requestId, issues?}`; branch on `errorCode` (`MODERATION_REJECTED`, `CREDITS_INSUFFICIENT`, `INPUT_VALIDATION_FAILED`, …).

The router (v0.1.0) ships a **built-in `pollo` spec** without replay fixtures; the package adds one docs-derived fixture (`fixtures/kling-t2v.json`, ids, URLs and cost invented).

## Catalog in Ecru

Static `catalog.yaml`, 3 image + 5 video models, text-to-image and text-to-video only:

| Model                           | Task |
| ------------------------------- | ---- |
| `google/nano-banana-2/image`    | T2I  |
| `openai/gpt-image-2/image`      | T2I  |
| `kling-ai/kling-v3-image/image` | T2I  |
| `kling-ai/kling-v3/video`       | T2V  |
| `google/veo-3-1-fast/video`     | T2V  |
| `pollo-ai/pollo-v2-5/video`     | T2V  |
| `minimax/hailuo-2-3/video`      | T2V  |
| `alibaba/wan-v2-6/video`        | T2V  |

- **Why not live:** the public model list's only id-like field is `path` (`/v1/generation/kling-ai/kling-v3/video`); the built-in spec prepends `/v1/generation/` itself and the catalog cannot strip a prefix from an id. The list also repeats a path once per task (text2video, image2video, ref2video …), which would give duplicate ids. A generic id prefix strip (and a dedupe by id) in `catalog.yaml` sources would make the live list usable with `defaults.schema` (prompt only).
- **No reference images:** no upload in the spec and URL-only fields, so image-to-video and image editing are left out (as for CometAPI).
- **No prices:** the price page https://api.pollo.ai/pricing (and every pollo.ai page) answers with a browser challenge to non-browser clients; the docs give no per-model prices. Only the top-up packages are public ($80 → about 800 images or 500 videos, https://docs.pollo.ai/pricing.md). The cost per job is known only after submit (`costUsd`).
- Content: `filtered`. Inputs are moderated (`MODERATION_*` errors) and Pollo offers a sexual-content moderation API (https://docs.pollo.ai/moderation/moderate.md). Terms: https://pollo.ai/terms-and-conditions (behind the browser challenge; not read).
- Sign-up / keys: https://api.pollo.ai/api-keys.

## Unverified

- Prices per model (see above).
- The undocumented quote route `POST /credit` (`taskType`, `generationConfig` → `cost`) and upload route `POST /file/sign`, both only in Pollo's own agent skill repo (https://github.com/polloaiofficial/pollo-skills, `references/common.md`), not in the current API docs; not used.
- Whether `costUsd` is set while the task is still running (the fixture assumes yes, as the docs mark it required).

## First real run (checklist)

1. Store a key: onboarding's check reads the balance (`availableAmountUsd`).
2. One Nano Banana 2 image at 0.5K. Note `costUsd`; save the sanitized trace as `fixtures/nano-banana-2-t2i.json`.
3. One Kling 3.0 5 s std video; replace `fixtures/kling-t2v.json` with the real trace. Add the observed prices to `catalog.yaml`.
