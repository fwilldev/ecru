/**
 * The editor's clipboard, layers from a selection, fills, layer order and layer turns: the small
 * commands behind Photoshop's keys (`commands.ts`). Each is one undo step.
 */
import i18n from "../../i18n";
import { toast } from "../../components";
import type { Ctx } from "./actions";
import {
  addAdjustmentOf,
  addLayer,
  canvasOf,
  clearPatch,
  importImage,
  layerBox,
  paintTarget,
  rasterFrom,
  renderLayers,
  targetMaps,
} from "./actions";
import { defaultAdjust } from "./recipe";
import {
  adjustmentLayer,
  findLayer,
  insertAbove,
  locate,
  moveLayer,
  newId,
  rasterLayer,
  turnDocument,
  updateLayer,
  type EditorDocument,
  type Layer,
  type RasterLayer,
} from "./document";
import { layerQuad } from "./text/layer";
import { ctx2d } from "./pixels";
import { greyOf, hexOf, paintWhole, selectionCanvas } from "./tools/paint";
import { isEmpty, selBounds } from "./selection/selection";

const IDENTITY = { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 };
type Box = { x: number; y: number; w: number; h: number };
interface Piece extends Box {
  canvas: HTMLCanvasElement;
}

const solo = (l: Layer): Layer => ({
  ...l,
  opacity: 1,
  blend: "normal",
  clip: false,
  visible: true,
});

const activeSel = (c: Ctx) => {
  const sel = c.store.s.sel;
  return sel && !isEmpty(sel) ? sel : null;
};

/** Pixels of `layers` inside the selection (without one: all of them), cut to their bounds. */
function piece(c: Ctx, layers: Layer[]): Piece | null {
  const { doc } = c.store.s;
  const sel = activeSel(c);
  const full = renderLayers(c, layers);
  if (sel) {
    const x = ctx2d(full);
    x.globalCompositeOperation = "destination-in";
    x.drawImage(selectionCanvas(sel, IDENTITY, doc.width, doc.height), 0, 0);
  }
  const limit = sel && selBounds(sel);
  const b = limit ?? { x: 0, y: 0, w: doc.width, h: doc.height };
  const px = ctx2d(full).getImageData(b.x, b.y, b.w, b.h).data;
  let [x0, y0, x1, y1] = [b.w, b.h, -1, -1];
  for (let i = 3, k = 0; i < px.length; i += 4, k++) {
    if (!px[i]) continue;
    const x = k % b.w;
    const y = (k - x) / b.w;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  if (x1 < 0) return null;
  const canvas = canvasOf(x1 - x0 + 1, y1 - y0 + 1);
  ctx2d(canvas).drawImage(full, -(b.x + x0), -(b.y + y0));
  return { canvas, x: b.x + x0, y: b.y + y0, w: canvas.width, h: canvas.height };
}

function layerFrom(c: Ctx, p: Piece, name = c.name("layer")): RasterLayer {
  const id = newId();
  c.pixels.put(id, p.canvas);
  const at = { x: p.x + p.w / 2, y: p.y + p.h / 2 };
  return { ...rasterLayer(name, { file: id }, p.w, p.h, at), id };
}

const nothing = () => toast({ tone: "info", title: i18n.t("editorMenu.nothingSelected") });

/** The layer whose pixels copy, cut and "layer via" read. */
export function pixelLayer(c: Ctx): Layer | null {
  const l = c.store.activeLayer();
  return l && l.kind !== "adjustment" ? l : null;
}

/** Selected pixels can be taken out of the active layer (its own pixels, not its mask). */
export function canCut(c: Ctx) {
  const tg = paintTarget(c, c.store.s);
  return !!activeSel(c) && !!tg && !tg.key.endsWith(":mask");
}

/** ⌘J / ⌘⇧J: the selected pixels of the active layer as a new layer in the same place. */
export function layerVia(c: Ctx, cut: boolean) {
  const l = pixelLayer(c);
  if (!l || !activeSel(c) || (cut && !canCut(c))) return;
  const p = piece(c, [solo(l)]);
  if (!p) return nothing();
  const made = layerFrom(c, p);
  const patch = cut ? clearPatch(c, l.id, l) : null;
  c.store.set({ sel: null });
  const doc = insertAbove(c.store.s.doc, made, l.id);
  const label = cut ? "layerViaCut" : "layerViaCopy";
  if (patch) c.store.commitPixels(label, [patch], doc);
  else c.store.commit(doc, label);
  c.store.set({ picked: [made.id], active: made.id, target: "content" });
}

/* Clipboard */

/** The last copy, with its place. `away`: the window lost the focus since, so the system's may be newer. */
let clip: (Piece & { away: boolean }) | null = null;
if (typeof window !== "undefined")
  window.addEventListener("blur", () => {
    if (clip) clip.away = true;
  });

export const clipSize = () => (clip ? [clip.w, clip.h] : null);

/** Copies the selection of the active layer (or of everything seen) here and to the system. */
export function copyPixels(c: Ctx, merged = false): boolean {
  const l = pixelLayer(c);
  if (!merged && !l) return false;
  const p = piece(c, merged || !l ? c.store.s.doc.layers : [solo(l)]);
  if (!p) {
    nothing();
    return false;
  }
  clip = { ...p, away: false };
  const png = new Promise<Blob>((ok, fail) =>
    p.canvas.toBlob((b) => (b ? ok(b) : fail(new Error("png"))), "image/png"),
  );
  // Other apps get the picture too; without the permission it stays in the editor.
  void Promise.resolve()
    .then(() => navigator.clipboard.write([new ClipboardItem({ "image/png": png })]))
    .catch(() => undefined);
  return true;
}

export function cutPixels(c: Ctx) {
  const l = pixelLayer(c);
  if (!l || !canCut(c) || !copyPixels(c)) return;
  const patch = clearPatch(c, l.id, l);
  if (patch) c.store.commitPixels("cut", [patch]);
}

function pasteClip(c: Ctx) {
  if (!clip) return false;
  const { width: W, height: H } = c.store.s.doc;
  const canvas = canvasOf(clip.w, clip.h);
  ctx2d(canvas).drawImage(clip.canvas, 0, 0);
  // In place; pieces of another, larger document go to the middle.
  const inside = clip.x < W && clip.y < H;
  const at = inside ? clip : { x: (W - clip.w) / 2, y: (H - clip.h) / 2 };
  c.store.set({ sel: null });
  addLayer(c, layerFrom(c, { ...clip, canvas, x: at.x, y: at.y }), "paste");
  return true;
}

/** An image from the system's clipboard; our own copy (same size) goes back to its place. */
export async function pasteFile(c: Ctx, f: File) {
  if (clip) {
    const bmp = await createImageBitmap(f).catch(() => null);
    // ponytail: told apart by size alone; compare pixels if two images of one size ever mix up.
    const own = bmp?.width === clip.w && bmp.height === clip.h;
    bmp?.close();
    if (own && pasteClip(c)) return;
  }
  await importImage(c, { file: f }, c.name("image"));
}

/** Paste from a menu, or when the key brought no paste event. */
export async function pastePixels(c: Ctx) {
  if (clip && !clip.away) return void pasteClip(c);
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((x) => x.startsWith("image/"));
      if (type) return await pasteFile(c, new File([await item.getType(type)], "clip", { type }));
    }
  } catch {
    // Not allowed or empty: the editor's own copy is what is left.
  }
  if (!pasteClip(c)) toast({ tone: "info", title: i18n.t("editorMenu.clipboardEmpty") });
}

/* Fills */

/** Fills the selection (or the whole layer or mask) with a colour. */
export function fillWith(c: Ctx, color: string) {
  const s = c.store.s;
  const tg = paintTarget(c, s);
  const canvas = tg && c.pixels.canvas(tg.key);
  if (!tg || !canvas) return;
  const onMask = tg.key.endsWith(":mask");
  const v = greyOf(color);
  const { toTarget } = targetMaps(c, tg.layer, s.target);
  const patch = paintWhole(tg.key, canvas, activeSel(c), toTarget, (x) => {
    x.fillStyle = onMask ? hexOf(v, v, v) : color;
    x.fillRect(0, 0, canvas.width, canvas.height);
  });
  c.pixels.touched(tg.key);
  if (onMask && tg.layer.mask) c.pixels.upload(tg.key, tg.layer.mask.feather);
  c.store.commitPixels("fill", [patch]);
}

/** ⌘⇧U as an adjustment layer: the original colours stay. */
export function desaturate(c: Ctx) {
  const { width, height } = c.store.s.doc;
  const adjust = { ...defaultAdjust(), saturation: -100 };
  addAdjustmentOf(
    c,
    adjustmentLayer(i18n.t("editorMenu.desaturate"), { type: "basic", adjust }, width, height),
  );
}

/* Layer order */

export type Order = "forward" | "backward" | "front" | "back";

const orderIndex = (at: { list: Layer[]; index: number }, to: Order) =>
  ({ forward: at.index + 2, backward: at.index - 1, front: at.list.length, back: 0 })[to];

export function canOrder(doc: EditorDocument, id: string | null, to: Order) {
  const at = id ? locate(doc.layers, id) : null;
  if (!at) return false;
  return to === "forward" || to === "front" ? at.index < at.list.length - 1 : at.index > 0;
}

export function orderLayer(c: Ctx, to: Order) {
  const { doc, active } = c.store.s;
  const at = active ? locate(doc.layers, active) : null;
  if (!at || !active || !canOrder(doc, active, to)) return;
  c.store.commit(moveLayer(doc, active, at.parent?.id ?? null, orderIndex(at, to)), "reorder");
}

/** ⌘⇧E: every visible top-level layer becomes one; hidden ones stay where they are. */
export function mergeVisible(c: Ctx) {
  const { doc } = c.store.s;
  const seen = doc.layers.filter((l) => l.visible);
  const top = seen[seen.length - 1];
  if (!top || seen.length < 2) return;
  const flat = rasterFrom(c, c.name("merged"), renderLayers(c, seen));
  const rest = doc.layers.filter((l) => !l.visible || l === top);
  const layers = rest.map((l) => (l === top ? flat : l));
  c.store.commit({ ...doc, layers }, "mergeVisible", null, {
    picked: [flat.id],
    active: flat.id,
    target: "content",
  });
}

/* Transform */

export type Turn = "cw" | "ccw" | "half" | "h" | "v";

/** Turns or flips a layer (a group: its children) about the middle of its own box. */
export function turnLayer(c: Ctx, op: Turn) {
  const { doc } = c.store.s;
  const l = c.store.activeLayer();
  const b = l && layerBox(l, doc);
  if (!l || l.locked || !b) return;
  const [cx, cy] = [b.x + b.w / 2, b.y + b.h / 2];
  // The canvas turn on a canvas as large as nothing, moved to the layer's middle and back.
  const shift = (x: Layer, dx: number, dy: number): Layer => ({
    ...x,
    transform: { ...x.transform, x: x.transform.x + dx, y: x.transform.y + dy },
    ...(x.kind === "group" ? { children: x.children.map((k) => shift(k, dx, dy)) } : {}),
  });
  const once = (x: Layer, how: "cw" | "ccw" | "h" | "v") =>
    turnDocument({ v: doc.v, seed: 0, width: 0, height: 0, layers: [x] }, how).layers[0] as Layer;
  let out = shift(l, -cx, -cy);
  if (op === "half") out = once(once(out, "cw"), "cw");
  else out = once(out, op);
  const made = shift(out, cx, cy);
  c.store.commit(
    updateLayer(doc, l.id, () => made),
    op === "h" || op === "v" ? "flip" : "transform",
  );
}

/* Layers under the pointer */

const insideQuad = (pts: [number, number][], x: number, y: number) => {
  let hit = false;
  pts.forEach(([ax, ay], i) => {
    const [bx, by] = pts[(i + 1) % pts.length] ?? [ax, ay];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) hit = !hit;
  });
  return hit;
};

/** The visible layers with something at canvas point (x, y), topmost first. */
export function layersAt(c: Ctx, x: number, y: number): Layer[] {
  const out: Layer[] = [];
  const go = (ls: Layer[]) => {
    for (const l of [...ls].reverse()) {
      if (!l.visible || l.kind === "adjustment") continue;
      if (l.kind === "group") {
        go(l.children);
        continue;
      }
      if (!insideQuad(layerQuad(l), x, y)) continue;
      const canvas = l.kind === "raster" || l.kind === "generative" ? c.pixels.canvas(l.id) : null;
      if (canvas && !l.transform.quad && !l.liquify) {
        const m = targetMaps(c, l, "content").toTarget;
        const px = Math.floor(m.a * x + m.b * y + m.c);
        const py = Math.floor(m.d * x + m.e * y + m.f);
        if (px >= 0 && py >= 0 && px < canvas.width && py < canvas.height)
          if (!ctx2d(canvas).getImageData(px, py, 1, 1).data[3]) continue;
      }
      out.push(l);
    }
  };
  go(c.store.s.doc.layers);
  return out;
}

/** Changes one layer, one undo step. */
export function patchLayerOf(c: Ctx, id: string, fn: (l: Layer) => Layer, label: string) {
  if (findLayer(c.store.s.doc.layers, id))
    c.store.commit(updateLayer(c.store.s.doc, id, fn), label);
}
