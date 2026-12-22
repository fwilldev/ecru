/**
 * The chat's and the MCP server's hands on the editor (docs/editor-pro/README.md, "Chat"): opens a
 * document on an asset without the workspace, applies editor ops (select, AI actions, layers,
 * adjustments) with the same functions the workspace uses, and saves a new asset with the document
 * behind it, so the user can open it in the Editor and a follow-up step continues the layers. The
 * core validates the ops (`src-tauri/src/editor_step.rs`) and asks over the bridge.
 */
import i18n from "../../i18n";
import type { TKey } from "../../i18n";
import type { CatalogModel } from "../../catalog/types";
import { actions, catalogOf, findAsset, getState } from "../../data/store";
import { offerKey } from "../../data/catalog";
import { toAsset } from "../../data/live";
import { markFinished } from "../../components/motion";
import { Compositor } from "./compositor/compositor";
import { BLEND_MODES } from "./compositor/blend";
import { addLayer, invertSelection, modifySelection, type Ctx } from "./actions";
import {
  ADJUSTMENT_TYPES,
  defaultAdjustment,
  parseAdjustment,
  type AdjustmentType,
} from "./adjustments";
import {
  adjustmentLayer,
  findLayer,
  locate,
  moveLayer,
  removeLayers,
  shapeLayer,
  textLayer,
  updateLayer,
  walk,
  type EditorDocument,
  type Layer,
} from "./document";
import { ensureFonts } from "./fonts";
import type { ShapeOp, TextOp } from "./localEdit";
import { makeText, prepareText, setTextFields } from "./text/layer";
import { cleanText, wantsRich } from "./text/style";
import {
  combine,
  ellipseSel,
  allSel,
  isEmpty,
  rectSel,
  selBounds,
  type Sel,
  type SelectMode,
} from "./selection/selection";
import { EdStore, initialState } from "./store";
import { docSaved } from "./storage";
import { saveEdit } from "./save";
import { loadDocument, persist } from "./Workspace";
import { sessionFor } from "./Editor";
import { ACTION_DEFS, ACTIONS, type ActionId } from "./ai/actions";
import { choicesFor, defaultChoice, modelsFor, resolveChoice } from "./ai/guide";
import { editStyle } from "./ai/actions";
import { aiPrefs } from "./ai/prefs";
import { editorCatalog, expandSides, regenSpec, type ExpandPreset } from "./ai/PromptBar";
import { snapSize } from "./ai/region";
import { estimate, runAction, type RunSpec } from "./ai/run";
import { isLocal } from "./local/catalog";
import { loadModels } from "./local/models";
import { depthOf } from "./local/SelectDialogs";
import { depthRange } from "./local/refine";
import type { Part } from "./local/infer";

export type ChatOp = Record<string, unknown> & { op: string };

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const t = (k: string, o?: Record<string, unknown>) => i18n.t(k as TKey, o ?? {});

/** Actions the `ai` op runs; the selection ones go through `select`. */
const AI_OPS = ACTIONS.filter((a) => !a.startsWith("select_"));

/** The editor action a `select` op runs through a model (null: pure selection maths). */
export function selectAction(by: string): ActionId | null {
  return by === "subject" || by === "background"
    ? "select_subject"
    : by === "part"
      ? "select_parts"
      : by === "text"
        ? "select_text"
        : null;
}

/** `layer` of an op: an id, a name (case-insensitive, topmost wins), `top` or `active`. */
export function resolveLayer(
  doc: EditorDocument,
  ref: unknown,
  active: string | null,
): Layer | null {
  const r = str(ref);
  if (!r || r === "active") return findLayer(doc.layers, active);
  if (r === "top") return doc.layers[doc.layers.length - 1] ?? null;
  const byId = findLayer(doc.layers, r);
  if (byId) return byId;
  let hit: Layer | null = null;
  walk(doc.layers, (l) => {
    if (l.name.toLowerCase() === r.toLowerCase()) hit = l;
  });
  return hit;
}

/** What the chat reads of a document: layers top first, generative settings, no pixels. */
export function describeLayers(doc: EditorDocument): unknown[] {
  const one = (l: Layer): Record<string, unknown> => {
    const base: Record<string, unknown> = {
      id: l.id,
      name: l.name,
      kind: l.kind,
      visible: l.visible,
      opacity: Math.round(l.opacity * 100),
      blend: l.blend,
    };
    if (l.mask) base.mask = true;
    if (l.kind === "generative")
      base.generated = {
        action: l.gen.action,
        prompt: l.gen.prompt,
        provider: l.gen.provider,
        model: l.gen.model,
        variants: l.gen.variants.length,
        chosen: l.gen.chosen,
        region: l.gen.region,
      };
    if (l.kind === "text") {
      base.text = l.text.text;
      base.style = { ...l.text, op: undefined, text: undefined };
    }
    if (l.kind === "adjustment") base.adjustment = l.adjust.type;
    if (l.kind === "group") base.children = [...l.children].reverse().map(one);
    return base;
  };
  return [...doc.layers].reverse().map(one);
}

/** The model an op names (offer id), else the action's default (as in the AI bar). */
export function pickModel(action: ActionId, catalog: CatalogModel[], want?: string): CatalogModel {
  const choices = choicesFor(action, catalog);
  const list = choices.map((x) => x.model);
  if (want) {
    const m = list.find((x) => offerKey(x) === want);
    if (!m) throw new Error(`${want} cannot run ${action}; see get_document › actions`);
    if (isLocal(m) && !m.installed)
      throw new Error(`${m.name} is not downloaded (Settings › Local › Editor models)`);
    return m;
  }
  const m = defaultChoice(choices, aiPrefs().last[action], offerKey);
  if (!m || (isLocal(m) && !m.installed))
    throw new Error(`no configured provider or downloaded model can run ${action}`);
  return m;
}

/** An op that re-runs a generated layer with the layer's own model. */
const isRerun = (op: ChatOp) =>
  op.op === "ai" && op.layer !== undefined && str(op.action) !== "harmonize";

/** Whether an op costs money (a provider model; local models and pure edits are free). */
export function paidModel(
  op: ChatOp,
  catalog: CatalogModel[],
  doc?: EditorDocument,
): CatalogModel | null {
  if (isRerun(op)) {
    const l = doc && resolveLayer(doc, op.layer, null);
    const m = l?.kind === "generative" ? regenSpec(l, l.gen.prompt)?.model : undefined;
    return m && !isLocal(m) ? m : null;
  }
  const action = op.op === "select" ? selectAction(str(op.by) ?? "") : (str(op.action) as ActionId);
  if (!action || ACTION_DEFS[action]?.result === "local") return null;
  const m = pickModel(action, catalog, str(op.model));
  return isLocal(m) ? null : m;
}

function namer(): Ctx["name"] {
  return (k, n) =>
    k === "adjustment" ? t(`editorPro.adjustment.${n ?? "basic"}`) : t(`editorPro.names.${k}`);
}

interface Open {
  c: Ctx;
  sourceId: string;
}

/** The last step's selection, so "select the sky" and "now fill it" can be two messages. */
let kept: { asset: string; sel: Sel } | null = null;

async function open(source: string, copy: boolean): Promise<Open> {
  const asset = findAsset(source);
  if (!asset || asset.kind !== "image") throw new Error(`no image ${source} in the library`);
  await loadModels().catch(() => undefined);
  const session = await sessionFor(source, copy);
  const comp = new Compositor(document.createElement("canvas"));
  try {
    const r = await loadDocument(session, comp, (k) => t(k));
    const store = new EdStore(initialState(r.docId, r.doc, "full"));
    if (kept?.asset === source && kept.sel.w === r.doc.width && kept.sel.h === r.doc.height)
      store.set({ sel: kept.sel });
    return { c: { store, comp, pixels: r.pixels, name: namer() }, sourceId: session.sourceId };
  } catch (e) {
    comp.dispose();
    throw e;
  }
}

async function select(c: Ctx, op: ChatOp, catalog: CatalogModel[]) {
  const { width: W, height: H } = c.store.s.doc;
  const by = str(op.by) ?? "all";
  const mode = (str(op.mode) ?? "replace") as SelectMode;
  c.store.set({ selectMode: mode });
  const action = selectAction(by);
  const shape = (s: Sel) => c.store.commitSel(combine(c.store.s.sel, s, mode), "select");
  if (action) {
    await runAction(c, {
      action,
      model: pickModel(action, catalog, str(op.model)),
      prompt: str(op.prompt) ?? "",
      count: 1,
      references: [],
      strength: 0,
      part: (str(op.part) ?? "face") as Part,
      invert: by === "background",
    });
  } else if (by === "all") shape(allSel(W, H));
  else if (by === "none") c.store.commitSel(null, "deselect");
  else if (by === "invert") invertSelection(c);
  else if (by === "box") {
    const r = (op.rect ?? {}) as Record<string, unknown>;
    const box = {
      x: (num(r.x) ?? 0) * W,
      y: (num(r.y) ?? 0) * H,
      w: (num(r.w) ?? 1) * W,
      h: (num(r.h) ?? 1) * H,
    };
    shape(op.shape === "ellipse" ? ellipseSel(W, H, box) : rectSel(W, H, box));
  } else if (by === "depth") {
    const depth = await depthOf(c);
    const near = Math.round((num(op.near) ?? 1) * 255);
    const far = Math.round((num(op.far) ?? 0.5) * 255);
    shape({
      w: W,
      h: H,
      data: depthRange(depth, far, near, Math.round((num(op.softness) ?? 0.05) * 255)),
    });
  }
  const grow = num(op.grow) ?? 0;
  if (grow > 0) modifySelection(c, "grow", grow);
  if (grow < 0) modifySelection(c, "shrink", -grow);
  const feather = num(op.feather) ?? 0;
  if (feather > 0) modifySelection(c, "feather", feather);
}

async function ai(c: Ctx, op: ChatOp, catalog: CatalogModel[]) {
  const { width: W, height: H } = c.store.s.doc;
  const prompt = str(op.prompt) ?? "";
  const target = op.layer !== undefined ? resolveLayer(c.store.s.doc, op.layer, null) : null;
  // Harmonize works on a pasted layer; for the others `layer` names a generated one to run again.
  const pasted = str(op.action) === "harmonize";
  if (op.layer !== undefined && !pasted) {
    if (target?.kind !== "generative")
      throw new Error(`layer ${String(op.layer)} is not a generated layer`);
    const spec = regenSpec(target, prompt || target.gen.prompt);
    if (!spec) throw new Error(`the model of layer ${target.name} is not available`);
    await runAction(c, spec);
    return;
  }
  const action = str(op.action) as ActionId;
  const def = ACTION_DEFS[action];
  if (pasted && op.layer !== undefined && !target) throw new Error(`no layer ${String(op.layer)}`);
  if (def.selection === "need" && (!c.store.s.sel || isEmpty(c.store.s.sel)))
    throw new Error(`${action} needs a selection; add a select op before it`);
  const model =
    def.result === "local"
      ? (modelsFor(action, catalog)[0] as CatalogModel)
      : pickModel(action, catalog, str(op.model));
  const spec: RunSpec = {
    action,
    model,
    prompt: def.prompt === "none" ? "" : prompt,
    name: t(`editorAi.actions.${action}`),
    count: def.result === "layer" ? Math.min(4, Math.max(1, num(op.variants) ?? 1)) : 1,
    references: Array.isArray(op.references)
      ? op.references.filter((x): x is string => typeof x === "string")
      : [],
    strength: (num(op.strength) ?? 30) / 100,
    sides:
      action === "expand"
        ? expandSides((str(op.aspect) ?? "grow") as ExpandPreset, W, H)
        : undefined,
    layerId: undefined,
    target: pasted
      ? (target?.id ?? c.store.s.active ?? c.store.s.doc.layers.at(-1)?.id)
      : undefined,
  };
  await runAction(c, spec);
  if (action === "extract" && op.fill_hole && c.store.s.sel) {
    await runAction(c, {
      action: "remove",
      model: pickModel("remove", catalog),
      prompt: "",
      count: 1,
      references: [],
      strength: 0,
    });
  }
}

async function setLayer(c: Ctx, op: ChatOp) {
  const s = c.store.s;
  const l = resolveLayer(s.doc, op.layer, s.active);
  if (!l) throw new Error(`no layer ${String(op.layer)}`);
  const patch: Partial<Layer> = {};
  if (str(op.name)) patch.name = str(op.name);
  if (num(op.opacity) !== undefined)
    patch.opacity = Math.min(100, Math.max(0, num(op.opacity) ?? 100)) / 100;
  if (typeof op.visible === "boolean") patch.visible = op.visible;
  const blend = str(op.blend);
  if (blend && (BLEND_MODES as readonly string[]).includes(blend))
    patch.blend = blend as Layer["blend"];
  let next = updateLayer(s.doc, l.id, (x) => ({ ...x, ...patch }) as Layer);
  if (l.kind === "adjustment" && op.values && typeof op.values === "object") {
    const adjust = adjustmentOf(l.adjust.type, op.values as Record<string, unknown>, l.adjust);
    next = updateLayer(next, l.id, (x) => ({ ...x, adjust }) as Layer);
  }
  if ((l.kind === "text" || l.kind === "shape") && op.set && typeof op.set === "object") {
    const set = op.set as Record<string, unknown>;
    if (l.kind === "text") await prepareText(cleanText({ ...l.text, ...set } as TextOp));
    next = updateLayer(next, l.id, (x) =>
      x.kind === "text"
        ? setTextFields(x, set as Partial<TextOp>, cleanText)
        : x.kind === "shape"
          ? { ...x, shape: { ...x.shape, ...set, op: "shape" } as ShapeOp }
          : x,
    );
  }
  c.store.commit(next, "chat");
}

function adjustmentOf(
  type: AdjustmentType,
  values: Record<string, unknown>,
  base = defaultAdjustment(type),
) {
  const merged =
    base.type === "basic"
      ? { ...base, adjust: { ...base.adjust, ...values } }
      : { ...base, ...values, type };
  return parseAdjustment(merged) ?? base;
}

function moveTo(c: Ctx, op: ChatOp) {
  const s = c.store.s;
  const l = resolveLayer(s.doc, op.layer, s.active);
  const at = l && locate(s.doc.layers, l.id);
  if (!l || !at) throw new Error(`no layer ${String(op.layer)}`);
  const n = (at.parent?.children ?? s.doc.layers).length;
  const to = str(op.to) ?? "up";
  const index =
    { top: n, bottom: 0, up: at.index + 2, down: Math.max(0, at.index - 1) }[to] ?? at.index;
  c.store.commit(moveLayer(s.doc, l.id, at.parent?.id ?? null, Math.min(n, index)), "chat");
}

async function apply(c: Ctx, op: ChatOp, catalog: CatalogModel[]) {
  const { width: W, height: H } = c.store.s.doc;
  switch (op.op) {
    case "select":
      return select(c, op, catalog);
    case "ai":
      return ai(c, op, catalog);
    case "text": {
      const o = op as unknown as TextOp;
      if (wantsRich(o)) {
        const rich = cleanText(o);
        await prepareText(rich);
        return addLayer(c, makeText(rich, W, H), "chat");
      }
      await ensureFonts([o.font ?? "archivo"]);
      return addLayer(c, textLayer(o.text.slice(0, 40), o, W, H), "chat");
    }
    case "shape":
      return addLayer(c, shapeLayer(c.name("shape"), op as unknown as ShapeOp, W, H), "chat");
    case "adjustment": {
      const type = str(op.type) as AdjustmentType;
      if (!ADJUSTMENT_TYPES.includes(type))
        throw new Error(`unknown adjustment ${String(op.type)}`);
      const values = (op.values ?? {}) as Record<string, unknown>;
      const l = adjustmentLayer(
        str(op.name) ?? c.name("adjustment", type),
        adjustmentOf(type, values),
        W,
        H,
      );
      return addLayer(c, l, "chat");
    }
    case "set_layer":
      return setLayer(c, op);
    case "remove_layer": {
      const l = resolveLayer(c.store.s.doc, op.layer, c.store.s.active);
      if (!l) throw new Error(`no layer ${String(op.layer)}`);
      return c.store.commit(removeLayers(c.store.s.doc, [l.id]), "chat");
    }
    case "move_layer":
      return moveTo(c, op);
    default:
      throw new Error(`unknown editor op ${op.op}`);
  }
}

function selectionInfo(sel: Sel | null) {
  if (!sel || isEmpty(sel)) return null;
  const b = selBounds(sel);
  let sum = 0;
  for (const v of sel.data) sum += v;
  return { ...b, coveragePct: Math.round((sum / 255 / sel.data.length) * 1000) / 10 };
}

/** Runs `ops` on `source`: each op as the workspace would, numbered errors. */
async function runOps(c: Ctx, ops: ChatOp[], catalog: CatalogModel[], skipPaid: boolean) {
  const skipped: string[] = [];
  for (const [i, op] of ops.entries()) {
    try {
      if (
        skipPaid &&
        (op.op === "ai" || op.op === "select") &&
        paidModel(op, catalog, c.store.s.doc)
      ) {
        skipped.push(`op ${i + 1} (${op.op} ${String(op.action ?? op.by)}): paid, not previewed`);
        continue;
      }
      await apply(c, op, catalog);
    } catch (e) {
      throw new Error(`op ${i + 1} (${op.op}): ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  await c.pixels.sync(c.store.s.doc);
  return skipped;
}

export interface StepArgs {
  source: string;
  ops: ChatOp[];
  project: string | null;
  name: string;
}

/** `editor_step`: runs the ops headlessly and saves a new asset with the document behind it. */
export async function editorStep(a: StepArgs) {
  const { c, sourceId } = await open(a.source, true);
  try {
    await runOps(c, a.ops, editorCatalog(), false);
    const doc = c.store.s.doc;
    const docId = c.store.s.docId;
    await persist(c, sourceId);
    kept = null;
    if (getState().scenario !== "live")
      return { assetId: null, docId, layers: describeLayers(doc) };
    const canvas = c.comp.exportCanvas(doc);
    const blob = await new Promise<Blob>((ok, fail) =>
      canvas.toBlob((b) => (b ? ok(b) : fail(new Error("encode"))), "image/png"),
    );
    canvas.width = canvas.height = 0;
    const item = await saveEdit(blob, {
      sourceId,
      recipe: null,
      doc: docId,
      project: a.project,
      name: a.name,
    });
    await docSaved(docId, item.id);
    if (c.store.s.sel && !isEmpty(c.store.s.sel)) kept = { asset: item.id, sel: c.store.s.sel };
    const made = toAsset(item, catalogOf(getState()), a.project);
    markFinished([made.id]);
    actions.addAssets([made]);
    return { assetId: item.id, docId, layers: describeLayers(doc) };
  } finally {
    c.comp.dispose();
  }
}

/** Per action: whether it can run and the first few models (id for the `model` field). */
function actionsInfo(catalog: CatalogModel[], size: [number, number]) {
  return Object.fromEntries(
    ACTIONS.map((a) => {
      // Recommended models first (the AI bar's order), then a few more.
      const list =
        ACTION_DEFS[a].result === "local"
          ? []
          : choicesFor(a, catalog).filter((x) => !isLocal(x.model) || x.model.installed);
      const auto = resolveChoice(list, aiPrefs().last[a], offerKey)?.choice.model;
      const first = list.filter((x, i) => i < 5 || x.model === auto);
      return [
        a,
        {
          available: ACTION_DEFS[a].result === "local" || list.length > 0,
          models: first.map(({ model: m, reason, recommended }) => ({
            id: offerKey(m),
            // What a step without `model` runs: the AI bar's Auto model, or the user's own pick.
            ...(m === auto ? { auto: true } : {}),
            name: m.name,
            provider: m.provider,
            style: editStyle(m) ?? reason,
            recommended,
            free: isLocal(m),
            usd: isLocal(m)
              ? 0
              : estimate(
                  { action: a, model: m, prompt: "", count: 1, references: [], strength: 0.3 },
                  snapSize(...size),
                ),
          })),
        },
      ];
    }),
  );
}

/** `get_document`: the document an asset opens as (read only, nothing copied or saved). */
export async function editorGet(assetId: string) {
  const { c } = await open(assetId, false);
  try {
    const { doc } = c.store.s;
    return {
      assetId,
      width: doc.width,
      height: doc.height,
      layers: describeLayers(doc),
      selection: selectionInfo(c.store.s.sel),
      actions: actionsInfo(editorCatalog(), [doc.width, doc.height]),
      aiOps: AI_OPS,
    };
  } finally {
    c.comp.dispose();
  }
}

/** `preview_document`: free ops applied to a throwaway copy, a small JPEG and the layers. */
export async function editorPreview(assetId: string, ops: ChatOp[], max: number) {
  const { c } = await open(assetId, false);
  try {
    const skipped = await runOps(c, ops, editorCatalog(), true);
    const thumb = c.comp.thumbnail(c.store.s.doc, max);
    const image = thumb.toDataURL("image/jpeg", 0.8);
    thumb.width = thumb.height = 0;
    return {
      image,
      layers: describeLayers(c.store.s.doc),
      selection: selectionInfo(c.store.s.sel),
      skipped,
    };
  } finally {
    c.comp.dispose();
  }
}

/** `editor_quote`: model, provider and catalog price of every paid op, before the user clicks Run. */
export async function editorQuote(source: string, ops: ChatOp[]) {
  await loadModels().catch(() => undefined);
  const catalog = editorCatalog();
  const a = findAsset(source);
  const size = snapSize(a?.width || 1024, a?.height || 1024);
  let total = 0;
  let unknown = false;
  const paid = [];
  let doc: EditorDocument | undefined;
  if (ops.some(isRerun)) {
    // Only the document knows which model made a layer.
    const opened = await open(source, false).catch(() => null);
    doc = opened?.c.store.s.doc;
    opened?.c.comp.dispose();
    // A layer an earlier op of this step makes has no known price yet.
    if (ops.some((o) => isRerun(o) && !(doc && resolveLayer(doc, o.layer, null)))) unknown = true;
  }
  for (const [i, op] of ops.entries()) {
    if (op.op !== "ai" && op.op !== "select") continue;
    let m: CatalogModel | null;
    try {
      m = paidModel(op, catalog, doc);
    } catch (e) {
      throw new Error(`op ${i + 1}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!m) continue;
    const action =
      op.op === "select"
        ? (selectAction(str(op.by) ?? "") as ActionId)
        : isRerun(op)
          ? "instruct"
          : (str(op.action) as ActionId);
    const count =
      ACTION_DEFS[action].result === "layer" ? Math.min(4, Math.max(1, num(op.variants) ?? 1)) : 1;
    const usd = estimate(
      { action, model: m, prompt: "", count, references: [], strength: 0.3 },
      size,
    );
    if (usd === null) unknown = true;
    else total += usd;
    paid.push({ op: i + 1, action, model: offerKey(m), name: m.name, provider: m.provider, usd });
  }
  return { paid, totalUsd: unknown && !total ? null : total, unknown };
}
