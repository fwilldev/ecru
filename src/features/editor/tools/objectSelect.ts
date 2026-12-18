/**
 * Object select (local SAM 2.1): click to add a point, ⌥-click to remove one, drag a box. The image
 * embedding is computed once per document state (key = document + pixel revision) and kept in the
 * core; each prompt only reruns the decoder (~10 ms), so the hover preview follows the pointer.
 * One session collects points until the tool changes, the selection changes elsewhere, or Enter /
 * Esc; every update rewrites the selection as `combine(base, mask, mode)`.
 */
import { renderLayers, sampleLayers, type Ctx } from "../actions";
import type { EditorDocument } from "../document";
import { combine, type Sel, type SelectMode } from "../selection/selection";
import { resizeCoverage } from "../ai/run";
import * as local from "../local/infer";
import { isInstalled, loadModels, missingModel } from "../local/models";

export const SAM = "sam2.1-tiny";

export type ObjStatus = "idle" | "missing" | "analysing" | "ready" | "error";

interface Session {
  points: [number, number, number][];
  box: [number, number, number, number] | null;
  base: Sel | null;
  mode: SelectMode;
  /** The selection this session last committed (another change ends the session). */
  last: Sel | null;
}

export interface ObjState {
  status: ObjStatus;
  error: string | null;
  session: Session | null;
  /** Hover preview at the embedded size, with the point it is for. */
  hover: local.Plane | null;
}

let st: ObjState = { status: "idle", error: null, session: null, hover: null };
const listeners = new Set<() => void>();
const set = (p: Partial<ObjState>) => {
  st = { ...st, ...p };
  for (const l of listeners) l();
};
export const objState = () => st;
export const subscribeObj = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

const serials = new WeakMap<EditorDocument, number>();
let serial = 0;
/** Changes whenever the composite can change: a new document object or painted pixels. */
export function embedKey(c: Ctx) {
  const s = c.store.s;
  let n = serials.get(s.doc);
  if (n === undefined) serials.set(s.doc, (n = ++serial));
  // The wand's "All layers" switch is shared: one layer alone is another picture to embed.
  return `${s.docId}-${n}-${s.pixelTick}-${s.wand.allLayers ? "all" : (s.active ?? "")}`;
}

/** Embedded size and its scale from document pixels. */
let embedded: { key: string; w: number; h: number; k: number } | null = null;
let pending: Promise<boolean> | null = null;

/** Makes sure the current composite is embedded; false when the model is missing or it failed. */
export function ensureEmbedding(c: Ctx): Promise<boolean> {
  const key = embedKey(c);
  if (embedded?.key === key) return Promise.resolve(true);
  if (pending) return pending;
  pending = (async () => {
    try {
      await loadModels();
      if (!isInstalled(SAM)) {
        set({ status: "missing" });
        return false;
      }
      if (embedded?.key !== key && !(await local.samHas(key))) {
        set({ status: "analysing", error: null });
        const full = renderLayers(c, sampleLayers(c, c.store.s.wand.allLayers));
        const img = local.rgbaOf(full, local.SEND.object);
        full.width = full.height = 0;
        await local.samEmbed(key, img);
        embedded = { key, w: img.w, h: img.h, k: img.w / c.store.s.doc.width };
      } else if (embedded?.key !== key) {
        const W = c.store.s.doc.width;
        const H = c.store.s.doc.height;
        const k = Math.min(1, local.SEND.object / Math.max(W, H));
        embedded = { key, w: Math.round(W * k), h: Math.round(H * k), k };
      }
      set({ status: "ready" });
      return true;
    } catch (e) {
      set({ status: missingModel(e) ? "missing" : "error", error: String(e) });
      return false;
    } finally {
      pending = null;
    }
  })();
  return pending;
}

function prompt(points: [number, number, number][], box: Session["box"]): local.SamPrompt | null {
  if (!embedded) return null;
  const k = embedded.k;
  return {
    points: points.map(([x, y, l]) => [x * k, y * k, l]),
    box: box && [box[0] * k, box[1] * k, box[2] * k, box[3] * k],
  };
}

async function decode(c: Ctx, points: Session["points"], box: Session["box"]) {
  if (!(await ensureEmbedding(c)) || !embedded) return null;
  const p = prompt(points, box);
  if (!p) return null;
  return local.samDecode(embedded.key, embedded, p);
}

function begin(c: Ctx): Session {
  const s = c.store.s;
  const cur = st.session;
  if (cur && cur.last === s.sel) return cur;
  const session: Session = { points: [], box: null, base: s.sel, mode: s.selectMode, last: null };
  set({ session });
  return session;
}

async function apply(c: Ctx, session: Session) {
  if (!session.points.length && !session.box) return;
  const plane = await decode(c, session.points, session.box);
  if (!plane) return;
  const { width: W, height: H } = c.store.s.doc;
  const mask: Sel = { w: W, h: H, data: resizeCoverage(plane.data, plane.w, plane.h, W, H) };
  const sel = combine(session.base, mask, session.mode);
  session.last = sel;
  c.store.commitSel(sel, "objectSelect");
  set({ session: { ...session }, hover: null });
}

/** A click at document point `p`; `remove` = ⌥ (a background point). */
export function click(c: Ctx, p: [number, number], remove: boolean) {
  const s = begin(c);
  s.points = [...s.points, [p[0], p[1], remove ? 0 : 1]];
  return apply(c, s);
}

/** A dragged box (document pixels) replaces the session's box. */
export function box(c: Ctx, r: { x: number; y: number; w: number; h: number }) {
  const s = begin(c);
  s.box = [r.x, r.y, r.x + r.w, r.y + r.h];
  return apply(c, s);
}

let hovering = false;
let next: [number, number] | null = null;

/** Hover preview for an extra positive point at `p` (latest wins; one decode in flight). */
export async function hover(c: Ctx, p: [number, number] | null) {
  next = p;
  if (!p) {
    if (st.hover) set({ hover: null });
    return;
  }
  if (hovering || !embedded || embedded.key !== embedKey(c) || st.status !== "ready") return;
  hovering = true;
  try {
    while (next) {
      const at = next;
      next = null;
      const s = st.session && st.session.last === c.store.s.sel ? st.session : null;
      const plane = await decode(c, [...(s?.points ?? []), [at[0], at[1], 1]], s?.box ?? null);
      if (plane && !next) set({ hover: plane });
    }
  } catch {
    // A preview may fail while the document changes; the next move retries.
  } finally {
    hovering = false;
  }
}

/** Ends the session (the selection stays). */
export function end() {
  next = null;
  if (st.session || st.hover) set({ session: null, hover: null });
}

/** Drops the session's points and restores the selection it started from. */
export function clearPoints(c: Ctx) {
  const s = st.session;
  if (!s) return;
  if (s.last && c.store.s.sel === s.last) c.store.commitSel(s.base, "objectSelect");
  end();
}
