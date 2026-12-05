import { describe, expect, it } from "vitest";
import type { TrainerSpec } from "../core";
import { ADULT_PROMPT } from "./characters";
import { datasetPrompts, defaultTrigger, stepsFor, trainingEstimate, withTrigger } from "./dataset";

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
    expect(p[0]).toContain("standing, full body");
    expect(p[1]).toContain("sitting on a wooden chair");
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
