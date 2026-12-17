import type { CatalogModel, Control, ContentLevel, PriceHint } from "../catalog/types";

/** Display names of router provider keys. Brand names, not UI copy. */
export const PROVIDERS: Record<string, string> = {
  spicyapi: "SpicyAPI",
  openrouter: "OpenRouter",
  nanogpt: "NanoGPT",
  local: "Local",
};

/** Camera values of the sample models' own camera fields. */
export const CAMERA_MOVES = ["dolly_in", "orbit", "crane_up", "handheld", "static"];
/** Sample presets (snippet names), as seeded into the router in the live app. */
export const CAMERA_PRESETS = CAMERA_MOVES.map((m) => `camera_${m}`);
export const FILTER_PRESETS = ["filter_kodak_2383", "filter_bleach_bypass", "filter_cross_process"];
export const STYLE_PRESETS = ["style_editorial", "style_neo_noir", "style_documentary"];

const aspect = (options: string[], def?: string): Control => ({
  kind: "aspect_ratio",
  field: "aspect_ratio",
  options,
  default: def,
});
const seed: Control = { kind: "seed", field: "seed" };
const negative: Control = { kind: "negative", field: "negative_prompt" };

type Base = Omit<CatalogModel, "provider" | "model" | "content" | "priceHint">;

function offers(
  base: Base,
  list: [provider: string, model: string, content: ContentLevel, price: PriceHint][],
  perProvider: Record<string, Partial<CatalogModel>> = {},
): CatalogModel[] {
  return list.map(([provider, model, content, priceHint]) => ({
    ...base,
    provider,
    model,
    content,
    priceHint,
    ...perProvider[provider],
  }));
}

const img = (usd: number): PriceHint => ({ unit: "image", usd });
const sec = (usd: number): PriceHint => ({ unit: "second", usd });

/** Sample catalog: 9 models, 3 providers, all content levels. Stands in for the Rust-core catalog. */
export const SAMPLE_CATALOG: CatalogModel[] = [
  ...offers(
    {
      name: "Seedream 4",
      family: "Seedream",
      modality: "image",
      tasks: ["t2i", "edit"],
      controls: [
        aspect(["1:1", "3:4", "4:3", "16:9", "9:16"]),
        { kind: "resolution", field: "size", options: ["1K", "2K", "4K"], default: "2K" },
        seed,
      ],
      extra: {
        sequential_image_generation: { type: "string", enum: ["disabled", "auto"] },
        watermark: { type: "boolean", default: false },
      },
      media: { images: [{ field: "image_urls", max: 4, roles: ["reference", "style"] }] },
    },
    [
      ["spicyapi", "seedream-4", "permissive", img(0.03)],
      ["nanogpt", "bytedance/seedream-4", "filtered", img(0.032)],
      ["openrouter", "bytedance/seedream-4.0", "filtered", img(0.035)],
    ],
  ),
  ...offers(
    {
      name: "Flux 1.1 Pro",
      family: "Flux",
      modality: "image",
      tasks: ["t2i"],
      controls: [aspect(["1:1", "16:9", "9:16", "3:4", "4:3", "21:9"]), seed],
      extra: {
        safety_tolerance: { type: "integer", minimum: 1, maximum: 6, default: 2 },
        output_format: { type: "string", enum: ["jpg", "png", "webp"], default: "jpg" },
        prompt_upsampling: { type: "boolean", default: false },
      },
      media: {},
    },
    [
      ["openrouter", "black-forest-labs/flux-1.1-pro", "filtered", img(0.04)],
      ["nanogpt", "flux-pro/v1.1", "filtered", img(0.04)],
    ],
  ),
  ...offers(
    {
      name: "Flux Kontext Pro",
      family: "Flux",
      modality: "image",
      tasks: ["edit"],
      controls: [aspect(["1:1", "16:9", "9:16", "3:4"]), seed],
      extra: { guidance_scale: { type: "number", minimum: 1, maximum: 10, default: 3.5 } },
      media: { images: [{ field: "image_url", max: 1, roles: ["reference"] }] },
    },
    [
      ["spicyapi", "flux-kontext-pro", "permissive", img(0.04)],
      ["nanogpt", "flux-kontext/pro", "filtered", img(0.045)],
    ],
  ),
  ...offers(
    {
      name: "Z-Image Turbo",
      family: "Z-Image",
      modality: "image",
      tasks: ["t2i", "edit"],
      controls: [aspect(["1:1", "3:4", "16:9", "9:16"], "3:4"), seed, negative],
      extra: {
        num_inference_steps: { type: "integer", minimum: 4, maximum: 12, default: 8 },
        enable_safety_checker: { type: "boolean", default: false },
      },
      media: { images: [{ field: "image_url", max: 1, roles: ["reference"] }] },
      lora: {
        field: "loras",
        max: 3,
        itemShape: "url_scale",
        source: ["url", "provider_upload"],
        baseFamilies: ["z-image"],
      },
    },
    [["spicyapi", "z-image-turbo-spicy", "explicit", img(0.012)]],
  ),
  ...offers(
    {
      name: "Krea 2 Turbo LoRA · Image Editing",
      family: "Krea 2",
      modality: "image",
      tasks: ["edit"],
      controls: [
        { kind: "resolution", field: "resolution", options: ["1k", "2k"], default: "1k" },
        seed,
      ],
      extra: { strength: { type: "number", minimum: 0, maximum: 1, default: 0.6 } },
      media: { images: [{ field: "image_url", max: 1, roles: ["reference"], required: true }] },
      lora: {
        field: "loras",
        max: 3,
        itemShape: "custom",
        template: { path: "{{url}}", scale: "{{scale}}" },
        source: ["url"],
        baseFamilies: ["krea-2"],
        scale: { min: 0, max: 4, default: 1 },
      },
    },
    [["spicyapi", "krea/2-turbo-lora/edit", "permissive", img(0.0216)]],
  ),
  ...offers(
    {
      name: "SDXL checkpoint · Image to image",
      family: "SDXL",
      modality: "image",
      tasks: ["edit"],
      controls: [seed],
      extra: {
        strength: { type: "number", minimum: 0, maximum: 1, default: 0.7 },
        width: { type: "integer", minimum: 64, maximum: 2048, default: 1024 },
        height: { type: "integer", minimum: 64, maximum: 2048, default: 1024 },
      },
      media: { images: [{ field: "image", max: 1, roles: ["reference"], required: true }] },
    },
    [["civitai", "sdxl-variant", "filtered", img(0.006)]],
  ),
  ...offers(
    {
      name: "Clarity Upscaler",
      family: "Upscale",
      modality: "image",
      tasks: ["upscale"],
      controls: [{ kind: "resolution", field: "scale", options: ["2x", "4x"], default: "2x" }],
      extra: { creativity: { type: "number", minimum: 0, maximum: 1, default: 0.35 } },
      media: { images: [{ field: "image_url", max: 1, roles: ["reference"] }] },
    },
    [["spicyapi", "clarity-upscaler", "filtered", img(0.02)]],
  ),
  ...offers(
    {
      name: "Kling 2.5 Turbo Pro",
      family: "Kling",
      modality: "video",
      tasks: ["t2v", "i2v"],
      controls: [
        aspect(["16:9", "9:16", "1:1"]),
        { kind: "duration", field: "duration", min: 5, max: 10, options: [5, 10] },
        negative,
        { kind: "camera", field: "camera_control", presets: CAMERA_MOVES },
      ],
      extra: { cfg_scale: { type: "number", minimum: 0, maximum: 1, default: 0.5 } },
      media: { images: [{ field: "start_image", max: 1, roles: ["first"] }] },
    },
    [
      ["spicyapi", "kling-2.5-turbo-pro", "permissive", sec(0.07)],
      ["openrouter", "kwaivgi/kling-2.5-turbo-pro", "filtered", sec(0.08)],
    ],
  ),
  ...offers(
    {
      name: "Wan 2.5",
      family: "Wan",
      modality: "video",
      tasks: ["t2v", "i2v", "v2v"],
      controls: [
        aspect(["16:9", "9:16", "1:1", "4:3", "21:9"]),
        {
          kind: "resolution",
          field: "resolution",
          options: ["480p", "720p", "1080p"],
          default: "1080p",
        },
        { kind: "duration", field: "duration", min: 3, max: 10, step: 1 },
        { kind: "audio", field: "generate_audio", default: true },
        seed,
        negative,
        { kind: "camera", presets: CAMERA_MOVES },
      ],
      extra: {
        enable_prompt_expansion: { type: "boolean", default: true },
        shift: { type: "number", minimum: 1, maximum: 10, default: 5 },
        sample_steps: { type: "integer", minimum: 10, maximum: 50, default: 30 },
      },
      media: {
        images: [{ field: "images", max: 4, roles: ["first", "last", "reference", "style"] }],
        videos: [{ field: "video_url", max: 1 }],
      },
    },
    [
      ["spicyapi", "wan-2.5", "permissive", sec(0.05)],
      ["nanogpt", "wan-2.5", "filtered", sec(0.056)],
      ["openrouter", "alibaba/wan-2.5", "filtered", sec(0.06)],
    ],
    {
      spicyapi: {
        lora: {
          field: "loras",
          max: 3,
          itemShape: "custom",
          template: { path: "{{url}}", scale: "{{scale}}" },
          source: ["url"],
          baseFamilies: ["wan2.5"],
        },
      },
    },
  ),
  ...offers(
    {
      name: "Seedance 1 Pro",
      family: "Seedance",
      modality: "video",
      tasks: ["t2v", "i2v"],
      controls: [
        aspect(["16:9", "9:16", "1:1", "21:9"]),
        {
          kind: "resolution",
          field: "resolution",
          options: ["480p", "720p", "1080p"],
          default: "720p",
        },
        { kind: "duration", field: "duration", min: 5, max: 10, options: [5, 10] },
        seed,
        { kind: "camera", presets: CAMERA_MOVES },
      ],
      extra: { camera_fixed: { type: "boolean", default: false } },
      media: { images: [{ field: "image", max: 2, roles: ["first", "last"] }] },
    },
    [
      ["spicyapi", "seedance-1-pro-spicy", "explicit", sec(0.045)],
      ["nanogpt", "seedance-1-pro", "filtered", sec(0.048)],
    ],
  ),
  ...offers(
    {
      name: "Hailuo 02",
      family: "Hailuo",
      modality: "video",
      tasks: ["t2v", "i2v"],
      controls: [
        { kind: "resolution", field: "resolution", options: ["768p", "1080p"], default: "768p" },
        { kind: "duration", field: "duration", min: 6, max: 10, options: [6, 10] },
      ],
      extra: { prompt_optimizer: { type: "boolean", default: true } },
      media: { images: [{ field: "first_frame_image", max: 1, roles: ["first"] }] },
    },
    [["openrouter", "minimax/hailuo-02", "filtered", sec(0.045)]],
  ),
];

export const offerKey = (m: Pick<CatalogModel, "provider" | "model">) => `${m.provider}:${m.model}`;

export function findOffer(key: string, catalog = SAMPLE_CATALOG) {
  return catalog.find((m) => offerKey(m) === key);
}
