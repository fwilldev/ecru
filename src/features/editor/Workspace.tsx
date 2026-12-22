/**
 * The editor workspace: loads the session into a document, owns the compositor, the pixel store and
 * the state store, and lays out header, tools, stage and panels. Autosaves the draft to app.db.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  Columns2,
  Eye,
  Maximize,
  PanelRight,
  Redo2,
  Save,
  SlidersHorizontal,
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
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  Section,
  Skeleton,
  Slider,
  cx,
  markFinished,
  toast,
} from "../../components";
import type { TKey } from "../../i18n";
import {
  SHORTCUTS,
  matches,
  shortcutIds,
  isEditable,
  type ShortcutId,
} from "../../shortcuts/registry";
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
import { EdStore, initialState, setEdStore, useEd, type ToolId } from "./store";
import { AlphaBadge } from "./AlphaNotice";
import { Stage, paintTarget } from "./Stage";
import { Toolbar, ToolOptions, TOOLS, toolShortcut } from "./panels/Tools";
import { LayersPanel } from "./panels/Layers";
import { PropertiesPanel, QuickAdjust } from "./panels/Properties";
import { ADJUSTMENT_TYPES } from "./adjustments";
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
import { stepZoom, zoomAt } from "./tools/view";
import { loadImage, measurer, type LocalOp } from "./localEdit";
import { ensureFonts } from "./fonts";
import type { Recipe } from "./recipe";
import "./editor.css";
import { BLACK, WHITE } from "./colors";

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

  // The temporary hand ends wherever the key comes up, and when the window or the page goes away.
  useEffect(() => {
    if (!store) return;
    const release = () => store.s.space && store.set({ space: false });
    const up = (e: globalThis.KeyboardEvent) => e.key === " " && release();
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
      onKeyUp={(e) => {
        if (e.key === "\\" && loaded.state === "ready") loaded.c.store.set({ compare: false });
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
    e.preventDefault();
    return;
  }
  const mod = e.metaKey || e.ctrlKey;
  if (mod && !e.shiftKey && e.key.toLowerCase() === "z") {
    e.preventDefault();
    store.undo();
    return;
  }
  if (mod && e.key.toLowerCase() === "y") {
    e.preventDefault();
    store.redo();
    return;
  }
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
  const hit = shortcutIds.find(
    (id) =>
      SHORTCUTS[id].group === "editor" &&
      (matches(e, SHORTCUTS[id].keys) ||
        ("alt" in SHORTCUTS[id] && matches(e, (SHORTCUTS[id] as { alt: string }).alt))),
  );
  if (!hit) return;
  e.preventDefault();
  if (
    e.repeat &&
    hit !== "editor.brushBigger" &&
    hit !== "editor.brushSmaller" &&
    !hit.startsWith("editor.zoom")
  )
    return;
  runShortcut(hit, c);
}

function runShortcut(id: ShortcutId, c: Ctx) {
  const store = c.store;
  const s = store.s;
  const tool = TOOLS.find((x) => toolShortcut(x.id) === id);
  if (tool) {
    if (s.mode === "full" || tool.mask)
      store.set({ tool: tool.id, crop: tool.id === "crop" ? s.crop : null });
    return;
  }
  const brushKey = (["brush", "eraser", "selbrush"] as ToolId[]).includes(s.tool)
    ? (s.tool as "brush" | "eraser" | "selbrush")
    : "brush";
  const box = document.querySelector(".edp-stage")?.getBoundingClientRect();
  const stage = { w: box?.width ?? 800, h: box?.height ?? 600 };
  const zoomTo = (z: number) =>
    store.set({ view: zoomAt(s.view, stage, z, [stage.w / 2, stage.h / 2]) });
  switch (id) {
    case "editor.brushSmaller":
    case "editor.brushBigger": {
      const b = s[brushKey];
      const k = id === "editor.brushBigger" ? 1.15 : 1 / 1.15;
      store.set({
        [brushKey]: {
          ...b,
          size: Math.max(1, Math.min(1000, Math.round(b.size * k + (k > 1 ? 1 : 0)))),
        },
      });
      return;
    }
    case "editor.swapColors":
      return store.set({ fg: s.bg, bg: s.fg });
    case "editor.defaultColors":
      return store.set({ fg: BLACK, bg: WHITE });
    case "editor.redo":
      return store.redo();
    case "editor.selectAll":
      return act.selectAll(c);
    case "editor.deselect":
      return void act.deselect(c);
    case "editor.invertSelection":
      return act.invertSelection(c);
    case "editor.zoomIn":
      return zoomTo(stepZoom(s.view.zoom, 1));
    case "editor.zoomOut":
      return zoomTo(stepZoom(s.view.zoom, -1));
    case "editor.fit":
      return store.set({ view: { ...s.view, fit: true } });
    case "editor.actualSize":
      return zoomTo(1);
    case "editor.compare":
      return store.set({ compare: true });
  }
  if (s.mode !== "full") return;
  switch (id) {
    case "editor.newLayer":
      return act.addEmptyRaster(c);
    case "editor.duplicate":
      return act.duplicatePicked(c);
    case "editor.mergeDown":
      return act.mergeDown(c);
    case "editor.group":
      return act.addGroup(c);
    case "editor.ungroup":
      return act.ungroupActive(c);
    case "editor.deleteLayer": {
      const tg = paintTarget(c, s);
      if (s.sel && tg && act.clearSelected(c, tg.key, tg.layer)) return;
      return act.deletePicked(c);
    }
    case "editor.save":
      document.querySelector<HTMLButtonElement>(".edp-save")?.click();
      return;
    case "editor.export":
      window.dispatchEvent(new Event(EXPORT_EVENT));
      return;
    case "editor.rulers":
      return store.set({ rulers: !s.rulers });
    case "editor.grid":
      return store.set({ grid: { ...s.grid, show: !s.grid.show } });
    case "editor.guides":
      return store.set({ guidesShown: !s.guidesShown });
    case "editor.snap":
      return store.set({ snap: !s.snap });
  }
}

const EXPORT_EVENT = "ecru-editor-export";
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
  const [panel, setPanel] = useState(true);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [picking, setPicking] = useState(false);
  const [modify, setModify] = useState<null | ModifyOp>(null);
  const [range, setRange] = useState(false);
  const [refine, setRefine] = useState(false);
  const [depthOpen, setDepthOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [batching, setBatching] = useState(false);
  const rulers = useEd(store, (x) => x.rulers);
  const grid = useEd(store, (x) => x.grid);
  const guidesShown = useEd(store, (x) => x.guidesShown);
  const snap = useEd(store, (x) => x.snap);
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
    window.ecruEditor.preserve = () => import("./ai/preserve").then((m) => m.checkPreserve(c));
  }, [c, store]);
  useEffect(() => {
    const open = () => !mask && setExporting(true);
    window.addEventListener(EXPORT_EVENT, open);
    return () => window.removeEventListener(EXPORT_EVENT, open);
  });
  useEffect(() => {
    if (exporting || batching) store.text?.end();
  }, [exporting, batching, store]);
  const fileInput = useRef<HTMLInputElement>(null);

  const importFile = (f: File) =>
    act
      .importImage(c, { file: f }, f.name.replace(/\.[^.]+$/, ""))
      .catch((e: unknown) =>
        toast({ tone: "err", title: t("editorPro.importFailed"), description: String(e) }),
      );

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
            <Menu>
              <MenuTrigger asChild>
                <Button size="sm" variant="ghost" icon={<ChevronDown />}>
                  {t("editorPro.menu.image")}
                </Button>
              </MenuTrigger>
              <MenuContent>
                <MenuLabel>{t("editorPro.menu.adjustments")}</MenuLabel>
                {ADJUSTMENT_TYPES.map((a) => (
                  <MenuItem
                    key={a}
                    icon={<SlidersHorizontal />}
                    onSelect={() => act.addAdjustment(c, a)}
                  >
                    {t(`editorPro.adjustment.${a}` as TKey)}
                  </MenuItem>
                ))}
                <MenuSeparator />
                <MenuItem onSelect={() => act.turnCanvas(c, "ccw")}>
                  {t("editor.rotateLeft")}
                </MenuItem>
                <MenuItem onSelect={() => act.turnCanvas(c, "cw")}>
                  {t("editor.rotateRight")}
                </MenuItem>
                <MenuItem onSelect={() => act.turnCanvas(c, "h")}>{t("editor.flipH")}</MenuItem>
                <MenuItem onSelect={() => act.turnCanvas(c, "v")}>{t("editor.flipV")}</MenuItem>
                <MenuSeparator />
                <MenuItem onSelect={() => store.set({ tool: "crop" })}>
                  {t("editorPro.tool.crop")}
                </MenuItem>
                <MenuItem onSelect={() => act.flattenAll(c)}>{t("editorPro.flatten")}</MenuItem>
                <MenuSeparator />
                <MenuItem onSelect={() => setExporting(true)}>{t("editorExport.menu")}</MenuItem>
                <MenuItem onSelect={() => setBatching(true)}>{t("editorBatch.menu")}</MenuItem>
              </MenuContent>
            </Menu>
            <Menu>
              <MenuTrigger asChild>
                <Button size="sm" variant="ghost" icon={<ChevronDown />}>
                  {t("editorView.menu")}
                </Button>
              </MenuTrigger>
              <MenuContent>
                <MenuItem onSelect={() => store.set({ rulers: !rulers })}>
                  {t(rulers ? "editorView.hideRulers" : "editorView.showRulers")}
                </MenuItem>
                <MenuItem onSelect={() => store.set({ guidesShown: !guidesShown })}>
                  {t(guidesShown ? "editorView.hideGuides" : "editorView.showGuides")}
                </MenuItem>
                <MenuItem onSelect={() => store.set({ grid: { ...grid, show: !grid.show } })}>
                  {t(grid.show ? "editorView.hideGrid" : "editorView.showGrid")}
                </MenuItem>
                <MenuItem onSelect={() => store.set({ snap: !snap })}>
                  {t(snap ? "editorView.snapOff" : "editorView.snapOn")}
                </MenuItem>
                <MenuSeparator />
                {GRID_SIZES.map((n) => (
                  <MenuItem key={n} onSelect={() => store.set({ grid: { show: true, size: n } })}>
                    {t(grid.size === n ? "editorView.gridSizeOn" : "editorView.gridSize", { n })}
                  </MenuItem>
                ))}
                <MenuSeparator />
                <MenuItem
                  disabled={!doc.guides?.length}
                  onSelect={() => {
                    const next = { ...store.s.doc };
                    delete next.guides;
                    store.commit(next, "guidesClear");
                  }}
                >
                  {t("editorView.clearGuides")}
                </MenuItem>
              </MenuContent>
            </Menu>
          </>
        )}
        <SelectMenu
          c={c}
          mask={mask}
          onModify={setModify}
          onRange={() => setRange(true)}
          onRefine={() => setRefine(true)}
          onDepth={() => setDepthOpen(true)}
        />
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
            onClick={() => setPanel((p) => !p)}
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
            onExport={() => setExporting(true)}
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
          onPaste={(e) => {
            if (mask) return;
            for (const f of Array.from(e.clipboardData.files))
              if (f.type.startsWith("image/")) void importFile(f);
          }}
        >
          <Stage c={c} />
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
              .catch((e: unknown) =>
                toast({ tone: "err", title: t("editorPro.importFailed"), description: String(e) }),
              );
        }}
      />
      <ModifyDialog c={c} op={modify} onClose={() => setModify(null)} />
      {!mask && (
        <ExportDialog
          key={exporting ? "export-open" : "export-shut"}
          c={c}
          open={exporting}
          onClose={() => setExporting(false)}
          name={assetName}
          toLibrary={toLibrary}
        />
      )}
      {!mask && (
        <BatchDialog
          key={batching ? "batch-open" : "batch-shut"}
          c={c}
          open={batching}
          onClose={() => setBatching(false)}
        />
      )}
      <RefineEdgeDialog
        key={refine ? "refine-open" : "refine-shut"}
        c={c}
        open={refine}
        selectionOnly={mask}
        onClose={() => setRefine(false)}
      />
      <DepthRangeDialog
        key={depthOpen ? "depth-open" : "depth-shut"}
        c={c}
        open={depthOpen}
        onClose={() => setDepthOpen(false)}
      />
      <ColorRangeDialog
        key={range ? "open" : "shut"}
        c={c}
        open={range}
        onClose={() => setRange(false)}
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

type ModifyOp = "grow" | "shrink" | "feather" | "smooth";

function SelectMenu({
  c,
  mask,
  onModify,
  onRange,
  onRefine,
  onDepth,
}: {
  c: Ctx;
  mask: boolean;
  onModify: (op: ModifyOp) => void;
  onRange: () => void;
  onRefine: () => void;
  onDepth: () => void;
}) {
  const { t } = useTranslation();
  const store = c.store;
  const sel = useEd(store, (x) => !!x.sel);
  const selShow = useEd(store, (x) => x.selShow);
  // The layer entries read the active layer.
  useEd(store, (x) => x.doc);
  useEd(store, (x) => x.active);
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button size="sm" variant="ghost" icon={<ChevronDown />}>
          {t("editorPro.menu.select")}
        </Button>
      </MenuTrigger>
      <MenuContent>
        <MenuItem onSelect={() => act.selectAll(c)}>{t("editorPro.selectAll")}</MenuItem>
        <MenuItem disabled={!sel} onSelect={() => act.deselect(c)}>
          {t("editorPro.deselect")}
        </MenuItem>
        <MenuItem onSelect={() => act.invertSelection(c)}>
          {t("editorPro.invertSelection")}
        </MenuItem>
        <MenuSeparator />
        {(["grow", "shrink", "feather", "smooth"] as const).map((m) => (
          <MenuItem key={m} disabled={!sel} onSelect={() => onModify(m)}>
            {t(`editorPro.modify.${m}`)}
          </MenuItem>
        ))}
        <MenuItem onSelect={onRange}>{t("editorPro.colorRange")}</MenuItem>
        <MenuItem disabled={!sel} onSelect={onRefine}>
          {t("editorLocal.refineEdgeMenu")}
        </MenuItem>
        <MenuSeparator />
        <MenuItem onSelect={() => store.set({ tool: "object" })}>
          {t("editorPro.tool.object")}
        </MenuItem>
        {!mask && (
          <>
            <MenuItem onSelect={() => setAi({ pick: "select_subject", open: true })}>
              {t("editorLocal.subjectMenu")}
            </MenuItem>
            <MenuItem onSelect={() => setAi({ pick: "select_parts", open: true })}>
              {t("editorLocal.partsMenu")}
            </MenuItem>
          </>
        )}
        <MenuItem onSelect={onDepth}>{t("editorLocal.depthRangeMenu")}</MenuItem>
        {!mask && (
          <>
            <MenuSeparator />
            <MenuItem
              disabled={!sel || !store.activeLayer() || !!store.activeLayer()?.mask}
              onSelect={() => act.addMask(c)}
            >
              {t("editorPro.saveAsMask")}
            </MenuItem>
            <MenuItem
              disabled={!store.activeLayer()?.mask}
              onSelect={() => act.selectionFrom(c, "mask")}
            >
              {t("editorPro.selectionFromMask")}
            </MenuItem>
            <MenuItem
              disabled={!store.activeLayer() || store.activeLayer()?.kind === "adjustment"}
              onSelect={() => act.selectionFrom(c, "alpha")}
            >
              {t("editorPro.selectionFromAlpha")}
            </MenuItem>
          </>
        )}
        <MenuSeparator />
        <MenuItem onSelect={() => store.set({ selShow: selShow === "ants" ? "tint" : "ants" })}>
          {t(selShow === "ants" ? "editorPro.showTint" : "editorPro.showAnts")}
        </MenuItem>
      </MenuContent>
    </Menu>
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

function zoomCentre(c: Ctx, z: number) {
  const box = document.querySelector(".edp-stage")?.getBoundingClientRect();
  const stage = { w: box?.width ?? 800, h: box?.height ?? 600 };
  c.store.set({ view: zoomAt(c.store.s.view, stage, z, [stage.w / 2, stage.h / 2]) });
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

function ModifyDialog({ c, op, onClose }: { c: Ctx; op: ModifyOp | null; onClose: () => void }) {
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
