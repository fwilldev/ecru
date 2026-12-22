/**
 * Entry points of the image editor (shortcut E, Inspector, asset menu, Composer mask slot) and its
 * session: which asset, opened how (new, draft, older recipe or chat design) and in which mode.
 */
import type { TextLayer } from "./document";
import { project } from "./compositor/perspective";
import { frameToCanvas, layoutOf } from "./text/layer";
import { useEffect, useSyncExternalStore } from "react";
import { getState, findAsset, useStudio } from "../../data/store";
import { useShortcut } from "../../shortcuts/registry";
import { EDIT_FIELD, storedEdit } from "./save";
import { blobPut, docCopy, docList, docPut, type DocRow } from "./storage";
import { flushWorkspace, Workspace, type Session } from "./Workspace";
import { navigate, parseRoute, useRoute, type Route } from "../../shell/routes";
import type { LocalOp } from "./localEdit";
import { edStore, type EdState } from "./store";
import { docToCss } from "./tools/view";
import { newId, serializeDocument } from "./document";

let session: Session | null = null;
/** The page the session was opened from: closing returns there; a mask session shows only there. */
let origin: Route = "editor";
const listeners = new Set<() => void>();
/**
 * Starts (or ends) a session. The editor is a page: a full session lives on the Editor route, so
 * opening one from anywhere switches there, and leaving the route only hides the workspace (undo
 * history and the GPU state stay). A session that replaces another saves the old draft first.
 */
async function setSession(s: Session | null) {
  if (s && session) await flushWorkspace().catch(() => undefined);
  if (s) origin = parseRoute(window.location.hash);
  const leaving = !s && session;
  session = s;
  for (const l of listeners) l();
  if (s?.mode === "full") navigate("editor");
  if (leaving && parseRoute(window.location.hash) === "editor" && origin !== "editor")
    navigate(origin);
  if (!s) void refreshDrafts();
}
const useSession = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => session,
  );

let drafts: DocRow[] = [];
let allDocs: DocRow[] = [];
const draftListeners = new Set<() => void>();
export async function refreshDrafts() {
  allDocs = await docList().catch(() => []);
  drafts = allDocs.filter((d) => !d.savedAssetId);
  for (const l of draftListeners) l();
}

/** Every stored document (drafts and saved ones), newest first: the Editor page's list. */
export function useEditorDocs(): DocRow[] {
  useEffect(() => void refreshDrafts(), []);
  return useSyncExternalStore(
    (l) => {
      draftListeners.add(l);
      return () => draftListeners.delete(l);
    },
    () => allDocs,
  );
}

/** Continues a stored draft (with or without a source asset). */
export function openDraft(row: DocRow) {
  void setSession({
    sourceId: row.sourceAssetId && canAdjust(row.sourceAssetId) ? row.sourceAssetId : "",
    open: { kind: "draft", docId: row.id },
    mode: "full",
    notice: "continued",
  });
}

/** A new canvas without a source image. */
export function openBlank(w: number, h: number, color: string | null) {
  void setSession({ sourceId: "", open: { kind: "blank", w, h, color }, mode: "full" });
}

/** Imports a PSD as a new draft and opens it; returns what could not be kept. */
export async function openPsd(file: File) {
  const { importPsd } = await import("./psd");
  const { doc, files, lost } = importPsd(await file.arrayBuffer());
  const id = newId();
  for (const [name, canvas] of files) {
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/png"));
    if (blob) await blobPut(id, name, blob);
  }
  await docPut(id, null, serializeDocument(doc));
  await refreshDrafts();
  await setSession({ sourceId: "", open: { kind: "draft", docId: id }, mode: "full" });
  return lost;
}
let draftsLoaded = false;

/** The autosaved draft of an asset, if there is one. */
export function useEditorDraft(assetId: string | null): DocRow | null {
  useEffect(() => {
    if (!draftsLoaded) {
      draftsLoaded = true;
      void refreshDrafts();
    }
  }, []);
  const list = useSyncExternalStore(
    (l) => {
      draftListeners.add(l);
      return () => draftListeners.delete(l);
    },
    () => drafts,
  );
  return (assetId && list.find((d) => d.sourceAssetId === assetId)) || null;
}

export const canAdjust = (id: string | null) => {
  const a = findAsset(id);
  return !!a && a.kind === "image" && a.status === "done";
};

/**
 * How an image opens: an asset the editor saved reopens its document (as a copy unless `copy` is
 * false, which only reads it), a classic recipe or a chat design opens as layers, anything else new.
 */
export async function sessionFor(id: string, copy = true): Promise<Session> {
  const a = findAsset(id);
  const source = a?.refs.find((r) => r.field === EDIT_FIELD)?.assetId;
  const stored = getState().scenario === "live" ? await storedEdit(id).catch(() => null) : null;
  if (stored?.kind === "document") {
    const docId = copy ? await docCopy(stored.doc).catch(() => null) : stored.doc;
    if (docId)
      return {
        sourceId: source ?? id,
        open: { kind: "draft", docId },
        mode: "full",
        notice: "reopened",
      };
  }
  if (stored && stored.kind !== "document" && source && canAdjust(source))
    return stored.kind === "recipe"
      ? {
          sourceId: source,
          open: { kind: "recipe", recipe: stored.recipe },
          mode: "full",
          notice: "reopened",
        }
      : {
          sourceId: source,
          open: { kind: "local", ops: stored.ops as LocalOp[] },
          mode: "full",
          notice: "design",
        };
  return { sourceId: id, open: { kind: "new" }, mode: "full" };
}

/** Opens the editor on an image; its draft continues where it was left (unless `fresh`). */
export async function openEditor(id: string, opts: { fresh?: boolean } = {}) {
  if (!canAdjust(id)) return;
  // The same image is already open (maybe on another page by now): go back to it as it is.
  if (!opts.fresh && session?.mode === "full" && session.sourceId === id) {
    navigate("editor");
    return;
  }
  if (!opts.fresh) {
    await refreshDrafts();
    const draft = drafts.find((d) => d.sourceAssetId === id);
    if (draft)
      return setSession({
        sourceId: id,
        open: { kind: "draft", docId: draft.id },
        mode: "full",
        notice: "continued",
      });
  }
  await setSession(await sessionFor(id));
}

/** The Composer's mask slot: selection tools on the picture, returns a b/w PNG (white = change). */
export function openMaskEditor(imageId: string, onMask: (file: File) => void) {
  if (!canAdjust(imageId)) return;
  void setSession({ sourceId: imageId, open: { kind: "new" }, mode: "mask", onMask });
}

/** Mounted once in the app: the `E` shortcut and the workspace. */
export function EditorHost() {
  const s = useSession();
  const route = useRoute();
  const selected = useStudio((st) => st.selected);
  const adjustable = useStudio(() => canAdjust(selected));
  // A full session shows on the Editor page, a mask session on the page that asked for the mask.
  const visible = !!s && route === (s.mode === "full" ? "editor" : origin);
  useShortcut("asset.adjust", () => selected && void openEditor(selected), !visible && adjustable);
  return s ? (
    <Workspace
      key={`${s.sourceId}:${s.mode}`}
      session={s}
      hidden={!visible}
      onClose={() => void setSession(null)}
    />
  ) : null;
}

declare global {
  interface Window {
    /** Dev builds only: lets the smoke test open the mask mode without an inpaint model. */
    ecruEditor?: {
      openMaskEditor: typeof openMaskEditor;
      checkBlend: () => Promise<Record<string, number>>;
      /** Strokes on tiles and partial texture updates against the plain way (smoke test). */
      checkPaint: () => Promise<Record<string, import("./tools/paintCheck").Diff>>;
      /** The open editor's state and the stage maths, for pointer positions in tests. */
      state: () => EdState | null;
      docToCss: typeof docToCss;
      store: typeof edStore;
      /** Canvas point at `u`, `v` (0…1) of a text layer's box. */
      textPoint: (l: TextLayer, u: number, v: number) => [number, number];
      /** Set by the open workspace: PSD export → import of the current document. */
      psd?: () => Promise<{ bytes: number; layers: unknown[]; lost: string[] }>;
      /** The chat's headless editor steps (`chat.ts`), for the smoke test. */
      chat: () => Promise<typeof import("./chat")>;
      /** Leaves a task out of the editor's sample models (an action without a model). */
      hideSampleTask: (task: string) => void;
      /** Set by the open workspace: the command table behind menus and keys. */
      run?: (id: import("./commands").CommandId) => Promise<void>;
      commands?: import("./commands").CommandId[];
      /** Set by the open workspace: the pixel-preservation check of the AI actions. */
      preserve?: () => Promise<import("./ai/preserve").PreserveRow[]>;
    };
  }
}
if (import.meta.env.DEV && typeof window !== "undefined")
  window.ecruEditor = {
    openMaskEditor,
    checkBlend: () => import("./compositor/check").then((m) => m.checkBlend()),
    checkPaint: () => import("./tools/paintCheck").then((m) => m.checkPaint()),
    state: () => edStore()?.s ?? null,
    docToCss,
    store: edStore,
    textPoint: (l, u, v) => {
      const { x, y, w, h } = layoutOf(l).block;
      return project(frameToCanvas(l), x + u * w, y + v * h);
    },
    chat: () => import("./chat"),
    hideSampleTask: (task: string) =>
      void import("./ai/samples").then((m) => m.hiddenSampleTasks.add(task)),
  };
