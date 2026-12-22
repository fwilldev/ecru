/**
 * Tiled pixel storage for strokes: a stroke saves, draws and undoes only the 512² tiles it touches,
 * so its cost follows the painted area and not the document (photos reach 24 megapixels and more).
 */
import type { Affine } from "../geometry";
import { BLOCK, type Sel } from "../selection/selection";
import type { PixelPatch } from "../store";
import { ctx2d } from "../pixels";

export type Rect = { x: number; y: number; w: number; h: number };
export const TILE = BLOCK;

export function canvasOf(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}

export function clip(r: Rect, w: number, h: number): Rect {
  const x = Math.max(0, r.x);
  const y = Math.max(0, r.y);
  return {
    x,
    y,
    w: Math.max(0, Math.min(w, r.x + r.w) - x),
    h: Math.max(0, Math.min(h, r.y + r.h) - y),
  };
}

export function union(a: Rect | null, b: Rect): Rect {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
  };
}

/** The part of `a` inside `b` (width or height 0 when they do not meet). */
export const overlap = (a: Rect, b: Rect): Rect => {
  const r = clip({ ...a, x: a.x - b.x, y: a.y - b.y }, b.w, b.h);
  return { ...r, x: r.x + b.x, y: r.y + b.y };
};

/** The tiles of a `w`×`h` surface that `r` meets; `id` is stable per surface size. */
export function tilesIn(r: Rect, w: number, h: number): (Rect & { id: number })[] {
  const c = clip(r, w, h);
  const out: (Rect & { id: number })[] = [];
  if (!c.w || !c.h) return out;
  const cols = Math.ceil(w / TILE);
  for (let ty = Math.floor(c.y / TILE); ty * TILE < c.y + c.h; ty++)
    for (let tx = Math.floor(c.x / TILE); tx * TILE < c.x + c.w; tx++) {
      const x = tx * TILE;
      const y = ty * TILE;
      out.push({ id: ty * cols + tx, x, y, w: Math.min(TILE, w - x), h: Math.min(TILE, h - y) });
    }
  return out;
}

/** What a stroke draws on: one canvas, or tiles created when they are first touched. */
export interface Surface {
  width: number;
  height: number;
  /** The canvas holding tile `t` and the surface position of its top left corner. */
  at(t: Rect & { id: number }): { c: HTMLCanvasElement; ox: number; oy: number };
}

export const canvasSurface = (c: HTMLCanvasElement): Surface => ({
  width: c.width,
  height: c.height,
  at: () => ({ c, ox: 0, oy: 0 }),
});

/** A surface of tiles (selection brush, spot, clone coverage); `seed` fills a new one. */
export class TileSurface implements Surface {
  tiles = new Map<number, Rect & { c: HTMLCanvasElement }>();

  constructor(
    readonly width: number,
    readonly height: number,
    private seed?: (t: Rect) => ImageData,
  ) {}

  at(t: Rect & { id: number }) {
    let tile = this.tiles.get(t.id);
    if (!tile) {
      const c = canvasOf(t.w, t.h);
      if (this.seed) ctx2d(c).putImageData(this.seed(t), 0, 0);
      tile = { x: t.x, y: t.y, w: t.w, h: t.h, c };
      this.tiles.set(t.id, tile);
    }
    return { c: tile.c, ox: t.x, oy: t.y };
  }

  /**
   * Copies the coverage (alpha) inside `rects`, each within one tile, to `out`. Called per frame:
   * reading a long stroke back at its end took longer than a frame.
   */
  collect(rects: Rect[], out: Uint8Array) {
    for (const r of rects)
      for (const t of tilesIn(r, this.width, this.height)) {
        const img = ctx2d(this.at(t).c).getImageData(r.x - t.x, r.y - t.y, r.w, r.h);
        const px = new Uint32Array(img.data.buffer);
        for (let y = 0, i = 0; y < r.h; y++)
          for (let x = 0, o = (r.y + y) * this.width + r.x; x < r.w; x++, i++)
            out[o + x] = (px[i] as number) >>> 24;
      }
  }
}

/** The pixels of a surface as they were before a stroke, saved per tile on first touch. */
export class Before {
  private saved = new Map<number, Rect & { img: ImageData }>();

  constructor(private s: Surface) {}

  save(t: Rect & { id: number }): ImageData {
    let b = this.saved.get(t.id);
    if (!b) {
      const { c, ox, oy } = this.s.at(t);
      const img = ctx2d(c).getImageData(t.x - ox, t.y - oy, t.w, t.h);
      b = { x: t.x, y: t.y, w: t.w, h: t.h, img };
      this.saved.set(t.id, b);
    }
    return b.img;
  }

  /** The original pixels of `r` (transparent outside the surface) on a canvas of its size. */
  read(r: Rect): HTMLCanvasElement {
    const out = canvasOf(r.w, r.h);
    const g = ctx2d(out);
    for (const t of tilesIn(r, this.s.width, this.s.height)) {
      const q = overlap(r, t);
      const b = this.saved.get(t.id);
      if (b) g.putImageData(b.img, t.x - r.x, t.y - r.y, q.x - t.x, q.y - t.y, q.w, q.h);
      else {
        const { c, ox, oy } = this.s.at(t);
        g.drawImage(c, q.x - ox, q.y - oy, q.w, q.h, q.x - r.x, q.y - r.y, q.w, q.h);
      }
    }
    return out;
  }

  /** One undo patch per touched tile. */
  patches(key: string): PixelPatch[] {
    return [...this.saved].map(([id, b]) => {
      const { c, ox, oy } = this.s.at({ ...b, id });
      const after = ctx2d(c).getImageData(b.x - ox, b.y - oy, b.w, b.h);
      return { key, x: b.x, y: b.y, before: b.img, after };
    });
  }
}

/** `r` of a selection as pixels of colour `rgb` (0xBBGGRR) with the coverage as alpha. */
export function selImage(s: Sel, r: Rect, rgb = 0, inverted = false): ImageData {
  const img = new ImageData(r.w, r.h);
  const px = new Uint32Array(img.data.buffer);
  const flip = inverted ? 255 : 0;
  for (let y = 0, i = 0; y < r.h; y++)
    for (let x = 0, o = (r.y + y) * s.w + r.x; x < r.w; x++, i++) {
      const a = (s.data[o + x] as number) ^ flip;
      if (a) px[i] = (a << 24) | rgb;
    }
  return img;
}

const selTiles = new WeakMap<Sel, { key: string; tiles: Map<number, HTMLCanvasElement> }>();

/**
 * The selection as an alpha canvas for tile `t` of a target surface (`toTarget`: canvas → target),
 * cached per selection for the layer placement last painted on.
 */
export function selTile(sel: Sel, toTarget: Affine, t: Rect & { id: number }, w: number) {
  const m = toTarget;
  const key = [m.a, m.b, m.c, m.d, m.e, m.f, w].join();
  let cache = selTiles.get(sel);
  if (cache?.key !== key) selTiles.set(sel, (cache = { key, tiles: new Map() }));
  const hit = cache.tiles.get(t.id);
  if (hit) return hit;
  const out = canvasOf(t.w, t.h);
  // The canvas area that lands on the tile, with a margin for interpolation.
  const det = m.a * m.e - m.b * m.d || 1e-12;
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [px, py] of [
    [t.x, t.y],
    [t.x + t.w, t.y],
    [t.x, t.y + t.h],
    [t.x + t.w, t.y + t.h],
  ] as const) {
    const [dx, dy] = [px - m.c, py - m.f];
    xs.push((m.e * dx - m.b * dy) / det);
    ys.push((m.a * dy - m.d * dx) / det);
  }
  const x0 = Math.floor(Math.min(...xs)) - 2;
  const y0 = Math.floor(Math.min(...ys)) - 2;
  const from = clip(
    {
      x: x0,
      y: y0,
      w: Math.ceil(Math.max(...xs)) + 2 - x0,
      h: Math.ceil(Math.max(...ys)) + 2 - y0,
    },
    sel.w,
    sel.h,
  );
  if (from.w && from.h) {
    const src = canvasOf(from.w, from.h);
    ctx2d(src).putImageData(selImage(sel, from), 0, 0);
    const g = ctx2d(out);
    g.setTransform(m.a, m.d, m.b, m.e, m.c - t.x, m.f - t.y);
    g.drawImage(src, from.x, from.y);
  }
  cache.tiles.set(t.id, out);
  return out;
}
