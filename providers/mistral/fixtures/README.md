# Mistral fixtures

No key existed (2026-12-08).

- `raw/llm-models-documented.json`: the response example of `GET /v1/models` as printed on https://docs.mistral.ai/api/endpoint/models (checked 2026-12-08). It is a bare array, while the OpenAPI schema (`ModelList`) wraps the items in `{object: list, data: […]}`; `llm.yaml` follows the schema.
