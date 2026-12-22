/**
 * Document operations that need pixels or the compositor (merge, flatten, rasterise, masks, selection
 * transfers, canvas turns, imports, export). Pure tree edits live in `document.ts`; these wrap them
 * with the pixel side and record one undo step each.
 */
import type { Compositor } from "./compositor/compositor";
import { layerMatrix, invert, bounds } from "./compositor/transform";
import { alignBoxes, distributeBoxes, unionBox, type Align, type Distribute } from "./tools/layout";
import {
  adjustmentLayer,
  below,
  cloneLayer,
  contentSize,
  cropDocument,
  findLayer,
  groupLayers,
  insertAbove,
  locate,
  newId,
  rasterLayer,
  removeLayers,
  shapeLayer,
  turnDocument,
  turnMaskRect,
  ungroup,
  updateLayer,
  walk,
  groupLayer,
  identity,
  type EditorDocument,
  type Layer,
  type RasterLayer,
} from "./document";
import { defaultAdjustment, type AdjustmentType } from "./adjustments";
import { defaultAdjust, type Adjust } from "./recipe";
import { ctx2d, maskId, type Pixels } from "./pixels";
import {
  allSel,
  borderSel,
  colorRangeSel,
  featherSel,
  fromChannel,
  growSel,
  invertSel,
  isEmpty,
  shrinkSel,
  smoothSel,
  wandSel,
  type Sel,
} from "./selection/selection";
import type { EdState, EdStore, Patch } from "./store";
import { loadSource } from "./renderer";
import { paintWhole, selectionCanvas } from "./tools/paint";
import { fullOf } from "../references/common";
import { DOC_MAX } from "./document";
import { BLACK, WHITE } from "./colors";
import { layerQuad } from "./text/layer";
import { aspectValue } from "./aspects";

export interface Ctx {
  store: EdStore;
  comp: Compositor;
  pixels: Pixels;
  /** Layer names in the UI language. */
  name: (
    key:
      | "layer"
      | "adjustment"
      | "text"
      | "shape"
      | "group"
      | "merged"
      | "flattened"
      | "copy"
      | "image",
    n?: string,
  ) => string;
}

export const canvasOf = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
};

const docOf = (c: Ctx) => c.store.s.doc;

/** Renders `layers` alone (as a canvas-size raster) with the document's size and seed. */
export function renderLayers(c: Ctx, layers: Layer[]): HTMLCanvasElement {
  return c.comp.exportCanvas({ ...docOf(c), layers });
}

/** A canvas-size raster layer holding `canvas`, placed at identity. */
export function rasterFrom(c: Ctx, name: string, canvas: HTMLCanvasElement): RasterLayer {
  const id = newId();
  c.pixels.put(id, canvas);
  return { ...rasterLayer(name, { file: id }, canvas.width, canvas.height), id };
}

export function addLayer(c: Ctx, l: Layer, label = "add") {
  const s = c.store.s;
  const doc = insertAbove(s.doc, l, s.active);
  c.store.commit(doc, label, null, { picked: [l.id], active: l.id, target: "content" });
}

export function addEmptyRaster(c: Ctx) {
  const { width, height } = docOf(c);
  addLayer(c, rasterFrom(c, c.name("layer"), canvasOf(width, height)));
}

export function addAdjustment(c: Ctx, type: AdjustmentType) {
  const { width, height } = docOf(c);
  addAdjustmentOf(
    c,
    adjustmentLayer(c.name("adjustment", type), defaultAdjustment(type), width, height),
  );
}

/** Adds an adjustment layer; a selection becomes its mask, as in Photoshop. */
export function addAdjustmentOf(c: Ctx, l: Layer) {
  const sel = c.store.s.sel;
  if (!sel || isEmpty(sel)) return addLayer(c, l);
  const masked = withMask(c, l, false);
  c.store.set({ sel: null });
  addLayer(c, masked);
}

/**
 * The layer the always-visible "Adjust" panel edits: the topmost top-level Basic adjustment layer
 * without a mask (it applies to the whole image). Null until the first slider move creates one.
 */
export function quickAdjustLayer(
  doc: EditorDocument,
): Extract<Layer, { kind: "adjustment" }> | null {
  for (let i = doc.layers.length - 1; i >= 0; i--) {
    const l = doc.layers[i];
    if (l?.kind === "adjustment" && l.adjust.type === "basic" && !l.mask && !l.clip) return l;
  }
  return null;
}

/**
 * Sets one Basic adjustment value from the "Adjust" panel. Creates the adjustment layer at the top of
 * the stack on the first move (the active layer stays active), so quick corrections stay
 * non-destructive layers like the "+" menu's. `key` folds a slider drag into one undo step.
 */
export function setQuickAdjust(c: Ctx, patch: Partial<Adjust>, key: string | null) {
  const s = c.store.s;
  const cur = quickAdjustLayer(s.doc);
  if (cur && cur.adjust.type === "basic") {
    const adjust = { ...cur.adjust, adjust: { ...cur.adjust.adjust, ...patch } };
    c.store.commit(
      updateLayer(s.doc, cur.id, (x) => (x.kind === "adjustment" ? { ...x, adjust } : x)),
      "adjust",
      key,
    );
    return;
  }
  const { width, height } = docOf(c);
  const l = adjustmentLayer(
    c.name("adjustment", "basic"),
    { type: "basic", adjust: { ...defaultAdjust(), ...patch } },
    width,
    height,
  );
  c.store.commit({ ...s.doc, layers: [...s.doc.layers, l] }, "adjust", key);
}

export function addShape(
  c: Ctx,
  r: { x: number; y: number; w: number; h: number },
  kind: "rect" | "ellipse" | "line",
) {
  const { width: W, height: H } = docOf(c);
  const s = c.store.s;
  addLayer(
    c,
    shapeLayer(
      c.name("shape"),
      {
        op: "shape",
        kind,
        x_pct: (r.x / W) * 100,
        y_pct: (r.y / H) * 100,
        w_pct: (r.w / W) * 100,
        h_pct: (r.h / H) * 100,
        fill: kind === "line" ? undefined : s.fg,
        stroke: kind === "line" ? s.fg : undefined,
        stroke_pct: kind === "line" ? 0.6 : undefined,
      },
      W,
      H,
    ),
  );
}

export function addGroup(c: Ctx) {
  const s = c.store.s;
  const ids = siblingsOf(s.doc, s.picked);
  if (ids.length) {
    const doc = groupLayers(s.doc, ids, c.name("group"));
    const g = locate(doc.layers, ids[0] ?? "")?.parent;
    c.store.commit(doc, "group", null, g ? { picked: [g.id], active: g.id } : {});
  } else addLayer(c, groupLayer(c.name("group"), [], s.doc.width, s.doc.height));
}

/** The picked layers that share the active layer's list (grouping needs siblings). */
function siblingsOf(doc: EditorDocument, picked: string[]) {
  const first = picked[0] && locate(doc.layers, picked[0]);
  if (!first) return [];
  return first.list.filter((l) => picked.includes(l.id)).map((l) => l.id);
}

export function ungroupActive(c: Ctx) {
  const l = c.store.activeLayer();
  if (l?.kind === "group") c.store.commit(ungroup(docOf(c), l.id), "ungroup");
}

export function deletePicked(c: Ctx) {
  const s = c.store.s;
  if (!s.picked.length) return;
  const doc = removeLayers(s.doc, s.picked);
  const top = doc.layers[doc.layers.length - 1]?.id ?? null;
  c.store.commit(doc, "delete", null, { picked: top ? [top] : [], active: top });
}

export function duplicatePicked(c: Ctx) {
  const s = c.store.s;
  let doc = s.doc;
  const made: string[] = [];
  for (const id of s.picked) {
    const l = findLayer(doc.layers, id);
    if (!l) continue;
    const copy = cloneLayer(l, c.name("copy"));
    // Pixels follow the copy so painting one does not change the other.
    const pairs: [Layer, Layer][] = [];
    const pair = (a: Layer, b: Layer) => {
      pairs.push([a, b]);
      if (a.kind === "group" && b.kind === "group")
        a.children.forEach((ch, i) => pair(ch, b.children[i] as Layer));
    };
    pair(l, copy);
    for (const [a, b] of pairs) {
      c.pixels.copy(a.id, b.id);
      c.pixels.copy(maskId(a.id), maskId(b.id));
      c.pixels.copyField(a.id, b.id);
    }
    doc = insertAbove(doc, copy, id);
    made.push(copy.id);
  }
  c.store.commit(doc, "duplicate", null, { picked: made, active: made[0] ?? s.active });
}

export function canMergeDown(doc: EditorDocument, id: string | null) {
  const l = id ? findLayer(doc.layers, id) : null;
  const b = id ? below(doc, id) : null;
  return !!l && !!b && b.kind !== "adjustment" && !l.locked && !b.locked;
}

export function mergeDown(c: Ctx) {
  const s = c.store.s;
  const l = c.store.activeLayer();
  const b = l && below(s.doc, l.id);
  if (!l || !b || !canMergeDown(s.doc, l.id)) return;
  const canvas = renderLayers(c, [{ ...b, clip: false }, l]);
  const merged = { ...rasterFrom(c, b.name, canvas) };
  let doc = insertAbove(s.doc, merged, l.id);
  doc = removeLayers(doc, [l.id, b.id]);
  c.store.commit(doc, "merge", null, { picked: [merged.id], active: merged.id });
}

export function flattenAll(c: Ctx) {
  const s = c.store.s;
  const canvas = renderLayers(c, s.doc.layers);
  const flat = rasterFrom(c, c.name("flattened"), canvas);
  c.store.commit({ ...s.doc, layers: [flat] }, "flatten", null, {
    picked: [flat.id],
    active: flat.id,
  });
}

export const canRasterize = (l: Layer | null) =>
  !!l &&
  (l.kind === "text" ||
    l.kind === "shape" ||
    l.kind === "group" ||
    l.filters.length > 0 ||
    !!l.effects?.length ||
    !!l.liquify ||
    !!l.transform.quad ||
    (l.kind === "raster" && !!l.look));

/** Painting needs plain pixels: warped content (perspective, liquify) is rasterized first. */
export const isWarped = (l: Layer) => !!l.transform.quad || !!l.liquify;

/** Text, shape, group or filtered layer → plain pixels; opacity, blend, mask and clip stay. */
export function rasterizeActive(c: Ctx) {
  const l = c.store.activeLayer();
  if (!l || !canRasterize(l)) return;
  const solo: Layer = { ...l, opacity: 1, blend: "normal", clip: false, visible: true };
  delete solo.mask;
  const out = rasterFrom(c, l.name, renderLayers(c, [solo]));
  const r: RasterLayer = {
    ...out,
    opacity: l.opacity,
    blend: l.blend,
    clip: l.clip,
    visible: l.visible,
  };
  if (l.mask) {
    r.mask = l.mask;
    c.pixels.copy(maskId(l.id), maskId(r.id));
  }
  let doc = insertAbove(docOf(c), r, l.id);
  doc = removeLayers(doc, [l.id]);
  c.store.commit(doc, "rasterize", null, { picked: [r.id], active: r.id });
}

/** `l` with a mask from the selection when there is one, otherwise revealing all (or hiding all). */
function withMask(c: Ctx, l: Layer, hide: boolean): Layer {
  const s = c.store.s;
  const { width: W, height: H } = s.doc;
  const canvas = canvasOf(W, H);
  const ctx = ctx2d(canvas);
  if (s.sel && !isEmpty(s.sel)) {
    const img = new ImageData(W, H);
    for (let i = 0; i < W * H; i++) {
      const v = s.sel.data[i] ?? 0;
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = hide ? 255 - v : v;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  } else {
    ctx.fillStyle = hide ? BLACK : WHITE;
    ctx.fillRect(0, 0, W, H);
  }
  c.pixels.put(maskId(l.id), canvas);
  return {
    ...l,
    mask: {
      ref: { file: maskId(l.id).replace(":", ".") },
      x: 0,
      y: 0,
      w: W,
      h: H,
      enabled: true,
      invert: false,
      feather: 0,
      density: 1,
      linked: true,
    },
  };
}

/** Adds a mask to the active layer: from the selection when there is one. */
export function addMask(c: Ctx, hide = false) {
  const s = c.store.s;
  const l = c.store.activeLayer();
  if (!l || l.mask) return;
  const doc = updateLayer(s.doc, l.id, (x) => withMask(c, x, hide));
  c.store.commit(doc, "addMask", null, {
    target: "mask",
    sel: s.sel && !isEmpty(s.sel) ? null : s.sel,
  });
}

export function deleteMask(c: Ctx) {
  const l = c.store.activeLayer();
  if (!l?.mask) return;
  c.store.commit(
    updateLayer(docOf(c), l.id, (x) => {
      const out = { ...x };
      delete out.mask;
      return out;
    }),
    "deleteMask",
    null,
    { target: "content" },
  );
}

/** Bakes the mask into the layer's pixels (a new raster layer replaces it). */
export function applyMask(c: Ctx) {
  const l = c.store.activeLayer();
  if (!l?.mask || l.kind === "adjustment") return;
  const solo: Layer = {
    ...l,
    opacity: 1,
    blend: "normal",
    clip: false,
    visible: true,
    filters: [],
  };
  delete solo.effects;
  const out = rasterFrom(c, l.name, renderLayers(c, [solo]));
  const r: RasterLayer = {
    ...out,
    opacity: l.opacity,
    blend: l.blend,
    clip: l.clip,
    filters: l.filters,
    visible: l.visible,
  };
  if (l.effects) r.effects = l.effects;
  let doc = insertAbove(docOf(c), r, l.id);
  doc = removeLayers(doc, [l.id]);
  c.store.commit(doc, "applyMask", null, { picked: [r.id], active: r.id, target: "content" });
}

export const selectAll = (c: Ctx) =>
  c.store.commitSel(allSel(docOf(c).width, docOf(c).height), "selectAll");
export const deselect = (c: Ctx) => c.store.s.sel && c.store.commitSel(null, "deselect");

export function invertSelection(c: Ctx) {
  const { sel, doc } = c.store.s;
  c.store.commitSel(sel ? invertSel(sel) : allSel(doc.width, doc.height), "invert");
}

export type ModifyOp = "grow" | "shrink" | "border" | "feather" | "smooth";

export function modifySelection(c: Ctx, op: ModifyOp, px: number) {
  const sel = c.store.s.sel;
  if (!sel) return;
  const fn = {
    grow: growSel,
    shrink: shrinkSel,
    border: borderSel,
    feather: featherSel,
    smooth: smoothSel,
  }[op];
  c.store.commitSel(fn(sel, px), op);
}

/** Selection from the active layer's mask (grey) or its pixels' alpha, in canvas space. */
export function selectionFrom(c: Ctx, what: "mask" | "alpha") {
  const l = c.store.activeLayer();
  if (!l) return;
  const { width: W, height: H } = docOf(c);
  let rgba: Uint8ClampedArray;
  if (what === "mask") {
    const m = l.mask;
    const mc = c.pixels.canvas(maskId(l.id));
    if (!m || !mc) return;
    const canvas = canvasOf(W, H);
    const ctx = ctx2d(canvas);
    ctx.fillStyle = WHITE;
    ctx.fillRect(0, 0, W, H);
    ctx.clearRect(m.x, m.y, m.w, m.h);
    ctx.drawImage(mc, m.x, m.y, m.w, m.h);
    rgba = ctx.getImageData(0, 0, W, H).data;
    const s = fromChannel(rgba, W, H, "grey");
    c.store.commitSel(m.invert ? invertSel(s) : s, "loadMask");
    return;
  }
  const solo: Layer = { ...l, opacity: 1, blend: "normal", clip: false, visible: true };
  delete solo.mask;
  rgba = ctx2d(renderLayers(c, [solo])).getImageData(0, 0, W, H).data;
  c.store.commitSel(fromChannel(rgba, W, H, "alpha"), "loadAlpha");
}

/** What the wand and object select look at: every layer, or the active one alone. */
export function sampleLayers(c: Ctx, allLayers: boolean): Layer[] {
  const l = c.store.activeLayer();
  return allLayers || !l
    ? c.store.s.doc.layers
    : [{ ...l, opacity: 1, blend: "normal" as const, clip: false, visible: true }];
}

/** Composite (or active layer) pixels in canvas space, for the wand and colour range. */
export function sampleRgba(c: Ctx, allLayers: boolean): Uint8ClampedArray {
  const canvas = renderLayers(c, sampleLayers(c, allLayers));
  return ctx2d(canvas).getImageData(0, 0, canvas.width, canvas.height).data;
}

export function wandAt(c: Ctx, x: number, y: number): Sel {
  const s = c.store.s;
  const rgba = sampleRgba(c, s.wand.allLayers);
  return wandSel(rgba, s.doc.width, s.doc.height, x, y, s.wand.tolerance, s.wand.contiguous);
}

export function colorRange(c: Ctx, color: [number, number, number], fuzziness: number): Sel {
  const { width: W, height: H } = docOf(c);
  return colorRangeSel(sampleRgba(c, true), W, H, color, fuzziness);
}

/** Clears the selected pixels of a raster layer (or hides them on its mask); the undo patch. */
export function clearPatch(c: Ctx, key: string, l: Layer): Patch | null {
  const s = c.store.s;
  const canvas = c.pixels.canvas(key);
  if (!s.sel || !canvas) return null;
  const onMask = key.endsWith(":mask");
  const { toTarget } = targetMaps(c, l, onMask ? "mask" : "content");
  const patch = paintWhole(key, canvas, null, toTarget, () => undefined);
  const ctx = ctx2d(canvas);
  ctx.putImageData(patch.before, 0, 0);
  const cut = selectionCanvas(s.sel, toTarget, canvas.width, canvas.height);
  ctx.save();
  if (onMask) {
    // Masks stay opaque: the cleared area turns black (hidden).
    const k = ctx2d(cut);
    k.globalCompositeOperation = "source-in";
    k.fillStyle = BLACK;
    k.fillRect(0, 0, cut.width, cut.height);
  } else ctx.globalCompositeOperation = "destination-out";
  ctx.drawImage(cut, 0, 0);
  ctx.restore();
  const after = ctx.getImageData(0, 0, canvas.width, canvas.height);
  c.pixels.touched(key);
  if (onMask && l.mask) c.pixels.upload(key, l.mask.feather);
  return { ...patch, after };
}

/** Delete with a selection: clears the selected pixels of the active raster layer (or mask). */
export function clearSelected(c: Ctx, key: string, l: Layer, label = "clear"): boolean {
  const patch = clearPatch(c, key, l);
  if (patch) c.store.commitPixels(label, [patch]);
  return !!patch;
}

/** Crop ratio: the crop box shrinks to it around its middle. */
export function setCropAspect(c: Ctx, aspect: string) {
  const { doc, crop } = c.store.s;
  const r = crop ?? { x: 0, y: 0, w: doc.width, h: doc.height };
  const ratio = aspectValue(aspect, doc.width, doc.height);
  const w = ratio ? Math.min(r.w, r.h * ratio) : r.w;
  const h = ratio ? w / ratio : r.h;
  c.store.set({
    cropAspect: aspect,
    crop: { x: r.x + (r.w - w) / 2, y: r.y + (r.h - h) / 2, w, h },
  });
}

export function applyCrop(c: Ctx, r: { x: number; y: number; w: number; h: number }) {
  const w = Math.round(Math.min(DOC_MAX, r.w));
  const h = Math.round(Math.min(DOC_MAX, r.h));
  if (w < 1 || h < 1) return;
  c.store.commit(cropDocument(docOf(c), { x: r.x, y: r.y, w, h }), "crop", null, {
    crop: null,
    sel: null,
  });
}

/** Turns or flips the canvas: layer transforms turn, mask pixels are turned (undoable patches). */
export function turnCanvas(c: Ctx, op: "cw" | "ccw" | "h" | "v") {
  const s = c.store.s;
  const { width: W, height: H } = s.doc;
  let doc = turnDocument(s.doc, op);
  const patches: Patch[] = [];
  walk(s.doc.layers, (l) => {
    const m = l.mask;
    const mc = m && c.pixels.canvas(maskId(l.id));
    if (!m || !mc) return;
    const r = turnMaskRect(m, W, H, op);
    const before = ctx2d(mc).getImageData(0, 0, mc.width, mc.height);
    const turned = canvasOf(r.w, r.h);
    const ctx = ctx2d(turned);
    if (op === "cw") ctx.setTransform(0, 1, -1, 0, r.w, 0);
    else if (op === "ccw") ctx.setTransform(0, -1, 1, 0, 0, r.h);
    else if (op === "h") ctx.setTransform(-1, 0, 0, 1, r.w, 0);
    else ctx.setTransform(1, 0, 0, -1, 0, r.h);
    ctx.drawImage(mc, 0, 0);
    const after = ctx2d(turned).getImageData(0, 0, r.w, r.h);
    patches.push({ key: maskId(l.id), x: 0, y: 0, before, after, full: true });
    mc.width = r.w;
    mc.height = r.h;
    ctx2d(mc).putImageData(after, 0, 0);
    c.pixels.touched(maskId(l.id));
    c.pixels.upload(maskId(l.id), m.feather);
    doc = updateLayer(doc, l.id, (x) => (x.mask ? { ...x, mask: { ...x.mask, ...r } } : x));
  });
  c.store.commitPixels(`turn-${op}`, patches, doc);
  c.store.set({ sel: null });
}

/** Places an image as a new layer, centred and scaled down to fit the canvas. */
export async function importImage(c: Ctx, src: { file: File } | { asset: string }, name: string) {
  const max = Math.min(DOC_MAX, c.comp.maxTexture);
  const { bitmap } = await loadSource(
    "file" in src ? src.file : (fullOf(src.asset) ?? `media://asset/${src.asset}`),
    max,
  );
  const { width: W, height: H } = docOf(c);
  const k = Math.min(1, W / bitmap.width, H / bitmap.height);
  let layer: RasterLayer;
  if ("asset" in src) {
    layer = rasterLayer(name, { asset: src.asset }, bitmap.width, bitmap.height);
    bitmap.close();
  } else {
    const canvas = canvasOf(bitmap.width, bitmap.height);
    ctx2d(canvas).drawImage(bitmap, 0, 0);
    bitmap.close();
    const id = newId();
    c.pixels.put(id, canvas);
    layer = { ...rasterLayer(name, { file: id }, canvas.width, canvas.height), id };
  }
  layer.transform = { ...identity(layer.w, layer.h), x: W / 2, y: H / 2, scaleX: k, scaleY: k };
  addLayer(c, layer, "import");
}

/** Canvas point → the active target's pixel space (layer pixels or its mask) and back. */
export function targetMaps(c: Ctx, l: Layer, target: "content" | "mask") {
  const doc = docOf(c);
  if (target === "mask" && l.mask) {
    const m = l.mask;
    const toTarget = { a: 1, b: 0, c: -m.x, d: 0, e: 1, f: -m.y };
    return { toTarget, scale: 1 };
  }
  const { w, h } = contentSize(l, doc);
  const m = layerMatrix(l.transform, w, h);
  const toTarget = invert(m);
  return { toTarget, scale: 1 / Math.max(1e-6, Math.hypot(m.a, m.d)) };
}

/** Painting tools need pixels: a raster layer (not warped), or its mask when that is the target. */
export function paintTarget(c: Ctx, s: EdState): { key: string; layer: Layer } | null {
  const l = findLayer(s.doc.layers, s.active);
  if (!l || l.locked || !l.visible) return null;
  if (s.target === "mask" && l.mask)
    return c.pixels.canvas(maskId(l.id)) ? { key: maskId(l.id), layer: l } : null;
  if ((l.kind !== "raster" && l.kind !== "generative") || isWarped(l)) return null;
  return c.pixels.canvas(l.id) ? { key: l.id, layer: l } : null;
}

type Box = { x: number; y: number; w: number; h: number };

/** A layer's bounds on the canvas (groups: their children's); null for adjustments and empties. */
export function layerBox(l: Layer, doc: EditorDocument): Box | null {
  if (l.kind === "adjustment") return null;
  if (l.kind === "group") {
    const boxes = l.children.map((ch) => layerBox(ch, doc)).filter((b): b is Box => !!b);
    return boxes.length ? unionBox(boxes) : null;
  }
  return bounds(layerQuad(l));
}

/** Moves a layer (a group: its children) and its linked mask by (dx, dy). */
export function shiftLayer(l: Layer, dx: number, dy: number): Layer {
  const mask = l.mask?.linked
    ? { ...l.mask, x: Math.round(l.mask.x + dx), y: Math.round(l.mask.y + dy) }
    : l.mask;
  const out: Layer = mask ? { ...l, mask } : l;
  if (out.kind === "group")
    return { ...out, children: out.children.map((ch) => shiftLayer(ch, dx, dy)) };
  return {
    ...out,
    transform: { ...out.transform, x: out.transform.x + dx, y: out.transform.y + dy },
  };
}

function movable(c: Ctx) {
  const doc = docOf(c);
  return c.store.s.picked
    .map((id) => findLayer(doc.layers, id))
    .filter((l): l is Layer => !!l && !l.locked)
    .map((l) => ({ l, box: layerBox(l, doc) }))
    .filter((x): x is { l: Layer; box: Box } => !!x.box);
}

/** Aligns the picked layers to each other, or one layer to the canvas. */
export function alignPicked(c: Ctx, how: Align) {
  const items = movable(c);
  if (!items.length) return;
  const { width: W, height: H } = docOf(c);
  const to = items.length === 1 ? { x: 0, y: 0, w: W, h: H } : unionBox(items.map((i) => i.box));
  const moves = alignBoxes(
    items.map((i) => i.box),
    how,
    to,
  );
  let doc = docOf(c);
  items.forEach(({ l }, k) => {
    const [dx, dy] = moves[k] ?? [0, 0];
    if (dx || dy) doc = updateLayer(doc, l.id, (x) => shiftLayer(x, dx, dy));
  });
  c.store.commit(doc, "align");
}

export function distributePicked(c: Ctx, axis: Distribute) {
  const items = movable(c);
  if (items.length < 3) return;
  const moves = distributeBoxes(
    items.map((i) => i.box),
    axis,
  );
  let doc = docOf(c);
  items.forEach(({ l }, k) => {
    const [dx, dy] = moves[k] ?? [0, 0];
    if (dx || dy) doc = updateLayer(doc, l.id, (x) => shiftLayer(x, dx, dy));
  });
  c.store.commit(doc, "distribute");
}

/** Back to the plain rectangle (distort / perspective removed). */
export function resetQuad(c: Ctx, id: string) {
  c.store.commit(
    updateLayer(docOf(c), id, (x) => {
      const transform = { ...x.transform };
      delete transform.quad;
      return { ...x, transform };
    }),
    "transform",
  );
}
