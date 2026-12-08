# Replicate fixtures

No Replicate key was available, so everything here comes from public sources (checked 2026-12-08):

- `raw/responses.json`: the two collection responses the catalog requests (`GET /v1/collections/text-to-image`, `…/text-to-video`). Those routes need a key, so the bodies are assembled in the documented collection/model-object shape (https://api.replicate.com/openapi.json, `collections.get`, `models.get`) from the public model pages: `latest_version.id` and the input schema (`openapi_schema.components.schemas.Input`) as each page embeds them, trimmed to that schema. `run_count` is left out (the pages do not show it). The pages show schemas with inline enums; the API may return Cog's `allOf`/`$ref` form instead (unverified).
- `raw/models/*.json`: per static model, the input schema and the billing tiers embedded in its public page `https://replicate.com/<owner>/<name>`; `catalog.yaml` `models` was transcribed from them.
- `flux-schnell-t2i.json`: router replay fixture for the built-in `replicate` spec (submit → poll → poll), shapes from the HTTP reference; ids and URLs invented. Replace with a sanitized real trace after the first paid run.
