# Vercel AI Gateway

Provider package: `providers/vercel/` (`provider.yaml`, `catalog.yaml`, `overrides/`, `llm.yaml`, `fixtures/`). Docs: https://vercel.com/docs/ai-gateway. **Untested with a real key**: every fact below comes from Vercel's public docs, its public model list and the pinned router's built-in spec (checked 2026-12-08).

## API facts

| Step    | Request                                                                             | Notes                                                                                                                                                                                                                                    |
| ------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth    | `Authorization: Bearer $AI_GATEWAY_API_KEY`                                         | https://vercel.com/docs/ai-gateway/sdks-and-apis/rest-api                                                                                                                                                                                |
| Video   | `POST https://ai-gateway.vercel.sh/v4/ai/video-model/start`, then `POST …/status`   | The AI SDK's wire format (no public REST reference; the router took it from `@ai-sdk/gateway`). Status `pending` / `completed` / `error`; `videos[]` entries are `{type: url, url}` or inline base64. Gateway download URLs live 10 min. |
| Images  | `POST https://ai-gateway.vercel.sh/v1/images/generations` (synchronous, `b64_json`) | https://vercel.com/docs/ai-gateway/modalities/image-generation/openai. Edits go to `/v1/images/edits` (multipart), not wired in the router.                                                                                              |
| Balance | `GET /v1/credits`                                                                   | `balance` in USD (decimal string); free. provider.yaml `balance`, also onboarding's key check.                                                                                                                                           |
| Models  | `GET /v1/models`                                                                    | **Public, no key** (531 items, types `language`, `image`, `video`, `embedding`, …). No input schemas; prices in Vercel's own shapes.                                                                                                     |
| Chat    | `POST /v1/chat/completions` (OpenAI-compatible)                                     | `llm.yaml`; image input in `/modalities/input`.                                                                                                                                                                                          |

Inputs: inline base64 references push the persisted start request past its 300 KiB cap (HTTP 413), so the router has no `[upload]`; reference images must be hosted URLs (library assets need a provider that hosts them).

## Catalog in Ecru

Live: two sources over the public `/v1/models` (no key needed), each filtered by `type`.

- **Images (22 on 2026-12-08):** only makers whose ids the built-in route globs send to `/v1/images/generations` (`openai/gpt-image-*`, `bfl/*`, `bytedance/seedream-*`); FLUX.1 Fill dropped (needs image + mask). Text-to-image only, schema `prompt` + `size`.
- **Videos (33):** all video models except Topaz upscalers and Kling motion control (needs a driving video). Schema from `defaults` (prompt, `frameImages` with first/last frame roles, `duration`, `aspectRatio`, `resolution`, `generateAudio`, `seed`); `overrides/10-*.yaml` narrow `-t2v`, `-i2v`, `-r2v` ids, `20-*.yaml` set durations/resolutions for Veo, Grok Imagine, Kling 2.x and Wan 2.5 from https://vercel.com/docs/ai-gateway/modalities/video-generation/text-to-video.
- **Prices:** transcribed from the list's `pricing` into `overrides/price-*.yaml` where one input field selects the tier (flat per-image prices; per-second by `resolution` for Veo 3.1, Wan 2.6/2.7, Grok Imagine Video). No Ecru price for token-priced models (GPT Image, Seedance 2.x, MAI), mode-priced Kling (`std`/`pro` is a provider option) or models the list shows without a price (FLUX.2, FLUX 3 video): Vercel bills them, Ecru shows no estimate.
- Text models: `llm.yaml`, default `alibaba/qwen3.7-flash` (cheapest well-known vision model, USD 0.03 / 0.13 per million tokens).

## Content

`filtered`. The acceptable-use policy (https://vercel.com/legal/acceptable-use-policy) forbids to "promote, publish, store, share content … that is offensive, obscene, graphic or violent, … sexually exploitative", and requests run on the upstream vendors (Google, ByteDance, OpenAI, …), whose filters apply.

## Unverified / gaps

- Image route globs in the built-in spec miss Vercel image models that `/v1/images/generations` serves per the docs (e.g. `spacexai/grok-imagine-image`, Recraft, MAI, Muse, MiniMax H3 Image); they are filtered out rather than sent to the video endpoint. Adding `recraft/*`, `spacexai/grok-imagine-image*`, `microsoft/mai-image-*`, `meta/muse-image-*`, `minimax/*-image*` to the route would make them usable.
- Video input wire shape (`image: {type: url, url}`) comes from the router's reading of the SDK source; not seen in a real request.
- Prices are copies of the list on 2026-12-08 and go stale; Seedream 5.x and FLUX 3 Image have size tiers the flat price ignores.
- Sign-up: https://vercel.com/signup (free tier with monthly credits on a subset of models, https://vercel.com/docs/ai-gateway/pricing).

## First real run (checklist)

1. Store a key: onboarding reads `/v1/credits`.
2. One FLUX 3 Image Klein image ($0.009); save the sanitized trace as `fixtures/flux-3-klein-t2i.json`.
3. One Grok Imagine Video 1.5 Lite 480p 1 s from a hosted image URL ($0.02): confirms `frameImages`.
