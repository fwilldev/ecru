# Pollo AI fixtures

No Pollo key was available; everything here comes from public sources, checked 2026-12-08:

- `raw/model-specs.json`: `GET https://api.pollo.ai/api/v1/model-specs` (public, keyless), trimmed to the curated models. Shows the id form (`path` after `/v1/generation/`).
- `raw/<brand>--<model>.md`: Pollo's per-model docs, `https://docs.pollo.ai/<brand>/<model>.md` (e.g. `https://docs.pollo.ai/kling-ai/kling-v3.md`), unchanged. `catalog.yaml` was transcribed from their OpenAPI `input` (text-to-* variant).
- `raw/get-task-status.md`: `https://docs.pollo.ai/task/get-task-status.md` (status response, `costUsd`, error shape).
- `raw/credit-balance.md`: `https://docs.pollo.ai/credits/balance.md` (balance route).
- `kling-t2v.json`: router replay fixture for the built-in `pollo` spec (submit → poll → poll), shapes from the two docs above; ids, URLs and the cost invented. The router ships no Pollo fixture. Replace with a sanitized real trace after the first paid run.
