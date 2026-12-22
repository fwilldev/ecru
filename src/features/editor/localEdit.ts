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

/** `justify` is for editor text; local edits draw it as `left`. */
export type TextAlign = "left" | "center" | "right" | "justify";

/** Character styles that can differ within one editor text. */
export interface CharLook {
  font?: FontId;
  weight?: "normal" | "bold" | number;
  italic?: boolean;
  size_pct?: number;
  color?: string;
  underline?: boolean;
  strike?: boolean;
  uppercase?: boolean;
  small_caps?: boolean;
  /** In em, before `h_scale`. */
  letter_spacing?: number;
  /** In em, up. */
  baseline_shift?: number;
  /** Width of the characters in %. */
  h_scale?: number;
}

/** A style run: UTF-16 offsets into `text`; only what differs from the layer's own style. */
export interface TextRun extends CharLook {
  start: number;
  end: number;
}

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
  align?: TextAlign;
  max_width_pct?: number;
  /** Multiple of the size (default 1.2). */
  line_height?: number;
  /** In em (−0.2 to 1). */
  letter_spacing?: number;
  uppercase?: boolean;
  /** Shrink until the text fits `max_width_pct` × `max_height_pct`, down to `min_size_pct`. */
  fit?: boolean;
}

/** Where a layer sits: an anchor or x/y in %, shifted by offsets (% of the image), rotated in degrees. */
export interface Placement {
  anchor?: Anchor;
  x_pct?: number;
  y_pct?: number;
  offset_x_pct?: number;
  offset_y_pct?: number;
  rotation?: number;
}

export interface TextOp extends TextLook, Placement {
  op: "text";
  id?: string;
  text: string;
  italic?: boolean;
  opacity?: number;
  /** Lines beyond this are cut, the last one ends with an ellipsis. */
  max_lines?: number;
  size_pct?: number;
  color?: string;
  font?: FontId;
  weight?: "normal" | "bold" | number;
  shadow?: boolean;
  outline?: string;
  background?: string;
  padding_pct?: number;
  radius_pct?: number;
  align?: TextAlign;
  max_width_pct?: number;
  margin_pct?: number;
  max_height_pct?: number;
  min_size_pct?: number;
  // Editor text (`text/layout.ts`). Local edits and templates never set these.
  /** Point text: lines break only where the text says so. */
  point?: boolean;
  /** Text box: its width, and its height (absent: as tall as the text), in % of the frame. */
  box_w_pct?: number;
  box_h_pct?: number;
  valign?: "top" | "middle" | "bottom";
  underline?: boolean;
  strike?: boolean;
  small_caps?: boolean;
  h_scale?: number;
  baseline_shift?: number;
  /** Extra space after a paragraph, in em. */
  paragraph_spacing?: number;
  runs?: TextRun[];
  /** Outline width in em, outside the letters (0.04 as in local edits). */
  outline_width?: number;
}

export interface OverlayOp extends Placement {
  op: "overlay_image";
  id?: string;
  asset: string;
  width_pct?: number;
  /** With a height the image fits a box (`fit`, default contain); else its own aspect. */
  height_pct?: number;
  fit?: "cover" | "contain";
  margin_pct?: number;
  opacity?: number;
  radius_pct?: number;
  mask?: "circle";
  border?: string;
  border_pct?: number;
  shadow?: boolean;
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

export interface ShapeOp extends Placement {
  op: "shape";
  id?: string;
  kind?: "rect" | "ellipse" | "line";
  w_pct: number;
  h_pct: number;
  stroke?: string;
  /** % of the short side. */
  stroke_pct?: number;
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

type Box = { x: number; y: number; w: number; h: number };

export interface ImageDraw {
  kind: "image";
  id?: string;
  asset: string;
  /** The layer's box (the image itself unless `img` says otherwise). */
  x: number;
  y: number;
  w: number;
  h: number;
  opacity: number;
  /** Where the image is drawn inside a fixed box (cover overflows and is clipped, contain fits). */
  img?: Box;
  r?: number;
  circle?: boolean;
  border?: { color: string; width: number };
  shadow?: boolean;
  rotation?: number;
}

export interface TextDraw {
  kind: "text";
  id?: string;
  /** The text block (lines and padding). */
  block?: Box;
  opacity?: number;
  rotation?: number;
  /** Lines were cut at `max_lines`. */
  cut?: boolean;
  /** `fit` could not make it fit, even at the smallest size. */
  unfit?: boolean;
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
  id?: string;
  shape?: "rect" | "ellipse" | "line";
  stroke?: { color: string; width: number };
  rotation?: number;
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

export const fontOf = (o: Pick<TextOp, "font" | "weight" | "italic">, px: number) =>
  `${o.italic ? "italic " : ""}${o.weight === "bold" ? 700 : o.weight === "normal" ? 400 : (o.weight ?? 600)} ${px}px ${fontStack(o.font)}`;

/** A layer's offsets in px. */
const offsetOf = (o: Placement, W: number, H: number): [number, number] => [
  (W * (o.offset_x_pct ?? 0)) / 100,
  (H * (o.offset_y_pct ?? 0)) / 100,
];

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
  for (const o of ops) {
    if (o.op === "shape") {
      draws.push(shapeDraw(o, W, H));
    } else if (o.op === "overlay_image") {
      const logo = logos[o.asset];
      if (logo) draws.push(imageDraw(o, W, H, logo));
    } else if (o.op === "text") {
      draws.push(textDraw(o, W, H, measure));
    }
  }
  return { recipe, width: W, height: H, frame, draws };
}

export function imageDraw(
  o: OverlayOp,
  W: number,
  H: number,
  logo: { w: number; h: number },
): ImageDraw {
  const short = Math.min(W, H);
  const w = (W * (o.width_pct ?? DEFAULTS.logoWidth)) / 100;
  const boxed = o.height_pct != null;
  const h = boxed ? (H * (o.height_pct ?? 0)) / 100 : (w * logo.h) / logo.w;
  const margin = (short * (o.margin_pct ?? DEFAULTS.margin)) / 100;
  const [dx, dy] = offsetOf(o, W, H);
  const [ax, ay] =
    o.x_pct != null && o.y_pct != null
      ? [(W * o.x_pct) / 100 - w / 2, (H * o.y_pct) / 100 - h / 2]
      : anchorBox(o.anchor ?? "bottom-right", W, H, w, h, margin);
  const [x, y] = [ax + dx, ay + dy];
  const d: ImageDraw = { kind: "image", asset: o.asset, x, y, w, h, opacity: o.opacity ?? 1 };
  if (o.id) d.id = o.id;
  if (boxed) {
    const k =
      (o.fit ?? "contain") === "cover"
        ? Math.max(w / logo.w, h / logo.h)
        : Math.min(w / logo.w, h / logo.h);
    const [iw, ih] = [logo.w * k, logo.h * k];
    d.img = { x: x + (w - iw) / 2, y: y + (h - ih) / 2, w: iw, h: ih };
  }
  if (o.radius_pct) d.r = (Math.min(w, h) * o.radius_pct) / 100;
  if (o.mask === "circle") d.circle = true;
  if (o.border) d.border = { color: o.border, width: (short * (o.border_pct ?? 0.6)) / 100 };
  if (o.shadow) d.shadow = true;
  if (o.rotation) d.rotation = o.rotation;
  return d;
}

export function shapeDraw(o: ShapeOp, W: number, H: number): ShapeDraw {
  const w = (W * o.w_pct) / 100;
  const h = (H * o.h_pct) / 100;
  const short = Math.min(W, H);
  const margin = (short * (o.margin_pct ?? 0)) / 100;
  const [dx, dy] = offsetOf(o, W, H);
  const [x, y] =
    o.x_pct != null && o.y_pct != null
      ? [(W * o.x_pct) / 100, (H * o.y_pct) / 100]
      : anchorBox(o.anchor ?? "center", W, H, w, h, margin);
  const d: ShapeDraw = {
    kind: "shape",
    x: x + dx,
    y: y + dy,
    w,
    h,
    r: Math.min((Math.min(w, h) * (o.radius_pct ?? 0)) / 100, Math.min(w, h) / 2),
    opacity: o.opacity ?? 1,
    fill: o.fill,
    gradient: o.gradient && { ...o.gradient, direction: o.gradient.direction ?? "bottom" },
  };
  if (o.id) d.id = o.id;
  if (o.kind && o.kind !== "rect") d.shape = o.kind;
  if (o.stroke || o.kind === "line")
    d.stroke = {
      color: o.stroke ?? o.fill ?? "white",
      width: Math.max(1, (short * (o.stroke_pct ?? 0.4)) / 100),
    };
  if (o.rotation) d.rotation = o.rotation;
  return d;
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
  let unfit = false;
  if (o.fit) {
    const words = text.split(/\s+/).filter(Boolean);
    const fits = () =>
      t.lines.length * t.lh <= maxH + 0.5 && words.every((w) => t.m(w) <= maxW + 0.5);
    while (!fits() && size * 0.95 >= minSize) {
      size *= 0.95;
      t = lineOf(size);
    }
    unfit = !fits();
  }
  const { font, spacing, lh } = t;
  let lines = t.lines;
  const cut = !!o.max_lines && lines.length > o.max_lines;
  if (cut) {
    lines = lines.slice(0, o.max_lines);
    let last = lines[lines.length - 1] ?? "";
    while (last.length > 1 && t.m(`${last}…`) > maxW) last = last.slice(0, -1);
    lines[lines.length - 1] = `${last.trimEnd()}…`;
  }
  const bw = Math.max(...lines.map((l) => t.m(l))) + 2 * pad;
  const bh = lines.length * lh + 2 * pad;
  const anchor = o.anchor ?? "bottom";
  const at: [number, number] | null =
    o.x_pct != null && o.y_pct != null ? [o.x_pct, o.y_pct] : null;
  const [dx, dy] = offsetOf(o, W, H);
  const [ax, ay] = at
    ? [(W * at[0]) / 100 - bw / 2, (H * at[1]) / 100 - bh / 2]
    : anchorBox(anchor, W, H, bw, bh, margin);
  const [bx, by] = [ax + dx, ay + dy];
  const ALIGN = ["left", "center", "right"] as const;
  const align =
    o.align === "justify"
      ? "left"
      : (o.align ?? (at ? "center" : (ALIGN[col(anchor)] ?? "center")));
  const lx = align === "left" ? bx + pad : align === "right" ? bx + bw - pad : bx + bw / 2;
  const d: TextDraw = {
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
    block: { x: bx, y: by, w: bw, h: bh },
  };
  if (o.id) d.id = o.id;
  if (o.opacity != null && o.opacity < 1) d.opacity = o.opacity;
  if (o.rotation) d.rotation = o.rotation;
  if (cut) d.cut = true;
  if (unfit) d.unfit = true;
  return d;
}

export function loadImage(url: string): Promise<HTMLImageElement> {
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

export const measurer = (ctx: CanvasRenderingContext2D) => (font: string, s: string) => {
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
  const { bitmap } = await loadSource(file, WORK_MAX);
  const out = await renderOn(bitmap, ops, urlOf, {
    previewMax,
    type: previewMax ? "image/png" : exportType(file.type),
  });
  return out;
}

/** Text colour and what lies behind a text layer, read from the canvas right before it is drawn. */
export interface TextSample {
  fg: [number, number, number];
  bg: [number, number, number];
  /** Spread of the luminance behind the text (0…1): high means a busy area. */
  spread: number;
}

/** Renders `ops` on a decoded image (closed afterwards). */
async function renderOn(
  bitmap: ImageBitmap,
  ops: LocalOp[],
  urlOf: (id: string) => string | undefined,
  opts: { previewMax?: number; type: string; sample?: Record<string, TextSample> },
): Promise<Rendered & { plan: RenderPlan }> {
  let logos: Record<string, HTMLImageElement>;
  let missingFonts: string[];
  try {
    logos = await loadLogos(ops, urlOf);
    missingFonts = await loadFonts(ops);
  } catch (e) {
    bitmap.close();
    throw e;
  }
  const out = document.createElement("canvas");
  const ctx = context2d(out);
  const full = layout(ops, bitmap.width, bitmap.height, sizesOf(logos), measurer(ctx));
  const k = opts.previewMax ? Math.min(1, opts.previewMax / Math.max(full.width, full.height)) : 1;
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
  drawLayers(ctx, plan, logos, opts.sample);
  const blob = await new Promise<Blob>((ok, fail) =>
    out.toBlob(
      (b) => (b ? ok(b) : fail(new Error("encode"))),
      opts.type,
      opts.type === "image/jpeg" && opts.previewMax ? 0.85 : 0.95,
    ),
  );
  out.width = out.height = 0;
  return {
    blob,
    width: plan.width,
    height: plan.height,
    logos: Object.keys(logos),
    missingFonts,
    plan: full,
  };
}

/** The first frame of a video as a bitmap (previews of layers on a clip). */
async function firstFrame(url: string): Promise<ImageBitmap> {
  const v = document.createElement("video");
  v.crossOrigin = "anonymous";
  v.muted = true;
  v.preload = "auto";
  v.playsInline = true;
  await new Promise<void>((ok, fail) => {
    v.onloadeddata = () => ok();
    v.onerror = () => fail(new Error("the video could not be read"));
    v.src = url;
  });
  await new Promise<void>((ok) => {
    v.onseeked = () => ok();
    v.currentTime = Math.min(0.1, (v.duration || 1) / 2);
  });
  const c = document.createElement("canvas");
  c.width = v.videoWidth;
  c.height = v.videoHeight;
  context2d(c).drawImage(v, 0, 0);
  const b = await createImageBitmap(c);
  v.removeAttribute("src");
  v.load();
  c.width = c.height = 0;
  return b;
}

export interface DesignPreview {
  /** JPEG data URL. */
  image: string;
  layout: DesignReport;
  missingFonts: string[];
}

/**
 * A draft rendered for the chat LLM (`preview_design`): the source (a video's first frame) with the
 * ops, as a small JPEG, plus the layout report. Free; nothing is saved.
 */
export async function previewDesign(
  sourceUrl: string,
  ops: LocalOp[],
  urlOf: (id: string) => string | undefined,
  max: number,
): Promise<DesignPreview> {
  const res = await fetch(sourceUrl);
  if (!res.ok) throw new Error(`source: HTTP ${res.status}`);
  const file = await res.blob();
  const bitmap = file.type.startsWith("video/")
    ? await firstFrame(sourceUrl)
    : (await loadSource(file, WORK_MAX)).bitmap;
  const sample: Record<string, TextSample> = {};
  const out = await renderOn(bitmap, ops, urlOf, { previewMax: max, type: "image/jpeg", sample });
  const image = await new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => fail(r.error ?? new Error("read"));
    r.readAsDataURL(out.blob);
  });
  return { image, layout: designReport(out.plan, sample), missingFonts: out.missingFonts };
}

const pct = (n: number, of: number) => Math.round((n / of) * 1000) / 10;

/** sRGB colour → relative luminance (WCAG). */
export function luminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio of two colours (1 … 21). */
export function contrast(a: [number, number, number], b: [number, number, number]): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

export interface LayerReport {
  id: string;
  op: "text" | "overlay_image" | "shape";
  /** Box in output pixels and in % of the output. */
  box: Box;
  box_pct: Box;
  lines?: string[];
  size_pct?: number;
  contrast?: number;
  busy?: boolean;
  overlaps?: string[];
  problems?: string[];
}

export interface DesignReport {
  width: number;
  height: number;
  layers: LayerReport[];
}

const boxOf = (d: RenderPlan["draws"][number]): Box =>
  d.kind === "text" ? (d.block ?? { x: 0, y: 0, w: 0, h: 0 }) : { x: d.x, y: d.y, w: d.w, h: d.h };

const area = (b: Box) => Math.max(0, b.w) * Math.max(0, b.h);
function overlap(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * What the LLM needs to judge a layout without seeing it: every layer's box, text lines and size,
 * text that is cut or does not fit, layers partly outside the image, overlapping text and images,
 * and the contrast and busyness behind text (from `sample`, read while rendering).
 */
export function designReport(
  plan: RenderPlan,
  sample: Record<string, TextSample> = {},
): DesignReport {
  const { width: W, height: H } = plan;
  const layers: LayerReport[] = plan.draws.map((d, i) => {
    const box = boxOf(d);
    const id = d.id ?? `${d.kind}-${i + 1}`;
    const r: LayerReport = {
      id,
      op: d.kind === "image" ? "overlay_image" : d.kind,
      box: {
        x: Math.round(box.x),
        y: Math.round(box.y),
        w: Math.round(box.w),
        h: Math.round(box.h),
      },
      box_pct: { x: pct(box.x, W), y: pct(box.y, H), w: pct(box.w, W), h: pct(box.h, H) },
    };
    const problems: string[] = [];
    const slack = 0.01 * Math.min(W, H);
    if (box.x < -slack || box.y < -slack || box.x + box.w > W + slack || box.y + box.h > H + slack)
      problems.push("partly outside the image");
    if (d.kind === "text") {
      r.lines = d.lines.map((l) => l.text);
      r.size_pct = pct(d.size, H);
      if (d.unfit) problems.push("does not fit its box even at the smallest size");
      if (d.cut) problems.push("text cut at max_lines");
      if (d.size < 0.015 * H) problems.push("very small text");
      const s = sample[id];
      if (s) {
        r.contrast = Math.round(contrast(s.fg, s.bg) * 10) / 10;
        r.busy = s.spread > 0.18;
        const backed = !!d.box || !!d.outline;
        if (!backed && r.contrast < 3 && !d.shadow)
          problems.push("weak contrast against the area behind it");
        else if (!backed && r.contrast < 2) problems.push("weak contrast even with the shadow");
        if (!backed && r.busy) problems.push("busy area behind the text");
      }
    }
    if (problems.length) r.problems = problems;
    return r;
  });
  const solid = plan.draws.map((d) => d.kind !== "shape");
  layers.forEach((a, i) => {
    if (!solid[i]) return;
    const hits = layers.filter((b, j) => {
      if (j === i || !solid[j]) return false;
      const o = overlap(a.box, b.box);
      return o > 0.05 * Math.min(area(a.box), area(b.box));
    });
    if (hits.length) a.overlaps = hits.map((b) => b.id);
  });
  return { width: W, height: H, layers };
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
          block: d.block && { x: s(d.block.x), y: s(d.block.y), w: s(d.block.w), h: s(d.block.h) },
        };
      if (d.kind === "shape")
        return {
          ...d,
          x: s(d.x),
          y: s(d.y),
          w: s(d.w),
          h: s(d.h),
          r: s(d.r),
          stroke: d.stroke && { ...d.stroke, width: Math.max(1, s(d.stroke.width)) },
        };
      return {
        ...d,
        x: s(d.x),
        y: s(d.y),
        w: s(d.w),
        h: s(d.h),
        img: d.img && { x: s(d.img.x), y: s(d.img.y), w: s(d.img.w), h: s(d.img.h) },
        r: d.r && s(d.r),
        border: d.border && { ...d.border, width: Math.max(1, s(d.border.width)) },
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
  sample?: Record<string, TextSample>,
) {
  plan.draws.forEach((d, i) => {
    if (sample && d.kind === "text" && d.block)
      sample[d.id ?? `text-${i + 1}`] = sampleText(ctx, d, plan.width, plan.height);
    ctx.save();
    if (d.rotation) {
      const b = boxOf(d);
      const [cx, cy] = [b.x + b.w / 2, b.y + b.h / 2];
      ctx.translate(cx, cy);
      ctx.rotate((d.rotation * Math.PI) / 180);
      ctx.translate(-cx, -cy);
    }
    const logo = d.kind === "image" ? logos[d.asset] : undefined;
    if (d.kind === "text") drawText(ctx, d);
    else if (d.kind === "shape") drawShape(ctx, d);
    else if (logo) drawImageLayer(ctx, d, logo);
    ctx.restore();
  });
}

/** Mean colour and luminance spread of the canvas behind a text block, and the text colour. */
function sampleText(ctx: CanvasRenderingContext2D, d: TextDraw, W: number, H: number): TextSample {
  const b = d.block ?? { x: 0, y: 0, w: W, h: H };
  const x = Math.max(0, Math.floor(b.x));
  const y = Math.max(0, Math.floor(b.y));
  const w = Math.max(1, Math.min(W - x, Math.ceil(b.w)));
  const h = Math.max(1, Math.min(H - y, Math.ceil(b.h)));
  const px = ctx.getImageData(x, y, w, h).data;
  let [r, g, bl, n] = [0, 0, 0, 0];
  const lums: number[] = [];
  const step = Math.max(1, Math.floor((w * h) / 4000)) * 4;
  for (let i = 0; i < px.length; i += step) {
    const c: [number, number, number] = [px[i] ?? 0, px[i + 1] ?? 0, px[i + 2] ?? 0];
    r += c[0];
    g += c[1];
    bl += c[2];
    n++;
    lums.push(luminance(c));
  }
  const mean = lums.reduce((a, v) => a + v, 0) / Math.max(1, lums.length);
  const spread = Math.sqrt(
    lums.reduce((a, v) => a + (v - mean) ** 2, 0) / Math.max(1, lums.length),
  );
  ctx.save();
  ctx.fillStyle = d.color;
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(String(ctx.fillStyle));
  ctx.restore();
  const fg: [number, number, number] = m
    ? [parseInt(m[1] ?? "ff", 16), parseInt(m[2] ?? "ff", 16), parseInt(m[3] ?? "ff", 16)]
    : [255, 255, 255];
  const k = Math.max(1, n);
  return { fg, bg: [r / k, g / k, bl / k], spread };
}

function layerPath(ctx: CanvasRenderingContext2D, d: ImageDraw) {
  ctx.beginPath();
  if (d.circle) ctx.ellipse(d.x + d.w / 2, d.y + d.h / 2, d.w / 2, d.h / 2, 0, 0, Math.PI * 2);
  else if (d.r && ctx.roundRect) ctx.roundRect(d.x, d.y, d.w, d.h, d.r);
  else ctx.rect(d.x, d.y, d.w, d.h);
}

/** A logo or photo: plain (alpha kept, shadow follows it), or clipped to its box, circle or radius. */
export function drawImageLayer(
  ctx: CanvasRenderingContext2D,
  d: ImageDraw,
  img: CanvasImageSource,
) {
  ctx.globalAlpha = d.opacity;
  const at = d.img ?? d;
  const clipped = !!d.circle || !!d.r || (!!d.img && (d.img.w > d.w + 0.5 || d.img.h > d.h + 0.5));
  if (d.shadow) {
    ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
    ctx.shadowBlur = Math.min(d.w, d.h) * 0.08;
    ctx.shadowOffsetY = Math.min(d.w, d.h) * 0.03;
  }
  if (!clipped) {
    ctx.drawImage(img, at.x, at.y, at.w, at.h);
  } else {
    if (d.shadow) {
      // The shadow of the clip shape, drawn once; the clipped image then sits on it.
      ctx.fillStyle = "black";
      layerPath(ctx, d);
      ctx.fill();
      ctx.shadowColor = "transparent";
    }
    ctx.save();
    layerPath(ctx, d);
    ctx.clip();
    ctx.drawImage(img, at.x, at.y, at.w, at.h);
    ctx.restore();
  }
  if (d.border) {
    ctx.shadowColor = "transparent";
    ctx.strokeStyle = d.border.color;
    ctx.lineWidth = d.border.width;
    layerPath(ctx, d);
    ctx.stroke();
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

export function drawShape(ctx: CanvasRenderingContext2D, d: ShapeDraw) {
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
  if (d.shape === "line") {
    ctx.beginPath();
    ctx.moveTo(d.x, d.y);
    ctx.lineTo(d.x + d.w, d.y + d.h);
    ctx.lineCap = "round";
  } else if (d.shape === "ellipse") {
    ctx.beginPath();
    ctx.ellipse(d.x + d.w / 2, d.y + d.h / 2, d.w / 2, d.h / 2, 0, 0, Math.PI * 2);
  } else roundRect(ctx, d.x, d.y, d.w, d.h, d.r);
  if (d.shape !== "line" && (d.fill || d.gradient)) ctx.fill();
  if (d.stroke) {
    ctx.strokeStyle = d.stroke.color;
    ctx.lineWidth = d.stroke.width;
    ctx.stroke();
  }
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

export function drawText(ctx: CanvasRenderingContext2D, d: TextDraw) {
  if (d.opacity != null) ctx.globalAlpha = d.opacity;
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
