import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { useReactFlow, useViewportStore, type ViewportStore } from "@xyflow/react";
import type { Asset } from "../../data/assets";
import { CARD_H, LANE_H, type Layout } from "./layout";
import { LOD_AGGREGATE, clusters, type Cluster, type Viewport } from "./lod";

const transformSel = (s: ViewportStore) => s.transform;

/** Canvas colors come from the design tokens, read once per draw. */
function tokens(el: Element) {
  const css = getComputedStyle(el);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return { fg: v("--fg"), err: v("--err"), line: v("--line"), fg3: v("--fg-3") };
}

function sized(canvas: HTMLCanvasElement, w: number, h: number) {
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx?.clearRect(0, 0, w, h);
  return ctx;
}

function useStatus(assets: Asset[]) {
  return useMemo(() => {
    const m = new Map(assets.map((a) => [a.id, a.status]));
    return (id: string) => m.get(id) ?? "done";
  }, [assets]);
}

/**
 * Aggregated timeline below the LOD threshold: clusters per lane and screen cell on one canvas, no DOM
 * per asset and no threads. It lets pointer events through to the pane, whose click zooms in there.
 */
export function ClusterCanvas({
  layout,
  xs,
  assets,
  width,
  height,
}: {
  layout: Layout;
  xs: number[];
  assets: Asset[];
  width: number;
  height: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [points, setPoints] = useState(0);
  const [x, y, zoom] = useViewportStore(transformSel);
  const status = useStatus(assets);
  const count = assets.length;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = sized(canvas, width, height);
    if (!ctx) return;
    const c = tokens(canvas);
    const rect = { x0: -x / zoom, y0: -y / zoom, x1: (width - x) / zoom, y1: (height - y) / zoom };
    const cl: Cluster[] = clusters(layout, xs, rect, zoom, status);
    setPoints(cl.length);
    const h = Math.max(3, CARD_H * zoom);
    for (const k of cl) {
      const sx = k.x0 * zoom + x;
      const sw = Math.max(3, (k.x1 - k.x0) * zoom);
      const sy = k.lane * LANE_H * zoom + y;
      ctx.globalAlpha = Math.min(0.9, 0.3 + Math.log2(k.count) * 0.12);
      ctx.fillStyle = k.failed && k.failed === k.count ? c.err : c.fg;
      ctx.fillRect(sx, sy, sw, h);
      if (k.running) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = c.fg;
        ctx.setLineDash([3, 2]);
        ctx.strokeRect(sx - 1.5, sy - 1.5, sw + 3, h + 3);
        ctx.setLineDash([]);
      }
    }
    ctx.globalAlpha = 1;
  }, [layout, xs, x, y, zoom, width, height, status, count]);

  return (
    <canvas
      ref={ref}
      className="tl-clusters tl-lod"
      style={{ width, height }}
      data-points={points}
      aria-hidden
    />
  );
}

/** Viewport zoomed in on a pane point (px, py), so the cards around it become visible. */
export function zoomInAt(px: number, py: number, v: Viewport): Viewport {
  const target = LOD_AGGREGATE * 2.5;
  const fx = (px - v.x) / v.zoom;
  const fy = (py - v.y) / v.zoom;
  return { x: px - fx * target, y: py - fy * target, zoom: target };
}

const MINI_W = 200;
const MINI_H = 120;

/** Overview of the whole timeline with the current viewport; click or drag to move there. */
export function MiniOverview({
  layout,
  assets,
  viewW,
  viewH,
  label,
}: {
  layout: Layout;
  assets: Asset[];
  viewW: number;
  viewH: number;
  label: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const rf = useReactFlow();
  const [x, y, zoom] = useViewportStore(transformSel);
  const status = useStatus(assets);
  const fullH = Math.max(1, layout.lanes * LANE_H);
  // Time and lanes scale separately: a long session would otherwise be a one-pixel strip.
  const sx = MINI_W / Math.max(1, layout.width);
  const sy = MINI_H / fullH;

  // Cards are bucketed per lane and minimap pixel: at most lanes × 200 rectangles.
  const cells = useMemo(() => {
    const m = new Map<string, { x: number; lane: number; failed: boolean }>();
    for (const p of layout.placed.values()) {
      const key = `${p.lane}:${Math.floor(p.x * sx)}`;
      const failed = status(p.id) === "failed";
      const prev = m.get(key);
      m.set(key, { x: p.x, lane: p.lane, failed: (prev?.failed ?? true) && failed });
    }
    return [...m.values()];
  }, [layout, sx, status]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = sized(canvas, MINI_W, MINI_H);
    if (!ctx) return;
    const c = tokens(canvas);
    for (const cell of cells) {
      ctx.fillStyle = cell.failed ? c.err : c.fg3;
      ctx.fillRect(cell.x * sx, cell.lane * LANE_H * sy, 2, Math.max(1, CARD_H * sy));
    }
    ctx.strokeStyle = c.fg;
    ctx.lineWidth = 1;
    ctx.strokeRect(
      (-x / zoom) * sx + 0.5,
      (-y / zoom) * sy + 0.5,
      Math.max(4, (viewW / zoom) * sx),
      Math.max(4, (viewH / zoom) * sy),
    );
  }, [cells, sx, sy, x, y, zoom, viewW, viewH]);

  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.type === "pointermove" && e.buttons !== 1) return;
    const r = e.currentTarget.getBoundingClientRect();
    const fx = (e.clientX - r.left) / sx;
    const fy = (e.clientY - r.top) / sy;
    void rf.setViewport({ x: viewW / 2 - fx * zoom, y: viewH / 2 - fy * zoom, zoom });
  };

  return (
    <canvas
      ref={ref}
      className="tl-mini"
      role="img"
      aria-label={label}
      style={{ width: MINI_W, height: MINI_H }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        move(e);
      }}
      onPointerMove={move}
    />
  );
}
