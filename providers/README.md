# Providers

Provider packages: one folder per provider, discovered automatically. Adding a provider means adding a folder, not app code. Guide: [`docs/adding-a-provider.md`](../docs/adding-a-provider.md); formats: [`config/schemas/`](../config/schemas/).

| Package            | Router spec                                       | Catalog                                              | Notes                                                                                         |
| ------------------ | ------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `spicyapi`         | `router.toml` (native task API)                   | declarative (`/api/v1/models?includeSchema=1`)       | `docs/providers/spicyapi.md`                                                                  |
| `openrouter`       | built into the router                             | `catalog.ts` (public image and video model APIs)     | `docs/providers/openrouter.md`                                                                |
| `mock`             | `router.toml`                                     | declarative, `node scripts/mock-provider.mjs`        | `dev_only`: debug builds and tests, no code                                                   |
| `comfyui-local`    | `router.toml` (copy of the built-in ComfyUI spec) | `workflows/` templates + the server's `/object_info` | `docs/providers/comfyui-local.md`; mock: `node scripts/mock-comfyui.mjs`                      |
| `local-ai-toolkit` | none (trainer only)                               | none                                                 | runs `engines/ai-toolkit` on this computer, bundled only                                      |
| `runpod`           | none (trainer only)                               | none                                                 | runs the engines in `engines/` on rented GPUs; `docs/training.md`, `docs/providers/runpod.md` |
| `byteplus`         | built into the router                             | static (Seedream, Seedance)                          | untested                                                                                      |
| `gemini`           | built into the router                             | live `/v1beta/models` + static schemas               | `llm.yaml`; untested                                                                          |
| `kling`            | built into the router                             | static                                               | untested                                                                                      |
| `ltx`              | built into the router                             | static (`endpoint#model` ids)                        | untested                                                                                      |
| `luma`             | built into the router                             | static                                               | untested                                                                                      |
| `minimax`          | `router.toml` (H3 endpoints)                      | static                                               | `llm.yaml`; untested                                                                          |
| `pixverse`         | built into the router                             | static (`endpoint#model` ids)                        | untested                                                                                      |
| `runway`           | built into the router                             | static (`endpoint#model` ids)                        | untested                                                                                      |
| `vidu`             | built into the router                             | static (`endpoint#model` ids)                        | untested                                                                                      |
| `xai`              | built into the router                             | live image/video lists + `overrides/`                | `llm.yaml`; `docs/providers/xai.md`; untested                                                 |
| `replicate`        | built into the router                             | live + static (`/v1/models`, official models)        | untested; `docs/providers/replicate.md`                                                       |
| `runware`          | built into the router                             | static (model search is POST-only)                   | untested; text-to-image/video only                                                            |
| `together`         | built into the router                             | live (`/v1/models`) + overrides; `llm.yaml`          | untested; `docs/providers/together.md`                                                        |
| `kie`              | built into the router                             | static (no list endpoint)                            | untested                                                                                      |
| `deepinfra`        | `router.toml` (builtin + `/image_url` output)     | live + overrides; `llm.yaml`                         | untested                                                                                      |
| `segmind`          | built into the router                             | live + overrides                                     | untested; `docs/providers/segmind.md`                                                         |
| `piapi`            | `router.toml` (builtin + routes)                  | static                                               | untested; `docs/providers/piapi.md`                                                           |
| `vercel`           | built into the router                             | live (`/v1/models`) + overrides; `llm.yaml`          | untested; `docs/providers/vercel.md`                                                          |

Checks: `pnpm check:specs` (pinned router `spec check` + replay of the top-level `fixtures/*.json`, also for built-in specs), `cargo test` (schemas, extraction snapshots in `fixtures/snapshots/`, mock end-to-end) and `pnpm test` (translation snapshots in `src/catalog/__snapshots__/`). `fixtures/raw/` holds real provider responses; each package documents their origin in `fixtures/README.md`.

Training engines (ai-toolkit, musubi-tuner), the architecture vocabulary and starter base models live in [`engines/`](../engines/) (`docs/training.md`).
