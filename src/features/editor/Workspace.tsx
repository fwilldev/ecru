/**
 * The editor workspace: loads the session into a document, owns the compositor, the pixel store and
 * the state store, and lays out header, tools, stage and panels. Autosaves the draft to app.db.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Columns2,
  Eye,
  Maximize,
  PanelRight,
  Redo2,
  Save,
  SlidersHorizontal,
  Sparkles,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
  ChevronDown,
} from "lucide-react";
import {
  Button,
  Dialog,
  EmptyState,
  IconButton,
  Menu,
  MenuContent,
  MenuCheckboxItem,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  Section,
  Segmented,
  Skeleton,
  Slider,
  cx,
  markFinished,
  toast,
} from "../../components";
import i18n, { type TKey } from "../../i18n";
import { SHORTCUTS, findShortcut, isEditable, shortcutIds } from "../../shortcuts/registry";
import { actions, findAsset, getState } from "../../data/store";
import { toAsset } from "../../data/live";
import { AssetPicker, fullOf } from "../references/common";
import { Compositor, contentKey, TEXTURE_BUDGET } from "./compositor/compositor";
import {
  DOC_MAX,
  DOC_VERSION,
  rasterLayer,
  newDocument,
  newId,
  parseDocument,
  serializeDocument,
  updateLayer,
  type EditorDocument,
  type Layer,
} from "./document";
import { fromLocalOps, fromRecipe } from "./legacy";
import { Pixels } from "./pixels";
import { EdStore, initialState, setEdStore, useEd, type DialogId, type ToolId } from "./store";
import { AlphaBadge } from "./AlphaNotice";
import { Stage } from "./Stage";
import { Toolbar, ToolOptions, TOOLS } from "./panels/Tools";
import { LayersPanel } from "./panels/Layers";
import { PropertiesPanel, QuickAdjust } from "./panels/Properties";
import { HistoryPanel } from "./panels/History";
import { PromptBar, VariantsStrip } from "./ai/PromptBar";
import { setAi } from "./ai/state";
import { DepthRangeDialog, RefineEdgeDialog } from "./local/SelectDialogs";
import { ExportDialog } from "./panels/ExportDialog";
import { BatchDialog } from "./panels/BatchDialog";
import type { Ctx } from "./actions";
import * as act from "./actions";
import { loadSource } from "./renderer";
import { saveEdit, exportType, type SaveFormat } from "./save";
import { blobPut, docDelete, docGet, docPut, docSaved, THUMB, THUMB_FILE } from "./storage";
import { combine, isEmpty } from "./selection/selection";
import { encodeMask } from "./ai/mask";
import { stepZoom } from "./tools/view";
import { loadImage, measurer, type LocalOp } from "./localEdit";
import { ensureFonts } from "./fonts";
import type { Recipe } from "./recipe";
import "./editor.css";
import { BLACK, GREY, WHITE } from "./colors";
import { COMMANDS, canRun, runCommand, zoomCentre, type CommandId } from "./commands";
import { fillWith, pasteFile } from "./layerOps";
import {
  EDIT_MENU,
  IMAGE_MENU,
  LAYER_BAR_MENU,
  MenuEntries,
  SELECT_MENU,
  StageMenu,
  VIEW_MENU,
  focusEditor,
  type Entry,
} from "./menus";
import { HELD, applyPercent, digitOf, holdFor, letterOf, percentOf, toolFor } from "./tools/keys";
import { ModelGuide } from "./ai/ModelGuide";
import { RemovePrice } from "./tools/RemovePrice";

export type OpenAs =
  | { kind: "new" }
  /** A new canvas without a source asset; `color` null = transparent. */
  | { kind: "blank"; w: number; h: number; color: string | null }
  | { kind: "draft"; docId: string }
  | { kind: "recipe"; recipe: Recipe }
  | { kind: "local"; ops: LocalOp[] };

export interface Session {
  /** The asset the document edits; "" for a blank canvas or an imported PSD. */
  sourceId: string;
  open: OpenAs;
  mode: "full" | "mask";
  /** Mask mode: receives the selection as a b/w PNG (white = change). */
  onMask?: (file: File) => void;
  notice?: "reopened" | "continued" | "design";
}

type Loaded =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; c: Ctx; original: [number, number]; work: [number, number] };

const AUTOSAVE_MS = 1200;

export async function loadDocument(s: Session, comp: Compositor, t: (k: TKey) => string) {
  let bitmap: ImageBitmap | null = null;
  let original: [number, number] | null = null;
  if (s.sourceId) {
    const asset = findAsset(s.sourceId);
    const url = (asset && fullOf(asset.id)) ?? `media://asset/${s.sourceId}`;
    const r = await loadSource(url, Math.min(DOC_MAX, comp.maxTexture));
    bitmap = r.bitmap;
    original = r.original;
  }
  const [bw, bh] = bitmap ? [bitmap.width, bitmap.height] : [0, 0];
  let docId = newId();
  let doc: EditorDocument;
  switch (s.open.kind) {
    case "draft": {
      const row = await docGet(s.open.docId);
      const parsed = row?.data ? parseDocument(row.data) : null;
      if (!row || !parsed) throw new Error(t("editorPro.draftMissing"));
      docId = row.id;
      doc = parsed;
      break;
    }
    case "recipe":
      doc = fromRecipe(s.open.recipe, s.sourceId, bw, bh);
      break;
    case "local": {
      const ops = s.open.ops;
      const logos: Record<string, { w: number; h: number }> = {};
      for (const o of ops)
        if (o.op === "overlay_image" && !logos[o.asset]) {
          const img = await loadImage(fullOf(o.asset) ?? `media://asset/${o.asset}`).catch(
            () => null,
          );
          if (img) logos[o.asset] = { w: img.naturalWidth || 1, h: img.naturalHeight || 1 };
        }
      await ensureFonts(ops.flatMap((o) => (o.op === "text" ? [o.font ?? "archivo"] : [])));
      const ctx = document.createElement("canvas").getContext("2d");
      if (!ctx) throw new Error("canvas");
      doc = fromLocalOps(ops, s.sourceId, bw, bh, logos, measurer(ctx));
      break;
    }
    case "blank":
      doc = blankDocument(s.open, t("editorHome.background"));
      break;
    default:
      if (!bitmap) throw new Error(t("editor.loadFailed"));
      doc = newDocument(s.sourceId, bw, bh);
  }
  const pixels = new Pixels(comp, docId);
  if (bitmap) {
    // The opened source: "before" of compare, and the background's pixels when they still are it.
    const canvas = document.createElement("canvas");
    canvas.width = bw;
    canvas.height = bh;
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
    bitmap.close();
    comp.upload(contentKey("before"), canvas, bw, bh);
    for (const l of doc.layers)
      if (
        l.kind === "raster" &&
        !l.look &&
        "asset" in l.pixels &&
        l.pixels.asset === s.sourceId &&
        l.w === bw &&
        l.h === bh
      )
        pixels.seed(l.id, canvas);
  }
  if (s.open.kind === "blank") {
    const bg = doc.layers[0];
    const canvas = document.createElement("canvas");
    canvas.width = doc.width;
    canvas.height = doc.height;
    const ctx = canvas.getContext("2d");
    if (ctx && s.open.color) {
      ctx.fillStyle = s.open.color;
      ctx.fillRect(0, 0, doc.width, doc.height);
    }
    if (bg) pixels.put(bg.id, canvas);
  }
  await pixels.sync(doc);
  const size: [number, number] = [doc.width, doc.height];
  return {
    docId,
    doc,
    pixels,
    original: original ?? size,
    work: bitmap ? ([bw, bh] as [number, number]) : size,
  };
}

/** A blank canvas: one pixel layer, filled with `color` or transparent. */
function blankDocument(o: { w: number; h: number; color: string | null }, name: string) {
  const w = Math.round(Math.min(DOC_MAX, Math.max(1, o.w)));
  const h = Math.round(Math.min(DOC_MAX, Math.max(1, o.h)));
  const id = newId();
  const doc: EditorDocument = {
    v: DOC_VERSION,
    width: w,
    height: h,
    layers: [{ ...rasterLayer(name, { file: id }, w, h), id }],
    seed: 1,
  };
  return doc;
}

/** Saves the open workspace's pending draft now (before another session replaces it). */
let flushPending: (() => Promise<void>) | null = null;
export const flushWorkspace = () => flushPending?.() ?? Promise.resolve();

export function Workspace({
  session: s,
  hidden = false,
  onClose,
}: {
  session: Session;
  /** On another page: kept with its history, not shown. */
  hidden?: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const root = useRef<HTMLDivElement>(null);
  const store = loaded.state === "ready" ? loaded.c.store : null;

  // Held keys end wherever they come up, and when the window or the page goes away.
  useEffect(() => {
    if (!store) return;
    const release = () => {
      const { space, hold, compare } = store.s;
      if (space || hold || compare) store.set({ space: false, hold: null, compare: false });
    };
    const up = (e: globalThis.KeyboardEvent) => {
      // macOS reports no keyup for a key released while ⌘ is down: ⌘ up ends Space as well.
      if (store.s.space && (e.key === " " || e.key === "Meta")) store.set({ space: false });
      if (store.s.hold || e.key === " ") setHold(store, e);
    };
    if (hidden) {
      release();
      store.text?.end();
    }
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", release);
    return () => {
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", release);
    };
  }, [store, hidden]);

  useEffect(() => {
    const el = root.current;
    if (!hidden) el?.focus();
    // A hidden element can keep the focus in WebKit; its key handler (which stops propagation for
    // the modal editor) would then swallow the next page's shortcuts.
    else if (el && el.contains(document.activeElement))
      (document.activeElement as HTMLElement).blur();
  }, [hidden]);

  useEffect(() => {
    let gone = false;
    let comp: Compositor | null = null;
    let store: EdStore | null = null;
    let timer = 0;
    void (async () => {
      try {
        comp = new Compositor(document.createElement("canvas"));
      } catch {
        if (!gone) setLoaded({ state: "error", message: t("editor.noWebgl") });
        return;
      }
      try {
        const r = await loadDocument(s, comp, t);
        if (gone) return;
        store = new EdStore(initialState(r.docId, r.doc, s.mode));
        const st = store;
        const c: Ctx = {
          store: st,
          comp,
          pixels: r.pixels,
          name: (k, n) =>
            k === "adjustment"
              ? t(`editorPro.adjustment.${n ?? "basic"}` as TKey)
              : t(`editorPro.names.${k}` as TKey),
        };
        let lastDoc = st.s.doc;
        st.subscribe(() => {
          if (st.s.doc === lastDoc) return;
          lastDoc = st.s.doc;
          void r.pixels.sync(lastDoc).then(() => st.set({ pixelTick: st.s.pixelTick + 1 }));
        });
        if (s.mode === "full") {
          const save = () => {
            // A new stroke or a text being typed: save after it.
            if (st.painting || st.text) return st.onChange();
            timer = 0;
            void persist(c, s.sourceId);
          };
          st.onChange = () => {
            window.clearTimeout(timer);
            timer = window.setTimeout(save, AUTOSAVE_MS);
          };
          flushPending = async () => {
            st.text?.end();
            if (!timer) return saves.get(c);
            window.clearTimeout(timer);
            timer = 0;
            await persist(c, s.sourceId);
          };
        }
        setEdStore(st);
        setLoaded({ state: "ready", c, original: r.original, work: r.work });
      } catch (e) {
        if (!gone)
          setLoaded({ state: "error", message: String(e instanceof Error ? e.message : e) });
      }
    })();
    return () => {
      gone = true;
      flushPending = null;
      window.clearTimeout(timer);
      setAi({ strip: null, phase: null, pick: null, open: true });
      setEdStore(null);
      comp?.dispose();
    };
    // The session is fixed for the workspace's lifetime (keyed by the host).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      ref={root}
      className="editor edp"
      hidden={hidden}
      role="dialog"
      aria-modal
      aria-label={t(s.mode === "mask" ? "mask.title" : "editorPro.title")}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (hidden) return;
        // The editor is modal: app shortcuts below it (timeline, Inspector) must not fire.
        e.stopPropagation();
        // Menus and dialogs are portals: their keys (Esc closing a menu) are not editor keys.
        if (!e.currentTarget.contains(e.target as Node)) return;
        if (loaded.state !== "ready") {
          if (e.key === "Escape") onClose();
          return;
        }
        handleKey(e, loaded.c, onClose);
      }}
      onPaste={(e) => {
        if (loaded.state !== "ready" || isEditable(e.target) || s.mode !== "full") return;
        const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/"));
        window.clearTimeout(pasteTimer);
        e.preventDefault();
        if (!files.length) void runCommand("paste", loaded.c);
        for (const f of files) void pasteFile(loaded.c, f).catch(importFailed);
      }}
      onKeyUp={() => {
        // Any key coming up ends the comparison: "\\" takes two or three keys on some layouts.
        if (loaded.state === "ready" && loaded.c.store.s.compare)
          loaded.c.store.set({ compare: false });
      }}
    >
      {loaded.state === "ready" ? (
        <Ready
          c={loaded.c}
          session={s}
          original={loaded.original}
          work={loaded.work}
          onClose={onClose}
        />
      ) : (
        <>
          <div className="ed-head">
            <h2 className="t-panel">{t(s.mode === "mask" ? "mask.title" : "editorPro.title")}</h2>
            <span className="ed-grow" />
            <Button variant="ghost" icon={<X />} onClick={onClose}>
              {t("common.cancel")}
            </Button>
          </div>
          <div className="edp-loading">
            {loaded.state === "error" ? (
              <EmptyState
                compact
                error
                icon={<SlidersHorizontal />}
                title={t("editor.loadFailed")}
                body={loaded.message}
              />
            ) : (
              <Skeleton width={480} height={320} />
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** Resolves in a later task while no stroke is running, so background work never delays one. */
async function idle(c: Ctx) {
  do await new Promise((r) => window.setTimeout(r, c.store.painting ? 100 : 0));
  while (c.store.painting);
}

/** The running save of each document: saves follow each other, never overlap. */
const saves = new WeakMap<Ctx, Promise<void>>();

export function persist(c: Ctx, source: string): Promise<void> {
  const next = (saves.get(c) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => writeDraft(c, source));
  saves.set(c, next);
  return next;
}

async function writeDraft(c: Ctx, source: string) {
  const doc = await c.pixels.persist(c.store.s.doc, () => idle(c));
  await docPut(c.store.s.docId, source || null, serializeDocument(doc));
  // The Editor page shows drafts with this thumbnail (JPEG, small).
  await idle(c);
  const thumb = c.comp.thumbnail(c.store.s.doc, THUMB);
  const blob = await new Promise<Blob | null>((ok) => thumb.toBlob(ok, "image/jpeg", 0.8));
  if (blob) await blobPut(c.store.s.docId, THUMB_FILE, blob).catch(() => undefined);
}

function handleKey(e: KeyboardEvent<HTMLDivElement>, c: Ctx, close: () => void) {
  const store = c.store;
  const s = store.s;
  const typing = isEditable(e.target);
  if (typing) {
    // Esc leaves the field and gives the keys back to the editor.
    if (e.key === "Escape") e.currentTarget.focus();
    return;
  }
  if (store.text) {
    // A control has the focus while text is being typed: the keys still belong to the text.
    if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      store.text.end();
    } else if (!(e.target as HTMLElement).closest("button, [role=slider], [role=radio]"))
      e.currentTarget.querySelector<HTMLElement>("[data-canvas-text]")?.focus();
    return;
  }
  if (e.key === " ") {
    if (!s.space) store.set({ space: true });
    setHold(store, e);
    e.preventDefault();
    return;
  }
  setHold(store, e);
  if (e.key === "Escape") {
    e.preventDefault();
    if (s.crop) store.set({ crop: null });
    else if (s.tool !== "move" && s.mode === "full") store.set({ tool: "move" });
    else close();
    return;
  }
  if (e.key === "Enter" && s.tool === "crop" && s.crop) {
    e.preventDefault();
    act.applyCrop(c, s.crop);
    return;
  }
  // A focused slider, menu or list takes its arrow keys itself; nudging the layer as well moved it.
  const own =
    e.target instanceof HTMLElement &&
    e.target.closest(
      "[role=slider], [role=menu], [role=listbox], [role=radiogroup], [role=tablist]",
    );
  if (s.tool === "move" && e.key.startsWith("Arrow") && !own) {
    const l = store.activeLayer();
    if (!l || l.locked || l.kind === "adjustment") return;
    e.preventDefault();
    const n = e.shiftKey ? 10 : 1;
    const dx = e.key === "ArrowLeft" ? -n : e.key === "ArrowRight" ? n : 0;
    const dy = e.key === "ArrowUp" ? -n : e.key === "ArrowDown" ? n : 0;
    const shift = (x: Layer): Layer => {
      const mask = x.mask?.linked ? { ...x.mask, x: x.mask.x + dx, y: x.mask.y + dy } : x.mask;
      const out: Layer = mask ? { ...x, mask } : x;
      return out.kind === "group"
        ? { ...out, children: out.children.map(shift) }
        : { ...out, transform: { ...x.transform, x: x.transform.x + dx, y: x.transform.y + dy } };
    };
    store.commit(updateLayer(s.doc, l.id, shift), "move", `nudge:${l.id}`);
    return;
  }
  const inMode = (id: ToolId) => s.mode === "full" || !!TOOLS.find((x) => x.id === id)?.mask;
  const letter = letterOf(e);
  const tool = letter && toolFor(letter, e.shiftKey, s.tool, store.used, inMode);
  if (tool) {
    e.preventDefault();
    if (!e.repeat) store.set({ tool, crop: tool === "crop" ? s.crop : null });
    return;
  }
  const digit = digitOf(e);
  if (digit !== null) {
    e.preventDefault();
    if (!e.repeat) applyPercent(store, percentOf(digit, e.shiftKey, e.timeStamp), e.shiftKey);
    return;
  }
  // Tab moves the focus inside the panels and the bar; on the canvas it hides the panels.
  if (e.key === "Tab" && e.target !== e.currentTarget) return;
  const id = findShortcut(e, EDITOR_KEYS);
  if (!id) return;
  if (id === "editor.paste") {
    // The paste event brings the system's image; without one the editor's own copy is used.
    window.clearTimeout(pasteTimer);
    pasteTimer = window.setTimeout(() => void runCommand("paste", c), 120);
    return;
  }
  e.preventDefault();
  if (id === "editor.liquify") {
    if (inMode("liquify")) store.set({ tool: "liquify" });
    return;
  }
  const name = id.slice(7) as CommandId;
  if (e.repeat && !REPEAT.has(name)) return;
  // With a selection the key clears its pixels, as in Photoshop; the menu entry deletes the layer.
  void runCommand(name === "deleteLayer" && canRun("clear", c) ? "clear" : name, c);
}

const EDITOR_KEYS = shortcutIds.filter(
  (id) =>
    id.startsWith("editor.") &&
    !HELD.includes(id) &&
    (SHORTCUTS[id].group !== "editorTools" || id === "editor.liquify"),
);
/** Commands a held key repeats. */
const REPEAT = new Set<CommandId>([
  "brushSmaller",
  "brushBigger",
  "brushSofter",
  "brushHarder",
  "zoomIn",
  "zoomOut",
  "undo",
  "redo",
]);

let pasteTimer = 0;

const importFailed = (e: unknown) =>
  toast({ tone: "err", title: i18n.t("editorPro.importFailed"), description: String(e) });

function setHold(
  store: EdStore,
  e: { metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean },
) {
  // A running stroke keeps its tool.
  const hold = store.painting ? null : holdFor(store.s, e);
  if (hold !== store.s.hold) store.set({ hold });
}

const GRID_SIZES = [8, 16, 32, 64, 128, 256];

function Ready({
  c,
  session: s,
  original,
  work,
  onClose,
}: {
  c: Ctx;
  session: Session;
  original: [number, number];
  work: [number, number];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const store = c.store;
  const mask = s.mode === "mask";
  const doc = useEd(store, (x) => x.doc);
  // Mask mode only: the end of a stroke must not render every panel.
  const sel = useEd(store, (x) => mask && !!x.sel);
  const noMask = useEd(store, (x) => mask && (!x.sel || isEmpty(x.sel)));
  const compare = useEd(store, (x) => x.compare);
  const split = useEd(store, (x) => x.split);
  // A text layer's settings come before the adjustments of the whole image.
  const typing = useEd(store, () => store.activeLayer()?.kind === "text");
  const panel = useEd(store, (x) => x.panels);
  const dialog = useEd(store, (x) => x.dialog);
  const show = (d: DialogId | null) => store.set({ dialog: d });
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [picking, setPicking] = useState(false);
  const grid = useEd(store, (x) => x.grid);
  useEffect(() => {
    if (!dialog) return;
    if (dialog === "export" || dialog === "batch") store.text?.end();
    // The menu entry or key that opened the dialog keeps no focus: give it to the editor.
    return () => void window.setTimeout(focusEditor);
  }, [dialog, store]);
  useEffect(() => {
    if (!import.meta.env.DEV || !window.ecruEditor) return;
    window.ecruEditor.psd = async () => {
      const { exportPsd, importPsd } = await import("./psd");
      const { bytes, lost } = exportPsd(c, store.s.doc);
      const back = importPsd(bytes);
      const brief = (ls: Layer[]): unknown[] =>
        ls.map((l) => ({
          kind: l.kind,
          name: l.name,
          blend: l.blend,
          mask: !!l.mask,
          effects: l.effects?.map((e) => e.type) ?? [],
          ...(l.kind === "group" ? { children: brief(l.children) } : {}),
          ...(l.kind === "adjustment" ? { adjust: l.adjust.type } : {}),
        }));
      return { bytes: bytes.byteLength, layers: brief(back.doc.layers), lost: [...lost] };
    };
    window.ecruEditor.run = (id) => runCommand(id, c);
    window.ecruEditor.commands = Object.keys(COMMANDS) as CommandId[];
    window.ecruEditor.preserve = () => import("./ai/preserve").then((m) => m.checkPreserve(c));
  }, [c, store]);
  const fileInput = useRef<HTMLInputElement>(null);

  const importFile = (f: File) =>
    act.importImage(c, { file: f }, f.name.replace(/\.[^.]+$/, "")).catch(importFailed);

  const asset = findAsset(s.sourceId);
  const assetName = asset
    ? t("editorPro.assetName", { name: asset.modelName })
    : t("editorHome.untitled");

  /** A rendered image as a new library asset with the document behind it (then closes). */
  const toLibrary = async (blob: Blob, webp: boolean) => {
    await persist(c, s.sourceId);
    const project = getState().project;
    const item = await saveEdit(blob, {
      sourceId: s.sourceId,
      recipe: null,
      doc: store.s.docId,
      webp,
      project,
      name: assetName,
    });
    await docSaved(store.s.docId, item.id);
    const made = toAsset(item, [], project);
    markFinished([made.id]);
    actions.addAssets([made]);
    toast({ tone: "ok", title: t("editor.saved") });
    onClose();
  };

  const save = async (format: SaveFormat) => {
    if (getState().scenario !== "live") {
      toast({ tone: "info", title: t("editor.save"), description: t("prototype.notWired") });
      return;
    }
    store.text?.end();
    setSaving(true);
    try {
      await c.pixels.sync(store.s.doc);
      const canvas = c.comp.exportCanvas(store.s.doc);
      const type = format === "image/webp" ? "image/png" : format;
      const blob = await new Promise<Blob>((ok, fail) =>
        canvas.toBlob((b) => (b ? ok(b) : fail(new Error("encode"))), type, 0.95),
      );
      canvas.width = canvas.height = 0;
      await toLibrary(blob, format === "image/webp");
    } catch (e) {
      toast({ tone: "err", title: t("editor.saveFailed"), description: String(e) });
      setSaving(false);
    }
  };

  const useMask = () => {
    const cur = store.s.sel;
    const { width: W, height: H } = store.s.doc;
    if (!cur || isEmpty(cur) || !s.onMask) return;
    const rgba = encodeMask(cur.data, { polarity: "white_edits", format: "bw" });
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    canvas.getContext("2d")?.putImageData(new ImageData(new Uint8ClampedArray(rgba), W, H), 0, 0);
    canvas.toBlob((b) => {
      if (!b) return;
      s.onMask?.(new File([b], `mask-${s.sourceId.slice(0, 8)}.png`, { type: "image/png" }));
      onClose();
    }, "image/png");
  };

  // A continued or reopened draft asks too, so it can be discarded without editing it first.
  const close = () => {
    store.text?.end();
    if (!mask && (store.s.history.length > 1 || s.open.kind === "draft")) setConfirm(true);
    else onClose();
  };
  const notice =
    original[0] > work[0]
      ? t("editor.downscaled", { w: work[0], h: work[1], ow: original[0], oh: original[1] })
      : null;
  const defaultFormat = exportType(findAsset(s.sourceId)?.file.format ?? "image/png");

  return (
    <>
      <div className="ed-head edp-head">
        <h2 className="t-panel">{t(mask ? "mask.title" : "editorPro.title")}</h2>
        {!mask && <AlphaBadge />}
        <span className="t-mono fg-3 ed-size">
          {t("editor.size", { w: doc.width, h: doc.height })}
        </span>
        {!mask && (
          <>
            <span className="ed-sep" />
            <BarMenu c={c} label={t("editorMenu.edit")} items={EDIT_MENU} />
            <BarMenu c={c} label={t("editorPro.menu.image")} items={IMAGE_MENU} />
            <BarMenu c={c} label={t("editorMenu.layer")} items={LAYER_BAR_MENU} />
          </>
        )}
        <BarMenu c={c} label={t("editorPro.menu.select")} items={SELECT_MENU} />
        {!mask && (
          <BarMenu c={c} label={t("editorView.menu")} items={VIEW_MENU}>
            <MenuSeparator />
            {GRID_SIZES.map((n) => (
              <MenuCheckboxItem
                key={n}
                checked={grid.size === n}
                onSelect={() => store.set({ grid: { show: true, size: n } })}
              >
                {t("editorView.gridSize", { n })}
              </MenuCheckboxItem>
            ))}
          </BarMenu>
        )}
        <span className="ed-sep" />
        <UndoRedo c={c} />
        <span className="ed-sep" />
        <ZoomControls c={c} />
        {!mask && (
          <>
            <span className="ed-sep" />
            <IconButton
              label={t("editor.compare")}
              icon={<Eye />}
              active={compare}
              onPointerDown={() => store.set({ compare: true })}
              onPointerUp={() => store.set({ compare: false })}
              onPointerLeave={() => store.set({ compare: false })}
            />
            <IconButton
              label={t("editor.split")}
              icon={<Columns2 />}
              active={split !== null}
              onClick={() => store.set({ split: split === null ? 0.5 : null })}
            />
          </>
        )}
        <span className="ed-grow" />
        {!mask && (
          <IconButton
            label={t("editorPro.togglePanels")}
            icon={<PanelRight />}
            active={panel}
            onClick={() => void runCommand("panels", c)}
          />
        )}
        <Button variant="ghost" icon={<X />} onClick={close}>
          {t(mask ? "common.cancel" : "editorPro.close")}
        </Button>
        {mask ? (
          <Button variant="primary" disabled={noMask} onClick={useMask}>
            {t("mask.save")}
          </Button>
        ) : (
          <SaveButton
            saving={saving}
            defaultFormat={defaultFormat}
            onSave={(f) => void save(f)}
            onExport={() => show("export")}
          />
        )}
      </div>
      <ToolOptions c={c} />
      <div className={cx("edp-body", !panel && "is-collapsed", mask && "is-mask")}>
        <Toolbar store={store} />
        <div
          className="edp-stage-wrap"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (mask) return;
            for (const f of Array.from(e.dataTransfer.files))
              if (f.type.startsWith("image/")) void importFile(f);
          }}
        >
          <StageMenu c={c}>
            <Stage c={c} />
          </StageMenu>
          {!mask && <VariantsStrip c={c} />}
          {!mask && <PromptBar c={c} />}
          {split !== null && !compare && <SplitHandle c={c} split={split} />}
          {(compare || split !== null) && (
            <span className="ed-badge t-label">{t("editor.before")}</span>
          )}
          <div className="edp-notices">
            {s.notice && (
              <p className="ed-notice t-meta">{t(`editorPro.notice.${s.notice}` as TKey)}</p>
            )}
            {notice && <p className="ed-notice t-meta">{notice}</p>}
            <PixelNotices c={c} />
          </div>
        </div>
        {mask ? (
          <aside className="edp-panel">
            <Section label={t("editorPro.maskMode")}>
              <p className="t-meta fg-2">{t("editorPro.maskModeHint")}</p>
              <div className="ed-actions">
                <Button size="sm" variant="ghost" onClick={() => act.invertSelection(c)}>
                  {t("editorPro.invertSelection")}
                </Button>
                <Button size="sm" variant="ghost" disabled={!sel} onClick={() => act.deselect(c)}>
                  {t("mask.clear")}
                </Button>
              </div>
            </Section>
            <Section label={t("editorPro.history.title")} collapsible>
              <HistoryPanel store={store} />
            </Section>
          </aside>
        ) : (
          panel && (
            <aside className="edp-panel">
              <LayersPanel
                c={c}
                onImport={(from) =>
                  from === "library" ? setPicking(true) : fileInput.current?.click()
                }
              />
              <div className="edp-panel-scroll">
                {(typing ? ["props", "quick"] : ["quick", "props"]).map((k) =>
                  k === "quick" ? <QuickAdjust key={k} c={c} /> : <PropertiesPanel key={k} c={c} />,
                )}
                <Section label={t("editorPro.history.title")} collapsible defaultOpen={false}>
                  <HistoryPanel store={store} />
                </Section>
              </div>
            </aside>
          )
        )}
      </div>
      <input
        ref={fileInput}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          for (const f of Array.from(e.target.files ?? [])) void importFile(f);
          e.target.value = "";
        }}
      />
      <AssetPicker
        open={picking}
        onOpenChange={setPicking}
        onPick={(ids) => {
          setPicking(false);
          for (const id of ids)
            void act
              .importImage(c, { asset: id }, findAsset(id)?.modelName || t("editorPro.names.image"))
              .catch(importFailed);
        }}
      />
      <ModifyDialog
        c={c}
        op={MODIFY.find((m) => m === dialog) ?? null}
        onClose={() => show(null)}
      />
      {!mask && (
        <>
          <ExportDialog
            key={dialog === "export" ? "export-open" : "export-shut"}
            c={c}
            open={dialog === "export"}
            onClose={() => show(null)}
            name={assetName}
            toLibrary={toLibrary}
          />
          <BatchDialog
            key={dialog === "batch" ? "batch-open" : "batch-shut"}
            c={c}
            open={dialog === "batch"}
            onClose={() => show(null)}
          />
          <FillDialog c={c} open={dialog === "fill"} onClose={() => show(null)} />
          <ModelGuide open={dialog === "models"} onClose={() => show(null)} c={c} />
          <RemovePrice c={c} />
        </>
      )}
      <RefineEdgeDialog
        key={dialog === "refine" ? "refine-open" : "refine-shut"}
        c={c}
        open={dialog === "refine"}
        selectionOnly={mask}
        onClose={() => show(null)}
      />
      <DepthRangeDialog
        key={dialog === "depth" ? "depth-open" : "depth-shut"}
        c={c}
        open={dialog === "depth"}
        onClose={() => show(null)}
      />
      <ColorRangeDialog
        key={dialog === "range" ? "open" : "shut"}
        c={c}
        open={dialog === "range"}
        onClose={() => show(null)}
      />
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t("editorPro.closeTitle")}
        description={t("editorPro.closeBody")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              {t("editor.keepEditing")}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                // A save that is still running would bring the draft back.
                void (saves.get(c) ?? Promise.resolve())
                  .catch(() => undefined)
                  .then(() => docDelete(store.s.docId));
                onClose();
              }}
            >
              {t("editorPro.discardDraft")}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                void persist(c, s.sourceId).finally(onClose);
              }}
            >
              {t("editorPro.keepDraft")}
            </Button>
          </>
        }
      />
    </>
  );
}

const MODIFY: act.ModifyOp[] = ["grow", "shrink", "border", "feather", "smooth"];

function BarMenu({
  c,
  label,
  items,
  children,
}: {
  c: Ctx;
  label: string;
  items: Entry[];
  children?: ReactNode;
}) {
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button size="sm" variant="ghost">
          {label}
        </Button>
      </MenuTrigger>
      <MenuContent>
        <MenuEntries c={c} items={items} kit="bar" />
        {children}
      </MenuContent>
    </Menu>
  );
}

const FILLS = ["fg", "bg", "black", "white", "grey"] as const;

/** ⇧⌫: fill with a colour, or let a model fill the selection. */
function FillDialog({ c, open, onClose }: { c: Ctx; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const [with_, setWith] = useState<(typeof FILLS)[number]>("fg");
  const { fg, bg } = c.store.s;
  const colors = { fg, bg, black: BLACK, white: WHITE, grey: GREY };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("editorCmd.fillDialog")}
      description={t("editorMenu.fillHint")}
      footer={
        <>
          <Button
            variant="ghost"
            icon={<Sparkles />}
            disabled={!canRun("generativeFill", c)}
            onClick={() => {
              onClose();
              void runCommand("generativeFill", c);
            }}
          >
            {t("editorCmd.generativeFill")}
          </Button>
          <Button
            variant="primary"
            disabled={!canRun("fillFg", c)}
            onClick={() => {
              fillWith(c, colors[with_]);
              onClose();
            }}
          >
            {t("editorPro.apply")}
          </Button>
        </>
      }
    >
      <Segmented
        aria-label={t("editorMenu.fillWith")}
        value={with_}
        onValueChange={(v) => setWith(v as typeof with_)}
        options={FILLS.map((k) => ({ value: k, label: t(`editorMenu.fills.${k}`) }))}
      />
    </Dialog>
  );
}

/** Its own component: the history changes with every stroke. */
function UndoRedo({ c }: { c: Ctx }) {
  const { t } = useTranslation();
  const store = c.store;
  const index = useEd(store, (x) => x.index);
  const historyLen = useEd(store, (x) => x.history.length);
  return (
    <>
      <IconButton
        label={t("editor.undo")}
        icon={<Undo2 />}
        disabled={index === 0}
        onClick={store.undo}
      />
      <IconButton
        label={t("editor.redo")}
        icon={<Redo2 />}
        disabled={index >= historyLen - 1}
        onClick={store.redo}
      />
    </>
  );
}

/** What the pixel store and the GPU report: memory, missing fonts, unreadable files. */
function PixelNotices({ c }: { c: Ctx }) {
  const { t } = useTranslation();
  useEd(c.store, (x) => x.pixelTick);
  const heavy = c.comp.textureBytes > TEXTURE_BUDGET;
  return (
    <>
      {heavy && <p className="ed-notice t-meta">{t("editorPro.memoryHigh")}</p>}
      {c.pixels.missingFonts.size > 0 && (
        <p className="ed-notice t-meta">
          {t("editorPro.fontsMissing", { fonts: [...c.pixels.missingFonts].join(", ") })}
        </p>
      )}
      {c.pixels.failed.size > 0 && (
        <p className="ed-notice t-meta">{t("editorPro.filesMissing")}</p>
      )}
    </>
  );
}

/**
 * Zoom buttons and the percentage. The only header part that follows the view: keeping the view out
 * of the workspace means pan and zoom re-render this and the stage, not every panel.
 */
function ZoomControls({ c }: { c: Ctx }) {
  const { t } = useTranslation();
  const zoom = useEd(c.store, (x) => x.view.zoom);
  return (
    <>
      <IconButton
        label={t("editorPro.zoomOut")}
        icon={<ZoomOut />}
        onClick={() => zoomCentre(c, stepZoom(zoom, -1))}
      />
      <button
        type="button"
        className="edp-zoom t-mono"
        title={t("editorPro.actualSize")}
        onClick={() => zoomCentre(c, 1)}
      >
        {t("editorPro.zoomPct", { n: Math.round(zoom * 100) })}
      </button>
      <IconButton
        label={t("editorPro.zoomIn")}
        icon={<ZoomIn />}
        onClick={() => zoomCentre(c, stepZoom(zoom, 1))}
      />
      <IconButton
        label={t("editorPro.fit")}
        icon={<Maximize />}
        onClick={() => c.store.set({ view: { ...c.store.s.view, fit: true } })}
      />
    </>
  );
}

function SaveButton({
  saving,
  defaultFormat,
  onSave,
  onExport,
}: {
  saving: boolean;
  defaultFormat: SaveFormat;
  onSave: (f: SaveFormat) => void;
  onExport: () => void;
}) {
  const { t } = useTranslation();
  const FORMATS: SaveFormat[] = ["image/png", "image/jpeg", "image/webp"];
  return (
    <div className="edp-savegroup">
      <Button
        className="edp-save"
        variant="primary"
        icon={<Save />}
        loading={saving}
        disabled={saving}
        onClick={() => onSave(defaultFormat)}
      >
        {t("editor.save")}
      </Button>
      <Menu>
        <MenuTrigger asChild>
          <IconButton label={t("editorPro.saveAs")} icon={<ChevronDown />} disabled={saving} />
        </MenuTrigger>
        <MenuContent>
          {FORMATS.map((f) => (
            <MenuItem key={f} onSelect={() => onSave(f)}>
              {t(`editorPro.format.${f.slice(6)}` as TKey)}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem onSelect={onExport}>{t("editorExport.menu")}</MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}

function SplitHandle({ c, split }: { c: Ctx; split: number }) {
  const { t } = useTranslation();
  return (
    <div className="ed-split" style={{ left: `${split * 100}%` }}>
      <div
        className="ed-split-grip"
        role="slider"
        aria-label={t("editor.split")}
        aria-valuenow={Math.round(split * 100)}
        onPointerDown={(e) => {
          e.stopPropagation();
          const el = e.currentTarget.closest(".edp-stage-wrap");
          if (!el) return;
          const rect = el.getBoundingClientRect();
          const move = (ev: PointerEvent) =>
            c.store.set({ split: Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width)) });
          const up = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
          };
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", up);
        }}
      />
    </div>
  );
}

function ModifyDialog({
  c,
  op,
  onClose,
}: {
  c: Ctx;
  op: act.ModifyOp | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [px, setPx] = useState(8);
  return (
    <Dialog
      open={!!op}
      onOpenChange={(o) => !o && onClose()}
      title={op ? t(`editorPro.modify.${op}`) : ""}
      footer={
        <Button
          variant="primary"
          onClick={() => {
            if (op) act.modifySelection(c, op, px);
            onClose();
          }}
        >
          {t("editorPro.apply")}
        </Button>
      }
    >
      <div className="ed-slider">
        <span className="t-meta fg-2">{t("editorPro.pixels")}</span>
        <Slider
          aria-label={t("editorPro.pixels")}
          value={px}
          min={1}
          max={250}
          onValueChange={setPx}
          format={(v) => `${v} px`}
        />
      </div>
    </Dialog>
  );
}

function ColorRangeDialog({ c, open, onClose }: { c: Ctx; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const fg = useEd(c.store, (s) => s.fg);
  const [color, setColor] = useState(fg);
  const [fuzz, setFuzz] = useState(40);
  const rgb = useMemo(() => {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(color);
    return (m ? [1, 2, 3].map((i) => parseInt(m[i] ?? "0", 16)) : [0, 0, 0]) as [
      number,
      number,
      number,
    ];
  }, [color]);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("editorPro.colorRange")}
      description={t("editorPro.colorRangeHint")}
      footer={
        <Button
          variant="primary"
          onClick={() => {
            const s = c.store.s;
            c.store.commitSel(
              combine(s.sel, act.colorRange(c, rgb, fuzz), s.selectMode),
              "colorRange",
            );
            onClose();
          }}
        >
          {t("editorPro.apply")}
        </Button>
      }
    >
      <div className="edp-row">
        <label className="edp-color">
          <input
            type="color"
            aria-label={t("editorPro.colorRangeColor")}
            value={color}
            onChange={(e) => setColor(e.target.value)}
          />
        </label>
        <span className="t-mono fg-2">{color}</span>
      </div>
      <div className="ed-slider">
        <span className="t-meta fg-2">{t("editorPro.fuzziness")}</span>
        <Slider
          aria-label={t("editorPro.fuzziness")}
          value={fuzz}
          min={1}
          max={200}
          onValueChange={setFuzz}
        />
      </div>
    </Dialog>
  );
}
