# CometAPI

Provider package: `providers/cometapi/` (`provider.yaml`, `catalog.yaml`, `fixtures/`). Docs: https://apidoc.cometapi.com. **Untested with a real key**: no CometAPI key was available in Phase 10; every fact below comes from public docs, the public model list and the pinned router's built-in spec (checked 2026-12-06). Settings and onboarding show the package as "Untested with a real key".

## API facts

| Step   | Request                                                                                                        | Notes                                                                                                                                 |
| ------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Auth   | `Authorization: Bearer $COMETAPI_API_KEY`                                                                      |                                                                                                                                       |
| Video  | `POST https://api.cometapi.com/v1/videos` (multipart: `model`, `prompt`, `seconds`, `size`, `input_reference`) | Poll `GET /v1/videos/{id}`; `completed` / `failed` / `error`; output `video_url`. `input_reference` takes public HTTPS URLs only.     |
| Image  | `POST /v1/images/generations` (OpenAI-compatible, synchronous)                                                 | `data[].url` or `data[].b64_json`. Routed by the spec for `gpt-image-*`, `dall-e-*`, `doubao-seedream-*` or the `image:` prefix.      |
| Models | `GET https://api.cometapi.com/api/models`                                                                      | Public, no key: id, name, `model_type`, `features`, pricing; **no input schemas**. `/v1/models` needs a key.                          |
| Schema | `https://apidoc.cometapi.com/api/openapi/…openapi.json`                                                        | Public OpenAPI per model family (Seedance, Veo, images…), list in `https://apidoc.cometapi.com/llms.txt`.                             |
| Key    | none free                                                                                                      | The stats route needs a separate personal access token, so there is no `balance` and no `key_check`: onboarding says "no free check". |

The router (v0.1.0) ships a **built-in `cometapi` spec** with three replay fixtures (`image`, `image-seedream-url`, `videos-multipart`), so the package declares `router_spec: builtin`; `pnpm check:specs` replays them.

## Catalog in Ecru

Static `catalog.yaml`, three models whose shapes the built-in spec wires: Seedream 5.0 Lite (`doubao-seedream-5-0-260128`, image), Seedance 2.0 Mini (`doubao-seedance-2-0-mini`, video), Veo 3.1 Fast (`veo3.1-fast`, video). Fields are a subset of the public OpenAPI (`src/catalog/packages.test.ts` checks ids and fields); `size` for Seedream is left to the provider default because its values are not documented per model. Prices are the router's price catalog offers, which cite cometapi.com model pages (list price × discount ratio): $0.028/image; Seedance Mini $0.032/s (480p) and $0.064/s (720p); Veo 3.1 Fast $0.08/s (720p), $0.096/s (1080p), $0.24/s (4K).

- **Text to video only.** `/v1/videos` takes references as public HTTPS URLs and the spec has no upload; Ecru inlines library references as data URIs, which CometAPI would refuse. Image-to-video needs a router upload path first.
- Content: `filtered`. Requests pass through to ByteDance and Google, whose filters apply; terms: https://apidoc.cometapi.com/support/terms-of-service.
- Sign-up: https://www.cometapi.com/console/sign-up. Affiliate program (20 % per top-up, Tolt): see [`../affiliates.md`](../affiliates.md); the package stays `affiliate: false` until an id is set.

## First real run (checklist)

1. Store a key, check the Composer lists the three models with prices.
2. One Seedream image (≈ $0.03). Compare the response with the router fixture `image-seedream-url`.
3. One Seedance 2.0 Mini 4 s at 864x496 (≈ $0.13). Save the sanitized debug trace as `fixtures/seedance-mini.json`.
