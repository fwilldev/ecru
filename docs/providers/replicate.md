# Replicate

Provider package: `providers/replicate/` (`provider.yaml`, `catalog.yaml`, `fixtures/`). Docs: https://replicate.com/docs/reference/http. **Untested with a real key**: every fact below comes from public docs, the public OpenAPI file (https://api.replicate.com/openapi.json), public model pages and the pinned router's built-in spec (checked 2026-12-08).

## API facts

| Step      | Request                                                      | Notes                                                                                                                               |
| --------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Auth      | `Authorization: Bearer $REPLICATE_API_TOKEN`                 |                                                                                                                                     |
| Submit    | `POST /v1/predictions` `{version, input}`                    | `version` takes `owner/name` (official models only), `owner/name:<version id>` or a bare 64-character version id.                   |
| Poll      | `GET /v1/predictions/{id}`                                   | `status` starting / processing / succeeded / failed / canceled; files in `output`. API predictions are deleted after one hour.      |
| Upload    | `POST /v1/files` (multipart `content`)                       | The router passes `urls.get`, so library references work. Output files on replicate.delivery need the key (router `download_auth`). |
| Key check | `GET /v1/account`                                            | Free; provider.yaml `key_check`. No balance route.                                                                                  |
| Models    | `GET /v1/collections/{slug}`, `GET /v1/models`, `/v1/search` | **Key needed** (401 without). Model objects carry `latest_version.openapi_schema` (input schema) but no price.                      |

The router (v0.1.0) ships the built-in `replicate` spec without replay fixtures; the package adds one docs-derived fixture (`fixtures/flux-schnell-t2i.json`).

## Catalog in Ecru

- **Live** (with a key): the community models of the collections `text-to-image` and `text-to-video` (official ones filtered out), sorted by `run_count`, 40 each. They run by bare version id (`latest_version.id`): the model object has `owner` and `name` only as separate fields, and a catalog source cannot join two fields into `owner/name`. Names are the bare model name; no price (billed by GPU time).
- **Static**: 32 official models (`owner/name` ids, which only official models accept), transcribed from their public pages (`fixtures/raw/models/`), with the price tiers stated there: image — Nano Banana Pro/2, GPT Image 2, FLUX.2 Pro, FLUX 3.1 Image, FLUX.1 Kontext [pro], FLUX.1 [dev]/[schnell], Seedream 4.5/5.0 Lite, Qwen Image 2, Qwen Image Edit Plus, Z-Image Turbo, Ideogram 4.5, Recraft V4 Pro, Krea 3, Grok Imagine Image; video — Veo 3.1 (+Fast), Kling 3.0, Seedance 2.0/2.5, Hailuo 2.3, Wan 3.0, Wan 2.7 T2V/I2V, Ray 3.2, Gen-4.5, PixVerse V6, Vidu Q3 Pro, Grok Imagine Video, LTX-2 Pro.
- Derived prices: FLUX.2 Pro ($0.015 per run + $0.015 per output megapixel), Z-Image Turbo ($0.005 per megapixel at 1024×1024). Not in the tables: input-image megapixels (FLUX.2 Pro, Krea 3), video-reference tiers (Seedance), HDR tiers (Ray 3.2), Ideogram's source-image tiers.
- Content: `filtered`. The acceptable-use policy (https://replicate.com/acceptable-use-policy) prohibits "Distribution of obscene, defamatory, or otherwise offensive content"; the terms (https://replicate.com/terms) ban use "to create non-consensual nudity or illegal pornographic content". Official models carry their vendors' filters.
- Sign-up: https://replicate.com/signin. No affiliate link.

## Unverified

- Whether the API's `openapi_schema` uses inline enums (as the model pages show) or Cog's `allOf`/`$ref`; with `$ref`, enum fields of live models show as plain Advanced fields.
- Whether a bare version id runs every community model in the collections (documented, not tried).
- The replay fixture's response bodies (shapes from the reference, values invented).

## First real run (checklist)

1. Store a key: onboarding checks it with `GET /v1/account`.
2. Refresh the catalog; check the live entries and whether their enums survived.
3. One FLUX.1 [schnell] image ($0.003). Save the sanitized trace as `fixtures/flux-schnell-t2i.json`.
