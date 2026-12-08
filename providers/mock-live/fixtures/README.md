# Mock live catalog fixtures

- `raw/responses.json`: every response `scripts/mock-provider.mjs` serves under `/live/` (URL → JSON body; hand-written). The Rust snapshot test replays the same map, so paging, filter, sort, limit, static models, overrides and defaults run exactly as against the server.
- `snapshots/entries.json`: the assembled catalog, written by `UPDATE_SNAPSHOTS=1 cargo test --lib catalog`.
