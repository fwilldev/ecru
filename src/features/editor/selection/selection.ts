/**
 * The selection: one 8-bit coverage buffer at canvas resolution (255 = selected = the area to change,
 * as `ai/mask.ts › Coverage`). Every tool writes through `combine`; the operations here are pure and
 * return new buffers.
 */

export interface Sel {
  w: number;
  h: number;
  data: Uint8Array;
}

export type SelectMode = "replace" | "add" | "subtract" | "intersect";

export const emptySel = (w: number, h: number): Sel => ({ w, h, data: new Uint8Array(w * h) });

export const allSel = (w: number, h: number): Sel => ({
  w,
  h,
  data: new Uint8Array(w * h).fill(255),
});

/**
 * Per-selection results of full scans. A selection is replaced, never changed in place, once it is
 * in the store, so its object identity is the cache key: render paths (prompt bar, overlay) ask for
 * these on every frame, and a scan of a photo-sized selection costs tens of milliseconds.
 */
const emptyCache = new WeakMap<Sel, boolean>();
const boundsCache = new WeakMap<Sel, { x: number; y: number; w: number; h: number } | null>();
const outlineCache = new WeakMap<Sel, Map<number, Float32Array>>();
/** Edge length of the blocks strokes, outlines and tints work in. */
export const BLOCK = 512;

export function isEmpty(s: Sel): boolean {
  const hit = emptyCache.get(s);
  if (hit !== undefined) return hit;
  let empty = true;
  for (let i = 0; i < s.data.length; i++)
    if (s.data[i]) {
      empty = false;
      break;
    }
  emptyCache.set(s, empty);
  return empty;
}

export function combine(cur: Sel | null, shape: Sel, mode: SelectMode): Sel {
  if (mode === "replace" || !cur) return mode === "subtract" ? emptySel(shape.w, shape.h) : shape;
  const out = new Uint8Array(cur.data.length);
  const a = cur.data;
  const b = shape.data;
  for (let i = 0; i < out.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    out[i] =
      mode === "add"
        ? Math.max(x, y)
        : mode === "subtract"
          ? Math.round((x * (255 - y)) / 255)
          : Math.round((x * y) / 255);
  }
  return { w: cur.w, h: cur.h, data: out };
}

export function invertSel(s: Sel): Sel {
  const out = new Uint8Array(s.data.length);
  for (let i = 0; i < out.length; i++) out[i] = 255 - (s.data[i] ?? 0);
  return { ...s, data: out };
}

/** Bounding box of the non-zero pixels; null when empty. */
export function selBounds(s: Sel): { x: number; y: number; w: number; h: number } | null {
  const hit = boundsCache.get(s);
  if (hit !== undefined) return hit;
  const b = scanBounds(s);
  boundsCache.set(s, b);
  return b;
}

/** Bounding box of the non-zero pixels, looking only inside `hull` and mostly at its rim. */
function scanBounds(
  s: Sel,
  hull: { x: number; y: number; w: number; h: number } = { x: 0, y: 0, w: s.w, h: s.h },
): { x: number; y: number; w: number; h: number } | null {
  const { data, w } = s;
  const [left, right] = [hull.x, hull.x + hull.w];
  const blank = (y: number, from: number, to: number) => {
    for (let i = y * w + from, end = y * w + to; i < end; i++) if (data[i]) return false;
    return true;
  };
  let y0 = hull.y;
  let y1 = hull.y + hull.h - 1;
  while (y0 <= y1 && blank(y0, left, right)) y0++;
  if (y0 > y1) return null;
  while (blank(y1, left, right)) y1--;
  let x0 = right;
  let x1 = left - 1;
  for (let y = y0; y <= y1; y++) {
    const row = y * w;
    for (let x = left; x < x0; x++) if (data[row + x]) x0 = x;
    for (let x = right - 1; x > x1; x--) if (data[row + x]) x1 = x;
  }
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/**
 * Carries the cached scans of `prev` over to `next`, which differs only inside `rects` (a brush
 * stroke on the selection), so a stroke on a large photo does not rescan the whole selection.
 */
export function deriveCaches(
  prev: Sel | null,
  next: Sel,
  rects: { x: number; y: number; w: number; h: number }[],
) {
  let hull = prev && selBounds(prev);
  for (const r of rects) {
    if (!hull) hull = { ...r };
    else {
      const x = Math.min(hull.x, r.x);
      const y = Math.min(hull.y, r.y);
      hull = {
        x,
        y,
        w: Math.max(hull.x + hull.w, r.x + r.w) - x,
        h: Math.max(hull.y + hull.h, r.y + r.h) - y,
      };
    }
  }
  const b = hull && scanBounds(next, hull);
  boundsCache.set(next, b);
  emptyCache.set(next, !b);
  const kept = new Map(prev ? outlineCache.get(prev) : undefined);
  // An outline block also looks at the pixels left of and above it.
  for (const id of kept.keys()) {
    const t = outlineTile(next, id);
    if (
      rects.some((r) => r.x < t.x + t.w && r.x + r.w >= t.x && r.y < t.y + t.h && r.y + r.h >= t.y)
    )
      kept.delete(id);
  }
  outlineCache.set(next, kept);
}

export function rectSel(
  w: number,
  h: number,
  r: { x: number; y: number; w: number; h: number },
): Sel {
  const s = emptySel(w, h);
  const x0 = Math.max(0, Math.round(r.x));
  const y0 = Math.max(0, Math.round(r.y));
  const x1 = Math.min(w, Math.round(r.x + r.w));
  const y1 = Math.min(h, Math.round(r.y + r.h));
  for (let y = y0; y < y1; y++) s.data.fill(255, y * w + x0, y * w + Math.max(x0, x1));
  return s;
}

/** An ellipse inscribed in `r`, antialiased over one pixel. */
export function ellipseSel(
  w: number,
  h: number,
  r: { x: number; y: number; w: number; h: number },
): Sel {
  const s = emptySel(w, h);
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const rx = Math.max(0.5, r.w / 2);
  const ry = Math.max(0.5, r.h / 2);
  const y0 = Math.max(0, Math.floor(r.y));
  const y1 = Math.min(h, Math.ceil(r.y + r.h));
  const x0 = Math.max(0, Math.floor(r.x));
  const x1 = Math.min(w, Math.ceil(r.x + r.w));
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const dx = (x + 0.5 - cx) / rx;
      const dy = (y + 0.5 - cy) / ry;
      const d = Math.sqrt(dx * dx + dy * dy);
      // Signed distance to the edge in pixels, roughly: (1 − d) · radius.
      const edge = (1 - d) * Math.min(rx, ry);
      s.data[y * w + x] = Math.round(255 * Math.min(1, Math.max(0, edge + 0.5)));
    }
  return s;
}

/** A closed polygon (lasso), even-odd fill at pixel centres. */
export function polygonSel(w: number, h: number, pts: [number, number][]): Sel {
  const s = emptySel(w, h);
  if (pts.length < 3) return s;
  const ys = pts.map((p) => p[1]);
  const y0 = Math.max(0, Math.floor(Math.min(...ys)));
  const y1 = Math.min(h - 1, Math.ceil(Math.max(...ys)));
  const xs: number[] = [];
  for (let y = y0; y <= y1; y++) {
    const cy = y + 0.5;
    xs.length = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i] as [number, number];
      const b = pts[(i + 1) % pts.length] as [number, number];
      if (a[1] <= cy !== b[1] <= cy) xs.push(a[0] + ((cy - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const from = Math.max(0, Math.ceil((xs[k] ?? 0) - 0.5));
      const to = Math.min(w, Math.floor((xs[k + 1] ?? 0) - 0.5) + 1);
      if (to > from) s.data.fill(255, y * w + from, y * w + to);
    }
  }
  return s;
}

/** Colour distance used by the magic wand: the largest channel difference (alpha included). */
const diff = (px: Uint8ClampedArray | Uint8Array, i: number, ref: number[]) =>
  Math.max(
    Math.abs((px[i] ?? 0) - (ref[0] ?? 0)),
    Math.abs((px[i + 1] ?? 0) - (ref[1] ?? 0)),
    Math.abs((px[i + 2] ?? 0) - (ref[2] ?? 0)),
    Math.abs((px[i + 3] ?? 0) - (ref[3] ?? 0)),
  );

/**
 * Magic wand: pixels whose colour lies within `tolerance` (0…255) of the clicked one, only those
 * connected to it (4-neighbourhood) when `contiguous`.
 */
export function wandSel(
  rgba: Uint8ClampedArray | Uint8Array,
  w: number,
  h: number,
  px: number,
  py: number,
  tolerance: number,
  contiguous: boolean,
): Sel {
  const s = emptySel(w, h);
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  if (x0 < 0 || y0 < 0 || x0 >= w || y0 >= h) return s;
  const i0 = (y0 * w + x0) * 4;
  const ref = [rgba[i0] ?? 0, rgba[i0 + 1] ?? 0, rgba[i0 + 2] ?? 0, rgba[i0 + 3] ?? 0];
  if (!contiguous) {
    for (let i = 0; i < w * h; i++) if (diff(rgba, i * 4, ref) <= tolerance) s.data[i] = 255;
    return s;
  }
  const stack = new Int32Array(w * h);
  let top = 0;
  stack[top++] = y0 * w + x0;
  s.data[y0 * w + x0] = 255;
  while (top) {
    const p = stack[--top] ?? 0;
    const x = p % w;
    const y = (p - x) / w;
    const visit = (q: number) => {
      if (!s.data[q] && diff(rgba, q * 4, ref) <= tolerance) {
        s.data[q] = 255;
        stack[top++] = q;
      }
    };
    if (x > 0) visit(p - 1);
    if (x < w - 1) visit(p + 1);
    if (y > 0) visit(p - w);
    if (y < h - 1) visit(p + w);
  }
  return s;
}

/**
 * Colour range: soft coverage by distance to `color` (RGB, Euclidean / √3); full inside `fuzziness`
 * (0…200 like Photoshop), fading to zero at twice that.
 */
export function colorRangeSel(
  rgba: Uint8ClampedArray | Uint8Array,
  w: number,
  h: number,
  color: [number, number, number],
  fuzziness: number,
): Sel {
  const s = emptySel(w, h);
  const f = Math.max(1, fuzziness);
  for (let i = 0; i < w * h; i++) {
    const r = (rgba[i * 4] ?? 0) - color[0];
    const g = (rgba[i * 4 + 1] ?? 0) - color[1];
    const b = (rgba[i * 4 + 2] ?? 0) - color[2];
    const d = Math.sqrt(r * r + g * g + b * b) / Math.sqrt(3);
    const a = ((rgba[i * 4 + 3] ?? 255) / 255) * Math.min(1, Math.max(0, 2 - d / f));
    s.data[i] = Math.round(255 * a);
  }
  return s;
}

const INF = 1e20;

/** Squared Euclidean distance transform of one line (Felzenszwalb & Huttenlocher). */
function edt1(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array) {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s: number;
    for (;;) {
      const vk = v[k] ?? 0;
      s = ((f[q] ?? 0) + q * q - ((f[vk] ?? 0) + vk * vk)) / (2 * q - 2 * vk);
      if (s <= (z[k] ?? 0) && k > 0) k--;
      else break;
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while ((z[k + 1] ?? INF) < q) k++;
    const vk = v[k] ?? 0;
    d[q] = (q - vk) * (q - vk) + (f[vk] ?? 0);
  }
}

/** Squared distance of every pixel to the nearest pixel where `inside` holds. */
export function distanceTo(s: Sel, inside: (v: number) => boolean): Float64Array {
  const { w, h } = s;
  const grid = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) grid[i] = inside(s.data[i] ?? 0) ? 0 : INF;
  const n = Math.max(w, h);
  const f = new Float64Array(n);
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x] ?? INF;
    edt1(f, h, d, v, z);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y] ?? INF;
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = grid[y * w + x] ?? INF;
    edt1(f, w, d, v, z);
    for (let x = 0; x < w; x++) grid[y * w + x] = d[x] ?? INF;
  }
  return grid;
}

/** Expands the selection (threshold 50 %) by `r` pixels, round corners. */
export function growSel(s: Sel, r: number): Sel {
  if (r <= 0) return s;
  const d = distanceTo(s, (v) => v >= 128);
  const out = new Uint8Array(s.data.length);
  const r2 = r * r;
  for (let i = 0; i < out.length; i++) out[i] = (d[i] ?? INF) <= r2 ? 255 : 0;
  return { ...s, data: out };
}

/** Contracts the selection by `r` pixels. The canvas border does not count as outside. */
export function shrinkSel(s: Sel, r: number): Sel {
  if (r <= 0) return s;
  const d = distanceTo(s, (v) => v < 128);
  const out = new Uint8Array(s.data.length);
  const r2 = r * r;
  for (let i = 0; i < out.length; i++) out[i] = (d[i] ?? INF) > r2 ? 255 : 0;
  return { ...s, data: out };
}

/** A band of `r` pixels along the edge of the selection, half of it on each side. */
export function borderSel(s: Sel, r: number): Sel {
  const inner = shrinkSel(s, Math.floor(r / 2));
  const outer = growSel(s, Math.ceil(r / 2));
  return { ...s, data: outer.data.map((v, i) => Math.max(0, v - (inner.data[i] ?? 0))) };
}

/** One horizontal + vertical box blur pass of radius `r` (running sums, edges clamped). */
function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const k = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += src[row + Math.min(w - 1, Math.max(0, i))] ?? 0;
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / k;
      acc += (src[row + Math.min(w - 1, x + r + 1)] ?? 0) - (src[row + Math.max(0, x - r)] ?? 0);
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += tmp[Math.min(h - 1, Math.max(0, i)) * w + x] ?? 0;
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / k;
      acc +=
        (tmp[Math.min(h - 1, y + r + 1) * w + x] ?? 0) - (tmp[Math.max(0, y - r) * w + x] ?? 0);
    }
  }
  return out;
}

/** Gaussian-like blur of a coverage buffer (three box passes); `radius` ≈ 2 σ. */
export function blurCoverage(data: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  if (radius < 0.5) return data;
  // Three boxes of width ≈ σ·√(12/3 + 1) approximate a Gaussian of σ = radius / 2.
  const sigma = radius / 2;
  const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2 + 0.5));
  let f: Float32Array = Float32Array.from(data);
  for (let i = 0; i < 3; i++) f = boxBlur(f, w, h, r);
  const out = new Uint8Array(data.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.round(f[i] ?? 0);
  return out;
}

export const featherSel = (s: Sel, radius: number): Sel => ({
  ...s,
  data: blurCoverage(s.data, s.w, s.h, radius),
});

/** Rounds jagged edges and removes specks smaller than `radius`: blur, then threshold at 50 %. */
export function smoothSel(s: Sel, radius: number): Sel {
  const b = blurCoverage(s.data, s.w, s.h, radius);
  const out = new Uint8Array(b.length);
  for (let i = 0; i < out.length; i++) out[i] = (b[i] ?? 0) >= 128 ? 255 : 0;
  return { ...s, data: out };
}

/** Coverage from an RGBA image's alpha (load from layer alpha) or its grey value (load mask). */
export function fromChannel(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  ch: "alpha" | "grey",
): Sel {
  const s = emptySel(w, h);
  for (let i = 0; i < w * h; i++)
    s.data[i] =
      ch === "alpha"
        ? (rgba[i * 4 + 3] ?? 0)
        : Math.round(
            ((rgba[i * 4] ?? 0) * 0.2126 +
              (rgba[i * 4 + 1] ?? 0) * 0.7152 +
              (rgba[i * 4 + 2] ?? 0) * 0.0722) *
              ((rgba[i * 4 + 3] ?? 255) / 255),
          );
  return s;
}

/**
 * Edge pixels of a coverage buffer sampled down to `vw`×`vh` (for marching ants at view size):
 * 1 where the 50 % threshold changes between a pixel and its right or lower neighbour.
 */
export function edgeMap(
  s: Sel,
  vw: number,
  vh: number,
  map: (x: number, y: number) => [number, number],
): Uint8Array {
  return edgeMapAt(s, vw, vh, map);
}

const outlineTile = (s: Sel, id: number) => {
  const cols = Math.ceil(s.w / BLOCK);
  const x = (id % cols) * BLOCK;
  const y = Math.floor(id / cols) * BLOCK;
  return { x, y, w: Math.min(BLOCK, s.w - x), h: Math.min(BLOCK, s.h - y) };
};

/** The block's cached outline, or undefined when `selOutline` has not computed it yet. */
export const cachedOutline = (s: Sel, id: number) => outlineCache.get(s)?.get(id);

/**
 * The selection's outline inside block `id` in document pixels, as line segments
 * `[x0, y0, x1, y1, …]` along pixel borders where coverage crosses 128, with neighbouring unit edges
 * merged into runs. Computed once per block and selection; the stage draws the blocks under the view
 * transform, so pan and zoom cost nothing.
 */
export function selOutline(s: Sel, id = 0): Float32Array {
  let tiles = outlineCache.get(s);
  if (!tiles) outlineCache.set(s, (tiles = new Map<number, Float32Array>()));
  const hit = tiles.get(id);
  if (hit) return hit;
  const { w, h, data } = s;
  const t = outlineTile(s, id);
  const [xe, ye] = [t.x + t.w, t.y + t.h];
  const inside = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < w && y < h ? (data[y * w + x] as number) & 128 : 0;
  const out: number[] = [];
  // Horizontal borders between row y - 1 and row y; the last block also closes the canvas edge.
  for (let y = t.y; y < (ye === h ? ye + 1 : ye); y++) {
    let start = -1;
    for (let x = t.x; x <= xe; x++) {
      const edge = x < xe && inside(x, y - 1) !== inside(x, y);
      if (edge && start < 0) start = x;
      else if (!edge && start >= 0) {
        out.push(start, y, x, y);
        start = -1;
      }
    }
  }
  // Vertical borders between column x - 1 and column x.
  for (let x = t.x; x < (xe === w ? xe + 1 : xe); x++) {
    let start = -1;
    for (let y = t.y; y <= ye; y++) {
      const edge = y < ye && inside(x - 1, y) !== inside(x, y);
      if (edge && start < 0) start = y;
      else if (!edge && start >= 0) {
        out.push(x, start, x, y);
        start = -1;
      }
    }
  }
  const f = Float32Array.from(out);
  tiles.set(id, f);
  return f;
}

function edgeMapAt(
  s: Sel,
  vw: number,
  vh: number,
  map: (x: number, y: number) => [number, number],
): Uint8Array {
  const on = new Uint8Array(vw * vh);
  for (let y = 0; y < vh; y++)
    for (let x = 0; x < vw; x++) {
      const [sx, sy] = map(x + 0.5, y + 0.5);
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      on[y * vw + x] =
        ix >= 0 && iy >= 0 && ix < s.w && iy < s.h && (s.data[iy * s.w + ix] ?? 0) >= 128 ? 1 : 0;
    }
  const edge = new Uint8Array(vw * vh);
  for (let y = 0; y < vh; y++)
    for (let x = 0; x < vw; x++) {
      const v = on[y * vw + x];
      if (
        (x + 1 < vw && on[y * vw + x + 1] !== v) ||
        (y + 1 < vh && on[(y + 1) * vw + x] !== v) ||
        (x > 0 && on[y * vw + x - 1] !== v) ||
        (y > 0 && on[(y - 1) * vw + x] !== v)
      )
        edge[y * vw + x] = v ? 1 : 0;
    }
  return edge;
}
