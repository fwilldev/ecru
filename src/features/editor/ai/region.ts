/**
 * Region maths of the AI pipeline (docs/editor-pro/README.md, "AI actions"): the crop sent to a model
 * (selection bounds grown by a context factor, snapped to the model's size rules) and the three masks
 * derived from the selection, as in Krita AI: the grown mask the model sees, a soft falloff for
 * models that take a soft mask, and the blend mask the result is composited through. Pure functions
 * on coverage buffers (255 = change); pixels outside the blend mask are never replaced.
 */
import { featherSel, growSel, type Sel } from "../selection/selection";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Output size rules of a model: sides a multiple of `multiple`, area and sides within bounds. */
export interface SizeRule {
  multiple: number;
  minSide: number;
  maxSide: number;
  maxMp: number;
}

/** Fits the image models in the catalog that state no rule (most take 512…2048 px, ≈ 1–4 MP). */
export const DEFAULT_RULE: SizeRule = { multiple: 16, minSide: 512, maxSide: 2048, maxMp: 2.1 };

/** Context added around the selection, as a share of its longer side (CropAndStitch's idea). */
export const CONTEXT = 0.5;

/**
 * The crop around `bounds`: grown by `factor` × its longer side on every side, squared off towards
 * the model's minimum side where the canvas allows, and kept inside the canvas.
 */
export function contextRegion(
  bounds: Rect,
  canvasW: number,
  canvasH: number,
  factor = CONTEXT,
  minSide = DEFAULT_RULE.minSide,
): Rect {
  const pad = Math.round(Math.max(bounds.w, bounds.h) * factor);
  const want = (size: number, limit: number) => Math.min(limit, Math.max(size + 2 * pad, minSide));
  const w = want(bounds.w, canvasW);
  const h = want(bounds.h, canvasH);
  const place = (start: number, size: number, grown: number, limit: number) =>
    Math.round(Math.min(limit - grown, Math.max(0, start + size / 2 - grown / 2)));
  return {
    x: place(bounds.x, bounds.w, w, canvasW),
    y: place(bounds.y, bounds.h, h, canvasH),
    w,
    h,
  };
}

/**
 * The size the crop is sent at: scaled (keeping the aspect) so the area fits `maxMp` and the sides
 * fit `minSide`…`maxSide`, then rounded to `multiple`. Downscales large crops, upscales tiny ones.
 */
export function snapSize(w: number, h: number, rule: SizeRule = DEFAULT_RULE): [number, number] {
  let k = 1;
  const area = (w * h) / 1e6;
  if (area > rule.maxMp) k = Math.sqrt(rule.maxMp / area);
  if (Math.max(w, h) * k > rule.maxSide) k = rule.maxSide / Math.max(w, h);
  if (Math.min(w, h) * k < rule.minSide)
    k = Math.min(rule.minSide / Math.min(w, h), rule.maxSide / Math.max(w, h));
  const round = (v: number) =>
    Math.max(rule.multiple, Math.round(v / rule.multiple) * rule.multiple);
  return [round(w * k), round(h * k)];
}

/** The coverage of `sel` inside `r` (outside the canvas counts as unselected). */
export function cropCoverage(sel: Sel, r: Rect): Uint8Array {
  const out = new Uint8Array(r.w * r.h);
  for (let y = 0; y < r.h; y++) {
    const sy = r.y + y;
    if (sy < 0 || sy >= sel.h) continue;
    for (let x = 0; x < r.w; x++) {
      const sx = r.x + x;
      if (sx >= 0 && sx < sel.w) out[y * r.w + x] = sel.data[sy * sel.w + sx] ?? 0;
    }
  }
  return out;
}

export interface Masks {
  /** Grown hard mask: what the model repaints. */
  model: Uint8Array;
  /** The grown mask feathered: a soft mask for models with differential denoise. */
  falloff: Uint8Array;
  /** Where the result replaces the image: half the growth, feathered, never outside `model`. */
  blend: Uint8Array;
}

/** Growth in pixels for a region: 2 % of its longer side, at least 4. */
export const growFor = (r: { w: number; h: number }) =>
  Math.max(4, Math.round(Math.max(r.w, r.h) * 0.02));

export function deriveMasks(cov: Uint8Array, w: number, h: number, grow: number): Masks {
  const sel: Sel = { w, h, data: hard(cov) };
  const model = growSel(sel, grow);
  const half = Math.max(1, Math.round(grow / 2));
  // The feather's tail reaches past `grow`; cut it at the model mask so the result never touches a
  // pixel the model was not asked to repaint (the cut is at a few 1/255 of coverage).
  const blend = featherSel(growSel(sel, half), half).data.map((v, i) => (model.data[i] ? v : 0));
  return { model: model.data, falloff: featherSel(model, grow).data, blend };
}

/** Coverage → 0/255 at the 50 % line (selection brushes leave soft edges). */
const hard = (c: Uint8Array) => c.map((v) => (v >= 128 ? 255 : 0));

/**
 * The layer pixels of a result: its colours with alpha = blend × its own alpha. Outside the blend
 * mask the layer is transparent, so the image below stays as it was.
 */
export function blendLayer(result: Uint8ClampedArray, blend: Uint8Array): Uint8ClampedArray {
  const out = new Uint8ClampedArray(result.length);
  for (let i = 0; i < blend.length; i++) {
    const o = i * 4;
    out[o] = result[o] ?? 0;
    out[o + 1] = result[o + 1] ?? 0;
    out[o + 2] = result[o + 2] ?? 0;
    out[o + 3] = Math.round(((result[o + 3] ?? 255) * (blend[i] ?? 0)) / 255);
  }
  return out;
}

/** Pixels added per side when growing the canvas from `w`×`h` to the aspect `ratio` (w/h). */
export function sidesForAspect(
  w: number,
  h: number,
  ratio: number,
): { left: number; right: number; top: number; bottom: number } {
  if (w / h < ratio) {
    const add = Math.round(h * ratio) - w;
    return { left: Math.floor(add / 2), right: Math.ceil(add / 2), top: 0, bottom: 0 };
  }
  const add = Math.round(w / ratio) - h;
  return { left: 0, right: 0, top: Math.floor(add / 2), bottom: Math.ceil(add / 2) };
}

/** Coverage of the area a canvas growth adds (255 there), grown into the old image by `overlap`. */
export function expandCoverage(W: number, H: number, old: Rect, overlap: number): Uint8Array {
  const out = new Uint8Array(W * H).fill(255);
  const x0 = old.x + (old.x > 0 ? overlap : 0);
  const y0 = old.y + (old.y > 0 ? overlap : 0);
  const x1 = old.x + old.w - (old.x + old.w < W ? overlap : 0);
  const y1 = old.y + old.h - (old.y + old.h < H ? overlap : 0);
  for (let y = Math.max(0, y0); y < Math.min(H, y1); y++)
    out.fill(0, y * W + Math.max(0, x0), y * W + Math.min(W, x1));
  return out;
}
