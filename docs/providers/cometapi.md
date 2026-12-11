# CometAPI

Provider package: `providers/cometapi/` (`provider.yaml`, `catalog.yaml`, `llm.yaml`, `fixtures/`). Docs: https://apidoc.cometapi.com. **Untested with a real key**: no CometAPI key was available in Phase 10; every fact below comes from public docs, the public model list and the pinned router's built-in spec (checked 2026-12-06, catalog and text API again on 2026-12-11). Settings and onboarding show the package as "Untested with a real key".

## API facts

| Step   | Request                                                                                                        | Notes                                                                                                                                 |
| ------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Auth   | `Authorization: Bearer $COMETAPI_API_KEY`                                                                      |                                                                                                                                       |
| Video  | `POST https://api.cometapi.com/v1/videos` (multipart: `model`, `prompt`, `seconds`, `size`, `input_reference`) | Poll `GET /v1/videos/{id}`; `completed` / `failed` / `error`; output `video_url`. `input_reference` takes public HTTPS URLs only.     |
| Image  | `POST /v1/images/generations` (OpenAI-compatible, synchronous)                                                 | `data[].url` or `data[].b64_json`. Routed by the spec for `gpt-image-*`, `dall-e-*`, `doubao-seedream-*` or the `image:` prefix.      |
| Text   | `POST https://api.cometapi.com/v1/chat/completions` (OpenAI-compatible)                                        | Same key. Used by the prompt AI and the chat (`llm.yaml`), not by the router.                                                         |
| Models | `GET https://api.cometapi.com/api/models`                                                                      | Public, no key: id, name, `model_type`, `features`, pricing; **no input schemas**. `/v1/models` needs a key.                          |
| Schema | `https://apidoc.cometapi.com/api/openapi/…openapi.json`                                                        | Public OpenAPI per model family (Seedance, Veo, images…), list in `https://apidoc.cometapi.com/llms.txt`.                             |
| Key    | none free                                                                                                      | The stats route needs a separate personal access token, so there is no `balance` and no `key_check`: onboarding says "no free check". |

The router (v0.1.0) ships a **built-in `cometapi` spec** with three replay fixtures (`image`, `image-seedream-url`, `videos-multipart`), so the package declares `router_spec: builtin`; `pnpm check:specs` replays them.

## Catalog in Ecru

Static `catalog.yaml`, 29 text-to-image and text-to-video models whose request shape the built-in spec serves as is (`ai-media-router spec show cometapi`, 2026-12-11). Ids come from the public model list (`fixtures/raw/models-public.json`) or the model ids of the public OpenAPI files (`fixtures/raw/openapi/`); fields are a subset of those files (`src/catalog/packages.test.ts` checks both).

- **Images** (`POST /v1/images/generations`): Seedream 5.0 Lite, 4.5 and 4.0 (`doubao-seedream-*`), Seedream 5.0 Pro and 5.5, Grok Imagine Image 2.0 (other ids, so they carry the spec's `image:` prefix, which it strips before sending); GPT Image 2.6 Flare and Sunburst, 2.5 Flare and Sunburst, 2 (`gpt-image-*`, always returned as base64 PNG). Seedream `size` is left to the provider default because its values are not documented per model. OpenAI's retired `gpt-image-1`, `-1.5` and `-1-mini` are left out.
- **Videos** (`POST /v1/videos`, multipart, polled at `GET /v1/videos/{id}`, output `video_url`): Seedance 2.5, 2.0, 2.0 Fast, 2.0 Mini and 1.5 Pro; Veo 3.1 and 3.1 Fast; HappyHorse 1.1 and 1.0; MiniMax H3 and H3 Max; Wan 3.0, 3.0 Prime, 2.7 and 2.6; FLUX 3; Vidu Q3 and Q3 Turbo. `seconds` and `size` follow each family's OpenAPI and size tables.
- **Prices** are CometAPI's own (list price × its discount ratio), per second by `size` tier for videos and per image for images: the cometapi.com model pages on 2026-12-11 (Seedance 2.0 family incl. Mini at $0.036/s 480p and $0.072/s 720p, Veo, Wan, MiniMax H3, Vidu), else the router v0.1.0 price catalog, which cites those pages (Seedance 2.5, HappyHorse 1.1, FLUX 3, Seedream, Grok). MiniMax H3 Max ($0.064/s) and Wan 3.0 Prime ($0.0544/s) publish only a starting price, so their estimates are lower bounds (`floor`). GPT Image models are billed by tokens with no per-image price published, and Seedream 5.5 has no public price: they show no price.
- **Left out:** routes the spec does not wire (Gemini/Nano Banana, FLUX image, Kling, Midjourney, Runway, Grok video), Veo 3 (the Veo OpenAPI documents only Veo 3.1), Sora 2 (no public request schema), Omni (beta, no size control), Vidu Q4 (image input only), Seedance 1.0 Pro and Qwen Image (no public price or fields).
- **Text to video only.** `/v1/videos` takes references as public HTTPS URLs and the spec has no upload; Ecru inlines library references as data URIs, which CometAPI would refuse. Image-to-video needs a router upload path first.
- Content: `filtered`. Requests pass through to the upstream vendors (ByteDance, Google, OpenAI, Alibaba, MiniMax, …), whose filters apply; terms: https://apidoc.cometapi.com/support/terms-of-service.
- Sign-up: partner link `https://www.cometapi.com/?ref=<id>` (`affiliate: true`, id in `config/affiliates.yaml`; affiliate program: 20 % per top-up, Tolt, see [`../affiliates.md`](../affiliates.md)), so Settings and onboarding list CometAPI as recommended.

## Text models (prompt AI and chat)

`llm.yaml`: OpenAI-compatible chat at `https://api.cometapi.com/v1` with the same `COMETAPI_API_KEY`. The model list is the public `GET /api/models`, filtered to `model_type: text` (130 models on 2026-12-11, trimmed copy in `fixtures/raw/llm-models.json`). Its `features` list (`image-to-text`, `text-to-text`, …) has no plain `image` entry that the vision flag reads, and it has no tool flag, so models are not flagged: the default model counts as vision-capable, others can be marked in Settings. Default model: Qwen3.8 Flash Next (`qwen3.8-flash-next`, reads images, $0.12 / $0.38 per million tokens after the discount); chat default: DeepSeek V4.1 Flash (`deepseek-v4.1-flash`). The chat's thinking setting goes out as `reasoning_effort` (the default); a model that refuses it answers 400 and the request is repeated without it.

## First real run (checklist)

1. Store a key, check the Composer lists the models with prices and Settings › Providers lists CometAPI's text models.
2. One prompt-AI request with the default text model (fractions of a cent).
3. One Seedream image (≈ $0.03). Compare the response with the router fixture `image-seedream-url`.
4. One Seedance 2.0 Mini 4 s at 864x496 (≈ $0.15). Save the sanitized debug trace as `fixtures/seedance-mini.json`.
5. One `image:` id (Seedream 5.0 Pro, ≈ $0.04) to confirm the prefixed route, and one non-Seedance video family (e.g. Wan 3.0 4 s at 832x480, ≈ $0.20) to confirm `video_url` on completion.
