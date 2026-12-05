# Mock provider fixtures

- `raw/catalog.json`: the model list `scripts/mock-provider.mjs` serves at `GET /v1/models` (hand-written; the server reads this file).
- `t2i-succeeded.json`: router replay fixture for `pnpm check:specs`, recorded from the mock server.
- `raw/e2e-input.json`: the job `input` the Composer logic builds for `mock/still-fast` with default controls. The frontend test (`src/catalog/packages.test.ts`) checks that `buildInput` produces it; the Rust end-to-end test (`src-tauri/src/e2e.rs`) submits it through the real router sidecar.
- `snapshots/entries.json`: `raw/catalog.json` through `catalog.yaml`, written by `UPDATE_SNAPSHOTS=1 cargo test`.
