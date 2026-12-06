# CometAPI fixtures

No CometAPI key was available in Phase 10, so everything here comes from public sources (2026-12-06):

- `raw/models-public.json`: `GET https://api.cometapi.com/api/models` (no key), trimmed (`pricing_content` shortened). Source of the model ids in `catalog.yaml`.
- `raw/openapi/*.json`: CometAPI's public OpenAPI files (`https://apidoc.cometapi.com/api/openapi/…`), unchanged. `catalog.yaml` fields are a subset of these; `src/catalog/packages.test.ts` checks it.
- Router replay fixtures: none here. The router's built-in spec ships its own (`image`, `image-seedream-url`, `videos-multipart`), which `pnpm check:specs` replays. Add a sanitized real trace after the first paid run.
