# APIMart

Provider package: `providers/apimart/` (`provider.yaml`, `catalog.yaml`, `overrides/`, `llm.yaml`, `fixtures/`). Docs: https://docs.apimart.ai (index: https://docs.apimart.ai/llms.txt, manual: https://docs.apimart.ai/_llms/en/api-manual.txt). Operator: APIMART PTE. LTD., Singapore (https://apimart.ai/terms). **Untested with a real key**: every fact below comes from APIMart's own public docs, its public pricing API and the pinned router's built-in spec (checked 2026-12-08).

APIMart is a pay-as-you-go API aggregator (chat, image, video, audio) with an OpenAI-compatible chat API and its own async task API for images and video.

## API facts

| Step    | Request                                                                 | Notes                                                                                                                                                                                                                       |
| ------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth    | `Authorization: Bearer $APIMART_API_KEY`                                |                                                                                                                                                                                                                             |
| Image   | `POST https://api.apimart.ai/v1/images/generations` (`{model, …input}`) | Returns `data[0].task_id`. The router sends ids matching `gpt-image-*`, `gemini-*-image-preview*`, `nano-banana*`, `seedream-*`/`Seedream-*` or prefixed `image:` here.                                                     |
| Video   | `POST /v1/videos/generations`                                           | Every other id. Returns `data[0].task_id`.                                                                                                                                                                                  |
| Poll    | `GET /v1/tasks/{id}?language=en`                                        | `data.status` pending / processing / completed / failed / cancelled; `data.progress` 0–100 (provider.yaml `progress`); images at `data.result.images[].url[]` (an array); `data.cost`, unit not stated.                     |
| Upload  | `POST /v1/uploads/images` (multipart `file`)                            | Returns top-level `url`, valid 72 h. The router's `[upload]`, so library references work. Video and audio uploads exist but the spec only uses images.                                                                      |
| Models  | `GET /v1/models?expand=parameters&category=image\|video`                | **Needs a key** (401 without). Per model: `category`, `capability_tags`, `parameters.endpoint`, `parameters.input_schema` (JSON Schema). No names, no prices. https://docs.apimart.ai/en/api-reference/texts/models/list.md |
| Prices  | `GET /api/pricing/model?model=<id>`                                     | **Public, no key**, one model per call (`paid_price`, `resolution_paid_prices`, `billing_tier_paid_prices`; default group). Not a list, and objects instead of a price table, so not wired live.                            |
| Balance | `GET /v1/user/balance`                                                  | `remain_balance`, but the docs say its unit is USD, CNY or tokens "depending on system configuration": not used. `key_check` is `GET /v1/models` instead.                                                                   |
| Chat    | `POST /v1/chat/completions` (OpenAI-compatible)                         | `llm.yaml`, default `gpt-4o-mini` ($0.12 / $0.48 per million tokens). Model list `/v1/models?expand=category`, chat models only.                                                                                            |

The router (v0.1.0) ships a **built-in `apimart` spec** with one replay fixture (`image`); `spec check apimart` passes offline.

## Catalog in Ecru

Live first: five sources on the key-only model list with `expand=parameters` (one for video, one per router image glob, each filtered to the generation endpoint the router submits to), schemas from `parameters.input_schema`, tasks from `capability_tags`. `overrides/all.yaml` hides the schema's `model` field (the router sends it); one override per flagship sets name and family, because the list has no names.

Static flagships (shown without a key; prices from the public pricing API, default group, 2026-12-08):

| Model                                        | Task     | Price                                                                             |
| -------------------------------------------- | -------- | --------------------------------------------------------------------------------- |
| `gpt-image-2` GPT Image 2                    | T2I, I2I | per image: 1k $0.0085, 2k $0.015, 4k $0.022                                       |
| `gemini-3-pro-image-preview` Nano Banana Pro | T2I, I2I | per image: 1K/2K $0.02, 4K $0.03                                                  |
| `seedream-5-0-lite` Seedream 5.0 Lite        | T2I, I2I | $0.028 per image                                                                  |
| `kling-v3` Kling 3.0                         | T2V, I2V | per second: std $0.0672 (audio $0.1008), pro $0.0896 (audio $0.1344), 4k $0.42856 |
| `veo3.1-fast` Veo 3.1 Fast                   | T2V, I2V | per second: 720p $0.075, 1080p $0.09375, 4k $0.225 (8 s only)                     |

- Content: `filtered`. Terms §4 ban "inappropriate, harmful, illegal, or abusive content"; requests pass through to the upstream vendors. Every model page offers an optional `nsfw_check` (moderation before submit, off by default).
- Live models get no price (the list has none); only the five static ids are priced.
- Sign-up: https://apimart.ai/register (no affiliate link).

## Unverified

- Everything about the live list beyond the documented example (the image page of `fixtures/raw/responses.json` is docs-derived).
- Whether the list carries ids such as `seedream-5-0-lite` or the `doubao-…` canonical names the pricing API reports; `doubao-*` ids would hit the video endpoint.
- The router's video output pointer `/data/result/videos/*/url` (the docs show no video result).
- The unit of `data.cost` and of the user balance.

## First real run (checklist)

1. Store a key: onboarding's check lists `/v1/models`. Save a trimmed `?expand=parameters&category=image` and `…video` answer as `fixtures/raw/responses.json`.
2. One Seedream 5.0 Lite image ($0.028), from a library reference: confirms the upload path and the image output array.
3. One Kling 3.0 std 3 s ($0.20). Save the sanitized poll answer: confirms the video output pointer.
