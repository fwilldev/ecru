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

## Status

Phase 1a: repo scaffold, pinned sidecar binary, i18n shell, CI. The sidecar manager, key store, `app.db` and design system follow in later Phase 1 steps.
