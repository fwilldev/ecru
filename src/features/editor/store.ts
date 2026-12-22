/**
 * Editor state: document and history, layer and pixel selection, tool and options. History = document
 * snapshots (structural sharing) plus before/after pixel patches, bounded by `HISTORY_BYTES`.
 */
import { useSyncExternalStore } from "react";
import type { EditorDocument, Layer } from "./document";
import { findLayer, removeLayers } from "./document";
import type { Sel, SelectMode } from "./selection/selection";
import type { CatalogModel } from "../../catalog/types";
import { BLACK, WHITE } from "./colors";

export type ToolId =
  | "move"
  | "crop"
  | "brush"
  | "eraser"
  | "fill"
  | "gradient"
  | "eyedropper"
  | "text"
  | "shape"
  | "marquee"
  | "ellipse"
  | "lasso"
  | "polygon"
  | "selbrush"
  | "wand"
  | "object"
  | "hand"
  | "zoom"
  | "clone"
  | "heal"
  | "spot"
  | "remove"
  | "dodge"
  | "burn"
  | "sponge"
  | "blur"
  | "sharpen"
  | "smudge"
  | "liquify";

/** Tools that share a toolbar slot (the options bar switches between them). */
export const TOOL_SLOTS: ToolId[][] = [
  ["spot", "remove", "heal"],
  ["dodge", "burn", "sponge"],
  ["blur", "sharpen", "smudge"],
];

export interface PixelPatch {
  /** Pixel canvas key: a layer id or `<id>:mask`. */
  key: string;
  x: number;
  y: number;
  before: ImageData;
  after: ImageData;
  /** The whole canvas, whose size may differ between the sides (canvas turns). */
  full?: boolean;
}

/** A liquify stroke: the layer's whole displacement field before and after. */
export interface FieldPatch {
  key: string;
  field: true;
  before: Float32Array | null;
  after: Float32Array;
}

export type Patch = PixelPatch | FieldPatch;

const patchBytes = (p: Patch) =>
  "field" in p
    ? (p.before?.byteLength ?? 0) + p.after.byteLength
    : p.before.data.length + p.after.data.length;

export interface Entry {
  label: string;
  doc: EditorDocument;
  sel: Sel | null;
  patches?: Patch[];
  /** Edits with the same key (one slider drag) collapse into this entry until `seal`. */
  key?: string | null;
}

export interface BrushOpts {
  size: number;
  /** 0…100 */
  hardness: number;
  opacity: number;
  flow: number;
  /** 0…100: pulls the stroke behind the pointer like a string. */
  smoothing: number;
  pressure: boolean;
}

export interface RetouchOpts extends BrushOpts {
  /** 0…100 per dab (dodge, burn, sponge, blur, sharpen, smudge). */
  strength: number;
  range: "shadows" | "midtones" | "highlights";
  saturate: boolean;
}

export interface View {
  /** Canvas pixels → CSS pixels. */
  zoom: number;
  /** Offset of the canvas centre from the stage centre, CSS pixels. */
  panX: number;
  panY: number;
  /** Fit the canvas into the stage on the next layout. */
  fit: boolean;
}

/** Dialogs any menu, context menu or key can open (`Dialogs.tsx`). */
export type DialogId =
  | "grow"
  | "shrink"
  | "border"
  | "feather"
  | "smooth"
  | "range"
  | "refine"
  | "depth"
  | "fill"
  | "export"
  | "batch"
  | "models";

/** The text being typed on the canvas: its layer, the selection and what an input method composes. */
export interface TextEdit {
  id: string;
  start: number;
  end: number;
  /** The caret is at `start` (selected backwards). */
  back: boolean;
  composing: [number, number] | null;
}

export interface EdState {
  docId: string;
  doc: EditorDocument;
  /** The document as opened ("before"). */
  opened: EditorDocument;
  history: Entry[];
  index: number;
  /** Selected layers; `active` is the one the tools work on. */
  picked: string[];
  active: string | null;
  /** What painting tools paint on: the layer's pixels or its mask. */
  target: "content" | "mask";
  tool: ToolId;
  fg: string;
  bg: string;
  sel: Sel | null;
  selShow: "ants" | "tint";
  selectMode: SelectMode;
  brush: BrushOpts;
  eraser: BrushOpts;
  selbrush: BrushOpts;
  wand: { tolerance: number; contiguous: boolean; allLayers: boolean };
  fill: { tolerance: number; contiguous: boolean };
  gradient: { kind: "linear" | "radial"; toTransparent: boolean };
  shape: "rect" | "ellipse" | "line";
  crop: { x: number; y: number; w: number; h: number } | null;
  cropAspect: string;
  view: View;
  compare: boolean;
  split: number | null;
  /** "mask": the Composer's mask mode (selection tools only, returns the selection). */
  mode: "full" | "mask";
  /** The space bar is held: temporary hand. */
  space: boolean;
  /** A held modifier's temporary tool (with Space: the zoom); see `toolOf`. */
  hold: "move" | "eyedropper" | "zoom" | "zoomOut" | null;
  dialog: DialogId | null;
  /** The Remove brush waits for an OK to its price; `sel` is what was painted. */
  removeAsk: { sel: Sel; model: CatalogModel; usd: number | null } | null;
  /** The side panels are shown. */
  panels: boolean;
  /** The layer whose name is being edited in the Layers panel. */
  renaming: string | null;
  /** The selection before the last deselect, for Reselect. */
  lastSel: Sel | null;
  /** Bumped when pixels change without a document change (forces a redraw). */
  pixelTick: number;
  retouch: RetouchOpts;
  /** Clone / heal source: Alt-click sets `src`; aligned keeps the offset across strokes. */
  clone: { src: [number, number] | null; offset: [number, number] | null; aligned: boolean };
  spot: BrushOpts;
  liquify: { mode: "push" | "bloat" | "pucker" | "reconstruct"; size: number; strength: number };
  /** Corner handles of the move tool: scale, or distort / perspective (quad). */
  transformMode: "scale" | "distort" | "perspective";
  rulers: boolean;
  guidesShown: boolean;
  grid: { show: boolean; size: number };
  snap: boolean;
  textEdit: TextEdit | null;
  /** Size the user chose for new text, canvas pixels; null follows the visible area. */
  textSize: number | null;
}

/** Memory budget of undo steps: pixel patches and selection buffers. */
export const HISTORY_BYTES = 512 * 1024 * 1024;
const MAX_STEPS = 200;

const brush = (size: number): BrushOpts => ({
  size,
  hardness: 80,
  opacity: 100,
  flow: 100,
  smoothing: 20,
  pressure: true,
});

export function initialState(
  docId: string,
  doc: EditorDocument,
  mode: EdState["mode"] = "full",
): EdState {
  const top = doc.layers[doc.layers.length - 1]?.id ?? null;
  return {
    docId,
    doc,
    opened: doc,
    history: [{ label: "open", doc, sel: null }],
    index: 0,
    picked: top ? [top] : [],
    active: top,
    target: "content",
    tool: mode === "mask" ? "selbrush" : "move",
    fg: BLACK,
    bg: WHITE,
    sel: null,
    selShow: "ants",
    selectMode: "replace",
    brush: brush(40),
    eraser: brush(40),
    selbrush: { ...brush(60), hardness: 60 },
    wand: { tolerance: 32, contiguous: true, allLayers: true },
    fill: { tolerance: 32, contiguous: true },
    gradient: { kind: "linear", toTransparent: false },
    shape: "rect",
    crop: null,
    cropAspect: "free",
    view: { zoom: 1, panX: 0, panY: 0, fit: true },
    compare: false,
    split: null,
    mode,
    space: false,
    hold: null,
    dialog: null,
    removeAsk: null,
    panels: true,
    renaming: null,
    lastSel: null,
    pixelTick: 0,
    retouch: {
      ...brush(60),
      hardness: 50,
      strength: 50,
      range: "midtones",
      saturate: false,
    },
    clone: { src: null, offset: null, aligned: true },
    spot: { ...brush(40), hardness: 70 },
    liquify: { mode: "push", size: 120, strength: 50 },
    transformMode: "scale",
    rulers: false,
    guidesShown: true,
    grid: { show: false, size: 64 },
    snap: true,
    textEdit: null,
    textSize: null,
  };
}

/** The tool the pointer works with: a held key's temporary one, else the chosen one. */
export const toolOf = (s: Pick<EdState, "tool" | "hold">): ToolId =>
  s.hold === "zoomOut" ? "zoom" : (s.hold ?? s.tool);

const entryBytes = (e: Entry) =>
  (e.sel?.data.length ?? 0) + (e.patches ?? []).reduce((n, p) => n + patchBytes(p), 0);

/** Drops the oldest steps beyond the budget (the current one always stays). */
export function trimHistory(history: Entry[], index: number, budget = HISTORY_BYTES) {
  let h = history;
  let i = index;
  let bytes = h.reduce((n, e) => n + entryBytes(e), 0);
  while ((h.length > MAX_STEPS || bytes > budget) && i > 0) {
    bytes -= entryBytes(h[0] as Entry);
    h = h.slice(1);
    i--;
  }
  return { history: h, index: i };
}

type Listener = () => void;

export class EdStore {
  private listeners = new Set<Listener>();
  /** Applies pixel patches (undo/redo); set by the workspace. */
  applyPatches: (patches: Patch[], side: "before" | "after") => void = () => undefined;
  /** Called after every document or pixel change (autosave). */
  onChange: () => void = () => undefined;
  /** A stroke is running: autosave and other background work wait. */
  painting = false;
  /** Tools, the last used first: a key shared by several tools picks the first of its own. */
  used: ToolId[] = [];
  /**
   * The running text session (`text/session.ts`). While it runs, `doc` shows the text as typed but
   * the history does not know it yet; every other step ends the session first.
   */
  text: { end: () => void; undo: () => void; redo: () => void } | null = null;

  constructor(public s: EdState) {}

  get = () => this.s;

  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };

  set(patch: Partial<EdState> | ((s: EdState) => Partial<EdState>)) {
    const p = typeof patch === "function" ? patch(this.s) : patch;
    const typing = this.s.textEdit?.id;
    if (
      this.text &&
      ((p.tool && p.tool !== "text") || (p.active !== undefined && p.active !== typing))
    )
      this.text.end();
    if (p.tool) this.used = [p.tool, ...this.used.filter((x) => x !== p.tool)];
    const lastSel = p.sel !== undefined && this.s.sel && !p.sel ? { lastSel: this.s.sel } : null;
    this.s = { ...this.s, ...p, ...lastSel };
    for (const l of this.listeners) l();
  }

  /** Ends a running text session; `doc` comes back without the layer when that stayed empty. */
  private settled(doc: EditorDocument) {
    const id = this.s.textEdit?.id;
    if (!this.text || !id) return doc;
    this.text.end();
    return findLayer(this.s.doc.layers, id) ? doc : removeLayers(doc, [id]);
  }

  /** A document change as one undo step (or folded into the last one with the same `key`). */
  commit(
    doc: EditorDocument,
    label: string,
    key: string | null = null,
    extra: Partial<EdState> = {},
  ) {
    doc = this.settled(doc);
    const s = this.s;
    const top = s.history[s.index];
    if (key !== null && top?.key === key) {
      const history = [...s.history.slice(0, s.index), { ...top, doc }];
      this.set({ doc, history, ...extra });
    } else {
      const entry: Entry = { label, doc, sel: s.sel, key };
      const t = trimHistory([...s.history.slice(0, s.index + 1), entry], s.index + 1);
      this.set({ doc, ...t, ...extra });
    }
    this.onChange();
  }

  /** Ends a run of keyed edits (slider released). */
  seal() {
    const s = this.s;
    const top = s.history[s.index];
    if (top?.key) {
      const history = [...s.history];
      history[s.index] = { ...top, key: null };
      this.set({ history });
    }
  }

  /** A pixel edit (already drawn) as one undo step; `doc` when the document changed too. */
  commitPixels(label: string, patches: Patch[], doc: EditorDocument = this.s.doc) {
    doc = this.settled(doc);
    const s = this.s;
    const entry: Entry = { label, doc, sel: s.sel, patches };
    const t = trimHistory([...s.history.slice(0, s.index + 1), entry], s.index + 1);
    this.set({ doc, ...t, pixelTick: s.pixelTick + 1 });
    this.onChange();
  }

  /** A selection change as one undo step. */
  commitSel(sel: Sel | null, label: string) {
    this.text?.end();
    const s = this.s;
    const entry: Entry = { label, doc: s.doc, sel };
    const t = trimHistory([...s.history.slice(0, s.index + 1), entry], s.index + 1);
    this.set({ sel, ...t });
  }

  /** Jumps to history step `i` (undo, redo or a click in the history panel). */
  goto(i: number) {
    this.text?.end();
    const s = this.s;
    if (i < 0 || i >= s.history.length || i === s.index) return;
    if (i < s.index)
      for (let k = s.index; k > i; k--)
        this.applyPatches([...(s.history[k]?.patches ?? [])].reverse(), "before");
    else
      for (let k = s.index + 1; k <= i; k++)
        this.applyPatches(s.history[k]?.patches ?? [], "after");
    const e = s.history[i] as Entry;
    const exists = (id: string | null) => !!findLayer(e.doc.layers, id);
    const picked = s.picked.filter(exists);
    this.set({
      index: i,
      doc: e.doc,
      sel: e.sel,
      picked: picked.length ? picked : e.doc.layers.slice(-1).map((l) => l.id),
      active: exists(s.active) ? s.active : (e.doc.layers[e.doc.layers.length - 1]?.id ?? null),
      pixelTick: s.pixelTick + 1,
    });
    this.onChange();
  }

  /** While typing, undo and redo belong to the text. */
  undo = () => (this.text ? this.text.undo() : this.goto(this.s.index - 1));
  redo = () => (this.text ? this.text.redo() : this.goto(this.s.index + 1));

  pick(id: string, how: "only" | "toggle" | "range" = "only") {
    const s = this.s;
    let picked = [id];
    if (how === "toggle")
      picked = s.picked.includes(id) ? s.picked.filter((x) => x !== id) : [...s.picked, id];
    this.set({ picked: picked.length ? picked : [id], active: id, target: "content" });
  }

  activeLayer(): Layer | null {
    return findLayer(this.s.doc.layers, this.s.active);
  }
}

let current: EdStore | null = null;
const hostListeners = new Set<Listener>();

export const edStore = () => current;

export function setEdStore(s: EdStore | null) {
  current = s;
  for (const l of hostListeners) l();
}

export const useEdStore = () =>
  useSyncExternalStore(
    (l) => {
      hostListeners.add(l);
      return () => hostListeners.delete(l);
    },
    () => current,
  );

/** Reads a slice of the open editor's state (re-renders when it changes). */
export function useEd<T>(store: EdStore, pick: (s: EdState) => T): T {
  return useSyncExternalStore(store.subscribe, () => pick(store.s));
}
