# OpenRouter

Provider package: `providers/openrouter/` (`provider.yaml`, `catalog.ts`, `fixtures/`). No `router.toml`: router v0.1.0 ships `providers/openrouter.toml`, so the package says `router_spec: builtin`. Verified on 2026-12-05 against the public API and docs; **no key yet**, so nothing was generated.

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

## Open points

- Key needed to verify a real job, the image `usage.cost` and the `unsigned_urls` download.
- Image prices: one `/endpoints` request per model (67) or a price table; deferred.
- `allowed_passthrough_parameters` (e.g. `moderation`, `watermark`) are not exposed yet.
