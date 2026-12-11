import { describe, expect, it } from "vitest";
import raw from "../../providers/spicyapi/fixtures/raw/dataset-catalog.json";
import pinned from "../../providers/spicyapi/fixtures/raw/dataset-run-inputs.json";
import refOverride from "../../providers/spicyapi/overrides/gpt-image-2-edit-references.yaml?raw";
import { toCatalogModels, type CatalogEntry } from "../catalog/schema";
import type { TrainerSpec } from "../core";
import { ADULT_PROMPT, characterModels } from "./characters";
import {
  SHOT_GROUPS,
  assignSlots,
  datasetModel,
  defaultCap,
  defaultTrigger,
  podEstimate,
  shotCaption,
  shotList,
  shotPrompt,
  sortOffers,
  stepsFor,
  trainingEstimate,
  viewCaption,
  withTrigger,
  type Shot,
} from "./dataset";
import { stepEstimate, stepInput, type Step } from "./studio";
import { DESCRIPTION } from "./studio.test";

describe("shot list", () => {
  it("has 8 face, 6 upper and 6 full-body shots at 20 and scales 12–40", () => {
    const by = (n: number) => {
      const l = shotList(n);
      return [l.length, ...SHOT_GROUPS.map((g) => l.filter((s) => s.group === g).length)];
    };
    expect(by(20)).toEqual([20, 8, 6, 6]);
    expect(by(12)).toEqual([12, 5, 4, 3]);
    expect(by(40)).toEqual([40, 16, 12, 12]);
    expect(by(5)).toEqual(by(12));
    expect(by(99)).toEqual(by(40));
    for (const n of [12, 20, 40]) {
      const l = shotList(n);
      expect(new Set(l.map((s) => s.id)).size).toBe(n);
      const prompts = l.map((s) => shotPrompt(s, "x"));
      expect(new Set(prompts).size).toBe(n);
    }
  });

  it("prompts keep the character adult and clothed; captions name only what changes", () => {
    const face = shotList(20)[0] as Shot;
    const p = shotPrompt(face, "a woman in her thirties with short red hair.");
    expect(p).toContain(ADULT_PROMPT);
    expect(p).toContain("Fully clothed");
    expect(p).toContain("a woman in her thirties with short red hair.");
    for (const s of shotList(40)) {
      for (const style of ["natural", "tags"] as const) {
        const c = shotCaption(s, style).toLowerCase();
        for (const identity of ["hair", "eyes", "skin", "freckles", "face shape"])
          expect(c).not.toMatch(new RegExp(`\\b${identity}\\b`));
      }
    }
    const tags = shotCaption(face, "tags");
    expect(tags).toMatch(/^portrait, close-up/);
    expect(tags).not.toMatch(/\.$/);
    const natural = shotCaption(face, "natural");
    expect(natural).toMatch(/^A close-up portrait, .*\.$/);
    expect(viewCaption(face, "tags")).toContain("simple background");
  });

  it("puts the character's own views into their slots first", () => {
    const shots = shotList(20);
    const got = assignSlots(shots, [
      { view: "face", assetId: "f" },
      { view: "body", assetId: "b" },
      { view: "profile", assetId: "p" },
      { view: "side", assetId: "s" },
      { view: "outfit:Coat:front", assetId: "o1" },
      { view: "outfit:Coat:back", assetId: "o2" },
      { view: "unknown", assetId: "u" },
    ]);
    expect(got).toEqual({
      "face:frontNeutral": "f",
      "full:fullFront": "b",
      "face:profileLeft": "p",
      "full:fullSide": "s",
      "upper:upper1": "o1",
      "full:fullBack": "o2",
    });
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

  it("four shots from the face, adult and clothed, as the wizard sends them", () => {
    const m = datasetModel(characterModels(models));
    if (!m) throw new Error("no model");
    const steps: Step[] = shotList(20)
      .slice(8, 12)
      .map((s) => shotPrompt(s, DESCRIPTION))
      .map((prompt) => ({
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
    // Same request shape as the paid run of the earlier wizard (real_dataset_run_spicyapi in
    // src-tauri/src/e2e.rs); only the prompt text follows the shot list now.
    expect(inputs.map((i) => Object.keys(i).sort())).toEqual(
      pinned.map((i: object) => Object.keys(i).sort()),
    );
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
