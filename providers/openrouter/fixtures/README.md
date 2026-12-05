# OpenRouter fixtures

No OpenRouter key exists yet; everything here comes from public, unauthenticated sources.

- `raw/images-models.json`: `GET https://openrouter.ai/api/v1/images/models` on 2026-12-05 (67 models), unchanged apart from formatting.
- `raw/videos-models.json`: `GET https://openrouter.ai/api/v1/videos/models` on 2026-12-05 (30 models), unchanged apart from formatting.
- `image-prefix-route.json`, `video-prefix-route.json`: router replay fixtures written from the response shapes in the public docs (image and video generation guides, https://openrouter.ai/docs/guides/overview/multimodal/). They check that the `image:`/`video:` prefixes Ecru's catalog uses route through the router's built-in spec.
