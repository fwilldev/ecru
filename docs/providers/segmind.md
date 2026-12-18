# Segmind

Provider package: `providers/segmind/` (`provider.yaml`, `catalog.yaml`, `overrides/`, `fixtures/`). Docs: https://docs.segmind.com. **Untested with a real key**: every fact below comes from Segmind's public docs and public JSON routes and the pinned router's built-in spec (checked 2026-12-08).

## API facts

| Step    | Request                                                    | Notes                                                                                                                                                         |
| ------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth    | `x-api-key: $SEGMIND_API_KEY`                              | https://docs.segmind.com/docs/platform/account-and-billing-apis                                                                                               |
| Submit  | `POST https://api.segmind.com/v2/{slug}` (flat input body) | Returns `request_id`, status `QUEUED`. https://docs.segmind.com/docs/serverless-api/async-inference                                                           |
| Poll    | `GET /v2/requests/{id}/status`                             | `QUEUED` / `PROCESSING` / `COMPLETED` / `FAILED`; `metrics.cost` in credits (= USD). No progress number.                                                      |
| Result  | `GET /v2/requests/{id}`                                    | `images[].url` or `video.url` on `images.segmind.com` (public, no expiry). Failures: HTTP 422 with `error`.                                                   |
| Upload  | `POST https://workflows-api.segmind.com/upload-asset`      | Router's `[upload]` (data URI in, URL out); not re-checked against the current "Segmind Storage" page.                                                        |
| Balance | `GET /v1/get-user-credits`                                 | `{credits, free-credits}`, free; provider.yaml `balance` reads `credits`.                                                                                     |
| Models  | `GET https://api.segmind.com/models`                       | **Public**, no key: `slug`, `name`, `modality`, `category`, `operations`, `popularity_score`, `average_cost`; `limit` ≤ 100 + `offset`; filters as query.     |
| Detail  | `GET https://api.segmind.com/model/{slug}`                 | Public: the list fields plus `parameters_schema` (JSON Schema 2020-12).                                                                                       |
| Pricing | `GET https://api.segmind.com/model/{slug}/pricing`         | Public, but in Segmind's own shapes (`PER_INFERENCE`, `MULTI_KEY_BASED`, `KEYED_PER_SECOND`, `PER_MILLION_TOKENS`, `PER_SECOND` GPU time, …), not Ecru tiers. |

The router (v0.1.0) ships a built-in `segmind` spec without replay fixtures; the package adds `fixtures/seedream-t2i.json` (docs-derived), replayed by `pnpm check:specs`. The spec matches the current async docs.

## Catalog in Ecru

Live (`catalog.yaml`): two sources on the public list (`modality=image`, `modality=video`, `sort=popular`, 100 per page, at most 3 pages, top 200 image / 150 video models, `coming_soon` dropped). `operations` map to tasks per source (`generate` → t2i or t2v, `animate` → i2v, `edit`/`inpaint`/`restyle` → edit, `upscale`, `remove-background`, `lipsync`, `extend`); models whose labels map to nothing get no task. The input schema comes from `detail` (`parameters_schema`) when a model is opened; until then prompt only.

Prices: the list has none (`average_cost` is observed spend, not a price). `overrides/<slug>.yaml` carries the price of 19 flagship models transcribed from the pricing route (`fixtures/raw/pricing.json`): Seedream 4.5 / 5.0 Lite, P-Image, FLUX.1 Schnell, FLUX 3 Text to Image, Nano Banana 2, Grok Imagine Image 2, Seedance 2.0 / 2.0 Fast / 2.0 Mini / 2.5 / 2.5 Flash, Veo 3.1 / 3.1 Fast, Kling 4.0 I2V, Kling 2.5 Turbo, MiniMax H3 Max I2V, LTX 2.5 Pro, Wan 3.0 Video. Other models show no estimate.

Approximations (marked in each override): Seedance tables are per duration × aspect ratio; the override uses the highest per-second rate over the aspect ratios (they differ by up to 4 %) and ignores the cheaper "with input video" rows. Grok Imagine's $0.0135 per edit input image is a per-reference charge. Wan 3.0 also bills input video seconds.

Not priceable with tiers: token-priced models (Nano Banana Pro / 2.1, GPT Image 2), GPU-second models (FLUX.2 Klein, Z-Image Turbo, Qwen-Image), megapixel-priced FLUX.2 Pro.

Editor tools (Editor Pro P7, 2026-12-18): `overrides/editor-*.yaml` replace the schema of five models with their `parameters_schema` from `https://api.segmind.com/model/<slug>` (copies in `fixtures/raw/model-<slug>.json`) and add the editor task: FLUX Fill Pro (Fill; "black areas will be preserved while white areas will be inpainted", $0.0625), Bria Eraser (Remove; "white areas are removed and refilled", $0.04), Bria Expand Image (Expand by `aspect_ratio`, a free string at Segmind; Ecru offers Bria's nine ratios, unverified there; $0.04), Bria Generate Background (Replace background, prompt only; $0.04) and CodeFormer (Restore faces, `scale` fixed at 1; its pricing route answers GPU-time rates without a unit, so no estimate). Prices from `https://api.segmind.com/model/<slug>/pricing`. The five list entries were added to `fixtures/raw/responses.json` from the live list. Not wired: `sam3-image` (its outputs are a "combined preview mask", overlay or per-object masks; whether the preview is a plain b/w mask is undocumented), `bria-gen-fill` (FLUX Fill Pro covers Fill; Bria's polarity is not stated on Segmind).

## Content

`filtered`. The terms' acceptable use agreement (https://www.segmind.com/terms, "Schedule: Acceptable use agreement") bans fraud, abuse and unlawful material but says nothing about sexual content; Segmind does not market adult content. The popular models are vendor models (Google, ByteDance, OpenAI, MiniMax) whose moderation applies: the release notes say `/v2/requests` results "include the moderation fields (`rai_category`, `blocked_side`) for moderation blocks from any provider" (https://docs.segmind.com/docs/platform/release-notes). Some schemas carry their own switches (`safety_tolerance`, Seedance's `skip_moderation`).

## Limits and unverified

- Segmind's schemas give choices as `oneOf: [{const, title}]`, not `enum`; Ecru's translation only reads `enum`, so aspect ratio, resolution and duration choices land in Advanced as free fields with the default (prices still pick the default tier).
- `x-ui-metadata.hidden` / `advanced` in the schemas are not read.
- Upload host `workflows-api.segmind.com` (router built-in) not verified against the current docs.
- Sign-up: https://www.segmind.com/ (console sign-in). Affiliate program exists (https://docs.segmind.com/docs/platform/referrals), not evaluated.

## First real run (checklist)

1. Store a key: onboarding reads the balance.
2. One P-Image ($0.005): save the sanitized trace as `fixtures/p-image-t2i.json`.
3. One Seedream 4.5 edit with a library image ($0.04): confirms the upload path.
