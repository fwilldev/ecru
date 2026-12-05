# fal fixtures

No fal key was available in Phase 7, so everything here comes from public sources (2026-12-05):

- `raw/openapi/*.json`: fal's public OpenAPI per endpoint (`https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=<id>`), unchanged. `catalog.yaml` was written from these (`$ref`/`anyOf` flattened, `sync_mode` dropped); `src/catalog/fal.test.ts` checks that every catalog field exists in the OpenAPI input with the same type.
- `flux-lora-t2i.json`: router replay fixture for the router's built-in fal spec (submit → status → result) with a LoRA link, shapes from the queue API docs and the OpenAPI output schema; ids and URLs invented. Replace with a sanitized real trace after the first paid run.
