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
  training.yaml    optional LoRA trainers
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

Optional: a free **balance** request, shown in Settings › Providers; the Composer refuses a job whose estimate is above it.

```yaml
balance:
  url: https://api.acme.example/v1/balance # host must be in `hosts`
  method: GET # or POST
  value: /data/usd # JSON Pointer to the USD balance (number or decimal string)
  header: x-api-key # optional: another key header than auth.header for this route, no prefix
  divisor: 10000 # optional: the value is in smaller units (Novita: 1/10000 USD)
```

Optional: a free **key check** for onboarding's "Add key" when there is no balance request: a GET that answers 2xx only with a valid key (e.g. a models or key-info route). Never point it at a paid route.

```yaml
key_check: { url: https://api.acme.example/v1/models } # host must be in `hosts`
```

Optional flags: `required: true` lists the package first in onboarding (reserved for Ecru's required providers); `untested: true` marks a package built from public docs without a real key. The app does not show it; keep the list below current.

Packages untested with a real key: `cometapi`, `novita`, `wavespeed`.

#### Sign-up and partner links (`signup`)

`signup.url` is the page behind "Create account" (shown for packages without a key, in Settings › Providers and onboarding). For a partner link put `{{affiliate_id}}` where the id goes and set `affiliate: true`:

```yaml
signup:
  url: https://acme.example/?ref={{affiliate_id}} # query, fragment or path (/r/{{affiliate_id}})
  affiliate: true # requires {{affiliate_id}} in url
```

The id itself goes into [`config/affiliates.yaml`](../config/affiliates.yaml), keyed by the package id, never into the package:

```yaml
acme:
  affiliate_id: abc123
```

Ecru fills the id in only when `affiliate: true`, and an id is set; the button is then labelled as a partner link. Otherwise the placeholder is stripped: its query parameter or fragment is dropped, and a path-style link falls back to the site's root. A user package in the app data folder can declare `signup` like any other; ids still come only from the bundled `config/affiliates.yaml`. A package with a resolved partner link is marked "Recommended" and listed first in Settings › Providers and onboarding; model order and prices never use partner status. Programs and how to join: [`affiliates.md`](affiliates.md).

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

Patterns that proved useful (see `providers/nanogpt/router.toml`):

- **Synchronous images and asynchronous videos in one spec:** make the synchronous endpoint the top-level `[submit]` (with `outputs`, no `[poll]`) and give the asynchronous one a `[[route]]` with `strip_prefix = "video:"`; the catalog then prefixes video ids. This keeps the router's preflight working for the synchronous jobs (a fallback to a top-level poll step that needs `{{id}}` breaks it, as with OpenRouter's built-in `image:` route).
- **Providers that take files inline:** `[upload] type = "data_uri"`. The router then resolves `{{asset:…}}` itself, and the free quote sees the same data URI.
- **Status shapes you cannot pin down from the docs:** until a real run shows the answer, leave out `status` and list several `outputs` and `error` pointers; the job finishes when an output appears and fails when an error does (NanoGPT's spec did this until its first real video; SpicyAPI keeps it for pending assets).
- **Inline base64 results without a MIME type:** ask for URLs if the API offers them (`response_format: url`); `output_mime` labels every base64 result with one type, even when the bytes are JPEG.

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

`providers/spicyapi/catalog.yaml` shows the full set, including `policy_map` and a free price `quote`.

### Which form?

Model lists are loaded live from the provider wherever it has a list endpoint; static lists only where it has none.

| The provider has …                                                        | Use                                                                                                            |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| a model list with input schemas (and prices)                              | `sources`                                                                                                      |
| a model list with ids, names and types only                               | `sources` + `defaults`/`overrides/` for schema and price, or `detail` when a per-model endpoint has the schema |
| a list, but some models are missing from it or need a hand-written schema | `sources` + `models` (both in one file)                                                                        |
| no model list                                                             | `models`                                                                                                       |

`providers/mock-live/` is the tested reference for everything below (paging, filter, static models, overrides, `detail`); `node scripts/mock-provider.mjs` serves it.

**Precedence** for `modality`, `tasks`, `schema`, `pricing` and `quantity_field`: a fetched `detail` (schema, pricing) → the list item → a static model of the same id → an override (`schema_mode: replace` beats everything) → the source's `defaults`. Other fields: the list item, then `defaults`. Items without a usable modality after all that are skipped.

**Live and static together.** Static `models` are always listed: also without a key and when the fetch fails (with the usual hint). A live item with the same id wins and takes from the static entry only the fields it lacks.

```yaml
sources:
  - url: https://api.acme.test/v1/models
    items: /data
    fields: { id: /id, name: /name, modality: /type }
models:
  - { id: acme/legacy, name: Legacy, modality: image, tasks: [upscale], schema: { … } } # not in the list
```

**Filter, sort, limit.** Every condition must hold; `not: true` negates one. On an array value `equals`/`in`/`glob` hold when any element matches. `sort` orders numbers numerically, missing values last; `limit` keeps the first n after both.

```yaml
filter:
  - { pointer: /type, in: [text-to-image, text-to-video] }
  - { pointer: /visibility, equals: private, not: true }
  - { pointer: /owner, glob: "black-forest-labs*" } # also: { pointer: /deprecated, exists: false }
sort: { pointer: /run_count, desc: true }
limit: 200
```

**Paging.** Pages are fetched until one is empty, there is no next page, or `max_pages` (default 10). Filter, sort and limit run over all pages.

```yaml
paging: { param: page, size_param: per_page, size: 100 } # page 1, 2, … (`start` changes the first)
paging: { param: offset, offset: true, size_param: limit, size: 100 } # offset 0, 100, …
paging: { next: /next } # the response holds the next page's URL (absolute or relative)
paging: { next: /next_cursor, cursor_param: cursor } # … or a cursor for `?cursor=`
```

**Labels.** `fields.tasks` may point at a string or an array; the translation already maps common labels (`text-to-image` → `t2i`, `image-to-video` → `i2v`, …). `modality_map` turns provider labels into a modality, `task_map` maps labels the translation does not know.

```yaml
fields: { id: /id, modality: /type, tasks: /type }
modality_map: { text-to-image: image, text-to-video: video }
task_map: { upscaling: upscale, matting: bg_remove } # value: one task or a list
```

**Defaults** may hold a whole input schema and a price table, e.g. prompt only for an image list:

```yaml
defaults:
  schema: { type: object, required: [prompt], properties: { prompt: { type: string } } }
  pricing: [{ unit: per_image, price: 0.01 }]
```

**Lazy details.** When the list has no schema but a per-model endpoint does, `detail` fetches it when a model is opened in the Composer (never for the whole list), with the key when `auth` is set; the host must be in `hosts`. Its values replace the list's, the result is cached with the catalog (24 h), and on errors the entry keeps its schema (from `models`, overrides or `defaults`).

```yaml
detail:
  url: https://api.acme.test/v1/models/{{id}} # the id is inserted as is, slashes kept
  schema: /openapi_schema/input # pointers into the response
  pricing: /pricing
  name: /title # optional
  description: /summary # optional
```

**Quotes.** `quote` is one request or a list; the first entry whose `match` (glob on the model id) fits prices a model. The body's string `{{model}}` and `{{input}}` are replaced whole, `"$merge": "{{input}}"` merges the input's fields into the body, and `strip_prefix` removes a routing prefix from the id. Before quoting, Ecru replaces local references (`{{asset:…}}`) with what the router's upload returns for this provider (URL, provider id or data URI), so prices that grow with reference images come out exact; the router reuses that upload for the job. A built-in package with `catalog.ts` may ship a `catalog.yaml` that holds only `quote` (NanoGPT):

```yaml
quote:
  - match: "video:*"
    strip_prefix: "video:"
    url: https://api.nano-gpt.com/api/estimate-video-cost
    body: { model: "{{model}}", settings: "{{input}}" }
    price: /cost
  - url: https://api.nano-gpt.com/api/estimate-image-cost
    body: { $merge: "{{input}}", model: "{{model}}", nImages: 1 }
    price: /cost
```

POST through `provider_fetch` is allowed only to these URLs. Declarative catalogs are cached for 24 hours per provider; Refresh forces a reload, and a failed reload keeps the last good list with a hint.

Only if neither form fits (e.g. OpenRouter's capability lists and NanoGPT's UI parameter descriptors are not JSON Schema), a **built-in** package may ship `catalog.ts`, implementing `CatalogSource` (`src/catalog/source.ts`). It runs in the frontend and reaches the provider only through the `provider_fetch` command, which enforces `hosts` and attaches the key.

## How the translation reads a schema

- **Order:** `x-ui.order` descending when present, else key order.
- **Prompt:** the field `prompt` (or an `x-ui.primary` text field). Models without one get no prompt.
- **Media slots:** string or array fields with `format: uri`, `contentMediaType`, `x-ui.widget: upload|multi-upload` or a URL-like name. Kind from the MIME type or name (`image`, `video`, `audio`, `mask`); image role from the name (`last`/`end` → last frame, `reference`, `style`, `first`/`start`, else first frame for video and reference for images).
- **Common controls:** `aspect*` or `ratio` enum → aspect ratio; `resolution`/`size` enum → resolution; numeric `*duration*` → duration (min, max, step, enum options); boolean `generate_audio`/`audio` → audio; `seed`; `negative_prompt`; `camera*` enum → camera.
- **LoRA:** an array field named `*lora*` with `{url|path|id, scale|weight|strength}` items becomes `LoraSupport` (next section).
- **Item templates (`x-ecru`):** for APIs that want wrapped items instead of flat fields. On a media field, `item` is the shape of one entry (`{{url}}`, `{{role}}`), `roles` the image role per position and `roleValues` the provider's word for each role; on the prompt, `item` holds `{{text}}`. `field` sends the values to another input field, and items that share one array field are joined, prompt first. MiniMax H3 on Novita (`providers/novita/catalog.yaml`) takes `content: [{type: text, text}, {type: image_url, image_url: {url}, role: first_frame}]`:

  ```yaml
  prompt:
    type: string
    x-ecru: { field: content, item: { type: text, text: "{{text}}" } }
  frames:
    type: array
    maxItems: 2
    items: { type: string, format: uri }
    x-ecru:
      field: content
      item: { type: image_url, image_url: { url: "{{url}}" }, role: "{{role}}" }
      roles: [first, last]
      roleValues: { first: first_frame, last: last_frame }
  ```

- **Nested bodies:** a property name with dots is a nested field: `parameters.duration` is sent as `{parameters: {duration}}`, a digit segment makes an array (`instances.0.prompt` → `{instances: [{prompt}]}`). Detection (prompt, controls, media kind) uses the last segment, so `input.prompt` is the prompt and `parameters.resolution` the resolution control; variant and quantity fields keep the dotted name.
- **Required Advanced fields** the user leaves empty are sent with their schema `default` (other defaults are left to the provider).
- **Fixed values:** a property with `const` is always sent with that value and never shown (Luma's `type: video`, the body `model` of an endpoint-style API).
- **Endpoint-style specs** (the router's `{{model}}` is an endpoint, the real model sits in the body, e.g. Runway, Vidu): give each model its own catalog id `endpoint#variant` with `model: { const: … }`; the core sends the router only the part before `#`.
- **Everything else** goes unchanged to Advanced. `if`/`then`/`else`/`allOf`/`oneOf`/`anyOf` are passed through for validation.
- **Pricing:** `pricing[].variant` is `field=value;…` (URL-encoded) or a bare value when one field selects the tier; variant fields come from `x-pricing.variantFields` or `x-ui.affects_price`. A price-affecting field outside the table marks the estimate as a lower bound. `x-pricing.references` (`{base, each, included}`) prices reference images per output image: `base` replaces the tier price once a reference is given, `each` is added per reference beyond `included`.
- **Content level** (per provider and model): 1. override `content`; 2. the provider's own marking: an explicit flag, `spicy`/`uncensored`/`nsfw`/`explicit` as a word in id, name or tags, then its mapped `policy` label; 3. a safety switch in the schema (`enable_safety_checker`, …) means filtered; 4. `content` in `provider.yaml` (the package default, e.g. `permissive` for a provider that does not filter itself, like SpicyAPI), else filtered. Labels never gate anything.

## LoRAs

A model takes LoRAs when its schema has an array field named `*lora*` whose items have a reference (`path`, `url`, `lora_url` or `id`) and a strength (`scale`, `weight` or `strength`). The translation turns it into `LoraSupport`:

| Field          | From                                                                                                                                                                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `field`, `max` | the field name and its `maxItems` (1 without it; set more with an override)                                                                                                                                                                                                           |
| `itemShape`    | `url_scale` for `{url, scale}`, `id_scale` for `{id, scale}`, else `custom` with a `template` such as `{ path: "{{url}}", scale: "{{scale}}" }`                                                                                                                                       |
| `scale`        | `minimum`/`maximum`/`default` of the strength property (the Composer's slider range)                                                                                                                                                                                                  |
| `source`       | `url` for links, plus `provider_upload` when provider.yaml says `lora: { upload: true }`; `provider_id` for `id` items                                                                                                                                                                |
| `baseFamilies` | the model's family (or id) mapped by `loraBaseFamily` in `src/catalog/schema.ts`: `flux.1`, `flux.2`, `flux.2-klein-4b/9b`, `flux.3-klein`, `z-image`, `qwen-image`, `qwen-image-2`, `wan2.1`, `wan2.2`, `wan2.2-5b`, `ltx-2`, `sdxl`; other families keep their name without `-lora` |

Wan-style models with several LoRA lists keep the plain `loras` one; the others stay in Advanced. A library LoRA is offered only when its base family is in `baseFamilies` (untagged LoRAs pass with no hint) and its source fits: a local file needs `provider_upload` or a link of its own.

provider.yaml declares how the provider takes files:

```yaml
lora:
  upload: true # local .safetensors go through the router's [upload]; the returned reference goes into the field
  upload_ttl_secs: 86400 # how long that reference stays valid; Ecru caches it and uploads again before it runs out
```

Without `lora` (or with `upload: false`, e.g. a router spec whose upload is `data_uri`) only links are sent. Correct the rest with an override; its `lora` fields merge into the detected support:

```yaml
match: [acme/sketch-lora, acme/sketch-lora/*]
lora:
  max: 3
  baseFamilies: [acme-sketch, flux.1]
  template: { path: "{{url}}", scale: "{{scale}}", transformer: both } # extra fixed values are kept as text
```

At job time the Composer writes `{{lora:<library id>}}` where the template says `{{url}}`/`{{id}}`; the core replaces it before preflight, quote and submit with the link, the provider reference, or the upload (cached per LoRA and provider in app.db).

Private or gated links (Hugging Face, Civitai) come with a one-time token in the LoRA dialog. A provider that can fetch them itself declares the import endpoint; without it the core downloads the file once (the token goes only to the link's own host, never along a redirect to a CDN) and the LoRA becomes a local file:

```yaml
lora:
  import:
    url: https://api.acme.ai/v1/files/import # POST {url, token} with the key; the host must be in `hosts`
    result: /data/uri # JSON pointer to the provider reference in the answer
```

The token is never stored, logged or put into events and errors (the core replaces it with `[REDACTED]`).

## LoRA training (`training.yaml`, optional)

A package that offers LoRA training declares its trainers; the character LoRA wizard lists them with price and duration and starts one only after an explicit confirm of the exact price ([`config/schemas/training.schema.json`](../config/schemas/training.schema.json); bundled example: `providers/fal/training.yaml`, tested one: `providers/mock/training.yaml`).

```yaml
trainers:
  - id: acme/lora-trainer # the provider's id, shown and stored with the run
    name: Acme LoRA trainer
    base_family: acme-sketch # the result's base family in the LoRA library
    min_images: 4
    steps: { default: 1000, min: 100, max: 5000 } # optional; sent as {{steps}}
    price: { usd: 0.002, per: step, min_usd: 0.2 } # or { usd: 2, per: run }
    duration: "about 10 min"
    poll_secs: 15
    dataset:
      upload: # POST with the key → signed PUT of the zip without the key
        url: https://api.acme.example/v1/uploads
        body: { content_type: application/zip, file_name: "{{file_name}}" }
        upload_url: /upload_url
        file_url: /file_url
    submit:
      url: https://api.acme.example/v1/train
      body: { images_url: "{{dataset_url}}", trigger: "{{trigger_word}}", steps: "{{steps}}" }
      request_id: /id
      status_url: /status_url # optional: URLs the provider hands back
      response_url: /result_url
    status: { url: "{{status_url}}", state: /state, done: [done], failed: [failed], error: /error }
    result: { url: "{{response_url}}", lora_url: /lora/url, error: /error }
```

The dataset is a zip of `0001.png` + `0001.txt`, … with the trigger word in front of every caption. URLs with the key (upload ticket, submit, status, result) must be on hosts in provider.yaml `hosts`, also the status/result URLs a run returns. On success the core downloads the `.safetensors` (checked like a local file) into the LoRA library, linked to the character, with the provider link kept as its URL.

### Local trainers (`local`)

A **bundled** package with `local: { api: command, program: python, entry: run.py }` in provider.yaml can declare trainers that run on this computer instead of an API (`providers/local-ai-toolkit/`). The user sets the tool's folder and program in **Settings › Local** (Check runs `<program> --version` and looks for `entry`). User packages never run programs.

```yaml
trainers:
  - id: ai-toolkit/flux-dev
    name: FLUX.1 dev LoRA (local)
    base_family: flux.1
    min_images: 4
    steps: { default: 1500, min: 250, max: 6000 }
    price: { usd: 0, per: run } # free; the wizard still confirms the start
    duration: "about 1–2 h on a 24 GB NVIDIA GPU"
    local:
      config: flux-dev.yaml # template next to training.yaml; quoted "{{placeholders}}" become YAML values
      args: [run.py, "{{config}}"] # run with the configured program in the configured folder
      progress: tqdm # step/total from `N/M [` in stdout/stderr (CR redraws)
      output: "{{output_dir}}/{{name}}/{{name}}.safetensors" # imported when the program exits with 0
      images: [png, jpg, jpeg] # other formats are converted to PNG with ffmpeg
```

Placeholders: `{{dataset_dir}}` (images + same-name `.txt` captions, trigger word first), `{{output_dir}}`, `{{config}}`, `{{name}}` (file-safe trigger word), `{{trigger_word}}`, `{{steps}}`, `{{device}}` (`mps` on macOS, else `cuda:0`). Stop kills the process. Test a new trainer against a stand-in program the way `e2e::local_training_runs_against_the_mock_ai_toolkit` uses `scripts/mock-ai-toolkit/run.py`.

`vram_gb: 12` on a local trainer is the GPU memory the preset needs: with less entered or detected in Settings › Local the wizard marks it ("use RunPod") and the start is refused.

A status `queue: /queue_position` pointer (provider trainers) shows the queue position as progress while a run waits.

### Training engines (`engines`) instead of a trainer list

A package that runs a trainer program lists **engines** (`engines/<id>/engine.yaml`, bundled or in
`<app data>/engines/`) instead of trainers: `training.yaml` `engines: [ai-toolkit, musubi-tuner]` with a
`pod_api` (rented GPU) or in a bundled `local.api: command` package (this computer). Each engine
architecture becomes a trainer; the user picks the base model in the wizard (any Hugging Face repo or
file, URL or local file whose architecture Ecru detects). Format, extension by overlay and the
architecture vocabulary: [`docs/training.md`](training.md). Schema: `config/schemas/engine.schema.json`.

### Rented-GPU trainers (`pod`)

A trainer with `pod` runs on a GPU rented through the package's top-level `pod_api` (bundled: `providers/runpod/`, facts: [`docs/providers/runpod.md`](providers/runpod.md)). The package ships `agent.py` (standard-library Python): Ecru creates the pod with it base64-encoded in the env, sends dataset and config to it through the provider's HTTP proxy (`agent_url`, with a random per-run token), reads its progress, downloads the result and **always deletes the pod** (success, error, Stop, the cost limit confirmed in the wizard, after a restart).

```yaml
pod_api:
  create: {
      url: https://api.acme-gpu.example/v2/pods,
      id: /id,
      capacity_error: no instances available,
    } # POST; on the capacity text Ecru tries the next fallback GPU
  get:
    {
      url: "https://api.acme-gpu.example/v2/pods/{{pod_id}}",
      status: /status,
      running: [RUNNING],
      dead: [EXITED, ERROR, TERMINATED],
      cost_per_hr: /cost,
    }
  terminate: { url: "https://api.acme-gpu.example/v2/pods/{{pod_id}}" } # DELETE; 2xx or 404 = gone
  list: { url: https://api.acme-gpu.example/v2/pods, items: /pods, id: /id, name: /name }
  gpus_live: {
      url: https://api.acme-gpu.example/v2/catalog/gpus,
      items: /gpus,
      id: /id,
      secure: /price/secure,
      community: /price/community,
      secure_ok: /secure,
      community_ok: /community,
      availability: /availability,
    } # optional; *_ok: offered on that cloud, availability NONE (greyed) / LOW / MEDIUM / HIGH
  agent_url: "https://{{pod_id}}-8000.proxy.acme-gpu.example"
  agent_port: 8000
  name_prefix: ecru-train- # cleanup only touches pods with this prefix
  clouds: [SECURE, COMMUNITY]
  gpus: [{ id: GPU-24, name: GPU 24, vram_gb: 24, usd_per_hr: { SECURE: 0.5 }, speed: 1 }]
trainers:
  - id: acme/sdxl
    name: SDXL LoRA (rented)
    base_family: sdxl
    min_images: 4
    steps: { default: 2000, min: 250, max: 8000 }
    pod:
      image: ostris/aitoolkit:latest
      disk_gb: 60
      min_vram_gb: 24 # smaller GPUs are not offered
      default_gpu: GPU-24
      seconds_per_step: 0.7 # on a speed-1 GPU; estimate = steps × this ÷ speed + overhead, at $/h
      overhead_min: 15
      config: sdxl.yaml # filled with the pod's paths like a local config
      workdir: /app/ai-toolkit
      output: "{{output_dir}}/{{name}}/{{name}}.safetensors"
      images: [png, jpg, jpeg]
      env_keys: [HF_TOKEN] # optional secrets (provider.yaml auth.optional_env) passed into the pod
      needs_env: [HF_TOKEN] # … and those the run cannot start without
```

Every `pod_api` URL except `agent_url` takes the key and must be on a `hosts` entry. Test it the way `e2e::runpod_training_runs_against_the_mock` drives `scripts/mock-runpod.mjs`, which runs the real agent.

provider.yaml `auth.optional_env` lists further secrets the key store keeps for the package (shown as "optional" in Settings › Providers); they are never sent as the provider key.

## ComfyUI workflow templates (`workflows/`, `local.api: comfyui`)

A package with `local: { api: comfyui, url_env: COMFYUI_URL, default_url: http://127.0.0.1:8188 }` gets its models from `workflows/<id>.yaml` + an API-format graph, typed by the server's `/object_info` ([`config/schemas/workflow.schema.json`](../config/schemas/workflow.schema.json); bundled: `providers/comfyui-local/`, facts: [`docs/providers/comfyui-local.md`](providers/comfyui-local.md)). Its `router.toml` reads the URL from `{{env.COMFYUI_URL}}`, which Settings › Local sets (the router restarts on a change).

To add a template:

1. Build the workflow in ComfyUI, then **File → Export (API)** (older frontends: Workflow → Export (API)). Put the file next to the manifest, e.g. `workflows/my-flow.json`.
2. Write `workflows/my-flow.yaml`; its file name is the model id:

```yaml
# yaml-language-server: $schema=../../../config/schemas/workflow.schema.json
name: My flow · Text to image
modality: image # or video
tasks: [t2i] # t2i, i2i, edit, t2v, i2v, upscale
family: sdxl # LoRA base family (filters the LoRA picker)
graph: my-flow.json # default: <id>.json
inputs: # flat field → <node id>.inputs.<input name>
  prompt: { to: "6.inputs.text" }
  negative_prompt: { to: "7.inputs.text" }
  aspect_ratio: # ratio → [width, height] into two targets
    to: ["5.inputs.width", "5.inputs.height"]
    options: { "1:1": [1024, 1024], "16:9": [1344, 768] }
  seed: { to: "3.inputs.seed" } # Ecru picks a random seed when the user leaves it empty
  ckpt_name: { to: "4.inputs.ckpt_name", title: Checkpoint } # choices from /object_info
  steps: { to: "3.inputs.steps", minimum: 1, maximum: 60 } # default/range from /object_info if omitted
  duration: { to: "55.inputs.length", scale: 24, offset: 1 } # video: seconds → frames
media: # LoadImage inputs that get the reference file
  image: { to: "10.inputs.image", role: reference }
lora: # one LoraLoader per LoRA after these outputs; without clip: LoraLoaderModelOnly
  model: ["4", 0]
  clip: ["4", 1]
  max: 4
```

List the model files with their official download pages; the Composer names the ones the server lacks with size, folder and an "Open download page" link (nothing is downloaded automatically):

```yaml
models:
  - file: sd_xl_base_1.0.safetensors
    folder: checkpoints # checkpoints, diffusion_models, text_encoders, vae, loras, clip_vision
    url: https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0/blob/main/sd_xl_base_1.0.safetensors
    bytes: 6938078334
    input: ckpt_name # installed = the server lists the file for this input (alternatives share an input)
    note: license or gating hint # optional
```

A media field named `mask` takes a black/white mask painted in the Composer (white = repaint), e.g. `mask: { to: "11.inputs.image" }` into a LoadImageMask with channel `red`. With `client_env: COMFYUI_CLIENT_ID` in `local` (and `client_id = "{{env.COMFYUI_CLIENT_ID}}"` in the router spec's submit body) Ecru shows the sampler steps as percent from ComfyUI's websocket.

Well-known field names become Composer controls (`prompt`, `negative_prompt`, `aspect_ratio`, `duration`, `seed`), the rest is listed under Advanced; combo inputs get the server's choices and the first installed file as default. Run `cargo test comfyui` (the bundled templates must load without errors) and add the template's node classes to the mock if you use new ones (`scripts/mock-comfyui.mjs` derives `/object_info` from the templates, so usually nothing to do), then regenerate `fixtures/raw/object_info.json` and the snapshots.

Users import their own workflows in **Settings › Local › Import workflow** (API format; the editor format is refused with the export hint). Ecru suggests the mapping from the wiring, the user corrects it, and the template is saved to `<app data>/providers/<package>/workflows/` — a folder with only `workflows/` adds templates to the bundled package instead of replacing it.

## Progress fields (`progress`, optional)

The router reports only status text. When a provider's job status carries a real number, point at it and Ecru reads it from the router's poll trace (cards, Inspector):

```yaml
progress: { fraction: /progress } # 0–100 by default; `max: 1` for 0–1; a list of pointers tries each
# or: progress: { queue: /queue_position }
```

Declare only fields the provider really fills (OpenRouter video `progress`, NanoGPT's documented `progress`, fal's `queue_position`); no number is shown otherwise.

## Tools (provider tasks that are not generations)

The Tools page lists every catalog task that is not a generation (`t2i`, `i2i`, `edit`, `t2v`, `i2v`, `r2v`, `v2v`, `extend`): today `upscale`, `bg_remove` (background removal) and `lipsync`. A package adds a tool by giving a model such a task, either in its catalog (`tasks: [background-removal]`; synonyms map in `TASKS` in `src/catalog/schema.ts`) or with an override (`tasks: [bg_remove]`). The tool's form comes from the model's media slots (images, videos, audio), controls and Advanced fields, with the same quote, preflight and budget checks as the Composer, so a new tool needs no UI code. A brand-new task name needs one entry in `Task` (`src/catalog/types.ts`), `TASKS` and a label in `src/i18n/en.json` (`tasks.<name>`).

## Editor capabilities (masks, expand, segmentation)

The image editor's AI actions (`docs/editor-pro/README.md`, "AI actions") pick models by task. Labels
that map onto them: `inpainting` / `inpaint` → `edit` (with a mask field), `object-removal` /
`image-eraser` → `erase`, `outpainting` / `image-expand` → `outpaint`, `image-segmentation` →
`segment`, `relighting` → `relight`, `replace-background` → `bg_replace`, `face-restoration` →
`face_restore`, `layer-decomposition` / `layerize` → `layer_decompose` (the task names themselves
work too). Any `edit` model also stands in for Fill, Remove, Expand, Replace background and Relight:
without a mask field it gets the crop and Ecru keeps the unselected pixels itself.

A field named `*mask*` is the mask slot. Say how the endpoint reads it with `x-ecru` on that property
(defaults: white = change, a grey image):

```yaml
mask_url:
  type: string
  format: uri
  x-ecru: { polarity: black_edits, format: bw } # black marks the area (Ideogram)
```

`format: alpha` is a mask whose transparent pixels mark the area (OpenAI), `alpha_in_image` puts the
area into the input image's alpha and sends no mask field. An outpaint endpoint names how it takes the
new canvas on the schema root:

```yaml
schema:
  type: object
  x-ecru:
    expand:
      {
        shape: pixels_per_side,
        left: expand_left,
        right: expand_right,
        top: expand_top,
        bottom: expand_bottom,
      }
    # or { shape: canvas_and_position, size: canvas_size, position: original_image_location }
    # or { shape: aspect_ratio, field: aspect_ratio, options: ["1:1", "16:9"] }
    # or { shape: ratio_per_side, left: …, right: …, top: …, bottom: … } (multiples of the side)
    # or { shape: target_size, field: resolution, options: ["2048x1152"] }
```

Overrides take the same as `media.mask` (`{ field, polarity, format }`, a dotted `field` such as
`mask.image_url` nests it) and `expand`. A segmentation endpoint (`segment`) must return the mask as
its image output (switch an overlay off with a `const`, e.g. WaveSpeed SAM 3's `apply_mask: false`);
masks in another output field are not read by the router. `erase`, `outpaint` and `segment` need the
editor and are not offered on the Tools page.

Mask and expand fields may be dotted (`inputs.maskImage`, `outpaint.left`: Runware), the input builder
nests them. Several tool endpoints of one provider fit one prefixed route whose URL takes the model
(`url = "/v1/images/{{model}}"`, Recraft's `tool:` route), with one `outputs` pointer per answer shape.
Endpoints that take images only as multipart file parts cannot be wired: the pinned router's
`multipart = true` submit sends text fields, no file parts (Ideogram's edit endpoints).

## Inline reference limits (`references`, optional)

Providers that take reference images only inline (the router's `[upload] type = "data_uri"`, or no `[upload]`) and document a size limit declare it:

```yaml
references: { max_inline_bytes: 4194304 } # NanoGPT: 4 MB
```

Larger images then go as a JPEG of the largest long side (2048, 1536, 1024, 768 or 512 px) that fits, made with the detected ffmpeg (without ffmpeg: the router's 512 px preview). The target is the smaller of the provider's limit and the router's request budget: v0.1.0 reads JSON bodies up to 2 MB (axum's default), and a data URI is base64, so references the core inlines share about 1.4 MB of file bytes (`ROUTER_INLINE_BUDGET` in `jobs.rs`; images below the provider limit go through the router's own `data_uri` upload, which is built after the body is read). The Composer marks such references ("sent as JPEG"). No code per provider.

## Overrides

One file per model or family in `overrides/`. Later files (by name) win. One override can give a whole family (`match: kling-*`) the schema and price a live list lacks.

```yaml
match: acme/sketch* # id or glob, or a list of them
content: permissive # beats every other rule
controls: # replaces the generic control of the same kind; the field leaves Advanced
  - { kind: camera, field: camera_move, presets: [orbit, dolly_in] }
hide: [line_weight] # drop from Advanced
canonical: Acme Sketch 2 # merge with other providers' "Acme Sketch 2" in the model picker (see below)
# Complete catalog.yaml entries (live lists without schemas): fill a missing/empty value
schema: { type: object, required: [prompt], properties: { prompt: { type: string } } }
schema_mode: replace # optional: replace any schema, also one from the list or `detail`
pricing: [{ unit: per_second, price: 0.05 }]
quantity_field: duration
modality: video
reference_price: # charge for reference images the price table misses, per output image
  each: 0.009 # per reference beyond `included` (default 0); `base` replaces the tier price
lora: # merged into the detected LoraSupport (a model without one needs all fields); null removes it
  field: loras
  max: 2
  itemShape: url_scale
  source: [url]
  baseFamilies: [acme-sketch]
```

### One model across providers (`canonical`)

The Composer's model picker shows one entry per model with all providers that offer it (`src/catalog/merge.ts`). It matches names after removing spelling noise: case and punctuation, `V4` = `4.0`, OpenRouter's `Maker: ` prefix, SpicyAPI's ` · Text to Image` part, NanoGPT's `[dev]` brackets, trailing words that repeat the picked task (`Edit`, `Image-to-Video`, `Video Extend`) and a few maker names (`MiniMax`, `ByteDance`, …). Every other word counts, so `Pro`, `Lite`, `Flash`, `LoRA`, `Base`, `Spicy` and `Preview` keep models apart. When a package names a model differently in a way the heuristic cannot see (SpicyAPI's `Z-Image` is Z-Image Turbo), an override sets `canonical:` to the other providers' name; the router still gets the package's own id. Only merge what is really the same model.

## Text models for the prompt AI (`llm.yaml`, optional)

The prompt AI (Enhance, Describe image, Shot list, Character Studio) talks to any OpenAI-compatible chat API. A package declares one in `llm.yaml` ([`config/schemas/llm.schema.json`](../config/schemas/llm.schema.json)); it then appears in **Settings › Providers › Text providers** with Test connection and its model list; the per-task choice is in **Settings › Prompts**. The core attaches the key; the frontend never sees it.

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
thinking: openrouter # optional: how the chat's Thinking setting is sent (reasoning_effort | openrouter | deepseek | none)
```

The chat's **Thinking** setting (Off/Low/Medium/High) is sent per request as `thinking` says; the default `reasoning_effort` fits OpenAI and most compatible APIs. It replaces an `extra_body` hint of the same name, and a 400 answer drops it (the chat then says the model ignores the setting). With `models.tools_path` pointing at a list of supported parameters (OpenRouter `/supported_parameters`), `reasoning` or `reasoning_effort` in it marks a model as able to think; a list without them disables the setting for that model. Streamed thinking is read from `delta.reasoning`, `delta.reasoning_content` or `delta.reasoning_details`.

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

Local servers need no key: `providers/ollama/` (`http://localhost:11434/v1`) and `providers/lmstudio/` (`http://localhost:1234/v1`) are bundled. Any other keyless OpenAI-compatible server can be added in **Settings › Providers › Custom endpoint** (name + base URL, stored in `app.db`); a server that needs a key gets a package like the one above in `<app data>/providers/`.

Bundled: `providers/{openrouter,spicyapi,nanogpt,novita,openai,ollama,lmstudio}/llm.yaml`. Real model list samples for the tests are in `fixtures/raw/llm-models.json`.

## Before you open a pull request (built-in packages)

1. `fixtures/*.json`: at least one router replay fixture (a job's debug trace has the same shape). No keys, account ids, signed URLs or personal data.
2. `fixtures/raw/catalog.json`: a real model list response (trimmed) for declarative catalogs; document its origin in `fixtures/README.md`.
3. `pnpm check:specs` (router spec check + replay), then `UPDATE_SNAPSHOTS=1 cargo test` in `src-tauri` and `pnpm test` to create the snapshots (`fixtures/snapshots/entries.json`, `src/catalog/__snapshots__/<id>.models.json`). Review the snapshot diff like code.
4. Facts and quirks go to `docs/providers/<id>.md`.
