# Hires: upscale + low-denoise refine for any image

Any image in, a sharper and larger image out. Without the refine pass, upscaled images stay soft even
with detail sliders; a second sampler pass at low denoise (Krea 2 Turbo 0.12 in Fabian's ComfyUI flow)
brings real detail back. The **generator and the refiner are chosen separately**: a Nano Banana, GPT
Image or imported picture can be refined by a local ComfyUI template or a cloud image-to-image model.

## Where it runs

| Refiner                                                              | Steps (one chain run, `src/features/hires/hires.ts`)                                                                                               |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| ComfyUI hires template (`providers/comfyui-local/workflows/*-hires`) | one job: LoadImage → UpscaleModelLoader + ImageUpscaleWithModel → ImageScale (lanczos, target height) → VAEEncodeTiled → KSampler → VAEDecodeTiled |
| Cloud refiner (image input + strength-like field)                    | upscale step (local Real-ESRGAN, a cloud upscaler, or none) → refiner with strength = denoise on `{{step:1}}`                                      |
| Clarity-style upscaler (prompt + creativity)                         | one call: creativity = denoise, factor to the target                                                                                               |
| None ("upscale only")                                                | the upscale step alone; the bundled Real-ESRGAN works without any provider or ComfyUI                                                              |

**Refiner detection is generic** (`src/catalog/refiner.ts`): an image model with an image input and a
numeric field in [0, 1] whose name contains `strength`/`denoise` (`strength`, `prompt_strength`,
`image_strength`, `noise_strength`, Civitai's `sourceImageDenoiseStrenght` …; LoRA/control/guidance
strengths excluded). The output must reach the target when the schema says how large it gets
(`2k` ≈ 4 MP, `1536x1024`, width/height maxima; unknown = allowed with a note). Nano Banana, GPT
Image, Seedream, BFL, OpenRouter and Venice have no such field and never show up.

### Small-max refiners and generator refine

- A refiner whose output cannot reach the target (WaveSpeed 1536, Runware and Civitai 2048, DeepInfra
  1920, Replicate FLUX dev 1 MP …) stays selectable, last in the list, with "Max n px": the run (upscale
  step included) stops at the largest height it can make. Areas count from size tiers (`2k`),
  megapixel choices and width×height maxima; sides only from width/height maxima. Unknown size: "Size
  not confirmed".
- **Refine with the generator** (Nano Banana, GPT Image, Seedream …, no strength control): offered when
  the source's own generator, or a chosen edit model, edits images. One edit step with a fixed,
  editable instruction ("Keep the image identical … only add natural fine detail …") at the model's
  largest resolution tier; no denoise, no LoRAs, a note says it may change more. Same in the Composer
  (the generation's model) and the chat (`hires` with a model without `strength`).

## Providers (2026-12-17)

| Provider                                                  | Refiner (strength = denoise)                                                                       | Upscaler                                                               | One call         | Not possible / why                                                                                                  |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------- |
| ComfyUI                                                   | hires templates (Krea 2, Z-Image, FLUX.1, SDXL, Qwen)                                              | SeedVR2 template, any `upscale_models` file                            | template (1 job) |                                                                                                                     |
| fal                                                       | FLUX LoRA / Krea LoRA i2i, Z-Image Turbo i2i (+LoRA), Qwen-Image i2i, SDXL i2i                     | SeedVR2, ESRGAN, Crystal, Recraft Crisp                                | Clarity          |                                                                                                                     |
| SpicyAPI                                                  | Krea 2 Turbo LoRA edit (2k ≈ 4 MP) and every live edit model with `strength`                       | Nano Banana 3 upscale (2k/4k/8k), image-upscaler, Topaz (live catalog) |                  |                                                                                                                     |
| NanoGPT                                                   | Krea 2 Turbo (override: `strength`, docs name, unconfirmed by a run)                               | its upscalers (live list)                                              |                  | other models: the list carries no strength field                                                                    |
| Replicate                                                 | `qwen/qwen-image` (LoRA only for t2i), `prunaai/z-image-turbo-img2img`, FLUX dev (max 1 MP)        |                                                                        |                  | LoRAs as parallel arrays (`lora_weights` + `lora_scales`) are not mapped to the LoRA picker                         |
| Civitai                                                   | `sdxl-variant` (any SDXL checkpoint by AIR, max 2048 a side)                                       |                                                                        |                  | LoRAs are an AIR map, not the picker; `textToImage` + `sourceImageDenoiseStrenght` is the legacy API (not routed)   |
| Recraft                                                   | `edit:recraftv3` imageToImage (data URL upload; output size not documented → "Size not confirmed") | (crisp upscale not wired)                                              |                  | no LoRA                                                                                                             |
| kie.ai                                                    | (qwen image-to-image not in the catalog yet)                                                       | Nano Banana 3 upscale (2K/4K/8K; price only on kie.ai/pricing)         |                  |                                                                                                                     |
| Ideogram                                                  |                                                                                                    |                                                                        |                  | edit/remix/upscale (incl. its Nano Banana Pro upscale) need a binary multipart upload the pinned router cannot send |
| BFL, OpenRouter, Venice, Vercel, Together, Gemini, OpenAI | generator refine only (edit models)                                                                |                                                                        |                  | no strength/denoise field                                                                                           |

## Entry points

- Asset menu and Inspector: **Hires…** (dialog), next to Upscale.
- Tools › **Hires**: a library pick, or a file dropped or pasted onto the page. Upscale without any
  provider upscaler opens this page (local upscale).
- Composer: **Hires after generation** with a chip (refiner · height · denoise). A ComfyUI t2i template
  whose family has a hires template runs both passes **in the same graph** (`composeHires`: one job,
  shared loaders and LoRAs merged, both samplers and the tiled nodes in the progress); anything else
  gets a hires chain on each result once it is done (follow-up in the open window).
- Chat: task `hires` (`list_models` lists the refiners; the bridge fills size, denoise and LoRAs from
  the Hires settings). A cloud refiner wants an `upscale` step before it (prompt guidance).
- Chains: `edit` op `local_upscale` (`asset_id`, `height`).

## Settings (remembered, app.db `hires.settings`)

Refiner (automatic: same-family template, any template, a cloud refiner that fits), upscale step,
upscale model (ComfyUI), target height (1728 fast, **2304 standard**, custom), denoise 0.10–0.35
(default per family: Krea 2 Turbo 0.12, Z-Image Turbo 0.2, Qwen-Image 0.2, FLUX.1 dev 0.25, SDXL 0.3),
steps, prompt, LoRAs. Width follows the source ratio, both sides rounded to /16. Empty prompt: the
generation's own prompt (shortened), else Prompt AI › Describe (when a vision model is set) plus
"natural photo, sharp focus". Empty LoRAs: those of the source generation. The price of all steps is
shown before Run.

## Licences

- Upscale models offered for download: `4xNomos2_hq_dat2` (quality) and `4xNomos2_realplksr_dysample`
  (fast), Philip Hofmann (Phhofm), CC-BY-4.0, attribution shown in the form and in the download list.
  4x-UltraSharp and Remacri (CC-BY-NC-SA) are never offered; they work when the server has them.
- Bundled: Real-ESRGAN ncnn-vulkan (Xintao Wang, MIT) with realesrgan-x4plus (BSD-3-Clause); on
  Windows the MSVC OpenMP runtime `vcomp140.dll` (Visual C++ redistributable).
- SeedVR2 (ByteDance Seed, Apache-2.0) as an optional faithful upscale template.
- Core ComfyUI nodes only; no GPL custom nodes.

## Verified with mocks only

No ComfyUI runs on the build Mac and no paid request was sent: templates are checked against
ComfyUI's source and the mock server, cloud refiners against public schemas (fal OpenAPI, SpicyAPI's
public catalog). Real-ESRGAN ran for real (free, local): `cargo test real_esrgan -- --ignored`.
