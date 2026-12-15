import { describe, expect, it } from "vitest";
import raw from "../../providers/spicyapi/fixtures/raw/dataset-catalog.json";
import pinned from "../../providers/spicyapi/fixtures/raw/dataset-run-inputs.json";
import refOverride from "../../providers/spicyapi/overrides/gpt-image-2-edit-references.yaml?raw";
import { toCatalogModels, type CatalogEntry } from "../catalog/schema";
import type { TrainerSpec } from "../core";
import { ADULT_PROMPT, characterModels } from "./characters";
import en from "../i18n/en.json";
import {
  DEFAULT_SHOTS,
  MAX_SHOTS,
  MIN_SHOTS,
  NSFW_SHOTS,
  SHOT_GROUPS,
  assignSlots,
  datasetModel,
  defaultCap,
  defaultTrigger,
  migrateItems,
  podEstimate,
  shotCaption,
  shotCounts,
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
  const by = (l: Shot[]) => [
    l.length,
    ...SHOT_GROUPS.map((g) => l.filter((s) => s.group === g).length),
  ];
  const identity = [
    "hair",
    "eyes",
    "skin",
    "freckles",
    "face shape",
    "body shape",
    "skinny",
    "curvy",
  ];

  it("takes at most 12 portraits and splits the rest between upper and full body", () => {
    expect(by(shotList(12))).toEqual([12, 4, 4, 4]);
    expect(by(shotList(20))).toEqual([20, 5, 7, 8]);
    expect(by(shotList(50))).toEqual([50, 12, 19, 19]);
    expect(by(shotList(100))).toEqual([100, 12, 44, 44]);
    expect(by(shotList(5))).toEqual(by(shotList(12)));
    expect(by(shotList(150))).toEqual(by(shotList(100)));
    expect(shotList()).toHaveLength(DEFAULT_SHOTS);
    for (let n = MIN_SHOTS; n <= MAX_SHOTS; n++) {
      const c = shotCounts(n);
      expect(c.face).toBeLessThanOrEqual(12);
      expect(c.face + c.upper + c.full).toBe(n);
      expect(c.full - c.upper).toBeGreaterThanOrEqual(0);
      expect(c.full - c.upper).toBeLessThanOrEqual(1);
    }
  });

  it("has 100 fixed entries with unique ids and prompts; any prefix starts with the essential angles", () => {
    const all = shotList(100, true);
    expect(all).toHaveLength(104);
    expect(new Set(all.map((s) => s.id)).size).toBe(104);
    expect(new Set(all.map((s) => shotPrompt(s, "x"))).size).toBe(104);
    expect(new Set(all.map((s) => shotCaption(s, "tags"))).size).toBe(104);
    expect(shotList(12).map((s) => s.id)).toEqual(
      expect.arrayContaining([
        "face:frontNeutral",
        "face:threeQuarterLeft",
        "face:threeQuarterRight",
        "face:profileLeft",
        "full:fullFront",
        "full:fullThreeQuarter",
        "full:fullSide",
        "full:fullBack",
      ]),
    );
    // Many scenarios, not just a handful recombined.
    expect(new Set(all.map((s) => s.scene)).size).toBeGreaterThanOrEqual(20);
    expect(new Set(all.map((s) => s.outfit.prompt)).size).toBeGreaterThanOrEqual(25);
    for (const s of all) expect(Object.keys(en.loraWizard.shot)).toContain(s.key);
  });

  it("NSFW adds exactly 4 nude shots on top: 3 in the studio, 1 sitting", () => {
    for (const n of [12, 50, 100]) {
      const extra = shotList(n, true).slice(n);
      expect(shotList(n, true)).toHaveLength(n + 4);
      expect(shotList(n, true).slice(0, n)).toEqual(shotList(n));
      expect(extra.every((s) => s.nude)).toBe(true);
    }
    expect(NSFW_SHOTS.filter((s) => s.scene === "studio")).toHaveLength(3);
    const rest = NSFW_SHOTS.filter((s) => s.scene !== "studio");
    expect(rest).toHaveLength(1);
    expect(rest[0]?.pose.prompt).toMatch(/sitting/);
    expect(shotList(100).some((s) => s.nude)).toBe(false);
  });

  it("prompts keep the character adult; clothed ones never say nude, nude ones never say clothed", () => {
    const face = shotList(20)[0] as Shot;
    const p = shotPrompt(face, "a woman in her thirties with short red hair.");
    expect(p).toContain(ADULT_PROMPT);
    expect(p).toContain("Fully clothed");
    expect(p).toContain("a woman in her thirties with short red hair.");
    for (const s of shotList(100)) {
      expect(shotPrompt(s, "x")).toContain("Fully clothed");
      expect(shotPrompt(s, "x").toLowerCase()).not.toMatch(/\bnude|naked\b/);
    }
    for (const s of NSFW_SHOTS) {
      const q = shotPrompt(s, "x");
      expect(q).toContain(ADULT_PROMPT);
      expect(q).toMatch(/nude/);
      expect(q).not.toMatch(/clothed|wearing/i);
      expect(shotCaption(s, "tags")).toContain("nude, completely nude");
      expect(shotCaption(s, "natural")).toMatch(/\bnude\b/);
    }
  });

  it("captions name only what changes (also the nude ones)", () => {
    for (const s of shotList(100, true)) {
      for (const style of ["natural", "tags"] as const) {
        const c = shotCaption(s, style).toLowerCase();
        for (const w of identity) expect(c).not.toMatch(new RegExp(`\\b${w}\\b`));
      }
    }
    const face = shotList(20)[0] as Shot;
    const tags = shotCaption(face, "tags");
    expect(tags).toMatch(/^portrait, close-up/);
    expect(tags).not.toMatch(/\.$/);
    expect(shotCaption(face, "natural")).toMatch(/^A close-up portrait, .*\.$/);
    expect(viewCaption(face, "tags")).toContain("simple background");
  });

  it("moves images of an older draft's vanished slots into free slots of the same group", () => {
    const shots = shotList(20);
    const own = { assetId: "o", generated: false, own: true, caption: "at the cafe" };
    const made = { assetId: "m", generated: true, caption: "" };
    const got = migrateItems(
      {
        "face:frontNeutral": made,
        "face:frontNeutral#2": own,
        "upper:upper1#3": made,
        "full:fullFront#2": null,
        "full:gone": { ...own, assetId: "g" },
      },
      shots,
      { "face:threeQuarterLeft": "view" },
    );
    expect(got).toEqual({
      "face:frontNeutral": made,
      // threeQuarterLeft is taken by a character view, so the next free portrait slot.
      "face:threeQuarterRight": own,
      "upper:upper1": made,
      "full:fullFront": { ...own, assetId: "g" },
    });
    // No free slot at all: the item stays under its old id (kept, not lost).
    const full = Object.fromEntries(shotList(12).map((s) => [s.id, made]));
    expect(migrateItems({ ...full, "face:x#2": own }, shotList(12))["face:x#2"]).toEqual(own);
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
