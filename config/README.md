# Config

- `schemas/`: JSON Schemas (draft 2020-12) of the provider package files `provider.yaml`, `catalog.yaml` and `overrides/*.yaml`. The Rust core validates every package against them at startup.
- `affiliates.yaml` (Phase 10): affiliate ids per provider, filled into `signup.url`.
