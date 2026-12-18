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

export type Pt = [number, number];
type Rect = { x: number; y: number; w: number; h: number };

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

function canvasOf(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}

/** The selection as an alpha canvas in the target's pixel space (`toTarget`: canvas → target). */
export function selectionCanvas(
  sel: Sel,
  toTarget: Affine,
  w: number,
  h: number,
): HTMLCanvasElement {
  const src = canvasOf(sel.w, sel.h);
  const img = new ImageData(sel.w, sel.h);
  for (let i = 0; i < sel.data.length; i++) {
    img.data[i * 4 + 3] = sel.data[i] ?? 0;
  }
  ctx2d(src).putImageData(img, 0, 0);
  const out = canvasOf(w, h);
  const ctx = ctx2d(out);
  ctx.setTransform(toTarget.a, toTarget.d, toTarget.b, toTarget.e, toTarget.c, toTarget.f);
  ctx.drawImage(src, 0, 0);
  return out;
}

const grow = (r: Rect | null, x: number, y: number, rad: number): Rect => {
  const nx = Math.floor(x - rad - 1);
  const ny = Math.floor(y - rad - 1);
  const nw = Math.ceil(rad * 2 + 2);
  if (!r) return { x: nx, y: ny, w: nw, h: nw };
  const x0 = Math.min(r.x, nx);
  const y0 = Math.min(r.y, ny);
  return {
    x: x0,
    y: y0,
    w: Math.max(r.x + r.w, nx + nw) - x0,
    h: Math.max(r.y + r.h, ny + nw) - y0,
  };
};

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

/**
 * One brush or eraser stroke on `target`. Dabs accumulate (flow) on a stroke canvas; the target
 * shows base + stroke × opacity, so crossing the stroke never exceeds the opacity.
 */
export class Stroke {
  private base: HTMLCanvasElement;
  private stroke: HTMLCanvasElement;
  private sel: HTMLCanvasElement | null;
  private scratch: HTMLCanvasElement;
  private last: Pt | null = null;
  private pos: Pt | null = null;
  private carry = 0;
  /** Everything touched so far (target pixels). */
  bounds: Rect | null = null;

  constructor(
    private target: HTMLCanvasElement,
    private opts: BrushOpts,
    private mode: "paint" | "erase",
    /** Paint colour; on masks a grey. */
    private color: string,
    sel: Sel | null,
    toTarget: Affine,
    /** Pixels per canvas pixel of the target (brush size is in canvas pixels). */
    private scale: number,
  ) {
    const { width: w, height: h } = target;
    this.base = canvasOf(w, h);
    ctx2d(this.base).drawImage(target, 0, 0);
    this.stroke = canvasOf(w, h);
    this.scratch = canvasOf(w, h);
    this.sel = sel ? selectionCanvas(sel, toTarget, w, h) : null;
  }

  private dab([x, y]: Pt, pressure: number) {
    const o = this.opts;
    const r = Math.max(
      0.5,
      ((o.size * (o.pressure ? Math.max(0.05, pressure) : 1)) / 2) * this.scale,
    );
    const ctx = ctx2d(this.stroke);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const hard = Math.min(0.99, o.hardness / 100);
    const a = o.flow / 100;
    g.addColorStop(0, this.rgba(a));
    g.addColorStop(hard, this.rgba(a));
    g.addColorStop(1, this.rgba(0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    this.bounds = grow(this.bounds, x, y, r);
    return grow(null, x, y, r);
  }

  private rgba(a: number) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(this.color);
    const [r, g, b] = m ? [1, 2, 3].map((i) => parseInt(m[i] ?? "0", 16)) : [0, 0, 0];
    return `rgba(${r},${g},${b},${a})`;
  }

  /** Adds the pointer position (target pixels); returns the rectangle to re-upload. */
  to(p: Pt, pressure = 1): Rect | null {
    const radius = (this.opts.smoothing / 100) * this.opts.size * this.scale * 0.75;
    const next: Pt = this.pos ? smooth(this.pos, p, radius) : p;
    this.pos = next;
    let dirty: Rect | null = null;
    if (!this.last) {
      dirty = this.dab(next, pressure);
      this.last = next;
    } else {
      const spacing = Math.max(0.5, this.opts.size * this.scale * 0.12);
      const { dabs, carry } = dabsAlong(this.last, next, spacing, this.carry);
      this.carry = carry;
      for (const d of dabs) {
        const r = this.dab(d, pressure);
        dirty = dirty ? grow(dirty, r.x + r.w / 2, r.y + r.h / 2, r.w / 2) : r;
      }
      if (dabs.length) this.last = next;
    }
    if (!dirty) return null;
    const r = clip(dirty, this.target.width, this.target.height);
    if (r.w && r.h) this.compose(r);
    return r;
  }

  private compose(r: Rect) {
    const t = ctx2d(this.target);
    let src: HTMLCanvasElement = this.stroke;
    // "copy" and "destination-in" act on the whole clip region: clip to the rectangle first.
    const only = (c: CanvasRenderingContext2D) => {
      c.save();
      c.beginPath();
      c.rect(r.x, r.y, r.w, r.h);
      c.clip();
    };
    if (this.sel) {
      const s = ctx2d(this.scratch);
      only(s);
      s.globalCompositeOperation = "copy";
      s.drawImage(this.stroke, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
      s.globalCompositeOperation = "destination-in";
      s.drawImage(this.sel, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
      s.restore();
      src = this.scratch;
    }
    only(t);
    t.globalCompositeOperation = "copy";
    t.drawImage(this.base, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    t.globalCompositeOperation = this.mode === "erase" ? "destination-out" : "source-over";
    t.globalAlpha = this.opts.opacity / 100;
    t.drawImage(src, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    t.restore();
  }

  /** The undo patch of the whole stroke (null when nothing was drawn). */
  finish(key: string): Patch | null {
    if (!this.bounds) return null;
    const r = clip(this.bounds, this.target.width, this.target.height);
    if (!r.w || !r.h) return null;
    const before = ctx2d(this.base).getImageData(r.x, r.y, r.w, r.h);
    const after = ctx2d(this.target).getImageData(r.x, r.y, r.w, r.h);
    this.base.width = this.stroke.width = this.scratch.width = 0;
    return { key, x: r.x, y: r.y, before, after };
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
