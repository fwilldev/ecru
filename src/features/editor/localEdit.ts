/**
 * Local edits (chat `local_edit` steps and templates, validated in src-tauri/src/local_edit.rs):
 * ordered ops become one editor recipe (adjustments + crop/rotate/flip), an output size (resize or a
 * fixed `canvas`) and layers (shapes, logos, text) drawn on top with a 2D canvas. `layout` is pure;
 * `renderLocalEdit` runs it in the window, `renderVideoLayers` draws only the layers (transparent) for
 * the core to composite over a video. WKWebView has no `ctx.filter`, so every pixel adjustment stays
 * in the WebGL renderer and the blurred background is a downscale.
 */
import { fitAspect, flipCrop, orientedSize, outputSize, turnCrop } from "./geometry";
import {
  ADJUST_KEYS,
  clampAdjust,
  defaultRecipe,
  type Adjust,
  type Crop,
  type Recipe,
} from "./recipe";
import { Renderer, WORK_MAX, loadSource } from "./renderer";
import { exportType } from "./save";
import { ensureFonts, fontStack } from "./fonts";

export const ANCHORS = [
  "top-left",
  "top",
  "top-right",
  "left",
  "center",
  "right",
  "bottom-left",
  "bottom",
  "bottom-right",
] as const;
export type Anchor = (typeof ANCHORS)[number];

/** A font id from the registry (src/data/fonts.json) or a user font (`user-…`). */
export type FontId = string;

export interface TextLook {
  size_pct?: number;
  color?: string;
  font?: FontId;
  weight?: "normal" | "bold" | number;
  shadow?: boolean;
  outline?: string;
  background?: string;
  padding_pct?: number;
  radius_pct?: number;
  align?: "left" | "center" | "right";
  max_width_pct?: number;
  /** Multiple of the size (default 1.2). */
  line_height?: number;
  /** In em (−0.2 to 1). */
  letter_spacing?: number;
  uppercase?: boolean;
  /** Shrink until the text fits `max_width_pct` × `max_height_pct`, down to `min_size_pct`. */
  fit?: boolean;
}

export interface TextOp extends TextLook {
  op: "text";
  id?: string;
  text: string;
  anchor?: Anchor;
  x_pct?: number;
  y_pct?: number;
  size_pct?: number;
  color?: string;
  font?: FontId;
  weight?: "normal" | "bold" | number;
  shadow?: boolean;
  outline?: string;
  background?: string;
  padding_pct?: number;
  radius_pct?: number;
  align?: "left" | "center" | "right";
  max_width_pct?: number;
  margin_pct?: number;
  max_height_pct?: number;
  min_size_pct?: number;
}

export interface OverlayOp {
  op: "overlay_image";
  id?: string;
  asset: string;
  anchor?: Anchor;
  width_pct?: number;
  margin_pct?: number;
  opacity?: number;
}

export interface CanvasOp {
  op: "canvas";
  id?: string;
  width: number;
  height: number;
  /** Default cover. */
  fit?: "cover" | "contain";
  /** What `cover` keeps. */
  anchor?: Anchor;
  /** Around a contained image: a colour or `blur` (default). */
  background?: string;
}

export type GradientDirection = "top" | "bottom" | "left" | "right";

export interface ShapeOp {
  op: "shape";
  id?: string;
  w_pct: number;
  h_pct: number;
  anchor?: Anchor;
  x_pct?: number;
  y_pct?: number;
  margin_pct?: number;
  fill?: string;
  /** `to` ends at `direction`. */
  gradient?: { from: string; to: string; direction?: GradientDirection };
  radius_pct?: number;
  opacity?: number;
}

export type LocalOp =
  | ({ op: "adjust"; id?: string } & Partial<Adjust>)
  | { op: "crop"; id?: string; aspect?: string; anchor?: Anchor; rect?: Crop }
  | { op: "rotate"; id?: string; degrees: number }
  | { op: "flip"; id?: string; axis: "h" | "v" }
  | { op: "resize"; id?: string; max?: number; width?: number; height?: number }
  | CanvasOp
  | ShapeOp
  | OverlayOp
  | TextOp;

/** Ops that work on a video (layers over the whole clip), as `local_edit::VIDEO_OPS`. */
export const VIDEO_OPS = ["canvas", "shape", "overlay_image", "text"] as const;

export const DEFAULTS = { textSize: 6, logoWidth: 20, margin: 3, maxWidth: 90, lineHeight: 1.2 };

export interface ImageDraw {
  kind: "image";
  asset: string;
  x: number;
  y: number;
  w: number;
  h: number;
  opacity: number;
}

export interface TextDraw {
  kind: "text";
  font: string;
  size: number;
  color: string;
  align: "left" | "center" | "right";
  lines: { text: string; x: number; y: number }[];
  shadow: boolean;
  outline?: string;
  /** Extra space between characters in px. */
  spacing: number;
  box?: { x: number; y: number; w: number; h: number; r: number; color: string };
}

export interface ShapeDraw {
  kind: "shape";
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
  opacity: number;
  fill?: string;
  gradient?: { from: string; to: string; direction: GradientDirection };
}

export interface RenderPlan {
  recipe: Recipe;
  /** Final size in pixels (after resize or canvas). */
  width: number;
  height: number;
  /** A contained image: where it sits and what fills the rest (a colour or `blur`). */
  frame?: { x: number; y: number; w: number; h: number; background: string };
  draws: (ImageDraw | TextDraw | ShapeDraw)[];
}

/** `"16:9"` → 16/9; null when not a ratio. */
export function parseAspect(s: string | undefined): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/.exec(s ?? "");
  const r = m ? Number(m[1]) / Number(m[2]) : NaN;
  return Number.isFinite(r) && r > 0 ? r : null;
}

const col = (a: Anchor) => (a.endsWith("left") ? 0 : a.endsWith("right") ? 2 : 1);
const row = (a: Anchor) => (a.startsWith("top") ? 0 : a.startsWith("bottom") ? 2 : 1);

/** Top-left corner of a `w`×`h` box at `anchor` inside `W`×`H`, `margin` px from the edges. */
export function anchorBox(
  anchor: Anchor,
  W: number,
  H: number,
  w: number,
  h: number,
  margin: number,
): [number, number] {
  const place = (i: number, outer: number, inner: number) =>
    i === 0 ? margin : i === 2 ? outer - inner - margin : (outer - inner) / 2;
  return [place(col(anchor), W, w), place(row(anchor), H, h)];
}

/** The largest crop of ratio `r` (pixels w/h) inside `c`, placed at `anchor`, in a frame of `ow`×`oh`. */
export function cropToAspect(c: Crop, r: number, anchor: Anchor, ow: number, oh: number): Crop {
  const centred = fitAspect(c, (r * oh) / ow);
  const free = (i: number, start: number, size: number, inner: number) =>
    i === 0 ? start : i === 2 ? start + size - inner : start + (size - inner) / 2;
  return {
    ...centred,
    x: free(col(anchor), c.x, c.w, centred.w),
    y: free(row(anchor), c.y, c.h, centred.h),
  };
}

/** Lines of `text` no wider than `max` (explicit newlines kept; a word too long breaks by character). */
export function wrapText(text: string, max: number, measure: (s: string) => number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (measure(next) <= max) {
        line = next;
        continue;
      }
      if (line) out.push(line);
      line = "";
      let rest = word;
      while (measure(rest) > max && rest.length > 1) {
        let n = rest.length - 1;
        while (n > 1 && measure(rest.slice(0, n)) > max) n--;
        out.push(rest.slice(0, n));
        rest = rest.slice(n);
      }
      line = rest;
    }
    out.push(line);
  }
  return out;
}

export const fontOf = (o: Pick<TextOp, "font" | "weight">, px: number) =>
  `${o.weight === "bold" ? 700 : o.weight === "normal" ? 400 : (o.weight ?? 600)} ${px}px ${fontStack(o.font)}`;

/** Width of `s` with `spacing` px between characters. */
const spaced = (measure: (s: string) => number, s: string, spacing: number) =>
  measure(s) + spacing * Math.max(0, [...s].length - 1);

/**
 * The render plan of `ops` on a `srcW`×`srcH` source. Geometry and adjustments come first (in op
 * order), then the resize, then overlays and text in op order on the final pixels.
 */
export function layout(
  ops: LocalOp[],
  srcW: number,
  srcH: number,
  logos: Record<string, { w: number; h: number }>,
  measure: (font: string, s: string) => number,
): RenderPlan {
  const recipe = defaultRecipe();
  const g = recipe.geometry;
  let size: { max?: number; width?: number; height?: number } | null = null;
  let contain: string | null = null;
  for (const o of ops) {
    const [ow, oh] = orientedSize(srcW, srcH, g.rotate);
    if (o.op === "adjust") {
      for (const k of ADJUST_KEYS) {
        const v = o[k];
        if (typeof v === "number") recipe.adjust[k] = clampAdjust(k, v);
      }
    } else if (o.op === "crop") {
      const r = parseAspect(o.aspect);
      if (r) g.crop = cropToAspect(g.crop, r, o.anchor ?? "center", ow, oh);
      else if (o.rect)
        g.crop = {
          x: g.crop.x + o.rect.x * g.crop.w,
          y: g.crop.y + o.rect.y * g.crop.h,
          w: o.rect.w * g.crop.w,
          h: o.rect.h * g.crop.h,
        };
    } else if (o.op === "rotate") {
      const turns = (((Math.round(o.degrees / 90) % 4) + 4) % 4) as 0 | 1 | 2 | 3;
      for (let i = 0; i < turns; i++) {
        g.rotate = ((g.rotate + 90) % 360) as Recipe["geometry"]["rotate"];
        g.crop = turnCrop(g.crop, 1);
        // The recipe flips after rotating: a quarter turn after a flip swaps its axis.
        [g.flipH, g.flipV] = [g.flipV, g.flipH];
      }
    } else if (o.op === "flip") {
      if (o.axis === "h") g.flipH = !g.flipH;
      else g.flipV = !g.flipV;
      g.crop = flipCrop(g.crop, o.axis);
    } else if (o.op === "resize") {
      if (o.width && o.height) g.crop = cropToAspect(g.crop, o.width / o.height, "center", ow, oh);
      size = o;
      contain = null;
    } else if (o.op === "canvas") {
      if ((o.fit ?? "cover") === "cover") {
        g.crop = cropToAspect(g.crop, o.width / o.height, o.anchor ?? "center", ow, oh);
        contain = null;
      } else contain = o.background ?? "blur";
      size = { width: o.width, height: o.height };
    }
  }
  g.aspect = "free";
  const [gw, gh] = outputSize(srcW, srcH, g);
  let [W, H] = [gw, gh];
  if (size?.max) {
    const k = size.max / Math.max(gw, gh);
    [W, H] = [gw * k, gh * k];
  } else if (size?.width && size.height) [W, H] = [size.width, size.height];
  else if (size?.width) [W, H] = [size.width, (gh * size.width) / gw];
  else if (size?.height) [W, H] = [(gw * size.height) / gh, size.height];
  const k = Math.min(1, WORK_MAX / Math.max(W, H));
  W = Math.max(1, Math.round(W * k));
  H = Math.max(1, Math.round(H * k));
  let frame: RenderPlan["frame"];
  if (contain !== null) {
    const s = Math.min(W / gw, H / gh);
    const [fw, fh] = [gw * s, gh * s];
    frame = { x: (W - fw) / 2, y: (H - fh) / 2, w: fw, h: fh, background: contain };
  }

  const draws: RenderPlan["draws"] = [];
  const short = Math.min(W, H);
  for (const o of ops) {
    if (o.op === "shape") {
      draws.push(shapeDraw(o, W, H));
    } else if (o.op === "overlay_image") {
      const logo = logos[o.asset];
      if (!logo) continue;
      const w = (W * (o.width_pct ?? DEFAULTS.logoWidth)) / 100;
      const h = (w * logo.h) / logo.w;
      const margin = (short * (o.margin_pct ?? DEFAULTS.margin)) / 100;
      const [x, y] = anchorBox(o.anchor ?? "bottom-right", W, H, w, h, margin);
      draws.push({ kind: "image", asset: o.asset, x, y, w, h, opacity: o.opacity ?? 1 });
    } else if (o.op === "text") {
      draws.push(textDraw(o, W, H, measure));
    }
  }
  return { recipe, width: W, height: H, frame, draws };
}

export function shapeDraw(o: ShapeOp, W: number, H: number): ShapeDraw {
  const w = (W * o.w_pct) / 100;
  const h = (H * o.h_pct) / 100;
  const margin = (Math.min(W, H) * (o.margin_pct ?? 0)) / 100;
  const [x, y] =
    o.x_pct != null && o.y_pct != null
      ? [(W * o.x_pct) / 100, (H * o.y_pct) / 100]
      : anchorBox(o.anchor ?? "center", W, H, w, h, margin);
  return {
    kind: "shape",
    x,
    y,
    w,
    h,
    r: Math.min((Math.min(w, h) * (o.radius_pct ?? 0)) / 100, Math.min(w, h) / 2),
    opacity: o.opacity ?? 1,
    fill: o.fill,
    gradient: o.gradient && { ...o.gradient, direction: o.gradient.direction ?? "bottom" },
  };
}

export function textDraw(
  o: TextOp,
  W: number,
  H: number,
  measure: (font: string, s: string) => number,
): TextDraw {
  const text = o.uppercase ? o.text.toUpperCase() : o.text;
  const pad = o.background ? (H * (o.padding_pct ?? 1.2)) / 100 : 0;
  const margin = (Math.min(W, H) * (o.margin_pct ?? DEFAULTS.margin)) / 100;
  const maxW = (W * (o.max_width_pct ?? DEFAULTS.maxWidth)) / 100 - 2 * pad;
  const maxH = o.max_height_pct != null ? (H * o.max_height_pct) / 100 - 2 * pad : Infinity;
  const minSize = (H * (o.min_size_pct ?? 1)) / 100;
  let size = (H * (o.size_pct ?? DEFAULTS.textSize)) / 100;
  const lineOf = (px: number) => {
    const font = fontOf(o, px);
    const spacing = (o.letter_spacing ?? 0) * px;
    const m = (s: string) => spaced((x) => measure(font, x), s, spacing);
    return {
      font,
      spacing,
      m,
      lines: wrapText(text, maxW, m),
      lh: px * (o.line_height ?? DEFAULTS.lineHeight),
    };
  };
  let t = lineOf(size);
  if (o.fit) {
    const words = text.split(/\s+/).filter(Boolean);
    const fits = () =>
      t.lines.length * t.lh <= maxH + 0.5 && words.every((w) => t.m(w) <= maxW + 0.5);
    while (!fits() && size * 0.95 >= minSize) {
      size *= 0.95;
      t = lineOf(size);
    }
  }
  const { font, spacing, lines, lh } = t;
  const bw = Math.max(...lines.map((l) => t.m(l))) + 2 * pad;
  const bh = lines.length * lh + 2 * pad;
  const anchor = o.anchor ?? "bottom";
  const at: [number, number] | null =
    o.x_pct != null && o.y_pct != null ? [o.x_pct, o.y_pct] : null;
  const [bx, by] = at
    ? [(W * at[0]) / 100 - bw / 2, (H * at[1]) / 100 - bh / 2]
    : anchorBox(anchor, W, H, bw, bh, margin);
  const ALIGN = ["left", "center", "right"] as const;
  const align = o.align ?? (at ? "center" : (ALIGN[col(anchor)] ?? "center"));
  const lx = align === "left" ? bx + pad : align === "right" ? bx + bw - pad : bx + bw / 2;
  return {
    kind: "text",
    font,
    size,
    color: o.color ?? "white",
    align,
    lines: lines.map((text, i) => ({ text, x: lx, y: by + pad + i * lh + (lh - size) / 2 })),
    shadow: !!o.shadow,
    outline: o.outline,
    spacing,
    box: o.background
      ? { x: bx, y: by, w: bw, h: bh, r: (H * (o.radius_pct ?? 0.8)) / 100, color: o.background }
      : undefined,
  };
}

function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  // media:// answers with CORS headers; without this the canvas would be tainted.
  img.crossOrigin = "anonymous";
  img.src = url;
  return img.decode().then(() => img);
}

export interface Rendered {
  blob: Blob;
  width: number;
  height: number;
  /** Logo asset ids that were drawn (reference threads). */
  logos: string[];
  /** Fonts that could not load and were drawn with Archivo. */
  missingFonts: string[];
}

/** Logos of `ops` loaded by asset id; `urlOf` gives the full-size URL of an asset. */
async function loadLogos(ops: LocalOp[], urlOf: (id: string) => string | undefined) {
  const logos: Record<string, HTMLImageElement> = {};
  for (const o of ops) {
    if (o.op !== "overlay_image" || logos[o.asset]) continue;
    const url = urlOf(o.asset);
    if (!url) throw new Error(`logo ${o.asset} not found`);
    logos[o.asset] = await loadImage(url);
  }
  return logos;
}

async function loadFonts(ops: LocalOp[]): Promise<string[]> {
  const texts = ops.filter((o): o is TextOp => o.op === "text");
  const missing = await ensureFonts(texts.map((o) => o.font ?? "archivo"));
  await Promise.all(texts.map((o) => document.fonts.load(fontOf(o, 32), o.text))).catch(
    () => undefined,
  );
  return missing;
}

const sizesOf = (logos: Record<string, HTMLImageElement>) =>
  Object.fromEntries(
    Object.entries(logos).map(([id, i]) => [
      id,
      { w: i.naturalWidth || 1, h: i.naturalHeight || 1 },
    ]),
  );

function context2d(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  return ctx;
}

const measurer = (ctx: CanvasRenderingContext2D) => (font: string, s: string) => {
  ctx.font = font;
  return ctx.measureText(s).width;
};

/** Renders `ops` on the image at `sourceUrl`; `urlOf` gives the full-size URL of a logo asset. */
export async function renderLocalEdit(
  sourceUrl: string,
  ops: LocalOp[],
  urlOf: (id: string) => string | undefined,
  /** Previews: PNG of at most this long side. */
  previewMax?: number,
): Promise<Rendered> {
  const res = await fetch(sourceUrl);
  if (!res.ok) throw new Error(`source: HTTP ${res.status}`);
  const file = await res.blob();
  if (file.type.startsWith("video/")) throw new Error("local edits work on images only");
  const local = URL.createObjectURL(file);
  const { bitmap } = await loadSource(local, WORK_MAX).finally(() => URL.revokeObjectURL(local));
  const logos = await loadLogos(ops, urlOf);
  const missingFonts = await loadFonts(ops);

  const out = document.createElement("canvas");
  const ctx = context2d(out);
  const full = layout(ops, bitmap.width, bitmap.height, sizesOf(logos), measurer(ctx));
  const k = previewMax ? Math.min(1, previewMax / Math.max(full.width, full.height)) : 1;
  const plan = k < 1 ? scalePlan(full, k) : full;

  const gl = document.createElement("canvas");
  const r = new Renderer(gl);
  try {
    r.setSource(bitmap);
    const [gw, gh] = outputSize(r.width, r.height, plan.recipe.geometry);
    r.draw(plan.recipe, { width: gw, height: gh });
    out.width = plan.width;
    out.height = plan.height;
    ctx.imageSmoothingQuality = "high";
    const f = plan.frame;
    if (f) {
      if (f.background === "blur") drawBlurred(ctx, gl, plan.width, plan.height);
      else {
        ctx.fillStyle = f.background;
        ctx.fillRect(0, 0, plan.width, plan.height);
      }
      ctx.drawImage(gl, f.x, f.y, f.w, f.h);
    } else ctx.drawImage(gl, 0, 0, plan.width, plan.height);
  } finally {
    r.dispose(true);
    gl.width = gl.height = 0;
    bitmap.close();
  }
  drawLayers(ctx, plan, logos);
  const type = previewMax ? "image/png" : exportType(file.type);
  const blob = await new Promise<Blob>((ok, fail) =>
    out.toBlob((b) => (b ? ok(b) : fail(new Error("encode"))), type, 0.95),
  );
  out.width = out.height = 0;
  return {
    blob,
    width: plan.width,
    height: plan.height,
    logos: Object.keys(logos),
    missingFonts,
  };
}

/** The plan at `k` times the size (previews): every pixel measure scales, the recipe stays. */
export function scalePlan(p: RenderPlan, k: number): RenderPlan {
  const s = (n: number) => n * k;
  return {
    ...p,
    width: Math.max(1, Math.round(p.width * k)),
    height: Math.max(1, Math.round(p.height * k)),
    frame: p.frame && {
      ...p.frame,
      x: s(p.frame.x),
      y: s(p.frame.y),
      w: s(p.frame.w),
      h: s(p.frame.h),
    },
    draws: p.draws.map((d) => {
      if (d.kind === "text")
        return {
          ...d,
          font: d.font.replace(/([\d.]+)px/, (_, n: string) => `${Number(n) * k}px`),
          size: s(d.size),
          spacing: s(d.spacing),
          lines: d.lines.map((l) => ({ ...l, x: s(l.x), y: s(l.y) })),
          box: d.box && {
            ...d.box,
            x: s(d.box.x),
            y: s(d.box.y),
            w: s(d.box.w),
            h: s(d.box.h),
            r: s(d.box.r),
          },
        };
      return {
        ...d,
        x: s(d.x),
        y: s(d.y),
        w: s(d.w),
        h: s(d.h),
        ...(d.kind === "shape" ? { r: s(d.r) } : {}),
      };
    }),
  };
}

/** What the core needs to composite layers over a video (`video_layers::Spec`). */
export interface VideoLayerSpec {
  width: number;
  height: number;
  /** Source pixels to keep (cover); none: all. */
  crop?: { x: number; y: number; w: number; h: number };
  /** Where the clip sits (contain); none: the whole frame. */
  box?: { x: number; y: number; w: number; h: number };
  background?: string;
}

/** The video part of a plan on a `vw`×`vh` clip: even output size, crop or box in pixels. */
export function videoSpec(plan: RenderPlan, vw: number, vh: number): VideoLayerSpec {
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  const c = plan.recipe.geometry.crop;
  const cropped = c.x > 0.0005 || c.y > 0.0005 || c.w < 0.9995 || c.h < 0.9995;
  return {
    width: even(plan.width),
    height: even(plan.height),
    crop: cropped ? { x: c.x * vw, y: c.y * vh, w: c.w * vw, h: c.h * vh } : undefined,
    box: plan.frame && { x: plan.frame.x, y: plan.frame.y, w: plan.frame.w, h: plan.frame.h },
    background: plan.frame?.background,
  };
}

function videoSize(url: string): Promise<[number, number]> {
  return new Promise((ok, fail) => {
    const v = document.createElement("video");
    v.crossOrigin = "anonymous";
    v.preload = "metadata";
    v.muted = true;
    v.onloadedmetadata = () => {
      ok([v.videoWidth, v.videoHeight]);
      v.removeAttribute("src");
      v.load();
    };
    v.onerror = () => fail(new Error("the video could not be read"));
    v.src = url;
  });
}

/**
 * The layers of `ops` (shapes, logos, text) as one transparent PNG at the output size of the clip
 * at `videoUrl`, plus how the core reframes the clip under it.
 */
export async function renderVideoLayers(
  videoUrl: string,
  ops: LocalOp[],
  urlOf: (id: string) => string | undefined,
): Promise<Rendered & { spec: VideoLayerSpec }> {
  const bad = ops.find((o) => !(VIDEO_OPS as readonly string[]).includes(o.op));
  if (bad) throw new Error(`on a video a local edit only adds layers, not ${bad.op}`);
  const [vw, vh] = await videoSize(videoUrl);
  const logos = await loadLogos(ops, urlOf);
  const missingFonts = await loadFonts(ops);
  const out = document.createElement("canvas");
  const ctx = context2d(out);
  const plan = layout(ops, vw, vh, sizesOf(logos), measurer(ctx));
  const spec = videoSpec(plan, vw, vh);
  out.width = spec.width;
  out.height = spec.height;
  ctx.imageSmoothingQuality = "high";
  drawLayers(ctx, plan, logos);
  const blob = await new Promise<Blob>((ok, fail) =>
    out.toBlob((b) => (b ? ok(b) : fail(new Error("encode"))), "image/png"),
  );
  out.width = out.height = 0;
  return {
    blob,
    width: spec.width,
    height: spec.height,
    logos: Object.keys(logos),
    missingFonts,
    spec,
  };
}

function drawLayers(
  ctx: CanvasRenderingContext2D,
  plan: RenderPlan,
  logos: Record<string, HTMLImageElement>,
) {
  for (const d of plan.draws) {
    ctx.save();
    const logo = d.kind === "image" ? logos[d.asset] : undefined;
    if (d.kind === "text") drawText(ctx, d);
    else if (d.kind === "shape") drawShape(ctx, d);
    else if (logo) {
      ctx.globalAlpha = d.opacity;
      ctx.drawImage(logo, d.x, d.y, d.w, d.h);
    }
    ctx.restore();
  }
}

/** The image cover-scaled and blurred: drawn tiny, then scaled up with smoothing, a little darker. */
function drawBlurred(ctx: CanvasRenderingContext2D, src: HTMLCanvasElement, W: number, H: number) {
  const small = document.createElement("canvas");
  const k = 24 / Math.max(W, H);
  small.width = Math.max(1, Math.round(W * k));
  small.height = Math.max(1, Math.round(H * k));
  const s = small.getContext("2d");
  if (s) {
    const cover = Math.max(small.width / src.width, small.height / src.height);
    const [w, h] = [src.width * cover, src.height * cover];
    s.imageSmoothingQuality = "high";
    s.drawImage(src, (small.width - w) / 2, (small.height - h) / 2, w, h);
    ctx.drawImage(small, 0, 0, W, H);
  }
  ctx.fillStyle = "rgba(0, 0, 0, 0.18)";
  ctx.fillRect(0, 0, W, H);
  small.width = small.height = 0;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

function drawShape(ctx: CanvasRenderingContext2D, d: ShapeDraw) {
  ctx.globalAlpha = d.opacity;
  if (d.gradient) {
    const { x, y, w, h } = d;
    const ends: Record<GradientDirection, [number, number, number, number]> = {
      bottom: [x, y, x, y + h],
      top: [x, y + h, x, y],
      right: [x, y, x + w, y],
      left: [x + w, y, x, y],
    };
    const [x0, y0, x1, y1] = ends[d.gradient.direction];
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, d.gradient.from);
    g.addColorStop(1, d.gradient.to);
    ctx.fillStyle = g;
  } else ctx.fillStyle = d.fill ?? "black";
  roundRect(ctx, d.x, d.y, d.w, d.h, d.r);
  ctx.fill();
}

/** One line, character by character when letters are spaced (canvas `letterSpacing` is not everywhere). */
function drawLine(
  ctx: CanvasRenderingContext2D,
  d: TextDraw,
  text: string,
  x: number,
  y: number,
  paint: (s: string, x: number, y: number) => void,
) {
  if (!d.spacing) {
    paint(text, x, y);
    return;
  }
  const chars = [...text];
  const width =
    chars.reduce((w, c) => w + ctx.measureText(c).width, 0) + d.spacing * (chars.length - 1);
  let cx = d.align === "left" ? x : d.align === "right" ? x - width : x - width / 2;
  const align = ctx.textAlign;
  ctx.textAlign = "left";
  for (const c of chars) {
    paint(c, cx, y);
    cx += ctx.measureText(c).width + d.spacing;
  }
  ctx.textAlign = align;
}

function drawText(ctx: CanvasRenderingContext2D, d: TextDraw) {
  if (d.box) {
    ctx.fillStyle = d.box.color;
    roundRect(ctx, d.box.x, d.box.y, d.box.w, d.box.h, d.box.r);
    ctx.fill();
  }
  ctx.font = d.font;
  ctx.textAlign = d.align;
  ctx.textBaseline = "top";
  ctx.shadowBlur = d.size * 0.18;
  ctx.shadowOffsetY = d.size * 0.05;
  for (const l of d.lines) {
    ctx.shadowColor = d.shadow ? "rgba(0, 0, 0, 0.55)" : "transparent";
    if (d.outline) {
      ctx.strokeStyle = d.outline;
      ctx.lineWidth = Math.max(1, d.size * 0.08);
      ctx.lineJoin = "round";
      drawLine(ctx, d, l.text, l.x, l.y, (s, x, y) => ctx.strokeText(s, x, y));
      // The fill on top must not cast a second shadow over the stroke.
      ctx.shadowColor = "transparent";
    }
    ctx.fillStyle = d.color;
    drawLine(ctx, d, l.text, l.x, l.y, (s, x, y) => ctx.fillText(s, x, y));
  }
}
