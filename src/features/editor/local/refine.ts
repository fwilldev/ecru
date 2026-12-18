/**
 * Pure helpers of the local selection tools: depth range → coverage, refine edge (smooth, feather,
 * shift edge) and colour decontamination of a cut-out's edge.
 */
import { featherSel, growSel, shrinkSel, smoothSel, type Sel } from "../selection/selection";

/**
 * Coverage of depth values (255 = near) inside `[lo, hi]` (0…255), fading over `soft` levels on
 * both sides.
 */
export function depthRange(depth: Uint8Array, lo: number, hi: number, soft: number): Uint8Array {
  const a = Math.min(lo, hi);
  const b = Math.max(lo, hi);
  const out = new Uint8Array(depth.length);
  for (let i = 0; i < depth.length; i++) {
    const v = depth[i] ?? 0;
    const d = v < a ? a - v : v > b ? v - b : 0;
    out[i] = d === 0 ? 255 : soft > 0 ? Math.max(0, Math.round(255 * (1 - d / soft))) : 0;
  }
  return out;
}

export interface Refine {
  /** Rounds jagged edges, px. */
  smooth: number;
  /** Soft edge, px. */
  feather: number;
  /** Moves the edge out (+) or in (−), px. */
  shift: number;
}

export function refineSel(sel: Sel, r: Refine): Sel {
  let s = sel;
  if (r.smooth > 0) s = smoothSel(s, r.smooth);
  if (r.shift > 0) s = growSel(s, r.shift);
  if (r.shift < 0) s = shrinkSel(s, -r.shift);
  if (r.feather > 0) s = featherSel(s, r.feather);
  return s;
}

/**
 * Decontaminate colours: pixels of the edge band (0 < coverage < 255) and the unselected area within
 * `radius` take the colour of the nearest fully selected pixels (grown outward ring by ring), so a
 * cut-out keeps no fringe of the old background. Alpha is left as it is.
 */
// ponytail: ring-by-ring growth costs O(band box × radius); a distance transform if it gets slow on
// very large selections.
export function decontaminate(
  rgba: Uint8ClampedArray,
  cov: Uint8Array,
  w: number,
  h: number,
  radius = 12,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const known = new Uint8Array(w * h);
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let i = 0; i < w * h; i++) {
    const v = cov[i] ?? 0;
    if (v === 255) known[i] = 1;
    else if (v > 0) {
      const x = i % w;
      const y = (i - x) / w;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0) return out;
  x0 = Math.max(0, x0 - radius);
  y0 = Math.max(0, y0 - radius);
  x1 = Math.min(w - 1, x1 + radius);
  y1 = Math.min(h - 1, y1 + radius);
  for (let ring = 0; ring < radius; ring++) {
    const next: number[] = [];
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const i = y * w + x;
        if (known[i]) continue;
        let r = 0;
        let g = 0;
        let b = 0;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            const j = ny * w + nx;
            if (known[j] !== 1) continue;
            r += out[j * 4] ?? 0;
            g += out[j * 4 + 1] ?? 0;
            b += out[j * 4 + 2] ?? 0;
            n++;
          }
        if (!n) continue;
        out[i * 4] = r / n;
        out[i * 4 + 1] = g / n;
        out[i * 4 + 2] = b / n;
        next.push(i);
      }
    if (!next.length) break;
    // Mark after the pass so each ring only reads the previous ones.
    for (const i of next) known[i] = 1;
  }
  return out;
}
