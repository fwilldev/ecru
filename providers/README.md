# Providers

Provider packages: one folder per provider (router spec, catalog, `llm.yaml`, fixtures). Discovered automatically; adding a provider means adding a folder, not app code.

Each `router.toml` is checked offline with `pnpm check:specs` (pinned router `spec check` + fixture replay). Top-level `fixtures/*.json` are router replay fixtures; `fixtures/raw/` holds raw samples for the catalog layer. Per-provider notes: `docs/providers/`.
