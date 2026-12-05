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

| Module           | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sidecar.rs`     | Starts `ai-media-router serve --bind 127.0.0.1:<free port> --home <app-data>/router`, health-checks `GET /v1/doctor`, restarts with exponential backoff (1 s … 30 s; `failed` after 5 crashes without a 60 s stable run), stops it on exit. Status (`starting`/`healthy`/`restarting`/`failed`/`stopped`, port, version) via the `router_status` command and the `router-status` event. Router stdout/stderr go to `<log dir>/router.log` (rotated at 5 MB).   |
| `keys.rs`        | Key store: OS keychain via `keyring` (service `de.wss.ecru`, account = env var name), or `<app-data>/keys.json` with mode 0600 when no keychain answers (an existing file keeps winning so keys are never stranded). Commands `keys_status`, `key_set`, `key_delete`; values are never returned to the frontend. Only names in `KNOWN_KEYS` are accepted (Phase 3 replaces this list with the provider packages' env names). A key change restarts the router. |
| `db.rs`          | `<app-data>/app.db` (SQLite via `rusqlite`). Migrations are an append-only SQL list tracked by `PRAGMA user_version`; records use UUID ids and `updated_at`. Tables so far: `settings`, `thread_roles`. The router's DB is never touched.                                                                                                                                                                                                                      |
| `media.rs`       | `media://asset/<id>` and `media://preview/<id>` (Windows: `http://media.localhost/...`) proxy `/v1/assets/{id}/file` and `/preview`, with single-range HTTP Range support (206/416).                                                                                                                                                                                                                                                                           |
| `ffmpeg.rs`      | Detects ffmpeg/ffprobe at startup (PATH plus Homebrew/MacPorts/snap dirs, because GUI apps on macOS get a minimal PATH) and passes the absolute paths to the router as `FFMPEG`/`FFPROBE`.                                                                                                                                                                                                                                                                     |
| `diagnostics.rs` | `export_diagnostics` writes `ecru-diagnostics-<unix time>.zip` to the Downloads folder: app and router logs, `/v1/doctor` output, versions, OS info. Every stored key value is replaced by `[REDACTED]`; prompts and media are not collected.                                                                                                                                                                                                                  |

App logs go to the OS log dir (`app.log`, 5 MB, three rotated files kept) through `tauri-plugin-log`; every line passes key redaction.

### Router key precedence (verified in v0.1.0 `src/config.rs`)

The router builds its env from `<home>/config.toml` `[env]` (a `keychain:<service>` value there is resolved from the OS keychain) and then **overrides it with the process environment** (`vars.extend(std::env::vars())`). The keychain is only consulted through such a `config.toml` marker. So:

1. Process environment wins, then `config.toml` / keychain marker.
2. Ecru's router home (`<app-data>/router`) never gets a `config.toml`. Keys reach the router only as env vars from Ecru's key store, so nothing is stored twice.
3. Before spawning, Ecru removes every `KNOWN_KEYS` name, `AI_MEDIA_ROUTER_HOME` and `AI_MEDIA_ROUTER_TOKEN` from the inherited environment, so a key in the user's shell profile cannot override the key store. `GET /v1/keys` reports `source: "environment"` for keys set this way (covered by the sidecar test).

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
- `/v1/assets/{id}/file` and `/preview` ignore `Range` and return the whole file. `media.rs` therefore fetches the whole file once, keeps it in a 256 MB in-memory cache and answers ranges from there. If large videos make this too heavy, read the file from the router's asset dir instead.

## Updates and channels (Phase 1c)

- `tauri-plugin-updater` (native TLS) with the public key and `requireSignedVersion` in `tauri.conf.json`. The base config has **no endpoint**: a channel's endpoint and `createUpdaterArtifacts` come from a build-time config overlay. `dev` is generated by `scripts/release-dev` (tailnet URL, see `docs/release-dev.md`); `stable` will point at GitHub Releases in Phase 11 and never contains a tailnet address. Local builds report channel `local`.
- `ECRU_CHANNEL` and `ECRU_COMMIT` are compile-time env vars, exposed with the version through the `app_info` command.
- `update_check` (20 s timeout) and `update_install` (download, signature check by the plugin, install, relaunch) are core commands; the frontend never touches the updater directly. The startup check is silent on failure and never blocks.
- Router home backup before a router version change: see `docs/release-dev.md` › Data across updates.

## Studio prototype (Phase 1e)

- Clickable Studio, Inspector and Library on **sample data only**; no router or provider calls. Approval gate before Phase 2.
- Catalog types live in `src/catalog/types.ts` (handover B/E). `buildInput` (`src/catalog/input.ts`) turns the generic Composer state into the job `input`; `estimateCost` (`src/catalog/price.ts`) prices it from `priceHint`.
- `src/data/store.ts` is the single data source for the UI (assets, selection, Composer state, simulated jobs). Phase 2 replaces `loadAssets`, the sample catalog and the job simulation with Rust-core commands and events; components keep reading the same store.
- Placeholder media in `public/sample/` is generated by `scripts/gen-sample-media.mjs` (Playwright + ffmpeg), about 0.9 MB.
- Timeline: React Flow (`@xyflow/react` 13) with our own time/lane layout (`src/features/timeline/layout.ts`), level of detail by zoom, hover lineage via a generated stylesheet so 2,000 nodes never re-render on hover.
- `dragDropEnabled: false` on all windows so HTML5 drag and drop (timeline to reference slot, files into slots) works on every platform. Native file paths come back in Phase 2 via Tauri's drop event.
- Prototype scenarios (sample, 2,000-asset stress set, empty, no provider, catalog error, timeline error) are in the command palette under "Prototype data".

## Status

Phase 1a: repo scaffold, pinned sidecar binary, i18n shell, CI. Phase 1b: Rust core basics (above). Phase 1c: build and update pipeline for dev test builds (`docs/release-dev.md`, `docs/signing-setup.md`). Phase 1d: design system and app shell. Phase 1e: Studio prototype on sample data (above). Phase 2: SpicyAPI router spec (`providers/spicyapi/`, `docs/providers/spicyapi.md`).
