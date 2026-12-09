# Makernice

Provider package: `providers/makernice/` (`provider.yaml`, `catalog.yaml`, `overrides/`, `fixtures/`). Docs: https://makernice.com/docs (Markdown: https://makernice.com/docs.md, OpenAPI: https://makernice.com/openapi.json, https://makernice.com/llms.txt). **Untested with a real key**: every fact below comes from Makernice's own public pages and the pinned router's built-in spec (checked 2026-12-08).

Makernice (makernice.com, launched October 2026) is a prepaid API reseller for 21 video and image models from ByteDance, Kuaishou, MiniMax, Alibaba and Sand.ai behind one request shape. Top-ups from $15, no free credits, no subscription; failed runs are not charged, outputs blocked by output moderation are.

## API facts

| Step     | Request                                               | Notes                                                                                                                                                   |
| -------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth     | `Authorization: Bearer $MAKERNICE_API_KEY`            | Keys look like `mn-` + 48 characters.                                                                                                                   |
| Quote    | `POST https://api.makernice.com/v1/generations/quote` | Flat input (`model`, `mode`, `prompt`, …). Free; returns `id` (single use, 12 min) and `amount` in micro-USD. The router's `[prepare]` step.            |
| Submit   | `POST /v1/generations` `{quote_id, input}`            | `Idempotency-Key` header required (router: per-job uuid). 202 with `id`, `status: queued`.                                                              |
| Poll     | `GET /v1/generations/{id}`                            | `status` queued / generating / moderating / checking → succeeded / failed / canceled; `error.message`; `amount` micro-USD (router scales by 0.000001).  |
| Output   | `GET /v1/generations/{id}/outputs/{n}`                | `outputs[].url` is relative; requested with the key, answers 302 to a short-lived file link (router: `download_auth = true`). Files kept about 30 days. |
| Models   | `GET /v1/models`                                      | **Public** (no key). Ids, type, modes, resolutions, durations, aspect ratios, options and prices (micro-USD strings), no names, no JSON Schema.         |
| Pricing  | `GET /v1/pricing`                                     | **Public**. Unit prices per model × mode × resolution, also as `unit_price_usd`; per-reference surcharges for some image edits.                         |
| Key test | `GET /v1/generations?limit=1`                         | Free list of the account's generations; 401 `invalid_api_key` for a bad key. provider.yaml `key_check`. No balance route.                               |
| Upload   | none                                                  | Images must be public `https` URLs (JPEG/PNG/WebP, max 10 MB, no redirects).                                                                            |

Limits: 2 generations in progress per account and US$100 spend per UTC day by default; 60 writes/min per key. No OpenAI-compatible chat API (no `llm.yaml`).

## Catalog in Ecru

Live: two sources on the public `GET /v1/models` (one for video, one for image, so each gets its own default `mode`), sorted by `releasedAt`. The list has no names or schemas, so `overrides/<model id>.yaml` (generated from `/v1/models` and `/v1/pricing`, price list v18) add name, family, the input schema of the text mode and USD prices; a model added later gets a prompt-only default schema and no price until an override exists.

On 2026-12-08: 15 video models (Seedance 2.5 / 2.5 Flash / 2.0 / 2.0 Fast, MiniMax H3 / H3 Max / H3 Max Turbo, Wan 3.0 / 3.0 Prime, Kling 3.0 Pro / Standard / 4K, Kling 4.0, HappyHorse 1.1, MAGI-2) and 6 image models (Seedream 5.0 Pro / 5.0 / 5.5, Qwen3 Image, Qwen3 Pro Image, MiniMax H3 Image). Video is billed per second of `duration`, images per image.

- **Text modes only** (`t2v`, `t2i`). The API also has `i2v`, `flf` (first + last frame), `r2v` and `i2i`, but they take only public https image URLs and the router has no upload for Makernice, so Ecru's local references (inline data URIs) would be refused. Same choice as CometAPI.
- `mode` is a required input field. Ecru sends Advanced fields only when the user sets them, so the schema's `default` alone does not put `mode` into the request (see the providers-b report: a small generic change is needed).
- Content: `filtered`. The acceptable-use policy bans nudity and sexually explicit content (https://makernice.com/aup/), and outputs pass a moderation step.
- Names: HappyHorse 1.1 and MiniMax H3 Image use the spelling of the other packages so they merge. Not merged (not verified to be the same model): Makernice's "Seedream 5.0" vs. others' "Seedream 5.0 Lite", "Qwen3 Image" vs. OpenRouter's "Qwen Image 3".
- Ecru's own `quote` is not declared: the quote answers in micro-USD and `quote.price` has no divisor; the estimate comes from the override prices (exact for text modes).

## Unverified

- Everything about real responses: the router's built-in replay fixture is docs-derived.
- `key_check`: the list route's 2xx with a valid key is documented, not observed.
- Whether a `blocked` output (status `succeeded`, `url` empty) surfaces as a clear error in the router.

## First real run (checklist)

1. Store a key: onboarding's check lists generations.
2. One MiniMax H3 Max Turbo 480p 5 s text-to-video (about $0.15, the cheapest documented test clip). Save the sanitized debug trace as `providers/makernice/fixtures/minimax-t2v.json`.
3. One Seedream 5.5 1k image ($0.0176).
