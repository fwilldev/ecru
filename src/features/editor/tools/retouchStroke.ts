/**
 * Strokes of the retouch brushes on a layer canvas. Clone and heal paint a coverage stroke (the
 * normal brush engine on an alpha canvas) and show the layer's own pixels from `offset` through it;
 * heal then blends the patch in (`retouch.ts › heal`) when the stroke ends. Dodge, burn, sponge,
 * blur, sharpen and smudge change the pixels dab by dab (`retouch.ts › applyDab`).
 */
import type { Affine } from "../geometry";
import type { Sel } from "../selection/selection";
import type { BrushOpts, PixelPatch as Patch } from "../store";
import { ctx2d } from "../pixels";
import { WHITE } from "../colors";
import { Stroke, clip, dabsAlong, selectionCanvas, smooth, type Pt } from "./paint";
import { applyDab, heal, loadFinger, type DabMode, type Img, type ToneRange } from "./retouch";

type Rect = { x: number; y: number; w: number; h: number };

export type RetouchTool = "clone" | "heal" | DabMode;

export interface RetouchOpts extends BrushOpts {
  /** 0…100 per dab (dodge, burn, sponge, blur, sharpen, smudge). */
  strength: number;
  range: ToneRange;
  saturate: boolean;
}

const canvasOf = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
};

const union = (a: Rect | null, b: Rect): Rect => {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
  };
};

export class RetouchStroke {
  private base: HTMLCanvasElement;
  private cover: HTMLCanvasElement | null = null;
  private coverStroke: Stroke | null = null;
  private scratch: HTMLCanvasElement | null = null;
  private work: ImageData | null = null;
  private sel: Uint8ClampedArray | null = null;
  private finger: Float32Array | null = null;
  private last: Pt | null = null;
  private pos: Pt | null = null;
  private carry = 0;
  bounds: Rect | null = null;

  constructor(
    private target: HTMLCanvasElement,
    private tool: RetouchTool,
    private opts: RetouchOpts,
    sel: Sel | null,
    toTarget: Affine,
    /** Target pixels per canvas pixel. */
    private scale: number,
    /** Clone / heal: source minus brush position (target pixels). */
    private offset: Pt = [0, 0],
  ) {
    const { width: w, height: h } = target;
    this.base = canvasOf(w, h);
    ctx2d(this.base).drawImage(target, 0, 0);
    if (tool === "clone" || tool === "heal") {
      this.cover = canvasOf(w, h);
      this.scratch = canvasOf(w, h);
      this.coverStroke = new Stroke(
        this.cover,
        { ...opts, opacity: 100 },
        "paint",
        WHITE,
        sel,
        toTarget,
        scale,
      );
    } else {
      this.work = ctx2d(target).getImageData(0, 0, w, h);
      if (sel) {
        const sc = selectionCanvas(sel, toTarget, w, h);
        const a = ctx2d(sc).getImageData(0, 0, w, h).data;
        this.sel = new Uint8ClampedArray(w * h).map((_, i) => a[i * 4 + 3] ?? 0);
      }
    }
  }

  private get radius() {
    return Math.max(1, (this.opts.size / 2) * this.scale);
  }

  /** Adds a pointer position (target pixels); returns the rectangle to re-upload. */
  to(p: Pt, pressure = 1): Rect | null {
    if (this.coverStroke) {
      const r = this.coverStroke.to(p, pressure);
      if (!r) return null;
      this.bounds = union(this.bounds, r);
      this.composeClone(r);
      return r;
    }
    const work = this.work as ImageData;
    const img: Img = { data: work.data, w: work.width, h: work.height };
    const rad = this.radius * (this.opts.pressure ? Math.max(0.05, pressure) : 1);
    const next: Pt = this.pos ? smooth(this.pos, p, (this.opts.smoothing / 100) * rad * 1.5) : p;
    this.pos = next;
    const opts = {
      mode: this.tool as DabMode,
      strength: this.opts.strength / 100,
      hardness: this.opts.hardness / 100,
      range: this.opts.range,
      saturate: this.opts.saturate,
    };
    let dabs: Pt[];
    if (!this.last) {
      dabs = [next];
      if (this.tool === "smudge") this.finger = loadFinger(img, next[0], next[1], rad);
    } else {
      const r = dabsAlong(this.last, next, Math.max(1, rad * 0.25), this.carry);
      this.carry = r.carry;
      dabs = r.dabs;
    }
    let dirty: Rect | null = null;
    for (const d of dabs) {
      // The first smudge dab only loads the finger.
      if (this.tool === "smudge" && !this.last) break;
      const r = applyDab(img, d[0], d[1], rad, opts, this.sel, this.finger);
      if (r) dirty = union(dirty, r);
    }
    if (dabs.length) this.last = next;
    if (!dirty) return null;
    const r = clip(dirty, work.width, work.height);
    if (!r.w || !r.h) return null;
    ctx2d(this.target).putImageData(work, 0, 0, r.x, r.y, r.w, r.h);
    this.bounds = union(this.bounds, r);
    return r;
  }

  /** Target = base, with the base shifted by `offset` shown through the coverage. */
  private composeClone(r: Rect) {
    const t = ctx2d(this.target);
    const s = ctx2d(this.scratch as HTMLCanvasElement);
    const only = (c: CanvasRenderingContext2D) => {
      c.save();
      c.beginPath();
      c.rect(r.x, r.y, r.w, r.h);
      c.clip();
    };
    only(s);
    s.globalCompositeOperation = "copy";
    s.drawImage(this.base, -this.offset[0], -this.offset[1]);
    s.globalCompositeOperation = "destination-in";
    s.drawImage(this.cover as HTMLCanvasElement, 0, 0);
    s.restore();
    only(t);
    t.globalCompositeOperation = "copy";
    t.drawImage(this.base, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    t.globalCompositeOperation = "source-over";
    t.globalAlpha = this.opts.opacity / 100;
    t.drawImage(this.scratch as HTMLCanvasElement, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    t.restore();
  }

  /** Ends the stroke (heal blends now) and returns its undo patch. */
  finish(key: string): Patch | null {
    if (!this.bounds) return null;
    const pad = this.tool === "heal" ? Math.ceil(this.radius) : 0;
    const r = clip(
      {
        x: this.bounds.x - pad,
        y: this.bounds.y - pad,
        w: this.bounds.w + 2 * pad,
        h: this.bounds.h + 2 * pad,
      },
      this.target.width,
      this.target.height,
    );
    if (!r.w || !r.h) return null;
    const before = ctx2d(this.base).getImageData(r.x, r.y, r.w, r.h);
    if (this.tool === "heal" && this.cover) {
      const shifted = canvasOf(r.w, r.h);
      ctx2d(shifted).drawImage(this.base, -this.offset[0] - r.x, -this.offset[1] - r.y);
      const src = ctx2d(shifted).getImageData(0, 0, r.w, r.h).data;
      const cov = ctx2d(this.cover).getImageData(r.x, r.y, r.w, r.h).data;
      const k = this.opts.opacity / 100;
      const cover = new Uint8ClampedArray(r.w * r.h).map((_, i) => (cov[i * 4 + 3] ?? 0) * k);
      const out = heal(src, before.data, cover, r.w, r.h, Math.max(4, this.radius));
      ctx2d(this.target).putImageData(
        new ImageData(new Uint8ClampedArray(out), r.w, r.h),
        r.x,
        r.y,
      );
    }
    const after = ctx2d(this.target).getImageData(r.x, r.y, r.w, r.h);
    this.base.width = 0;
    if (this.cover) this.cover.width = 0;
    if (this.scratch) this.scratch.width = 0;
    this.work = null;
    return { key, x: r.x, y: r.y, before, after };
  }
}
