import { describe, expect, it } from "vitest";
import falEntries from "../../providers/fal/fixtures/snapshots/entries.json";
import spicyKrea from "./fixtures/refiners/spicyapi-krea-2-turbo-lora-edit.json";
import { denoiseValue, optionMp, refinerFits, refinerOf, sizeFor } from "./refiner";
import { toCatalogModel, toCatalogModels, type CatalogEntry, type Override } from "./schema";
import type { CatalogModel } from "./types";

const fal = toCatalogModels(
  "fal",
  falEntries.entries as unknown as CatalogEntry[],
  falEntries.overrides as unknown as Override[],
);
const byId = (id: string): CatalogModel => {
  const m = fal.find((x) => x.model === id);
  if (!m) throw new Error(id);
  return m;
};
const entry = (id: string, schema: CatalogEntry["schema"], tasks = ["image-to-image"]) =>
  toCatalogModel("x", { id, name: id, modality: "image", tasks, schema }) as CatalogModel;

describe("refinerOf (generic, from the schema)", () => {
  it("finds the strength field of fal's image-to-image endpoints", () => {
    for (const id of [
      "fal-ai/flux-lora/image-to-image",
      "fal-ai/flux-krea-lora/image-to-image",
      "fal-ai/z-image/turbo/image-to-image",
      "fal-ai/z-image/turbo/image-to-image/lora",
      "fal-ai/qwen-image/image-to-image",
      "fal-ai/fast-sdxl/image-to-image",
    ])
      expect(refinerOf(byId(id))?.field, id).toBe("strength");
    const flux = refinerOf(byId("fal-ai/flux-lora/image-to-image"));
    expect(flux).toMatchObject({ min: 0.01, max: 1, oneCall: false, maxSide: null });
    // fal's preset sizes say nothing about the output of an image-to-image run.
    expect(flux && refinerFits(flux, 1728, 2304)).toBe("unknown");
  });

  it("never takes text-to-image models or plain upscalers", () => {
    expect(refinerOf(byId("fal-ai/flux-lora"))).toBeNull();
    expect(refinerOf(byId("fal-ai/esrgan"))).toBeNull();
    expect(refinerOf(byId("fal-ai/seedvr/upscale/image"))).toBeNull();
    // Crystal has a creativity field but no prompt.
    expect(refinerOf(byId("clarityai/crystal-upscaler"))).toBeNull();
  });

  it("treats Clarity (prompt + creativity) as upscale and refine in one call", () => {
    expect(refinerOf(byId("fal-ai/clarity-upscaler"))).toMatchObject({
      field: "creativity",
      oneCall: true,
    });
  });

  it("reads SpicyAPI's Krea 2 edit: strength plus a 2k (≈ 4 MP) resolution that reaches 2304", () => {
    const m = toCatalogModel("spicyapi", spicyKrea.entry as CatalogEntry) as CatalogModel;
    const r = refinerOf(m);
    expect(r).toMatchObject({ field: "strength", min: 0, max: 1, maxSide: 2048 });
    expect(r && refinerFits(r, 1728, 2304)).toBe("fits");
    expect(r && refinerFits(r, 2304, 2304)).toBe("small");
    expect(sizeFor(m, 1728, 2304)).toEqual(["resolution", "2k"]);
    expect(sizeFor(m, 768, 1024)).toEqual(["resolution", "1k"]);
  });

  it("knows other providers' names and skips strengths of something else", () => {
    const num = { type: "number", minimum: 0, maximum: 1 };
    const img = { type: "string", format: "uri" };
    const civitai = entry("c", {
      type: "object",
      properties: { prompt: { type: "string" }, image: img, sourceImageDenoiseStrenght: num },
    });
    expect(refinerOf(civitai)?.field).toBe("sourceImageDenoiseStrenght");
    const replicate = entry("r", {
      type: "object",
      properties: { prompt: { type: "string" }, image: img, prompt_strength: num },
    });
    expect(refinerOf(replicate)?.field).toBe("prompt_strength");
    // Nano Banana / GPT Image style: image input, no strength.
    const edit = entry("e", {
      type: "object",
      properties: { prompt: { type: "string" }, image_urls: { type: "array", items: img } },
    });
    expect(refinerOf(edit)).toBeNull();
    // A LoRA or control strength is not a denoise.
    const ctrl = entry("k", {
      type: "object",
      properties: { prompt: { type: "string" }, image: img, controlnet_strength: num },
    });
    expect(refinerOf(ctrl)).toBeNull();
    // WaveSpeed-style cap: 1536 per side cannot reach 2304.
    const capped = entry("w", {
      type: "object",
      properties: {
        prompt: { type: "string" },
        image: img,
        strength: num,
        width: { type: "integer", maximum: 1536 },
        height: { type: "integer", maximum: 1536 },
      },
    });
    const r = refinerOf(capped);
    expect(r && refinerFits(r, 1728, 2304)).toBe("small");
  });

  it("maps denoise into the field's range", () => {
    const r = { field: "s", min: 0.01, max: 1, maxSide: null, maxMp: null, oneCall: false };
    expect(denoiseValue(r, 0.12)).toBe(0.12);
    expect(denoiseValue(r, 0)).toBe(0.01);
    expect(denoiseValue({ ...r, min: 0, max: 10 }, 0.2)).toBe(2);
    expect(optionMp("1536*1024")).toEqual({ side: 1536, mp: 1.572864 });
    expect(optionMp("square_hd")).toBeNull();
  });
});
