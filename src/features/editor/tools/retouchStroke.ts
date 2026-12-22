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
import { Stroke, dabsAlong, smooth, type Pt } from "./paint";
import {
  Before,
  canvasOf,
  canvasSurface,
  clip,
  selTile,
  tilesIn,
  TileSurface,
  union,
  type Rect,
  type Surface,
} from "./tiles";
import { applyDab, heal, loadFinger, type DabMode, type Img, type ToneRange } from "./retouch";

export type RetouchTool = "clone" | "heal" | DabMode;

export interface RetouchOpts extends BrushOpts {
  /** 0…100 per dab (dodge, burn, sponge, blur, sharpen, smudge). */
  strength: number;
  range: ToneRange;
  saturate: boolean;
}

/** One stroke of a retouch brush: `to` adds pointer positions, `flush` updates the target per frame. */
export class RetouchStroke {
  private before: Before;
  private surface: Surface;
  private cover: { tiles: TileSurface; stroke: Stroke } | null = null;
  /** Dab brushes work on these pixels, loaded tile by tile. */
  private work: ImageData | null = null;
  private loaded = new Set<number>();
  private cut: Uint8ClampedArray | null = null;
  private dirty: Rect | null = null;
  private finger: Float32Array | null = null;
  private last: Pt | null = null;
  private pos: Pt | null = null;
  private carry = 0;
  private bounds: Rect | null = null;

  constructor(
    private target: HTMLCanvasElement,
    private tool: RetouchTool,
    private opts: RetouchOpts,
    private sel: Sel | null,
    private toTarget: Affine,
    /** Target pixels per canvas pixel. */
    private scale: number,
    /** Clone / heal: source minus brush position (target pixels). */
    private offset: Pt = [0, 0],
  ) {
    const { width: w, height: h } = target;
    this.surface = canvasSurface(target);
    this.before = new Before(this.surface);
    if (tool === "clone" || tool === "heal") {
      const tiles = new TileSurface(w, h);
      const cover = { ...opts, opacity: 100 };
      this.cover = {
        tiles,
        stroke: new Stroke(tiles, cover, "paint", WHITE, sel, toTarget, scale),
      };
    } else {
      this.work = new ImageData(w, h);
      if (sel) this.cut = new Uint8ClampedArray(w * h);
    }
  }

  private get radius() {
    return Math.max(1, (this.opts.size / 2) * this.scale);
  }

  /** Copies the target's (and the selection's) tiles around a dab into the work buffers. */
  private load(at: Pt, rad: number) {
    const { width: w, height: h } = this.target;
    const pad = Math.ceil(rad) + 2;
    const box = {
      x: Math.floor(at[0]) - pad,
      y: Math.floor(at[1]) - pad,
      w: 2 * pad + 1,
      h: 2 * pad + 1,
    };
    for (const t of tilesIn(box, w, h)) {
      if (this.loaded.has(t.id)) continue;
      this.loaded.add(t.id);
      const src = new Uint32Array(this.before.save(t).data.buffer);
      const dst = new Uint32Array((this.work as ImageData).data.buffer);
      for (let y = 0; y < t.h; y++)
        dst.set(src.subarray(y * t.w, (y + 1) * t.w), (t.y + y) * w + t.x);
      if (!this.cut || !this.sel) continue;
      const a = ctx2d(selTile(this.sel, this.toTarget, t, w)).getImageData(0, 0, t.w, t.h).data;
      for (let y = 0; y < t.h; y++)
        for (let x = 0; x < t.w; x++)
          this.cut[(t.y + y) * w + t.x + x] = a[(y * t.w + x) * 4 + 3] as number;
    }
  }

  /** Adds a pointer position (target pixels). */
  to(p: Pt, pressure = 1) {
    if (this.cover) return this.cover.stroke.to(p, pressure);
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
      this.load(next, rad);
      if (this.tool === "smudge") this.finger = loadFinger(img, next[0], next[1], rad);
    } else {
      const r = dabsAlong(this.last, next, Math.max(1, rad * 0.25), this.carry);
      this.carry = r.carry;
      dabs = r.dabs;
    }
    for (const d of dabs) {
      // The first smudge dab only loads the finger.
      if (this.tool === "smudge" && !this.last) break;
      this.load(d, rad);
      const r = applyDab(img, d[0], d[1], rad, opts, this.cut, this.finger);
      if (r) this.dirty = union(this.dirty, r);
    }
    if (dabs.length) this.last = next;
  }

  /** Shows what `to` added since the last call; returns the changed rectangles. */
  flush(): Rect[] {
    if (this.cover) {
      const rects = this.cover.stroke.flush();
      for (const r of rects) {
        this.bounds = union(this.bounds, r);
        this.composeClone(r);
      }
      return rects;
    }
    const r = this.dirty;
    if (!r) return [];
    this.dirty = null;
    ctx2d(this.target).putImageData(this.work as ImageData, 0, 0, r.x, r.y, r.w, r.h);
    return [r];
  }

  /** The original pixels shifted by `offset`, for the target rectangle `r`. */
  private shifted(r: Rect): HTMLCanvasElement {
    const sx = r.x + this.offset[0];
    const sy = r.y + this.offset[1];
    const from = { x: Math.floor(sx) - 1, y: Math.floor(sy) - 1, w: r.w + 3, h: r.h + 3 };
    const out = canvasOf(r.w, r.h);
    ctx2d(out).drawImage(this.before.read(from), from.x - sx, from.y - sy);
    return out;
  }

  /** Target = original, with the shifted original shown through the coverage; `r` lies in one tile. */
  private composeClone(r: Rect) {
    const piece = this.shifted(r);
    const p = ctx2d(piece);
    p.globalCompositeOperation = "destination-in";
    const t = ctx2d(this.target);
    for (const tile of tilesIn(r, this.target.width, this.target.height)) {
      const cover = (this.cover as { tiles: TileSurface }).tiles.at(tile);
      p.drawImage(cover.c, tile.x - r.x, tile.y - r.y);
      const old = this.before.save(tile);
      t.putImageData(old, tile.x, tile.y, r.x - tile.x, r.y - tile.y, r.w, r.h);
    }
    t.save();
    t.globalAlpha = this.opts.opacity / 100;
    t.drawImage(piece, r.x, r.y);
    t.restore();
  }

  /** Ends the stroke (heal blends now) and returns its undo patches and what it changed last. */
  finish(key: string): { patches: Patch[]; rects: Rect[] } {
    const rects = this.flush();
    if (this.tool === "heal" && this.cover && this.bounds) {
      const pad = Math.ceil(this.radius);
      const { width: w, height: h } = this.target;
      const b = this.bounds;
      const r = clip({ x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad }, w, h);
      const px = (c: HTMLCanvasElement) => ctx2d(c).getImageData(0, 0, r.w, r.h).data;
      const cov = px(new Before(this.cover.tiles).read(r));
      const k = this.opts.opacity / 100;
      const cover = new Uint8ClampedArray(r.w * r.h);
      for (let i = 0; i < cover.length; i++) cover[i] = (cov[i * 4 + 3] as number) * k;
      const old = px(this.before.read(r));
      const out = heal(px(this.shifted(r)), old, cover, r.w, r.h, Math.max(4, this.radius));
      for (const t of tilesIn(r, w, h)) this.before.save(t);
      ctx2d(this.target).putImageData(
        new ImageData(new Uint8ClampedArray(out), r.w, r.h),
        r.x,
        r.y,
      );
      rects.push(r);
    }
    this.work = this.cut = null;
    return { patches: this.before.patches(key), rects };
  }
}
