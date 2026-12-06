# NanoGPT

Provider package: `providers/nanogpt/` (`provider.yaml`, `router.toml`, `catalog.ts`, `catalog.yaml` with the quotes only, `llm.yaml`, `overrides/`, `fixtures/`). Docs: https://docs.nano-gpt.com (index for tools: https://docs.nano-gpt.com/llms.txt; every page also as Markdown with `.md`). Checked on 2026-12-05 against the public docs, the public model lists and the keyless quote endpoints, then with a key: one real text-to-image, edit and image-to-video run through the router (section "Real runs").

## Sources

| Topic                          | Page                                                                                                                                                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Image API overview             | https://docs.nano-gpt.com/api-reference/image-generation                                                                                                                                                     |
| Generate images (normalized)   | https://docs.nano-gpt.com/api-reference/endpoint/image-api-generate                                                                                                                                          |
| Image generation (OpenAI API)  | https://docs.nano-gpt.com/api-reference/endpoint/image-generation-openai                                                                                                                                     |
| Image edits                    | https://docs.nano-gpt.com/api-reference/endpoint/image-edits                                                                                                                                                 |
| Image model lists              | https://docs.nano-gpt.com/api-reference/endpoint/image-models, https://docs.nano-gpt.com/api-reference/endpoint/image-api-models, https://docs.nano-gpt.com/api-reference/endpoint/image-api-model-endpoints |
| Video generation               | https://docs.nano-gpt.com/api-reference/endpoint/video-generation, guide https://docs.nano-gpt.com/api-reference/video-generation                                                                            |
| Video status, content, recover | https://docs.nano-gpt.com/api-reference/endpoint/video-status-unified, https://docs.nano-gpt.com/api-reference/endpoint/video-content, https://docs.nano-gpt.com/api-reference/endpoint/video-recover        |
| Video model list               | https://docs.nano-gpt.com/api-reference/endpoint/video-models                                                                                                                                                |
| Balance, usage                 | https://docs.nano-gpt.com/api-reference/endpoint/check-balance, https://docs.nano-gpt.com/api-reference/endpoint/usage                                                                                       |
| Rate limits, webhooks          | https://docs.nano-gpt.com/api-reference/miscellaneous/rate-limits, https://docs.nano-gpt.com/api-reference/miscellaneous/webhooks                                                                            |
| Reference image call           | https://github.com/myonmu0/ComfyUI-NanoGPT_ImageGeneration (`nodes.py`, commit `f62417f`, 2026-04-09): `POST https://nano-gpt.com/api/v1/images/generations`, `imageDataUrl`, reads `data[0].b64_json`       |
| Text models (prompt AI)        | https://docs.nano-gpt.com/api-reference/endpoint/models (`llm.yaml`, Phase 5)                                                                                                                                |

## API facts

Hosts: `https://api.nano-gpt.com/api` ("direct API host") and `https://nano-gpt.com/api` ("website host, for IPv6-only clients"); both serve the same routes. Ecru's router spec and catalog use `api.nano-gpt.com`, the prompt AI (`llm.yaml`) keeps `nano-gpt.com/api/v1`. Both hosts are in `provider.yaml` `hosts`.

| Step                 | Request                                                                                                                        | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth                 | `x-api-key: <key>` or `Authorization: Bearer <key>`                                                                            | Both documented for the image routes; status, balance and recover document `x-api-key`. The spec sends `x-api-key` everywhere. A malformed key answers `401 malformed_api_key` ("API keys must be UUID v4 strings"); `sk-nano-<uuid>` and a bare UUID both pass the format check.                                                                                                                                                                                                        |
| Free key check       | `GET /api/v1/usage?group_by=day`                                                                                               | Aggregate spend of the key; spends nothing (`[auth_check]`).                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Images (sync)        | `POST /api/v1/images/generations` `{model, prompt, n, size, response_format, imageDataUrl(s), maskDataUrl, …model fields}`     | Synchronous. `data[]` with `b64_json` (default) or `url` (`response_format: "url"`, signed, 24 h, falls back to `b64_json` when presigning fails), plus `cost`, `paymentSource`, `remainingBalance` (USD), `requestId`. Real: `url` items also carry `storageKey`; the base64 answer has no MIME type and was JPEG for `minimax-image-01`, so the spec asks for URLs (the download's Content-Type is right). Errors: HTTP 400/402 with `{error, message}` or `{error: {message, code}}`. |
| Images (normalized)  | `POST /api/v1/images` `{model, prompt, n, resolution, aspect_ratio, quality, seed, input_references}`                          | Recommended for new integrations; `input_references` take URLs, data URLs or `{type: image_url, image_url: {url}}`; must not be mixed with `imageDataUrl(s)` (`conflicting_image_inputs`). **The response shape is not documented**, so Ecru uses the OpenAI-compatible route above.                                                                                                                                                                                                     |
| Image edits          | `POST /api/v1/images/edits` (alias `/edit`), multipart (`image`, `image[]`, `mask`) or JSON (`imageDataUrl(s)`, `maskDataUrl`) | Same response conventions. Not needed: the generations route takes the same `imageDataUrl(s)` (the ComfyUI reference does exactly that).                                                                                                                                                                                                                                                                                                                                                 |
| Video submit (async) | `POST /api/generate-video` `{model, prompt, …model fields, imageDataUrl / imageUrl, videoDataUrl, …}`                          | HTTP 202 `{runId, id, requestId, status: "pending", model, cost, paymentSource, eventsUrl, statusTransport}`; `runId` = `id` = `vid_…`. `cost` is a pre-charge; "duration-based billing is assessed after completion" (real run: the pre-charge 0.02 was the final price). A prompt is required even for models whose `input_modalities` list no text (P-Video image-to-video: `400 P-Video requires a prompt`). Unknown keys are ignored. Optional `callback_url` (signed webhook).     |
| Video status         | `GET /api/video/status?requestId=<runId>`                                                                                      | Only the creating account (key) can read it; others get 404. Real shape below. Status values `IN_QUEUE`, `IN_PROGRESS`, `COMPLETED`, `FAILED`, `CANCELED` (prose) or `queued`/`processing`/`completed`/`failed`/`cancelled`/`unknown` (OpenAPI). Failure: `error`, `isNSFWError`, `userFriendlyError`.                                                                                                                                                                                   |
| Video content        | `GET /api/generate-video/content?runId&model[&variant][&expires&sig]`                                                          | The URLs in status responses; signed for 24 h, then the key is needed. NanoGPT keeps stored videos about a day.                                                                                                                                                                                                                                                                                                                                                                          |
| Video recover        | `GET /api/generate-video/recover?limit=…`                                                                                      | The key's recent runs (`runId`, `model`, `status`, `createdAt`); 20 requests/min per IP. Not used by Ecru (the router keeps its own job list).                                                                                                                                                                                                                                                                                                                                           |
| Balance              | `POST /api/check-balance` (`x-api-key`)                                                                                        | `{usd_balance: "129.46956147", nano_balance, nanoDepositAddress}` (decimal strings). Ecru reads `/usd_balance`.                                                                                                                                                                                                                                                                                                                                                                          |
| Usage                | `GET /api/v1/usage[?from&to&group_by]`                                                                                         | Aggregates per day/model for the key, 30 days by default. Used only as the free key check.                                                                                                                                                                                                                                                                                                                                                                                               |
| Image models         | `GET /api/v1/image-models?detailed=true` (public)                                                                              | 273 models on 2026-12-05. `supported_parameters` as value lists (`resolutions`, `aspect_ratio`, `quality`, …), `max_input_images`, `input_image_constraints`, `capabilities {image_generation, image_to_image, inpainting, nsfw}`, `pricing` (below), `owned_by`, `tags`.                                                                                                                                                                                                                |
| Image models (new)   | `GET /api/v1/images/models` (public), `GET /api/v1/images/models/{id}/endpoints`                                               | Same 273 models with the same fields plus `endpoints`/`supports_streaming`. The endpoint metadata has OpenRouter-style `pricing[]` (`{billable, unit, cost_usd, resolution}`) and `input_reference_constraints`.                                                                                                                                                                                                                                                                         |
| Video models         | `GET /api/v1/video-models?detailed=true` (public)                                                                              | 232 models. `supported_parameters.parameters` are UI descriptors (`select` with `options`, `switch`, `number` with `min`/`max`/`step`, `text`, `array`, `aliases`, `max_items`, `showWhen`), `capabilities {text_to_video, image_to_video, video_to_video, audio_input, audio_generation, nsfw, …}`, `pricing` (below).                                                                                                                                                                  |
| Quotes (free)        | `POST /api/estimate-image-cost`, `POST /api/estimate-video-cost` (keyless)                                                     | Not in the docs index; the image list names the image one as `pricing.quote_endpoint`. Image: flat body `{model, prompt, size, nImages, imageDataUrl(s)}`, `nImages` is required ("Missing required parameters"). Video: `{model, settings: {duration, resolution, …}}`; flat fields are ignored. Answer `{cost, baseCost, discountApplied, discountUsd}`.                                                                                                                               |

Delivery, idempotency, uploads:

- **Results:** images arrive inline (base64) or as signed URLs (24 h); videos as signed content URLs (24 h, no key needed) or provider URLs that may expire sooner. The router downloads them immediately.
- **References:** NanoGPT has no upload endpoint for the API. Images go in as base64 data URLs (`imageDataUrl`, `imageDataUrls`, `maskDataUrl`; the OpenAI-compatible route asks for ≤ 4 MB, the image routes check 30 MB per image), videos and audio as `videoDataUrl`/`audioDataUrl` or public HTTPS URLs. `imageAttachmentId`/`videoAttachmentId` are web-app only (`400 attachment_id_not_supported`).
- **Idempotency:** none documented for generation requests. A retried submit is a second job.
- **Errors:** `{error: {message, type, code}, code}` on the image routes, `{error: int, message}` in the OpenAPI, `error.message` on video. 402 = insufficient balance.

### Video status: the real shape

The docs show two shapes: `data.status` (`COMPLETED`) with `data.output.video.url` in the prose and code examples, a flat `status`/`videoUrl` in the OpenAPI schema. The real answer (2026-12-05) is the nested one, with extra aliases and no cost:

```json
{
  "data": {
    "status": "COMPLETED",
    "request_id": "vid_…",
    "output": {
      "video": {
        "url": "/api/generate-video/content?runId=vid_…&model=…&variant=video-0&expires=…&sig=v2.…"
      },
      "videoUrls": ["…"],
      "expiresAt": "2026-12-06T18:11:19.956Z"
    },
    "videoUrl": "…",
    "video_url": "…"
  }
}
```

The content URL is **relative** and signed (24 h); the router joins it to `base_url` (`https://api.nano-gpt.com`, without `/api` for that reason). The spec reads `status = "/data/status"` (success `COMPLETED`, failure `FAILED`/`CANCELED`/`CANCELLED`), outputs `/data/output/video/url`, errors `/data/userFriendlyError`, `/data/error`. Intermediate states were not captured (the trace keeps the last poll); any other value keeps the job running.

## Router spec (`providers/nanogpt/router.toml`, router v0.1.0)

- **Images** are the top-level steps: `[submit]` to `/api/v1/images/generations` with `{"$merge": input, model, response_format: "url"}`, `outputs = ["/data"]` (URLs) plus `outputs_base64 = ["/data/*"]` (`{b64_json}`, the fallback, labelled PNG), `cost = "/cost"`. No `[poll]`.
- **Videos** use the model prefix `video:` (`[[route]] strip_prefix`): submit `/api/generate-video` (capture `/runId`, pre-charge `/cost`), poll `/api/video/status?requestId={{id}}` (status pointer as above; the poll has no cost, the submit's pre-charge stays). Model ids of the two lists never collide, but an explicit prefix keeps routing independent of naming, like Ecru's OpenRouter ids.
- **Uploads:** `[upload] type = "data_uri"`: the router turns `{{asset:…}}` into a data URI itself, so Ecru's core needs no inlining for NanoGPT (unlike OpenRouter, whose built-in spec has no `[upload]`).
- **Preflight works for image jobs** (unlike OpenRouter's `image:` route): the image steps have no poll step that would need `{{id}}`. `e2e::nanogpt_jobs_preflight_through_the_real_router` checks T2I, edit and I2V preflight and the data-URI upload against the pinned router.
- `[errors]` reads `/error/message`, `/message`, `/error`; `[errors.kinds]` maps content-policy and balance wording.
- Everything used exists in router v0.1.0; no workaround in the core was needed.

`pnpm check:specs` replays 8 fixtures. From the real run (sanitized job traces): `t2i-url`, `t2i-b64` (first run, base64 answer), `edit-one-ref`, `i2v-succeeded`. From the docs: `image-rejected` (HTTP 400), `t2v-succeeded` (with intermediate states), `video-failed`, `upload` (data URI).

## Catalog in Ecru (`catalog.ts`)

Neither list is JSON Schema (image parameters are value lists, video parameters UI descriptors, prices a dozen shapes), so the package uses way 3 like OpenRouter: `catalog.ts` builds a JSON Schema per model and hands it to the generic translation. Both lists are public; the key is attached when stored but not needed. Cached 24 h like every script catalog; Refresh reloads.

- **Images:** `prompt` (unless the model takes no text: upscalers, background removal), `size` from `resolutions` (default: the first value, so the price tier is always known), every value list (`aspect_ratio`, `quality`, `output_format`, `rendering_speed`, `background`, …) as an enum, `{values, default}` as an enum, `{min, max}` as a number, `seed`, `negative_prompt`. References: `imageDataUrls` (array, `max_input_images`) or `imageDataUrl` (one), `maskDataUrl` for inpainting. Tasks: `upscale` (id), `t2i` unless edit-only (`/edit`, `-edit`, kontext), `edit` when `image_to_image`.
- **Videos:** id `video:<id>`; always a `prompt` (required for text- and image-to-video); every parameter by type (numeric `duration` options become an integer enum so the duration control and per-second prices apply; the API takes `duration` as string or integer). Media parameters by name (`*image*`, `*video*`, `*audio*`), mapped to their `*DataUrl` alias because the router sends data URIs (`imageUrl` → `imageDataUrl`, `lastImageUrl` → `lastImageDataUrl`, `videoUrl` → `videoDataUrl`); `last`/`end` → end frame, `reference*` → references. Models with `image_to_video` but no listed image field get `imageDataUrl` (start frame); likewise `videoDataUrl`, `audioDataUrl`. Tasks from the capability flags (`upscale`, `video-extend` and `lip-sync` by id).
- **Family:** `owned_by` (`flux`, `kling`, `wan`, `openai`, …) groups the Composer's model picker.
- **Prices:**
  - Images: `per_image` by `size` value (`1024*1024` and `1024x1024` are matched), one flat price, or per `rendering_speed`. Reference surcharge from `per_image_with_references` (replaces the price once a reference is given), `extra_reference_image_per_output` and `included_reference_images` → `Pricing.references`. Token billing (`actual_usage`), megapixel bands and other keys mark the estimate as a lower bound; `starting_at` alone gives an "at least" price.
  - Videos: `per_second_by_resolution`, `per_second`, `with_audio_`/`without_audio_per_second_by_resolution` (by the model's audio switch), `per_duration` (per request), `per_video`; anything else (minimum billable seconds, reference-video rates, multipliers, modes) marks a lower bound; a `minimum` alone gives an "at least" price.
  - Distribution on 2026-12-05: 447 of 505 models priced, 119 of them as lower bound, 10 with a reference surcharge.
- **Exact prices:** the free quotes (`catalog.yaml`, `match: "video:*"` with `strip_prefix` for videos, the image quote for the rest). The Composer and Character Studio replace `{{asset:…}}` by the router's upload result (here the data URI) before quoting, so references are priced. Checked against the catalog math: `minimax-h3/image-edit` 0.03 (one reference) / 0.04 (three), `flux-2-turbo` 0.04 / 0.056 (two references), `wan-25` 5 s 480p 0.30, 10 s 1080p 1.80, `pixverse-v6` 1 s 360p without audio 0.025.

### Content level (decided per the Phase 6 brief, like SpicyAPI)

NanoGPT's own markers are `capabilities.nsfw` ("Whether the model is uncensored / NSFW-capable", image list docs), the tags `spicy` and `nsfw`, and words in ids and names.

| Rule (handover B priority)                                                                                                              | Level        | Image | Video |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ----- | ----- |
| 1. Package override `overrides/adult-markers.yaml`: `*hentai*`, `*sfwnsfw*` (adult markers the word rule misses)                        | `explicit`   | 2     | 0     |
| 2. `spicy`/`uncensored`/`nsfw`/`explicit` as a word in id or name, or the tag `spicy`                                                   | `explicit`   | 3     | 12    |
| 2. `capabilities.nsfw: true` (the route does not filter; also on Recraft, Seedream, Wan, Topaz) → mapped like SpicyAPI's `unrestricted` | `permissive` | 32    | 72    |
| 4. No marker: NanoGPT passes requests to upstream providers that filter                                                                 | `filtered`   | 236   | 148   |

The `nsfw` tag mirrors the flag and sits on mainstream models (Recraft vector models, Seedream 5 Pro), so `catalog.ts` drops it before the generic explicit-word rule sees the tags. Total 505 usable models: explicit 17, permissive 104, filtered 384.

## Real runs

`cargo test -- --ignored real_nanogpt_run` (key in `NANOGPT_API_KEY`, `ECRU_SPENT_USD` = earlier spend of the phase) quotes each step for free, stops before 80 % of 0.10 USD, prints the balance before and after and saves traces (`ECRU_TRACE_OUT`) and outputs (`ECRU_RUN_OUT`).

| Run (2026-12-05)  | Step              | Model and input                                                     | Result                                                     | Cost = quote (USD) |
| ----------------- | ----------------- | ------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------ |
| 1 (Hermes)        | Text-to-image     | `krea-2/turbo`, `size: square`                                      | done, 7.9 s, PNG 512×512 (base64 answer)                   | 0.002              |
| 1                 | Edit, 1 reference | `minimax-image-01`, `size: 1024*1024`, T2I result as `imageDataUrl` | done, 32 s, 1024×1024 (JPEG bytes stored as `.png`)        | 0.005              |
| 1                 | Image-to-video    | `video:pruna-ai/p-video/image-to-video`, 1 s, 720p, no prompt       | **failed at submit**: HTTP 400 "P-Video requires a prompt" | 0                  |
| 2 (after the fix) | Text-to-image     | as above, `response_format: url`                                    | done, 9.4 s, `image/png` 512×512                           | 0.002              |
| 2                 | Edit, 1 reference | as above                                                            | done, 32.9 s, `image/jpeg` 1024×1024                       | 0.005              |
| 2                 | Image-to-video    | as above plus a prompt                                              | done, 17.6 s, `video/mp4` 960×960                          | 0.02               |

Balance: 5.04838039 → 5.04138039 (run 1) → 5.01438039 (run 2); total 0.034 USD, exactly the router's recorded costs and the free quotes.

## Quirks and open points

- **List price vs quote:** for the three real jobs list price, quote and charge were identical. For `hidream` the list (and its `/endpoints` pricing) says 0.0153 for every size, the quote 0.04 (1024×1024, 768×1360) or 0.05 (512×512); not charged yet (no extra spend). Ecru sends the quote as `estimated_cost_usd`, so the budget errs on the high side.
- **Normalized image route** `POST /api/v1/images`: its response is still undocumented and was not tried (a success costs money); the OpenAI-compatible route is proven.
- The quote endpoints are not in the docs index and may change without notice; a failing quote leaves the catalog estimate in place.
- Data URIs make requests large; images above ~4 MB may be refused by the OpenAI-compatible route (hint in `[errors.hints]`). **Large references (Phase 9):** provider.yaml `references.max_inline_bytes: 4194304`; larger images are sent as a JPEG of the largest long side (2048 … 512 px) that fits, made with ffmpeg in the core (without ffmpeg the router's 512 px preview), and the Composer marks them. Background removal (`bria/rmbg-3`) is a Tools-page tool (`overrides/background-removal.yaml`).
- `reference_images`/`last_image` fields typed `text` take one value in Ecru (a data URI); whether NanoGPT accepts data URIs there (instead of public URLs) is unverified.
- No idempotency key: the router's retry policy decides whether a failed submit is repeated.
- LoRA fields (`loras`, `lora_url_1…3`) are left in Advanced; Phase 7.
- Invitations/affiliate (handover G): not touched in this phase.
