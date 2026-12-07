/**
 * Crop / rotate / flip maths. Pipeline order: source → rotate (90° steps, clockwise) → flip →
 * straighten (about the centre, zoomed so no empty corners show) → crop. The shader gets the inverse:
 * one affine map from an output pixel to a source texture coordinate.
 */
import type { AspectId, Crop, Geometry } from "./recipe";

/** x' = a·x + b·y + c, y' = d·x + e·y + f */
export interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

const then = (m: Affine, n: Affine): Affine => ({
  a: n.a * m.a + n.b * m.d,
  b: n.a * m.b + n.b * m.e,
  c: n.a * m.c + n.b * m.f + n.c,
  d: n.d * m.a + n.e * m.d,
  e: n.d * m.b + n.e * m.e,
  f: n.d * m.c + n.e * m.f + n.f,
});

const move = (x: number, y: number): Affine => ({ a: 1, b: 0, c: x, d: 0, e: 1, f: y });

export const apply = (m: Affine, x: number, y: number): [number, number] => [
  m.a * x + m.b * y + m.c,
  m.d * x + m.e * y + m.f,
];

export function orientedSize(w: number, h: number, rotate: Geometry["rotate"]): [number, number] {
  return rotate % 180 ? [h, w] : [w, h];
}

/** Zoom that keeps a frame of `w`×`h` covered after rotating the image by `deg` about its centre. */
export function straightenScale(w: number, h: number, deg: number): number {
  const t = (Math.abs(deg) * Math.PI) / 180;
  return Math.cos(t) + Math.sin(t) * Math.max(w / h, h / w);
}

export function outputSize(srcW: number, srcH: number, g: Geometry): [number, number] {
  const [ow, oh] = orientedSize(srcW, srcH, g.rotate);
  return [Math.max(1, Math.round(g.crop.w * ow)), Math.max(1, Math.round(g.crop.h * oh))];
}

/** Output pixel (y down) → source texture coordinate (0…1, y down). `crop` overrides the recipe's crop. */
export function outToSrc(srcW: number, srcH: number, g: Geometry, crop: Crop = g.crop): Affine {
  const [ow, oh] = orientedSize(srcW, srcH, g.rotate);
  const s = straightenScale(ow, oh, g.straighten);
  const t = (g.straighten * Math.PI) / 180;
  const cos = Math.cos(t) / s;
  const sin = Math.sin(t) / s;
  let m = move(crop.x * ow - ow / 2, crop.y * oh - oh / 2);
  // A positive angle turns the image clockwise on screen, so the sample point turns the other way.
  m = then(m, { a: cos, b: sin, c: ow / 2, d: -sin, e: cos, f: oh / 2 });
  m = then(m, {
    a: g.flipH ? -1 : 1,
    b: 0,
    c: g.flipH ? ow : 0,
    d: 0,
    e: g.flipV ? -1 : 1,
    f: g.flipV ? oh : 0,
  });
  // Undo each clockwise quarter turn: (x, y) in a w-wide image came from (y, w − x).
  let w = ow;
  let h = oh;
  for (let k = 0; k < g.rotate / 90; k++) {
    m = then(m, { a: 0, b: 1, c: 0, d: -1, e: 0, f: w });
    [w, h] = [h, w];
  }
  return then(m, { a: 1 / srcW, b: 0, c: 0, d: 0, e: 1 / srcH, f: 0 });
}

/** Column-major mat3 for `uniformMatrix3fv`. */
export const mat3 = (m: Affine) => new Float32Array([m.a, m.d, 0, m.b, m.e, 0, m.c, m.f, 1]);

const ASPECT_VALUE: Partial<Record<AspectId, number>> = {
  "1:1": 1,
  "4:5": 4 / 5,
  "3:2": 3 / 2,
  "16:9": 16 / 9,
  "9:16": 9 / 16,
};

/** Width / height of the crop in normalised frame units for an aspect preset, null for free. */
export function aspectRatioN(aspect: AspectId, ow: number, oh: number): number | null {
  if (aspect === "free") return null;
  if (aspect === "original") return 1;
  const r = ASPECT_VALUE[aspect] ?? 1;
  return (r * oh) / ow;
}

/** The largest crop of ratio `rn` inside `c`, centred on it. */
export function fitAspect(c: Crop, rn: number | null): Crop {
  if (rn === null) return c;
  let { w, h } = c;
  if (w / h > rn) w = h * rn;
  else h = w / rn;
  return { x: c.x + (c.w - w) / 2, y: c.y + (c.h - h) / 2, w, h };
}

/** The crop after turning the frame a quarter clockwise (`dir` 1) or anticlockwise (−1). */
export const turnCrop = (c: Crop, dir: 1 | -1): Crop =>
  dir === 1
    ? { x: 1 - c.y - c.h, y: c.x, w: c.h, h: c.w }
    : { x: c.y, y: 1 - c.x - c.w, w: c.h, h: c.w };

export const flipCrop = (c: Crop, axis: "h" | "v"): Crop =>
  axis === "h" ? { ...c, x: 1 - c.x - c.w } : { ...c, y: 1 - c.y - c.h };

export type Handle = "move" | "nw" | "ne" | "sw" | "se";

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Crop after dragging `handle` by (dx, dy) normalised units from `start`; stays inside the frame. */
export function dragCrop(
  start: Crop,
  handle: Handle,
  dx: number,
  dy: number,
  rn: number | null,
  min = 0.05,
): Crop {
  if (handle === "move") {
    return {
      ...start,
      x: clamp(start.x + dx, 0, 1 - start.w),
      y: clamp(start.y + dy, 0, 1 - start.h),
    };
  }
  const west = handle.includes("w");
  const north = handle.includes("n");
  const ax = west ? start.x + start.w : start.x;
  const ay = north ? start.y + start.h : start.y;
  const maxW = west ? ax : 1 - ax;
  const maxH = north ? ay : 1 - ay;
  let w = clamp(west ? start.w - dx : start.w + dx, min, maxW);
  let h = clamp(north ? start.h - dy : start.h + dy, min, maxH);
  if (rn !== null) {
    h = w / rn;
    if (h > maxH) {
      h = maxH;
      w = h * rn;
    }
    if (h < min) {
      h = min;
      w = Math.min(maxW, h * rn);
    }
  }
  return { x: west ? ax - w : ax, y: north ? ay - h : ay, w, h };
}
