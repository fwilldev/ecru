/**
 * The edit recipe: every global adjustment plus crop/rotate/flip in one serialisable object. The
 * shader reads it as is, the saved asset keeps it as JSON (app.db setting `editor.recipe.<asset id>`).
 */

export type AdjustGroup = "light" | "color" | "detail" | "effects";

export interface AdjustDef {
  key: AdjustKey;
  group: AdjustGroup;
  min: number;
  max: number;
  step: number;
  default: number;
}

export const ADJUST_KEYS = [
  "exposure",
  "brightness",
  "contrast",
  "highlights",
  "shadows",
  "whites",
  "blacks",
  "temperature",
  "tint",
  "saturation",
  "vibrance",
  "sharpness",
  "vignette",
  "vignetteMidpoint",
  "vignetteFeather",
  "grain",
  "grainSize",
] as const;

export type AdjustKey = (typeof ADJUST_KEYS)[number];
export type Adjust = Record<AdjustKey, number>;

const centred = (key: AdjustKey, group: AdjustGroup): AdjustDef => ({
  key,
  group,
  min: -100,
  max: 100,
  step: 1,
  default: 0,
});

/** Exposure is in EV stops; everything else in slider units the shader maps to its own range. */
export const ADJUST: AdjustDef[] = [
  { key: "exposure", group: "light", min: -3, max: 3, step: 0.05, default: 0 },
  centred("brightness", "light"),
  centred("contrast", "light"),
  centred("highlights", "light"),
  centred("shadows", "light"),
  centred("whites", "light"),
  centred("blacks", "light"),
  centred("temperature", "color"),
  centred("tint", "color"),
  centred("saturation", "color"),
  centred("vibrance", "color"),
  { key: "sharpness", group: "detail", min: 0, max: 100, step: 1, default: 0 },
  centred("vignette", "effects"),
  { key: "vignetteMidpoint", group: "effects", min: 0, max: 100, step: 1, default: 50 },
  { key: "vignetteFeather", group: "effects", min: 0, max: 100, step: 1, default: 50 },
  { key: "grain", group: "effects", min: 0, max: 100, step: 1, default: 0 },
  { key: "grainSize", group: "effects", min: 0, max: 100, step: 1, default: 25 },
];

export const ADJUST_DEF = Object.fromEntries(ADJUST.map((d) => [d.key, d])) as Record<
  AdjustKey,
  AdjustDef
>;

export const ASPECTS = ["free", "original", "1:1", "4:5", "3:2", "16:9", "9:16"] as const;
export type AspectId = (typeof ASPECTS)[number];

export interface Crop {
  /** Normalised to the straightened, rotated frame (0…1). */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Geometry {
  rotate: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
  /** Fine rotation in degrees, −45…45; the frame zooms in so no empty corners show. */
  straighten: number;
  crop: Crop;
  aspect: AspectId;
}

export interface Recipe {
  v: 1;
  adjust: Adjust;
  geometry: Geometry;
  /** Grain pattern seed: the same seed renders the same grain in preview and export. */
  seed: number;
}

export const FULL_CROP: Crop = { x: 0, y: 0, w: 1, h: 1 };

export const defaultAdjust = (): Adjust =>
  Object.fromEntries(ADJUST.map((d) => [d.key, d.default])) as Adjust;

export const defaultGeometry = (): Geometry => ({
  rotate: 0,
  flipH: false,
  flipV: false,
  straighten: 0,
  crop: { ...FULL_CROP },
  aspect: "free",
});

export const defaultRecipe = (): Recipe => ({
  v: 1,
  adjust: defaultAdjust(),
  geometry: defaultGeometry(),
  seed: 1,
});

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const num = (v: unknown, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;

export const clampAdjust = (key: AdjustKey, v: number) => {
  const d = ADJUST_DEF[key];
  return clamp(v, d.min, d.max);
};

/** Reads a stored or hand-written recipe: unknown keys are dropped, missing ones get defaults, values are clamped. */
export function parseRecipe(json: string): Recipe | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<Record<keyof Recipe, unknown>>;
  const adjustIn = (r.adjust ?? {}) as Record<string, unknown>;
  const adjust = defaultAdjust();
  for (const d of ADJUST) adjust[d.key] = clampAdjust(d.key, num(adjustIn[d.key], d.default));
  const g = (r.geometry ?? {}) as Record<string, unknown>;
  const c = (g.crop ?? {}) as Record<string, unknown>;
  const x = clamp(num(c.x, 0), 0, 1);
  const y = clamp(num(c.y, 0), 0, 1);
  const rotate = [0, 90, 180, 270].includes(g.rotate as number)
    ? (g.rotate as Geometry["rotate"])
    : 0;
  return {
    v: 1,
    adjust,
    geometry: {
      rotate,
      flipH: g.flipH === true,
      flipV: g.flipV === true,
      straighten: clamp(num(g.straighten, 0), -45, 45),
      crop: {
        x,
        y,
        w: clamp(num(c.w, 1), 0.01, 1 - x),
        h: clamp(num(c.h, 1), 0.01, 1 - y),
      },
      aspect: (ASPECTS as readonly unknown[]).includes(g.aspect) ? (g.aspect as AspectId) : "free",
    },
    seed: Math.trunc(num(r.seed, 1)),
  };
}

export const serializeRecipe = (r: Recipe) => JSON.stringify(r);

export const isDefaultAdjust = (a: Adjust) => ADJUST.every((d) => a[d.key] === d.default);

export const isDefaultRecipe = (r: Recipe) =>
  serializeRecipe({ ...r, seed: 1 }) === serializeRecipe(defaultRecipe());
