/**
 * Sample models of the editor's AI actions for the browser preview and the sample scenarios (the
 * shared sample catalog has no erase, segmentation or cutout models). Shapes follow the entries in
 * `providers/fal/catalog.yaml` and `providers/wavespeed/catalog.yaml`; they never reach a provider
 * (the preview runs `mock.ts`).
 */
import type { CatalogModel } from "../../../catalog/types";

const base = (
  model: string,
  name: string,
  tasks: CatalogModel["tasks"],
  usd: number,
  more: Partial<CatalogModel> = {},
): CatalogModel => ({
  provider: "fal",
  model,
  name,
  family: name,
  modality: "image",
  tasks,
  controls: [{ kind: "seed", field: "seed" }],
  extra: {},
  media: { images: [{ field: "image_url", max: 1, roles: ["reference"], required: true }] },
  content: "filtered",
  priceHint: { unit: "image", usd },
  pricing: {
    tiers: [{ variant: {}, unit: "image", usd }],
    variantFields: [],
    defaults: {},
    floor: false,
  },
  ...more,
});

/** Preview only: sample tasks left out, to show an action no configured model can run (smoke). */
export const hiddenSampleTasks = new Set<string>();
export const editorSamples = () =>
  EDITOR_SAMPLES.filter((m) => !m.tasks.some((t) => hiddenSampleTasks.has(t)));

export const EDITOR_SAMPLES: CatalogModel[] = [
  base("fal-ai/flux-pro/v1/fill", "FLUX.1 Fill [pro]", ["edit"], 0.05, {
    media: {
      images: [{ field: "image_url", max: 1, roles: ["reference"], required: true }],
      mask: { field: "mask_url", required: true },
    },
  }),
  base("fal-ai/bria/eraser", "Bria Eraser", ["erase"], 0.04, {
    promptField: null,
    controls: [],
    media: {
      images: [{ field: "image_url", max: 1, roles: ["reference"], required: true }],
      mask: { field: "mask_url", required: true },
    },
  }),
  base("fal-ai/bria/expand", "Bria Expand", ["outpaint"], 0.04, {
    extra: {
      canvas_size: { type: "json" },
      original_image_location: { type: "json" },
    },
    expand: {
      shape: "canvas_and_position",
      size: "canvas_size",
      position: "original_image_location",
    },
  }),
  base("wavespeed-ai/sam3-image", "SAM 3", ["segment"], 0.005, {
    provider: "wavespeed",
    controls: [],
    media: { images: [{ field: "image", max: 1, roles: ["reference"], required: true }] },
  }),
  base("fal-ai/birefnet/v2", "BiRefNet v2", ["bg_remove"], 0, { promptField: null, controls: [] }),
  base("fal-ai/iclight-v2", "IC-Light v2", ["relight"], 0.1),
  base("fal-ai/bria/background/replace", "Bria Replace Background", ["bg_replace"], 0.04),
  base("fal-ai/codeformer", "CodeFormer", ["face_restore"], 0.0021, {
    promptField: null,
    controls: [],
  }),
  base("fal-ai/qwen-image-layered", "Qwen-Image-Layered", ["layer_decompose"], 0.05),
  // An inpaint model that takes LoRAs and an edit model with reference slots (prompt bar options).
  base("fal-ai/flux-lora-fill", "FLUX.1 [dev] Fill LoRA", ["edit"], 0.035, {
    media: {
      images: [{ field: "image_url", max: 1, roles: ["reference"], required: true }],
      mask: { field: "mask_url", required: true },
    },
    lora: {
      field: "loras",
      max: 3,
      itemShape: "url_scale",
      source: ["url", "provider_upload"],
      baseFamilies: [],
      scale: { min: 0, max: 2, default: 1 },
    },
  }),
  // More edit models of each style for the guided model lists (P8).
  base("fal-ai/gpt-image-2/edit", "GPT Image 2 edit", ["edit"], 0.06, {
    media: {
      images: [{ field: "image_urls", max: 4, list: true, roles: ["reference"], required: true }],
      mask: { field: "mask_url" },
    },
  }),
  base("fal-ai/qwen-image-edit", "Qwen Image Edit", ["edit"], 0.03),
  base("fal-ai/fast-sdxl/image-to-image", "SDXL Image-to-Image", ["edit"], 0.004),
  base("fal-ai/nano-banana/edit", "Nano Banana edit", ["edit"], 0.039, {
    media: {
      images: [{ field: "image_urls", max: 4, list: true, roles: ["reference"], required: true }],
    },
  }),
];
