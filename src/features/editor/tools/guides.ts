/**
 * Rulers, grid and guides on the stage overlay (CSS pixels), and their hit tests. Guides live in the
 * document (`doc.guides`); rulers, grid and snapping are view options of the editor state.
 */
import type { EdState } from "../store";
import { CREAM, MAGENTA } from "../colors";

/** Ruler band thickness, CSS pixels. */
export const RULER = 18;

type ToCss = (x: number, y: number) => [number, number];

/** A tick step (canvas pixels) that leaves at least `min` CSS pixels between labels. */
export function tickStep(zoom: number, min = 60): number {
  for (const s of [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000])
    if (s * zoom >= min) return s;
  return 20000;
}

export function drawGridAndGuides(
  g: CanvasRenderingContext2D,
  s: EdState,
  box: { w: number; h: number },
  toCss: ToCss,
) {
  const { width: W, height: H } = s.doc;
  if (s.grid.show && s.grid.size * s.view.zoom >= 4) {
    const [x0, y0] = toCss(0, 0);
    const [x1, y1] = toCss(W, H);
    g.save();
    g.strokeStyle = "rgba(245, 239, 224, 0.18)";
    g.lineWidth = 1;
    g.beginPath();
    for (let x = 0; x <= W; x += s.grid.size) {
      const cx = Math.round(toCss(x, 0)[0]) + 0.5;
      g.moveTo(cx, Math.max(0, y0));
      g.lineTo(cx, Math.min(box.h, y1));
    }
    for (let y = 0; y <= H; y += s.grid.size) {
      const cy = Math.round(toCss(0, y)[1]) + 0.5;
      g.moveTo(Math.max(0, x0), cy);
      g.lineTo(Math.min(box.w, x1), cy);
    }
    g.stroke();
    g.restore();
  }
  if (s.guidesShown)
    for (const gd of s.doc.guides ?? []) drawGuide(g, gd.axis, gd.at, box, toCss, false);
}

export function drawGuide(
  g: CanvasRenderingContext2D,
  axis: "x" | "y",
  at: number,
  box: { w: number; h: number },
  toCss: ToCss,
  live: boolean,
) {
  g.save();
  g.strokeStyle = live ? CREAM : "rgba(64, 200, 255, 0.95)";
  g.lineWidth = 1;
  g.beginPath();
  if (axis === "x") {
    const x = Math.round(toCss(at, 0)[0]) + 0.5;
    g.moveTo(x, 0);
    g.lineTo(x, box.h);
  } else {
    const y = Math.round(toCss(0, at)[1]) + 0.5;
    g.moveTo(0, y);
    g.lineTo(box.w, y);
  }
  g.stroke();
  g.restore();
}

export function drawRulers(
  g: CanvasRenderingContext2D,
  s: EdState,
  box: { w: number; h: number },
  toCss: ToCss,
  toDoc: (x: number, y: number) => [number, number],
  cursor: [number, number] | null,
) {
  const step = tickStep(s.view.zoom);
  g.save();
  g.fillStyle = "rgba(12, 16, 30, 0.92)";
  g.fillRect(0, 0, box.w, RULER);
  g.fillRect(0, 0, RULER, box.h);
  g.strokeStyle = "rgba(245, 239, 224, 0.45)";
  g.fillStyle = "rgba(245, 239, 224, 0.75)";
  g.font = "9px 'JetBrains Mono', monospace";
  g.lineWidth = 1;
  g.beginPath();
  const [ax] = toDoc(RULER, 0);
  const [bx] = toDoc(box.w, 0);
  for (let x = Math.ceil(ax / step) * step; x <= bx; x += step) {
    const cx = Math.round(toCss(x, 0)[0]) + 0.5;
    g.moveTo(cx, RULER - 7);
    g.lineTo(cx, RULER);
    g.fillText(String(x), cx + 2, 9);
  }
  const [, ay] = toDoc(0, RULER);
  const [, by] = toDoc(0, box.h);
  for (let y = Math.ceil(ay / step) * step; y <= by; y += step) {
    const cy = Math.round(toCss(0, y)[1]) + 0.5;
    g.moveTo(RULER - 7, cy);
    g.lineTo(RULER, cy);
    g.save();
    g.translate(9, cy + 2);
    g.rotate(-Math.PI / 2);
    g.fillText(String(y), 0, 0);
    g.restore();
  }
  g.stroke();
  if (cursor) {
    const [cx, cy] = toCss(...cursor);
    g.strokeStyle = MAGENTA;
    g.beginPath();
    g.moveTo(cx, 0);
    g.lineTo(cx, RULER);
    g.moveTo(0, cy);
    g.lineTo(RULER, cy);
    g.stroke();
  }
  g.fillStyle = "rgba(12, 16, 30, 1)";
  g.fillRect(0, 0, RULER, RULER);
  g.restore();
}

/** Index of the guide within `px` CSS pixels of the pointer, or -1. */
export function guideAt(s: EdState, css: [number, number], toCss: ToCss, px = 4): number {
  if (!s.guidesShown) return -1;
  return (s.doc.guides ?? []).findIndex((gd) =>
    gd.axis === "x"
      ? Math.abs(toCss(gd.at, 0)[0] - css[0]) <= px
      : Math.abs(toCss(0, gd.at)[1] - css[1]) <= px,
  );
}
