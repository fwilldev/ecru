import type { Lora } from "../core";

/** Sample LoRAs for the prototype scenarios (the live app uses the LoRA library in app.db). */

export const SAMPLE_LORAS = [
  {
    name: "Halation Film v2",
    ref: "https://huggingface.co/ecru-samples/halation-film-v2",
    family: "wan2.5",
    theme: "abstract-amber",
  },
  {
    name: "Rain Streaks",
    ref: "https://huggingface.co/ecru-samples/rain-streaks",
    family: "wan2.5",
    theme: "texture-ice",
  },
  {
    name: "Analog Portrait",
    ref: "https://huggingface.co/ecru-samples/analog-portrait",
    family: "z-image",
    theme: "portrait-red",
  },
  {
    name: "Soft Product Light",
    ref: "https://huggingface.co/ecru-samples/soft-product",
    family: "z-image",
    theme: "product-cream",
  },
  {
    name: "Flux Grain",
    ref: "https://huggingface.co/ecru-samples/flux-grain",
    family: "flux.1",
    theme: "landscape-ice",
  },
];

/** The sample LoRAs as library entries, so the prototype scenarios share the live UI. */
export const SAMPLE_LORA_LIBRARY: Lora[] = SAMPLE_LORAS.map((l, i) => ({
  id: `sample-lora-${i}`,
  name: l.name,
  baseFamily: l.family,
  sourceKind: "url",
  url: l.ref,
  fileName: null,
  filePath: null,
  fileSize: null,
  routerAssetId: null,
  provider: null,
  providerRef: null,
  triggerWords: [],
  defaultScale: 0.8,
  previewAssetId: null,
  notes: "",
  characterId: null,
  createdAt: "",
  updatedAt: "",
}));
