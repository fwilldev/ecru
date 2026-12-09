# Black Forest Labs fixtures

No key existed (2026-12-08); everything comes from https://docs.bfl.ai and its public OpenAPI (`https://api.bfl.ai/openapi.json`).

- `flux-2-pro-ready.json`, `flux-2-pro-moderated.json`: router replay fixtures with the documented submit and `get_result` shapes; ids and URLs are made up.
- `raw/get-result-*.json`: the docs' example results. `raw/openapi-endpoints-summary.txt`: the endpoint list and request fields extracted from the OpenAPI, the source of `catalog.yaml`.
