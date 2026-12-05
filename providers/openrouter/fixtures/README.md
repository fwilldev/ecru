# OpenRouter fixtures

Catalog samples come from public, unauthenticated sources (with a key the responses are identical).

- `raw/images-models.json`: `GET https://openrouter.ai/api/v1/images/models` on 2026-12-05 (67 models), unchanged apart from formatting.
- `raw/videos-models.json`: `GET https://openrouter.ai/api/v1/videos/models` on 2026-12-05 (30 models), unchanged apart from formatting.
- `image-prefix-route.json`, `video-prefix-route.json`: router replay fixtures written from the response shapes in the public docs (image and video generation guides, https://openrouter.ai/docs/guides/overview/multimodal/). They check that the `image:`/`video:` prefixes Ecru's catalog uses route through the router's built-in spec.
- `image-t2i-succeeded.json`, `video-i2v-succeeded.json`: real exchanges from 2026-12-05 through router v0.1.0 (`recraft/recraft-v4.1-flash`, `tbc/mischief-1`), from the job trace. Generation ids, the base64 image and the data URI start frame are replaced, response headers dropped; status, bodies, usage and cost are unchanged.
- `raw/llm-models.json`: prompt AI model list (`GET https://openrouter.ai/api/v1/models`, public, 2026-12-05), 5 of 472 models, long fields dropped; vision from `architecture.input_modalities`.
