/**
 * Text layers: layout per layer, the text's box on the canvas, and edits that keep the text where it
 * is. Frame → canvas is the layer's placement; an edit changes the op and the content rectangle and
 * moves the layer's centre so that this mapping stays the same.
 */
import {
  contentSize,
  findLayer,
  identity,
  textLayer,
  textRect,
  type Layer,
  type TextLayer,
  type Transform,
} from "../document";
import { apply } from "../geometry";
import type { TextOp } from "../localEdit";
import { ensureFonts, fontSettled } from "../fonts";
import { corners, layerMatrix } from "../compositor/transform";
import {
  contentToCanvas,
  dragQuad,
  inv,
  mul,
  project,
  rectQuad,
  squareToQuad,
  type M3,
} from "../compositor/perspective";
import {
  blockOf,
  canvasMetrics,
  layoutText,
  toRich,
  type Box,
  type Metrics,
  type TextLayout,
} from "./layout";
import {
  applyStyle,
  isRich,
  pieces,
  retype,
  splice,
  wantsRich,
  type CharKey,
  CHAR_KEYS,
} from "./style";
import { fontOf } from "../localEdit";
import { fontStack } from "../fonts";

type Pt = [number, number];

let shared: Metrics | null = null;
/** Bumped when a font arrives: measured layouts before it are stale. */
let epoch = 0;
function metrics(): Metrics {
  if (!shared) {
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) throw new Error("canvas");
    shared = canvasMetrics(ctx);
    document.fonts?.addEventListener("loadingdone", () => epoch++);
  }
  return shared;
}
/** Unit tests bring their own metrics (no canvas there). */
export const setMetrics = (m: Metrics | null) => void (shared = m);

const layouts = new WeakMap<TextOp, { w: number; h: number; epoch: number; l: TextLayout }>();
/** The layout of an editor text layer (cached per op). */
export function layoutOf(l: TextLayer, o: TextOp = l.text): TextLayout {
  const { w, h } = l.frame;
  const hit = layouts.get(o);
  if (hit && hit.w === w && hit.h === h && hit.epoch === epoch) return hit.l;
  const made = layoutText(o, w, h, metrics());
  layouts.set(o, { w, h, epoch, l: made });
  return made;
}

const fontsOf = (o: TextOp) => [...new Set(pieces(o).map((p) => p.style.font))];
const specs = (o: TextOp) => [
  fontOf(o, 32),
  ...pieces(o).map(
    (p) => `${p.style.italic ? "italic " : ""}${p.style.weight} 32px ${fontStack(p.style.font)}`,
  ),
];

/** Every font of the text is loaded (or known to be missing): it can be measured and drawn now. */
export const textReady = (o: TextOp) =>
  fontsOf(o).every(fontSettled) &&
  specs(o).every((f) => {
    try {
      return document.fonts.check(f, o.text);
    } catch {
      return true;
    }
  });

/** Loads the fonts of a text; returns the ids that are missing. */
export async function prepareText(o: TextOp): Promise<string[]> {
  const missing = await ensureFonts(fontsOf(o));
  await Promise.all(specs(o).map((f) => document.fonts.load(f, o.text))).catch(() => undefined);
  epoch++;
  return missing;
}

/** Runs `fn` now when the fonts are there, else once they are. */
export function whenReady(o: TextOp, fn: () => void) {
  if (textReady(o)) fn();
  else void prepareText(o).then(fn);
}

/** Frame pixels → canvas pixels. */
export function frameToCanvas(l: TextLayer): M3 {
  const r = textRect(l);
  return mul(contentToCanvas(l.transform, r.w, r.h), [1, 0, -r.x, 0, 1, -r.y, 0, 0, 1]);
}
export const canvasToFrame = (l: TextLayer, p: Pt): Pt => project(inv(frameToCanvas(l)), ...p);

/** The corners of a layer's box on the canvas: of the text itself for text layers. */
export function layerQuad(l: Exclude<Layer, { kind: "group" | "adjustment" }>): Pt[] {
  if (l.kind !== "text") {
    const { w, h } = contentSize(
      l,
      l.kind === "shape" ? { width: l.frame.w, height: l.frame.h } : { width: 0, height: 0 },
    );
    return corners(l.transform, w, h);
  }
  const b = l.block ?? blockOf(l.text, l.frame.w, l.frame.h, metrics());
  const m = frameToCanvas(l);
  const turn = ((isRich(l.text) ? 0 : (l.text.rotation ?? 0)) * Math.PI) / 180;
  const [cx, cy] = [b.x + b.w / 2, b.y + b.h / 2];
  return rectQuad(b.w, b.h).map(([x, y]) => {
    const [dx, dy] = [b.x + x - cx, b.y + y - cy];
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    return project(m, cx + dx * c - dy * s, cy + dx * s + dy * c);
  });
}

/** Moves the layer's placement from content rectangle `from` to that of `next`: nothing shifts. */
function replace(l: TextLayer, next: TextLayer): TextLayer {
  const from = textRect(l);
  const to = textRect(next);
  const t = l.transform;
  const m = layerMatrix(t, from.w, from.h);
  const [x, y] = apply(m, to.x - from.x + to.w / 2, to.y - from.y + to.h / 2);
  const transform: Transform = { ...t, x, y };
  if (t.quad) {
    const back = inv(contentToCanvas({ ...transform, quad: undefined }, to.w, to.h));
    const fwd = frameToCanvas(l);
    transform.quad = rectQuad(to.w, to.h).map(([u, v]) =>
      project(back, ...project(fwd, u + to.x, v + to.y)),
    );
  }
  return { ...next, transform };
}

/** Sizes of the whole text by `k`, its width by `kx` more. */
export function scaleOp(o: TextOp, k: number, kx = 1): TextOp {
  const next = applyStyle(o, 0, 0, (s) => ({
    size_pct: s.size_pct * k,
    ...(kx !== 1 ? { h_scale: s.h_scale * kx } : {}),
  }));
  if (next.box_w_pct !== undefined) next.box_w_pct *= k * kx;
  if (next.box_h_pct !== undefined) next.box_h_pct *= k;
  if (next.background) next.padding_pct = (next.padding_pct ?? 1.2) * k;
  if (next.background) next.radius_pct = (next.radius_pct ?? 0.8) * k;
  return next;
}

const hugged = new WeakMap<TextLayer, TextLayer>();
/**
 * The layer as editor text whose content is only the text: local-edit fields resolved, its own
 * rotation and scale moved out of the op and into the font size, so the glyphs are drawn sharp.
 * Liquified text keeps the whole frame (the displacement field covers it).
 */
export function hugText(l: TextLayer): TextLayer {
  if (l.block && isRich(l.text) && plainScale(l)) return l;
  const done = hugged.get(l);
  if (done) return done;
  const { w: W, h: H } = l.frame;
  let text = toRich(l.text, W, H, metrics());
  let out: TextLayer = l;
  const t = l.transform;
  const turn = isRich(l.text) ? 0 : (l.text.rotation ?? 0);
  if (!l.liquify && (turn || !plainScale(l))) {
    const old = l.block ?? blockOf(l.text, W, H, metrics());
    const r = (turn * Math.PI) / 180;
    const [cos, sin] = [Math.cos(r), Math.sin(r)];
    const [cx, cy] = [old.x + old.w / 2, old.y + old.h / 2];
    // The op turns about its block's centre, then the layer is placed.
    const place = mul(frameToCanvas(l), [
      cos,
      -sin,
      cx - cos * cx + sin * cy,
      sin,
      cos,
      cy - sin * cx - cos * cy,
      0,
      0,
      1,
    ]);
    out = { ...l };
    delete out.block;
    if (t.quad) {
      const back = inv(contentToCanvas({ ...t, quad: undefined }, W, H));
      out.transform = {
        ...t,
        quad: rectQuad(W, H).map(([x, y]) => project(mul(back, place), x, y)),
      };
    } else {
      const b = layoutOf(l, text).block;
      const centre: Pt = [b.x + b.w / 2, b.y + b.h / 2];
      const rotation = t.rotation + (t.flipH !== t.flipV ? -turn : turn);
      const flat = { ...t, scaleX: 1, scaleY: 1, rotation };
      const now = apply(layerMatrix(flat, W, H), ...centre);
      const want = project(place, ...centre);
      out.transform = { ...flat, x: flat.x + want[0] - now[0], y: flat.y + want[1] - now[1] };
      text = scaleOp(text, t.scaleY, t.scaleX / t.scaleY);
    }
  }
  out = withOp(out, text);
  hugged.set(l, out);
  return out;
}
const plainScale = (l: TextLayer) =>
  !!l.liquify || !!l.transform.quad || (l.transform.scaleX === 1 && l.transform.scaleY === 1);

/** The layer with another op; its content rectangle follows. */
function withOp(l: TextLayer, text: TextOp): TextLayer {
  if (l.liquify) return { ...l, text };
  return replace(l, { ...l, text, block: layoutOf(l, text).block });
}

export const autoName = (text: string) => text.trim().split("\n")[0]?.slice(0, 40) ?? "";

/**
 * Applies `fn` to the text and keeps it in place: point text by its first baseline and aligned
 * edge, a box by its top edge.
 */
export function editText(l: TextLayer, fn: (o: TextOp) => TextOp): TextLayer {
  const from = hugText(l);
  const next = fn(from.text);
  if (next === from.text) return from === l ? l : from;
  const pin = (on: TextLayout, u: number): Pt => [
    on.inner.x + on.inner.w * u,
    from.text.point || next.point ? (on.lines[0]?.baseline ?? 0) : on.block.y,
  ];
  const u = next.align === "center" ? 0.5 : next.align === "right" ? 1 : 0;
  const out = withOp(
    from,
    moveTo(from, next, pin(layoutOf(from, next), u), pin(layoutOf(from), u)),
  );
  if (l.name === autoName(l.text.text) || !l.name) out.name = autoName(next.text) || l.name;
  return out;
}

/** `o` moved in the frame so that its point `now` lands on `want`. */
const moveTo = (l: TextLayer, o: TextOp, now: Pt, want: Pt): TextOp => ({
  ...o,
  x_pct: (o.x_pct ?? 50) + ((want[0] - now[0]) / l.frame.w) * 100,
  y_pct: (o.y_pct ?? 50) + ((want[1] - now[1]) / l.frame.h) * 100,
});

/** A new text layer at an untouched placement (frame = canvas). `at`: where its first baseline starts. */
export function makeText(o: TextOp, W: number, H: number, at?: Pt): TextLayer {
  const plain = textLayer(autoName(o.text), o, W, H);
  if (!at) return hugText(plain);
  const l = layoutOf(plain);
  const u = o.align === "center" ? 0.5 : o.align === "right" ? 1 : 0;
  return withOp(
    plain,
    moveTo(plain, o, [l.inner.x + l.inner.w * u, l.lines[0]?.baseline ?? 0], at),
  );
}

export type BoxHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
const HANDLES: [BoxHandle, number, number][] = [
  ["nw", 0, 0],
  ["ne", 1, 0],
  ["se", 1, 1],
  ["sw", 0, 1],
  ["n", 0.5, 0],
  ["e", 1, 0.5],
  ["s", 0.5, 1],
  ["w", 0, 0.5],
];
/** Handles of a text box on the canvas; the first four are its corners. */
export function boxHandles(l: TextLayer): { id: BoxHandle; at: Pt }[] {
  const b = layoutOf(l).block;
  const m = frameToCanvas(l);
  return HANDLES.map(([id, u, v]) => ({ id, at: project(m, b.x + b.w * u, b.y + b.h * v) }));
}

/** The box with the edge or corner `handle` dragged to canvas point `p`; the text flows anew. */
export function resizeBox(start: TextLayer, handle: BoxHandle, p: Pt): TextLayer {
  const l = hugText(start);
  const b = layoutOf(l).block;
  const { w: W, h: H } = l.frame;
  const [x, y] = canvasToFrame(l, p);
  const min = Math.max(8, (H * (l.text.size_pct ?? 6)) / 200);
  let [x0, y0, x1, y1] = [b.x, b.y, b.x + b.w, b.y + b.h];
  if (handle.includes("w")) x0 = Math.min(x, x1 - min);
  if (handle.includes("e")) x1 = Math.max(x, x0 + min);
  if (handle.includes("n")) y0 = Math.min(y, y1 - min);
  if (handle.includes("s")) y1 = Math.max(y, y0 + min);
  const o: TextOp = { ...l.text, box_w_pct: ((x1 - x0) / W) * 100 };
  delete o.point;
  if (/[ns]/.test(handle)) o.box_h_pct = ((y1 - y0) / H) * 100;
  const now = layoutOf(l, o).block;
  return withOp(l, moveTo(l, o, [now.x, now.y], [x0, y0]));
}

/** Drags corner `k` (as in `layerQuad`) to `p` with the opposite one fixed: sets the font size. */
export function scaleText(start: TextLayer, k: number, p: Pt, free: boolean): TextLayer {
  const l = hugText(start);
  const b = layoutOf(l).block;
  const at = (i: number): Pt => [i === 1 || i === 2 ? b.x + b.w : b.x, i >= 2 ? b.y + b.h : b.y];
  const [q, c] = [at((k + 2) % 4), at(k)];
  const v = canvasToFrame(l, p);
  const d: Pt = [c[0] - q[0] || 1, c[1] - q[1] || 1];
  const e: Pt = [v[0] - q[0], v[1] - q[1]];
  const least = Math.min(1, 100 / l.frame.h / Math.max(0.01, l.text.size_pct ?? 6));
  const fit = (n: number) => Math.max(least, n);
  const s = fit((e[0] * d[0] + e[1] * d[1]) / (d[0] * d[0] + d[1] * d[1]));
  const [fx, fy] = free ? [fit(e[0] / d[0]), fit(e[1] / d[1])] : [s, s];
  const o = scaleOp(l.text, fy, fx / fy);
  const now = layoutOf(l, o).block;
  const u = k === 1 || k === 2 ? 0 : 1;
  const w = k >= 2 ? 0 : 1;
  return withOp(l, moveTo(l, o, [now.x + now.w * u, now.y + now.h * w], q));
}

/** Point text ↔ text box. A box turned into point text keeps its line breaks. */
export function convertText(l: TextLayer): TextLayer {
  return editText(l, (o) => {
    if (o.point) {
      const next = { ...o, box_w_pct: (layoutOf({ ...l, text: o }).block.w / l.frame.w) * 100 };
      delete next.point;
      // Room for rounding, or the widest line would wrap at its own width.
      next.box_w_pct *= 1.001;
      return next;
    }
    let next = o;
    for (const line of [...layoutOf({ ...l, text: o }).lines].reverse())
      if (line.stop < o.text.length && o.text[line.stop] !== "\n") {
        const hang = line.stop > line.end ? 1 : 0;
        next = splice(next, line.stop - hang, line.stop, "\n");
      }
    next = { ...next, point: true };
    for (const k of ["box_w_pct", "box_h_pct", "valign"] as const) Reflect.deleteProperty(next, k);
    if (next.align === "justify") next.align = "left";
    return next;
  });
}

/** Distort / perspective by a corner of the text's box: the content rectangle follows. */
export function dragTextQuad(l: TextLayer, k: number, p: Pt, mode: "distort" | "perspective") {
  const r = textRect(l);
  const b = l.block ?? layoutOf(l).block;
  const back = inv(contentToCanvas({ ...l.transform, quad: undefined }, r.w, r.h));
  const now = layerQuad(l).map(([x, y]) => project(back, x, y));
  const next = dragQuad(now, k, project(back, ...p), mode);
  if (!next) return null;
  const to = mul(squareToQuad(next), [
    1 / b.w,
    0,
    (r.x - b.x) / b.w,
    0,
    1 / b.h,
    (r.y - b.y) / b.h,
    0,
    0,
    1,
  ]);
  return rectQuad(r.w, r.h).map(([x, y]) => project(to, x, y));
}

/** Content the size of the frame again, before a displacement field covers it. */
export function unhugText(l: TextLayer): TextLayer {
  if (!l.block) return l;
  const next = { ...l };
  delete next.block;
  return replace(l, next);
}

const PLACE = [
  "anchor",
  "x_pct",
  "y_pct",
  "offset_x_pct",
  "offset_y_pct",
  "margin_pct",
  "rotation",
];

/** Fields a chat or MCP step sets on a text layer. Plain local-edit text stays what it is. */
export function setTextFields(
  l: TextLayer,
  set: Partial<TextOp>,
  clean: (o: TextOp) => TextOp,
): TextLayer {
  const change = { ...set };
  delete (change as { op?: string }).op;
  if (!l.block && !isRich(l.text) && !wantsRich(change))
    return { ...l, text: { ...l.text, ...change, op: "text" } };
  const place = Object.entries(change).filter(([k]) => PLACE.includes(k));
  const look = Object.fromEntries(
    Object.entries(change).filter(([k]) => CHAR_KEYS.includes(k as CharKey)),
  );
  const rest = Object.fromEntries(
    Object.entries(change).filter(
      ([k]) => k !== "text" && !PLACE.includes(k) && !CHAR_KEYS.includes(k as CharKey),
    ),
  ) as Partial<TextOp>;
  const out = editText(l, (o) => {
    let next = change.text !== undefined ? retype(o, change.text, 0) : o;
    if (Object.keys(look).length) next = applyStyle(next, 0, 0, look);
    next = { ...next, ...rest };
    if (rest.point) delete next.box_w_pct;
    else if (rest.box_w_pct !== undefined) delete next.point;
    return clean(next);
  });
  if (!place.length) return out;
  // Placement counts in the canvas-size frame, as for a new text.
  const { w, h } = l.frame;
  const o = { ...out.text, ...Object.fromEntries(place) };
  if ("anchor" in change) for (const k of ["x_pct", "y_pct"] as const) Reflect.deleteProperty(o, k);
  const b = layoutOf(out).block;
  const at = blockAt(o, w, h, b);
  const moved: TextOp = { ...out.text, x_pct: (at[0] / w) * 100, y_pct: (at[1] / h) * 100 };
  return withOp(
    { ...out, transform: { ...identity(w, h), rotation: change.rotation ?? 0 }, block: undefined },
    moved,
  );
}

/** Centre of a block of this size placed by `anchor` / `x_pct`+`y_pct`, margins and offsets. */
function blockAt(o: TextOp, W: number, H: number, b: Box): Pt {
  const margin = (Math.min(W, H) * (o.margin_pct ?? 3)) / 100;
  const a = o.anchor;
  const on = (lo: boolean, hi: boolean, all: number, size: number) =>
    lo ? margin + size / 2 : hi ? all - margin - size / 2 : all / 2;
  const x = a ? on(a.endsWith("left"), a.endsWith("right"), W, b.w) : (W * (o.x_pct ?? 50)) / 100;
  const y = a
    ? on(a.startsWith("top"), a.startsWith("bottom"), H, b.h)
    : (H * (o.y_pct ?? 50)) / 100;
  return [x + (W * (o.offset_x_pct ?? 0)) / 100, y + (H * (o.offset_y_pct ?? 0)) / 100];
}

/** The topmost visible text layer whose box holds canvas point `p` (`first` wins when it does). */
export function textAt(layers: Layer[], p: Pt, first: string | null, grow = 0): TextLayer | null {
  const inside = (l: TextLayer) => {
    const b = l.block ?? blockOf(l.text, l.frame.w, l.frame.h, metrics());
    let [x, y] = canvasToFrame(l, p);
    const turn = isRich(l.text) ? 0 : (-(l.text.rotation ?? 0) * Math.PI) / 180;
    const [dx, dy] = [x - b.x - b.w / 2, y - b.y - b.h / 2];
    x = dx * Math.cos(turn) - dy * Math.sin(turn);
    y = dx * Math.sin(turn) + dy * Math.cos(turn);
    return Math.abs(x) <= b.w / 2 + grow && Math.abs(y) <= b.h / 2 + grow;
  };
  const own = findLayer(layers, first);
  if (own?.kind === "text" && own.visible && !own.locked && inside(own)) return own;
  for (const l of [...layers].reverse()) {
    if (!l.visible || l.locked) continue;
    const hit =
      l.kind === "group"
        ? textAt(l.children, p, null, grow)
        : l.kind === "text" && inside(l)
          ? l
          : null;
    if (hit) return hit;
  }
  return null;
}

/** Font size of a text layer in canvas pixels, as the number field shows it. */
export const pxOf = (l: TextLayer, pct: number) => (pct * l.frame.h) / 100;
