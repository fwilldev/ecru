/**
 * Adjustment layers (one adjustment each, like Photoshop's) and layer filters. Parameters are plain
 * JSON in the document; the compositor turns them into uniforms and lookup textures. The maths that
 * can live outside the shader (curve splines, levels, posterize) is here and unit tested.
 */
import { ADJUST, clampAdjust, defaultAdjust, type Adjust } from "./recipe";
import { parsePixelRef, type PixelRef } from "./document";

export type CurvePoint = [number, number];

export const ADJUSTMENT_TYPES = [
  "basic",
  "curves",
  "levels",
  "hsl",
  "color_balance",
  "bw",
  "lut",
  "invert",
  "posterize",
  "threshold",
] as const;
export type AdjustmentType = (typeof ADJUSTMENT_TYPES)[number];

/** Eight hue ranges, centred every 45° from red, as in Lightroom's HSL panel. */
export const HSL_RANGES = [
  "reds",
  "oranges",
  "yellows",
  "greens",
  "aquas",
  "blues",
  "purples",
  "magentas",
] as const;
export type HslRange = (typeof HSL_RANGES)[number];
/** Hue centre of each range in degrees (not evenly spaced: oranges and yellows sit close). */
export const HSL_CENTRES: Record<HslRange, number> = {
  reds: 0,
  oranges: 30,
  yellows: 60,
  greens: 120,
  aquas: 180,
  blues: 225,
  purples: 270,
  magentas: 315,
};

export const BW_CHANNELS = ["reds", "yellows", "greens", "cyans", "blues", "magentas"] as const;
export type BwChannel = (typeof BW_CHANNELS)[number];

export interface Levels {
  inBlack: number;
  inWhite: number;
  gamma: number;
  outBlack: number;
  outWhite: number;
}

export type Tone3 = [number, number, number];

export type Adjustment =
  | { type: "basic"; adjust: Adjust; seed?: number }
  | { type: "curves"; rgb: CurvePoint[]; r: CurvePoint[]; g: CurvePoint[]; b: CurvePoint[] }
  | ({ type: "levels" } & Levels)
  | { type: "hsl"; ranges: Record<HslRange, { h: number; s: number; l: number }> }
  | {
      type: "color_balance";
      shadows: Tone3;
      midtones: Tone3;
      highlights: Tone3;
      preserveLuminosity: boolean;
    }
  | ({ type: "bw" } & Record<BwChannel, number>)
  | { type: "lut"; ref: PixelRef | null; name: string; intensity: number }
  | { type: "invert" }
  | { type: "posterize"; levels: number }
  | { type: "threshold"; level: number };

export const FILTER_TYPES = ["blur", "sharpen", "noise", "pixelate", "vignette", "grain"] as const;
export type FilterType = (typeof FILTER_TYPES)[number];

/** Radii and sizes are in canvas pixels, amounts 0…100. */
export type Filter = { enabled: boolean } & (
  | { type: "blur"; radius: number }
  | { type: "sharpen"; amount: number; radius: number }
  | { type: "noise"; amount: number; mono: boolean }
  | { type: "pixelate"; size: number }
  | { type: "vignette"; amount: number; midpoint: number; feather: number }
  | { type: "grain"; amount: number; size: number }
);

/** Slider ranges of every numeric filter field: [min, max, step, default]. */
export const FILTER_FIELDS: Record<FilterType, Record<string, [number, number, number, number]>> =
  {
    blur: { radius: [0, 250, 0.5, 8] },
    sharpen: { amount: [0, 300, 1, 80], radius: [0.3, 20, 0.1, 1.5] },
    noise: { amount: [0, 100, 1, 15] },
    pixelate: { size: [2, 200, 1, 12] },
    vignette: { amount: [-100, 100, 1, -40], midpoint: [0, 100, 1, 50], feather: [0, 100, 1, 50] },
    grain: { amount: [0, 100, 1, 30], size: [0, 100, 1, 25] },
  };

export const IDENTITY_CURVE: CurvePoint[] = [
  [0, 0],
  [255, 255],
];

export function defaultAdjustment(type: AdjustmentType): Adjustment {
  switch (type) {
    case "basic":
      return { type, adjust: defaultAdjust() };
    case "curves":
      return {
        type,
        rgb: IDENTITY_CURVE.map((p) => [...p] as CurvePoint),
        r: IDENTITY_CURVE.map((p) => [...p] as CurvePoint),
        g: IDENTITY_CURVE.map((p) => [...p] as CurvePoint),
        b: IDENTITY_CURVE.map((p) => [...p] as CurvePoint),
      };
    case "levels":
      return { type, inBlack: 0, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 };
    case "hsl":
      return {
        type,
        ranges: Object.fromEntries(HSL_RANGES.map((r) => [r, { h: 0, s: 0, l: 0 }])) as Record<
          HslRange,
          { h: number; s: number; l: number }
        >,
      };
    case "color_balance":
      return {
        type,
        shadows: [0, 0, 0],
        midtones: [0, 0, 0],
        highlights: [0, 0, 0],
        preserveLuminosity: true,
      };
    case "bw":
      // Photoshop's default mix.
      return { type, reds: 40, yellows: 60, greens: 40, cyans: 60, blues: 20, magentas: 80 };
    case "lut":
      return { type, ref: null, name: "", intensity: 100 };
    case "invert":
      return { type };
    case "posterize":
      return { type, levels: 4 };
    case "threshold":
      return { type, level: 128 };
  }
}

export function defaultFilter(type: FilterType): Filter {
  const fields = Object.fromEntries(
    Object.entries(FILTER_FIELDS[type]).map(([k, [, , , d]]) => [k, d]),
  );
  return { enabled: true, type, ...fields, ...(type === "noise" ? { mono: false } : {}) } as Filter;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const n = (v: unknown, d: number, lo: number, hi: number) =>
  clamp(typeof v === "number" && Number.isFinite(v) ? v : d, lo, hi);

function parseCurve(v: unknown): CurvePoint[] {
  if (!Array.isArray(v)) return IDENTITY_CURVE.map((p) => [...p] as CurvePoint);
  const pts = v
    .filter((p): p is [number, number] => Array.isArray(p) && p.length === 2)
    .map(([x, y]) => [n(x, 0, 0, 255), n(y, 0, 0, 255)] as CurvePoint)
    .sort((a, b) => a[0] - b[0])
    .filter((p, i, a) => i === 0 || p[0] > (a[i - 1]?.[0] ?? -1))
    .slice(0, 16);
  return pts.length >= 2 ? pts : IDENTITY_CURVE.map((p) => [...p] as CurvePoint);
}

const tone3 = (v: unknown): Tone3 =>
  Array.isArray(v) ? [0, 1, 2].map((i) => n(v[i], 0, -100, 100)) as Tone3 : [0, 0, 0];

export function parseAdjustment(v: unknown): Adjustment | null {
  if (!isObj(v) || !(ADJUSTMENT_TYPES as readonly unknown[]).includes(v.type)) return null;
  const type = v.type as AdjustmentType;
  const d = defaultAdjustment(type);
  switch (d.type) {
    case "basic": {
      const a = isObj(v.adjust) ? v.adjust : {};
      const adjust = defaultAdjust();
      for (const def of ADJUST)
        adjust[def.key] = clampAdjust(def.key, n(a[def.key], def.default, -1e6, 1e6));
      return typeof v.seed === "number" ? { type: "basic", adjust, seed: Math.trunc(v.seed) } : { type: "basic", adjust };
    }
    case "curves":
      return {
        type: "curves",
        rgb: parseCurve(v.rgb),
        r: parseCurve(v.r),
        g: parseCurve(v.g),
        b: parseCurve(v.b),
      };
    case "levels": {
      const inBlack = n(v.inBlack, 0, 0, 253);
      const outBlack = n(v.outBlack, 0, 0, 255);
      return {
        type: "levels",
        inBlack,
        inWhite: n(v.inWhite, 255, inBlack + 2, 255),
        gamma: n(v.gamma, 1, 0.1, 9.99),
        outBlack,
        outWhite: n(v.outWhite, 255, 0, 255),
      };
    }
    case "hsl": {
      const r = isObj(v.ranges) ? v.ranges : {};
      const ranges = { ...d.ranges };
      for (const k of HSL_RANGES) {
        const x = isObj(r[k]) ? r[k] : {};
        ranges[k] = { h: n(x.h, 0, -100, 100), s: n(x.s, 0, -100, 100), l: n(x.l, 0, -100, 100) };
      }
      return { type: "hsl", ranges };
    }
    case "color_balance":
      return {
        type: "color_balance",
        shadows: tone3(v.shadows),
        midtones: tone3(v.midtones),
        highlights: tone3(v.highlights),
        preserveLuminosity: v.preserveLuminosity !== false,
      };
    case "bw": {
      const out = { ...d };
      for (const k of BW_CHANNELS) out[k] = n(v[k], d[k], -200, 300);
      return out;
    }
    case "lut":
      return {
        type: "lut",
        ref: parsePixelRef(v.ref),
        name: typeof v.name === "string" ? v.name.slice(0, 120) : "",
        intensity: n(v.intensity, 100, 0, 100),
      };
    case "invert":
      return d;
    case "posterize":
      return { type: "posterize", levels: Math.round(n(v.levels, 4, 2, 255)) };
    case "threshold":
      return { type: "threshold", level: Math.round(n(v.level, 128, 1, 255)) };
  }
}

export function parseFilter(v: unknown): Filter | null {
  if (!isObj(v) || !(FILTER_TYPES as readonly unknown[]).includes(v.type)) return null;
  const type = v.type as FilterType;
  const out: Obj = { type, enabled: v.enabled !== false };
  for (const [k, [lo, hi, , d]] of Object.entries(FILTER_FIELDS[type])) out[k] = n(v[k], d, lo, hi);
  if (type === "noise") out.mono = v.mono === true;
  return out as Filter;
}

/** The largest pixel radius a filter reads around a pixel (export tiles overlap by this). */
export function filterReach(f: Filter): number {
  if (!f.enabled) return 0;
  if (f.type === "blur") return Math.ceil(f.radius * 3) + 1;
  if (f.type === "sharpen") return Math.ceil(f.radius * 3) + 1;
  if (f.type === "pixelate") return Math.ceil(f.size);
  return 0;
}

/* ---------- pure maths shared with the shaders ---------- */

/**
 * A monotone cubic (Fritsch–Carlson) through the points, sampled at 0…255 and clamped: the curve
 * never overshoots between points, so a few points cannot produce bands or inversions.
 */
export function curveTable(points: CurvePoint[]): Uint8Array {
  const pts = points.length >= 2 ? points : IDENTITY_CURVE;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const k = pts.length;
  const d: number[] = [];
  for (let i = 0; i < k - 1; i++)
    d.push(((ys[i + 1] ?? 0) - (ys[i] ?? 0)) / Math.max(1e-6, (xs[i + 1] ?? 0) - (xs[i] ?? 0)));
  const m: number[] = new Array<number>(k).fill(0);
  m[0] = d[0] ?? 0;
  m[k - 1] = d[k - 2] ?? 0;
  for (let i = 1; i < k - 1; i++) {
    const a = d[i - 1] ?? 0;
    const b = d[i] ?? 0;
    m[i] = a * b <= 0 ? 0 : (a + b) / 2;
  }
  for (let i = 0; i < k - 1; i++) {
    const di = d[i] ?? 0;
    if (di === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = (m[i] ?? 0) / di;
    const b = (m[i + 1] ?? 0) / di;
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * di;
      m[i + 1] = t * b * di;
    }
  }
  const out = new Uint8Array(256);
  let seg = 0;
  for (let x = 0; x < 256; x++) {
    let y: number;
    if (x <= (xs[0] ?? 0)) y = ys[0] ?? 0;
    else if (x >= (xs[k - 1] ?? 255)) y = ys[k - 1] ?? 255;
    else {
      while (seg < k - 2 && x > (xs[seg + 1] ?? 255)) seg++;
      const x0 = xs[seg] ?? 0;
      const h = (xs[seg + 1] ?? 255) - x0;
      const t = (x - x0) / h;
      const t2 = t * t;
      const t3 = t2 * t;
      y =
        (2 * t3 - 3 * t2 + 1) * (ys[seg] ?? 0) +
        (t3 - 2 * t2 + t) * h * (m[seg] ?? 0) +
        (-2 * t3 + 3 * t2) * (ys[seg + 1] ?? 0) +
        (t3 - t2) * h * (m[seg + 1] ?? 0);
    }
    out[x] = Math.round(clamp(y, 0, 255));
  }
  return out;
}

/** The curves adjustment as one 256×1 RGBA table: per channel curve after the master curve. */
export function curvesTexture(a: Extract<Adjustment, { type: "curves" }>): Uint8Array {
  const master = curveTable(a.rgb);
  const ch = [curveTable(a.r), curveTable(a.g), curveTable(a.b)];
  const out = new Uint8Array(256 * 4);
  for (let x = 0; x < 256; x++) {
    const m = master[x] ?? x;
    for (let c = 0; c < 3; c++) out[x * 4 + c] = ch[c]?.[m] ?? m;
    out[x * 4 + 3] = 255;
  }
  return out;
}

/** Levels on one 0…1 value (the shader runs the same formula). */
export function levels(v: number, l: Levels): number {
  const x = clamp((v * 255 - l.inBlack) / Math.max(1, l.inWhite - l.inBlack), 0, 1);
  const g = Math.pow(x, 1 / l.gamma);
  return (l.outBlack + g * (l.outWhite - l.outBlack)) / 255;
}

export const posterize = (v: number, n: number) =>
  Math.round(clamp(v, 0, 1) * (n - 1)) / (n - 1);

/** Weight of a hue (degrees) in an HSL range: 1 at its centre, falling to 0 at the neighbours. */
export function hslWeight(hue: number, range: HslRange): number {
  const centres = HSL_RANGES.map((r) => HSL_CENTRES[r]);
  const i = HSL_RANGES.indexOf(range);
  const c = centres[i] ?? 0;
  const prev = centres[(i + 7) % 8] ?? 0;
  const next = centres[(i + 1) % 8] ?? 0;
  const dist = (a: number, b: number) => {
    const d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  };
  const h = ((hue % 360) + 360) % 360;
  const d = dist(h, c);
  const forward = ((h - c + 360) % 360) < 180;
  const span = forward ? dist(next, c) : dist(prev, c);
  return Math.max(0, 1 - d / span);
}

/**
 * Parses an Adobe/Resolve `.cube` 3D LUT: `LUT_3D_SIZE n` and n³ RGB lines (red fastest), optional
 * `DOMAIN_MIN` / `DOMAIN_MAX`. 1D LUTs and sizes above 128 are refused.
 */
export function parseCube(text: string): { size: number; data: Float32Array; title: string } {
  let size = 0;
  let title = "";
  let min = [0, 0, 0];
  let max = [1, 1, 1];
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [key, ...rest] = line.split(/\s+/);
    if (key === "TITLE") title = line.slice(5).trim().replace(/^"|"$/g, "");
    else if (key === "LUT_3D_SIZE") size = Number(rest[0]);
    else if (key === "LUT_1D_SIZE") throw new Error("1D LUTs are not supported");
    else if (key === "DOMAIN_MIN") min = rest.map(Number);
    else if (key === "DOMAIN_MAX") max = rest.map(Number);
    else if (/^[-+.\d]/.test(key ?? "")) {
      const rgb = line.split(/\s+/).map(Number);
      if (rgb.length < 3 || rgb.some((x) => !Number.isFinite(x))) throw new Error("bad LUT line");
      values.push(rgb[0] ?? 0, rgb[1] ?? 0, rgb[2] ?? 0);
    }
  }
  if (!Number.isInteger(size) || size < 2 || size > 128) throw new Error("LUT_3D_SIZE missing");
  if (values.length !== size ** 3 * 3) throw new Error("LUT size and data do not match");
  const data = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const c = i % 3;
    const lo = min[c] ?? 0;
    const hi = max[c] ?? 1;
    data[i] = clamp(((values[i] ?? 0) - lo) / Math.max(1e-6, hi - lo), 0, 1);
  }
  return { size, data, title };
}
