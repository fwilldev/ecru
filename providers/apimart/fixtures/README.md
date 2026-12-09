# APIMart fixtures

No APIMart key existed when the package was built (2026-12-08); nothing here comes from a paid run. The router's built-in `apimart` spec ships its own replay fixture (`image`), so the package adds none.

- `raw/responses.json`: catalog fixture, URL → body as the sources request it. The video page is the documented example of <https://docs.apimart.ai/en/api-reference/texts/models/list.md> (`wan2.6`, unchanged). The image page is **docs-derived**: the list's documented item shape with fields from the GPT-Image-2 page; `flux-2-pro` is there to show the id filter drops image ids the router would misroute. Replace with a real (trimmed) answer after the first run with a key.
- `raw/llm-models.json`: the documented `expand=category` example of the same page (`wan2.6`, `gpt-4o`), unchanged; the real list needs a key.
- `raw/models-list.md`: that docs page, unchanged.
- `raw/pricing.json`: real answers of the public, unauthenticated `GET https://api.apimart.ai/api/pricing/model?model=<id>` on 2026-12-08 (documented at <https://docs.apimart.ai/en/api-reference/texts/qwen3.8-max/pricing.md>), for the static models and the default prompt model.
- `raw/gpt-image-2.md`, `gemini-3-pro.md`, `seedream-5-lite.md`, `kling-v3.md`, `veo3.md`, `tasks-status.md`, `user-balance.md`: the model and API pages under <https://docs.apimart.ai/en/api-reference/> (`images/gpt-image-2/generation`, `images/gemini-3-pro/generation`, `images/seedream-5-lite/generation`, `videos/kling-v3/generation`, `videos/veo3/generation`, `tasks/status`, `account/user-balance`, each `.md`) on 2026-12-08, with the code samples removed (`tasks-status.md` keeps its JSON examples).
