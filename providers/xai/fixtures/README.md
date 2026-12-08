# xAI fixtures

No xAI key was available, so everything here comes from xAI's public docs, fetched 2026-12-08 as
markdown (`https://docs.grok.com/<path>.md`; docs.x.ai redirects there):

- `raw/llms.txt`: https://docs.grok.com/llms.txt (page index).
- `raw/developers_rest-api-reference_inference_models.md`: .../developers/rest-api-reference/inference/models (list endpoints `/v1/image-generation-models`, `/v1/video-generation-models`, `/v1/language-models` with response examples).
- `raw/developers_rest-api-reference_inference_images.md`, `..._videos.md`: request/response bodies of image generation and video generation/poll.
- `raw/developers_rest-api-reference_inference_other.md`: `GET /v1/api-key` (key check).
- `raw/developers_models.md`, `raw/developers_pricing.md`, `raw/model_*.md` (.../developers/models/<id>): model ids, aliases, list prices.
- `raw/developers_model-capabilities_images_generation.md`, `..._video_generation.md`, `..._video_reference-to-video.md`: per-model limits (resolutions, durations, reference counts, `quality`, `last_frame`).
- `raw/responses.json`: the two media model lists as the catalog requests them (URL → body). Shape and fields from the docs' response examples; the docs examples list only `grok-imagine-image` and `grok-imagine-video`, the other three rows are the ids from the models/pricing pages, with invented fingerprints and timestamps.
- `raw/llm-models.json`: `/v1/language-models` in the documented shape; ids from the pricing page, prices converted to the documented unit (USD cents per 100 M tokens), fingerprints/timestamps partly invented.
- `video-i2v.json`, `image-t2i.json`: router replay fixtures for the built-in `xai` spec (shapes from the reference pages; ids and URLs invented). Replace with sanitized real traces after the first paid run.
