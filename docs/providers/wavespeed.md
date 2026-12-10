# WaveSpeedAI

Provider package: `providers/wavespeed/` (`provider.yaml`, `catalog.yaml`, `fixtures/`). Docs: https://wavespeed.ai/docs. **Untested with a real key**: no WaveSpeed key was available in Phase 10; every fact below comes from public docs and the pinned router's built-in spec (checked 2026-12-06). Settings and onboarding show the package as "Untested with a real key".

## API facts

| Step    | Request                                                           | Notes                                                                                                                                     |
| ------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Auth    | `Authorization: Bearer $WAVESPEED_API_KEY`                        |                                                                                                                                           |
| Submit  | `POST https://api.wavespeed.ai/api/v3/{model id}` (input as body) | Returns `data.id`. https://wavespeed.ai/docs/what-are-predictions.md                                                                      |
| Poll    | `GET /api/v3/predictions/{id}/result`                             | `data.status` created / processing / completed / failed; outputs `data.outputs[]`. Predictions and uploads are deleted after 7 days.      |
| Upload  | `POST /api/v3/media/upload/binary` (multipart `file`)             | Returns `data.download_url`; the router's `[upload]`, so library references work.                                                         |
| Balance | `GET /api/v3/balance`                                             | `data.balance` in USD; free. provider.yaml `balance`, also onboarding's key check.                                                        |
| Models  | `GET /api/v3/models`                                              | **Needs a key** (401 without). Public instead: `https://wavespeed.ai/llms.txt` and per model `https://wavespeed.ai/models/<id>/llms.txt`. |

The router (v0.1.0) ships a **built-in `wavespeed` spec** without replay fixtures; the package adds one docs-derived fixture (`fixtures/kling-i2v.json`, ids and URLs invented), replayed by `pnpm check:specs`.

## Catalog in Ecru

Static `catalog.yaml`, transcribed from the public per-model docs (`fixtures/raw/*.llms.md`; `src/catalog/packages.test.ts` checks every field appears there):

| Model                                   | Task     | Price (model page)                                          |
| --------------------------------------- | -------- | ----------------------------------------------------------- |
| `wavespeed-ai/z-image/turbo`            | T2I, I2I | $0.005 per image                                            |
| `kwaivgi/kling-v2.1-i2v-pro`            | I2V      | $0.09 per second (5 s $0.45, 10 s $0.90)                    |
| `bytedance/seedance-2.5/image-to-video` | I2V      | per second: 480p $0.162, 720p $0.324, 1080p $0.81, 4k $1.62 |

- Content: `filtered` (safety checkers on by default; the acceptable-use policy bans explicit content, https://wavespeed.ai/static/acceptable-use). WaveSpeed lists `*-spicy` variants; they are not in the curated list, and the id rule would rate them explicit.
- Terms §8.5 forbid scraping, so the catalog uses only the published llms.txt docs, not the model pages' HTML.
- Sign-up: partner link `https://wavespeed.ai/?ref={{affiliate_id}}` (id in `config/affiliates.yaml`; without it the plain site). Affiliate program (10 %, max $150 per customer, Tolt): see [`../affiliates.md`](../affiliates.md).

## First real run (checklist)

1. Store a key: onboarding's check reads the balance.
2. One Z-Image Turbo image ($0.005). Save the sanitized debug trace as `fixtures/z-image-t2i.json`.
3. One Kling 2.1 Pro 5 s from a library image ($0.45): confirms the upload path.
