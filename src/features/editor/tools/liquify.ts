/**
 * Liquify as a displacement field (decisions D8): `w`×`h` cells, two floats each, in content pixels.
 * The compositor samples a layer's content at q + d(q). Brushes edit the field by backward
 * advection: each op says where a point should take its look from (q → q'), and the new field is
 * d'(q) = (q' − q) + d(q') with d sampled bilinearly, so strokes compose without tearing.
 */

export interface Field {
  w: number;
  h: number;
  /** Interleaved dx, dy per cell, content pixels. */
  data: Float32Array;
  /** Content size the field covers. */
  cw: number;
  ch: number;
}

export type LiquifyMode = "push" | "bloat" | "pucker" | "reconstruct";

/** Longest side of a field: displacement is smooth, so a coarse grid is enough. */
export const FIELD_MAX = 1024;

export function newField(cw: number, ch: number): Field {
  const k = Math.min(1, FIELD_MAX / Math.max(cw, ch), 0.5);
  const w = Math.max(2, Math.ceil(cw * k));
  const h = Math.max(2, Math.ceil(ch * k));
  return { w, h, cw, ch, data: new Float32Array(w * h * 2) };
}

/** Bilinear sample of the field at content point (x, y). */
export function sample(f: Field, x: number, y: number): [number, number] {
  const fx = Math.min(f.w - 1, Math.max(0, (x / f.cw) * f.w - 0.5));
  const fy = Math.min(f.h - 1, Math.max(0, (y / f.ch) * f.h - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(f.w - 1, x0 + 1);
  const y1 = Math.min(f.h - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const at = (i: number, j: number, c: number) => f.data[(j * f.w + i) * 2 + c] as number;
  const lerp = (c: number) =>
    (at(x0, y0, c) * (1 - tx) + at(x1, y0, c) * tx) * (1 - ty) +
    (at(x0, y1, c) * (1 - tx) + at(x1, y1, c) * tx) * ty;
  return [lerp(0), lerp(1)];
}

/** Smooth brush falloff: 1 at the centre, 0 at radius `r`. */
export const falloff = (d: number, r: number) => {
  if (d >= r) return 0;
  const t = 1 - (d * d) / (r * r);
  return t * t;
};

/**
 * One brush dab at content point `c` with radius `r` (content pixels) and strength 0…1. `delta` is
 * the pointer movement since the last dab (push only). Returns the touched cell rectangle.
 */
export function dab(
  f: Field,
  mode: LiquifyMode,
  c: [number, number],
  r: number,
  strength: number,
  delta: [number, number] = [0, 0],
): { x: number; y: number; w: number; h: number } | null {
  const sx = f.w / f.cw;
  const sy = f.h / f.ch;
  const i0 = Math.max(0, Math.floor((c[0] - r) * sx));
  const j0 = Math.max(0, Math.floor((c[1] - r) * sy));
  const i1 = Math.min(f.w - 1, Math.ceil((c[0] + r) * sx));
  const j1 = Math.min(f.h - 1, Math.ceil((c[1] + r) * sy));
  if (i1 < i0 || j1 < j0) return null;
  const old: Field = { ...f, data: f.data.slice() };
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const qx = (i + 0.5) / sx;
      const qy = (j + 0.5) / sy;
      const w = falloff(Math.hypot(qx - c[0], qy - c[1]), r) * strength;
      if (w <= 0) continue;
      const k = (j * f.w + i) * 2;
      if (mode === "reconstruct") {
        f.data[k] = (old.data[k] as number) * (1 - 0.5 * w);
        f.data[k + 1] = (old.data[k + 1] as number) * (1 - 0.5 * w);
        continue;
      }
      let px = qx;
      let py = qy;
      if (mode === "push") {
        px -= delta[0] * w;
        py -= delta[1] * w;
      } else {
        // Bloat takes its look from nearer the centre (magnifies), pucker from farther out.
        const s = 0.12 * w * (mode === "bloat" ? 1 : -1);
        px -= (qx - c[0]) * s;
        py -= (qy - c[1]) * s;
      }
      const [dx, dy] = sample(old, px, py);
      f.data[k] = px - qx + dx;
      f.data[k + 1] = py - qy + dy;
    }
  return { x: i0, y: j0, w: i1 - i0 + 1, h: j1 - j0 + 1 };
}

/** True when every displacement is (almost) zero. */
export const isIdentity = (f: Field) => f.data.every((v) => Math.abs(v) < 0.01);
