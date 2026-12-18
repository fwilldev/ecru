/**
 * Projective maths for free transform (distort / perspective): 3×3 matrices in row-major order
 * acting on (x, y, 1). A layer with a quad maps content pixels → quad (homography) → canvas (its
 * affine `layerMatrix`); the compositor samples through the inverse.
 */
import type { Affine } from "../geometry";
import type { Transform } from "../document";
import { layerMatrix } from "./transform";

export type M3 = [number, number, number, number, number, number, number, number, number];
type Pt = [number, number];

export const fromAffine = (m: Affine): M3 => [m.a, m.b, m.c, m.d, m.e, m.f, 0, 0, 1];

export function mul(a: M3, b: M3): M3 {
  const o = new Array<number>(9).fill(0) as M3;
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++) {
      let v = 0;
      for (let k = 0; k < 3; k++) v += (a[r * 3 + k] as number) * (b[k * 3 + c] as number);
      o[r * 3 + c] = v;
    }
  return o;
}

export function inv(m: M3): M3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C || 1e-12;
  return [
    A / det,
    -(b * i - c * h) / det,
    (b * f - c * e) / det,
    B / det,
    (a * i - c * g) / det,
    -(a * f - c * d) / det,
    C / det,
    -(a * h - b * g) / det,
    (a * e - b * d) / det,
  ];
}

export function project(m: M3, x: number, y: number): Pt {
  const w = m[6] * x + m[7] * y + m[8] || 1e-12;
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}

/** The homography taking the unit square's corners (0,0) (1,0) (1,1) (0,1) to `q` (Heckbert). */
export function squareToQuad(q: Pt[]): M3 {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q as [Pt, Pt, Pt, Pt];
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;
  if (Math.abs(sx) < 1e-9 && Math.abs(sy) < 1e-9)
    return [x1 - x0, x3 - x0, x0, y1 - y0, y3 - y0, y0, 0, 0, 1];
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const den = dx1 * dy2 - dx2 * dy1 || 1e-12;
  const g = (sx * dy2 - dx2 * sy) / den;
  const h = (dx1 * sy - sx * dy1) / den;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}

/** The quad of an undistorted `w`×`h` content. */
export const rectQuad = (w: number, h: number): Pt[] => [
  [0, 0],
  [w, 0],
  [w, h],
  [0, h],
];

/** Content pixel → canvas pixel for a layer (quad, then the affine placement). */
export function contentToCanvas(t: Transform, w: number, h: number): M3 {
  const A = fromAffine(layerMatrix(t, w, h));
  if (!t.quad) return A;
  const unit: M3 = [1 / w, 0, 0, 0, 1 / h, 0, 0, 0, 1];
  return mul(A, mul(squareToQuad(t.quad), unit));
}

/** A quad is convex and not degenerate (a valid perspective). */
export function convex(q: Pt[]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i] as Pt;
    const b = q[(i + 1) % 4] as Pt;
    const c = q[(i + 2) % 4] as Pt;
    const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(z) < 1e-6) return false;
    if (sign && Math.sign(z) !== sign) return false;
    sign = Math.sign(z);
  }
  return true;
}

/**
 * The quad after dragging corner `k` to content point `p`. `distort` moves the corner alone;
 * `perspective` also moves the neighbour on the dominant axis the opposite way (Photoshop).
 * Returns null when the result is not a valid (convex) quad.
 */
export function dragQuad(
  q: Pt[],
  k: number,
  p: Pt,
  mode: "distort" | "perspective",
): Pt[] | null {
  const next = q.map((c) => [...c] as Pt);
  const cur = next[k] as Pt;
  if (mode === "distort") next[k] = p;
  else {
    const dx = p[0] - cur[0];
    const dy = p[1] - cur[1];
    // Corners: 0 TL, 1 TR, 2 BR, 3 BL. Horizontal partner shares the top or bottom edge.
    const hp = [1, 0, 3, 2][k] as number;
    const vp = [3, 2, 1, 0][k] as number;
    if (Math.abs(dx) >= Math.abs(dy)) {
      next[k] = [cur[0] + dx, cur[1]];
      next[hp] = [(next[hp] as Pt)[0] - dx, (next[hp] as Pt)[1]];
    } else {
      next[k] = [cur[0], cur[1] + dy];
      next[vp] = [(next[vp] as Pt)[0], (next[vp] as Pt)[1] - dy];
    }
  }
  return convex(next) ? next : null;
}

/** Column-major mat3 for `uniformMatrix3fv`. */
export const glMat3 = (m: M3) =>
  new Float32Array([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
