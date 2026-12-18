# Recraft fixtures

No key existed (2026-12-08); everything comes from https://www.recraft.ai/docs and its OpenAPI.

- `generate-vector.json`: router replay fixture with the documented request and answer shape; the URL is made up.
- `raw/pricing.md`, `raw/models_overview.md`: the docs pages the catalog prices and model names come from.
- `tool-inpaint.json`, `tool-erase-region.json` (2026-12-18): router replay fixtures for the `tool:` route with the documented request and both answer shapes (`data[].url`, `image.url`); URLs made up.
- `raw/tools/*.md` (2026-12-18): the tool pages (inpainting, erase region, outpainting, replace/generate background, remove background) the editor entries come from.
