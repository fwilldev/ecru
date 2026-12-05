/**
 * Level of detail and viewport culling for the timeline. React Flow only ever gets the cards inside
 * the (padded) viewport, at most MAX_NODES of them; below LOD_AGGREGATE zoom, or when more cards would
 * be visible than the cap, the timeline draws one canvas of clusters instead of DOM nodes and threads.
 * Background: docs/phase-reports/phase4.md (crash at full zoom-out with 2,000 assets).
 */
import { CARD_H, LANE_H, type Layout } from "./layout";

export const MIN_ZOOM = 0.04;
export const MAX_ZOOM = 2.5;
/** Below this zoom cards are too small to read: clusters on a canvas instead. */
export const LOD_AGGREGATE = 0.12;
/** Hard cap on React Flow nodes rendered at once. */
export const MAX_NODES = 400;
/** Cluster cell width on screen, px. */
export const CELL_PX = 10;

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * The flow-space rectangle to render: the viewport plus `pad` screens on each side, snapped to steps
 * of one screen so small pans keep the same rectangle (and React Flow the same node list).
 */
export function renderRect(v: Viewport, w: number, h: number, pad = 0.25): Rect {
  const sw = w / v.zoom;
  const sh = h / v.zoom;
  const left = -v.x / v.zoom;
  const top = -v.y / v.zoom;
  const snap = (val: number, step: number) => Math.floor(val / step) * step;
  const x0 = snap(left, sw) - sw * pad;
  const y0 = snap(top, sh) - sh * pad;
  return { x0, y0, x1: x0 + sw * (2 + pad * 2), y1: y0 + sh * (2 + pad * 2) };
}

/** Index of the first card whose x is ≥ `x` in `layout.order` (cards are placed in time order). */
function lowerBound(xs: number[], x: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((xs[mid] ?? 0) < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function xsOf(layout: Layout): number[] {
  return layout.order.map((id) => layout.placed.get(id)?.x ?? 0);
}

/** Card ids intersecting `r`, in time order. `maxW` = widest card, so cards starting left of r count. */
export function cull(layout: Layout, xs: number[], r: Rect, maxW = 400): string[] {
  const out: string[] = [];
  for (let i = lowerBound(xs, r.x0 - maxW); i < layout.order.length; i++) {
    const id = layout.order[i] as string;
    const p = layout.placed.get(id);
    if (!p) continue;
    if (p.x > r.x1) break;
    if (p.x + p.w >= r.x0 && p.y + CARD_H >= r.y0 && p.y <= r.y1) out.push(id);
  }
  return out;
}

export type Mode = "nodes" | "aggregate";

export const modeOf = (zoom: number, visible: number): Mode =>
  zoom < LOD_AGGREGATE || visible > MAX_NODES ? "aggregate" : "nodes";

export interface Cluster {
  lane: number;
  /** Flow x range covered by the cluster's cards. */
  x0: number;
  x1: number;
  count: number;
  running: number;
  failed: number;
  /** First card id, for zooming in on click. */
  first: string;
}

/**
 * Cards of the visible rectangle grouped per lane and per CELL_PX of screen width, so the number of
 * drawn shapes depends on the window size, not on the number of assets.
 */
export function clusters(
  layout: Layout,
  xs: number[],
  r: Rect,
  zoom: number,
  status: (id: string) => "done" | "running" | "failed",
): Cluster[] {
  const cell = CELL_PX / zoom;
  const map = new Map<string, Cluster>();
  for (const id of cull(layout, xs, r)) {
    const p = layout.placed.get(id);
    if (!p) continue;
    const key = `${p.lane}:${Math.floor(p.x / cell)}`;
    let c = map.get(key);
    if (!c) {
      c = { lane: p.lane, x0: p.x, x1: p.x + p.w, count: 0, running: 0, failed: 0, first: id };
      map.set(key, c);
    }
    c.count++;
    c.x1 = Math.max(c.x1, p.x + p.w);
    const st = status(id);
    if (st === "running") c.running++;
    if (st === "failed") c.failed++;
  }
  return [...map.values()];
}

/** Viewport that frames the whole layout, clamped to the zoom range. */
export function fitViewport(layout: Layout, w: number, h: number, pad = 48): Viewport {
  const height = layout.lanes * LANE_H;
  const zoom = Math.max(
    MIN_ZOOM,
    Math.min(1.25, (w - pad * 2) / Math.max(1, layout.width), (h - pad * 2) / Math.max(1, height)),
  );
  // Lane 1 stays at the top, as in the card view.
  return { x: (w - layout.width * zoom) / 2, y: pad / 2, zoom };
}
