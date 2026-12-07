# Novita fixtures

No key existed when the package was built (2026-12-07), so nothing here comes from a real paid run.

- `t2i-url.json`, `t2v-succeeded.json`, `i2v-frames-succeeded.json`, `video-failed.json`: router replay fixtures with the request and answer shapes from the public docs (`raw/ming-image-txt2img.md`, `raw/minimax-h3.md`). Ids and URLs are made up; the frame is a 1×1 PNG.
- `raw/llm-models.json`: real answer of the public `GET https://api.novita.ai/openai/v1/models` on 2026-12-07, trimmed to 6 of 48 models.
- `raw/prices.json`: real answer of the public `POST https://api-server.novita.ai/v1/product/batch-price` (what novita.ai/pricing loads) for the MiniMax H3 SKUs on 2026-12-07; USD = `basePrice0 / pricePrecision / 10000`.
- `raw/*.md`: excerpts of <https://docs.novita.ai/llms-full.txt> on 2026-12-07 (Ming text-to-image, MiniMax H3, user balance).

Replace the replay fixtures with real job traces (keys, ids and signed URLs redacted) after the first paid run.
