# Adding a provider

A provider is one folder. Ecru discovers it at startup (and on **Settings › Providers › Refresh**); no app code changes. This guide builds a complete package from YAML and TOML only.

## Where packages live

| Location                                                                                    | Who                                 | Notes                                                                                           |
| ------------------------------------------------------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------- |
| `providers/<id>/` in this repo                                                              | built-in, shipped in the app bundle | May also contain a `catalog.ts` loader (reviewed code we ship).                                 |
| `<app data>/providers/<id>/` (macOS: `~/Library/Application Support/de.wss.ecru/providers`) | your own                            | YAML/TOML only; a `catalog.ts` there is ignored. Same `<id>` as a built-in package replaces it. |

The folder name is the provider id. It must equal `id` in `provider.yaml` and `key` in `router.toml`.

```
<id>/
  provider.yaml    required: name, links, key env vars, allowed hosts, sign-up link
  router.toml      how the router talks to the API (omit with `router_spec: builtin`)
  catalog.yaml     which models exist and what their inputs are
  overrides/*.yaml optional corrections per model or family
  fixtures/        router replay fixtures (*.json) and raw catalog samples (raw/)
```

Every YAML file is validated against the JSON Schemas in [`config/schemas/`](../config/schemas/). The `yaml-language-server` comment in the examples gives completion in editors for packages inside this repo; for your own folder, point it at a local copy of the schema. A broken package does not block the start: Settings lists it as **Invalid** with the reasons, and its router spec is not loaded.

## Step by step: a minimal package

The example is a fictional image API at `api.acme.example` with an async job API: `POST /v1/jobs` returns `{id}`, `GET /v1/jobs/{id}` returns `{state, images[], cost_usd}`. The test `docs_example_is_a_valid_package` in `src-tauri/src/providers.rs` reads the three files below straight from this page, so they stay correct.

### 1. `provider.yaml`

<!-- file: acme/provider.yaml -->

```yaml
# yaml-language-server: $schema=../../config/schemas/provider.schema.json
id: acme
name: Acme Images
docs: https://docs.acme.example
terms: https://acme.example/terms
capabilities: [image]
auth:
  type: key
  env: [ACME_API_KEY] # must end in _KEY, _TOKEN or _SECRET
hosts: [api.acme.example] # the only hosts Ecru sends this key to (catalog, quotes)
signup:
  url: https://acme.example/signup
```

`auth.env` names are the only names the key store accepts for this provider; Ecru passes the stored values to the router as environment variables. Catalog requests send the key as `Authorization: Bearer <key>` unless `auth.header`/`auth.prefix` say otherwise.

### 2. `router.toml`

The router ([ai-media-router](https://github.com/jutsuhq/ai-media-router), pinned, see `docs/provider-spec.md` in its repo) runs the jobs. Ecru checks the file with the router's offline `spec check` and copies it to `<router home>/providers/<id>.toml`.

<!-- file: acme/router.toml -->

```toml
key = "acme"
name = "Acme Images"
catalog = []
docs = "https://docs.acme.example"
model_hint = "Model id from Ecru's catalog, e.g. `acme/sketch`."
base_url = "https://api.acme.example"
cost_unit = "USD"

[auth]
type = "bearer"
env = ["ACME_API_KEY"]

[submit]
url = "/v1/jobs"
body = { model = "{{model}}", input = "{{input}}" }
capture = { id = "/id" }

[poll]
url = "/v1/jobs/{{id}}"
status = "/state"
success = ["done"]
failure = ["failed"]
error = "/error"
cost = "/cost_usd"
outputs = ["/images"]
```

If the pinned router already has a spec with this key (e.g. `openrouter`), skip the file and write `router_spec: builtin` in `provider.yaml`.

### 3. `catalog.yaml` (static)

Without a model list API, describe the models by hand. `schema` is the JSON Schema of the job `input`; Ecru builds the controls from it.

<!-- file: acme/catalog.yaml -->

```yaml
# yaml-language-server: $schema=../../config/schemas/catalog.schema.json
models:
  - id: acme/sketch
    name: Acme Sketch
    family: acme-sketch
    modality: image
    tasks: [text-to-image, image-to-image]
    pricing:
      - { unit: per_image, price: 0.01 }
    schema:
      type: object
      required: [prompt]
      properties:
        prompt: { type: string }
        aspect_ratio: { type: string, enum: ["1:1", "16:9", "9:16"], default: "1:1" }
        seed: { type: integer }
        image_url: { type: string, format: uri, description: Optional sketch to follow }
        line_weight: { type: number, minimum: 0.5, maximum: 3, default: 1 }
```

### 4. Load it

1. Copy the `acme` folder into `<app data>/providers/`.
2. **Settings › Providers › Refresh.** Acme appears with **Needs key**, a key field and a **Create account** button.
3. Save a key. The router restarts with it; the catalog shows one model.

What the translation makes of this schema: `aspect_ratio` and `seed` become common controls, `image_url` an image slot (role reference), `line_weight` an Advanced field, the price $0.01 per image.

## Declarative catalogs

When the provider has a model list API, point at it instead of listing models. Each `fields` entry is a JSON Pointer into one item of the list. The mock provider (`providers/mock/`) is the tested reference: start `node scripts/mock-provider.mjs`, and a debug build of Ecru lists its three models.

```yaml
sources:
  - url: http://127.0.0.1:8799/v1/models # host must be in provider.yaml `hosts`
    auth: false # true (default): send the key; without a stored key the catalog waits for one
    items: /models # pointer to the array
    fields:
      id: /id # required; the exact `model` the router receives
      name: /name
      family: /family
      modality: /modality # image | video | audio; other items are skipped
      tasks: /tasks
      schema: /input_schema # JSON Schema 2020-12 of the input
      pricing: /pricing # [{variant, unit, price}]
      quantity_field: /quantity_field # e.g. duration in seconds
      # optional content hints: explicit (bool), tags (string[]), policy (+ policy_map), available (bool)
    defaults: { modality: image } # for lists that omit a field
```

`providers/spicyapi/catalog.yaml` shows the full set, including `policy_map` and a free price `quote`. Declarative catalogs are cached for 24 hours per provider; Refresh forces a reload, and a failed reload keeps the last good list with a hint.

Only if neither form fits (e.g. OpenRouter's capability lists are not JSON Schema), a **built-in** package may ship `catalog.ts`, implementing `CatalogSource` (`src/catalog/source.ts`). It runs in the frontend and reaches the provider only through the `provider_fetch` command, which enforces `hosts` and attaches the key.

## How the translation reads a schema

- **Order:** `x-ui.order` descending when present, else key order.
- **Prompt:** the field `prompt` (or an `x-ui.primary` text field). Models without one get no prompt.
- **Media slots:** string or array fields with `format: uri`, `contentMediaType`, `x-ui.widget: upload|multi-upload` or a URL-like name. Kind from the MIME type or name (`image`, `video`, `audio`, `mask`); image role from the name (`last`/`end` → last frame, `reference`, `style`, `first`/`start`, else first frame for video and reference for images).
- **Common controls:** `aspect*` enum → aspect ratio; `resolution`/`size` enum → resolution; numeric `*duration*` → duration (min, max, step, enum options); boolean `generate_audio`/`audio` → audio; `seed`; `negative_prompt`; `camera*` enum → camera.
- **LoRA:** an array field named `*lora*` with `{url|path|id, scale|weight|strength}` items.
- **Everything else** goes unchanged to Advanced. `if`/`then`/`else`/`allOf`/`oneOf`/`anyOf` are passed through for validation.
- **Pricing:** `pricing[].variant` is `field=value;…` (URL-encoded) or a bare value when one field selects the tier; variant fields come from `x-pricing.variantFields` or `x-ui.affects_price`. A price-affecting field outside the table marks the estimate as a lower bound.
- **Content level** (per provider and model): 1. override `content`; 2. the provider's own marking: an explicit flag, `spicy`/`uncensored`/`nsfw`/`explicit` as a word in id, name or tags, then its mapped `policy` label; 3. a safety switch in the schema (`enable_safety_checker`, …) means filtered; 4. `content` in `provider.yaml` (the package default, e.g. `permissive` for a provider that does not filter itself, like SpicyAPI), else filtered. Labels never gate anything.

## Overrides

One file per model or family in `overrides/`. Later files (by name) win.

```yaml
match: acme/sketch* # id or glob, or a list of them
content: permissive # beats every other rule
controls: # replaces the generic control of the same kind; the field leaves Advanced
  - { kind: camera, field: camera_move, presets: [orbit, dolly_in] }
hide: [line_weight] # drop from Advanced
lora: # LoraSupport, or null to remove a detected one
  field: loras
  max: 2
  itemShape: url_scale
  source: [url]
  baseFamilies: [acme-sketch]
```

## Text models for the prompt AI (`llm.yaml`, optional)

The prompt AI (Enhance, Describe image, Shot list, Character Studio) talks to any OpenAI-compatible chat API. A package declares one in `llm.yaml` ([`config/schemas/llm.schema.json`](../config/schemas/llm.schema.json)); it then appears in **Settings › Prompt AI** with Test connection, its model list and the per-task choice. The core attaches the key; the frontend never sees it.

```yaml
# yaml-language-server: $schema=../../config/schemas/llm.schema.json
api: openai # chat completions at <base_url>/chat/completions, streamed (SSE)
base_url: https://api.acme.example/v1
key_env: ACME_API_KEY # must be in provider.yaml auth.env; omit for keyless local servers
models:
  url: https://api.acme.example/v1/models
  items: /data # default
  id: /id # default
  name: /name # default; falls back to the id
  vision: /capabilities/vision # optional; default: /architecture/input_modalities, /input_modalities, /capabilities/vision, /vision
  where: { /task: chat } # optional: keep only items with this value, for mixed lists
default_model: acme/vision-mini # cheap and able to read images; counts as vision-capable when the list has no flag
extra_body: # optional hints merged into every request; sent once more without them on HTTP 400
  reasoning: { enabled: false }
```

Both URL hosts must be listed in `provider.yaml` `hosts`, and must be `https` (plain `http` only for `localhost`/`127.0.0.1`), the same rule as catalog requests. Images go to the model as `image_url` parts with `data:` URLs (the router's 512 px JPEG preview), which also works for Ollama (it does not fetch image URLs).

**A text-only provider is one folder with two small files**, e.g. the bundled `providers/openai/`:

```yaml
# provider.yaml
id: openai
name: OpenAI
docs: https://developers.openai.com/api/docs
capabilities: [text] # no media: not offered in the Composer's model picker
auth: { type: key, env: [OPENAI_API_KEY] }
hosts: [api.openai.com]
---
# llm.yaml
api: openai
base_url: https://api.openai.com/v1
key_env: OPENAI_API_KEY
models: { url: "https://api.openai.com/v1/models" }
default_model: gpt-6-luna
```

Local servers need no key: `providers/ollama/` (`http://localhost:11434/v1`) and `providers/lmstudio/` (`http://localhost:1234/v1`) are bundled. Any other keyless OpenAI-compatible server can be added in **Settings › Prompt AI › Custom endpoint** (name + base URL, stored in `app.db`); a server that needs a key gets a package like the one above in `<app data>/providers/`.

Bundled: `providers/{openrouter,spicyapi,nanogpt,openai,ollama,lmstudio}/llm.yaml`. Real model list samples for the tests are in `fixtures/raw/llm-models.json`.

## Before you open a pull request (built-in packages)

1. `fixtures/*.json`: at least one router replay fixture (a job's debug trace has the same shape). No keys, account ids, signed URLs or personal data.
2. `fixtures/raw/catalog.json`: a real model list response (trimmed) for declarative catalogs; document its origin in `fixtures/README.md`.
3. `pnpm check:specs` (router spec check + replay), then `UPDATE_SNAPSHOTS=1 cargo test` in `src-tauri` and `pnpm test` to create the snapshots (`fixtures/snapshots/entries.json`, `src/catalog/__snapshots__/<id>.models.json`). Review the snapshot diff like code.
4. Facts and quirks go to `docs/providers/<id>.md`.
