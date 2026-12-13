# Config

- `schemas/`: JSON Schemas (draft 2020-12) of the provider package files `provider.yaml`, `catalog.yaml`, `overrides/*.yaml`, `llm.yaml`, `training.yaml`, workflow templates and `affiliates.yaml`. The Rust core validates every package against them at startup.
- `affiliates.yaml`: affiliate ids per provider id (`<id>: { affiliate_id: "…" }`), compiled into the Rust core and filled into `{{affiliate_id}}` of a package's `signup.url` when the package says `affiliate: true` and "Show partner links" is on. An empty or missing id means the plain link. Validated by `cargo test` (schema) and `pnpm check:specs` (ids belong to packages). Forks replace or delete the ids; see the README › Partner links and [`docs/affiliates.md`](../docs/affiliates.md).

## Model data

Ecru shows an Elo per media model and capability marks per text model. Neither needs a key on the user's side.

**Elo (media models).** `rankings/artificialanalysis.json` is a snapshot of the Artificial Analysis free media leaderboards (boards `t2i`, `edit`, `t2v`, `i2v`; per entry `slug`, `name`, `creator`, `elo`, `ci95`, and since 2026-12 AA's stable `id` and `creatorId`, which older readers ignore). The app bundles it; `src-tauri/src/intel.rs` serves it with `rankings/aliases.yaml` and `model-capabilities.yaml`. Matching (`src/catalog/rank-match.ts`) is exact, never fuzzy, since no Elo beats a wrong one:

1. The normalised display name (no "Maker: " prefix, no brackets, `3.0` = `3` = `V3`, resolution dropped, synonyms such as `Hy` = `Hunyuan`), and the provider model id as a second key when it keeps every word of the name.
2. A plain AA entry first; then an AA variant the offer names ("FLUX 3.1 Image Quality"); otherwise the best of AA's variants ("(max)", "(Fast)", …), shown as "≤ 1198" with the variant named in the tooltip.
3. `rankings/aliases.yaml`: AA slug → catalog names (a trailing `*` matches a prefix) or `id:<provider model id>`. Add only pairs you are sure of.

An offer whose maker (OpenRouter's "Maker: " prefix, a SpicyAPI `maker/model` family) contradicts AA's creator never matches; hosts such as Fal count as unknown. AA entries with a different bracketed date never match either.

**Capabilities (text models).** A provider's model list says what it says (vision, tools, reasoning, context window). What it leaves open comes from `models-dev.json`, a subset of [models.dev](https://models.dev) (MIT, public, no key) with per model `name`, `family`, `attachment`, `reasoning`, `tool_call`, input `modalities` and `limit.context`, deduplicated by model id (`<id>@<provider>` where a provider's entry differs). The core (`src-tauri/src/models_dev.rs`) bundles it, fetches `https://models.dev/api.json` at most once a day into app data (from the Rust side, so no CSP change), and fills each open flag by precedence: the provider's own flag › models.dev's entry for the same provider and id (`provider_map`) › models.dev entries with the same normalised id or name, where they all agree › unknown. An explicit `false` from the provider is never overridden. The picker's tooltips say "from provider" or "from models.dev"; the chat's tool gate uses the merged flag. The OpenRouter public model list is not used: models.dev already carries OpenRouter's models.

**Refreshing (maintainers).**

- `pnpm rankings:update`: new AA snapshot. Needs the maintainer key (`AA_API_KEY` or `~/.ecru-secrets/artificialanalysis.key`); lists the AA models no cached catalog offers.
- `pnpm rankings:check`: offline. Lists catalog models without an Elo per board with the closest AA names as alias candidates. Reads the app's catalog cache, else `src/catalog/fixtures/catalog-names.json`; `--write-fixture` refreshes that fixture from the cache (the matching tests use it).
- `pnpm models:update [api.json]`: new `models-dev.json` from models.dev (or a downloaded copy). `provider_map` (Ecru provider id → models.dev provider id) and `makers` live in the script.
