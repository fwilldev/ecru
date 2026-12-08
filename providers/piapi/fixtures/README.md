# PiAPI fixtures

No PiAPI key was available, so everything here comes from public sources (checked 2026-12-08):

- `raw/*.md`: PiAPI's per-endpoint docs (`https://piapi.ai/docs/<path>.md`, listed in `https://piapi.ai/docs/llms.txt`), unchanged; file name = path with `/` → `_`. `catalog.yaml` was transcribed from them (fields, defaults, ranges, list prices). PiAPI has no model list endpoint.
- `seedance-t2v.json`, `nano-banana-2-t2i.json`, `failed.json`: router replay fixtures for the package `router.toml` (submit → poll), shapes from the docs' examples; ids, URLs and the error text invented. Replace with sanitized real traces after the first paid run.
