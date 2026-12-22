/**
 * Starting and ending the retouch tools on the stage: clone / heal (source point, aligned offset),
 * dodge / burn / sponge / blur / sharpen / smudge, liquify strokes on a layer's displacement field
 * and spot removal (the brushed spot goes through the local Remove of P3).
 */
import i18n from "../../../i18n";
import { toast } from "../../../components";
import type { Ctx } from "../actions";
import * as act from "../actions";
import { hugText, unhugText } from "../text/layer";
import { isRich } from "../text/style";
import { contentSize, updateLayer, type Layer } from "../document";
import { contentToCanvas, inv, project } from "../compositor/perspective";
import { liqFile } from "../pixels";
import type { EdState, FieldPatch } from "../store";
import type { Sel } from "../selection/selection";
import { isEmpty, selBounds } from "../selection/selection";
import { dab, newField, type Field } from "./liquify";
import { dabsAlong, type Pt } from "./paint";
import { RetouchStroke, type RetouchTool } from "./retouchStroke";
import { isLocal, localOffers } from "../local/catalog";
import type { CatalogModel } from "../../../catalog/types";
import { offerKey } from "../../../data/catalog";
import { choicesFor, resolveChoice } from "../ai/guide";
import { aiPrefs } from "../ai/prefs";
import { editorCatalog } from "../ai/PromptBar";
import { estimate, regionFor, type RunSpec } from "../ai/run";
import { modelsState } from "../local/models";
import { startRun } from "../ai/state";

export const RETOUCH: RetouchTool[] = [
  "clone",
  "heal",
  "dodge",
  "burn",
  "sponge",
  "blur",
  "sharpen",
  "smudge",
];
export const isRetouch = (t: string): t is RetouchTool => (RETOUCH as string[]).includes(t);

/** Tools that draw a round brush cursor. */
export const BRUSH_CURSOR = new Set<string>([
  "brush",
  "eraser",
  "selbrush",
  "spot",
  "remove",
  "liquify",
  ...RETOUCH,
]);

export function brushSize(s: EdState): number {
  if (s.tool === "brush" || s.tool === "eraser" || s.tool === "selbrush") return s[s.tool].size;
  if (s.tool === "spot" || s.tool === "remove") return s.spot.size;
  if (s.tool === "liquify") return s.liquify.size;
  return s.retouch.size;
}

export interface RetouchStart {
  stroke: RetouchStroke;
  key: string;
  map: (p: Pt) => Pt;
}

/**
 * Starts a retouch stroke at canvas point `p`, or sets the clone source (Alt-click). Null when there
 * is nothing to paint on or no source yet (with a hint).
 */
export function startRetouch(c: Ctx, s: EdState, p: Pt, alt: boolean): RetouchStart | null {
  const tool = s.tool as RetouchTool;
  const cloning = tool === "clone" || tool === "heal";
  if (cloning && alt) {
    c.store.set({ clone: { ...s.clone, src: p, offset: null } });
    return null;
  }
  if (cloning && !s.clone.src) {
    toast({ tone: "info", title: i18n.t("editorRetouch.needSource") });
    return null;
  }
  const tg = act.paintTarget(c, s);
  if (!tg) return null;
  const canvas = c.pixels.canvas(tg.key) as HTMLCanvasElement;
  const { toTarget, scale } = act.targetMaps(c, tg.layer, s.target);
  let off: Pt = [0, 0];
  if (cloning && s.clone.src) {
    const canvasOff: Pt =
      s.clone.aligned && s.clone.offset
        ? s.clone.offset
        : [s.clone.src[0] - p[0], s.clone.src[1] - p[1]];
    if (s.clone.aligned) c.store.set({ clone: { ...s.clone, offset: canvasOff } });
    off = [
      toTarget.a * canvasOff[0] + toTarget.b * canvasOff[1],
      toTarget.d * canvasOff[0] + toTarget.e * canvasOff[1],
    ];
  }
  const stroke = new RetouchStroke(canvas, tool, s.retouch, s.sel, toTarget, scale, off);
  const map = (q: Pt): Pt => [
    toTarget.a * q[0] + toTarget.b * q[1] + toTarget.c,
    toTarget.d * q[0] + toTarget.e * q[1] + toTarget.f,
  ];
  return { stroke, key: tg.key, map };
}

export interface LiquifyDrag {
  layer: string;
  field: Field;
  before: Float32Array | null;
  /** The layer has no field yet: the first stroke adds its ref. */
  fresh: boolean;
  toContent: (p: Pt) => Pt;
  /** Content pixels per canvas pixel. */
  scale: number;
  last: Pt;
  carry: number;
}

const liquifiable = (l: Layer | null): l is Layer =>
  !!l &&
  !l.locked &&
  l.visible &&
  (l.kind === "raster" || l.kind === "generative" || l.kind === "text" || l.kind === "shape");

export function canLiquify(c: Ctx, s: EdState) {
  return liquifiable(c.store.activeLayer()) && s.mode === "full";
}

export function startLiquify(c: Ctx, s: EdState, p: Pt): LiquifyDrag | null {
  const l = c.store.activeLayer();
  if (!liquifiable(l)) return null;
  // Typing changes the size of a text; the field covers its whole frame instead.
  if (l.kind === "text" && l.block) {
    const whole = unhugText(l);
    c.store.set({ doc: updateLayer(s.doc, l.id, () => whole) });
    return startLiquify(c, c.store.s, p);
  }
  const { w, h } = contentSize(l, s.doc);
  const existing = c.pixels.field(l.id);
  const fresh = !existing || !l.liquify;
  const field = existing && l.liquify ? existing : newField(w, h);
  const before = existing && l.liquify ? existing.data.slice() : null;
  if (fresh) c.pixels.putField(l.id, field);
  const back = inv(contentToCanvas(l.transform, w, h));
  const toContent = (q: Pt): Pt => project(back, q[0], q[1]);
  const a = toContent([0, 0]);
  const b = toContent([1, 0]);
  const scale = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const start = toContent(p);
  const drag: LiquifyDrag = {
    layer: l.id,
    field,
    before,
    fresh,
    toContent,
    scale,
    last: start,
    carry: 0,
  };
  liquifyTo(c, s, drag, p);
  return drag;
}

/** Applies liquify dabs from the last position to canvas point `p`. */
export function liquifyTo(c: Ctx, s: EdState, d: LiquifyDrag, p: Pt) {
  const q = d.toContent(p);
  const r = (s.liquify.size / 2) * d.scale;
  const k = s.liquify.strength / 100;
  const spacing = Math.max(1, r * 0.15);
  const { dabs, carry } =
    s.liquify.mode === "push" ? dabsAlong(d.last, q, spacing, d.carry) : { dabs: [q], carry: 0 };
  d.carry = carry;
  let prev = d.last;
  for (const at of dabs) {
    const delta: Pt = [at[0] - prev[0], at[1] - prev[1]];
    const rect = dab(d.field, s.liquify.mode, at, r, k, delta);
    if (rect) c.pixels.touchedField(d.layer, rect);
    prev = at;
  }
  if (s.liquify.mode !== "push" || dabs.length) d.last = s.liquify.mode === "push" ? prev : q;
}

export function endLiquify(c: Ctx, d: LiquifyDrag) {
  const patch: FieldPatch = {
    key: d.layer,
    field: true,
    before: d.before,
    after: d.field.data.slice(),
  };
  const doc = d.fresh
    ? updateLayer(c.store.s.doc, d.layer, (x) => ({
        ...x,
        liquify: { file: liqFile(x.id), w: d.field.w, h: d.field.h },
      }))
    : c.store.s.doc;
  c.store.commitPixels("liquify", [patch], doc);
}

/** Removes the layer's liquify (reconstruct all). */
export function resetLiquify(c: Ctx, l: Layer) {
  if (!l.liquify) return;
  c.store.commit(
    updateLayer(c.store.s.doc, l.id, (x) => {
      const out = { ...x };
      delete out.liquify;
      return out.kind === "text" && isRich(out.text) ? hugText(out) : out;
    }),
    "liquifyReset",
  );
}

/**
 * Spot removal: the brushed spot becomes a temporary selection and runs Remove with the default
 * local model (MI-GAN unless the user picked LaMa as default); the selection comes back after.
 */
export async function spotRemove(c: Ctx, spot: Sel) {
  if (isEmpty(spot)) return;
  const offers = localOffers(modelsState().list).filter((m) => m.purpose === "erase");
  const model = offers.find((m) => m.installed);
  if (!model) {
    toast({ tone: "info", title: i18n.t("editorRetouch.spotNeedsModel") });
    return;
  }
  await removeSpot(c, spot, model, i18n.t("editorRetouch.spotName"));
}

async function removeSpot(c: Ctx, spot: Sel, model: CatalogModel, name: string) {
  const { sel, lastSel } = c.store.s;
  c.store.set({ sel: spot });
  try {
    await startRun(c, { ...REMOVE, model, name });
  } finally {
    // The painted spot was never the user's selection: Reselect must not bring it back.
    c.store.set({ sel });
    c.store.set({ lastSel });
  }
}

const REMOVE = {
  action: "remove",
  prompt: "",
  count: 1,
  references: [],
  strength: 0,
} as const satisfies Partial<RunSpec>;

/** The model the Remove brush runs (the AI bar's choice for Remove) and what `area` costs. */
export function removeModel(catalog: CatalogModel[], area: [number, number]) {
  const model = resolveChoice(choicesFor("remove", catalog), aiPrefs().last.remove, offerKey)
    ?.choice.model;
  if (!model) return null;
  return { model, usd: isLocal(model) ? 0 : estimate({ ...REMOVE, model }, area) };
}

/** Prices the user said yes to in this session, per model: up to them the brush runs at once. */
const agreed = new Map<string, number>();

/** Remove brush: what was painted goes when the pointer comes up, after an OK to the price once. */
export function brushRemove(c: Ctx, sel: Sel) {
  const { width: W, height: H } = c.store.s.doc;
  const b = selBounds(sel);
  if (!b) return;
  const r = regionFor("remove", b, W, H);
  const plan = removeModel(editorCatalog(), [r.w, r.h]);
  if (!plan || (isLocal(plan.model) && !plan.model.installed)) {
    toast({ tone: "info", title: i18n.t("editorRetouch.removeNoModel") });
    return;
  }
  const { model, usd } = plan;
  if (usd === 0 || (usd !== null && usd <= (agreed.get(offerKey(model)) ?? 0)))
    void removeSpot(c, sel, model, i18n.t("editorPro.tool.remove"));
  else c.store.set({ removeAsk: { sel, model, usd } });
}

/** The answer to the price question; an unknown price is asked every time. */
export function answerRemove(c: Ctx, yes: boolean) {
  const ask = c.store.s.removeAsk;
  c.store.set({ removeAsk: null });
  if (!ask || !yes) return;
  if (ask.usd !== null) agreed.set(offerKey(ask.model), ask.usd);
  void removeSpot(c, ask.sel, ask.model, i18n.t("editorPro.tool.remove"));
}
