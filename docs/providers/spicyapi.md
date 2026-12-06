# SpicyAPI

Provider package: `providers/spicyapi/` (`provider.yaml`, `router.toml`, `catalog.yaml`, `overrides/`, `fixtures/`). Docs: https://docs.spicyapi.ai (API host `api.spicyapi.ai`; `spicyapi.com` is unrelated). Verified on 2026-12-05 against router v0.1.0.

## API facts (native task API)

| Step    | Request                                                                                                                                      | Notes                                                                                                                                                                                         |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth    | `Authorization: Bearer $SPICYAPI_API_KEY`                                                                                                    | Free check: `GET /api/v1/chat/credit` (`[auth_check]`).                                                                                                                                       |
| Quote   | `POST /api/v1/jobs/quote` `{model, input}`                                                                                                   | Free, no task, no hold. Returns `quoteId`, `estimatedCost` (= `maxCharge`, USD decimal string), `unit`, `quantity`, `expiresAt` (5 min).                                                      |
| Create  | `POST /api/v1/jobs/createTask` `{model, input, quoteId, expectedCost}`                                                                       | HTTP `202`, body `code: 200`, `data.taskId` (`job_…`), `data.estimatedCost` (the hold). Header `Idempotency-Key` (≤ 128 chars, 24 h, tied to the API key and the request).                    |
| Status  | `GET /api/v1/jobs/recordInfo?taskId=…`                                                                                                       | `data.state`: `queued`, `running`, `succeeded`, `failed`, `expired`, (`canceled`, historical only). `data.cost` + `data.settled`. Failure: `errorCode` (closed set of nine) + `errorMessage`. |
| Outputs | `data.output.assets[].url`                                                                                                                   | Signed, ~20 min, fetched **without** credentials. Text endpoints answer in `data.output.text` instead.                                                                                        |
| Upload  | `POST /api/v1/common/upload-url` `{contentType, bytes}` → `PUT uploadUrl` with the ticket's `headers` → `POST /api/v1/files/{fileId}/commit` | Commit returns `data.uri` = `spicy://f/<fileId>`, valid one day. No filename field. Images ≤ 10 MiB, video/audio ≤ 90 MiB, LoRA `.safetensors` ≤ 2 GiB.                                       |
| Catalog | `GET /api/v1/models?modality=image\|video\|audio\|text&includeSchema=1&includeExamples=1`, `GET /api/v1/models/{model}`                      | Not paginated. Public, keyless variant for evaluation only: `GET /console/v1/catalog/models`.                                                                                                 |

Errors use the envelope `{code, msg, request_id}` (business `code` 200 = ok), also on non-2xx HTTP.

## Native API vs compatibility layer

The handover expected a kie-like "compatibility layer" (`/jobs/recordInfo`) next to a separate native API. In reality `createTask`/`recordInfo` **is** the native API (kie-shaped paths under `/api/v1/jobs/`), and quotes are a separate free call. The compatibility endpoints are the OpenAI/Anthropic/Gemini text routes and OpenAI Videos (`POST /v1/videos`); those price at acceptance and reject `quoteId`/`expectedCost`.

Decision: the spec uses the native API exactly as the handover wanted: `[prepare]` = quote, `[submit]` = createTask with `quoteId` + `expectedCost`, `Idempotency-Key` = the router's per-job `{{uuid}}`. Every feature used (`prepare`, step `headers`, `put` upload with `put_headers` and `complete`, `[errors.kinds]`, `[errors.hints]`, `ttl_secs`, `usage`) exists in router v0.1.0 (`src/providers/spec.rs`).

### Deviations worth knowing

- **No status pointer in `[poll]`.** A `succeeded` task may still list an asset with `pending: true` and no `url` while it is copied into storage. With `status = "/data/state"` the router would fail such a job ("finished, but outputs matched no media"). Without a status pointer the job finishes when an asset `url` appears and fails when `errorCode` appears (`failed`, `expired`). Fixture `t2i-pending-asset` guards this. Cost: the router shows "no outputs yet" instead of the provider state while running, and a task whose assets all end `unavailable` would keep polling until the router gives up.
- **Upload format** is a presigned PUT plus commit, not multipart: mapped to router `type = "put"` with `complete`. The router sends the signed `Content-Type` and `Content-Length` from the ticket; verified for real.
- **The router never sees the quote price as its estimate.** Budgets need `estimated_cost_usd` on `POST /v1/jobs`; Ecru must take it from its own quote (Phase 3/4: call quote via `provider_fetch` before generate, or use the catalog price). The provider still refuses to charge more than the quote.

## End-to-end test (2026-12-05)

Router started with its own temporary home, key only in the process environment:

```sh
node scripts/fetch-router
HOME_DIR="$(mktemp -d)"; mkdir -p "$HOME_DIR/providers"
cp providers/spicyapi/router.toml "$HOME_DIR/providers/spicyapi.toml"
export SPICYAPI_API_KEY="…"   # from the key store; never in files or history
src-tauri/binaries/ai-media-router-aarch64-apple-darwin --home "$HOME_DIR" serve --bind 127.0.0.1:8797
```

`GET /v1/keys` reports `SPICYAPI_API_KEY` with `source: environment`; `POST /v1/providers/spicyapi/test_key` → `accepted`.

```sh
R=http://127.0.0.1:8797
curl -s -X PUT $R/v1/budgets -H 'Content-Type: application/json' \
  -d '{"name":"ecru-phase2","limit_usd":0.9}'
```

Prices were checked first with free quotes directly against SpicyAPI:

```sh
curl -s -X POST https://api.spicyapi.ai/api/v1/jobs/quote \
  -H "Authorization: Bearer $SPICYAPI_API_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"openai/gpt-image-2/text-to-image","input":{"prompt":"a red paper lantern on a wooden table, soft window light, photo","quality":"low","resolution":"1k","aspect_ratio":"16:9"}}'
# estimatedCost "0.00304", unit per_image
```

### 1. Text-to-image

```sh
cat > job-img.json <<'EOF'
{"provider":"spicyapi","model":"openai/gpt-image-2/text-to-image",
 "input":{"prompt":"a red paper lantern on a wooden table, soft window light, photo","quality":"low","resolution":"1k","aspect_ratio":"16:9"},
 "budget":"ecru-phase2","estimated_cost_usd":0.00304}
EOF
curl -s -X POST $R/v1/jobs/preflight -H 'Content-Type: application/json' -d @job-img.json   # ready: true
curl -s -X POST $R/v1/jobs -H 'Content-Type: application/json' -d @job-img.json            # -> {"id": "<job>", "status": "running"}
curl -s "$R/v1/jobs/<job>?wait_secs=50"
```

Result: `done`, cost **0.00304 USD** (settled), ~24 s end to end (provider: 21 s), PNG 1344×768.

### 2. Image-to-video with that image as start frame

The library asset is referenced as `{{asset:<id>}}`; the router uploads it through `[upload]` and puts the `spicy://f/…` URI into `image_url`. The upload alone can be tested for free with `POST $R/v1/assets/<asset>/upload {"provider":"spicyapi"}`.

```sh
cat > job-vid.json <<'EOF'
{"provider":"spicyapi","model":"pixverse/v6/image-to-video",
 "input":{"prompt":"the lantern flame flickers, slow push-in","image_url":"{{asset:<asset id of the PNG>}}","duration_seconds":1,"resolution":"360p","generate_audio":false},
 "budget":"ecru-phase2","estimated_cost_usd":0.0222}
EOF
curl -s -X POST $R/v1/jobs/preflight -H 'Content-Type: application/json' -d @job-vid.json   # "1 file(s) to upload"
curl -s -X POST $R/v1/jobs -H 'Content-Type: application/json' -d @job-vid.json
curl -s "$R/v1/jobs/<job>?wait_secs=50"
```

Result: `done`, cost **0.0222 USD** (settled), ~29 s end to end including the upload (provider: 23 s), H.264 MP4 640×360, 1.04 s.

### Spend

| Task                                                                   | Model                                              | Cost (USD)        |
| ---------------------------------------------------------------------- | -------------------------------------------------- | ----------------- |
| Text-to-image                                                          | `openai/gpt-image-2/text-to-image` (low, 1k, 16:9) | 0.00304           |
| Image-to-video                                                         | `pixverse/v6/image-to-video` (1 s, 360p, no audio) | 0.0222            |
| Fixture task (unreachable `image_url`, `failed` / `generation_failed`) | `pixverse/v6/image-to-video`                       | 0 (hold released) |
| **Total**                                                              |                                                    | **0.02524**       |

Matches the account balance difference before/after and `GET /api/v1/jobs` (`settled: true` on all three).

Why these models: cheapest per job in the catalog on that day. `gpt-image-2` low starts at 0.001816 (1:3), 16:9 is 0.00304 and a usable start frame. For image-to-video, price × minimum duration: `pixverse/v6` bills per second from 1 s (0.0222 at 360p without audio); `pruna-ai/p-video-2-pro` is cheaper per second but needs ≥ 5 s (0.05).

## Fixtures and checks

- `fixtures/*.json`: router replay fixtures (real responses, sanitized: task/request/file ids, quote ids, signed URLs and hashes replaced): `t2i-succeeded`, `i2v-succeeded`, `i2v-running-then-failed`, `t2i-pending-asset`, `quote-rejected` (HTTP 400 from quote), `upload` (ticket, PUT, commit).
- `fixtures/raw/catalog.json`: real `GET /api/v1/models?includeSchema=1&includeExamples=1` response from 2026-12-05, trimmed to 21 of 643 endpoints chosen to cover the translation's cases (mature and `-spicy` models, every `policyTier`, LoRA endpoints, conditional schemas, masks, multi-uploads, video extend, lip sync, upscale, audio, an unavailable and a text model); `request_id` removed, nothing account-specific apart from the prices. Its extraction through `catalog.yaml` is snapshotted in `fixtures/snapshots/entries.json`, the translation in `src/catalog/__snapshots__/spicyapi.models.json`.
- `pnpm check:specs` runs the pinned router's offline `spec check` on every `providers/*/router.toml` and replays its fixtures; CI runs it on Linux after `fetch-router`.

## Quirks

- `input` is validated strictly: one unknown field is a `400`. The server adds defaults to the stored input (`seed`, `shot_type`, `num_outputs`, `output_format`, `official_fallback`).
- A quote is bound to the exact `model` + `input` + key; any change → `40901` at create, nothing charged. The router quotes immediately before create, so this only bites on a price change in between.
- The quote already validates media URLs: a web page instead of a file fails the quote with `400` and a clear message. A URL to a missing file passes the quote and fails the task (`generation_failed`, cost 0).
- `errorMessage` wording changes; branch on `errorCode` only.
- `createTask?wait=<s>` (≤ 60) can return the terminal record directly; not used, the router polls.
- Tasks are visible only to the key that created them (`404` otherwise): rotating a key orphans in-flight tasks.
- An accepted task cannot be canceled; the router's cancel only stops waiting.
- `GET /api/v1/jobs` lists the key's tasks (ids, model, state, cost, settled; no prompts or media) for recovery after a restart.

## Notes for Phase 3 (catalog layer)

- **Source:** `GET /api/v1/models?includeSchema=1` (all modalities in one call without `modality`, or one call per modality). 222 image and 266 video endpoints on 2026-12-05. Cache ≤ 60 s, per account (prices are account-specific).
- **Model id** = `publisher/model/task`; group by `family`; `displayName`, `provider` (creator), `modality`, `tasks[]` (e.g. `text-to-image`, `image-to-image`/`edit`, `image-to-video`, `text-to-video`, `reference-to-video`, `upscale`, `video-extend`, `lip-sync`), `enabled` + `available` + `availability` (`planned`, `available`, `preview`, `maintenance`).
- **Schema:** JSON Schema 2020-12. Sort by `x-ui.order` descending (never by key order); `x-ui.primary`, `x-ui.advanced`, `x-ui.widget` (`textarea`, `text`, `number`, `slider`, `switch`, `select`, `radio`, `upload`, `multi-upload`, `object-list`, `hidden`, …), `x-ui.enum_labels`, `x-ui.step`, `x-ui.unit`, `x-ui.accept`, `x-ui.max_size_mb`, `x-ui.affects_price`. Ignore unknown `x-ui` keys. 38 schemas use conditional keywords (`if`/`allOf`/`oneOf`/`anyOf`): the control builder must at least pass them through for server validation. Full contract: https://docs.spicyapi.ai/docs/schema
- **File fields:** `x-ui.widget` `upload` (string: URL, `data:` URI ≤ 1 MiB, or `spicy://f/…`) and `multi-upload` (array). Common names: `image_url` (start frame), `last_image_url` (end frame), `reference_image_urls`, `video_url`, `mesh_url`.
- **Pricing:** `pricing[]` tiers `{variant, unit, price, currency}`; `variant` is `field=value` pairs joined by `;` (URL-encoded values, e.g. `aspect_ratio=16%3A9`), or a bare value when one field selects it. Variant fields: `inputSchema["x-pricing"].variantFields` (present on every model), otherwise `x-ui.affects_price`. Amount = `price × input[quantityField]` (e.g. `duration_seconds`; empty = 1). A price-affecting field that is neither the quantity nor a variant field (often per reference image) adds a charge the table does not show → treat `pricing` as a floor and quote. Best UX: show the catalog estimate instantly, then a free quote (debounced) as the exact price before Generate.
- **Content flags:** `mature` (bool; 3 image, 29 video endpoints) and `policyTier` (`unrestricted`, `softened`, `borderline`, `filtered`, `unspecified`), mirrored as `badges` `policy_*`, plus `mature_capable`. Model ids containing `-spicy` (73 endpoints) are the uncensored variants. Purely informational on SpicyAPI's side (no gate) — matches our "label, don't gate" rule.
- **Other badges:** `audio_output`, `high_resolution`, `reference_input`, `fast_tier` (seen), `commercial_use`, `no_watermark` (documented); ignore unknown values. `relatedModels[]`, `toolkit` (`subject-swap`), `taskTimeoutSeconds`, `maxOutputDurationSeconds`, `version`/`updatedAt` for change detection.
- **LoRAs:** endpoints with `-lora` in the id take `loras: [{path, scale}]` (`x-ui.widget: object-list`, up to 3, `scale` 0–4, `path` = URL or `spicy://f/…` of an uploaded `.safetensors`, uploaded as `application/octet-stream`, ticket valid 2 h). Private Hugging Face links can be imported server-side (docs: guide-image-generation#weights-are-yours).
- **Examples:** `examples[].input` are inputs already valid against the current schema — useful as Composer presets and for tests without guessing.
- **Text models** (`modality=text`, OpenAI-compatible `https://api.spicyapi.ai/v1`) can serve the prompt AI (Phase 5) with the same key.

## Catalog in Ecru (Phase 3)

- `catalog.yaml` is declarative: one source, `GET /api/v1/models?includeSchema=1` with the key (prices are per account), items at `/data/items`. Text models and `available: false` are skipped. Cached 24 h on disk; a key change drops the cache.
- **Content level mapping** (per model, handover B priorities; decided 2026-12-05): SpicyAPI itself does not filter ("unrestricted as long as the model supports it"), so a model is only as restricted as it is itself.
  - `mature: true` or `spicy`/`uncensored` as a word in the id or name (e.g. `wan-3.0-spicy`, `qwen-image-spicy-edit`; the publisher `spicyapi/` does not count) → `explicit`.
  - `policyTier: unrestricted` → `permissive` (decided 2026-12-05, Phase 3b question 1): the tier only says the model does not filter; mapping it to explicit also labelled speech-to-text, TTS, upscalers and mainstream image models.
  - `policyTier: filtered` or `softened` → `filtered` (the model filters).
  - `borderline`, `unspecified` or no tier → `permissive`: not in `policy_map`, so they fall through to the package default `content: permissive` in `provider.yaml`. No SpicyAPI special case in app code; a single model can still be corrected with an override file.
  - Distribution on the full catalog of 2026-12-05 (546 usable image/video/audio endpoints): explicit 32 (image 3, video 29, audio 0), filtered 123 (58, 64, 1), permissive 391 (161, 168, 62). With `unrestricted` → `explicit` (first Phase 3b mapping) it was explicit 316, filtered 123, permissive 107; with the Phase 3 mapping filtered 230, permissive 284, explicit 32.
- **Pricing:** `pricing[]` + `x-pricing.variantFields` + `quantityField` → `estimateCost(model, input)`. A field with `x-ui.affects_price` that is neither a variant field nor the quantity marks the estimate as a lower bound (`pricing.floor`).
- **Quote:** `catalog.yaml` `quote` (`POST /api/v1/jobs/quote`, price at `/data/estimatedCost`); `quotePrice()` sends it through `provider_fetch`. Not called anywhere yet (Phase 4: debounced before Generate, then `estimated_cost_usd`).
- **Overrides:** `overrides/flux-3-klein-base-lora.yaml` sets the LoRA base family and the upload source for that family (example for the format).

## Exact edit prices and balance (Phase 6)

- The catalog prices `openai/gpt-image-2/edit` without the reference images (OpenAI bills them as input tokens). Free quotes after free uploads on 2026-12-05 (9:16, low, 1k, 1024 px references): no reference 0.00304 (`text-to-image`), one 0.0128704, two 0.0227008, the same as the Phase 5 real runs (0.0130544 with a different first reference, 0.0227008). No paid call was needed.
- Ecru now quotes such inputs exactly: `{{asset:…}}` is first uploaded through the router (`POST /v1/assets/{id}/upload`, free, reused by the job) and the quote gets the `spicy://f/…` URI. Without a quote, `overrides/gpt-image-2-edit-references.yaml` adds 0.0092 per reference, so the estimate stays an "at least" price close to the real one.
- Balance: `GET /api/v1/chat/credit` → `data.available` (USD decimal string), declared as provider.yaml `balance`.

## LoRAs (Phase 7)

Checked 2026-12-05 against the live catalog (643 endpoints, 74 `-lora` models) and the docs.

- **Field:** `loras: [{path, scale}]` on every `-lora` endpoint (`x-ui.widget: object-list`), up to 3 items, `scale` 0…4 (default 1). Exceptions: `pruna-ai/p-image-lora/*` takes 1 LoRA at −1…3; Wan 2.2 (`alibaba/wan-2.2-lora/*`, `-spicy-lora`, `-image-lora`) also has `high_noise_loras` and `low_noise_loras` (3 each). One out-of-range value is a free `400` at quote time (`loras.0.scale: must be at most 4`). https://docs.spicyapi.ai/docs/guide-image-generation#adapter-weights
- **`path`:** a public `.safetensors` link (Hugging Face `resolve`, Civitai download), a Hugging Face repo id `owner/repo` where the endpoint allows it, an uploaded `spicy://f/…`, or an imported file. At task creation every link is probed: login walls, 404s and HTML pages are refused with `400`, nothing charged. Weights for the wrong base model may load with almost no effect. https://docs.spicyapi.ai/docs/guide-image-generation#weights-are-yours
- **Upload:** `POST /api/v1/common/upload-url {contentType: "application/octet-stream", bytes}` → PUT with the signed headers → `POST /api/v1/files/{fileId}/commit` (checks the file is a complete safetensors file). Up to 2 GiB (the web uploader: 90 MiB); a LoRA ticket is valid 2 h, the `spicy://f/…` reference **one day**. https://docs.spicyapi.ai/docs/media#upload-limits — verified: the router's existing `[upload]` (type `put`) works for `.safetensors` unchanged (a library asset without MIME type goes up as octet-stream; a 48-byte dummy is refused at commit with "not a complete .safetensors LoRA file").
- **Import (Phase 9):** `POST /api/v1/files/import {url, token?}` fetches from Hugging Face (repo id when the repo holds exactly one `.safetensors`, repo or file page, private/gated with a token) or Civitai (API key as token), used once, never stored; answer like a commit (`data.uri`). https://docs.spicyapi.ai/openapi.yaml (`importLoraFile`). Declared as provider.yaml `lora.import`; the LoRA dialog's "Private or gated link" offers it next to a local download. Not run for real yet (no private test file); the reference is assumed to live one day like an upload.
- **Edit prices with several references (Phase 9, free quotes 2026-12-06, 512 px references, 1 vs 3):** flux-3-image/edit 0.048 / 0.048, ideogram/4.6/edit 0.072 / 0.072, qwen-image-2512-lora/edit 0.03 / 0.03, magi-2 r2v 0.384 / 0.384, seedance-2.5-flash r2v 0.9568 / 0.9568 (flat); **minimax/h3-image-open-lora/edit 0.054 / 0.078** and **flux-3-klein-base-lora/edit 0.06 / 0.12** grow per reference → `overrides/minimax-h3-edit-references.yaml` (+0.012 beyond the first), `overrides/flux-3-klein-edit-references.yaml` (+0.03). The Composer and Tools show the exact quote anyway; the overrides only keep the fallback estimate close.
- **Price:** LoRAs do not change the price; each `-lora` endpoint has its own flat or tiered price (paramNotes: "without a separate LoRA charge"). Verified with free quotes: `black-forest-labs/flux-1-schnell-lora/text-to-image` 0.006 with 0, 1 or 3 LoRAs. Cheapest: `flux-1-schnell-lora` and `pruna-ai/p-image-lora` t2i at 0.006 per image.
- **Training: not offered.** No training task among the 643 catalog models, no training endpoint in the OpenAPI, `/explore/training` does not exist; only an unused "Custom training" label in the site's JS bundle hints at a future feature. Ecru trains at fal (`docs/providers/fal.md`).

### In Ecru

- provider.yaml `lora: { upload: true, upload_ttl_secs: 86400 }`: local LoRA files go through the router's `[upload]`; Ecru caches the `spicy://f/…` reference per LoRA in app.db and uploads again when less than an hour (or a quarter of the lifetime) is left.
- Base families from the heuristic (`src/catalog/schema.ts` `loraBaseFamily`): `flux-1-*` → `flux.1`, `flux-2-dev` → `flux.2`, `flux-2-klein-(base-)4b|9b` → `flux.2-klein-4b|9b`, `flux-3-klein(-base)` → `flux.3-klein`, `z-image-*` → `z-image`, `qwen-image-1.0|2512|edit-2509`, `jib-mix-qwen-image` → `qwen-image`, `qwen-image-2.1` → `qwen-image-2`, `wan-2.1(-image)` → `wan2.1`, `wan-2.2(-spicy|-image)` → `wan2.2`, `wan-2.2-5b` → `wan2.2-5b`, `ltx-2-19b|2.3(-spicy)` → `ltx-2`, `pony-xl` → `sdxl`; others keep their family without `-lora` (e.g. `minimax/h3-image`). Override `p-image-lora.yaml` adds `z-image` to P-Image (SpicyAPI's own example for it uses a Z-Image Turbo LoRA).

### Real runs (2026-12-05, `e2e::real_spicyapi_lora_runs`, `e2e::real_dataset_run_spicyapi`)

| Run                                     | Model                                                 | Result                                        | Cost (USD)   |
| --------------------------------------- | ----------------------------------------------------- | --------------------------------------------- | ------------ |
| LoRA from a link                        | `black-forest-labs/flux-1-schnell-lora/text-to-image` | done in 20.5 s, JPEG 1024×1024                | 0.006        |
| Same LoRA uploaded (`spicy://f/…`)      | same                                                  | done in 22.4 s; second resolve used the cache | 0.006        |
| Dataset builder: portrait               | `openai/gpt-image-2/text-to-image` (low, 1k, 1:1)     | done                                          | 0.005104     |
| Dataset builder: 4 images from the face | `meta/muse-image-1.0/edit` (flat, references free)    | 4 × WebP 1600×1600 in 85 s                    | 4 × 0.0085   |
| **Total**                               |                                                       | balance 10.34438979 → 10.29328579             | **0.051104** |

LoRA: `goofyai/3D_Render_for_Flux` (Apache-2.0, 19.3 MB, trigger "3D render"), downloaded to a temp dir for the upload run and deleted with it.
