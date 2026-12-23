# Architecture

Ecru is a Tauri 2 desktop app. It drives an unmodified, pinned [ai-media-router](https://github.com/jutsuhq/ai-media-router) binary as a sidecar.

```
┌──────────────────────────────────────────────────────────────┐
│ Ecru (Tauri app)                                             │
│                                                              │
│  Frontend: React + TypeScript (system WebView)               │
│   ├─ Composer          prompt, references, controls, presets │
│   ├─ Studio, Library, References, LoRAs, Tools               │
│   └─ Settings          provider packages, keys, budgets      │
│                  ▲ Tauri commands / events (IPC)             │
│  Rust core (src-tauri):                                      │
│   ├─ Key store         OS keychain                           │
│   ├─ Provider packages one folder per provider (discovered)  │
│   ├─ Catalog layer     model lists + schemas → controls      │
│   ├─ Prompt AI         multi-BYOK, OpenAI-compatible LLMs    │
│   ├─ Router client     REST proxy to the sidecar             │
│   └─ Sidecar manager   starts/supervises ai-media-router     │
└──────────────────────────┬───────────────────────────────────┘
                           │ REST http://127.0.0.1:<port>/v1/*
┌──────────────────────────▼───────────────────────────────────┐
│ ai-media-router (MIT, Rust binary, unmodified)               │
│  jobs · polling · uploads · library · references · costs     │
│  budgets · recipes · snippets · ffmpeg tools                 │
│  providers = TOML specs (built-in + ours)                    │
└──────────────────────────┬───────────────────────────────────┘
                           ▼
        SpicyAPI · NanoGPT · OpenRouter · fal · Replicate · …
```

## Rules

- **The frontend talks only to the Rust core, via Tauri commands and events.** It never calls the router, a provider, or the file system directly. Keys, network and file access live exclusively in the Rust core.
- **Local editor models in the core:** ONNX Runtime 1.31 linked statically through the `ort` crate (CPU execution provider); models listed in `config/local-models.json` and downloaded on first use into `<app data>/models/` (`local_models.rs`, `local_ai.rs`, see [`editor-pro/README.md`](editor-pro/README.md#local-models-p3)). Windows ships `DirectML.dll` next to the executable (pyke's ONNX Runtime links it).
- **Second sidecar: Real-ESRGAN ncnn-vulkan** (MIT, free local ×4 upscale, `src-tauri/src/upscale_local.rs`). Pinned in the same lock file (`realesrgan`: version, asset and SHA256 per target) and fetched by the same `scripts/fetch-router` into `binaries/realesrgan-ncnn-vulkan-<triple>` (`externalBin`), its model into `binaries/realesrgan-models/` (resource `realesrgan-models/`), on Windows `vcomp140.dll` next to the executable (`tauri.windows.conf.json`). No build for aarch64 Linux. See [`hires.md`](hires.md).
- **The router is pinned and unmodified.** The version and per-target SHA256 live in `scripts/router.lock.json`; `scripts/fetch-router` downloads and verifies it into `src-tauri/binaries/` (Tauri `externalBin`). The build fails if the sidecar is missing. Upgrades are deliberate: the router has no DB migrations yet, so back up its home directory first.
- **No forks, no upstream PRs.** New providers ship as TOML specs in `providers/`, loaded into the router's `<home>/providers/`.
- **Keys are BYOK** and stored only in the Rust core's key store, never in the frontend.
- **All UI text goes through i18n** (`src/i18n/en.json`).

## Rust core (Phase 1b)

All modules live in `src-tauri/src/`. Ecru is desktop-only: the frontend reaches the core only through Tauri IPC, there is no HTTP transport.

| Module           | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sidecar.rs`     | Starts `ai-media-router serve --bind 127.0.0.1:<free port> --home <app-data>/router`, health-checks `GET /v1/doctor`, restarts with exponential backoff (1 s … 30 s; `failed` after 5 crashes without a 60 s stable run), stops it on exit. Status (`starting`/`healthy`/`restarting`/`failed`/`stopped`, port, version) via the `router_status` command and the `router-status` event. Router stdout/stderr go to `<log dir>/router.log` (rotated at 5 MB).                                                                                                                                                                                                   |
| `keys.rs`        | Key store: OS keychain via `keyring` (service `de.wss.ecru`, account = env var name), or `<app-data>/keys.json` with mode 0600 when no keychain answers (an existing file keeps winning so keys are never stranded). Commands `keys_status`, `key_set`, `key_delete`; values are never returned to the frontend. Only env names declared by valid provider packages (`auth.env`) are accepted. A key change restarts the router.                                                                                                                                                                                                                               |
| `db.rs`          | `<app-data>/app.db` (SQLite via `rusqlite`). Migrations are an append-only SQL list tracked by `PRAGMA user_version`; records use UUID ids and `updated_at`. Tables: `settings`, `thread_roles` (role per lineage edge), `job_threads` (roles per job until its outputs exist), `projects` (empty projects, project budgets); since Phase 5 `llm_endpoints`, `llm_tasks`, `llm_vision`, `prompt_overrides`, `characters`, `character_images`; since Phase 7 `loras`, `lora_uploads`, `job_loras`, `trainings`, later `lora_drafts` (LoRA wizard work in progress per character, JSON); since Phase 9 `chains`, `chain_runs`. The router's DB is never touched. |
| `media.rs`       | `media://asset/<id>` and `media://preview/<id>` (Windows: `http://media.localhost/...`): the file path comes from `GET /v1/assets/{id}` (cached), the bytes straight from disk with single-range HTTP Range support (206/416), at most 4 MB per response and 6 requests at once. Paths outside the router home are refused.                                                                                                                                                                                                                                                                                                                                    |
| `ffmpeg.rs`      | Detects ffmpeg/ffprobe at startup (PATH plus Homebrew/MacPorts/snap dirs, because GUI apps on macOS get a minimal PATH) and passes the absolute paths to the router as `FFMPEG`/`FFPROBE`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `diagnostics.rs` | `export_diagnostics` writes `ecru-diagnostics-<unix time>.zip` to the Downloads folder: app and router logs, `/v1/doctor` output, versions, OS info. Every stored key value is replaced by `[REDACTED]`; prompts and media are not collected.                                                                                                                                                                                                                                                                                                                                                                                                                  |

App logs go to the OS log dir (`app.log`, 5 MB, three rotated files kept) through `tauri-plugin-log`; every line passes key redaction.

### Router key precedence (verified in v0.1.0 `src/config.rs`)

The router builds its env from `<home>/config.toml` `[env]` (a `keychain:<service>` value there is resolved from the OS keychain) and then **overrides it with the process environment** (`vars.extend(std::env::vars())`). The keychain is only consulted through such a `config.toml` marker. So:

1. Process environment wins, then `config.toml` / keychain marker.
2. Ecru's router home (`<app-data>/router`) never gets a `config.toml`. Keys reach the router only as env vars from Ecru's key store, so nothing is stored twice.
3. Before spawning, Ecru removes every key name of the provider packages, `AI_MEDIA_ROUTER_HOME` and `AI_MEDIA_ROUTER_TOKEN` from the inherited environment, so a key in the user's shell profile cannot override the key store. `GET /v1/keys` reports `source: "environment"` for keys set this way (covered by the sidecar test).

The router reads its process env only once at startup, so Ecru restarts it after a key change.

### No orphaned router

- Normal quit (window close, Cmd+Q) and SIGTERM/SIGINT/SIGHUP: `RunEvent::Exit` sends SIGINT (the router's graceful shutdown), waits 5 s, then kills.
- Linux: `PR_SET_PDEATHSIG` also kills the router if Ecru dies.
- Windows: the router runs in a job object with `KILL_ON_JOB_CLOSE`, so it dies with Ecru in every case.
- macOS (no parent-death signal): after a crash or `kill -9` of Ecru the router can survive until the next start, which reads `<home>/ecru-router.pid`, checks the process is `ai-media-router` and kills it before spawning a new one.

### ffmpeg: detect, do not bundle

Decision for Phase 1: Ecru does not bundle ffmpeg. It detects a system install at startup and shows an install hint (Homebrew / winget / package manager) when it is missing. Generations work without ffmpeg; media tools and previews need it. Bundling an LGPL build would add per-platform downloads, checksums and licence obligations to the build; we can revisit it before the public release.

### Router v0.1.0 deviations from the handover

- All REST endpoints listed in the handover exist in v0.1.0 (`src/interfaces/rest.rs`). Collections have no explicit create endpoint: adding assets to a name creates the collection.
- `/v1/assets/{id}/file` and `/preview` ignore `Range` and return the whole file. Until Phase 3 `media.rs` buffered whole files in a 256 MB cache; since Phase 4 it reads ranges from the asset file on disk (the router reports the absolute path).
- `GET /v1/assets` and `GET /v1/jobs` take only `limit` (default 20, newest first), no offset or cursor. The library is therefore loaded once per refresh in the core and paged to the frontend from memory.
- `GET /v1/assets/{id}/lineage` returns ancestors and descendants (depth, job id, reference name) but no role or input field. Roles come from Ecru's `app.db`; without a stored role a thread is a plain reference in the field where its `{{asset:…}}` placeholder sits.
- Providers without `[upload]` (the built-in OpenRouter spec) cannot resolve `{{asset:…}}`. The core inlines such references as `data:` URIs (≤ 20 MB) before preflight and submit.

## Provider packages and catalog (Phase 3)

How to write a package: [`adding-a-provider.md`](adding-a-provider.md). Formats: [`config/schemas/`](../config/schemas/).

```
providers/<id>/ (bundled)  ─┐                         ┌─> <router home>/providers/<id>.toml  (router hot-reloads)
<app data>/providers/<id>/ ─┴─> providers.rs registry ─┼─> key store: accepted key names
                                (validate, spec check) └─> catalog.rs: static | declarative (24 h cache)
                                                                     │ catalog_list / provider_fetch (catalog.ts)
                                                                     ▼
                                frontend: src/catalog/load.ts → schema.ts → CatalogModel[] → price.ts / input.ts
```

| Part                    | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `providers.rs`          | Discovers package folders (bundled resources; in debug builds the repo's `providers/`), user folders replace bundled ones of the same name. Validates `provider.yaml`, `catalog.yaml`, `overrides/*.yaml`, `llm.yaml` with the JSON Schemas (`jsonschema`, draft 2020-12) and each `router.toml` with the pinned router's offline `spec check` (its `key` must equal the folder name). Invalid packages are listed with reasons and contribute nothing. `dev_only` packages (mock) load only in debug builds and tests. Mirrors the valid `router.toml` files into the router home and removes others. |
| `catalog.rs`            | Static catalogs straight from YAML; declarative ones fetched (key attached when `auth`), extracted with JSON Pointers, cached as `<app data>/catalog/<id>.json` for 24 h. Errors keep the last good state. `provider_fetch` for bundled `catalog.ts` loaders and quotes: only `https` to hosts in `provider.yaml` (`http` only to loopback), no redirects, 32 MB cap, key attached in Rust.                                                                                                                                                                                                            |
| `src/catalog/schema.ts` | Generic JSON Schema → `CatalogModel` translation (controls, media slots, LoRA, Advanced, pricing, content level, conditions), then overrides.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/catalog/load.ts`   | `loadCatalog()`: core catalogs plus bundled `catalog.ts` loaders (found by `import.meta.glob`, no list), `visibleModels()` for "Hide explicit models", `quotePrice()` for free quotes.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/catalog/price.ts`  | `estimateCost(model, input, count)`: matching price tier × quantity field, flagged as lower bound when the table misses price-affecting fields. Feeds `estimated_cost_usd`, which the router needs for budgets because it never sees a provider quote.                                                                                                                                                                                                                                                                                                                                                 |
| Settings › Providers    | Status per package (key, router spec, catalog age/error), key entry/removal, Create account (`signup`), docs/terms links opened by the core, Refresh (rescan + refetch). Content settings `catalog.hideExplicit` / `library.blurExplicit` in `app.db`.                                                                                                                                                                                                                                                                                                                                                 |

Commands: `providers_list`, `providers_rescan` (restarts the router only when specs or key names changed), `catalog_list {force, provider?}`, `catalog_store` (script catalogs), `provider_fetch`, `provider_balance` (Phase 6), `quote_input` (Phase 6), `provider_open`, `settings_get`, `setting_set`.

The router re-reads `<home>/providers/*.toml` within a second (v0.1.0 `src/providers/mod.rs`), but a broken file there would stop it from starting, which is why only spec-checked files are copied.

## Prompt AI, presets, references, characters (Phase 5)

### Prompt AI (`src-tauri/src/llm.rs`)

```
Composer / Settings / Character Studio
   │ llm_chat {id, providerId, model, task, messages}   (text + {type: image, assetId}; never a key)
   ▼
core: endpoint = package llm.yaml | custom keyless endpoint (app.db)
      key from the key store (package auth header), host allowlist as for catalogs, no redirects
      images: router preview JPEG (512 px) or the file ≤ 5 MB → image_url data URL
      task "character": ADULT_RULE prepended as a system message
   │ POST {base_url}/chat/completions  stream: true  (+ llm.yaml extra_body, dropped once on HTTP 400)
   ▼
SSE parser (byte chunks, CRLF, multi-line data, comments, [DONE], error objects mid-stream)
   │ Channel<LlmEvent>: delta* → done {finishReason, cancelled} | error {message}
   ▼
frontend: src/prompt-ai/state.ts runAi() → streamed panel with Replace / Append / Undo
```

- **Endpoints:** every valid package with an `llm.yaml` (bundled: OpenRouter, SpicyAPI, NanoGPT, OpenAI, Ollama, LM Studio; the last four are text-only packages, `capabilities: [text]`, no router spec) plus custom keyless endpoints stored in `app.db` (`llm_endpoints`). A server that needs a key is a user package with `provider.yaml` + `llm.yaml`, so its key gets a declared name and host.
- **Model lists:** `GET models.url` with the key, `models.items`/`id`/`name`, the `where` filter, a vision flag from `models.vision` or the usual pointers (`/architecture/input_modalities`, `/capabilities/vision`, …), cached 1 h. Without a flag the package's `default_model` counts as vision-capable; others can be marked by hand (`llm_vision`). Flags the list leaves open (vision, tools, reasoning, context window) are filled from models.dev (`models_dev.rs`, see [`config/README.md`](../config/README.md#model-data)); a provider's own flag always wins and the model's `filled` field names what came from models.dev.
- **Timeouts:** connect 10 s, first byte 90 s (cold local models), 60 s idle between chunks, 300 s total. Cancel = `llm_cancel(id)` (a `Notify` per running request).
- **Errors** read `<provider>: HTTP <status>: <body excerpt ≤ 300 chars>`; every message passes key redaction before it reaches an event or the log.
- **Per task** (`enhance`, `describe`, `shots`, `character`): provider + model in `app.db` `llm_tasks`. Without a saved choice: the first remote provider with a key and a suggested model, else a local one.
- **System prompts** are files: `src/prompt-ai/prompts/<task>.<modality>.md` (`enhance.image|video`, `describe.image|video`, `shots`, `character.expand|suggest`). User overrides live in `app.db` `prompt_overrides`; Reset deletes the override. Character prompts always end with the adult rule (frontend) and the core prepends it again, so an edit cannot remove it.
- **Commands:** `llm_providers`, `llm_models`, `llm_chat`, `llm_cancel`, `llm_endpoint_add|delete`, `llm_vision_set`, `llm_tasks_get`, `llm_task_set`, `prompt_overrides_get`, `prompt_override_set`.

### Presets (router snippets)

Presets are router snippets (`PUT/GET /v1/snippets`, `DELETE /v1/snippets/{name}`), used as `{{snippet:<name>}}` inside the prompt; the router expands them before the provider sees the input (verified with preflight `input` in `e2e::presets_and_references_through_the_real_router`). The category is the name prefix (`camera_`, `shot_`, `filter_`, `style_`), the snippet description is the label. `camera_` presets are video camera moves (Composer shows them only for video, and image jobs drop a leftover one); `shot_` presets are framing, angle and capture device (mirror selfie, 85 mm close-up, CCTV …), shown for image and video and always sent as prompt text. The starter set (`src/presets/presets.ts`) is seeded per version: `presets.seeded` in `settings` holds the last seeded `STARTER_VERSION`, and `startersToSeed` adds only entries with a newer `since` that the router does not have, so deleted starters stay deleted. Camera rule (`cameraValue`, `camera_` only): if the model has a camera control with a field and one of its values matches the preset (by id or label), that field is set instead of adding the snippet; otherwise the snippet goes into the prompt, also for models without any camera control.

### References (`src-tauri/src/references.rs`)

`/v1/references` (v0.1.0): named sets of library assets with a kind (`character`, `style`, `product`, `environment`, `composition`, `brand`), a description and a free-text role per asset. Save = `POST /v1/references {name, kind, description, asset_ids}` (exactly these assets in this order) plus `POST /v1/references/{name}/assets {asset_ids, role}` per role. In the Composer, "Use" fills the model's reference slots with `{{asset:<id>}}` placeholders (not `{{ref:…}}`), so OpenRouter's inline `data:` path and the per-slot thread roles keep working. `{{ref:<name>.description}}` is available as prompt text.

### Characters (Character Studio)

- `app.db` `characters` (name, reference name, description) and `character_images` (view per asset: `face`, `body`, `three_quarter`, `side`, `back`, `profile`); the images are also a router reference of kind `character` with the view as role. Phase 7 LoRA records will carry `character_id` → `characters.id`; nothing else is prepared.
- Wizard (`src/features/references/CharacterStudio.tsx`): description (prompt AI expand/suggest) → face (T2I portraits, pick one) → body (edit model, face as reference, tight-fitting clothes or the underwear toggle) → remaining views (face + body as references) → save. Each step goes through `live.run` (preflight, budgets, `POST /v1/jobs`, job threads) and waits for the job event. "Draft quality" picks the cheapest price tier for the chosen aspect ratio.
- Model choice (`characterModels`): image models with edit/i2i and image slots; "multi-ref" when they take two or more reference images or belong to families known for it (Seedream, Nano Banana/Gemini Image, Kontext, Qwen Edit, FLUX.2, GPT Image).
- Composer: picking a character fills the slots per model and task (`fillFromCharacter`): start frame ← full body, references ← face, body, three-quarter, …; end-frame, style and video slots keep their content. Threads from the set to the result are ordinary reference threads, so they count toward the timeline node cap.
- Adults only: `viewPrompt` ends every generation prompt with the adult sentence, the character system prompts with the adult rule (tests: `src/characters/characters.test.ts`, `src/prompt-ai/prompts.test.ts`).

## NanoGPT media, balances, exact edit prices (Phase 6)

Provider facts: [`docs/providers/nanogpt.md`](providers/nanogpt.md).

- **NanoGPT package:** `router.toml` (images synchronous at the top level, `video:` route with polling, `[upload] type = "data_uri"`), `catalog.ts` (public image and video lists → JSON Schema per model, `owned_by` as family), `catalog.yaml` with only the two free quotes, `overrides/adult-markers.yaml`, `llm.yaml` unchanged. No core code per provider; the registry treats a `catalog.yaml` without `models`/`sources` next to a bundled `catalog.ts` as a script catalog with quotes.
- **Balances:** provider.yaml `balance` (`url`, `method`, `value` pointer, optional `header`). Command `provider_balance(provider)` fetches it with the key (host allowlist as for catalogs, errors pass key redaction). Settings › Providers shows it for packages with a key; the store keeps `balances` (loaded with the catalog and after each finished job) and `blockerOf` returns `balance` when the estimate × count is above it. Bundled: NanoGPT (`POST /api/check-balance`), SpicyAPI (`GET /api/v1/chat/credit`). OpenRouter has none (its credits endpoint reports totals, not a balance).
- **Exact quotes with references:** `quoteOf` (store) calls `quote_input(provider, input)` first when the input holds `{{asset:…}}`: the core runs the router's `POST /v1/assets/{id}/upload {provider}` per asset and substitutes the returned reference (SpicyAPI `spicy://f/…`, NanoGPT data URI). The router reuses those uploads for the job. Then `quotePrice` picks the quote by `match`, applies `strip_prefix` and `$merge`. The Composer shows the quote as the price; Character Studio's cost line and its jobs' `estimated_cost_usd` use it too.
- **Reference surcharge without a quote:** `Pricing.references` from `x-pricing.references` (catalog) or an override's `reference_price`; `estimateCost` adds it per output image (`referenceCount` over the model's image slots). SpicyAPI `openai/gpt-image-2/edit` has 0.0092 per reference (`overrides/gpt-image-2-edit-references.yaml`), so its estimate stays a lower bound close to the real price.
- **Tests:** `src/catalog/nanogpt.test.ts` (snapshot of the real lists, prices against the quotes, content levels, slots, Character Studio picks, the e2e inputs), `src/data/balance.test.ts`, `e2e::nanogpt_jobs_preflight_through_the_real_router` (free), `e2e::real_nanogpt_run` (ignored, paid), 8 router replay fixtures in `pnpm check:specs`, and the real-window smoke (`scripts/smoke-tauri.sh`) lists NanoGPT models, offers and quotes with a placeholder key.

## LoRAs and training (Phase 7)

Provider facts: [`docs/providers/spicyapi.md`](providers/spicyapi.md) › LoRAs, [`docs/providers/fal.md`](providers/fal.md). Package format: [`adding-a-provider.md`](adding-a-provider.md) › LoRAs, LoRA training.

```
LORAS page / Character LoRA wizard              Composer (model with LoraSupport)
   │ lora_add_url (HEAD check)                     │ picker: base family + source checks (src/loras/loras.ts)
   │ lora_import_begin/chunk/finish (8 MB chunks)  │ buildInput: item template ← {{lora:<id>}}, strength
   │ lora_add_ref                                  ▼
   ▼                                             job_preflight / quote_input / job_submit
app.db loras (+ <app data>/loras/<id>.safetensors)   │ loras::resolve: link → as is; provider ref → at its provider;
   ▲                                                 │ local file → router import (tag ecru-lora) + POST /v1/assets/{id}/upload
   │ training.rs: zip → upload → submit → poll       │ cached in lora_uploads with expires_at, again before it runs out
   │ → download → localFile LoRA (character)         ▼
   └── training.yaml (package)                   router job; job_loras ← {lora id, name, strength}
```

- **Library (app.db migration 4):** `loras` (UUID, `updated_at`, `source_kind` url | localFile | providerRef, trigger words, default strength, preview asset, notes, `character_id` → `characters`), `lora_uploads` (reference + `expires_at` per LoRA and provider), `job_loras` (Inspector "LoRAs with strength", the LoRA page's "Used in" and "Made with this LoRA"), `trainings`.
- **Local files are copied** into `<app data>/loras/<id>.safetensors` (decision: the library must survive moving or deleting the original and a router home reset; "Show in folder" opens that copy). They reach the router library only when a provider needs an upload (one more copy there, tagged `ecru-lora`, hidden from the Library and timeline, re-imported if the router lost it). Checks: `.safetensors` name, ≤ 2 GiB, header length + JSON start; the import streams in 8 MB IPC chunks because a picked or dropped file has no path in the WebView and one message per file would sit in memory twice.
- **Links:** `https://` only; Hugging Face `blob/` pages become `resolve/` links, model pages are refused with the right link format, Civitai needs its `api/download` link. A first-hop HEAD (no redirects, no key) catches 401/403/404 and reads the size (`x-linked-size` on Hugging Face's redirect).
- **Data-driven, no provider code:** `LoraSupport` from the schema heuristic (`src/catalog/schema.ts`) and overrides; whether local files can be uploaded comes from provider.yaml `lora.upload`; trainers from `training.yaml`. SpicyAPI uploads (`lora.upload: true`), fal takes links (its built-in router spec would inline files as data URIs). NanoGPT's lists name LoRA models but expose no LoRA parameter, OpenRouter has none: neither gets LoRA support.
- **Composer:** the LoRA section appears for models with `LoraSupport`; the picker lists fitting LoRAs first and explains the others ("Needs a flux.1 base model; this LoRA is sdxl", "takes LoRAs only as links", "stored at …"); `addLora` refuses them too (toast). Strength slider over the schema range, at most `max`, kept and clamped when the model changes; "Insert trigger words" puts missing ones in front of the prompt (idempotent). LoRAs do not change SpicyAPI's price; the free quote resolves the LoRAs like the job, so it stays exact.
- **Training (`src-tauri/src/training.rs`):** state machine uploading → queued → running → downloading → succeeded | failed | cancelled (only forward moves; finished runs stay finished), `training-event` per change, runs resumed after a restart (an interrupted upload fails). A run starts only when the frontend sends back the exact estimate it showed (`confirmedUsd`); errors pass key redaction. Status and result URLs returned by the provider are fetched with the key only on declared hosts. "Stop" stops watching; fal is not told.
- **Character LoRA wizard (`src/features/references/LoraWizard.tsx`):** (a) more images from the face/body views with the cheapest suitable edit model by estimate including reference charges (`datasetModel`), variations in poses, outfits, lighting, expressions, always adult and fully clothed (`datasetPrompts` + `ADULT_PROMPT`); review/deselect; (b) trigger word (`<name>_ecru`) and captions from the prompt AI's Describe model with `character.caption` (adult rule appended) or by hand; (c) `dataset_export` zip to Downloads; (d) trainer, steps, price, confirm; (e) the result lands in the library linked to the character and shows on the character page. Local training: Phase 8.
- **Timeline lineage:** LoRAs are not library assets, so there are no LoRA threads in the timeline; the LoRA page shows the assets made with it and the Inspector lists the LoRAs of an asset.
- **Commands:** `loras_list`, `lora_add_url`, `lora_add_ref`, `lora_import_begin|chunk|finish|cancel`, `lora_update`, `lora_delete`, `lora_reveal`, `lora_usage`, `trainers_list`, `trainings_list`, `training_start`, `training_cancel`, `dataset_export`.
- **Tests:** `src/loras/loras.test.ts` (compatibility, clamping, trigger words, item templates), `src/characters/dataset.test.ts` (prompts, triggers, prices = core, model choice, pinned dataset run), catalog snapshots of the real SpicyAPI `-lora` endpoints and the fal OpenAPI, `db::tests` (migration 4), `loras::tests`, `training::tests`, `e2e::loras_resolve_through_the_real_router` and `e2e::training_runs_against_the_mock_trainer` (free), the real-window smoke (`scripts/smoke-tauri.sh`, Phase 7 steps), paid ignored tests `real_spicyapi_lora_runs`, `real_dataset_run_spicyapi`, `real_fal_lora_image`, `real_fal_training`.

## Local generation (Phase 8)

Provider facts, templates, Tailscale setup, trainer comparison: [`docs/providers/comfyui-local.md`](providers/comfyui-local.md). Package format: [`adding-a-provider.md`](adding-a-provider.md) › ComfyUI workflow templates, Local trainers.

```
Settings › Local ── local_set ──> app.db local.<pkg>.url / lorasDir / dir / program
                                   └─ comfyui::apply_env: router env COMFYUI_URL changed → sidecar restart
catalog_list ── CatalogKind::Workflows ──> comfyui::catalog: GET {url}/object_info (InfoCache, refresh)
                                            └─ entry() per workflows/<id>.yaml: flat schema + `workflow`
frontend schema.ts → CatalogModel.workflow ── buildInput → renderWorkflow (+ LoraLoader chain) ──> job input
core: loras::resolve (Mode::ServerFiles) → server file name or copy into the LoRA folder
      jobs::watch: GET {url}/queue → job.localQueue (0 running, n position)   job_cancel → comfyui::cancel
training_start (trainer with `local`) → trainer_local::run: dataset dir, config, <python> run.py, tqdm → LoRA
```

- **Package = folder, no provider switch:** the protocol is declared in provider.yaml (`local.api: comfyui | command`), like `api: openai` in llm.yaml; any package can use it. `comfyui-local` ships a copy of the router's built-in ComfyUI spec under its own key (only `key`/`name` changed) so the package id is the router key and its fixtures replay.
- **Optional by construction:** no URL or no answer → no entries and no catalog error (Settings › Local shows the reason); offline local packages and trainer-only packages do not count as media providers (`usableMedia`).
- **Templates are data** (`comfyui.rs`): `workflows/<id>.yaml` is validated against `config/schemas/workflow.schema.json` and every `<node>.inputs.<name>` target against the graph; `/object_info` adds choice lists (both combo forms), defaults and ranges, the graph gets the installed defaults, and missing node classes / empty model lists travel with the entry (Composer note + blocker). Rendering lives in the frontend (`src/catalog/workflow.ts`) so the job input, Inspector (`readWorkflow`), Remix and retries see the same graph; random seed per job (ComfyUI caches identical prompts).
- **LoRAs:** provider.yaml `lora.files: server` → `loras::Mode::ServerFiles`: same file name on the server (Windows `\` kept), else a copy `ecru-<name>-<id8>.safetensors` into the configured LoRA folder, else an error naming the file and folder; `job_loras` records them as for other providers.
- **Import:** `workflow_save` validates and writes into `<app data>/providers/<pkg>/workflows/`; a user folder with only `workflows/` is an overlay (`Package::add_user_templates`), not a replacement.
- **Local trainers** (`trainer_local.rs`): bundled packages only; state machine as in Phase 7 (uploading = dataset, queued = process started, running with `request.progress`, downloading = import); Stop kills the process; a restart fails the run; no price confirm needed beyond the wizard's dialog (0 USD).
- **Commands:** `local_list`, `local_set`, `local_test` (`/system_stats` + `/object_info`), `local_check` (tool folder + `--version`), `workflow_save`.
- **Tests:** `comfyui::tests`, `trainer_local::tests`, `e2e::comfyui_templates_run_through_the_real_router`, `e2e::local_training_runs_against_the_mock_ai_toolkit`, ignored `e2e::real_comfyui_remote`; `src/catalog/workflow.test.ts`, `workflow-import.test.ts`; 6 router fixtures; real-window smoke Phase 8 steps; a real ComfyUI 0.47.0 run (Phase 8 report).

## Percent progress, more templates, mask brush, RunPod training (Phase 8b)

Facts: [`docs/providers/comfyui-local.md`](providers/comfyui-local.md) (websocket, templates, downloads, mask, VRAM presets), [`docs/providers/runpod.md`](providers/runpod.md). Package formats: [`adding-a-provider.md`](adding-a-provider.md) › Rented-GPU trainers, Progress fields, workflow `models`/`mask`.

```
jobs::watch: first a plain GET (the router's long poll answers only at the end), then per source:
  ComfyUI  → comfy_ws::Hub (one socket per URL, clientId = local.clientId = router env COMFYUI_CLIENT_ID)
             → progressInfo {fraction, step, total, node}; else /queue → progressInfo {queue}
  provider.yaml progress → GET ?debug=true&wait_secs=5 → trace_progress (last poll body) → {fraction|queue}
  else     → long poll as before
training rows: request.progress {step,total[,fraction]} | {queue} | {phase: pod|boot|upload|start}
frontend: src/data/progress.ts progressView → card (percent bar), Inspector, job list, training row bar

training_start (trainer with `pod`) → trainer_pod::run
  POST create → GET until running + agent → PUT /dataset chunks, PUT /config, POST /start → GET /status
  → GET /result (Range) → LoRA; finish(): DELETE pod (retried) on every exit, podTerminated, token cleared
  resume(): unfinished → run(None) (cost guard counts closed time), finished-but-alive → finish()
  pod_offers / pod_orphans / pod_terminate (Ecru-prefixed names only)
```

- **One progress model**: the core sends only real numbers (websocket steps, a provider's own percent or queue position, trainer steps); the frontend renders them through one function, so card, Inspector and training row agree. New crate: `tokio-tungstenite` (+ `futures-util`).
- **Rented GPU without provider code**: the pod API (URLs, pointers, GPUs, list prices) lives in training.yaml `pod_api`; the agent is a file of the package; the account key goes only to `hosts`, the pod gets a random agent token (app.db settings, not the row) and optional secrets the trainer asks for.
- **Guarantees**: delete on success, error, Stop, cost limit (Ecru) and after a restart; the agent deletes its own pod after the limit's runtime + 10 min or 45 min idle; leftover pods (Ecru prefix, no unfinished run) → toast at start + "Rented GPUs still running" on the LoRAs page.
- **Templates**: Wan 2.2 14B I2V, Qwen-Image, Qwen-Image-Edit, inpaint; `models:` with Hugging Face pages per template, `model_page_open` opens only URLs from templates. Mask slot (`media.mask`) for ComfyUI and cloud models with a mask field.
- **VRAM presets**: `vram_gb` per local preset, Settings › Local GPU memory + `local_vram_detect` (nvidia-smi), refused in `training_start`.
- **Tests**: `comfy_ws::tests`, `trainer_pod::tests`, `jobs::tests::provider_progress_comes_only_from_real_fields`, template download tests, `e2e::comfyui_templates_run_through_the_real_router` (websocket steps), `e2e::runpod_training_runs_against_the_mock`, `e2e::mock_provider_end_to_end_through_the_real_router` (trace percent), ignored `e2e::real_runpod_sdxl_training`; smoke Phase 8b steps.

### Generic trainable models (Phase 8b follow-up)

No per-model trainer list: `engines.rs` loads training engines (`engines/<id>/engine.yaml`: architectures
with templates, companions, VRAM/speed; user overlay in `<app data>/engines/`), the architecture
vocabulary with detection rules (`engines/architectures.yaml`) and starter base models. Packages list
engines (`training.yaml` `engines`); `training::all_trainers` synthesizes one trainer per engine
architecture (`<engine>:<arch>`). Base models (app.db setting `training.baseModels` + starters) are
detected from the Hugging Face record and one safetensors header (`base_model_detect`), confirmed and
saved; `training_start` checks `base_fits` and stores the base in the run; `trainer_pod::fetch_plan`
hands the agent the files to fetch, `engines::render_config` renders YAML (merge `set`) or `.sh`
templates. Commands: `engines_list`, `base_models_list`, `base_model_detect`, `base_model_save`,
`base_model_delete`. Details: [`docs/training.md`](training.md).

## Library, Tools and chains (Phase 9)

Router facts and deviations: [`router-library-and-tools.md`](router-library-and-tools.md).

| Part                    | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `organize.rs`           | `asset_update` (tags + notes via `PATCH`, notes = router `description`), `assets_tag` (bulk add/remove), `assets_review` (`/v1/review`: status, rating, review notes), `collection_assets` / `collection_rename` / `collection_delete`, `assets_search` (router FTS ids), `assets_similar` (router embeddings, else word overlap over the cached library), `assets_export_zip` (temporary collection → Downloads).                                                                     |
| `library.rs`            | Items carry their `collections` (one `GET /v1/assets?collection=` per collection on refresh); the cache is patched after organisation calls.                                                                                                                                                                                                                                                                                                                                           |
| `tools.rs`              | `media_tool {op, params, project}` → `/v1/media/<op>` with `save_to`, thread roles for the result (`asset_id` etc. reference, overlay style), item upserted into the cache. Without ffmpeg/ffprobe the call fails with `ffmpeg:`; the Tools page shows the tools disabled with the install hint.                                                                                                                                                                                       |
| `chains.rs`             | app.db `chains` / `chain_runs` (migration 6). Steps `{label, kind: generate\|edit, provider, model, op, input, estimatedCostUsd, roles}`; `{{step:N}}`, `{{step:N:all}}`, `{{step:N:last_frame}}`. One task per run: frames first (`extract_frame`), then preflight → budget → submit (`jobs::submit`, so the timeline shows each job) → long-poll; `chain-event` per change; cancel (router cancel), resume (failed/cancelled steps restart, an interrupted running step is awaited). |
| `jobs.rs`               | provider.yaml `references.max_inline_bytes`: oversized image references go inline as a JPEG of 2048…512 px (`ffmpeg::shrink`, else the router preview); preflight lists them (`downscaled`). Everything the core inlines also fits the router's 2 MB request body (`inline_plan`, `ROUTER_INLINE_BUDGET`); before Phase 9 an OpenRouter reference over ~1.4 MB failed at the router.                                                                                                   |
| `loras.rs`              | `lora_add_private {url, token, provider?}`: provider import (provider.yaml `lora.import`) or a local download with the token only on the first host; `?token=` is moved out of pasted URLs; every error passes `redact`.                                                                                                                                                                                                                                                               |
| `src/features/library/` | `filter.ts` (facets, text + router hits, similarity order), `layout.ts` (grid / masonry boxes, window, lasso), `Library.tsx` (virtualized tiles, lasso, select all, bulk bar, dialogs, collections), `Review.tsx`.                                                                                                                                                                                                                                                                     |
| `src/features/tools/`   | `tools.ts` (media tool params, provider tools = catalog tasks that are not generations, tool input), `chain.ts` (builder → core steps, starter chain), `ToolsPage.tsx`, `Chains.tsx`.                                                                                                                                                                                                                                                                                                  |

- Context menu and Inspector: Extract last frame / Upscale / Remove background open the tool pre-filled (`toolRequest` in the store); Continue clip runs `extract_frame` and loads the frame as start image; Find similar opens the Library in similarity order.
- "Blur explicit results" applies to Library tiles, Review, tool inputs, the asset picker and results; "Hide explicit models" filters the catalog the tools and the chain builder use.
- Stress: the real-window stress run alternates timeline and Library (grid, masonry) scrolling (`dev-stress.ts`); the Library mounts only tiles inside the window plus one screen.

## Partner links and onboarding (Phase 10)

Programs and terms: [`affiliates.md`](affiliates.md).

| Part                                     | Role                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `config/affiliates.yaml`                 | Affiliate id per provider id, compiled into the core (`include_str!`), validated against `config/schemas/affiliates.schema.json`; an invalid file logs a warning and every link is plain. Forks replace or delete the ids.                                                                                                                                                                                                     |
| `affiliates.rs`                          | `resolve(provider, signup)`: fills `{{affiliate_id}}` only when `signup.affiliate` and an id is set (always on; an old app.db `partnerLinks.show` is ignored); the result says whether the UI labels it a partner link. `plain(url)` strips the placeholder (query parameter, fragment; path-style → site root). `providers_list` and `provider_open` both go through it, so the frontend never sees an id it could not label. |
| `provider_key_check`                     | Onboarding's free key check: provider.yaml `balance`, else `key_check` (a GET that answers 2xx only with a valid key: OpenRouter `/api/v1/key`, OpenAI `/v1/models`, RunPod `/v2/pods`); `unchecked` without either. Never a paid route; errors pass `redact`.                                                                                                                                                                 |
| `src/features/onboarding/`               | `state.ts`: `firstRun(settings, providers)` (show / skip / markDone), steps, `onboardingOrder` (required first, then by name; affiliate status is not an input), a tiny store (`openOnboarding(step)`). `Onboarding.tsx`: full-window Radix dialog with a step rail, Big type (32/40) titles; steps Welcome, Providers (keys inline, free check, Create account), Prompt AI, Local tools, Content, Done.                       |
| `src/features/settings/PartnerLinks.tsx` | `CreateAccount` (button + "Partner link" tag and disclosure when the core labels the link). The disclosure note sits at the bottom of Settings (`settings-page.tsx`). Only Settings › Providers and onboarding render it (`partner.test.tsx` scans the sources).                                                                                                                                                               |

- **Onboarding state:** app.db setting `onboarding.done = true` after Skip, Esc, close or finish. On start the app reads settings and packages: done → nothing; any required key stored → marked done silently (existing users); else onboarding opens. Re-open: Settings › Providers › Open setup guide, or the command palette.
- **Partner status:** a provider whose link the core resolves as a partner link (`signup.affiliate`) is "Recommended" and listed first in onboarding and Settings › Providers (`isRecommended`, `recommendedFirst` in `src/features/onboarding/state.ts`); new ids in `config/affiliates.yaml` count automatically. Partner data never enters the catalog (`CatalogModel` has no such field); model picker, tools and starter chains sort with `cheapestFirst` (price only). Tests flip affiliate flags and compare catalog order and the cheapest offer.
- **Empty states:** the Composer ("No provider set up") and the Tools page open the onboarding providers step or Settings, without partner links. LoRA training and Prompt AI keep their Settings links.
- **New packages (untested with a real key):** `cometapi` and `wavespeed` use the router's built-in specs (`router_spec: builtin`) and static catalogs from public docs; provider.yaml `untested: true` marks them in the source only (no UI badge; list in `adding-a-provider.md`). Details: [`providers/cometapi.md`](providers/cometapi.md), [`providers/wavespeed.md`](providers/wavespeed.md).

## Studio (Phase 4)

### Job flow

```
Composer ─ buildInput (catalog schema) ─ estimate (catalog / lazy price / free quote)
   │ job_preflight ──> core: inline data: URIs if the provider has no [upload]
   │                   └─> POST /v1/jobs/preflight   (skipped for OpenRouter image: jobs, router bug)
   │ job_submit ─────> core: budgets (global = router budget `ecru-global`, project = app.db + job sums)
   │                   └─> POST /v1/jobs {provider, model, input, estimated_cost_usd, save_to, budget}
   │                       job_threads ← roles of the reference slots
   ▼                   watcher per job: GET /v1/jobs/{id}?wait_secs=50 (long-poll) until done/failed
store ◀── job-event {phase, job, items} ──┘ on done: thread_roles per output, library cache, tray count,
                                            notification when the window is hidden or in the background
```

- `jobs.rs` holds the pure parts with tests: `skip_preflight`, `Phase::of` (waiting/running/done/failed/cancelled), `check_budgets`, `project_spend` (counted like the router's budgets), `router_body`, `inline_assets`.
- Running router jobs get a watcher again after a restart (`resume` once the router is healthy). Closing the window while jobs run hides it; on macOS the Dock icon brings it back (no menu bar item), elsewhere the tray icon (running count as tooltip).
- `library.rs` merges `GET /v1/jobs` and `GET /v1/assets` (filtered by the current project's collection) into items: one per asset, plus one per job without output (running, failed). The frontend loads pages of 500 (`library_page`) and appends them as they arrive.
- Projects are router collections: `save_to.collection` files outputs into the current project; a project without assets lives in `app.db` until its first job.
- Files dropped from Finder/Explorer or picked in a reference slot travel as bytes to `asset_import`, which writes a temp file and imports it with `POST /v1/assets`. `dragDropEnabled` stays off, so HTML5 drag and drop inside the window keeps working on Windows.

### Timeline level of detail and virtualization

The Phase 1e prototype rendered every asset as a React Flow node plus an SVG thread per reference and re-rendered the time axis on every pan frame. With 2,000 assets at minimum zoom this blocked the WebView's main thread for seconds per pan and crashed the WebContent process. Now (`src/features/timeline/lod.ts`, `overview.tsx`):

- **Culling:** React Flow only receives the cards inside the padded viewport (`renderRect`, snapped to screen-sized steps so small pans keep the same node list) and the threads between them. Cards are found by binary search on their x position.
- **LOD:** below 12 % zoom, or when more than `MAX_NODES` (400) cards would be inside the rectangle, no DOM node or thread is rendered; one canvas draws clusters per lane and 10 px screen cell instead. A click there zooms to the card level.
- **Minimap** is an own canvas (cards bucketed per lane and minimap pixel), not React Flow's SVG minimap with one rect per asset.
- **Axis** marks are rebuilt only when the zoom or the screen-sized window changes; panning moves their container with a transform.
- **Media:** thumbnails are the router's JPEG previews (`media://preview/<id>`), `loading="lazy"`, unmounted with their card; `<video>` only on hover at full detail and in the Inspector. At most `MAX_NODES` images exist at once.
- **Library** grid is virtualized (only visible rows plus two are mounted).
- **Stress checks:** `?stress=N` (2,000 / 5,000 sample assets), `scripts/stress-timeline.mjs` (Playwright WebKit, node count at minimum zoom, RSS trend, fails on a crash, more than `MAX_NODES` nodes or growing memory) and `scripts/stress-tauri.sh` (the real Tauri window, debug build, `ECRU_STRESS`).

### Motion

Tokens, keyframes, list and finish animations, the reduced-motion rule and the "no per-frame transitions on the canvas" rule: [`motion.md`](motion.md).

### Settings additions

- **Open providers folder** opens `<app data>/providers` (created if missing) in Finder/Explorer.
- **Budgets:** global (router budget `ecru-global`, counted from when it is set, enforced by Ecru and the router) and per project (`app.db`, enforced by Ecru before submit). The Composer shows what is left and blocks Generate when the estimate does not fit.
- **Blur explicit results** applies to timeline cards, the Inspector and the Library.
- Debug builds only: `ECRU_DATA_DIR` runs a separate profile (own app.db, router home, log and a file key store).

## MCP server

Other AI programs drive Ecru through its own MCP server ([`mcp-server.md`](mcp-server.md)): Streamable HTTP on `127.0.0.1` with a Bearer token (`mcp.rs`), ten tools (`mcp_tools.rs`), and `ecru mcp-stdio` as a stdio bridge for Claude Desktop. Catalog, input building, estimates and characters stay in the frontend: the core asks the window over the `mcp-bridge` event (`src/features/mcp/bridge.ts`) and then generates through `jobs::preflight` / `jobs::send` like the Composer. MCP jobs are recorded in `app.db` `mcp_jobs` (ledger source, tags, "Started by" in the Inspector). Off by default; the router's own MCP endpoint is never exposed.

## Updates and channels (Phase 1c)

- `tauri-plugin-updater` (native TLS) with the public key and `requireSignedVersion` in `tauri.conf.json`. The base config has **no endpoint**: a channel's endpoint and `createUpdaterArtifacts` come from a build-time config overlay. `dev` is generated by `scripts/release-dev` (tailnet URL, see `docs/release-dev.md`); `stable` will point at GitHub Releases in Phase 11 and never contains a tailnet address. Local builds report channel `local`.
- `ECRU_CHANNEL` and `ECRU_COMMIT` are compile-time env vars, exposed with the version through the `app_info` command.
- `update_check` (20 s timeout) and `update_install` (download, signature check by the plugin, install, relaunch) are core commands; the frontend never touches the updater directly. The startup check is silent on failure and never blocks.
- Router home backup before a router version change: see `docs/release-dev.md` › Data across updates.

## Studio prototype (Phase 1e)

- Clickable Studio, Inspector and Library on **sample data only**; no router or provider calls. Approval gate before Phase 2.
- Catalog types live in `src/catalog/types.ts` (handover B/E). `buildInput` (`src/catalog/input.ts`) turns the generic Composer state into the job `input`; `estimateCost` (`src/catalog/price.ts`) prices it from `priceHint`.
- `src/data/store.ts` is the single data source for the UI (assets, selection, Composer state, jobs). Since Phase 4 its `live` scenario reads the router library, the catalogs and job events through the core (`src/data/live.ts` maps router items to `Asset`); the sample scenarios stay for development and stress tests.
- Placeholder media in `public/sample/` is generated by `scripts/gen-sample-media.mjs` (Playwright + ffmpeg), about 0.9 MB.
- Timeline: React Flow (`@xyflow/react` 13) with our own time/lane layout (`src/features/timeline/layout.ts`), level of detail by zoom, hover lineage via a generated stylesheet so 2,000 nodes never re-render on hover.
- `dragDropEnabled: false` on all windows so HTML5 drag and drop (timeline to reference slot, files into slots) works on every platform. Native file paths come back in Phase 2 via Tauri's drop event.
- Prototype scenarios (sample, 2,000-asset stress set, empty, no provider, catalog error, timeline error) are in the command palette under "Prototype data".

## Status

Phase 1a: repo scaffold, pinned sidecar binary, i18n shell, CI. Phase 1b: Rust core basics (above). Phase 1c: build and update pipeline for dev test builds (`docs/release-dev.md`, `docs/signing-setup.md`). Phase 1d: design system and app shell. Phase 1e: Studio prototype on sample data (above). Phase 2: SpicyAPI router spec (`providers/spicyapi/`, `docs/providers/spicyapi.md`). Phase 3: provider packages, catalog layer, mock provider, Settings › Providers (above; `docs/providers/openrouter.md`). Phase 3b: SpicyAPI content levels by its own policy, real OpenRouter image and video runs, `llm.yaml` for Phase 5. Phase 4: Studio on live router data (above). Phase 5: prompt AI, presets, references, Character Studio (above). Phase 6: NanoGPT media (router spec + catalog), balances, exact edit prices (above). Phase 7: LoRA library, Composer LoRAs (SpicyAPI uploads, fal links), fal package, character LoRA wizard with data-driven training (above). Phase 8: local generation on ComfyUI (templates, LoRA loaders, workflow import, Settings › Local), local LoRA training with ai-toolkit, local prompt AI polish (above). Phase 8b: percent progress (ComfyUI websocket, provider fields), Wan 14B / Qwen-Image / inpaint templates with a mask brush, model download links, VRAM presets, RunPod training (above). Phase 9: Library (search, similar, filters, collections, review, bulk actions, ZIP), Tools page (ffmpeg and provider tools), chains, large references, private LoRA links (above). Phase 10: partner links (`config/affiliates.yaml`, labelled, off switch), first-run onboarding, free key check, CometAPI and WaveSpeed packages built from public docs (above). MCP server: Ecru as an MCP server for Claude Desktop, Claude Code and Cursor (above).

## Model pickers

Every model choice uses one table, `ModelMenu` in `src/components/model-picker.tsx`: search, provider filter, a sticky header with the columns Model · Elo · Provider · From, and family groups. A column shows only when a row fills it; the Elo and From headers sort (best Elo first, cheapest first), a second click or the Model header restores the default order. The user's favorites lead in every order; each row has a star (also in the right-click menu) and the search line a "Favorites" chip that shows only them. The list is one CSS grid that cmdk's wrappers pass down as subgrids, so columns line up across groups; below 420 px popover width (container query) the provider folds under the name. Group headings go through `makerName` (`src/components/text-models.ts`).

- **Media:** `ModelPicker` (Composer card) and `ModelSelect` (select-sized) feed it with `modelOptions` / `modelChoices` (`src/features/composer/options.ts`); From is the cheapest offer (`ModelOption.from`, `fromUsd` for sorting).
- **Text:** `TextModelPicker` / `TextModelMenu` (`src/components/text-model-picker.tsx`) is the only text-model choice: chat toolbar, Settings › Providers "Default text model", and the prompt-AI tasks (`TaskChoice`, `AiModelLine`; Settings › Prompts, Vector studio, Composer switcher, character and edit-prompt lines). One "Provider · Model" trigger; the menu switches the provider (the caller picks that provider's model), groups the provider's list by maker (`makerOf`: id prefix before `/`, else name patterns, else "Other"), shows input / output USD per 1M tokens (`tokenPrice`) when the list has prices, else "Included in plan" (OAuth / claude-code) or "Local" once in the header, and marks vision, reasoning and tools. With `needsTools` (chat) tool-less models are disabled. Stored values are unchanged (`{providerId, model}`, `chat.model.<provider>`, `llm_tasks`).

- **Models page and marks:** the Models tab (`src/features/models/`) lists every known model with its offers and availability. Favorites (app.db `model_favorites`) and Ecru's editorial picks (`src/data/model-notes.json`, `docs/model-notes.md`) live in `src/components/model-marks.ts`, keyed by the normalised name; `ModelMenu` shows "Favorites" first (then a caller's `picks` and `pinned` groups; the Models page does the same in every sort order) and marks picks "Recommended" in every picker. Logos: `docs/logos.md`.
- **Ecru Meta Data Updater:** `src-tauri/src/model_notes.rs` loads a newer, minisign-signed (updater key) and strictly validated `model-notes.json` from the public `ecru-meta` repo (URL in `config/meta.json`) on start, every 24 h and on "Check now" (Settings › About), caches it in app data and emits `model-notes`; `applyModelNotes` in `src/data/favorites.ts` swaps notes, families and picks at runtime. Publishing: `docs/model-notes.md`.

## Data export and import

Settings › Data writes everything into one `.ecru` file and merges such a file onto the existing data (never replaces it), with a backup before every import: `src-tauri/src/data_transfer.rs`, details in [`data-transfer.md`](data-transfer.md).

## Activity log

Every user-triggered action (generation, chain, MCP or chat run, retry, local upscale, media tool, training, import and export, editor and video-layer saves) is an entry in app.db (`activities`, `activity_steps`) from the first click on, with steps from the budget check, preflight, LoRA upload, reference preparation and router POST through queue, progress and saving, so a failure before any router job exists is recorded with the step it happened in. `src-tauri/src/activity.rs` stores the entries, emits `activity-event` (throttled to 4 a second per entry), keeps a redacted router debug trace, recovers entries cut off by a restart and prunes them (`activity.retentionDays`, default 30). Contract, step keys and where each action is instrumented: [`activity.md`](activity.md).
