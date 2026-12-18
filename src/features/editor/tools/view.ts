/**
 * Stage maths: the canvas is centred in the stage, moved by the pan and scaled by the zoom (canvas
 * pixels → CSS pixels), the same model as the Inspector's `zoom.ts`.
 */
import type { View as CompView } from "../compositor/compositor";
import type { View } from "../store";

export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 32;
export const ZOOM_STEPS = [
  0.02, 0.03, 0.05, 0.0833, 0.125, 0.1667, 0.25, 0.3333, 0.5, 0.6667, 1, 2, 3, 4, 6, 8, 12, 16, 24,
  32,
];

export interface Box {
  w: number;
  h: number;
}

export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/** Zoom that fits the canvas into the stage with a margin. */
export const fitZoom = (doc: Box, stage: Box) =>
  clampZoom(Math.min((stage.w - 48) / doc.w, (stage.h - 48) / doc.h));

/** The next preset zoom in (`dir` 1) or out (−1). */
export function stepZoom(z: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_STEPS.find((s) => s > z * 1.001) ?? MAX_ZOOM;
  return [...ZOOM_STEPS].reverse().find((s) => s < z / 1.001) ?? MIN_ZOOM;
}

export function docToCss(v: View, doc: Box, stage: Box, x: number, y: number): [number, number] {
  return [
    stage.w / 2 + v.panX + (x - doc.w / 2) * v.zoom,
    stage.h / 2 + v.panY + (y - doc.h / 2) * v.zoom,
  ];
}

export function cssToDoc(v: View, doc: Box, stage: Box, x: number, y: number): [number, number] {
  return [
    (x - stage.w / 2 - v.panX) / v.zoom + doc.w / 2,
    (y - stage.h / 2 - v.panY) / v.zoom + doc.h / 2,
  ];
}

/** The compositor view of the stage at `dpr` device pixels per CSS pixel. */
export function compView(v: View, doc: Box, stage: Box, dpr: number): CompView {
  const [ox, oy] = cssToDoc(v, doc, stage, 0, 0);
  return {
    ox,
    oy,
    scale: v.zoom * dpr,
    width: Math.max(1, Math.round(stage.w * dpr)),
    height: Math.max(1, Math.round(stage.h * dpr)),
  };
}

/** New pan so the canvas point under `at` (CSS, stage-relative) stays put when the zoom changes. */
export function zoomAt(v: View, stage: Box, next: number, at: [number, number]): View {
  const z = clampZoom(next);
  const cx = at[0] - stage.w / 2;
  const cy = at[1] - stage.h / 2;
  const r = z / v.zoom;
  return { ...v, zoom: z, panX: cx - (cx - v.panX) * r, panY: cy - (cy - v.panY) * r, fit: false };
}

/** A rectangle from two points; `square` keeps it 1:1, `centred` grows it from the first point. */
export function dragRect(
  a: [number, number],
  b: [number, number],
  square: boolean,
  centred: boolean,
) {
  let dx = b[0] - a[0];
  let dy = b[1] - a[1];
  if (square) {
    const m = Math.max(Math.abs(dx), Math.abs(dy));
    dx = Math.sign(dx || 1) * m;
    dy = Math.sign(dy || 1) * m;
  }
  if (centred)
    return {
      x: a[0] - Math.abs(dx),
      y: a[1] - Math.abs(dy),
      w: 2 * Math.abs(dx),
      h: 2 * Math.abs(dy),
    };
  return {
    x: Math.min(a[0], a[0] + dx),
    y: Math.min(a[1], a[1] + dy),
    w: Math.abs(dx),
    h: Math.abs(dy),
  };
}

/** Crop rectangle after dragging a handle; may reach beyond the canvas (grows it). */
export function dragCropRect(
  start: { x: number; y: number; w: number; h: number },
  handle: "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w",
  dx: number,
  dy: number,
  ratio: number | null,
) {
  if (handle === "move") return { ...start, x: start.x + dx, y: start.y + dy };
  let { x, y, w, h } = start;
  if (handle.includes("w")) {
    x += dx;
    w -= dx;
  }
  if (handle.includes("e")) w += dx;
  if (handle.includes("n")) {
    y += dy;
    h -= dy;
  }
  if (handle.includes("s")) h += dy;
  if (w < 1) {
    x += w - 1;
    w = 1;
  }
  if (h < 1) {
    y += h - 1;
    h = 1;
  }
  if (ratio) {
    const byWidth =
      handle === "e" || handle === "w" || (handle.length === 2 && Math.abs(dx) >= Math.abs(dy));
    if (byWidth) {
      const nh = w / ratio;
      if (handle.includes("n")) y += h - nh;
      else if (!handle.includes("s")) y += (h - nh) / 2;
      h = nh;
    } else {
      const nw = h * ratio;
      if (handle.includes("w")) x += w - nw;
      else if (!handle.includes("e")) x += (w - nw) / 2;
      w = nw;
    }
  }
  return { x, y, w, h };
}
