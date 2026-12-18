/**
 * PSD import and export through ag-psd (MIT). What maps: layer tree and groups, pixels, names,
 * visibility, opacity, the 16 blend modes, clipping, layer masks (position, disabled, density,
 * feather), the four layer effects, and the adjustment layers invert, posterize, threshold, levels
 * and curves. What does not: text and shape layers export as pixels; perspective, liquify and
 * filters are baked into the exported pixels; other adjustment layers (basic, HSL, colour balance,
 * black and white, LUT) are left out of the PSD; effect spread; on import, Photoshop's other
 * adjustment layers, smart objects and vector masks (their rendered pixels are used where the file
 * has them). `lost` lists what was dropped so the UI can say so.
 */
import {
  readPsd,
  writePsd,
  type BlendMode as PsdBlend,
  type Layer as PsdLayer,
  type Psd,
} from "ag-psd";
import type { BlendMode } from "./compositor/blend";
import type { Adjustment, CurvePoint } from "./adjustments";
import { IDENTITY_CURVE, defaultAdjustment } from "./adjustments";
import {
  DOC_VERSION,
  adjustmentLayer,
  defaultEffect,
  groupLayer,
  identity,
  newId,
  rasterLayer,
  type Effect,
  type EditorDocument,
  type Layer,
  type LayerMask,
} from "./document";
import type { Ctx } from "./actions";
import { ctx2d, maskId } from "./pixels";
import { BLACK } from "./colors";

const TO_PSD: Record<BlendMode, PsdBlend> = {
  normal: "normal",
  multiply: "multiply",
  screen: "screen",
  overlay: "overlay",
  soft_light: "soft light",
  hard_light: "hard light",
  darken: "darken",
  lighten: "lighten",
  color_dodge: "color dodge",
  color_burn: "color burn",
  difference: "difference",
  exclusion: "exclusion",
  hue: "hue",
  saturation: "saturation",
  color: "color",
  luminosity: "luminosity",
};
const FROM_PSD = new Map<string, BlendMode>(
  Object.entries(TO_PSD).map(([k, v]) => [v, k as BlendMode]),
);

export type Lost = "adjustment" | "blend" | "text" | "smart" | "spread" | "warp";

const canvasOf = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
};

const rgbOf = (hex: string) => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
  return {
    r: parseInt(m?.[1] ?? "0", 16),
    g: parseInt(m?.[2] ?? "0", 16),
    b: parseInt(m?.[3] ?? "0", 16),
  };
};
const hexOf = (c: unknown) => {
  const o = (c ?? {}) as Record<string, number>;
  if (typeof o.r !== "number") return null;
  return `#${[o.r, o.g ?? 0, o.b ?? 0].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
};
const px = (value: number) => ({ units: "Pixels" as const, value });
const unit = (v: unknown, fallback: number) => {
  const o = v as { value?: number } | undefined;
  return typeof o?.value === "number" ? o.value : fallback;
};

/** Smallest rectangle with alpha > 0 (null when empty). */
function alphaBounds(c: HTMLCanvasElement) {
  const { width: w, height: h } = c;
  const d = ctx2d(c).getImageData(0, 0, w, h).data;
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if ((d[(y * w + x) * 4 + 3] ?? 0) > 0) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

function crop(c: HTMLCanvasElement, r: { x: number; y: number; w: number; h: number }) {
  const out = canvasOf(r.w, r.h);
  ctx2d(out).drawImage(c, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  return out;
}

const curveOut = (pts: CurvePoint[]) => pts.map(([input, output]) => ({ input, output }));
const curveIn = (pts: { input: number; output: number }[] | undefined): CurvePoint[] =>
  pts && pts.length >= 2 ? pts.map((p) => [p.input, p.output]) : IDENTITY_CURVE;

function adjustmentOut(a: Adjustment): PsdLayer["adjustment"] | null {
  switch (a.type) {
    case "invert":
      return { type: "invert" };
    case "posterize":
      return { type: "posterize", levels: a.levels };
    case "threshold":
      return { type: "threshold", level: a.level };
    case "levels":
      return {
        type: "levels",
        channels: [
          {
            shadowInput: a.inBlack,
            highlightInput: a.inWhite,
            shadowOutput: a.outBlack,
            highlightOutput: a.outWhite,
            midtoneInput: a.gamma,
          },
        ],
      };
    case "curves":
      return { type: "curves", channels: [a.rgb, a.r, a.g, a.b].map(curveOut) };
    default:
      return null;
  }
}

function adjustmentIn(a: NonNullable<PsdLayer["adjustment"]>): Adjustment | null {
  switch (a.type) {
    case "invert":
      return { type: "invert" };
    case "posterize":
      return { type: "posterize", levels: Math.min(255, Math.max(2, a.levels ?? 4)) };
    case "threshold":
      return { type: "threshold", level: Math.min(255, Math.max(1, a.level ?? 128)) };
    case "levels": {
      const c = a.channels?.[0];
      const d = defaultAdjustment("levels");
      return c
        ? {
            type: "levels",
            inBlack: c.shadowInput,
            inWhite: Math.max(c.shadowInput + 2, c.highlightInput),
            gamma: c.midtoneInput,
            outBlack: c.shadowOutput,
            outWhite: c.highlightOutput,
          }
        : d;
    }
    case "curves": {
      const ch = a.channels ?? [];
      return {
        type: "curves",
        rgb: curveIn(ch[0]),
        r: curveIn(ch[1]),
        g: curveIn(ch[2]),
        b: curveIn(ch[3]),
      };
    }
    default:
      return null;
  }
}

function effectsOut(list: Effect[] | undefined, lost: Set<Lost>): PsdLayer["effects"] | undefined {
  const on = (list ?? []).filter((e) => e.enabled);
  if (!on.length) return undefined;
  if (on.some((e) => e.spread > 0)) lost.add("spread");
  const of = (t: Effect["type"]) => on.filter((e) => e.type === t);
  const fx: NonNullable<PsdLayer["effects"]> = {};
  const shadows = of("drop_shadow");
  if (shadows.length)
    fx.dropShadow = shadows.map((e) => ({
      enabled: true,
      color: rgbOf(e.color),
      opacity: e.opacity,
      angle: e.angle,
      distance: px(e.distance),
      size: px(e.size),
      blendMode: "multiply",
    }));
  const glow = of("outer_glow")[0];
  if (glow)
    fx.outerGlow = {
      enabled: true,
      color: rgbOf(glow.color),
      opacity: glow.opacity,
      size: px(glow.size),
      blendMode: "screen",
    };
  const strokes = of("stroke");
  if (strokes.length)
    fx.stroke = strokes.map((e) => ({
      enabled: true,
      position: "outside",
      fillType: "color",
      size: px(e.size),
      color: rgbOf(e.color),
      opacity: e.opacity,
      blendMode: "normal",
    }));
  const fills = of("color_overlay");
  if (fills.length)
    fx.solidFill = fills.map((e) => ({
      enabled: true,
      color: rgbOf(e.color),
      opacity: e.opacity,
      blendMode: "normal",
    }));
  return fx;
}

function effectsIn(fx: PsdLayer["effects"]): Effect[] | undefined {
  if (!fx || fx.disabled) return undefined;
  const out: Effect[] = [];
  const base = (
    type: Effect["type"],
    e: { enabled?: boolean; color?: unknown; opacity?: number },
  ) => ({
    ...defaultEffect(type),
    enabled: e.enabled !== false,
    color: hexOf(e.color) ?? defaultEffect(type).color,
    opacity: typeof e.opacity === "number" ? e.opacity : defaultEffect(type).opacity,
  });
  for (const e of fx.dropShadow ?? [])
    out.push({
      ...base("drop_shadow", e),
      angle: e.angle ?? 120,
      distance: unit(e.distance, 10),
      size: unit(e.size, 10),
    });
  if (fx.outerGlow)
    out.push({ ...base("outer_glow", fx.outerGlow), size: unit(fx.outerGlow.size, 10) });
  for (const e of fx.stroke ?? []) out.push({ ...base("stroke", e), size: unit(e.size, 3) });
  for (const e of fx.solidFill ?? []) out.push(base("color_overlay", e));
  return out.length ? out : undefined;
}

/** The layer's mask as a PSD mask (inverted pixels baked; outside the rectangle reveals). */
function maskOut(c: Ctx, l: Layer): PsdLayer["mask"] | undefined {
  const m = l.mask;
  const mc = m && c.pixels.canvas(maskId(l.id));
  if (!m || !mc) return undefined;
  const canvas = canvasOf(m.w, m.h);
  const ctx = ctx2d(canvas);
  ctx.drawImage(mc, 0, 0, m.w, m.h);
  if (m.invert) {
    const img = ctx.getImageData(0, 0, m.w, m.h);
    for (let i = 0; i < img.data.length; i += 4)
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255 - (img.data[i] ?? 0);
    ctx.putImageData(img, 0, 0);
  }
  return {
    canvas,
    left: m.x,
    top: m.y,
    right: m.x + m.w,
    bottom: m.y + m.h,
    defaultColor: m.invert ? 0 : 255,
    disabled: !m.enabled,
    userMaskDensity: Math.round(m.density * 255),
    userMaskFeather: m.feather,
  };
}

/** The document as a PSD file (layered; plus the flattened composite Photoshop shows first). */
export function exportPsd(c: Ctx, doc: EditorDocument): { bytes: ArrayBuffer; lost: Set<Lost> } {
  const lost = new Set<Lost>();
  const one = (l: Layer): PsdLayer | null => {
    const common: PsdLayer = {
      name: l.name || l.kind,
      hidden: !l.visible,
      opacity: l.opacity,
      blendMode: TO_PSD[l.blend],
      clipping: l.clip,
    };
    const mask = maskOut(c, l);
    if (mask) common.mask = mask;
    if (l.kind === "group") {
      const children = l.children.map(one).filter((x): x is PsdLayer => !!x);
      return { ...common, opened: !l.collapsed, children };
    }
    if (l.kind === "adjustment") {
      const adjustment = adjustmentOut(l.adjust);
      if (!adjustment) {
        lost.add("adjustment");
        return null;
      }
      return { ...common, adjustment };
    }
    if (l.kind === "text" || l.kind === "shape") lost.add("text");
    if (l.transform.quad || l.liquify) lost.add("warp");
    const solo: Layer = { ...l, opacity: 1, blend: "normal", clip: false, visible: true };
    delete solo.mask;
    delete solo.effects;
    const full = c.comp.exportCanvas({ ...doc, layers: [solo] });
    const r = alphaBounds(full);
    const effects = effectsOut(l.effects, lost);
    if (!r) return { ...common, ...(effects ? { effects } : {}) };
    return {
      ...common,
      left: r.x,
      top: r.y,
      right: r.x + r.w,
      bottom: r.y + r.h,
      canvas: crop(full, r),
      ...(effects ? { effects } : {}),
    };
  };
  const psd: Psd = {
    width: doc.width,
    height: doc.height,
    children: doc.layers.map(one).filter((x): x is PsdLayer => !!x),
    canvas: c.comp.exportCanvas(doc),
  };
  return { bytes: writePsd(psd, { generateThumbnail: false }), lost };
}

export interface PsdImport {
  doc: EditorDocument;
  /** Pixel files of the new document (file id → PNG canvas). */
  files: Map<string, HTMLCanvasElement>;
  lost: Set<Lost>;
}

/** Reads a PSD into an editor document with its pixel files (not yet stored). */
export function importPsd(buffer: ArrayBuffer): PsdImport {
  const psd = readPsd(buffer);
  const W = Math.max(1, psd.width);
  const H = Math.max(1, psd.height);
  const files = new Map<string, HTMLCanvasElement>();
  const lost = new Set<Lost>();
  const maskIn = (id: string, m: PsdLayer["mask"]): LayerMask | undefined => {
    if (!m?.canvas) return undefined;
    const left = m.left ?? 0;
    const top = m.top ?? 0;
    // Photoshop hides outside a mask whose default colour is black: make the mask canvas-sized.
    const whole = (m.defaultColor ?? 255) < 128;
    const x = whole ? 0 : left;
    const y = whole ? 0 : top;
    const w = whole ? W : m.canvas.width;
    const h = whole ? H : m.canvas.height;
    const canvas = canvasOf(w, h);
    const ctx = ctx2d(canvas);
    if (whole) {
      ctx.fillStyle = BLACK;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.drawImage(m.canvas, left - x, top - y);
    const file = `${id}.mask`;
    files.set(file, canvas);
    return {
      ref: { file },
      x,
      y,
      w,
      h,
      enabled: !m.disabled,
      invert: false,
      feather: Math.min(250, m.userMaskFeather ?? 0),
      density: typeof m.userMaskDensity === "number" ? m.userMaskDensity / 255 : 1,
      linked: m.positionRelativeToLayer !== false,
    };
  };
  const one = (p: PsdLayer): Layer | null => {
    const id = newId();
    const blend = FROM_PSD.get(p.blendMode ?? "normal");
    if (!blend && p.blendMode && p.blendMode !== "pass through") lost.add("blend");
    let l: Layer | null = null;
    if (p.children) {
      l = groupLayer(
        p.name ?? "",
        p.children.map(one).filter((x): x is Layer => !!x),
        W,
        H,
      );
      if (p.opened === false) l.collapsed = true;
    } else if (p.adjustment) {
      const a = adjustmentIn(p.adjustment);
      if (!a) {
        lost.add("adjustment");
        return null;
      }
      l = adjustmentLayer(p.name ?? "", a, W, H);
    } else if (p.canvas && p.canvas.width > 0 && p.canvas.height > 0) {
      if (p.text) lost.add("text");
      if (p.placedLayer) lost.add("smart");
      const w = p.canvas.width;
      const h = p.canvas.height;
      files.set(id, p.canvas);
      l = rasterLayer(p.name ?? "", { file: id }, w, h, {
        ...identity(w, h),
        x: (p.left ?? 0) + w / 2,
        y: (p.top ?? 0) + h / 2,
      });
    } else return null;
    l = {
      ...l,
      id,
      visible: !p.hidden,
      opacity: p.opacity ?? 1,
      blend: blend ?? "normal",
      clip: !!p.clipping,
    };
    const mask = maskIn(id, p.mask);
    if (mask) l.mask = mask;
    const effects = effectsIn(p.effects);
    if (effects) l.effects = effects;
    return l;
  };
  let layers = (psd.children ?? []).map(one).filter((x): x is Layer => !!x);
  if (!layers.length && psd.canvas) {
    const id = newId();
    files.set(id, psd.canvas);
    layers = [{ ...rasterLayer("Background", { file: id }, W, H), id }];
  }
  return { doc: { v: DOC_VERSION, width: W, height: H, layers, seed: 1 }, files, lost };
}
