# xAI (Grok Imagine)

Facts sheet for `providers/xai/`. Checked 2026-12-08 on xAI's own docs (docs.x.ai redirects to https://docs.grok.com; pages fetched as markdown, copies in `providers/xai/fixtures/raw/`). Built without a key: **untested**.

## Sources

- Models and pricing: https://docs.grok.com/developers/models, https://docs.grok.com/developers/pricing, https://docs.grok.com/developers/models/grok-imagine-video-1.5 (and the other model pages)
- API reference: https://docs.grok.com/developers/rest-api-reference/inference/images, .../videos, .../models, .../other (API key), .../chat-completions
- Guides: https://docs.grok.com/developers/model-capabilities/images/generation, .../video/generation, .../video/reference-to-video

## Auth and endpoints

- `Authorization: Bearer $XAI_API_KEY`, base `https://api.x.ai`.
- Images: `POST /v1/images/generations` (synchronous, `data[].url`). Videos: `POST /v1/videos/generations` → `request_id`, poll `GET /v1/videos/{request_id}` (`status` pending/done/failed/expired, `progress` 0–100, `video.url`, `usage.cost_in_usd_ticks`).
- Key check: `GET /v1/api-key` (free, key info). No balance endpoint on the inference API (billing is in the separate Management API with a management key).
- Chat (prompt AI): OpenAI-compatible `POST /v1/chat/completions`; models from `GET /v1/language-models` (`input_modalities`).

## Catalog

Live from `GET /v1/image-generation-models` and `GET /v1/video-generation-models` (key required; `{models: [{id, input_modalities, output_modalities, aliases, …}]}`). The lists have no input schema; the image list's `pricing` is in 1e-8 cents per quality/resolution tier, which Ecru cannot scale, the video list has no price. `overrides/` add schema, USD list price, name and family per model:

| Model                         | Tasks         | Price (pricing page) | Notes                                                                         |
| ----------------------------- | ------------- | -------------------- | ----------------------------------------------------------------------------- |
| `grok-imagine-image-2.0`      | t2i           | $0.04 / image        | `quality` low/medium/auto (auto = low for generation), 1k/2k                  |
| `grok-imagine-image`          | t2i           | $0.02 / image        |                                                                               |
| `grok-imagine-video-1.5`      | t2v, i2v, r2v | $0.08 / s            | 480p/720p/1080p, 1–15 s, `last_frame`, up to 14 reference images (R2V ≤ 720p) |
| `grok-imagine-video-1.5-lite` | t2v, i2v      | $0.02 / s            | 1080p by upscaling 720p                                                       |
| `grok-imagine-video`          | t2v, i2v, r2v | $0.05 / s            | up to 720p, up to 7 references (R2V ≤ 10 s)                                   |

Defaults per the docs: video duration 8 s, resolution 480p, aspect ratio 16:9; image aspect `auto`, resolution 1k. A model the lists add later appears with a prompt-only schema and no price.

## Content rating

`filtered`: every generation is moderated (`respect_moderation` in image and video results; the video error table lists "content blocked by moderation" under `invalid_argument`), and the pricing page charges for requests that violate the usage guidelines. The acceptable-use policy and terms (x.ai/legal/…) answer 403 to automated fetches: their wording is **unverified**.

## Limits

Image inputs: JPEG/PNG/WebP, up to 25 MiB (`references.max_inline_bytes`), https URLs must download within 5 s. Rate limits: 6 rps images, 10 rps video (model pages). Output URLs are temporary.

## Router spec notes (built-in `xai`)

- Matches the current docs for the covered endpoints.
- Not covered: image editing (`POST /v1/images/edits`, so no i2i/edit tasks), video edit and extension, `keyframes`, `reference_audios`.
- Reference images go in as data URIs (`[upload] type = "data_uri"`); the Files API is not used.

## Unverified

- Prices by quality/resolution: the list endpoint documents a tier matrix, the pricing page one price per model; Ecru uses the page's price.
- Reference images and `last_frame` on `grok-imagine-video-1.5-lite` (the docs name only 1.5 and the classic model): left out.
- Live list contents (whether every account sees all five models) and display names (the lists have none; overrides set them).
- Sign-up URL `https://console.x.ai` (403 to automated fetches).
