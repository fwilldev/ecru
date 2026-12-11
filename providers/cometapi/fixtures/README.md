# CometAPI fixtures

No CometAPI key was available in Phase 10, so everything here comes from public sources (first 2026-12-06, refreshed 2026-12-11):

- `raw/models-public.json`: `GET https://api.cometapi.com/api/models` (no key), image and video items only, fields trimmed. Source of the model ids in `catalog.yaml`.
- `raw/llm-models.json`: the same list, `model_type: text` items only (what `llm.yaml` keeps), fields trimmed. Contains the `llm.yaml` default models.
- `raw/openapi/*.json`: CometAPI's public OpenAPI files (`https://apidoc.cometapi.com/api/openapi/…`, named after their path), unchanged. `catalog.yaml` fields are a subset of these, and ids not in the model list are model ids from them; `src/catalog/packages.test.ts` checks it.
- Router replay fixtures: none here. The router's built-in spec ships its own (`image`, `image-seedream-url`, `videos-multipart`), which `pnpm check:specs` replays. Add a sanitized real trace after the first paid run.
