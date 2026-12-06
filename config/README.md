# Config

- `schemas/`: JSON Schemas (draft 2020-12) of the provider package files `provider.yaml`, `catalog.yaml`, `overrides/*.yaml`, `llm.yaml`, `training.yaml`, workflow templates and `affiliates.yaml`. The Rust core validates every package against them at startup.
- `affiliates.yaml`: affiliate ids per provider id (`<id>: { affiliate_id: "…" }`), compiled into the Rust core and filled into `{{affiliate_id}}` of a package's `signup.url` when the package says `affiliate: true` and "Show partner links" is on. An empty or missing id means the plain link. Validated by `cargo test` (schema) and `pnpm check:specs` (ids belong to packages). Forks replace or delete the ids; see the README › Partner links and [`docs/affiliates.md`](../docs/affiliates.md).
