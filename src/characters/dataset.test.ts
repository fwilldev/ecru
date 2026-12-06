import { describe, expect, it } from "vitest";
import raw from "../../providers/spicyapi/fixtures/raw/dataset-catalog.json";
import pinned from "../../providers/spicyapi/fixtures/raw/dataset-run-inputs.json";
import refOverride from "../../providers/spicyapi/overrides/gpt-image-2-edit-references.yaml?raw";
import { toCatalogModels, type CatalogEntry } from "../catalog/schema";
import type { TrainerSpec } from "../core";
import { ADULT_PROMPT, characterModels } from "./characters";
import {
  datasetModel,
  datasetPrompts,
  defaultCap,
  defaultTrigger,
  podEstimate,
  sortOffers,
  stepsFor,
  trainingEstimate,
  withTrigger,
} from "./dataset";
import { stepEstimate, stepInput, type Step } from "./studio";
import { DESCRIPTION } from "./studio.test";

describe("dataset prompts", () => {
  it("vary the picked aspects and keep the character adult and clothed", () => {
    const p = datasetPrompts(
      "a woman in her thirties with short red hair.",
      ["pose", "lighting"],
      4,
    );
    expect(p).toHaveLength(4);
    expect(new Set(p).size).toBe(4);
    for (const x of p) {
      expect(x).toContain(ADULT_PROMPT);
      expect(x).toContain("Fully clothed");
      expect(x).toContain("a woman in her thirties with short red hair.");
      expect(x).toContain("simple everyday clothes");
    }
    expect(p[0]).toContain("Standing, full body");
    expect(p[1]).toContain("Sitting on a wooden chair");
  });
});

describe("trigger word", () => {
  it("is one rare word from the name", () => {
    expect(defaultTrigger("Mara Lind")).toBe("maralind_ecru");
    expect(defaultTrigger("Zoë-Ann 2")).toBe("zoeann2_ecru");
    expect(defaultTrigger("!!")).toBe("character_ecru");
  });

  it("goes in front of each caption once (same as the core)", () => {
    expect(withTrigger("a woman in a red coat", "mara_tw")).toBe("mara_tw, a woman in a red coat");
    expect(withTrigger("mara_tw, a woman", "mara_tw")).toBe("mara_tw, a woman");
    expect(withTrigger("photo of MARA_TW smiling", "mara_tw")).toBe("photo of MARA_TW smiling");
    expect(withTrigger("  ", "mara_tw")).toBe("mara_tw");
    expect(withTrigger("x", " ")).toBe("x");
  });
});

describe("training price", () => {
  const perStep: TrainerSpec = {
    id: "fal-ai/z-image-trainer",
    name: "Z-Image",
    base_family: "z-image",
    min_images: 4,
    steps: { default: 1000, min: 100, max: 10000 },
    price: { usd: 0.00226, per: "step", min_usd: 0.226 },
  };
  it("matches the core's estimate (per run, per step, minimum, clamped steps)", () => {
    expect(trainingEstimate({ ...perStep, price: { usd: 2, per: "run" } }, 5000)).toBe(2);
    expect(trainingEstimate(perStep)).toBe(2.26);
    expect(trainingEstimate(perStep, 10)).toBe(0.226);
    expect(stepsFor(perStep, 50_000)).toBe(10_000);
    expect(trainingEstimate({ ...perStep, steps: undefined })).toBeNull();
  });
});

describe("dataset builder run (pinned for real_dataset_run_spicyapi in src-tauri/src/e2e.rs)", () => {
  const entries: CatalogEntry[] = raw.data.items.map((m) => ({
    id: m.model,
    name: m.displayName,
    family: m.family,
    modality: m.modality,
    tasks: m.tasks,
    schema: m.inputSchema as unknown as CatalogEntry["schema"],
    pricing: m.pricing as CatalogEntry["pricing"],
    quantityField: m.quantityField,
  }));
  const each = Number(refOverride.match(/each:\s*([\d.]+)/)?.[1]);
  const models = toCatalogModels(
    "spicyapi",
    entries,
    [
      {
        match: ["openai/gpt-image-2/edit", "openai/gpt-image-2.5-*/edit"],
        reference_price: { each },
      },
    ],
    "permissive",
  );

  it("picks the cheapest suitable model once reference charges count", () => {
    const m = datasetModel(characterModels(models));
    expect(m?.model).toBe("meta/muse-image-1.0/edit");
    // By price hint alone GPT Image 2.5 Flare would look cheapest (0.0018 without references).
    expect(characterModels(models)[0]?.model.model).toBe("openai/gpt-image-2.5-flare/edit");
  });

  it("four images from the face, adult and clothed, as the wizard sends them", () => {
    const m = datasetModel(characterModels(models));
    if (!m) throw new Error("no model");
    const steps: Step[] = datasetPrompts(
      DESCRIPTION,
      ["pose", "outfit", "lighting", "expression"],
      4,
    ).map((prompt) => ({
      view: "body",
      model: m,
      prompt,
      refs: ["FACE_ASSET"],
      count: 1,
      draft: true,
    }));
    const inputs = steps.map(stepInput);
    for (const i of inputs) {
      expect(i.image_urls).toEqual(["{{asset:FACE_ASSET}}"]);
      expect(String(i.prompt)).toContain(ADULT_PROMPT);
    }
    expect(steps.reduce((s, x) => s + (stepEstimate(x)?.totalUsd ?? 0), 0)).toBeCloseTo(0.034, 6);
    // Exactly what the paid run sent (src-tauri/src/e2e.rs real_dataset_run_spicyapi).
    expect(inputs).toEqual(pinned);
  });
});

describe("rented-GPU estimates (same numbers as src-tauri trainer_pod.rs)", () => {
  const spec = {
    id: "runpod/sdxl",
    name: "SDXL LoRA (RunPod)",
    base_family: "sdxl",
    min_images: 4,
    steps: { default: 2000, min: 250, max: 8000 },
    pod: { min_vram_gb: 24, default_gpu: "x", seconds_per_step: 0.7, overhead_min: 15 },
  };
  const gpu = (speed: number, community: number) => ({
    id: "g",
    name: "G",
    vramGb: 24,
    usdPerHr: { COMMUNITY: community },
    speed,
    live: false,
    availability: null,
  });
  it("scale steps by GPU speed, add the overhead, price per hour", () => {
    expect(podEstimate(spec, gpu(1, 0.34), "COMMUNITY", 2000)).toEqual({ secs: 2300, usd: 0.2172 });
    expect(podEstimate(spec, gpu(0.55, 0.16), "COMMUNITY", null)).toEqual({
      secs: 3445,
      usd: 0.1531,
    });
    expect(podEstimate(spec, gpu(1, 0.34), "SECURE", 2000)).toBeNull();
    expect(trainingEstimate(spec)).toBeNull();
  });
  it("GPU list: sold out last, then cheapest in the chosen cloud, unpriced after priced", () => {
    const g = (id: string, c: number | undefined, availability: "NONE" | "LOW" | null) => ({
      ...gpu(1, 0),
      id,
      usdPerHr: c === undefined ? {} : { COMMUNITY: c },
      availability,
    });
    const order = sortOffers(
      [
        g("gone", 0.1, "NONE"),
        g("dear", 0.9, "LOW"),
        g("none", undefined, null),
        g("cheap", 0.2, null),
      ],
      "COMMUNITY",
    ).map((x) => x.id);
    expect(order).toEqual(["cheap", "dear", "none", "gone"]);
  });
  it("default cost limit: twice the estimate or estimate + 1, in 0.50 steps", () => {
    expect(defaultCap(0.2172)).toBe(1.5);
    expect(defaultCap(1.4833)).toBe(3);
    expect(defaultCap(4.1)).toBe(8.5);
  });
});
