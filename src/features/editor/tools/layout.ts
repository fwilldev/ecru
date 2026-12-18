/**
 * Layout maths of the move tool: align and distribute layer boxes, and the snap targets of guides
 * and the grid. Pure; boxes and results are canvas pixels.
 */
import type { Guide } from "../document";

type Box = { x: number; y: number; w: number; h: number };

export const ALIGNS = ["left", "hcenter", "right", "top", "vcenter", "bottom"] as const;
export type Align = (typeof ALIGNS)[number];
export type Distribute = "horizontal" | "vertical";

/** Moves (dx, dy) per box that align them to `to` (their joint bounds, or the canvas). */
export function alignBoxes(boxes: Box[], how: Align, to: Box): [number, number][] {
  return boxes.map((b) => {
    switch (how) {
      case "left":
        return [to.x - b.x, 0];
      case "hcenter":
        return [to.x + to.w / 2 - (b.x + b.w / 2), 0];
      case "right":
        return [to.x + to.w - (b.x + b.w), 0];
      case "top":
        return [0, to.y - b.y];
      case "vcenter":
        return [0, to.y + to.h / 2 - (b.y + b.h / 2)];
      case "bottom":
        return [0, to.y + to.h - (b.y + b.h)];
    }
  });
}

/** Evenly spaced centres between the outermost two (three or more boxes; others stay). */
export function distributeBoxes(boxes: Box[], axis: Distribute): [number, number][] {
  if (boxes.length < 3) return boxes.map(() => [0, 0]);
  const centre = (b: Box) => (axis === "horizontal" ? b.x + b.w / 2 : b.y + b.h / 2);
  const order = boxes.map((b, i) => ({ i, c: centre(b) })).sort((a, b) => a.c - b.c);
  const first = order[0]?.c ?? 0;
  const step = ((order[order.length - 1]?.c ?? 0) - first) / (boxes.length - 1);
  const out: [number, number][] = boxes.map(() => [0, 0]);
  order.forEach((o, k) => {
    const d = first + step * k - o.c;
    out[o.i] = axis === "horizontal" ? [d, 0] : [0, d];
  });
  return out;
}

export function unionBox(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h: Math.max(...boxes.map((b) => b.y + b.h)) - y,
  };
}

/** Guides as snap targets for `snapBox` (zero-width boxes on their line). */
export const guideTargets = (guides: Guide[] | undefined): Box[] =>
  (guides ?? []).map((g) =>
    g.axis === "x" ? { x: g.at, y: Number.NaN, w: 0, h: 0 } : { x: Number.NaN, y: g.at, w: 0, h: 0 },
  );

/** Grid lines near `box` (within one cell) as snap targets. */
export function gridTargets(box: Box, size: number): Box[] {
  if (size <= 0) return [];
  const out: Box[] = [];
  const xs = [box.x, box.x + box.w / 2, box.x + box.w];
  const ys = [box.y, box.y + box.h / 2, box.y + box.h];
  for (const x of xs)
    for (const g of [Math.floor(x / size) * size, Math.ceil(x / size) * size])
      out.push({ x: g, y: Number.NaN, w: 0, h: 0 });
  for (const y of ys)
    for (const g of [Math.floor(y / size) * size, Math.ceil(y / size) * size])
      out.push({ x: Number.NaN, y: g, w: 0, h: 0 });
  return out;
}

/** Snaps one point to guides and grid (crop and marquee corners). */
export function snapPoint(
  p: [number, number],
  targets: Box[],
  threshold: number,
): [number, number] {
  const best = (v: number, axis: "x" | "y") => {
    let out = v;
    let dist = threshold;
    for (const t of targets) {
      const lines = axis === "x" ? [t.x, t.x + t.w / 2, t.x + t.w] : [t.y, t.y + t.h / 2, t.y + t.h];
      for (const l of lines) {
        const d = Math.abs(l - v);
        if (Number.isFinite(l) && d <= dist) {
          dist = d;
          out = l;
        }
      }
    }
    return out;
  };
  return [best(p[0], "x"), best(p[1], "y")];
}
