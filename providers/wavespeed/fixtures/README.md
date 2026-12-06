# WaveSpeedAI fixtures

No WaveSpeed key was available in Phase 10, so everything here comes from public sources (2026-12-06):

- `raw/*.llms.md`: WaveSpeed's public per-model docs (`https://wavespeed.ai/models/<model id>/llms.txt`), unchanged. `catalog.yaml` was transcribed from them (fields, defaults, ranges, list prices). The model list API (`/api/v3/models`) needs a key.
- `kling-i2v.json`: router replay fixture for the built-in `wavespeed` spec (submit → poll → poll), shapes from the predictions docs; ids and URLs invented. Replace with a sanitized real trace after the first paid run.
