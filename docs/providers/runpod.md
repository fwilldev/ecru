# RunPod: LoRA training on rented GPUs

Phase 8b. Package `providers/runpod/` (trainer-only: no media models, no router spec). Since the
follow-up it lists **engines** (`engines: [ai-toolkit, musubi-tuner]`) instead of trainers: every
engine architecture is a trainer, fed with a base model the user picks — see [`../training.md`](../training.md)
for engines, architectures, detection, licenses and the per-architecture estimates. Facts checked
on 2026-12-06. No RunPod account was used: everything runs against `scripts/mock-runpod.mjs`; the real
run is the ignored test `e2e::real_runpod_sdxl_training`.

## How it fits together

```
wizard ── pod_offers ──> GPUs ≥ the trainer's VRAM, list prices (training.yaml) or live ones
       │                 (GET /v2/catalog/gpus with the key), clouds SECURE / COMMUNITY
       └─ GPU + cloud + cost limit, estimate = steps × s/step ÷ GPU speed + overhead, at $/h
training_start (confirmed estimate) ──> trainer_pod::run
  POST /v2/pods {name: ecru-train-<run>, image: ostris/aitoolkit, gpu, cloud, disk, ports: [8000/http],
                 env: ECRU_AGENT (agent.py, base64), ECRU_AGENT_TOKEN, guards, [HF_TOKEN]}, args: bootstrap
  GET /v2/pods/{id} until RUNNING and the agent answers on https://{id}-8000.proxy.runpod.net
  PUT /dataset?offset=… (8 MB chunks) · PUT /config · POST /start {output}   (agent token only)
  GET /status every 10 s → step n of m · cost guard (pod $/h × runtime ≥ limit → stop)
  GET /result (16 MB Range chunks) → LoRA library (linked to the character)
  DELETE /v2/pods/{id} on every exit (success, error, Stop, limit), retried 5×, `podTerminated`
restart: unfinished runs resume (the limit counts the closed time too); finished runs whose pod was
         not deleted are deleted; Ecru-named pods without a run → toast + "Rented GPUs still running"
         on the LoRAs page with Delete pod
pod: agent.py deletes its own pod after the limit's runtime + 10 min, or 45 min without a request
     while nothing trains (Ecru gone), with the pod-scoped RUNPOD_API_KEY RunPod injects
```

## RunPod API (checked)

| Topic         | Fact                                                                                                                                                                                                                                                                                                                                                                                                            | Source                                                                                                          |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| API version   | **REST v2 at `https://api.runpod.io/v2`**. REST v1 (`rest.runpod.io/v1`) "is deprecated and will be retired on November 15, 2026" (i.e. gone now); GraphQL "will be retired in early 2027". v2 renames fields (`imageName` → `image`, `gpuTypeIds`/`gpuCount` → `gpu.id`/`gpu.count`, `containerDiskInGb` → `disk`, `dockerStartCmd` → `args`, `desiredStatus` → `status`); no spot pods, one GPU type per pod. | <https://docs.runpod.io/api-reference-v2/migrate-from-v1>, <https://docs.runpod.io/sdks/graphql/configurations> |
| OpenAPI       | `https://api.runpod.io/v2/openapi.json` ("Runpod REST API 2.0.0"); paths `/v2/pods` (GET, POST), `/v2/pods/{id}` (GET, PATCH, DELETE), `/v2/pods/{id}/action`, `/v2/pods/{id}/logs`, `/v2/catalog/gpus`.                                                                                                                                                                                                        | fetched 2026-12-06                                                                                              |
| Auth          | `Authorization: Bearer <api key>`; keys are scoped (`pods:read`, `pods:write`, `catalog:read`); 403 when a key lacks the permission. Unauthenticated: `401 {"detail":"missing bearer token"}`.                                                                                                                                                                                                                  | OpenAPI `securitySchemes.bearerAuth`                                                                            |
| Create        | `POST /v2/pods` → 201 Pod. Body: `name`, `image`, `args` (one shell string) or `entrypoint`/`cmd`, `disk` (GB), `env` {}, `ports` (`"8000/http"`, no default), `cloud` `SECURE` (default) / `COMMUNITY`, `gpu` {`id`, `count`, `minCudaVersion`, …}, `dataCenterIds`, `mounts`, `templateId`, `queue`. Unknown fields rejected; body ≤ 102,400 bytes (the agent is ≈ 11 KB base64).                             | <https://docs.runpod.io/api-reference-v2/pods/create-a-pod>, OpenAPI                                            |
| Get           | `GET /v2/pods/{id}`: `status` ∈ PROVISIONING, STARTING, RUNNING, EXITED, ERROR, TERMINATED; `cost` (USD/h, also when EXITED); `gpu`, `cloud`, `runtime` (null unless RUNNING), `createdAt`, `startedAt`.                                                                                                                                                                                                        | <https://docs.runpod.io/api-reference-v2/pods/get-a-pod>                                                        |
| Terminate     | `DELETE /v2/pods/{id}` → 204 (404 if gone, 409 on conflict); irreversible, destroys the pod's disk.                                                                                                                                                                                                                                                                                                             | <https://docs.runpod.io/api-reference-v2/pods/terminate-a-pod>                                                  |
| List          | `GET /v2/pods` (Ecru reads `/pods`, falls back to a bare array).                                                                                                                                                                                                                                                                                                                                                | OpenAPI                                                                                                         |
| GPU prices    | `GET /v2/catalog/gpus?product=POD` → `gpus[]` {`id`, `name`, `memory` (GB), `secure`, `community`, `price` {`secure`, `community`, `serverless`} per GPU-hour, `availability`, `dataCenters`}. Needs the key.                                                                                                                                                                                                   | <https://docs.runpod.io/api-reference-v2/catalog/list-gpu-types>                                                |
| GPU ids       | `NVIDIA RTX A5000`, `NVIDIA GeForce RTX 3090`, `NVIDIA GeForce RTX 4090`, `NVIDIA GeForce RTX 5090`, `NVIDIA RTX A6000`, `NVIDIA A40`, `NVIDIA L40S`, …                                                                                                                                                                                                                                                         | <https://docs.runpod.io/references/gpu-types>                                                                   |
| HTTP proxy    | `https://{podId}-{port}.proxy.runpod.net` for every port declared `/http`; through Cloudflare with a **100 s** connection limit (524 after that); no size limit documented; **no auth** (Ecru's agent checks its own token).                                                                                                                                                                                    | <https://docs.runpod.io/pods/configuration/expose-ports>                                                        |
| Pod env       | RunPod injects `RUNPOD_POD_ID` and a **pod-scoped** `RUNPOD_API_KEY`.                                                                                                                                                                                                                                                                                                                                           | <https://docs.runpod.io/pods/templates/environment-variables>                                                   |
| Self-delete   | RunPod staff in the forum: the pod key is limited to the pod and `runpodctl remove pod $RUNPOD_POD_ID` works (not tested by them). **Not verified** that it may `DELETE /v2/pods/{id}`; Ecru's own guard does not depend on it.                                                                                                                                                                                 | <https://www.answeroverflow.com/m/1267200524181180427>                                                          |
| Billing       | "by the second for compute and storage"; a stopped pod pays volume disk ($0.20/GB/month); terminate deletes the pod and its disk (network volumes would remain; Ecru uses none).                                                                                                                                                                                                                                | <https://docs.runpod.io/pods/pricing>                                                                           |
| Logs          | `GET /v2/pods/{id}/logs?source=container&tail=N` (SSE). Not used: the agent's `/status` gives step numbers.                                                                                                                                                                                                                                                                                                     | <https://docs.runpod.io/api-reference-v2/pods/stream-pod-logs>                                                  |
| File transfer | Alternatives checked: S3 API for network volumes (`https://s3api-{DC}.runpod.io`, needs separate S3 keys made by hand, ties the pod to one data center), `runpodctl send/receive` (peer-to-peer one-time codes), env payload (≤ 100 KB body). Ecru uses its agent behind the HTTP proxy with chunks well under 100 s.                                                                                           | <https://docs.runpod.io/storage/s3-api>, <https://docs.runpod.io/pods/storage/transfer-files>                   |

## ai-toolkit image

- `ostris/aitoolkit:latest` (docker-compose of the repo). Dockerfile: `nvidia/cuda:13.0.3-runtime-ubuntu24.04`, system Python 3.12 (`python` → `python3`, packages installed with `--break-system-packages`), code in `/app/ai-toolkit`, `EXPOSE 8675`, no ENTRYPOINT, `CMD ["/start.sh"]` (SSH setup + the UI with `npm run start`). Ecru replaces the command (`args`), so the UI does not start; `python run.py <config>` runs in `/app/ai-toolkit`. Sources: <https://github.com/ostris/ai-toolkit/blob/main/docker/Dockerfile>, <https://github.com/ostris/ai-toolkit/blob/main/docker/start.sh>, <https://raw.githubusercontent.com/ostris/ai-toolkit/main/docker-compose.yml>.
- ostris also maintains a RunPod template ("AI Toolkit - ostris - ui - official") for the UI; Ecru does not use it (the UI's job API is internal and unversioned, see the Phase 8 report).
- The image tag is `latest` (no versioned tags published); a breaking change in ai-toolkit's config format would show as a failed run with the trainer's last lines.

## Pods vs serverless

**Pods.** Serverless workers allow long jobs (execution timeout up to 7 days,
<https://docs.runpod.io/serverless/endpoints/endpoint-configurations>), but need a custom worker image
with RunPod's handler and the model weights baked in or cold-loaded per job, and give no way to reach
the job mid-run. A pod runs ostris' image unchanged, exposes the agent's port for upload, progress and
download, and its lifecycle is three calls (create, get, delete). Billing is per second either way.

## Prices and estimates

List prices (USD per GPU-hour, <https://www.runpod.io/pricing>, read 2026-12-06; treat as indicative,
the docs' own example shows different numbers — with a key Ecru shows the live price):

| GPU       | VRAM  | Secure | Community | Speed vs 4090 (Ecru's estimate) |
| --------- | ----- | ------ | --------- | ------------------------------- |
| RTX A5000 | 24 GB | 0.27   | 0.16      | 0.55                            |
| RTX 3090  | 24 GB | 0.50   | 0.22      | 0.65                            |
| RTX 4090  | 24 GB | 0.89   | 0.34      | 1.0                             |
| RTX 5090  | 32 GB | 1.39   | 0.69      | 1.3                             |
| RTX A6000 | 48 GB | 0.69   | 0.33      | 0.6                             |
| A40       | 48 GB | 0.59   | 0.35      | 0.6                             |
| L40S      | 48 GB | 1.09   | 0.79      | 1.0                             |

Seconds per step on an RTX 4090 (community numbers, no official benchmark): SDXL ≈ 0.5–1 s
(<https://dev.to/thurmon_demich/best-gpu-for-kohyass-lora-training-in-2026-ranked-k2k>), FLUX.1 dev ≈ 2–4 s
(<https://huggingface.co/blog/flux-qlora>, 3.5 s/step QLoRA at 512×768;
<https://weirdwonderfulai.art/tutorial/in-depth-tutorial-using-ostris-ai-toolkit-on-runpod/>, ≈ 4 s early
ETA), Z-Image Turbo not measured (1.5 s assumed). Ecru adds a fixed overhead for image pull, boot, model
download and saving (SDXL 15 min, Z-Image 20 min, FLUX.1 25 min).

Expected runs of the original three presets (default steps, Ecru's estimate formula; all
architectures: [`../training.md`](../training.md) › RunPod estimates):

| Trainer              | Cheapest 24 GB (A5000 community, 0.16 $/h) | RTX 4090 community (0.34 $/h) | RTX 4090 secure (0.89 $/h) |
| -------------------- | ------------------------------------------ | ----------------------------- | -------------------------- |
| SDXL, 2,000 steps    | ≈ 57 min, ≈ 0.15 USD                       | ≈ 38 min, ≈ 0.22 USD          | ≈ 38 min, ≈ 0.57 USD       |
| FLUX.1 dev, 1,500 st | ≈ 2 h 41 min, ≈ 0.43 USD                   | ≈ 1 h 40 min, ≈ 0.57 USD      | ≈ 1 h 40 min, ≈ 1.48 USD   |
| Z-Image, 1,500 steps | ≈ 1 h 28 min, ≈ 0.24 USD                   | ≈ 58 min, ≈ 0.33 USD          | ≈ 58 min, ≈ 0.85 USD       |

Default cost limit: twice the estimate, at least estimate + 1 USD, rounded up to 0.50 (editable in the
wizard; the start is refused below the estimate). The agent's own deadline is the limit's runtime plus
10 minutes.

## Secrets

- `RUNPOD_API_KEY` (key store, provider key): only to `api.runpod.io` (provider.yaml `hosts`), never into
  the pod, never in errors, events, logs or fixtures (asserted in `e2e::runpod_training_runs_against_the_mock`).
- `HF_TOKEN` (provider.yaml `auth.optional_env`): stored like a key, never sent as the provider key; passed
  into the pod only when the picked base model is gated (FLUX.1 dev / Krea dev, Krea 2 Raw, SD 3.5, …;
  accept the license on Hugging Face first). Without it such a run does not start. The agent sends it only
  to huggingface.co (`add_unredirected_header`, so not to the file CDN after the redirect).
- **Fetching**: the agent downloads the base model file (single-file engines such as musubi, or a URL
  base) and the engine's companion files (VAE, text encoders) into the pod before the trainer runs
  (phase "Downloading the base model" with a byte fraction); ai-toolkit downloads diffusers repos itself.
- The agent token (random per run) lives in app.db settings, not in the training row the UI sees, and is
  cleared when the pod is gone.
- The dataset holds a person's pictures: the wizard defaults to the Secure cloud (RunPod's own data
  centers); Community is cheaper but runs on third-party hosts.

## Tests

- Rust: `trainer_pod::tests` (estimate, live prices, cost guard, pod body/env without the account key,
  orphans), `training::tests::state_machine_allows_only_forward_moves`,
  `e2e::runpod_training_runs_against_the_mock` (success with phases and steps, trainer failure, Stop,
  cost limit, crash + resume, lost upload, leftovers, nothing left running); the mock runs the real
  `agent.py` with `scripts/mock-ai-toolkit`. A manual check showed the agent's deadline deleting its pod
  through the pod-scoped key on the mock.
- Frontend: `src/characters/dataset.test.ts` (same estimate numbers as Rust, default limit).
- Real window: `scripts/smoke-tauri.sh` (Phase 8b `smoke runpod`).
- Ignored, paid: `e2e::real_runpod_sdxl_training` (`~/.ecru-secrets/runpod.key`; SDXL 1,000 steps on an
  A5000 community pod, limit 1 USD; expected ≈ 0.10–0.20 USD, 35–50 min).
