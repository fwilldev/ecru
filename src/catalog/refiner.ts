/**
 * Hires refiners: a model that can re-render an image at low denoise. Detected from the schema, never
 * from an id list: an image input plus a numeric strength-like field in [0, 1] (`strength`, `denoise`,
 * `prompt_strength`, `image_strength`, `noise_strength`, Civitai's `sourceImageDenoiseStrenght`, …).
 * Upscalers with a prompt and a creativity field (Clarity) upscale and refine in one call.
 */
import type { CatalogModel, Control } from "./types";

export interface Refiner {
  /** Input field that takes the denoise value. */
  field: string;
  min: number;
  max: number;
  /** Largest output when the schema tells: long side in px and/or megapixels. */
  maxSide: number | null;
  maxMp: number | null;
  /** Upscales and refines in one call (Clarity-style creativity), no separate upscale step. */
  oneCall: boolean;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const STRENGTH = /denois|strength|strenght/;
/** Strengths of something other than the source image (LoRAs, control images, guidance, …). */
const OTHER =
  /lora|control|ipadapter|face|enhancement|recover|style|reference|finetune|redux|mask|audio|motion|camera|guidance|blur|grain|sharp|imageprompt|edge|depth|pose/;
const CREATIVITY = /^creativity$/;

/** Megapixels of a size option: `2k` ≈ 4 MP, `1536x1024`, `1024*1024`, `2048`; null when unknown. */
export function optionMp(v: string): { side: number; mp: number } | null {
  const k = /^(\d+(?:\.\d+)?)\s*k$/i.exec(v.trim());
  if (k) {
    const side = Number(k[1]) * 1024;
    return { side, mp: (side * side) / 1e6 };
  }
  const wh = /^(\d{3,5})\s*[x*×]\s*(\d{3,5})$/i.exec(v.trim());
  if (wh) {
    const w = Number(wh[1]);
    const h = Number(wh[2]);
    return { side: Math.max(w, h), mp: (w * h) / 1e6 };
  }
  const p = /^(\d{3,4})p$/i.exec(v.trim());
  if (p) {
    const h = Number(p[1]);
    return { side: Math.round((h * 16) / 9), mp: (h * h * 16) / 9 / 1e6 };
  }
  return null;
}

/** The size control (`resolution`) and its options with their sizes. */
function sizeOptions(m: CatalogModel) {
  const c = m.controls.find(
    (x): x is Extract<Control, { kind: "resolution" }> => x.kind === "resolution",
  );
  const opts = (c?.options ?? []).flatMap((o) => {
    const s = optionMp(o);
    return s ? [{ value: o, ...s }] : [];
  });
  return { control: c, opts };
}

function strengthField(m: CatalogModel, re: RegExp): [string, number, number] | null {
  for (const [field, spec] of Object.entries(m.extra)) {
    const n = norm(field.split(".").pop() ?? field);
    if (!re.test(n) || (re === STRENGTH && OTHER.test(n))) continue;
    if (spec.type !== "number" && spec.type !== "integer") continue;
    const min = spec.minimum ?? 0;
    const max = spec.maximum ?? 1;
    if (re === STRENGTH && (min < 0 || max > 1)) continue;
    if (min < 0) continue;
    return [field, min, max];
  }
  return null;
}

export function refinerOf(m: CatalogModel): Refiner | null {
  if (m.modality !== "image" || !m.media.images?.length) return null;
  const oneCall = m.tasks.includes("upscale");
  const found = oneCall
    ? m.promptField !== null
      ? strengthField(m, CREATIVITY)
      : null
    : strengthField(m, STRENGTH);
  if (!found) return null;
  const [field, min, max] = found;
  const { opts } = sizeOptions(m);
  const side = (k: string) =>
    Object.entries(m.extra).find(([f]) => norm(f) === k)?.[1].maximum ?? null;
  const w = side("width");
  const h = side("height");
  // Per-side limits only come from width/height maxima; tiers (`2k`) and megapixel choices are areas.
  const maxSide = w !== null || h !== null ? Math.max(w ?? 0, h ?? 0) : null;
  const megapixels = Object.entries(m.extra)
    .filter(([f]) => /megapixel/.test(norm(f)))
    .flatMap(([, spec]) => (spec.enum ?? []).map(Number).filter((x) => x > 0));
  const areas = [
    ...opts.map((o) => o.mp),
    ...megapixels.map((x) => x * 1.048576),
    ...(w && h ? [(w * h) / 1e6] : []),
  ];
  const maxMp = areas.length ? Math.max(...areas) : null;
  return { field, min, max, maxSide, maxMp, oneCall };
}

export type Fit = "fits" | "unknown" | "small";

/** Whether the refiner's output reaches `w`×`h` (areas with 5 % slack, sides exactly). */
export function refinerFits(r: Refiner, w: number, h: number): Fit {
  if (r.maxMp === null && r.maxSide === null) return "unknown";
  const area = r.maxMp === null || (w * h) / 1e6 <= r.maxMp * 1.05;
  const side = r.maxSide === null || Math.max(w, h) <= r.maxSide;
  return area && side ? "fits" : "small";
}

/** The largest height (16 px grid) whose `w`×`h`-shaped output the refiner can make. */
export function maxHeight(r: Refiner, w: number, h: number): number {
  const scales = [
    r.maxSide !== null ? r.maxSide / Math.max(w, h) : Infinity,
    r.maxMp !== null ? Math.sqrt((r.maxMp * 1.05 * 1e6) / (w * h)) : Infinity,
  ];
  return Math.max(16, Math.floor((h * Math.min(1, ...scales)) / 16) * 16);
}

/** Denoise (0…1) as the refiner's field value: scaled to its range, kept inside it. */
export const denoiseValue = (r: Refiner, denoise: number) =>
  Math.round(Math.min(r.max, Math.max(r.min, denoise * r.max)) * 1000) / 1000;

/** The smallest size option that reaches `w`×`h`, else the largest; null without a size control. */
export function sizeFor(m: CatalogModel, w: number, h: number): [string, string] | null {
  const { control, opts } = sizeOptions(m);
  if (!control || !opts.length) return null;
  const want = (w * h) / 1e6;
  const sorted = [...opts].sort((a, b) => a.mp - b.mp);
  const pick = sorted.find((o) => o.mp * 1.05 >= want) ?? sorted[sorted.length - 1];
  return pick ? [control.field, pick.value] : null;
}

/**
 * Whether a model does `task`. `hires`: ComfyUI hires templates, every cloud refiner, and image edit
 * models (an edit refine with the generator, no strength).
 */
export const doesTask = (m: CatalogModel, task: string) =>
  task === "hires"
    ? m.tasks.includes("hires") ||
      (!m.workflow && m.modality === "image" && (!!refinerOf(m) || m.tasks.includes("edit")))
    : m.tasks.includes(task as CatalogModel["tasks"][number]);
