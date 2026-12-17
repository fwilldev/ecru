import { describe, expect, it } from "vitest";
import comfy from "../../../providers/comfyui-local/fixtures/snapshots/entries.json";
import civEntries from "../../../providers/civitai/fixtures/snapshots/entries.json";
import falEntries from "../../../providers/fal/fixtures/snapshots/entries.json";
import kieEntries from "../../../providers/kie/fixtures/snapshots/entries.json";
import spicyKrea from "../../catalog/fixtures/refiners/spicyapi-krea-2-turbo-lora-edit.json";
import spicyNb3 from "../../catalog/fixtures/refiners/spicyapi-nano-banana-3-upscale.json";
import { buildInput } from "../../catalog/input";
import {
  toCatalogModel,
  toCatalogModels,
  type CatalogEntry,
  type Override,
} from "../../catalog/schema";
import type { CatalogModel } from "../../catalog/types";
import type { Graph } from "../../catalog/workflow";
import { offerKey } from "../../data/catalog";
import {
  DEFAULT_HIRES,
  GENERATOR,
  GENERATOR_PROMPT,
  NEUTRAL_PROMPT,
  resolved,
  defaultRefiner,
  familyDenoise,
  hiresPrompt,
  hiresSteps,
  inGraphHires,
  readSettings,
  refiners,
  targetSize,
  type HiresSettings,
  type HiresSource,
} from "./hires";

const local = toCatalogModels(
  "comfyui-local",
  comfy.entries as unknown as CatalogEntry[],
  [],
  "permissive",
);
const fal = toCatalogModels(
  "fal",
  falEntries.entries as unknown as CatalogEntry[],
  falEntries.overrides as unknown as Override[],
);
const spicy = toCatalogModel("spicyapi", spicyKrea.entry as CatalogEntry) as CatalogModel;
const catalog = [...local, ...fal, spicy];
const key = (provider: string, model: string) => `${provider}:${model}`;
const src: HiresSource = { id: "a1", width: 1152, height: 1536, prompt: "", loras: [] };
const settings = (s: Partial<HiresSettings>): HiresSettings => ({ ...DEFAULT_HIRES, ...s });
const plan = (s: Partial<HiresSettings>, from = src) => {
  const p = hiresSteps(from, settings(s), catalog, "fox, natural photo");
  if ("error" in p) throw new Error(p.error);
  return p;
};

describe("hires plan", () => {
  it("runs a local template in one job: Fabian's Krea 2 values, 2304 high, ratio kept on /16", () => {
    expect(targetSize(1152, 1536, 2304)).toEqual([1728, 2304]);
    const p = plan({ refiner: key("comfyui-local", "krea2-hires") });
    expect(p.steps).toHaveLength(1);
    expect(p.total).toBe(0);
    const g = p.steps[0]?.input as Graph;
    expect(g["22"]?.inputs).toMatchObject({ width: 1728, height: 2304, upscale_method: "lanczos" });
    expect(g["3"]?.inputs).toMatchObject({ denoise: 0.12, steps: 8, cfg: 1 });
    expect(g["10"]?.inputs.image).toBe("{{asset:a1}}");
    expect(g["6"]?.inputs.text).toBe("fox, natural photo");
  });

  it("runs local upscale, then a cloud refiner with strength = denoise on the upscaled image", () => {
    const p = plan({ refiner: key("fal", "fal-ai/z-image/turbo/image-to-image/lora") });
    expect(p.steps.map((s) => [s.kind, s.op ?? s.model])).toEqual([
      ["edit", "local_upscale"],
      ["generate", "fal-ai/z-image/turbo/image-to-image/lora"],
    ]);
    expect(p.steps[0]?.input).toEqual({ asset_id: "a1", height: 2304 });
    expect(p.steps[1]?.input).toMatchObject({
      image_url: "{{step:1}}",
      strength: 0.2,
      prompt: "fox, natural photo",
      image_size: "auto",
    });
    expect(p.total).toBe(0.08);
  });

  it("uses a cloud upscaler with its factor, and leaves out preset sizes the refiner would shrink to", () => {
    const p = plan({
      refiner: key("fal", "fal-ai/qwen-image/image-to-image"),
      upscaler: key("fal", "fal-ai/esrgan"),
      denoise: 0.3,
    });
    expect(p.steps[0]?.input).toMatchObject({ image_url: "{{asset:a1}}", scale: 1.5 });
    expect(p.steps[1]?.input).toMatchObject({ image_url: "{{step:1}}", strength: 0.3 });
    expect(p.steps[1]?.input).not.toHaveProperty("image_size");
    // ESRGAN is billed by GPU time: the total is unknown.
    expect(p.total).toBeNull();
  });

  it("picks the 2k tier of SpicyAPI's Krea 2 edit and skips the upscale when told", () => {
    const p = plan({ refiner: offerKey(spicy), upscaler: "none" });
    expect(p.steps).toHaveLength(1);
    expect(p.steps[0]?.input).toMatchObject({
      image_url: "{{asset:a1}}",
      resolution: "2k",
      strength: 0.12,
    });
  });

  it("lets Clarity upscale and refine in one call", () => {
    const p = plan({ refiner: key("fal", "fal-ai/clarity-upscaler") });
    expect(p.steps).toHaveLength(1);
    expect(p.steps[0]?.input).toMatchObject({ creativity: 0.2, upscale_factor: 1.5 });
  });

  it("upscales only, free, without any refiner", () => {
    expect(plan({ refiner: "" }).steps).toEqual([
      {
        label: "Local upscale",
        kind: "edit",
        op: "local_upscale",
        input: { asset_id: "a1", height: 2304 },
        estimatedCostUsd: 0,
      },
    ]);
    expect(hiresSteps(src, settings({ upscaler: "none" }), catalog, "x")).toEqual({
      error: "nothing",
    });
  });

  it("reuses the source's LoRAs", () => {
    const own = { ...src, loras: [{ id: "l1", name: "Face", scale: 0.8 }] };
    const g = plan({ refiner: key("comfyui-local", "krea2-hires") }, own).steps[0]?.input as Graph;
    const lora = Object.values(g).find((n) => n.class_type === "LoraLoaderModelOnly");
    expect(lora?.inputs).toMatchObject({ lora_name: "{{lora:l1}}", strength_model: 0.8 });
  });
});

describe("hires choices and prompt", () => {
  it("lists local templates first and keeps smaller refiners last, with their max height", () => {
    const list = refiners(catalog, 1728, 2304);
    expect(list[0]?.local).toBe(true);
    expect(list.find((r) => r.model === spicy)?.fit).toBe("fits");
    const big = refiners(catalog, 3072, 4096);
    expect(big.find((r) => r.model === spicy)).toMatchObject({ fit: "small", max: 2416 });
    expect(big.at(-1)?.fit).toBe("small");
    expect(defaultRefiner(catalog, null, "z-image", 1728, 2304)).toBe(
      key("comfyui-local", "z-image-turbo-hires"),
    );
    expect(defaultRefiner(catalog, offerKey(spicy), "z-image", 1728, 2304)).toBe(offerKey(spicy));
  });

  it("defaults denoise per family", () => {
    const by = (id: string) => catalog.find((m) => m.model === id);
    expect(familyDenoise(by("krea2-hires"))).toBe(0.12);
    expect(familyDenoise(by("sdxl-hires"))).toBe(0.3);
    expect(familyDenoise(spicy)).toBe(0.12);
    expect(familyDenoise(by("fal-ai/flux-krea-lora/image-to-image"))).toBe(0.25);
    expect(familyDenoise(by("fal-ai/fast-sdxl/image-to-image"))).toBe(0.3);
  });

  it("prompts with the user's text, the source's, or a description plus the neutral prompt", () => {
    const s = settings({});
    expect(hiresPrompt(s, src)).toBe(NEUTRAL_PROMPT);
    expect(hiresPrompt(s, src, "A red fox in snow.")).toBe(`A red fox in snow, ${NEUTRAL_PROMPT}`);
    expect(hiresPrompt(s, { ...src, prompt: "fox" })).toBe("fox");
    expect(hiresPrompt(settings({ prompt: "crisp" }), { ...src, prompt: "fox" })).toBe("crisp");
    expect(hiresPrompt(s, { ...src, prompt: "x".repeat(700) })).toHaveLength(601);
    expect(readSettings('{"height":1728}')).toMatchObject({ height: 1728, upscaler: "local" });
    expect(readSettings("broken")).toEqual(DEFAULT_HIRES);
  });

  it("adds the family's hires pass to a ComfyUI t2i job in the same graph", () => {
    const t2i = local.find((m) => m.model === "z-image-turbo-t2i") as CatalogModel;
    const input = { "3": { class_type: "KSampler", inputs: {} } };
    expect(
      inGraphHires(catalog, t2i, input, {}, settings({ refiner: offerKey(spicy) }), "p", []),
    ).toBeNull();
    const values = { aspect_ratio: "3:4", unet_name: "z_image_turbo_bf16.safetensors" };
    const g = buildInput(t2i, {
      prompt: "fox",
      values,
      snippets: [],
      images: [],
      videos: [],
      loras: [],
    }) as Graph;
    const out = inGraphHires(catalog, t2i, g, values, settings({}), "fox", []);
    expect(out).not.toBeNull();
    const nodes = Object.values(out ?? {});
    expect(nodes.filter((n) => n.class_type === "KSampler")).toHaveLength(2);
    expect(nodes.filter((n) => n.class_type === "UNETLoader")).toHaveLength(1);
    const scale = nodes.find((n) => n.class_type === "ImageScale");
    // 3:4 at 896×1152 → 1792×2304.
    expect(scale?.inputs).toMatchObject({ width: 1792, height: 2304 });
  });
});

describe("hires follow-up: small-max refiners, Nano Banana, generator refine", () => {
  const civitai = toCatalogModels("civitai", civEntries.entries as unknown as CatalogEntry[], []);
  const kie = toCatalogModels("kie", kieEntries.entries as unknown as CatalogEntry[], []);
  const nb3 = toCatalogModel("spicyapi", spicyNb3.entry as CatalogEntry) as CatalogModel;
  const all = [...catalog, ...civitai, ...kie, nb3];
  const run = (s: Partial<HiresSettings>, from: HiresSource = src) => {
    const p = hiresSteps(from, settings(s), all, "fox");
    if ("error" in p) throw new Error(p.error);
    return p;
  };

  it("clamps the target to a refiner's max and says so (Civitai SDXL, 2048 a side)", () => {
    const p = run({ refiner: key("civitai", "sdxl-variant") });
    expect(p.steps[0]?.input).toEqual({ asset_id: "a1", height: 2048 });
    expect(p.steps[1]?.input).toMatchObject({
      image: "{{step:1}}",
      strength: 0.3,
      width: 1536,
      height: 2048,
    });
  });

  it("asks Nano Banana 3 upscale for the tier that reaches the target", () => {
    const p = run({ refiner: "", upscaler: offerKey(nb3) });
    expect(p.steps[0]?.input).toMatchObject({ image_url: "{{asset:a1}}", resolution: "2k" });
    expect(
      run({ refiner: "", upscaler: offerKey(nb3), height: 4096 }).steps[0]?.input,
    ).toMatchObject({ resolution: "4k" });
    const k = kie.find((m) => m.model === "nano-banana-3-upscale") as CatalogModel;
    expect(run({ refiner: "", upscaler: offerKey(k) }).steps[0]?.input).toMatchObject({
      resolution: "2K",
    });
  });

  it("refines with the generator: an edit with the fixed instruction at the largest tier", () => {
    const nb2 = kie.find((m) => m.model === "nano-banana-2") as CatalogModel;
    const own = { ...src, generator: offerKey(nb2) };
    const p = run({ refiner: GENERATOR, loras: [{ id: "l", name: "L", scale: 1 }] }, own);
    expect(p.steps).toHaveLength(1);
    expect(p.steps[0]).toMatchObject({ provider: "kie", model: "nano-banana-2" });
    expect(p.steps[0]?.input).toMatchObject({
      prompt: GENERATOR_PROMPT,
      resolution: "4K",
      image_input: ["{{asset:a1}}"],
    });
    expect(JSON.stringify(p.steps[0]?.input)).not.toContain("lora");
    expect(run({ refiner: GENERATOR, genPrompt: "more pores" }, own).steps[0]?.input).toMatchObject(
      {
        prompt: "more pores",
      },
    );
    // An imported picture (no generator) or a model that cannot edit: the automatic choice instead.
    expect(resolved(settings({ refiner: GENERATOR }), all, src).refiner).not.toBe(GENERATOR);
    expect(hiresSteps(src, settings({ refiner: GENERATOR }), all, "x")).toEqual({
      error: "generator",
    });
  });
});
