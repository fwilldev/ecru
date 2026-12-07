# Novita AI

Package: `providers/novita/` (package N, 2026-12-07). Built from public docs and Novita's free public endpoints **without a key**: untested with a real key. Partner link active (see [`affiliates.md`](../affiliates.md)).

Checked on 2026-12-07 (UTC):

- Docs index: <https://docs.novita.ai/llms.txt>, full text <https://docs.novita.ai/llms-full.txt>, changelog <https://docs.novita.ai/changelog.md> (latest entry 2026-11-30, Sandbox only).
- Model list: `GET https://api.novita.ai/openai/v1/models` (no key, 48 models).
- Prices: the pricing page (<https://novita.ai/pricing?category=video_gen&model=minimax-h3-en>) renders prices client-side from `POST https://api-server.novita.ai/v1/product/batch-price` (no key; `basePrice0 / pricePrecision / 10000` = USD). Answer saved in `providers/novita/fixtures/raw/prices.json`.
- Acceptable-use policy: <https://novita.ai/legal/acceptable-use-policy> (bans content that "is sexually explicit"). Terms: <https://novita.ai/legal/terms-of-service>.

## Endpoints

| What             | Request                                                                                                                                                                                 | Ecru                                         |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Text (prompt AI) | OpenAI-compatible, base `https://api.novita.ai/openai/v1`, `/chat/completions`                                                                                                          | `llm.yaml`                                   |
| Text model list  | `GET /openai/v1/models` (public); vision in `input_modalities`, name in `display_name`                                                                                                  | `llm.yaml`                                   |
| Image            | `POST /openai/v1/images/generations` (JSON, synchronous), `response_format: url` (24 h) or `b64_json`                                                                                   | `router.toml` top level                      |
| Image layers     | `POST /openai/v1/images/edits` (multipart, `ming-image-0.1-design-layer`: split one image into layers)                                                                                  | not wired (see below)                        |
| Video            | `POST /v3/minimax-en/v2/video_generation` → `{task_id}`                                                                                                                                 | `router.toml` route `MiniMax-H3*`            |
| Video status     | `GET /v3/minimax-en/v2/query/video_generation/{task_id}`: `task.status` queued/running/succeeded/failed/cancelled, video at `task.content.url` (expires), error at `task.error.message` | `router.toml` route poll                     |
| Balance          | `GET /openapi/v1/billing/balance/detail`: decimal strings in 1/10000 USD (`availableBalance`, `cashBalance`, `creditLimit`, …)                                                          | `provider.yaml` `balance` (`divisor: 10000`) |

Auth is `Authorization: Bearer <key>` everywhere. The MiniMax docs write the host as `{api_domain}`; `api.novita.ai` is assumed (the router's built-in spec assumes the same).

**Router spec.** The pinned router ships a built-in `novita` spec whose top level is the generic `/v3/async/<endpoint>` path (all of its models were retired) plus the same MiniMax H3 route. Ecru's `router.toml` replaces it: top level = Ming images (synchronous, like NanoGPT), route = MiniMax H3. Uploads are `data_uri` (documented for `content[].image_url.url`).

**MiniMax H3 input.** The API takes the prompt and the frames as one `content` array (`{type: text, text}`, `{type: image_url, image_url: {url}, role: first_frame|last_frame}`). The router can only pass the whole input through, so the catalog maps the Composer's prompt and frames into it with `x-ecru` item templates ([adding-a-provider.md › Item templates](../adding-a-provider.md#how-the-translation-reads-a-schema)). Text-to-video needs `ratio` (not `adaptive`); with frames the ratio follows the image.

## What Novita sells for media today

| Model                                        | Task                              | Price (USD, 2026-12-07)                                                                                                                           |
| -------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ming-image-0.1-design`                      | text-to-image                     | 2 per million output tokens: 1024×1024 = 16,384 tokens = **0.0328** (documented answer); 2048×2048 ≈ 0.1311 (assumes tokens ∝ pixels, unverified) |
| `MiniMax-H3`                                 | text/image-to-video               | output **0.08/s** (768P), **0.13/s** (2K); input images beyond 5: 0.04 each; reference video input 0.08/s (768P), 0.13/s (2K)                     |
| `MiniMax-H3-Max`                             | text/image-to-video               | output **0.05/s** (480P), **0.08/s** (768P); input images beyond 2: 0.074 each; reference video input 0.0553/s (480P), 0.143/s (768P)             |
| `ming-image-0.1-design-layer`                | layer decoupling                  | not offered in Ecru (not a generation; multipart edits)                                                                                           |
| MiniMax H3 Video Regeneration, H3-Context-IR | 768P→2K re-render, prompt rewrite | not offered (follow-up steps, not generations)                                                                                                    |

Ecru sends at most two frames, so the input-image charge never applies. Reference images/video/audio (`reference_*` roles, a mode that cannot be mixed with frames) are not wired. Billing happens after success; failed or cancelled tasks are free. Neither answer contains a price, so the catalog estimate is the price shown.

**Retired** (Jul–Sep 2026, per Novita's docs and the router's spec notes): Seedream, Kling ≤ 2.6, Vidu, PixVerse, FLUX, Wan, Hailuo 2.3, Seedance, Qwen-Image, upscale and background removal. The `/v3/async/<endpoint>` model pages were removed from docs.novita.ai.

## Text models

`deepseek/deepseek-v4.1-flash` is listed under exactly that id (also a dated `…-1017` variant), so the prompt AI picks it for text tasks (B3). On Novita it also lists `image` input. The package default (`qwen/qwen3.8-flash`, 0.15/0.47 per million tokens) is the cheapest well-known vision model and is used for Describe. The list also contains the two Ming image models as `model_type: chat`; they show up in the model picker but are not meant for prompts. No abliterated/uncensored text models are listed.

## Verified vs. unverified (no key)

| Verified                                                           | Unverified until a key exists                                                                        |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Text model list (live), DeepSeek V4.1 Flash id, vision flags       | Chat completions with the key (`llm.yaml`), streaming                                                |
| MiniMax H3 / H3 Max and Ming request and answer shapes (docs only) | `response_format: url` answer of the image route (docs show only `b64_json`)                         |
| List prices from the public price API                              | 2048×2048 Ming price; `api.novita.ai` as the MiniMax host                                            |
| Router spec check and replay of 4 documented-shape fixtures        | Balance answer and units (docs say 1/10000 USD), key check                                           |
| Partner link format (Fabian's dashboard)                           | Moderation error texts beyond the documented `1026 … sensitive content`; data URI frames in practice |

Paid real test (not run, budget 0): `e2e::real_novita_run` (`#[ignore]`), cheapest settings: one Ming image 1024×1024 (≈ 0.033 USD) and one MiniMax H3 Max text-to-video 480P 5 s (0.25 USD), together ≈ **0.28 USD**.
