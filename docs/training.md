# LoRA training: engines, architectures, base models

Phase 8b follow-up. Ecru keeps **no per-model trainer list**. Three kinds of data:

1. **Training engines** (`engines/<id>/engine.yaml`): a trainer program and the architectures it can
   train, each with a config/CLI template, companion files, defaults, VRAM and speed figures, and how
   it runs in a rented pod (`pod`) or on this computer (`local`). Bundled: ai-toolkit, musubi-tuner.
2. **Architectures** (`engines/architectures.yaml`): Ecru's vocabulary (`flux.1`, `krea-2`, `sdxl`, …)
   with the LoRA **base family** a trained LoRA gets (matched against the catalogs and ComfyUI
   templates, Phases 7/8) and the **detection signals**.
3. **Base models**: entries the user adds by Hugging Face repo, Hugging Face file, download URL or
   local file; Ecru detects the architecture, the user confirms. **Starters** (`engines/starters.yaml`)
   are pre-filled entries (SDXL base, FLUX.1 dev, FLUX.1 Krea dev, Krea 2 Raw, Z-Image (Turbo),
   Chroma1 Base, Qwen-Image 2512, FLUX.2 klein 4B, Wan 2.2 T2V), not code.

A training package lists the engines it runs (`training.yaml` `engines: [ai-toolkit, musubi-tuner]`);
each engine architecture becomes a trainer `<engine>:<arch key>` (RunPod: through its `pod_api`; the
bundled `local-ai-toolkit` package: on this computer). Provider-hosted trainers (fal) keep their
fixed `trainers` lists, because there the base model is the provider's.

```
wizard: Trainer = a provider trainer, or "Any base model · rented GPU (RunPod)" / "· this computer"
          └─ Base model (user entries + starters; Add base model → Detect → confirm architecture)
               └─ Engine (when several train that architecture; the base model's variant is preferred)
                    └─ RunPod: GPU / cloud / hourly price / estimate / cost limit   local: VRAM check
training_start(baseModel) → base_fits (architecture, source form, pod vs local, gated → HF_TOKEN)
  pod:   fetch_plan → agent ECRU_FETCH (base file, VAE, encoders) → config from the engine template
  local: config from the engine template with the repo id or local path
```

## Extending without code

- **A new architecture for an engine** (e.g. ai-toolkit's `lumina2`): `<app data>/engines/ai-toolkit/engine.yaml`
  with only `id: ai-toolkit` and `architectures:` adds to the bundled engine (same overlay idea as the
  ComfyUI workflow import). The bundled template is used unless the entry names its own file next to it.
- **A new architecture name**: `<app data>/engines/architectures.yaml` with `architectures:` adds or
  overrides entries (base family, detection).
- **A new engine**: `<app data>/engines/<id>/engine.yaml` with `pod` (image, workdir, command,
  progress filter) and/or `local`, its templates next to it; then list the id in a package's
  `training.yaml` `engines` (user package). Schema: `config/schemas/engine.schema.json`.
- **A base model**: Add base model in the wizard. Saved in app.db (`training.baseModels`).

## Engines and architectures (checked 2026-12-06)

ai-toolkit (MIT, <https://github.com/ostris/ai-toolkit> main @ `e811eda`): architectures are its
`model.arch` values (`extensions_built_in/diffusion_models/__init__.py`, UI defaults in
`extensions_built_in/diffusion_models/ui.tsx`, examples in `config/examples/`). It takes a diffusers
repo id (`name_or_path`, downloaded with `HF_TOKEN` for gated repos) or, for SDXL/SD 1.5, a local
checkpoint file (`from_single_file`). Image-only datasets work for video archs: "Video models can
train on both; images are bucketed separately as single-frame items" (`toolkit/data_loader.py`
L488-491); the Wan 2.2 example uses `num_frames: 1`. Progress: tqdm `name: XX%|…| N/M [`
(`toolkit/progress_bar.py`, `BaseSDTrainProcess.py` L2512).

musubi-tuner (Apache-2.0, <https://github.com/kohya-ss/musubi-tuner> @ `f8a1b03`, pinned in the
engine): per architecture three scripts (cache latents, cache text-encoder outputs, train via
`accelerate launch`), single-file models (`--dit`, `--vae`, `--text_encoder`/`--t5`), network module
per architecture (`networks.lora_krea2`, `networks.lora_wan`, …). Progress: `tqdm(…, desc="steps")`
(`training/trainer_base.py` L2057); caching prints bars without `steps:` (the agent counts only lines
with `steps:`). README: "12GB or more recommended for image training, 24GB or more for video
training", "Main Memory: 64GB or more recommended". Pods only (a run is several commands). Image:
`runpod/pytorch:2.2.0-rc.212-cu1281-torch280-ubuntu2404` (CUDA 12.8, torch 2.8; the image Fabian's
kwibbl Krea 2 runs use; musubi needs torch ≥ 2.6).

sd-scripts (<https://github.com/kohya-ss/sd-scripts> main @ `88ff6b5`): LoRA for SD1.x/2.x, SDXL,
SD3, FLUX.1, Lumina 2, HunyuanImage — all image models already covered by ai-toolkit; not added as a
third engine (question 3 below).

| Engine · arch key                             | Architecture                   | VRAM (GB)                                               | Default steps | Notes (source)                                                                                                    |
| --------------------------------------------- | ------------------------------ | ------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------- |
| ai-toolkit `flux`                             | flux.1                         | 24 (`train_lora_flux_24gb.yaml`)                        | 1500          | FLUX.1 dev, FLUX.1 Krea dev (same arch, diffusers repo; Krea dev not named in ai-toolkit, unverified), fine-tunes |
| ai-toolkit `sdxl`                             | sdxl                           | 12 (community)                                          | 2000          | SDXL, Pony, Illustrious: repo or checkpoint file                                                                  |
| ai-toolkit `sd1`                              | sd1.5                          | 8 (estimate)                                            | 2000          | legacy arch `sd1` (the UI value `sd15` is not mapped)                                                             |
| ai-toolkit `chroma`                           | chroma                         | 24 (`train_lora_chroma_24gb.yaml`)                      | 1500          | lodestones/Chroma1-Base                                                                                           |
| ai-toolkit `krea2`                            | krea-2                         | 24 (estimate)                                           | 1500          | own `krea2` arch, quantize + low_vram (UI defaults)                                                               |
| ai-toolkit `zimage`, `zimage_turbo`           | z-image                        | 16 (community)                                          | 1500          | Turbo with ostris' training adapter (variant `turbo`)                                                             |
| ai-toolkit `qwen_image`                       | qwen-image                     | 24 (`…qwen_image_24gb.yaml`: 3-bit + cached embeddings) | 1500          | Qwen-Image / 2512                                                                                                 |
| ai-toolkit `wan22_14b`                        | wan2.2                         | 24 (`…wan22_14b_24gb.yaml`: 4-bit)                      | 2000          | both experts, still images (`num_frames: 1`)                                                                      |
| ai-toolkit `wan22_5b`                         | wan2.2-5b                      | 24 (estimate)                                           | 2000          | still images                                                                                                      |
| ai-toolkit `wan21_14b`                        | wan2.1                         | 24 (`…wan21_14b_24gb.yaml`)                             | 2000          | still images                                                                                                      |
| ai-toolkit `sd3`                              | sd3.5                          | 24 (`train_lora_sd35_large_24gb.yaml`)                  | 1500          | gated                                                                                                             |
| ai-toolkit `hidream`                          | hidream                        | 48 (`…hidream_48.yaml`: "~35.2GB")                      | 1500          |                                                                                                                   |
| ai-toolkit `flux2_klein_4b` / `_9b` / `flux2` | flux.2-klein-4b / -9b / flux.2 | 16 / 24 / 48 (estimates)                                | 1500          | klein 4B Apache and not gated; 9B and dev gated                                                                   |
| ai-toolkit `ltx2`                             | ltx-2                          | 48 (estimate)                                           | 2000          | LTX-2.3, still images                                                                                             |
| musubi `krea2`                                | krea-2                         | 48 (estimate, fp8 base + scaled)                        | 1500          | `docs/krea2.md`: train on Raw; `krea2_shift`; repo base → its `raw.safetensors`                                   |
| musubi `wan22_14b`                            | wan2.2                         | 48 (estimate, both experts, fp8)                        | 2000          | `--dit` low + `--dit_high_noise`, `--task t2v-A14B`; fp16 files ("fp8_scaled models are not supported")           |
| musubi `wan21_14b`                            | wan2.1                         | 24 (`wan.md`: 720×1280 images in 24 GB)                 | 2000          |                                                                                                                   |
| musubi `qwen_image`                           | qwen-image                     | 32 (`qwen_image.md`: fp8 30 GB)                         | 1500          | bf16 DiT file                                                                                                     |
| musubi `hunyuan_video`                        | hunyuan-video                  | 24 (`hunyuan_video.md`)                                 | 2000          | output converted with `convert_lora.py --target other` for ComfyUI; ai-toolkit has no HunyuanVideo                |

Not wired (the engines support them; add via overlay): ai-toolkit Lumina2, OmniGen2, Flex.1/2, Kontext
and Qwen-Image-Edit (need control-image datasets), HiDream E1, FLUX.3 klein, LTX-2.5 (gated); musubi
FramePack (video datasets only), FLUX.1 Kontext, Kandinsky 5, FLUX.2, HiDream-O1, Ideogram 4
(non-commercial), MiniMax-H3, HunyuanVideo 1.5. Wan 2.2 5B is not in musubi (`WAN_CONFIGS` has no
`ti2v-5B`).

## Detection (no weights downloaded)

- **Hugging Face record** (`GET https://huggingface.co/api/models/<repo>?blobs=true`, with `HF_TOKEN`
  only to huggingface.co): the Hub's `diffusers:<Class>` tags (readable even for gated repos, e.g.
  `diffusers:Krea2Pipeline` on krea/Krea-2-Raw), `base_model:` tags and card `base_model`,
  `gated`, `cardData.license` / `license_name`, file sizes.
- **safetensors header**: two Range requests (8 bytes, then the JSON header; at most 64 MB), or the
  local file's first bytes. Rules follow ComfyUI's `detect_unet_config`
  (<https://raw.githubusercontent.com/Comfy-Org/ComfyUI/738cdaa347236403a112d06f4cd66cab2d19ae61/comfy/model_detection.py>)
  after removing `model.diffusion_model.` / `model.model.` / `diffusion_model.` / `transformer.` /
  `model.`: FLUX `double_blocks.0.img_attn.norm.key_norm.*` + `img_in.weight`, Chroma with
  `distilled_guidance_layer.*`, FLUX.2 `double_stream_modulation_img.lin.weight`, Krea 2
  `txtfusion.projector.weight`, SDXL `label_emb.0.0.weight` [1280, 2816], SD 1.5 `input_blocks` without
  `label_emb`, SD3 `joint_blocks.0.context_block.attn.qkv.weight`, Qwen-Image `txt_norm.weight`,
  Z-Image `cap_embedder.1.weight` dim 3840 (Lumina 2: 2304), Wan `head.modulation` + `patch_embedding`
  in-channels 16 (t2v) / 36 (2.2 i2v) / 48 (5B), HunyuanVideo
  `txt_in.individual_token_refiner.blocks.0.norm1.weight`, HiDream `caption_projection.0.linear.weight`,
  LTX-2 `adaln_single…` + `audio_adaln_single…`.
- **Names** decide what weights cannot: Wan 2.1 vs 2.2 14B t2v (same tensors), Krea 2 Raw vs Turbo
  and Chroma Base vs HD (identical tensors), Pony / Illustrious (SDXL key for key; only
  `modelspec.title` differs).
- Score: diffusers class 3, weight names 3, a `base_model` naming the architecture 2, a plain name 1;
  the wizard shows the best with its reasons and lets the user pick another. Nothing matched → no
  guess, the user picks or the model is not trainable here; an architecture no engine trains says so.
- Fixtures: 22 trimmed real headers and 19 Hub records in `engines/fixtures/` (collected 2026-12-06
  with Range requests and the API only).

## Licenses and gating (Hugging Face API, 2026-12-06)

| Repo                                            | Gated | License                                                                                              |
| ----------------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------- |
| krea/Krea-2-Raw, krea/Krea-2-Turbo              | yes   | krea-2-community-license: commercial use only below 1 M USD yearly company revenue (§2.3 of the PDF) |
| Comfy-Org/Krea-2                                | no    | same license                                                                                         |
| black-forest-labs/FLUX.1-dev, FLUX.1-Krea-dev   | yes   | flux-1-dev-non-commercial-license                                                                    |
| black-forest-labs/FLUX.2-klein-base-4B          | no    | apache-2.0                                                                                           |
| lodestones/Chroma1-Base, Chroma1-HD             | no    | apache-2.0                                                                                           |
| Qwen/Qwen-Image, Qwen-Image-2512                | no    | apache-2.0                                                                                           |
| Wan-AI/Wan2.2-T2V-A14B-Diffusers, TI2V-5B       | no    | apache-2.0                                                                                           |
| Tongyi-MAI/Z-Image-Turbo                        | no    | apache-2.0                                                                                           |
| stabilityai/stable-diffusion-xl-base-1.0        | no    | openrail++                                                                                           |
| OnomaAIResearch/Illustrious-xl-early-release-v0 | no    | fair-ai-public-license-1.0-sd                                                                        |
| LyliaEngine/Pony_Diffusion_V6_XL (a mirror)     | no    | cdla-permissive-2.0 (as stated on the mirror)                                                        |
| Lightricks/LTX-2                                | no    | ltx-2-community-license-agreement                                                                    |

## RunPod estimates per architecture

Ecru's formula (steps × seconds per step ÷ GPU speed + overhead, at the wizard's default GPU; list
prices community / secure). Seconds per step are rough community or assumed figures; the cost limit
caps every run.

| Engine       | Arch key                  | Architecture           | VRAM | Steps | Default GPU | Time      | USD community / secure |
| ------------ | ------------------------- | ---------------------- | ---- | ----- | ----------- | --------- | ---------------------- |
| ai-toolkit   | `sd1`                     | sd1.5                  | 8    | 2000  | RTX 4090    | ≈ 23 min  | ≈ 0.13 / 0.35          |
| ai-toolkit   | `sdxl`                    | sdxl                   | 12   | 2000  | RTX 4090    | ≈ 38 min  | ≈ 0.22 / 0.57          |
| ai-toolkit   | `zimage` / `_turbo`       | z-image                | 16   | 1500  | RTX 4090    | ≈ 58 min  | ≈ 0.33 / 0.85          |
| ai-toolkit   | `flux2_klein_4b`          | flux.2-klein-4b        | 16   | 1500  | RTX 4090    | ≈ 58 min  | ≈ 0.33 / 0.85          |
| ai-toolkit   | `sd3`                     | sd3.5                  | 24   | 1500  | RTX 4090    | ≈ 70 min  | ≈ 0.40 / 1.04          |
| ai-toolkit   | `flux2_klein_9b`          | flux.2-klein-9b        | 24   | 1500  | RTX 4090    | ≈ 88 min  | ≈ 0.50 / 1.30          |
| ai-toolkit   | `flux`, `chroma`, `krea2` | flux.1, chroma, krea-2 | 24   | 1500  | RTX 4090    | ≈ 100 min | ≈ 0.57 / 1.48          |
| ai-toolkit   | `wan22_5b`                | wan2.2-5b              | 24   | 2000  | RTX 4090    | ≈ 125 min | ≈ 0.71 / 1.85          |
| ai-toolkit   | `qwen_image`              | qwen-image             | 24   | 1500  | RTX 4090    | ≈ 155 min | ≈ 0.88 / 2.30          |
| ai-toolkit   | `wan22_14b`, `wan21_14b`  | wan2.2, wan2.1         | 24   | 2000  | RTX 4090    | ≈ 235 min | ≈ 1.33 / 3.49          |
| ai-toolkit   | `hidream`                 | hidream                | 48   | 1500  | L40S        | ≈ 140 min | ≈ 1.84 / 2.54          |
| ai-toolkit   | `flux2`                   | flux.2                 | 48   | 1500  | L40S        | ≈ 195 min | ≈ 2.57 / 3.54          |
| ai-toolkit   | `ltx2`                    | ltx-2                  | 48   | 2000  | L40S        | ≈ 207 min | ≈ 2.72 / 3.75          |
| musubi-tuner | `krea2`                   | krea-2                 | 48   | 1500  | L40S        | ≈ 98 min  | ≈ 1.28 / 1.77          |
| musubi-tuner | `qwen_image`              | qwen-image             | 32   | 1500  | RTX 5090    | ≈ 146 min | ≈ 1.68 / 3.39          |
| musubi-tuner | `hunyuan_video`           | hunyuan-video          | 24   | 2000  | RTX 4090    | ≈ 212 min | ≈ 1.20 / 3.14          |
| musubi-tuner | `wan21_14b`               | wan2.1                 | 24   | 2000  | RTX 4090    | ≈ 240 min | ≈ 1.36 / 3.56          |
| musubi-tuner | `wan22_14b`               | wan2.2                 | 48   | 2000  | L40S        | ≈ 322 min | ≈ 4.24 / 5.84          |

## Where a trained LoRA runs (base family)

| Base family                                   | Catalog endpoints with LoRA input (our snapshots)                  | ComfyUI template                      |
| --------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------- |
| flux.1                                        | fal flux-lora, SpicyAPI flux-1-dev/schnell-lora, NanoGPT flux-lora | flux-dev-t2i                          |
| krea-2                                        | SpicyAPI krea/2-turbo-lora                                         | **krea2-t2i (new)**                   |
| chroma                                        | —                                                                  | **chroma-t2i (new)**                  |
| sdxl                                          | SpicyAPI prefect/pony-xl-lora                                      | sdxl-t2i, checkpoint-i2i/inpaint      |
| sd1.5                                         | —                                                                  | sd15-t2i, checkpoint-i2i/inpaint      |
| z-image                                       | fal z-image-turbo, SpicyAPI z-image-turbo-lora                     | z-image-turbo-t2i                     |
| qwen-image                                    | fal qwen-image-2512, SpicyAPI qwen-image-2512-lora                 | qwen-image-t2i, qwen-image-edit       |
| wan2.2 / -5b                                  | fal wan-2.2, SpicyAPI wan-2.2(-5b)-lora                            | wan22-14b-i2v / wan22-5b-*            |
| flux.2-klein-4b                               | SpicyAPI flux-2-klein-4b-lora                                      | —                                     |
| ltx-2                                         | SpicyAPI ltx-2.3-lora                                              | —                                     |
| sd3.5, hidream, wan2.1, hunyuan-video, flux.2 | —                                                                  | — (core nodes exist; templates later) |

## Tests

`engines::tests` (sources, detection on real headers and Hub records, no guess for unknown weights,
architectures without an engine, config rendering for every engine architecture, user overlay of an
engine architecture and of the vocabulary, merge rules), `trainer_pod::tests` (fetch plan, musubi pod
env), `trainer_local::tests` (musubi progress line), `training::tests::local_presets_need_their_gpu_memory`,
`e2e::runpod_training_runs_against_the_mock` (ai-toolkit SDXL with the SDXL starter; musubi Krea 2
with a base model detected from the real Krea 2 header, its three files fetched by the agent, the
musubi script run with stand-in tools `scripts/mock-musubi/`), `e2e::local_training_runs_against_the_mock_ai_toolkit`
(FLUX.1 starter), `src/loras/engines.test.ts`.
