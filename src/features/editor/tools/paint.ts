/**
 * Raster painting on a 2D canvas (a layer's pixels or a mask): brush and eraser strokes made of
 * round dabs, bucket fill and gradients, each clipped to the selection. The maths that decides where
 * dabs go is pure (`smooth`, `dabsAlong`).
 */
import type { Affine } from "../geometry";
import type { Sel } from "../selection/selection";
import { wandSel } from "../selection/selection";
import type { BrushOpts, PixelPatch as Patch } from "../store";
import { ctx2d } from "../pixels";
import {
  Before,
  canvasOf,
  overlap,
  selImage,
  selTile,
  TILE,
  tilesIn,
  union,
  type Rect,
  type Surface,
} from "./tiles";

export type Pt = [number, number];

/**
 * Pulled-string smoothing: the brush follows the pointer only once the pointer is farther than
 * `radius` from it, then moves to stay `radius` behind.
 */
export function smooth(brush: Pt, pointer: Pt, radius: number): Pt {
  const dx = pointer[0] - brush[0];
  const dy = pointer[1] - brush[1];
  const d = Math.hypot(dx, dy);
  if (d <= radius) return brush;
  const k = (d - radius) / d;
  return [brush[0] + dx * k, brush[1] + dy * k];
}

/**
 * Dab centres from `from` to `to` every `spacing` pixels, continuing the distance `carry` left
 * over from the previous segment. Returns the dabs and the new carry.
 */
export function dabsAlong(
  from: Pt,
  to: Pt,
  spacing: number,
  carry: number,
): { dabs: Pt[]; carry: number } {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const len = Math.hypot(dx, dy);
  const dabs: Pt[] = [];
  let t = spacing - carry;
  while (t <= len) {
    dabs.push([from[0] + (dx * t) / (len || 1), from[1] + (dy * t) / (len || 1)]);
    t += spacing;
  }
  return { dabs, carry: len - (t - spacing) };
}

/** Grey value (0…255) of a CSS hex colour, for painting on masks. */
export function greyOf(hex: string): number {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
  if (!m) return 0;
  const [r, g, b] = [1, 2, 3].map((i) => parseInt(m[i] ?? "0", 16));
  return Math.round(0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0));
}

export const hexOf = (r: number, g: number, b: number) =>
  `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

/** The selection as an alpha canvas in the target's pixel space (`toTarget`: canvas → target). */
export function selectionCanvas(
  sel: Sel,
  toTarget: Affine,
  w: number,
  h: number,
): HTMLCanvasElement {
  const src = canvasOf(sel.w, sel.h);
  ctx2d(src).putImageData(selImage(sel, { x: 0, y: 0, w: sel.w, h: sel.h }), 0, 0);
  const out = canvasOf(w, h);
  const ctx = ctx2d(out);
  ctx.setTransform(toTarget.a, toTarget.d, toTarget.b, toTarget.e, toTarget.c, toTarget.f);
  ctx.drawImage(src, 0, 0);
  return out;
}

const around = (x: number, y: number, rad: number): Rect => {
  const size = Math.ceil(rad * 2 + 2);
  return { x: Math.floor(x - rad - 1), y: Math.floor(y - rad - 1), w: size, h: size };
};

interface StrokeTile extends Rect {
  id: number;
  before: ImageData;
  /** The dabs so far (flow), before the stroke's opacity. */
  dabs: HTMLCanvasElement;
  /** Drawn on since the last `flush`. */
  dirty: Rect | null;
}

/**
 * One brush or eraser stroke on a surface. Dabs accumulate (flow) on stroke tiles; the target shows
 * before + stroke × opacity, so crossing the stroke never exceeds the opacity. `to` only adds dabs;
 * `flush` (once per frame) brings the target up to date.
 */
export class Stroke {
  private tiles = new Map<number, StrokeTile>();
  private before: Before;
  private scratch: HTMLCanvasElement | null = null;
  private brush: { r: number; fill: CanvasGradient } | null = null;
  private last: Pt | null = null;
  private pos: Pt | null = null;
  private carry = 0;

  constructor(
    private target: Surface,
    private opts: BrushOpts,
    private mode: "paint" | "erase",
    /** Paint colour; on masks a grey. */
    private color: string,
    private sel: Sel | null,
    private toTarget: Affine,
    /** Pixels per canvas pixel of the target (brush size is in canvas pixels). */
    private scale: number,
  ) {
    this.before = new Before(target);
  }

  private tile(t: Rect & { id: number }): StrokeTile {
    let s = this.tiles.get(t.id);
    if (!s) {
      s = { ...t, before: this.before.save(t), dabs: canvasOf(t.w, t.h), dirty: null };
      this.tiles.set(t.id, s);
    }
    return s;
  }

  /** The dab's gradient around the origin (the size only changes with pen pressure). */
  private fill(ctx: CanvasRenderingContext2D, r: number) {
    if (this.brush?.r === r) return this.brush.fill;
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
    const a = this.opts.flow / 100;
    g.addColorStop(0, this.rgba(a));
    g.addColorStop(Math.min(0.99, this.opts.hardness / 100), this.rgba(a));
    g.addColorStop(1, this.rgba(0));
    this.brush = { r, fill: g };
    return g;
  }

  private dab([x, y]: Pt, pressure: number) {
    const o = this.opts;
    const r = Math.max(
      0.5,
      ((o.size * (o.pressure ? Math.max(0.05, pressure) : 1)) / 2) * this.scale,
    );
    const box = around(x, y, r);
    for (const t of tilesIn(box, this.target.width, this.target.height)) {
      const s = this.tile(t);
      const ctx = ctx2d(s.dabs);
      ctx.setTransform(1, 0, 0, 1, x - s.x, y - s.y);
      ctx.fillStyle = this.fill(ctx, r);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      s.dirty = union(s.dirty, overlap(box, s));
    }
  }

  private rgba(a: number) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(this.color);
    const [r, g, b] = m ? [1, 2, 3].map((i) => parseInt(m[i] ?? "0", 16)) : [0, 0, 0];
    return `rgba(${r},${g},${b},${a})`;
  }

  /** Adds the pointer position (target pixels). */
  to(p: Pt, pressure = 1) {
    const radius = (this.opts.smoothing / 100) * this.opts.size * this.scale * 0.75;
    const next: Pt = this.pos ? smooth(this.pos, p, radius) : p;
    this.pos = next;
    if (!this.last) {
      this.dab(next, pressure);
      this.last = next;
      return;
    }
    const spacing = Math.max(0.5, this.opts.size * this.scale * 0.12);
    const { dabs, carry } = dabsAlong(this.last, next, spacing, this.carry);
    this.carry = carry;
    for (const d of dabs) this.dab(d, pressure);
    if (dabs.length) this.last = next;
  }

  /** Shows the new dabs on the target; returns the changed rectangles (at most one per tile). */
  flush(): Rect[] {
    const out: Rect[] = [];
    for (const s of this.tiles.values()) {
      if (!s.dirty) continue;
      const r = s.dirty;
      s.dirty = null;
      this.compose(s, r);
      out.push(r);
    }
    return out;
  }

  private compose(s: StrokeTile, r: Rect) {
    const [x, y] = [r.x - s.x, r.y - s.y];
    let src = s.dabs;
    if (this.sel) {
      this.scratch ??= canvasOf(TILE, TILE);
      const g = ctx2d(this.scratch);
      g.globalCompositeOperation = "copy";
      g.drawImage(s.dabs, x, y, r.w, r.h, x, y, r.w, r.h);
      g.globalCompositeOperation = "destination-in";
      g.drawImage(selTile(this.sel, this.toTarget, s, this.target.width), 0, 0);
      src = this.scratch;
    }
    const { c, ox, oy } = this.target.at(s);
    const t = ctx2d(c);
    t.putImageData(s.before, s.x - ox, s.y - oy, x, y, r.w, r.h);
    t.save();
    t.globalCompositeOperation = this.mode === "erase" ? "destination-out" : "source-over";
    t.globalAlpha = this.opts.opacity / 100;
    t.drawImage(src, x, y, r.w, r.h, r.x - ox, r.y - oy, r.w, r.h);
    t.restore();
  }

  /** The undo patches of the whole stroke, one per touched tile (after the last `flush`). */
  finish(key: string): Patch[] {
    return this.before.patches(key);
  }
}

/** Runs `draw` on the whole target (clipped to the selection) and returns the undo patch. */
export function paintWhole(
  key: string,
  target: HTMLCanvasElement,
  sel: Sel | null,
  toTarget: Affine,
  draw: (ctx: CanvasRenderingContext2D) => void,
): Patch {
  const { width: w, height: h } = target;
  const ctx = ctx2d(target);
  const before = ctx.getImageData(0, 0, w, h);
  const layer = canvasOf(w, h);
  draw(ctx2d(layer));
  if (sel) {
    const l = ctx2d(layer);
    l.globalCompositeOperation = "destination-in";
    l.drawImage(selectionCanvas(sel, toTarget, w, h), 0, 0);
  }
  ctx.drawImage(layer, 0, 0);
  const after = ctx.getImageData(0, 0, w, h);
  return { key, x: 0, y: 0, before, after };
}

/** Bucket fill at target pixel `p`: the wand region of the target's own pixels, filled with `color`. */
export function bucket(
  key: string,
  target: HTMLCanvasElement,
  p: Pt,
  color: string,
  tolerance: number,
  contiguous: boolean,
  sel: Sel | null,
  toTarget: Affine,
): Patch | null {
  const { width: w, height: h } = target;
  if (p[0] < 0 || p[1] < 0 || p[0] >= w || p[1] >= h) return null;
  const px = ctx2d(target).getImageData(0, 0, w, h);
  const region = wandSel(px.data, w, h, p[0], p[1], tolerance, contiguous);
  return paintWhole(key, target, sel, toTarget, (ctx) => {
    const img = new ImageData(w, h);
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(color);
    const [r, g, b] = m ? [1, 2, 3].map((i) => parseInt(m[i] ?? "0", 16)) : [0, 0, 0];
    for (let i = 0; i < w * h; i++) {
      if (!region.data[i]) continue;
      img.data[i * 4] = r ?? 0;
      img.data[i * 4 + 1] = g ?? 0;
      img.data[i * 4 + 2] = b ?? 0;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  });
}

/** Linear or radial gradient from `a` to `b` (target pixels), fg → bg or fg → transparent. */
export function gradient(
  key: string,
  target: HTMLCanvasElement,
  a: Pt,
  b: Pt,
  from: string,
  to: string | null,
  kind: "linear" | "radial",
  sel: Sel | null,
  toTarget: Affine,
): Patch {
  return paintWhole(key, target, sel, toTarget, (ctx) => {
    const g =
      kind === "linear"
        ? ctx.createLinearGradient(a[0], a[1], b[0], b[1])
        : ctx.createRadialGradient(a[0], a[1], 0, a[0], a[1], Math.hypot(b[0] - a[0], b[1] - a[1]));
    g.addColorStop(0, from);
    g.addColorStop(1, to ?? `${from}00`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, target.width, target.height);
  });
}

/** Writes one side of a patch back into a canvas (undo / redo). */
export function applyPatch(c: HTMLCanvasElement, p: Patch, side: "before" | "after") {
  const img = side === "before" ? p.before : p.after;
  if (p.full && (c.width !== img.width || c.height !== img.height)) {
    c.width = img.width;
    c.height = img.height;
  }
  ctx2d(c).putImageData(img, p.x, p.y);
}
