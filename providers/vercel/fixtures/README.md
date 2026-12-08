# Vercel AI Gateway fixtures

No Vercel key was available; everything here comes from public sources (checked 2026-12-08):

- `raw/catalog.json`: `GET https://ai-gateway.vercel.sh/v1/models` (public, no key), trimmed to every `image` and `video` item plus two language and one embedding item (to exercise the filters), and per item to `id, object, created, released, owned_by, name, description, type, tags, pricing`. Both catalog sources read it.
- `raw/llm-models.json`: the same list trimmed to four language models (one text-only) and one image model (dropped by llm.yaml's `where`).
- `kling-i2v.json`: router replay fixture for the built-in `vercel` spec's video flow (start → status pending → status completed), shapes from https://vercel.com/docs/ai-gateway/modalities/video-generation; ids and URLs invented. The router ships its own `image` fixture. Replace with a sanitized real trace after the first paid run.
