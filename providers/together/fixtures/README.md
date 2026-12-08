# Together AI fixtures

No Together key was available (2026-12-08); everything here comes from public sources.

- `raw/serverless-models.md`: https://docs.together.ai/docs/serverless/models.md, unchanged (checked 2026-12-08). Source of the model ids, names and prices in `overrides/m-*.yaml`.
- `raw/catalog.json`: **docs-derived**, not a real response. `GET https://api.together.ai/v1/models` answers 401 without a key and the OpenAPI file (https://docs.together.ai/openapi.yaml) no longer describes it; the item shape (`id`, `object`, `created`, `type`, `display_name`, `organization`, `pricing`) is `ModelObject` from Together's Python SDK (https://github.com/togethercomputer/together-python/blob/main/src/together/types/models.py), a top-level array as that SDK reads it. Ids, names and types are the serverless catalog's image and video tables plus three chat models; `created` and `pricing` values are placeholders. Replace with a trimmed real response after the first keyed run.
- Router replay: the built-in `together` spec ships its own fixtures (`image-base64`, `image-prefix`); no package fixture.
