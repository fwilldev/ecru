/**
 * The editor document (`EditorDocument` v1): canvas size and a layer tree (bottom to top). Pixel data
 * is never inline: raster layers, masks and LUT files reference a library asset (`{asset}`) or a file
 * in the document's folder in the app data dir (`{file}`). `parseDocument` clamps, fills defaults and
 * drops unknown keys like `parseRecipe`, so older documents keep opening when fields are added.
 */
import { BLEND_MODES, type BlendMode } from "./compositor/blend";
import { parseAdjustment, parseFilter, type Adjustment, type Filter } from "./adjustments";
import type { ShapeOp, TextOp } from "./localEdit";
import { cleanText } from "./text/style";
import { BLACK, GLOW, PINK } from "./colors";

/** v2 (P4) adds layer effects, perspective quads, liquify fields, guides and linked masks. */
export const DOC_VERSION = 2;
/** Longest canvas side; the same limit as the classic editor's `WORK_MAX`. */
export const DOC_MAX = 8192;

export type PixelRef = { asset: string } | { file: string };

export const LAYER_KINDS = [
  "raster",
  "adjustment",
  "text",
  "shape",
  "group",
  "generative",
] as const;
export type LayerKind = (typeof LAYER_KINDS)[number];

/**
 * Where a layer's content sits: flipped in its own space, scaled, rotated clockwise (degrees) about
 * its centre, with that centre at (x, y) in canvas pixels (`compositor/transform.ts › layerMatrix`).
 * Content the size of the canvas at identity: centre of the canvas, scale 1.
 */
export interface Transform {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  flipH: boolean;
  flipV: boolean;
  /**
   * Distort / perspective: where the content's corners (top-left, top-right, bottom-right,
   * bottom-left) land in content pixels before the transform above. Absent = the plain rectangle.
   */
  quad?: [number, number][];
}

/**
 * A layer mask in canvas space (it stays put when its layer moves): 8-bit pixels at (x, y), `w`×`h`;
 * outside its rectangle the mask reveals. White reveals, black hides.
 */
export interface LayerMask {
  ref: PixelRef;
  x: number;
  y: number;
  w: number;
  h: number;
  enabled: boolean;
  invert: boolean;
  /** Blur radius in canvas pixels. */
  feather: number;
  /** 0…1: how strongly black hides. */
  density: number;
  /** Moves with its layer (Photoshop's default); unlinked masks stay put. */
  linked: boolean;
}

export const EFFECT_TYPES = ["drop_shadow", "outer_glow", "stroke", "color_overlay"] as const;
export type EffectType = (typeof EFFECT_TYPES)[number];

/**
 * A layer effect (layer style), drawn by the compositor around or over the layer's pixels. Sizes
 * are canvas pixels; `angle` is where the light comes from (degrees, Photoshop's convention).
 */
export interface Effect {
  type: EffectType;
  enabled: boolean;
  color: string;
  /** 0…1 */
  opacity: number;
  /** Blur (shadow, glow) or width (stroke). */
  size: number;
  /** Shadow offset. */
  distance: number;
  angle: number;
  /** 0…100: how much of the size is solid before it fades (shadow, glow). */
  spread: number;
}

export const defaultEffect = (type: EffectType): Effect => ({
  type,
  enabled: true,
  color: type === "outer_glow" ? GLOW : type === "color_overlay" ? PINK : BLACK,
  opacity: type === "drop_shadow" ? 0.6 : type === "outer_glow" ? 0.75 : 1,
  size: type === "stroke" ? 3 : 12,
  distance: type === "drop_shadow" ? 10 : 0,
  angle: 120,
  spread: 0,
});

/**
 * Liquify: a displacement field over the layer's content (`w`×`h` cells of two floats, content
 * pixels), stored as a raw `Float32Array` file of the document. A content point q shows the
 * unwarped content at q + d(q).
 */
export interface LiquifyRef {
  file: string;
  w: number;
  h: number;
}

interface LayerBase {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  /** 0…1 */
  opacity: number;
  blend: BlendMode;
  transform: Transform;
  mask?: LayerMask;
  /** Clipped to the nearest unclipped layer below (its alpha limits this one). */
  clip: boolean;
  /** Non-destructive filters on the layer's own pixels, in order. */
  filters: Filter[];
  /** Layer styles (shadow, glow, stroke, colour overlay); absent = none. */
  effects?: Effect[];
  /** Liquify field of the layer's content (pixel-bearing layers). */
  liquify?: LiquifyRef;
}

/**
 * Overlay look of a placed image (chat `overlay_image`): the layer's `w`×`h` is then the box, and the
 * image is drawn at `img` inside it (cover overflows and is clipped), with radius, circle, border and
 * shadow as local edits draw them.
 */
export interface ImageLook {
  img?: { x: number; y: number; w: number; h: number };
  radius?: number;
  circle?: boolean;
  border?: { color: string; width: number };
  shadow?: boolean;
}

export interface RasterLayer extends LayerBase {
  kind: "raster";
  pixels: PixelRef;
  w: number;
  h: number;
  look?: ImageLook;
}

export interface AdjustmentLayer extends LayerBase {
  kind: "adjustment";
  adjust: Adjustment;
}

/** Text and shapes keep the local-edit ops; `frame` is the box their percentages refer to. */
export interface TextLayer extends LayerBase {
  kind: "text";
  text: TextOp;
  frame: { w: number; h: number };
  /**
   * Where the text sits in the frame. With it the layer's content is only the text and a margin
   * (`textRect`); without it (chat designs, older documents, liquified text) it is the whole frame.
   */
  block?: { x: number; y: number; w: number; h: number };
}

export interface ShapeLayer extends LayerBase {
  kind: "shape";
  shape: ShapeOp;
  frame: { w: number; h: number };
}

export interface GroupLayer extends LayerBase {
  kind: "group";
  children: Layer[];
  /** Panel state only. */
  collapsed?: boolean;
}

/** A generated result (P2): the settings that made it plus its pixels and the other variants. */
export interface Generation {
  action: string;
  prompt: string;
  provider: string;
  model: string;
  seed: number | null;
  params: Record<string, unknown>;
  region: { x: number; y: number; w: number; h: number };
  variants: PixelRef[];
  chosen: number;
  jobIds: string[];
  /** The area the model repainted (coverage at region size), for regenerating. */
  mask?: PixelRef;
}

export interface GenerativeLayer extends LayerBase {
  kind: "generative";
  gen: Generation;
  pixels: PixelRef;
  w: number;
  h: number;
}

export type Layer =
  RasterLayer | AdjustmentLayer | TextLayer | ShapeLayer | GroupLayer | GenerativeLayer;

export interface Guide {
  axis: "x" | "y";
  /** Canvas pixels. */
  at: number;
}

export interface EditorDocument {
  v: typeof DOC_VERSION;
  width: number;
  height: number;
  layers: Layer[];
  /** Grain and noise pattern seed. */
  seed: number;
  /** The asset the document was opened on (the `edit` thread of a saved result). */
  source?: string;
  /** Ruler guides. */
  guides?: Guide[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const num = (v: unknown, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;
const str = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export function parsePixelRef(v: unknown): PixelRef | null {
  if (!isObj(v)) return null;
  if (typeof v.asset === "string" && ID.test(v.asset)) return { asset: v.asset };
  if (typeof v.file === "string" && ID.test(v.file.replace(/\./g, "_"))) return { file: v.file };
  return null;
}

export const identity = (w: number, h: number): Transform => ({
  x: w / 2,
  y: h / 2,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  flipH: false,
  flipV: false,
});

function parseTransform(v: unknown, w: number, h: number): Transform {
  const t = isObj(v) ? v : {};
  const d = identity(w, h);
  const scale = (x: unknown) => {
    const n = num(x, 1);
    return Math.sign(n || 1) * clamp(Math.abs(n), 0.001, 1000);
  };
  const out: Transform = {
    x: clamp(num(t.x, d.x), -1e6, 1e6),
    y: clamp(num(t.y, d.y), -1e6, 1e6),
    scaleX: scale(t.scaleX),
    scaleY: scale(t.scaleY),
    rotation: ((((num(t.rotation, 0) + 180) % 360) + 360) % 360) - 180,
    flipH: bool(t.flipH, false),
    flipV: bool(t.flipV, false),
  };
  const q = t.quad;
  if (
    Array.isArray(q) &&
    q.length === 4 &&
    q.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => Number.isFinite(n)))
  )
    out.quad = (q as [number, number][]).map(([x, y]) => [
      clamp(x, -1e6, 1e6),
      clamp(y, -1e6, 1e6),
    ]);
  return out;
}

function parseEffect(v: unknown): Effect | null {
  if (!isObj(v) || !(EFFECT_TYPES as readonly unknown[]).includes(v.type)) return null;
  const d = defaultEffect(v.type as EffectType);
  return {
    type: d.type,
    enabled: bool(v.enabled, true),
    color: typeof v.color === "string" && /^#[0-9a-f]{6}$/i.test(v.color) ? v.color : d.color,
    opacity: clamp(num(v.opacity, d.opacity), 0, 1),
    size: clamp(num(v.size, d.size), 0, 250),
    distance: clamp(num(v.distance, d.distance), 0, 1000),
    angle: clamp(num(v.angle, d.angle), -360, 360),
    spread: clamp(num(v.spread, d.spread), 0, 100),
  };
}

function parseMask(v: unknown): LayerMask | undefined {
  if (!isObj(v)) return undefined;
  const ref = parsePixelRef(v.ref);
  if (!ref) return undefined;
  return {
    ref,
    x: Math.round(clamp(num(v.x, 0), -1e6, 1e6)),
    y: Math.round(clamp(num(v.y, 0), -1e6, 1e6)),
    w: Math.round(clamp(num(v.w, 1), 1, DOC_MAX)),
    h: Math.round(clamp(num(v.h, 1), 1, DOC_MAX)),
    enabled: bool(v.enabled, true),
    invert: bool(v.invert, false),
    feather: clamp(num(v.feather, 0), 0, 250),
    density: clamp(num(v.density, 1), 0, 1),
    linked: bool(v.linked, true),
  };
}

const size = (v: unknown) => Math.round(clamp(num(v, 1), 1, DOC_MAX));

/** Only plain JSON survives (the ops are validated where they are drawn, as in local edits). */
const plain = <T>(v: unknown): T => JSON.parse(JSON.stringify(v)) as T;

function parseLayer(v: unknown, W: number, H: number, depth: number): Layer | null {
  if (!isObj(v) || !(LAYER_KINDS as readonly unknown[]).includes(v.kind)) return null;
  const kind = v.kind as LayerKind;
  const id = typeof v.id === "string" && ID.test(v.id) ? v.id : newId();
  const baseSize = (): [number, number] => {
    if (kind === "raster" || kind === "generative") return [size(v.w), size(v.h)];
    if (kind === "text" || kind === "shape") {
      const f = isObj(v.frame) ? v.frame : {};
      return [size(f.w ?? W), size(f.h ?? H)];
    }
    return [W, H];
  };
  const [w, h] = baseSize();
  const base: LayerBase = {
    id,
    name: str(v.name).slice(0, 200),
    visible: bool(v.visible, true),
    locked: bool(v.locked, false),
    opacity: clamp(num(v.opacity, 1), 0, 1),
    blend: (BLEND_MODES as readonly unknown[]).includes(v.blend)
      ? (v.blend as BlendMode)
      : "normal",
    transform: parseTransform(v.transform, w, h),
    clip: bool(v.clip, false),
    filters: Array.isArray(v.filters)
      ? v.filters.map(parseFilter).filter((f): f is Filter => !!f)
      : [],
  };
  const mask = parseMask(v.mask);
  if (mask) base.mask = mask;
  if (Array.isArray(v.effects)) {
    const effects = v.effects.map(parseEffect).filter((e): e is Effect => !!e);
    if (effects.length) base.effects = effects;
  }
  const lq = isObj(v.liquify) ? v.liquify : null;
  if (lq && kind !== "group" && kind !== "adjustment" && parsePixelRef({ file: lq.file }))
    base.liquify = { file: lq.file as string, w: size(lq.w), h: size(lq.h) };
  switch (kind) {
    case "raster": {
      const pixels = parsePixelRef(v.pixels);
      if (!pixels) return null;
      const layer: RasterLayer = { ...base, kind, pixels, w, h };
      if (isObj(v.look)) layer.look = plain<ImageLook>(v.look);
      return layer;
    }
    case "generative": {
      const pixels = parsePixelRef(v.pixels);
      if (!pixels) return null;
      const g = isObj(v.gen) ? v.gen : {};
      const r = isObj(g.region) ? g.region : {};
      const variants = Array.isArray(g.variants)
        ? g.variants.map(parsePixelRef).filter((p): p is PixelRef => !!p)
        : [];
      return {
        ...base,
        kind,
        pixels,
        w,
        h,
        gen: {
          action: str(g.action),
          prompt: str(g.prompt),
          provider: str(g.provider),
          model: str(g.model),
          seed: typeof g.seed === "number" && Number.isFinite(g.seed) ? g.seed : null,
          params: isObj(g.params) ? plain<Obj>(g.params) : {},
          region: { x: num(r.x, 0), y: num(r.y, 0), w: num(r.w, w), h: num(r.h, h) },
          variants,
          chosen: clamp(Math.trunc(num(g.chosen, 0)), 0, Math.max(0, variants.length - 1)),
          jobIds: Array.isArray(g.jobIds)
            ? g.jobIds.filter((j): j is string => typeof j === "string")
            : [],
          ...(parsePixelRef(g.mask) ? { mask: parsePixelRef(g.mask) as PixelRef } : {}),
        },
      };
    }
    case "adjustment": {
      const adjust = parseAdjustment(v.adjust);
      return adjust ? { ...base, kind, adjust } : null;
    }
    case "text": {
      if (!isObj(v.text) || typeof v.text.text !== "string") return null;
      const text = cleanText({ ...plain<TextOp>(v.text), op: "text" });
      const layer: TextLayer = { ...base, kind, text, frame: { w, h } };
      const b = isObj(v.block) ? v.block : null;
      if (b && [b.x, b.y, b.w, b.h].every((n) => typeof n === "number" && Number.isFinite(n)))
        layer.block = { x: num(b.x, 0), y: num(b.y, 0), w: num(b.w, 0), h: num(b.h, 0) };
      return layer;
    }
    case "shape": {
      if (!isObj(v.shape)) return null;
      const s = plain<ShapeOp>(v.shape);
      return {
        ...base,
        kind,
        shape: { ...s, op: "shape", w_pct: num(s.w_pct, 10), h_pct: num(s.h_pct, 10) },
        frame: { w, h },
      };
    }
    case "group": {
      if (depth >= 16) return null;
      const children = Array.isArray(v.children)
        ? v.children.map((c) => parseLayer(c, W, H, depth + 1)).filter((l): l is Layer => !!l)
        : [];
      const g: GroupLayer = { ...base, kind, children };
      if (v.collapsed === true) g.collapsed = true;
      return g;
    }
  }
}

/** Reads a stored document; null when it is not one. Duplicate layer ids get fresh ones. */
export function parseDocument(json: string | unknown): EditorDocument | null {
  let raw: unknown = json;
  if (typeof json === "string") {
    try {
      raw = JSON.parse(json);
    } catch {
      return null;
    }
  }
  if (!isObj(raw) || !Array.isArray(raw.layers)) return null;
  const width = size(raw.width);
  const height = size(raw.height);
  const layers = raw.layers
    .map((l) => parseLayer(l, width, height, 0))
    .filter((l): l is Layer => !!l);
  const seen = new Set<string>();
  const unique = (ls: Layer[]): Layer[] =>
    ls.map((l) => {
      const id = seen.has(l.id) ? newId() : l.id;
      seen.add(id);
      return l.kind === "group" ? { ...l, id, children: unique(l.children) } : { ...l, id };
    });
  const doc: EditorDocument = {
    v: DOC_VERSION,
    width,
    height,
    layers: unique(layers),
    seed: Math.trunc(num(raw.seed, 1)),
  };
  if (typeof raw.source === "string" && ID.test(raw.source)) doc.source = raw.source;
  if (Array.isArray(raw.guides)) {
    const guides = raw.guides
      .filter(isObj)
      .filter((g) => (g.axis === "x" || g.axis === "y") && Number.isFinite(g.at))
      .slice(0, 200)
      .map((g) => ({ axis: g.axis as "x" | "y", at: clamp(g.at as number, -1e5, 1e5) }));
    if (guides.length) doc.guides = guides;
  }
  return doc;
}

export const serializeDocument = (d: EditorDocument) => JSON.stringify(d);

export const newId = () =>
  (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`)
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(0, 16);

const base = (name: string, w: number, h: number): LayerBase => ({
  id: newId(),
  name,
  visible: true,
  locked: false,
  opacity: 1,
  blend: "normal",
  transform: identity(w, h),
  clip: false,
  filters: [],
});

export const rasterLayer = (
  name: string,
  pixels: PixelRef,
  w: number,
  h: number,
  at?: Partial<Transform>,
): RasterLayer => ({
  ...base(name, w, h),
  kind: "raster",
  pixels,
  w,
  h,
  transform: { ...identity(w, h), ...at },
});

export const adjustmentLayer = (name: string, adjust: Adjustment, W: number, H: number) =>
  ({ ...base(name, W, H), kind: "adjustment", adjust }) satisfies AdjustmentLayer;

export const textLayer = (name: string, text: TextOp, W: number, H: number): TextLayer => ({
  ...base(name, W, H),
  kind: "text",
  text,
  frame: { w: W, h: H },
});

export const shapeLayer = (name: string, shape: ShapeOp, W: number, H: number): ShapeLayer => ({
  ...base(name, W, H),
  kind: "shape",
  shape,
  frame: { w: W, h: H },
});

export const groupLayer = (name: string, children: Layer[], W: number, H: number): GroupLayer => ({
  ...base(name, W, H),
  kind: "group",
  children,
});

/** A new document with the source image as its only (background) layer. */
export function newDocument(source: string, w: number, h: number): EditorDocument {
  return {
    v: DOC_VERSION,
    width: w,
    height: h,
    layers: [{ ...rasterLayer("Background", { asset: source }, w, h), id: "background" }],
    seed: 1,
    source,
  };
}

/**
 * The part of a text layer's frame its content covers, on whole pixels: the block plus room for
 * glyphs that reach out of it (swashes, accents, italics), old-style outlines and shadows.
 */
export function textRect(l: TextLayer) {
  const b = l.block;
  if (!b) return { x: 0, y: 0, ...l.frame };
  const reach = [l.text, ...(l.text.runs ?? [])].map(
    (r) =>
      (((r.size_pct ?? l.text.size_pct ?? 6) * l.frame.h) / 100) *
      (0.75 +
        Math.abs(r.baseline_shift ?? l.text.baseline_shift ?? 0) +
        (l.text.outline_width ?? 0)),
  );
  const pad = Math.ceil(Math.max(...reach)) + 2;
  const x = Math.floor(b.x - pad);
  const y = Math.floor(b.y - pad);
  return { x, y, w: Math.ceil(b.x + b.w + pad) - x, h: Math.ceil(b.y + b.h + pad) - y };
}

/** Pixel size of a layer's content before its transform. */
export function contentSize(l: Layer, doc: Pick<EditorDocument, "width" | "height">) {
  if (l.kind === "raster" || l.kind === "generative") return { w: l.w, h: l.h };
  if (l.kind === "text") {
    const { w, h } = textRect(l);
    return { w, h };
  }
  if (l.kind === "shape") return l.frame;
  return { w: doc.width, h: doc.height };
}

export function walk(layers: Layer[], fn: (l: Layer, parent: GroupLayer | null) => void) {
  const go = (ls: Layer[], parent: GroupLayer | null) => {
    for (const l of ls) {
      fn(l, parent);
      if (l.kind === "group") go(l.children, l);
    }
  };
  go(layers, null);
}

export function findLayer(layers: Layer[], id: string | null): Layer | null {
  let hit: Layer | null = null;
  if (id) walk(layers, (l) => (l.id === id ? (hit = l) : undefined));
  return hit;
}

/** The sibling list containing `id` and its index there. */
export function locate(
  layers: Layer[],
  id: string,
): { list: Layer[]; index: number; parent: GroupLayer | null } | null {
  const go = (ls: Layer[], parent: GroupLayer | null): ReturnType<typeof locate> | null => {
    const index = ls.findIndex((l) => l.id === id);
    if (index >= 0) return { list: ls, index, parent };
    for (const l of ls) {
      if (l.kind !== "group") continue;
      const r = go(l.children, l);
      if (r) return r;
    }
    return null;
  };
  return go(layers, null);
}

/** Replaces every layer `fn` returns a different object for (null removes it). */
export function mapLayers(layers: Layer[], fn: (l: Layer) => Layer | null): Layer[] {
  const out: Layer[] = [];
  for (const l of layers) {
    const m = fn(l);
    if (!m) continue;
    out.push(m.kind === "group" ? { ...m, children: mapLayers(m.children, fn) } : m);
  }
  return out;
}

export const updateLayer = (
  doc: EditorDocument,
  id: string,
  patch: (l: Layer) => Layer,
): EditorDocument => ({
  ...doc,
  layers: mapLayers(doc.layers, (l) => (l.id === id ? patch(l) : l)),
});

export const removeLayers = (doc: EditorDocument, ids: string[]): EditorDocument => ({
  ...doc,
  layers: mapLayers(doc.layers, (l) => (ids.includes(l.id) ? null : l)),
});

/** Inserts `layer` above `anchor` (in its list) or at the top of the document. */
export function insertAbove(
  doc: EditorDocument,
  layer: Layer,
  anchor: string | null,
): EditorDocument {
  const at = anchor ? locate(doc.layers, anchor) : null;
  if (!at) return { ...doc, layers: [...doc.layers, layer] };
  return insertAt(doc, layer, at.parent?.id ?? null, at.index + 1);
}

/** Inserts into the children of `parent` (null: the top level) at `index`. */
export function insertAt(
  doc: EditorDocument,
  layer: Layer,
  parent: string | null,
  index: number,
): EditorDocument {
  const put = (ls: Layer[]) => {
    const i = clamp(index, 0, ls.length);
    return [...ls.slice(0, i), layer, ...ls.slice(i)];
  };
  if (!parent) return { ...doc, layers: put(doc.layers) };
  return updateLayer(doc, parent, (g) =>
    g.kind === "group" ? { ...g, children: put(g.children) } : g,
  );
}

const contains = (l: Layer, id: string): boolean =>
  l.id === id || (l.kind === "group" && l.children.some((c) => contains(c, id)));

/**
 * Moves `id` to `index` in the children of `parent` (null: top level). `index` counts in the list
 * as it is before the move. Moving a group into itself is refused (returns the same document).
 */
export function moveLayer(
  doc: EditorDocument,
  id: string,
  parent: string | null,
  index: number,
): EditorDocument {
  const layer = findLayer(doc.layers, id);
  const from = locate(doc.layers, id);
  if (!layer || !from) return doc;
  if (parent && contains(layer, parent)) return doc;
  const sameList = (from.parent?.id ?? null) === parent;
  const target = sameList && from.index < index ? index - 1 : index;
  return insertAt(removeLayers(doc, [id]), layer, parent, target);
}

/** A deep copy with fresh ids (pixel refs stay shared until the copy is painted on). */
export function cloneLayer(l: Layer, suffix: string): Layer {
  const copy = JSON.parse(JSON.stringify(l)) as Layer;
  const renew = (x: Layer): Layer =>
    x.kind === "group"
      ? { ...x, id: newId(), children: x.children.map(renew) }
      : { ...x, id: newId() };
  const out = renew(copy);
  return { ...out, name: `${l.name} ${suffix}`.trim() };
}

/** Wraps sibling layers `ids` (same list) into a new group at the position of the topmost one. */
export function groupLayers(doc: EditorDocument, ids: string[], name: string): EditorDocument {
  const first = ids[0] && locate(doc.layers, ids[0]);
  if (!first) return doc;
  const list = first.list.filter((l) => ids.includes(l.id));
  if (list.length !== ids.length) return doc;
  const top = Math.max(...list.map((l) => first.list.indexOf(l)));
  const group = groupLayer(name, list, doc.width, doc.height);
  const parent = first.parent?.id ?? null;
  return insertAt(removeLayers(doc, ids), group, parent, top - (list.length - 1));
}

/** Replaces a group by its children. */
export function ungroup(doc: EditorDocument, id: string): EditorDocument {
  const g = findLayer(doc.layers, id);
  const at = locate(doc.layers, id);
  if (!g || g.kind !== "group" || !at) return doc;
  let next = removeLayers(doc, [id]);
  g.children.forEach((c, i) => {
    next = insertAt(next, c, at.parent?.id ?? null, at.index + i);
  });
  return next;
}

/** Top-down flat list for the layers panel: each layer with its depth. */
export function flatten(layers: Layer[], depth = 0): { layer: Layer; depth: number }[] {
  const out: { layer: Layer; depth: number }[] = [];
  for (const l of [...layers].reverse()) {
    out.push({ layer: l, depth });
    if (l.kind === "group" && !l.collapsed) out.push(...flatten(l.children, depth + 1));
  }
  return out;
}

/** The layer directly below `id` in its list (merge down target). */
export function below(doc: EditorDocument, id: string): Layer | null {
  const at = locate(doc.layers, id);
  return at && at.index > 0 ? (at.list[at.index - 1] ?? null) : null;
}

/**
 * The canvas after a crop to `r` (canvas pixels; may reach beyond the canvas to grow it): every
 * top-level layer and every mask moves by −(r.x, r.y). Nothing is resampled.
 */
export function cropDocument(
  doc: EditorDocument,
  r: { x: number; y: number; w: number; h: number },
): EditorDocument {
  const dx = Math.round(r.x);
  const dy = Math.round(r.y);
  const shift = (l: Layer): Layer => {
    const moved: Layer = {
      ...l,
      transform: { ...l.transform, x: l.transform.x - dx, y: l.transform.y - dy },
      mask: l.mask && { ...l.mask, x: l.mask.x - dx, y: l.mask.y - dy },
    };
    if (!moved.mask) delete moved.mask;
    return moved.kind === "group" ? { ...moved, children: moved.children.map(shift) } : moved;
  };
  const out: EditorDocument = {
    ...doc,
    width: size(r.w),
    height: size(r.h),
    layers: doc.layers.map(shift),
  };
  if (doc.guides)
    out.guides = doc.guides.map((g) => ({ ...g, at: g.at - (g.axis === "x" ? dx : dy) }));
  return out;
}

/**
 * Turns or flips the whole canvas: every layer's transform turns about the canvas centre and the
 * canvas size swaps on a quarter turn. Mask pixels are axis-aligned, so the caller turns them
 * (`turnMaskRect` gives their new rectangle).
 */
export function turnDocument(doc: EditorDocument, op: "cw" | "ccw" | "h" | "v"): EditorDocument {
  const { width: W, height: H } = doc;
  const [nw, nh] = op === "cw" || op === "ccw" ? [H, W] : [W, H];
  const map = (x: number, y: number): [number, number] => {
    if (op === "cw") return [H - y, x];
    if (op === "ccw") return [y, W - x];
    if (op === "h") return [W - x, y];
    return [x, H - y];
  };
  const turn = (l: Layer): Layer => {
    const t = l.transform;
    const [x, y] = map(t.x, t.y);
    const next: Transform =
      op === "h"
        ? { ...t, x, y, rotation: -t.rotation, flipH: !t.flipH }
        : op === "v"
          ? { ...t, x, y, rotation: -t.rotation, flipV: !t.flipV }
          : { ...t, x, y, rotation: wrap(t.rotation + (op === "cw" ? 90 : -90)) };
    const out: Layer = { ...l, transform: next };
    return out.kind === "group" ? { ...out, children: out.children.map(turn) } : out;
  };
  const out: EditorDocument = { ...doc, width: nw, height: nh, layers: doc.layers.map(turn) };
  if (doc.guides)
    out.guides = doc.guides.map(({ axis, at }): Guide => {
      if (op === "cw") return axis === "x" ? { axis: "y", at } : { axis: "x", at: H - at };
      if (op === "ccw") return axis === "x" ? { axis: "y", at: W - at } : { axis: "x", at };
      if (op === "h") return axis === "x" ? { axis, at: W - at } : { axis, at };
      return axis === "y" ? { axis, at: H - at } : { axis, at };
    });
  return out;
}

export function turnMaskRect(
  m: { x: number; y: number; w: number; h: number },
  W: number,
  H: number,
  op: "cw" | "ccw" | "h" | "v",
) {
  if (op === "cw") return { x: H - m.y - m.h, y: m.x, w: m.h, h: m.w };
  if (op === "ccw") return { x: m.y, y: W - m.x - m.w, w: m.h, h: m.w };
  if (op === "h") return { ...m, x: W - m.x - m.w };
  return { ...m, y: H - m.y - m.h };
}

const wrap = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;

/** Every pixel ref the document uses (to copy, keep or clean up files). */
export function pixelRefs(doc: EditorDocument): PixelRef[] {
  const refs: PixelRef[] = [];
  walk(doc.layers, (l) => {
    if (l.kind === "raster" || l.kind === "generative") refs.push(l.pixels);
    if (l.kind === "generative") refs.push(...l.gen.variants, ...(l.gen.mask ? [l.gen.mask] : []));
    if (l.kind === "adjustment" && l.adjust.type === "lut" && l.adjust.ref) refs.push(l.adjust.ref);
    if (l.mask) refs.push(l.mask.ref);
    if (l.liquify) refs.push({ file: l.liquify.file });
  });
  return refs;
}
