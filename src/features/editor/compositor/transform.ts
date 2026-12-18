/**
 * Layer placement maths: a layer's content pixel (origin top-left, y down) to canvas pixels and back.
 * local → flip (about the content centre) → scale → rotate clockwise → centre at (x, y).
 */
import { apply, type Affine } from "../geometry";
import type { Transform } from "../document";

export type { Affine };

export function layerMatrix(t: Transform, w: number, h: number): Affine {
  const sx = t.scaleX * (t.flipH ? -1 : 1);
  const sy = t.scaleY * (t.flipV ? -1 : 1);
  const r = (t.rotation * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  // (u − w/2)·sx and (v − h/2)·sy, rotated clockwise on a y-down canvas, then moved to (x, y).
  return {
    a: cos * sx,
    b: -sin * sy,
    c: t.x - cos * sx * (w / 2) + sin * sy * (h / 2),
    d: sin * sx,
    e: cos * sy,
    f: t.y - sin * sx * (w / 2) - cos * sy * (h / 2),
  };
}

export function invert(m: Affine): Affine {
  const det = m.a * m.e - m.b * m.d || 1e-12;
  const a = m.e / det;
  const b = -m.b / det;
  const d = -m.d / det;
  const e = m.a / det;
  return { a, b, c: -(a * m.c + b * m.f), d, e, f: -(d * m.c + e * m.f) };
}

export const compose = (m: Affine, n: Affine): Affine => ({
  a: n.a * m.a + n.b * m.d,
  b: n.a * m.b + n.b * m.e,
  c: n.a * m.c + n.b * m.f + n.c,
  d: n.d * m.a + n.e * m.d,
  e: n.d * m.b + n.e * m.e,
  f: n.d * m.c + n.e * m.f + n.f,
});

/** The four content corners in canvas pixels: top-left, top-right, bottom-right, bottom-left. */
export function corners(t: Transform, w: number, h: number): [number, number][] {
  const m = layerMatrix(t, w, h);
  if (t.quad) return t.quad.map(([x, y]) => apply(m, x, y));
  return [apply(m, 0, 0), apply(m, w, 0), apply(m, w, h), apply(m, 0, h)];
}

export function bounds(pts: [number, number][]) {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Column-major mat3 for `uniformMatrix3fv`. */
export const mat3 = (m: Affine) => new Float32Array([m.a, m.d, 0, m.b, m.e, 0, m.c, m.f, 1]);

/**
 * Snaps a moved box to the canvas edges and centre and to other boxes' edges and centres. Returns
 * the offset to add and the guide lines that matched (canvas pixels).
 */
export function snapBox(
  box: { x: number; y: number; w: number; h: number },
  targets: { x: number; y: number; w: number; h: number }[],
  threshold: number,
): { dx: number; dy: number; guides: { axis: "x" | "y"; at: number }[] } {
  const lines = (b: typeof box, axis: "x" | "y") =>
    axis === "x" ? [b.x, b.x + b.w / 2, b.x + b.w] : [b.y, b.y + b.h / 2, b.y + b.h];
  const best = (axis: "x" | "y") => {
    let off = 0;
    let dist = threshold + 1;
    let at = 0;
    for (const t of targets)
      for (const want of lines(t, axis))
        for (const have of lines(box, axis)) {
          const d = Math.abs(want - have);
          if (d < dist) {
            dist = d;
            off = want - have;
            at = want;
          }
        }
    return dist <= threshold ? { off, at } : null;
  };
  const x = best("x");
  const y = best("y");
  const guides: { axis: "x" | "y"; at: number }[] = [];
  if (x) guides.push({ axis: "x", at: x.at });
  if (y) guides.push({ axis: "y", at: y.at });
  return { dx: x?.off ?? 0, dy: y?.off ?? 0, guides };
}

/**
 * The transform after dragging corner `k` (0 top-left, 1 top-right, 2 bottom-right, 3 bottom-left)
 * to canvas point `p` while the opposite corner stays put. `free` scales the axes independently;
 * otherwise the aspect ratio stays.
 */
export function scaleFromCorner(
  t: Transform,
  w: number,
  h: number,
  k: number,
  p: [number, number],
  free: boolean,
): Transform {
  const pts = corners(t, w, h);
  const q = pts[(k + 2) % 4] as [number, number];
  const c = pts[k] as [number, number];
  const r = (t.rotation * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  // Into the layer's rotated frame.
  const local = (x: number, y: number): [number, number] => [cos * x + sin * y, -sin * x + cos * y];
  const d = local(c[0] - q[0], c[1] - q[1]);
  const v0 = local(p[0] - q[0], p[1] - q[1]);
  let v: [number, number];
  if (free) {
    const keep = (n: number, ref: number) =>
      Math.sign(n) === Math.sign(ref) && Math.abs(n) > 1 ? n : Math.sign(ref) || 1;
    v = [keep(v0[0], d[0]), keep(v0[1], d[1])];
  } else {
    const s = Math.max(0.01, (v0[0] * d[0] + v0[1] * d[1]) / (d[0] * d[0] + d[1] * d[1] || 1));
    v = [d[0] * s, d[1] * s];
  }
  const fx = v[0] / (d[0] || 1);
  const fy = v[1] / (d[1] || 1);
  // Back to canvas space: the new centre is halfway between the fixed corner and the dragged one.
  const half: [number, number] = [v[0] / 2, v[1] / 2];
  return {
    ...t,
    scaleX: t.scaleX * fx,
    scaleY: t.scaleY * fy,
    x: q[0] + cos * half[0] - sin * half[1],
    y: q[1] + sin * half[0] + cos * half[1],
  };
}

/** Rotation after dragging from `from` to `to` around the layer centre; `snap` rounds to 15°. */
export function rotateBy(
  t: Transform,
  from: [number, number],
  to: [number, number],
  snap: boolean,
): Transform {
  const a0 = Math.atan2(from[1] - t.y, from[0] - t.x);
  const a1 = Math.atan2(to[1] - t.y, to[0] - t.x);
  let deg = t.rotation + ((a1 - a0) * 180) / Math.PI;
  if (snap) deg = Math.round(deg / 15) * 15;
  deg = ((((deg + 180) % 360) + 360) % 360) - 180;
  return { ...t, rotation: deg };
}
