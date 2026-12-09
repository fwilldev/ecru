# Venice fixtures

No key existed (2026-12-08).

- `t2i-sync.json`: router replay fixture with the documented request/answer shape of `POST /api/v1/image/generate`; the image is a tiny made-up WebP.
- `raw/catalog.json`: real answer of the public `GET https://api.venice.ai/api/v1/models?type=image` (2026-12-08), unchanged (54 models); source of the catalog and `overrides/price-*.yaml`.
- `raw/llm-models.json`: real answer of the public `GET /api/v1/models` (text), trimmed to 3 of 138 models.

Replace the replay fixture with a real trace after the first paid run.
