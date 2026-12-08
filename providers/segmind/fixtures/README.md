# Segmind fixtures

No Segmind key exists; everything comes from public sources, checked 2026-12-08:

- `raw/responses.json`: the public model list `GET https://api.segmind.com/models?modality=…&sort=popular&limit=100&offset=…` (no key), trimmed to 11 image and 11 video models; the `offset=100` pages are emptied to end the paging.
- `raw/model-seedance-2.0.json`: the public per-model route `GET https://api.segmind.com/model/seedance-2.0` (what `detail` reads, `parameters_schema`), unchanged.
- `raw/pricing.json`: `GET https://api.segmind.com/model/<slug>/pricing` for the models priced in `overrides/` (slug → body), unchanged.
- `seedream-t2i.json`: router replay fixture for the built-in `segmind` spec (submit → status → status → result), shapes from https://docs.segmind.com/docs/serverless-api/async-inference; ids and URLs invented. Replace with a sanitized real trace after the first paid run.
