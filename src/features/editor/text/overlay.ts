/** What the stage draws over a text that is being typed: selection, caret, baseline or box. */
import type { TextLayer } from "../document";
import { project } from "../compositor/perspective";
import type { TextEdit } from "../store";
import { CREAM, MAGENTA, NAVY } from "../colors";
import { boxHandles, frameToCanvas, layerQuad, layoutOf } from "./layer";

type Pt = [number, number];
type ToCss = (x: number, y: number) => Pt;

export function drawTextEdit(
  g: CanvasRenderingContext2D,
  l: TextLayer,
  e: TextEdit,
  toCss: ToCss,
  blink: boolean,
) {
  const lay = layoutOf(l);
  const m = frameToCanvas(l);
  const at = (x: number, y: number) => toCss(...project(m, x, y));
  const path = (pts: Pt[]) => {
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  };
  g.save();
  if (e.end > e.start) {
    g.fillStyle = "rgba(120, 200, 255, 0.4)";
    for (const line of lay.lines) {
      if (line.hidden || e.end < line.start || e.start > line.stop) continue;
      const [a, b] = [Math.max(e.start, line.start), Math.min(e.end, line.end)];
      const x0 = lay.caret(a).x;
      // A selected line break shows as a sliver.
      const x1 =
        (b > a ? (b === line.end ? line.x + line.w : lay.caret(b).x) : x0) +
        (e.end > line.stop ? line.size * 0.2 : 0);
      if (x1 <= x0) continue;
      path([at(x0, line.y), at(x1, line.y), at(x1, line.y + line.h), at(x0, line.y + line.h)]);
      g.fill();
    }
  }
  if (e.composing) {
    const [a, b] = [lay.caret(e.composing[0]), lay.caret(e.composing[1])];
    if (a.line === b.line) {
      const y = (lay.lines[a.line]?.baseline ?? 0) + a.h * 0.12;
      g.strokeStyle = CREAM;
      g.lineWidth = 2;
      path([at(a.x, y), at(b.x, y)]);
      g.stroke();
    }
  }
  g.lineWidth = 1;
  g.strokeStyle = "rgba(245, 239, 224, 0.7)";
  if (l.text.point) {
    for (const line of lay.lines) {
      path([at(line.x, line.baseline), at(line.x + line.w, line.baseline)]);
      g.stroke();
    }
  } else {
    path(layerQuad(l).map(([x, y]) => toCss(x, y)));
    g.closePath();
    g.stroke();
  }
  if (blink) {
    const k = lay.caret(e.back ? e.start : e.end);
    const [a, b] = [at(k.x, k.y), at(k.x, k.y + k.h)];
    // Dark and light, to be seen on any picture.
    for (const [w, color] of [
      [3, NAVY],
      [1.5, CREAM],
    ] as const) {
      g.lineWidth = w;
      g.strokeStyle = color;
      path([a, b]);
      g.stroke();
    }
  }
  g.restore();
}

/** Marks a box whose text does not fit: a plus at its lower right corner. */
export function drawOverflow(g: CanvasRenderingContext2D, l: TextLayer, toCss: ToCss) {
  if (l.text.box_h_pct === undefined || !layoutOf(l).overflow) return;
  const [x, y] = toCss(...(boxHandles(l)[2]?.at ?? [0, 0]));
  g.save();
  g.strokeStyle = MAGENTA;
  g.lineWidth = 2;
  g.strokeRect(x - 18, y - 18, 11, 11);
  g.beginPath();
  g.moveTo(x - 12.5, y - 16);
  g.lineTo(x - 12.5, y - 9);
  g.moveTo(x - 16, y - 12.5);
  g.lineTo(x - 9, y - 12.5);
  g.stroke();
  g.restore();
}
