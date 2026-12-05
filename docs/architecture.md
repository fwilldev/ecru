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
- **The router is pinned and unmodified.** The version and per-target SHA256 live in `scripts/router.lock.json`; `scripts/fetch-router` downloads and verifies it into `src-tauri/binaries/` (Tauri `externalBin`). The build fails if the sidecar is missing. Upgrades are deliberate: the router has no DB migrations yet, so back up its home directory first.
- **No forks, no upstream PRs.** New providers ship as TOML specs in `providers/`, loaded into the router's `<home>/providers/`.
- **Keys are BYOK** and stored only in the Rust core's key store, never in the frontend.
- **All UI text goes through i18n** (`src/i18n/en.json`).

## Rust core (Phase 1b)

All modules live in `src-tauri/src/`. Ecru is desktop-only: the frontend reaches the core only through Tauri IPC, there is no HTTP transport.

| Module           | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sidecar.rs`     | Starts `ai-media-router serve --bind 127.0.0.1:<free port> --home <app-data>/router`, health-checks `GET /v1/doctor`, restarts with exponential backoff (1 s … 30 s; `failed` after 5 crashes without a 60 s stable run), stops it on exit. Status (`starting`/`healthy`/`restarting`/`failed`/`stopped`, port, version) via the `router_status` command and the `router-status` event. Router stdout/stderr go to `<log dir>/router.log` (rotated at 5 MB). |
| `keys.rs`        | Key store: OS keychain via `keyring` (service `de.wss.ecru`, account = env var name), or `<app-data>/keys.json` with mode 0600 when no keychain answers (an existing file keeps winning so keys are never stranded). Commands `keys_status`, `key_set`, `key_delete`; values are never returned to the frontend. Only env names declared by valid provider packages (`auth.env`) are accepted. A key change restarts the router.                             |
| `db.rs`          | `<app-data>/app.db` (SQLite via `rusqlite`). Migrations are an append-only SQL list tracked by `PRAGMA user_version`; records use UUID ids and `updated_at`. Tables: `settings`, `thread_roles` (role per lineage edge), `job_threads` (roles per job until its outputs exist), `projects` (empty projects, project budgets). The router's DB is never touched.                                                                                              |
| `media.rs`       | `media://asset/<id>` and `media://preview/<id>` (Windows: `http://media.localhost/...`): the file path comes from `GET /v1/assets/{id}` (cached), the bytes straight from disk with single-range HTTP Range support (206/416), at most 4 MB per response and 6 requests at once. Paths outside the router home are refused.                                                                                                                                  |
| `ffmpeg.rs`      | Detects ffmpeg/ffprobe at startup (PATH plus Homebrew/MacPorts/snap dirs, because GUI apps on macOS get a minimal PATH) and passes the absolute paths to the router as `FFMPEG`/`FFPROBE`.                                                                                                                                                                                                                                                                   |
| `diagnostics.rs` | `export_diagnostics` writes `ecru-diagnostics-<unix time>.zip` to the Downloads folder: app and router logs, `/v1/doctor` output, versions, OS info. Every stored key value is replaced by `[REDACTED]`; prompts and media are not collected.                                                                                                                                                                                                                |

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

Commands: `providers_list`, `providers_rescan` (restarts the router only when specs or key names changed), `catalog_list {force, provider?}`, `catalog_store` (script catalogs), `provider_fetch`, `provider_open`, `settings_get`, `setting_set`.

The router re-reads `<home>/providers/*.toml` within a second (v0.1.0 `src/providers/mod.rs`), but a broken file there would stop it from starting, which is why only spec-checked files are copied.

### Note for Phase 5: prompt AI

Prepared in Phase 3b, not built: a package may ship `llm.yaml` ([`config/schemas/llm.schema.json`](../config/schemas/llm.schema.json)) with an OpenAI-compatible `base_url`, `key_env`, the model list endpoint and a suggested `default_model` (cheap, reads images). `providers.rs` validates it (schema; `key_env` must be in `auth.env`; `base_url` and `models.url` must pass the same host/https rule as `provider_fetch`) and `ProviderInfo.llm` carries it to Settings › Providers, which only shows the suggested model. OpenRouter and SpicyAPI have one; a local server (Ollama, LM Studio) is a user package with `auth: { type: none }`, `hosts: [localhost:11434]` and no `key_env`.

Phase 5 then needs: a chat client in the Rust core (key attached there, never in the frontend; same `allowed_url` check), model list loading through `llm.yaml` `models` (`where` filters mixed lists such as SpicyAPI's), a provider/model choice for the prompt AI in Settings, and vision input for reference images. No paid completions were made in Phase 3b; both model lists were fetched once for free.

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
- Running router jobs get a watcher again after a restart (`resume` once the router is healthy). Closing the window while jobs run hides it; the tray icon (count in the menu bar on macOS, tooltip elsewhere) brings it back.
- `library.rs` merges `GET /v1/jobs` and `GET /v1/assets` (filtered by the current project's collection) into items: one per asset, plus one per job without output (running, failed). The frontend loads pages of 500 (`library_page`) and appends them as they arrive.
- Projects are router collections: `save_to.collection` files outputs into the current project; a project without assets lives in `app.db` until its first job.
- Files dropped from Finder/Explorer or picked in a reference slot travel as bytes to `asset_import`, which writes a temp file and imports it with `POST /v1/assets`. `dragDropEnabled` stays off, so HTML5 drag and drop inside the window keeps working on Windows.

### Timeline level of detail and virtualization

The Phase 1e prototype rendered every asset as a React Flow node plus an SVG thread per reference and re-rendered the time axis on every pan frame. With 2,000 assets at minimum zoom this blocked the WebView's main thread for seconds per pan and crashed the WebContent process (analysis and numbers: `docs/phase-reports/phase4.md`). Now (`src/features/timeline/lod.ts`, `overview.tsx`):

- **Culling:** React Flow only receives the cards inside the padded viewport (`renderRect`, snapped to screen-sized steps so small pans keep the same node list) and the threads between them. Cards are found by binary search on their x position.
- **LOD:** below 12 % zoom, or when more than `MAX_NODES` (400) cards would be inside the rectangle, no DOM node or thread is rendered; one canvas draws clusters per lane and 10 px screen cell instead. A click there zooms to the card level.
- **Minimap** is an own canvas (cards bucketed per lane and minimap pixel), not React Flow's SVG minimap with one rect per asset.
- **Axis** marks are rebuilt only when the zoom or the screen-sized window changes; panning moves their container with a transform.
- **Media:** thumbnails are the router's JPEG previews (`media://preview/<id>`), `loading="lazy"`, unmounted with their card; `<video>` only on hover at full detail and in the Inspector. At most `MAX_NODES` images exist at once.
- **Library** grid is virtualized (only visible rows plus two are mounted).
- **Stress checks:** `?stress=N` (2,000 / 5,000 sample assets), `scripts/stress-timeline.mjs` (Playwright WebKit, node count at minimum zoom, RSS trend, fails on a crash, more than `MAX_NODES` nodes or growing memory) and `scripts/stress-tauri.sh` (the real Tauri window, debug build, `ECRU_STRESS`).

### Settings additions

- **Open providers folder** opens `<app data>/providers` (created if missing) in Finder/Explorer.
- **Budgets:** global (router budget `ecru-global`, counted from when it is set, enforced by Ecru and the router) and per project (`app.db`, enforced by Ecru before submit). The Composer shows what is left and blocks Generate when the estimate does not fit.
- **Blur explicit results** applies to timeline cards, the Inspector and the Library.
- Debug builds only: `ECRU_DATA_DIR` runs a separate profile (own app.db, router home, log and a file key store).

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

Phase 1a: repo scaffold, pinned sidecar binary, i18n shell, CI. Phase 1b: Rust core basics (above). Phase 1c: build and update pipeline for dev test builds (`docs/release-dev.md`, `docs/signing-setup.md`). Phase 1d: design system and app shell. Phase 1e: Studio prototype on sample data (above). Phase 2: SpicyAPI router spec (`providers/spicyapi/`, `docs/providers/spicyapi.md`). Phase 3: provider packages, catalog layer, mock provider, Settings › Providers (above; `docs/providers/openrouter.md`). Phase 3b: SpicyAPI content levels by its own policy, real OpenRouter image and video runs, `llm.yaml` for Phase 5. Phase 4: Studio on live router data (above).
