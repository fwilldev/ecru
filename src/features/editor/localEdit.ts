/**
 * Local edits (chat `local_edit` steps, validated in src-tauri/src/local_edit.rs): ordered ops become
 * one editor recipe (adjustments + crop/rotate/flip), an output size (resize) and overlays (logos,
 * text) drawn on top with a 2D canvas. `layout` is pure; `renderLocalEdit` runs it in the window.
 * WKWebView has no `ctx.filter`, so every pixel adjustment stays in the WebGL renderer.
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

export const FONTS = {
  archivo: '"Archivo Variable", "Archivo", system-ui, sans-serif',
  "jetbrains-mono": '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace',
  helvetica: "Helvetica, Arial, sans-serif",
  georgia: "Georgia, serif",
  times: '"Times New Roman", Times, serif',
  impact: 'Impact, "Arial Black", sans-serif',
} as const;
export type FontId = keyof typeof FONTS;

export interface TextOp {
  op: "text";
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
}

export interface OverlayOp {
  op: "overlay_image";
  asset: string;
  anchor?: Anchor;
  width_pct?: number;
  margin_pct?: number;
  opacity?: number;
}

export type LocalOp =
  | ({ op: "adjust" } & Partial<Adjust>)
  | { op: "crop"; aspect?: string; anchor?: Anchor; rect?: Crop }
  | { op: "rotate"; degrees: number }
  | { op: "flip"; axis: "h" | "v" }
  | { op: "resize"; max?: number; width?: number; height?: number }
  | OverlayOp
  | TextOp;

export const DEFAULTS = { textSize: 6, logoWidth: 20, margin: 3, maxWidth: 90 };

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
  box?: { x: number; y: number; w: number; h: number; r: number; color: string };
}

export interface RenderPlan {
  recipe: Recipe;
  /** Final size in pixels (after resize). */
  width: number;
  height: number;
  draws: (ImageDraw | TextDraw)[];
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
  `${o.weight === "bold" ? 700 : o.weight === "normal" ? 400 : (o.weight ?? 600)} ${px}px ${FONTS[o.font ?? "archivo"]}`;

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

  const draws: RenderPlan["draws"] = [];
  const short = Math.min(W, H);
  for (const o of ops) {
    if (o.op === "overlay_image") {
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
  return { recipe, width: W, height: H, draws };
}

function textDraw(
  o: TextOp,
  W: number,
  H: number,
  measure: (font: string, s: string) => number,
): TextDraw {
  const size = (H * (o.size_pct ?? DEFAULTS.textSize)) / 100;
  const font = fontOf(o, size);
  const pad = o.background ? (H * (o.padding_pct ?? 1.2)) / 100 : 0;
  const margin = (Math.min(W, H) * (o.margin_pct ?? DEFAULTS.margin)) / 100;
  const maxW = (W * (o.max_width_pct ?? DEFAULTS.maxWidth)) / 100 - 2 * pad;
  const lines = wrapText(o.text, maxW, (s) => measure(font, s));
  const lh = size * 1.2;
  const bw = Math.max(...lines.map((l) => measure(font, l))) + 2 * pad;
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
    box: o.background
      ? { x: bx, y: by, w: bw, h: bh, r: (H * (o.radius_pct ?? 0.8)) / 100, color: o.background }
      : undefined,
  };
}

/* Rendering (window only) */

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
}

/** Renders `ops` on the image at `sourceUrl`; `urlOf` gives the full-size URL of a logo asset. */
export async function renderLocalEdit(
  sourceUrl: string,
  ops: LocalOp[],
  urlOf: (id: string) => string | undefined,
): Promise<Rendered> {
  const res = await fetch(sourceUrl);
  if (!res.ok) throw new Error(`source: HTTP ${res.status}`);
  const file = await res.blob();
  if (file.type.startsWith("video/")) throw new Error("local edits work on images only");
  const local = URL.createObjectURL(file);
  const { bitmap } = await loadSource(local, WORK_MAX).finally(() => URL.revokeObjectURL(local));
  const logos: Record<string, HTMLImageElement> = {};
  for (const o of ops) {
    if (o.op !== "overlay_image" || logos[o.asset]) continue;
    const url = urlOf(o.asset);
    if (!url) throw new Error(`logo ${o.asset} not found`);
    logos[o.asset] = await loadImage(url);
  }
  await Promise.all(
    ops.flatMap((o) => (o.op === "text" ? [document.fonts.load(fontOf(o, 32), o.text)] : [])),
  ).catch(() => undefined);

  const out = document.createElement("canvas");
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("canvas");
  const sizes = Object.fromEntries(
    Object.entries(logos).map(([id, i]) => [
      id,
      { w: i.naturalWidth || 1, h: i.naturalHeight || 1 },
    ]),
  );
  const plan = layout(ops, bitmap.width, bitmap.height, sizes, (font, s) => {
    ctx.font = font;
    return ctx.measureText(s).width;
  });

  const gl = document.createElement("canvas");
  const r = new Renderer(gl);
  try {
    r.setSource(bitmap);
    const [gw, gh] = outputSize(r.width, r.height, plan.recipe.geometry);
    r.draw(plan.recipe, { width: gw, height: gh });
    out.width = plan.width;
    out.height = plan.height;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(gl, 0, 0, plan.width, plan.height);
  } finally {
    r.dispose(true);
    gl.width = gl.height = 0;
    bitmap.close();
  }
  for (const d of plan.draws) {
    ctx.save();
    const logo = d.kind === "image" ? logos[d.asset] : undefined;
    if (d.kind === "text") drawText(ctx, d);
    else if (logo) {
      ctx.globalAlpha = d.opacity;
      ctx.drawImage(logo, d.x, d.y, d.w, d.h);
    }
    ctx.restore();
  }
  const blob = await new Promise<Blob>((ok, fail) =>
    out.toBlob((b) => (b ? ok(b) : fail(new Error("encode"))), exportType(file.type), 0.95),
  );
  out.width = out.height = 0;
  return { blob, width: plan.width, height: plan.height, logos: Object.keys(logos) };
}

function drawText(ctx: CanvasRenderingContext2D, d: TextDraw) {
  if (d.box) {
    ctx.fillStyle = d.box.color;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(d.box.x, d.box.y, d.box.w, d.box.h, d.box.r);
    else ctx.rect(d.box.x, d.box.y, d.box.w, d.box.h);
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
      ctx.strokeText(l.text, l.x, l.y);
      // The fill on top must not cast a second shadow over the stroke.
      ctx.shadowColor = "transparent";
    }
    ctx.fillStyle = d.color;
    ctx.fillText(l.text, l.x, l.y);
  }
}
