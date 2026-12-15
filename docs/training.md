# LoRA training: character LoRAs, base models, engines

A character LoRA in four steps, base model first (`src/features/references/LoraWizard.tsx`,
`WizardBase.tsx`, `WizardTrain.tsx`). Ecru keeps **no per-model trainer list**; the data lives in:

1. **Base-model names** (`engines/base-models.yaml`): Civitai's base-model names (`Flux.1 D`, `SDXL 1.0`,
   `Pony`, `Illustrious`, …) mapped to an Ecru architecture, a display group (image/video), the default
   checkpoint (a starter) and, where it differs, the caption style. Names nothing here trains stay
   listed with a note ("not trainable here yet").
2. **Architectures** (`engines/architectures.yaml`): Ecru's vocabulary (`flux.1`, `krea-2`, `sdxl`, …)
   with the LoRA **base family**, the **detection signals**, the training **resolution** (sd1.5 768,
   the rest 1024) and the **caption style** (`natural` or `tags`).
3. **Training engines** (`engines/<id>/engine.yaml`): ai-toolkit and musubi-tuner with the architectures
   they train, templates, defaults, VRAM, speed, pod and local sections; ai-toolkit also names where it
   writes sample images and step checkpoints (`samples`, `checkpoints`).
4. **Base models**: starters (`engines/starters.yaml`) and the user's own checkpoints (Civitai link,
   AIR URN or version id; Hugging Face repo or file; URL; local file), stored in app.db.
5. **Provider trainers** (fal, `providers/fal/training.yaml`): managed trainers on fal's own base model,
   each naming the starters it trains (`bases`).

```
1 Base model   Civitai names, image then video: architecture · license/gated · "LoRA runs afterwards at …"
               (catalog endpoints with LoRA support of that family + ComfyUI templates), or an own checkpoint
2 References   source: "Generate from character" or "Import ZIP"
               generate: fixed shot list 12–100 (default 50, ≤ 12 portraits), "NSFW enabled" +4 nude;
               character views fill their slots first, missing ones are made with the cheap edit model
               (price shown, budget kept); drop / make again per slot; captions in the base's style
               import: vision model → ZIP → core unpacks into the library → "Analyze N images"
3 Where        fal trainer (exact base, fixed price) · RunPod GPU per engine (GPU list, live prices,
               Secure/Community, cost limit) · this computer per engine (VRAM check)
               preset Fast / Standard / Thorough (× 0.6 / 1 / 1.6 of the default steps, in 50s, clamped);
               Advanced: steps, rank, learning rate, resolution (only what the trainer takes)
4 Review       summary, cost limit confirmed, Start → training list with progress, samples, checkpoint choice
training_start(baseModel, advanced, captionStyle) → base_fits → gated? HF_TOKEN · Civitai? one-byte download check
  fal:   zip → CDN → queue (optional fields only when set)
  pod:   fetch_plan → agent ECRU_FETCH (base file with HF_TOKEN / CIVITAI_API_KEY to its own host only)
         → config (resolution, save_every, sample prompts) → samples copied every poll → checkpoints kept
  local: single files downloaded once into <app data>/cache/base-models → config → samples read in place
```

Entry points: "Train LoRA" on a character, "New LoRA" on the LoRAs page (asks for the character first).
A dataset import also runs from a character (drafts are stored per character).
The Composer offers "Use <character> LoRA" when a character is picked and one of its LoRAs fits the
model's base family (one click, never added on its own).

## Base-model names (Civitai)

Names from `GET https://civitai.com/api/v1/enums` (`BaseModel`, 2026-12-11; fixture
`engines/fixtures/civitai/enums.json`, a test checks every name in base-models.yaml against it). Order:
most used first.

| Civitai name                                           | Architecture    | Default checkpoint (starter)                        | Captions |
| ------------------------------------------------------ | --------------- | --------------------------------------------------- | -------- |
| Flux.1 D                                               | flux.1          | FLUX.1 dev (gated)                                  | natural  |
| SDXL 1.0                                               | sdxl            | SDXL 1.0 base                                       | natural  |
| Pony                                                   | sdxl            | Pony V6 XL, Hugging Face mirror file                | tags     |
| Illustrious                                            | sdxl            | Illustrious XL v0.1 (OnomaAI repo)                  | tags     |
| ZImageTurbo / ZImageBase                               | z-image         | Z-Image Turbo / Z-Image                             | natural  |
| Qwen                                                   | qwen-image      | Qwen-Image 2512                                     | natural  |
| Krea 2 / Krea 2 Turbo                                  | krea-2          | Krea 2 Raw (Comfy-Org file; LoRAs train on Raw)     | natural  |
| Flux.2 Klein 4B / 4B-base                              | flux.2-klein-4b | FLUX.2 klein base 4B                                | natural  |
| Flux.2 Klein 9B / 9B-base                              | flux.2-klein-9b | FLUX.2 klein base 9B (gated)                        | natural  |
| Chroma                                                 | chroma          | Chroma1 Base                                        | natural  |
| NoobAI                                                 | sdxl            | NoobAI-XL Epsilon-pred 1.1 (Civitai, needs the key) | tags     |
| SD 1.5                                                 | sd1.5           | stable-diffusion-v1-5 repo                          | natural  |
| Flux.1 Krea                                            | flux.1          | FLUX.1 Krea dev (gated)                             | natural  |
| SD 3.5 / SD 3.5 Large / Medium                         | sd3.5           | SD 3.5 Large (gated); Medium: own checkpoint        | natural  |
| HiDream                                                | hidream         | HiDream I1 Full                                     | natural  |
| Flux.2 D                                               | flux.2          | FLUX.2 dev (gated)                                  | natural  |
| Lumina                                                 | lumina2         | — (no engine: not trainable here yet)               | natural  |
| Flux.1 S, Flux.1 Kontext, Pony V7, Flux.3 Klein(-base) | —               | not trainable here yet (note in the list)           | —        |
| Wan Video 2.2 T2V-A14B / TI2V-5B                       | wan2.2 / -5b    | Wan 2.2 T2V (ai-toolkit bf16) / TI2V 5B diffusers   | natural  |
| Wan Video 2.2 I2V-A14B                                 | wan2.2-i2v      | — (no engine)                                       | natural  |
| Wan Video 14B t2v                                      | wan2.1          | Wan 2.1 T2V 14B diffusers                           | natural  |
| LTXV 2.3                                               | ltx-2           | LTX-2                                               | natural  |
| Hunyuan Video                                          | hunyuan-video   | own checkpoint (musubi takes single files)          | natural  |

Starter repos added 2026-12-11 were checked with the Hugging Face API (gated flag, license): FLUX.2 klein
base 9B and FLUX.2 dev (gated, flux-non-commercial-license), SD 3.5 Large (gated,
stabilityai-ai-community), HiDream I1 Full (MIT), Wan 2.2 TI2V 5B and Wan 2.1 T2V 14B diffusers
(apache-2.0), LTX-2 (ltx-2-community-license-agreement), SD 1.5 (creativeml-openrail-m).

## Shot list (character dataset)

A fixed, hand-written list of 100 shots (`src/characters/shots.ts`): 12 portraits, 44 upper body,
44 full body. Every entry names its own pose, expression, outfit, place and light (26 places from
studio, cafe and street to beach, gym, car, bedroom, rooftop and night city; ~30 everyday outfits incl.
sportswear and swimwear); nothing is recombined. Slider 12–100, step 1, default 50; an older draft keeps
its saved count.

Selection for `n` images (`shotCounts`, `shotList`):

- portraits = min(12, max(4, round(n × 0.24))): 12 → 4, 20 → 5, 50 → 12, 100 → 12
- the rest split evenly between upper and full body, the odd one to full body (50 → 12 / 19 / 19)
- each group takes its entries in list order. The order makes every prefix diverse: portraits start
  with front, three-quarter left/right, profile left/right; full body with front, three-quarter,
  side, back, sitting, walking; upper body with the earlier six slots; then scenarios alternate.

Ids are stable (`face:frontNeutral`, `upper:u17`, `full:f30`, …). The character's own views go first:
face → front neutral, profile → profile left, body → full front, side/back/three-quarter → their
full-body slots, outfit views → the full-body slot of their side (else the next free upper or full
slot). Items of an older draft under ids that no longer exist (the earlier modulo list's `#2` repeats)
move into free slots of the same group (`migrateItems`), keeping their flags and captions.

**NSFW enabled** (switch in step 2, default off, saved in the draft) adds exactly 4 shots on top of the
count ("50 + 4"): 3 nude in the studio (full body front, full body three-quarter, upper body) and 1
nude sitting on a bed. Their prompts say "completely nude" instead of "Fully clothed" and keep
`ADULT_PROMPT`; captions name `nude` (tags `nude, completely nude`) as a variable part. Some providers
refuse nude images: such slots fail like any other error and can be left out, made again with another
model or filled with own images. Every other generated image stays fully clothed and adult.

## Dataset import (ZIP)

"Import ZIP" in step 2 (same wizard, character entry point):

1. Pick the vision model (`TextModelPicker` with `needsVision`: only models listed with vision can be
   picked). Default: the draft's, else the last used (`lora.importVision` in app settings), else the
   Describe choice.
2. Pick the ZIP. It goes to the core through the data import's chunked upload; `dataset_zip_import`
   (`src-tauri/src/training.rs`) lists it (`scan_dataset_zip`) and imports one image at a time into
   the library (`library::import_bytes`, the same path as "add own" images).
   - accepted: jpg, jpeg, png, webp; same-name `.txt` = caption (the layout `dataset_zip` writes, so
     Ecru's own export round-trips; a common `xxx_yyy,` trigger in front is dropped)
   - skipped: folders, `__MACOSX/`, dotfiles and `..` entries; entry names are never used as paths
   - limits: 300 images, 50 MB per image (checked from the directory and while inflating), 2 GB total
3. "Analyze N images" (never automatic; ≈ price per image when the list has prices): one `llm_chat`
   call per image, 3 at a time, cancelable, progress "12 / 48", retry per image. The model answers
   `{ "framing": "portrait" | "upper" | "full" | "other", "nude": bool, "caption": string }` in the
   base's caption style, only variable parts, never identity, no trigger word
   (`src/loras/dataset-import.ts`). Code fences and text around the JSON are tolerated; anything else,
   and refusals, show at the image. With "Use captions from the ZIP" (default on when any exist) images
   with a `.txt` keep it and are only classified.
4. Result grid grouped Portrait / Upper body / Full body / Other with editable caption, group and drop;
   "Portraits 18: recommended at most 12" is a hint only. The import (asset ids, groups, captions,
   vision model) is saved in the LoRA draft. The NSFW switch does not affect imports.

## Extra images

Every group section of step 2 (Portrait / Upper body / Full body; in the ZIP-import view also Other)
has a "+ Add" button in its header with **From library** (multi-select), **From this computer…** and
**Generate from prompt…** (the same `AddMenu` / `useOwnPicker` as the per-slot "add own" menu and the
references). The menu and the prompt dialog carry one hint: if you vary hair, glasses or makeup, say it
in the description, so the LoRA does not bind it to the trigger word.

- Extras are **additional** images, never replacements: the count reads "50 + 3" or, with NSFW,
  "50 + 4 + 3" (`countLabel`). They count in the covered labels, the export ZIP and the training
  dataset (`extrasDataset`), and both sources use the same list.
- Draft field `extras: { id: "extra:<uuid>", group, assetId?, caption, source: "library" | "file" |
"prompt", prompt?, own?, generated? }[]`; older drafts read `[]` (`src/loras/extras.ts`).
- Each extra shows inside its group with an "Added" badge, a "Description" field, drop, and either
  "Describe" (library/computer) or "Make again" (prompt).
- **Describe** uses the import's vision model (`TextModelPicker`, setting `lora.importVision`; the
  picker appears in the generate view once such an extra exists) and the import's prompt and parser
  (`dataset-import.ts`: only variable parts, never identity, base caption style, no trigger word).
  "Describe N images without description" runs 3 at a time and is cancelable; errors show at the image.
- An empty description falls back to the group's framing caption (`framingCaption`; Other: none). The
  review step warns "N added images have no description of their own" and never blocks training.
  User-written captions are never filtered.
- **Generate from prompt**: free text ("what changes"), 1–4 images, the dataset's edit model
  (changing it there changes the dataset model) and references. The prompt (`extraPrompt`) is built
  like `shotPrompt`: identity from the references + the group's framing + the text + "Fully clothed"
  unless NSFW is enabled (then the text decides) + `ADULT_PROMPT`. The price shows before Run; over
  budget blocks it like "generate missing". Default caption (`extraCaption`): the framing caption plus
  the text in the base's style (tags: split at commas; natural: one sentence); editable.

## Caption styles

`caption_style` per architecture (`natural`), overridden per base name (Pony, Illustrious, NoobAI:
`tags`); the user can switch in step 2. Captions are the trigger word plus only what changes between
images (framing, angle, pose, expression, outfit, place, light), never face, hair, eyes, skin or body.
The prompt-AI captioner uses `character.caption.md` (sentences) or `character.caption-tags.md`
(booru tags); the hand-written fallback comes from the slot's parts in the same style. ai-toolkit's
sample prompts during training follow the style too.

## Where to train

| Base                                                  | fal trainer (fixed price, no GPU choice)            | RunPod (GPU list, live prices)           | This computer        |
| ----------------------------------------------------- | --------------------------------------------------- | ---------------------------------------- | -------------------- |
| FLUX.1 dev                                            | flux-lora-fast-training, flux-lora-portrait-trainer | ai-toolkit `flux`                        | ai-toolkit (≥ 24 GB) |
| Z-Image Turbo                                         | z-image-trainer                                     | ai-toolkit `zimage_turbo`                | ai-toolkit (≥ 16 GB) |
| Krea 2 Raw                                            | krea-2-trainer                                      | ai-toolkit `krea2` (repo), musubi (file) | ai-toolkit (repo)    |
| FLUX.2 dev                                            | flux-2-trainer(-v2)                                 | ai-toolkit `flux2` (48 GB)               | —                    |
| FLUX.2 klein base 9B                                  | flux-2-klein-9b-base-trainer                        | ai-toolkit `flux2_klein_9b`              | ai-toolkit (≥ 24 GB) |
| SDXL, Pony, Illustrious, NoobAI, own SDXL checkpoints | —                                                   | ai-toolkit `sdxl` (repo or file)         | ai-toolkit (≥ 12 GB) |
| everything else an engine trains                      | —                                                   | per engine table below                   | ai-toolkit archs     |

The fal option appears only when fal hosts exactly that base (`bases`), so FLUX.1 Krea dev or a Pony
checkpoint never shows a fal trainer. A provider GPU choice for fal (fal Serverless / Compute) is not
built (needs account approval). Local runs now download single-file bases (Hugging Face file, URL,
Civitai) once into `<app data>/cache/base-models` and pass `HF_TOKEN` into the trainer's environment.

## Civitai checkpoints

Paste a model page (`https://civitai.com/models/<id>?modelVersionId=<v>`), an AIR URN
(`urn:air:sdxl:checkpoint:civitai:<model>@<version>`), a download link or a version id. Ecru reads
`GET https://civitai.com/api/v1/model-versions/<v>` (or the model's newest version), maps `baseModel`
through base-models.yaml (an unknown name gives no guess: pick the architecture or it is not trainable),
lists the safetensors model files (primary first, size shown) and saves a `civitai` source (version,
file, download URL). Many files need a login (2026-12-11: Pony V6 downloads without one, Illustrious
v0.1 and NoobAI answer 401): the token is the Civitai key (`CIVITAI_API_KEY`, Settings › Providers ›
Civitai, also listed under RunPod). It goes only to civitai.com; before a run Ecru checks the download
with a one-byte Range request and says what to do on 401/403.

## Samples and checkpoints (ai-toolkit)

The config saves a checkpoint and renders three sample images (trigger word, caption style) every
`save_every` steps (about a quarter of the run, in 50s; `max_step_saves_to_keep: 4`). Pod runs copy
new samples on every poll and keep the checkpoints plus the final file in `<app data>/training/<id>/`;
local runs read them in place. The training list shows "Samples (n)"; after success "LoRA from" picks
the checkpoint that becomes the library LoRA (default: the last step; switching back is possible).
musubi-tuner runs have no samples yet.

## Extending without code

- **A new architecture for an engine** (e.g. ai-toolkit's `lumina2`): `<app data>/engines/ai-toolkit/engine.yaml`
  with only `id: ai-toolkit` and `architectures:` adds to the bundled engine (same overlay idea as the
  ComfyUI workflow import). The bundled template is used unless the entry names its own file next to it.
- **A new architecture name**: `<app data>/engines/architectures.yaml` with `architectures:` adds or
  overrides entries (base family, detection).
- **A new engine**: `<app data>/engines/<id>/engine.yaml` with `pod` (image, workdir, command,
  progress filter) and/or `local`, its templates next to it; then list the id in a package's
  `training.yaml` `engines` (user package). Schema: `config/schemas/engine.schema.json`.
- **A base model**: Add own checkpoint in the wizard. Saved in app.db (`training.baseModels`).
- **A base-model name**: `<app data>/engines/base-models.yaml` with `base_models:` adds or replaces entries by name.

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
`runpod/pytorch:2.2.0-cu1281-torch280-ubuntu2404` (CUDA 12.8, torch 2.8; musubi needs torch ≥ 2.6).
Pod images use release tags only: RunPod deletes `-rc.` tags (the earlier `2.2.0-rc.212` tag vanished
and pod creation failed with HTTP 422); a test in `engines.rs` guards this.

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
(FLUX.1 starter, samples and checkpoints), the pod e2e also runs a Civitai checkpoint (NoobAI fixture) and
checks samples/checkpoints, `engines::tests` (base-model names vs the Civitai enum, Civitai links and
versions), `training::tests` (optional fields, run vars, step file names), `src/loras/engines.test.ts`,
`src/loras/base-models.test.ts`, `src/characters/dataset.test.ts` (shot list, slots, captions, NSFW extras, draft migration),
`src/loras/dataset-import.test.ts` (vision answer parser, captions, pool), `src/loras/extras.test.ts` (extra prompt and caption, fallback, count label, dataset, draft field).
