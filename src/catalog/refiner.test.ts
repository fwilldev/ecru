import { describe, expect, it } from "vitest";
import falEntries from "../../providers/fal/fixtures/snapshots/entries.json";
import nanoKrea from "./fixtures/refiners/nanogpt-krea-v2-turbo-lora.json";
import spicyKrea from "./fixtures/refiners/spicyapi-krea-2-turbo-lora-edit.json";
import spicyNb3 from "./fixtures/refiners/spicyapi-nano-banana-3-upscale.json";
import { denoiseValue, maxHeight, optionMp, refinerFits, refinerOf, sizeFor } from "./refiner";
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
    expect(r).toMatchObject({ field: "strength", min: 0, max: 1, maxSide: null });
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

describe("more refiners (2026-12-17 follow-up)", () => {
  const pkg = (id: string) => {
    const files = import.meta.glob<{ entries: CatalogEntry[]; overrides: Override[] }>(
      "../../providers/*/fixtures/snapshots/entries.json",
      { eager: true, import: "default" },
    );
    const s = files[`../../providers/${id}/fixtures/snapshots/entries.json`];
    return toCatalogModels(id, s?.entries ?? [], s?.overrides ?? []);
  };
  const find = (list: CatalogModel[], id: string) => {
    const m = list.find((x) => x.model === id);
    if (!m) throw new Error(id);
    return m;
  };

  it("Civitai SDXL variant: strength, max 2048 a side, so 2304 is clamped", () => {
    const r = refinerOf(find(pkg("civitai"), "sdxl-variant"));
    expect(r).toMatchObject({ field: "strength", maxSide: 2048 });
    expect(r && refinerFits(r, 1728, 2304)).toBe("small");
    expect(r && maxHeight(r, 1728, 2304)).toBe(2048);
    expect(refinerOf(find(pkg("civitai"), "sdxl"))).toBeNull();
  });

  it("Replicate qwen-image and z-image-turbo-img2img have strength; FLUX dev stops at 1 MP", () => {
    const rep = pkg("replicate");
    expect(refinerOf(find(rep, "qwen/qwen-image"))?.field).toBe("strength");
    expect(refinerOf(find(rep, "prunaai/z-image-turbo-img2img"))?.field).toBe("strength");
    const flux = refinerOf(find(rep, "black-forest-labs/flux-dev"));
    expect(flux?.field).toBe("prompt_strength");
    expect(flux && refinerFits(flux, 1728, 2304)).toBe("small");
    expect(flux && maxHeight(flux, 1728, 2304)).toBe(1200);
  });

  it("Recraft image to image is a refiner of unconfirmed size", () => {
    const r = refinerOf(find(pkg("recraft"), "edit:recraftv3"));
    expect(r?.field).toBe("strength");
    expect(r && refinerFits(r, 1728, 2304)).toBe("unknown");
  });

  it("NanoGPT Krea 2 Turbo gets `strength` from the package override", async () => {
    const { imageEntry } = await import("../../providers/nanogpt/catalog");
    // providers/nanogpt/overrides/krea-v2-strength.yaml as the core parses it.
    const override: Override = {
      match: ["krea-v2/turbo-lora", "krea-v2/turbo", "wavespeed-ai/krea-v2/turbo-lora"],
      schema_mode: "replace",
      schema: {
        type: "object",
        required: ["prompt"],
        properties: {
          prompt: { type: "string" },
          size: { type: "string", enum: ["1k", "2k"], default: "1k" },
          imageDataUrl: { type: "string", format: "uri", "x-ecru": { roles: ["reference"] } },
          strength: { type: "number", minimum: 0, maximum: 1, default: 0.65 },
        },
      },
    } as Override;
    const raw = nanoKrea.model as Parameters<typeof imageEntry>[0];
    expect(refinerOf(toCatalogModel("nanogpt", imageEntry(raw)) as CatalogModel)).toBeNull();
    const m = toCatalogModel("nanogpt", imageEntry(raw), [override]) as CatalogModel;
    const r = refinerOf(m);
    expect(r?.field).toBe("strength");
    expect(r && refinerFits(r, 1728, 2304)).toBe("fits");
  });

  it("upscalers with size tiers pick the one reaching the target (Nano Banana 3)", () => {
    const spicy = toCatalogModel("spicyapi", spicyNb3.entry as CatalogEntry) as CatalogModel;
    expect(spicy.tasks).toEqual(["upscale"]);
    expect(refinerOf(spicy)).toBeNull();
    expect(sizeFor(spicy, 1728, 2304)).toEqual(["resolution", "2k"]);
    expect(sizeFor(spicy, 3072, 4096)).toEqual(["resolution", "4k"]);
    const kie = find(pkg("kie"), "nano-banana-3-upscale");
    expect(sizeFor(kie, 1728, 2304)).toEqual(["resolution", "2K"]);
  });
});
