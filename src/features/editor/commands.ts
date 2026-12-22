/**
 * One table of editor commands: the menu bar, the context menus and the keys all run these, so label,
 * key and availability cannot drift apart. A command's key is the registry entry `editor.<id>`, its
 * label `editorCmd.<id>` in the language file.
 */
import { toast } from "../../components";
import i18n from "../../i18n";
import { SHORTCUTS, type ShortcutId } from "../../shortcuts/registry";
import type { Ctx, ModifyOp } from "./actions";
import * as act from "./actions";
import * as ops from "./layerOps";
import type { AdjustmentType } from "./adjustments";
import { CROP_ASPECTS } from "./aspects";
import { setAi } from "./ai/state";
import type { ActionId } from "./ai/actions";
import { BLACK, WHITE } from "./colors";
import type { Layer } from "./document";
import type { DialogId, EdState } from "./store";
import { stepBrush } from "./tools/keys";
import { stepZoom, zoomAt } from "./tools/view";
import { convertText } from "./text/layer";
import {
  openText,
  patchLayer,
  patchText,
  setCaret,
  textRange,
  textTarget,
  typeText,
} from "./text/session";

export interface Command {
  run: (c: Ctx) => void | Promise<void>;
  /** Missing: always. */
  enabled?: (c: Ctx) => boolean;
  /** Shown as a checked entry while true. */
  on?: (c: Ctx) => boolean;
  /** Also in the Composer's mask mode. */
  mask?: true;
  /** Works inside a running text session (the others end it first). */
  text?: true;
  danger?: true;
}

const hasSel = (c: Ctx) => !!c.store.s.sel;
const active = (c: Ctx) => c.store.activeLayer();
const layer = (c: Ctx) => !!active(c);
const picture = (c: Ctx) => !!ops.pixelLayer(c);
const paintable = (c: Ctx) => !!act.paintTarget(c, c.store.s);
const movable = (c: Ctx) => picture(c) && !active(c)?.locked;
const isText = (c: Ctx) => !!textTarget(c);
const maskOf = (c: Ctx) => !!active(c)?.mask;

const set = (patch: Partial<EdState>) => (c: Ctx) => c.store.set(patch);
const dialog = (d: DialogId) => set({ dialog: d });
const modify = (op: ModifyOp): Command => ({ run: dialog(op), enabled: hasSel, mask: true });
const adjust = (type: AdjustmentType): Command => ({ run: (c) => act.addAdjustment(c, type) });
const order = (to: ops.Order): Command => ({
  run: (c) => ops.orderLayer(c, to),
  enabled: (c) => ops.canOrder(c.store.s.doc, c.store.s.active, to),
});
const turn = (op: ops.Turn): Command => ({ run: (c) => ops.turnLayer(c, op), enabled: movable });
const mode = (transformMode: EdState["transformMode"]): Command => ({
  run: (c) => c.store.set({ tool: "move", crop: null, transformMode }),
  enabled: (c) => movable(c) && active(c)?.kind !== "group",
});
const patch = (c: Ctx, fn: (l: Layer) => Layer, label: string) => {
  const l = active(c);
  if (l) ops.patchLayerOf(c, l.id, fn, label);
};
const patchMask = (c: Ctx, fn: (m: NonNullable<Layer["mask"]>) => NonNullable<Layer["mask"]>) =>
  patch(c, (l) => (l.mask ? { ...l, mask: fn(l.mask) } : l), "mask");

/** Opens the AI bar on an action, ready to type. */
const ai = (pick: ActionId, enabled?: (c: Ctx) => boolean): Command => ({
  run: () => {
    setAi({ pick, open: true });
    window.setTimeout(
      () =>
        document.querySelector<HTMLElement>("input.edp-ai-prompt, .edp-ai-prompt input")?.focus(),
      50,
    );
  },
  enabled,
});

export function zoomCentre(c: Ctx, z: number) {
  const box = document.querySelector(".edp-stage")?.getBoundingClientRect();
  const stage = { w: box?.width ?? 800, h: box?.height ?? 600 };
  c.store.set({ view: zoomAt(c.store.s.view, stage, z, [stage.w / 2, stage.h / 2]) });
}

/** The text being typed (or picked): its characters `start` … `end`. */
function picked(c: Ctx) {
  const l = textTarget(c);
  const [start, end] = textRange(c);
  return { all: l?.text.text ?? "", start, end };
}
const replaceText = (c: Ctx, by: string) => {
  const { all, start, end } = picked(c);
  const at = start + by.length;
  typeText(c, all.slice(0, start) + by + all.slice(end), at, at, null);
};
const copyText = async (c: Ctx) => {
  const { all, start, end } = picked(c);
  await navigator.clipboard.writeText(all.slice(start, end));
};
const typing = (c: Ctx) => !!c.store.text;
const textPicked = (c: Ctx) => typing(c) && picked(c).start !== picked(c).end;

const TABLE = {
  /* File and history */
  undo: { run: (c) => c.store.undo(), enabled: (c) => c.store.s.index > 0, mask: true },
  redo: {
    run: (c) => c.store.redo(),
    enabled: (c) => c.store.s.index < c.store.s.history.length - 1,
    mask: true,
  },
  save: { run: () => document.querySelector<HTMLButtonElement>(".edp-save")?.click() },
  export: { run: dialog("export") },
  batch: { run: dialog("batch") },

  /* Selection and clipboard */
  selectAll: { run: act.selectAll, mask: true },
  deselect: { run: (c) => void act.deselect(c), enabled: hasSel, mask: true },
  reselect: {
    run: (c) => {
      const { lastSel } = c.store.s;
      if (lastSel) c.store.commitSel(lastSel, "reselect");
    },
    // A crop or a turn in between changes the canvas: the old selection no longer fits it.
    enabled: ({ store: { s } }) =>
      !s.sel && !!s.lastSel && s.lastSel.w === s.doc.width && s.lastSel.h === s.doc.height,
    mask: true,
  },
  invertSelection: { run: act.invertSelection, mask: true },
  grow: modify("grow"),
  shrink: modify("shrink"),
  border: modify("border"),
  feather: modify("feather"),
  smooth: modify("smooth"),
  refineEdge: { run: dialog("refine"), enabled: hasSel, mask: true },
  colorRange: { run: dialog("range"), mask: true },
  depthRange: { run: dialog("depth"), mask: true },
  selectObject: { run: set({ tool: "object" }), mask: true },
  selectSubject: ai("select_subject"),
  selectParts: ai("select_parts"),
  saveAsMask: { run: (c) => act.addMask(c), enabled: (c) => hasSel(c) && layer(c) && !maskOf(c) },
  selectionFromMask: { run: (c) => act.selectionFrom(c, "mask"), enabled: maskOf },
  selectionFromAlpha: { run: (c) => act.selectionFrom(c, "alpha"), enabled: picture },
  showTint: {
    run: (c) => c.store.set({ selShow: c.store.s.selShow === "ants" ? "tint" : "ants" }),
    on: (c) => c.store.s.selShow === "tint",
    mask: true,
  },
  copy: { run: (c) => void ops.copyPixels(c), enabled: picture },
  copyMerged: { run: (c) => void ops.copyPixels(c, true) },
  cut: { run: ops.cutPixels, enabled: ops.canCut },
  paste: { run: ops.pastePixels },
  clear: {
    run: (c) => {
      const tg = act.paintTarget(c, c.store.s);
      if (tg) act.clearSelected(c, tg.key, tg.layer);
    },
    enabled: (c) => hasSel(c) && paintable(c),
  },

  /* Fill */
  fillFg: { run: (c) => ops.fillWith(c, c.store.s.fg), enabled: paintable },
  fillBg: { run: (c) => ops.fillWith(c, c.store.s.bg), enabled: paintable },
  fillDialog: { run: dialog("fill"), enabled: (c) => paintable(c) || hasSel(c) },

  /* Layers */
  newLayer: { run: act.addEmptyRaster },
  layerViaCopy: {
    run: (c) => (hasSel(c) ? ops.layerVia(c, false) : act.duplicatePicked(c)),
    enabled: (c) => (hasSel(c) ? picture(c) : layer(c)),
  },
  layerViaCut: { run: (c) => ops.layerVia(c, true), enabled: ops.canCut },
  duplicate: { run: act.duplicatePicked, enabled: layer },
  deleteLayer: { run: act.deletePicked, enabled: layer, danger: true },
  rename: {
    run: (c) => c.store.set({ renaming: c.store.s.active, panels: true }),
    enabled: layer,
  },
  mergeDown: {
    run: act.mergeDown,
    enabled: (c) => act.canMergeDown(c.store.s.doc, c.store.s.active),
  },
  mergeVisible: {
    run: ops.mergeVisible,
    enabled: (c) => c.store.s.doc.layers.filter((l) => l.visible).length > 1,
  },
  flatten: { run: act.flattenAll },
  group: { run: act.addGroup },
  ungroup: { run: act.ungroupActive, enabled: (c) => active(c)?.kind === "group" },
  clip: {
    run: (c) => patch(c, (l) => ({ ...l, clip: !l.clip }), "clip"),
    enabled: layer,
    on: (c) => !!active(c)?.clip,
  },
  lock: {
    run: (c) => patch(c, (l) => ({ ...l, locked: !l.locked }), "lock"),
    enabled: layer,
    on: (c) => !!active(c)?.locked,
  },
  rasterize: { run: act.rasterizeActive, enabled: (c) => act.canRasterize(active(c)) },
  forward: order("forward"),
  backward: order("backward"),
  toFront: order("front"),
  toBack: order("back"),
  freeTransform: { ...mode("scale"), enabled: movable },
  distort: mode("distort"),
  perspective: mode("perspective"),
  rotateLeft: turn("ccw"),
  rotateRight: turn("cw"),
  rotateHalf: turn("half"),
  flipH: turn("h"),
  flipV: turn("v"),

  /* Masks */
  addMask: { run: (c) => act.addMask(c), enabled: (c) => layer(c) && !maskOf(c) },
  maskEnabled: {
    run: (c) => patchMask(c, (m) => ({ ...m, enabled: !m.enabled })),
    enabled: maskOf,
    on: (c) => !!active(c)?.mask?.enabled,
  },
  applyMask: {
    run: act.applyMask,
    enabled: (c) => maskOf(c) && active(c)?.kind !== "adjustment",
  },
  invertMask: { run: (c) => patchMask(c, (m) => ({ ...m, invert: !m.invert })), enabled: maskOf },
  deleteMask: { run: act.deleteMask, enabled: maskOf, danger: true },

  /* Image */
  basic: adjust("basic"),
  levels: adjust("levels"),
  curves: adjust("curves"),
  hsl: adjust("hsl"),
  balance: adjust("color_balance"),
  bw: adjust("bw"),
  lut: adjust("lut"),
  posterize: adjust("posterize"),
  threshold: adjust("threshold"),
  invertColors: {
    // On a mask the key inverts the mask, as in Photoshop.
    run: (c) =>
      c.store.s.target === "mask" && maskOf(c)
        ? patchMask(c, (m) => ({ ...m, invert: !m.invert }))
        : act.addAdjustment(c, "invert"),
  },
  desaturate: { run: ops.desaturate },
  canvasLeft: { run: (c) => act.turnCanvas(c, "ccw") },
  canvasRight: { run: (c) => act.turnCanvas(c, "cw") },
  canvasFlipH: { run: (c) => act.turnCanvas(c, "h") },
  canvasFlipV: { run: (c) => act.turnCanvas(c, "v") },

  /* Crop */
  cropTool: { run: set({ tool: "crop" }) },
  cropApply: {
    run: (c) => {
      if (c.store.s.crop) act.applyCrop(c, c.store.s.crop);
    },
    enabled: (c) => !!c.store.s.crop,
  },
  cropReset: { run: set({ crop: null, cropAspect: "free" }) },
  cropCancel: { run: set({ crop: null, tool: "move" }) },

  /* View */
  zoomIn: { run: (c) => zoomCentre(c, stepZoom(c.store.s.view.zoom, 1)), mask: true },
  zoomOut: { run: (c) => zoomCentre(c, stepZoom(c.store.s.view.zoom, -1)), mask: true },
  fit: { run: (c) => c.store.set({ view: { ...c.store.s.view, fit: true } }), mask: true },
  actualSize: { run: (c) => zoomCentre(c, 1), mask: true },
  rulers: {
    run: (c) => c.store.set({ rulers: !c.store.s.rulers }),
    on: (c) => c.store.s.rulers,
  },
  grid: {
    run: (c) => c.store.set({ grid: { ...c.store.s.grid, show: !c.store.s.grid.show } }),
    on: (c) => c.store.s.grid.show,
  },
  guides: {
    run: (c) => c.store.set({ guidesShown: !c.store.s.guidesShown }),
    on: (c) => c.store.s.guidesShown,
  },
  clearGuides: {
    run: (c) => {
      const next = { ...c.store.s.doc };
      delete next.guides;
      c.store.commit(next, "guidesClear");
    },
    enabled: (c) => !!c.store.s.doc.guides?.length,
  },
  snap: { run: (c) => c.store.set({ snap: !c.store.s.snap }), on: (c) => c.store.s.snap },
  panels: { run: (c) => c.store.set({ panels: !c.store.s.panels }), on: (c) => c.store.s.panels },
  toControls: {
    run: () => document.querySelector<HTMLElement>(".edp-head button")?.focus(),
    mask: true,
  },
  // Held: `Workspace.tsx` ends it when the key comes up.
  compare: { run: set({ compare: true }), mask: true },

  /* Painting */
  swapColors: { run: (c) => c.store.set({ fg: c.store.s.bg, bg: c.store.s.fg }) },
  defaultColors: { run: set({ fg: BLACK, bg: WHITE }) },
  brushSmaller: { run: (c) => stepBrush(c.store, "size", -1), mask: true },
  brushBigger: { run: (c) => stepBrush(c.store, "size", 1), mask: true },
  brushSofter: { run: (c) => stepBrush(c.store, "hardness", -1), mask: true },
  brushHarder: { run: (c) => stepBrush(c.store, "hardness", 1), mask: true },

  /* Text */
  editText: {
    run: (c) => {
      const l = textTarget(c);
      if (l) openText(c, l.id);
    },
    enabled: (c) => isText(c) && !typing(c),
  },
  textCut: {
    run: async (c) => {
      await copyText(c);
      replaceText(c, "");
    },
    enabled: textPicked,
    text: true,
  },
  textCopy: { run: copyText, enabled: textPicked, text: true },
  textPaste: {
    run: async (c) => replaceText(c, await navigator.clipboard.readText()),
    enabled: typing,
    text: true,
  },
  textSelectAll: { run: (c) => setCaret(c, 0, picked(c).all.length), enabled: typing, text: true },
  convertText: { run: (c) => patchLayer(c, convertText), enabled: isText },
  textLeft: { run: (c) => patchText(c, { align: "left" }), enabled: isText, text: true },
  textCenter: { run: (c) => patchText(c, { align: "center" }), enabled: isText, text: true },
  textRight: { run: (c) => patchText(c, { align: "right" }), enabled: isText, text: true },

  /* AI: these open the bar, where model and price are shown before Run. */
  generativeFill: ai("fill", hasSel),
  removeArea: ai("remove", hasSel),
  editWithAi: ai("instruct"),
  generativeExpand: ai("expand"),
  removeBackground: ai("bg_remove"),
  replaceBackground: ai("bg_replace"),
  harmonize: ai("harmonize", (c) => picture(c) && c.store.s.doc.layers.length > 1),
  modelGuide: { run: dialog("models") },
} satisfies Record<string, Command>;

type CropId = `crop_${(typeof CROP_ASPECTS)[number]}`;
const crops = Object.fromEntries(
  CROP_ASPECTS.map((a) => [
    `crop_${a}`,
    {
      run: (c: Ctx) => act.setCropAspect(c, a),
      on: (c: Ctx) => c.store.s.cropAspect === a,
    } satisfies Command,
  ]),
) as Record<CropId, Command>;

export type CommandId = keyof typeof TABLE | CropId;
export const COMMANDS: Record<CommandId, Command> = { ...TABLE, ...crops };

export const commandLabel = (id: CommandId) =>
  id.startsWith("crop_") ? `editor.aspects.${id.slice(5).replace(":", "x")}` : `editorCmd.${id}`;

export const commandKey = (id: CommandId): ShortcutId | undefined =>
  `editor.${id}` in SHORTCUTS ? (`editor.${id}` as ShortcutId) : undefined;

export const canRun = (id: CommandId, c: Ctx) => {
  const cmd = COMMANDS[id];
  return (c.store.s.mode === "full" || !!cmd.mask) && (cmd.enabled?.(c) ?? true);
};

/** Runs a command if it can run now; a text being typed is finished first. */
export async function runCommand(id: CommandId, c: Ctx) {
  const cmd = COMMANDS[id];
  try {
    if (c.store.text && !cmd.text) {
      c.store.text.end();
      // The command reads the text's pixels, which arrive asynchronously.
      await c.pixels.sync(c.store.s.doc);
    }
    if (canRun(id, c)) await cmd.run(c);
  } catch (e) {
    toast({ tone: "err", title: i18n.t("editorMenu.failed"), description: String(e) });
  }
}
