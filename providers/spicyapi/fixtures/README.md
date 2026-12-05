# SpicyAPI fixtures

- `*.json`: router replay fixtures from real jobs on 2026-12-05 (sanitized), see `docs/providers/spicyapi.md` › Fixtures and checks.
- `raw/catalog.json`: real catalog response (`GET /api/v1/models?includeSchema=1&includeExamples=1`, 2026-12-05), 21 of 643 endpoints plus 12 `-lora` endpoints added in Phase 7 (flux.1, flux.2 klein, z-image, qwen-image, wan 2.2, ltx-2, pony-xl, p-image, krea; `examples` dropped), `request_id` removed.
- `snapshots/entries.json`: `raw/catalog.json` through `catalog.yaml` plus the package overrides, written by `UPDATE_SNAPSHOTS=1 cargo test` (src-tauri/src/catalog.rs) and read by the frontend snapshot test.
- `raw/llm-models.json`: prompt AI model list (`GET https://api.spicyapi.ai/v1/models`, 2026-12-05), 6 chat and 2 media entries of 636, for the `llm.yaml` `where` filter test.
- `raw/character-catalog.json`: the two `openai/gpt-image-2` endpoints (text-to-image and edit) from the live catalog (2026-12-05), used to pin the Character Studio inputs of the paid Phase 5 run (`src/characters/studio.test.ts`).
