import type { TrainerSpec } from "../core";
import { ADULT_PROMPT } from "./characters";

/**
 * Variations for a character LoRA dataset (Fabian's wish: more poses, outfits, light and expressions
 * from the character set). Every prompt keeps the character adult and fully clothed.
 */
export const VARIATIONS = {
  pose: [
    "standing, full body, arms relaxed",
    "sitting on a wooden chair, half body",
    "walking towards the camera, full body",
    "leaning against a wall, three-quarter view",
    "looking over the shoulder, back three-quarter view",
    "close-up portrait, head and shoulders",
  ],
  outfit: [
    "wearing a casual outfit: jeans and a plain t-shirt",
    "wearing a long wool coat and a scarf",
    "wearing business attire: blazer and trousers",
    "wearing a knitted sweater",
    "wearing sportswear: hoodie and track pants",
  ],
  lighting: [
    "soft daylight from a window",
    "golden hour sunlight outdoors",
    "neutral studio lighting on a grey backdrop",
    "evening city lights, soft bokeh",
    "overcast outdoor light in a park",
  ],
  expression: [
    "neutral expression",
    "warm smile",
    "laughing",
    "thoughtful, looking away",
    "confident, looking into the camera",
  ],
} as const;

export type VariationGroup = keyof typeof VARIATIONS;
export const GROUPS = Object.keys(VARIATIONS) as VariationGroup[];

/**
 * `n` edit prompts for the dataset: the picked groups vary round-robin (each image differs in every
 * picked aspect), the rest stays neutral. Identity comes from the reference images.
 */
export function datasetPrompts(description: string, groups: VariationGroup[], n: number): string[] {
  const who = description.trim().replace(/\.$/, "");
  const neutral: Record<VariationGroup, string> = {
    pose: "standing, half body",
    outfit: "wearing simple everyday clothes",
    lighting: "soft even lighting",
    expression: "neutral expression",
  };
  return Array.from({ length: n }, (_, i) => {
    const pick = (g: VariationGroup) =>
      groups.includes(g)
        ? VARIATIONS[g][(i * (GROUPS.indexOf(g) + 1)) % VARIATIONS[g].length]
        : neutral[g];
    return [
      `Photo of the same person as in the reference images (identical face, hair, skin tone and build): ${who}.`,
      `${pick("pose")}, ${pick("outfit")}, ${pick("expression")}, ${pick("lighting")}.`,
      "Fully clothed, photorealistic, sharp focus, natural colors.",
      ADULT_PROMPT,
    ].join(" ");
  });
}

/** A rare, one-word trigger from the character's name (`Mara Lind` → `maralind_ecru`). */
export function defaultTrigger(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .toLowerCase()
    .slice(0, 16);
  return `${slug || "character"}_ecru`;
}

/** Same rule as `caption_with_trigger` in src-tauri/src/training.rs: the trigger word first, once. */
export function withTrigger(caption: string, trigger: string): string {
  const c = caption.trim();
  const t = trigger.trim();
  if (!t) return c;
  const has = c.split(/[^\p{L}\p{N}_-]+/u).some((w) => w.toLowerCase() === t.toLowerCase());
  if (has) return c;
  return c ? `${t}, ${c}` : t;
}

/** Same rule as `estimate` in src-tauri/src/training.rs (rounded to 0.0001 USD). */
export function trainingEstimate(spec: TrainerSpec, steps?: number | null): number | null {
  const p = spec.price;
  let total = p.usd;
  if (p.per === "step") {
    const s = stepsFor(spec, steps);
    if (s === null) return null;
    total = Math.max(p.usd * s, p.min_usd ?? 0);
  }
  return Math.round(total * 10_000) / 10_000;
}

/** Requested or default steps, clamped like the core does. */
export function stepsFor(spec: TrainerSpec, steps?: number | null): number | null {
  const s = spec.steps;
  const want = steps ?? s?.default;
  if (want === undefined) return null;
  return Math.min(s?.max ?? Infinity, Math.max(s?.min ?? 1, Math.round(want)));
}
