# OpenRouter

Provider package: `providers/openrouter/` (`provider.yaml`, `catalog.ts`, `fixtures/`). No `router.toml`: router v0.1.0 ships `providers/openrouter.toml`, so the package says `router_spec: builtin`. Verified on 2026-12-05 against the public API and docs, then with a key: one real image and one real video through the router sidecar (section "Real runs").

## Sources

- Image generation guide: https://openrouter.ai/docs/guides/overview/multimodal/image-generation (Markdown: append `.md`)
- Video generation guide: https://openrouter.ai/docs/guides/overview/multimodal/video-generation
- Docs index for tools: https://openrouter.ai/docs/llms.txt
- Router spec: `providers/openrouter.toml` in https://github.com/jutsuhq/ai-media-router at `v0.1.0`
- Terms: https://openrouter.ai/terms · Sign-up: https://openrouter.ai/sign-up (no affiliate programme found)

## Catalog APIs (public, no key)

| Request                                             | Content                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/images/models`                         | 67 models. `supported_parameters` = union over endpoints, as capability descriptors: `{type: "enum", values}`, `{type: "range", min, max}`, `{type: "boolean"}` (= supported). `input_references` range = how many reference images (`min: 1` = edit-only). Free variants appear as separate `:free` ids (none on 2026-12-05). No prices. |
| `GET /api/v1/images/models/{id}/endpoints`          | Per provider endpoint: `supported_parameters`, `allowed_passthrough_parameters`, `pricing[]` `{billable, unit, cost_usd}`, mostly per token (`input_text`, `output_image`, …), sometimes per image.                                                                                                                                       |
| `GET /api/v1/videos/models`                         | 30 models. `supported_resolutions`, `supported_aspect_ratios`, `supported_sizes`, `supported_durations` (`-1` = auto), `supported_frame_images` (`first_frame`, `last_frame`), `generate_audio`, `seed` (booleans), `pricing_skus`, `allowed_passthrough_parameters`, typed `input_modalities`/`output_modalities`.                       |
| `GET /api/v1/models?output_modalities=image\|video` | General model list; not used.                                                                                                                                                                                                                                                                                                             |

With a key, `images/models` and `videos/models` return byte-identical responses to the keyless calls (67 and 30 models on 2026-12-05), so the catalog needs no key and nothing changes once one is stored.

The capability descriptors are not JSON Schema, so the catalog uses way 3: `providers/openrouter/catalog.ts` builds a JSON Schema per model and hands it to the generic translation. Both lists are loaded through `provider_fetch` (host `openrouter.ai` only); the key is attached when one is stored, but not needed.

### Mapping

- **Images:** `prompt` + every supported parameter (`seed` as integer; `n` left out, one image per job). `input_references` → image slot, items wrapped as `{type: "image_url", image_url: {url}}` (`x-ecru.item`). Tasks: `t2i` unless references are required, `edit` when references are allowed.
- **Videos:** `prompt`, `duration` (enum without `-1`), `resolution`, `aspect_ratio`, `size`, `generate_audio`, `seed`. `supported_frame_images` → one image slot `frame_images` with roles per position and items `{type: "image_url", image_url: {url}, frame_type: "first_frame"|"last_frame"}`. Video input (`input_modalities` has `video`) → `input_references` with `{type: "video_url", video_url: {url}}`; tasks `v2v`, or only `upscale` for upscalers.
- **Prices:** per-second SKUs only. `duration_seconds[_with_audio|_without_audio][_<res>]` in USD, `cents_per_…second…[_<res>]` in cents; an unsuffixed SKU covers resolutions without their own (as the docs state for 720p). Token SKUs (`video_tokens…`), long/reference/continuation SKUs and all image prices are not mapped; such models have no estimate, and video estimates are marked as lower bounds. Exact prices need a key: the response `usage.cost` is what the router records.
- **Content:** OpenRouter publishes no content labels and the schemas have no safety switch, so every model is `filtered` (rule 4) until an override says otherwise.

## Generation (router built-in spec)

- `POST /api/v1/videos` → `202 {id, status: "pending"}`; `GET /api/v1/videos/{id}` until `completed` (`failed`, `cancelled`, `expired`); outputs are `unsigned_urls` and need the key (`download_auth = true`). Body = `{"$merge": input, model}`.
- `POST /api/v1/images` is synchronous; without `response_format` it returns base64 in `data[].b64_json` (`media_type`), cost in `usage.cost`. A failed generation is HTTP 502 and not billed. `response_format: "url"` (signed URL, 24 h) exists but the router does not use it.
- `input_references` accept HTTP(S) URLs or `data:image/...;base64,…`; the router spec has no `[upload]`, so local files need a public URL or a data URI (Phase 4).

### Routing globs: deviation from the handover

The built-in spec sends a slug to `/images` when it matches `image:*`, `*/gpt-image-*`, `*/gemini-*-image*`, `*seedream*` or `black-forest-labs/flux.*`; everything else goes to `/videos`. On 2026-12-05 these globs match only **20 of 67** image models (missing e.g. `recraft/*`, `black-forest-labs/flux-3-*`, `qwen/*`, `x-ai/grok-imagine-image-*`, `google/gemini-nano-banana-*`, `openai/gpt-5.4-image-2`). Ecru therefore always sends `image:<slug>` or `video:<slug>`; the spec's `[[route]] strip_prefix` removes the prefix. The fixtures `image-prefix-route.json` and `video-prefix-route.json` replay this against the built-in spec in `pnpm check:specs`. No own `router.toml` is needed.

## Image prices (facts for Phase 4)

`GET /api/v1/images/models/{id}/endpoints` (free, also keyless) on 2026-12-05, all 67 models, one endpoint each:

- 41 models have a flat `output_image` price per `image` (84 tiers; variants such as `low_1k`, `high_2k`, `768`, `1k`, matching `quality`/`resolution` values), 26 only token prices (`output_image`/`token` 27, `input_image`/`token` 18, `input_text`/`token` 11). Rarer units: `megapixel` (5), `request` (5), `input_reference`/`input_font` per image (4), `input_image` per image (12, often 0).
- Cheapest flat price: `recraft/recraft-v4.1-flash(-v2)` 0.007 USD, `black-forest-labs/flux-3-1-image` 0.0075 (`low_1k`), `flux-3-image-klein` 0.008. Token-priced models can be cheaper (`tencent/hy-image-v3.5-preview` 1.6e-6 USD per output token) but their price per image is only known afterwards (`usage.completion_tokens`; recraft reported 4,175 image tokens for one image).
- Decision: load these lazily for the selected model in Phase 4 (one request, cache with the catalog), map flat `image` tiers to `pricing`, show token-only models without an estimate.

## Real runs (2026-12-05, router v0.1.0)

Router started with its own temporary `--home`, key only in the process environment, budget `limit_usd: 0.4`, `estimated_cost_usd` from the price endpoints on every job. `GET /api/v1/key` was checked before each run (abort above 0.40 USD usage).

| Job                      | Model                                                                                        | Result                                                                                                                                                                                                       | Cost (USD, `GET /api/v1/generation`) |
| ------------------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| Text-to-image            | `image:recraft/recraft-v4.1-flash`, `aspect_ratio: 16:9`                                     | `done` in ~3 s (generation 1.5 s), `b64_json` WebP 1344×768 stored as asset; router cost 0.007 from `usage.cost`                                                                                             | 0.007                                |
| Image-to-video           | `video:tbc/mischief-1`, 3 s, 480p, 16:9, `frame_images` first frame as `data:image/jpeg` URI | `done` in ~17 s (generation 13 s), H.264 MP4 832×480, 3.06 s, no audio; downloaded by the router from `unsigned_urls` with the key (the same URL without key: HTTP 401); router cost 0.015 from `usage.cost` | 0.015                                |
| **Key usage afterwards** |                                                                                              | `GET /api/v1/key` → `usage: 0.022`                                                                                                                                                                           | **0.022**                            |

Why these models: cheapest flat image price (above), and for video the cheapest SKU × minimum duration in `videos/models` (`cents_per_video_output_second_480p: 0.5` × 3 s = 0.015; next: `x-ai/grok-imagine-video-1.5-lite` 0.02 for 1 s).

Findings:

- **Router cost = provider cost.** `usage.cost` in the image response and in the completed video poll equals `total_cost` of `GET /api/v1/generation?id=…`. The generation id comes as header `x-generation-id` (images) or `id` (videos); the router keeps it only in the job trace.
- **`data:` URIs work in `frame_images`** (the router spec notes say this is undocumented). Local start frames therefore need no upload step in Phase 4 as long as they fit into the request.
- **Preflight quirk:** `POST /v1/jobs/preflight` fails for `image:` jobs with "rendering url: template variable `id` is not available" because it renders the video poll step for the synchronous image route. `POST /v1/jobs` works. Ecru must not treat this preflight result as a blocker for OpenRouter images (Phase 4).
- **Pricing labels:** OpenRouter resolves to dated slugs (`recraft/recraft-v4.1-flash-20260923`, `tbc/mischief-1-20261023`) and shows the upstream (`Recraft`, `Ambient`) in the generation record.
- Fixtures `image-t2i-succeeded.json` and `video-i2v-succeeded.json` replay these exchanges (ids, base64 and data URI replaced).

## Open points

- `allowed_passthrough_parameters` (e.g. `moderation`, `watermark`) are not exposed yet.
