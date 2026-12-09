# Together AI

Provider package: `providers/together/` (`provider.yaml`, `catalog.yaml`, `overrides/`, `llm.yaml`, `fixtures/`). Docs: https://docs.together.ai. **Untested with a real key**: every fact below comes from Together's public docs, its OpenAPI file and Python SDK, and the pinned router's built-in spec (checked 2026-12-08).

## API facts

| Step      | Request                                              | Notes                                                                                                                                                                                                                                                                |
| --------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth      | `Authorization: Bearer $TOGETHER_API_KEY`            |                                                                                                                                                                                                                                                                      |
| Images    | `POST https://api.together.ai/v1/images/generations` | Synchronous, `data[].url`. Fields: `prompt`, `width`, `height`, `steps`, `seed`, `n`, `image_url` (Kontext), `reference_images` (FLUX.2, Google), `disable_safety_checker`, … (https://docs.together.ai/openapi.yaml)                                                |
| Video     | `POST /v2/videos` → `GET /v2/videos/{id}`            | `status` queued / in_progress / completed / failed / cancelled; `outputs.video_url`, `outputs.cost`; `error.message`. Images go in `media.frame_images[{input_image, frame}]` / `media.reference_images`. https://docs.together.ai/docs/inference/videos/overview.md |
| Models    | `GET /v1/models`                                     | **Needs a key** (401 without). Top-level array of `{id, type, display_name, organization, pricing}`; `type` is chat, image, video, …. Not in the current OpenAPI file; shape from the SDK's `ModelObject`.                                                           |
| Key check | `GET /v1/models`                                     | Free with a valid key; also the router's `auth_check`. No balance endpoint found.                                                                                                                                                                                    |
| Upload    | none                                                 | Together documents only URL inputs; the router spec has no `[upload]`, so Ecru inlines library references as data URIs (unverified that Together accepts them).                                                                                                      |

## Catalog in Ecru

Live: two sources on `GET /v1/models` (filtered to `type: image` and `type: video`, each with its own default schema), no static models, so the picker is empty until a key is stored.

- The list has no input schema and no media price. `overrides/m-*.yaml` (one per model) set family, canonical name and the price from https://docs.together.ai/docs/serverless/models.md (2026-12-08): image prices billed "by image" are Together's **estimates** (pass-through, they vary with size and quality, so they are lower bounds); FLUX.1 Kontext, FLUX.1.1 [pro] and FLUX.2 [max] bill **per megapixel** (`per_megapixel`, which the estimate does not use). Video: the catalog column says "price per video", but entries with a fixed resolution and length (Seedance 1.0, Hailuo 02, PixVerse v5, Vidu Q1, MiniMax Director) are priced per request and the others **per second** as the billing overview states ("Video generation: Per second of output"). Which reading is right is **unverified**.
- Schema overrides: `edit-reference-images.yaml` (FLUX.2 pro/dev/flex, Gemini 3 Pro Image, Flash Image 2.5), `edit-kontext.yaml`, `video-i2v.yaml`, `video-r2v.yaml`, `video-wan27-t2v.yaml`, `video-seedance-2.yaml`. Only one start frame and one reference image are offered, because both go into the nested `media` object (an item template per field).
- Models added later get the default schema and no price until an override exists.
- Router routing: the built-in spec sends ids matching its image globs to `/v1/images/generations`, all others to `/v2/videos`. Every image id in the catalog on 2026-12-08 matches a glob; a new image model with an unusual id would be sent to the video endpoint.

## Content

`filtered`: the Terms of Service forbid material that "is libelous, harmful to minors, obscene, or constitutes pornography" (https://www.together.ai/terms-of-service), and open-weight image models run a safety checker (`disable_safety_checker`). Passthrough models (Google, OpenAI, ByteDance, …) apply their vendors' filters.

## Text models (prompt AI)

`llm.yaml`: OpenAI-compatible `https://api.together.ai/v1/chat/completions`; the model list is filtered to `type: chat`. Default `Qwen/Qwen3.5-9B` (the docs' recommended vision model). The list has no vision flag. Passthrough chat models (Qwen3.6 Plus and up) require streaming, which Ecru uses anyway.

## Known issues

- **Preflight for images**: the router renders the top-level video poll step (`{{id}}`) in preflight for the synchronous image route and fails with "template variable `id` is not available", exactly like OpenRouter's `image:` route. Ecru skips preflight only for OpenRouter (`jobs::skip_preflight`), so Together image jobs fail before submit until that check covers this case.
- **Passthrough models** (all Google, OpenAI, ByteDance, Ideogram, video vendors) return `403 third_party_data_sharing_blocked` while the organization has zero data retention on, which is the default for new organizations; an admin must turn on prompt storage and passthrough models.
- `outputs.cost` is typed integer in the OpenAPI file, but the docs example shows `0.28`.

## First real run (checklist)

1. Store a key: the key check calls `/v1/models`. Save a trimmed response as `fixtures/raw/catalog.json` and check `display_name` and `type` values.
2. One Qwen Image (`$0.0058+`) at 1024×1024 (needs the preflight fix first).
3. One Seedance 2.5 5 s 480p from a public image URL, and compare `outputs.cost` with the price table.
