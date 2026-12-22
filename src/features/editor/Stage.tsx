/**
 * The editing stage: the compositor's canvas plus a 2D overlay (selection, transform box, crop box,
 * tool previews, brush cursor) and every pointer tool. Coordinates: CSS pixels relative to the stage
 * ↔ canvas pixels through `tools/view.ts`.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as RPointerEvent,
} from "react";
import type { Ctx } from "./actions";
import * as act from "./actions";
import { applyPatch, bucket, gradient, greyOf, hexOf, Stroke, type Pt } from "./tools/paint";
import {
  compView,
  cssToDoc,
  docToCss,
  dragCropRect,
  dragRect,
  fitZoom,
  zoomAt,
  stepZoom,
} from "./tools/view";
import { wheelFactor } from "../inspector/zoom";
import { rotateBy, scaleFromCorner, snapBox, bounds } from "./compositor/transform";
import { contentSize, findLayer, updateLayer, walk, type Layer, type TextLayer } from "./document";
import {
  boxHandles,
  dragTextQuad,
  hugText,
  layerQuad,
  resizeBox,
  scaleText,
  textAt,
  whenReady,
  type BoxHandle,
} from "./text/layer";
import { indexAt, openText, patchLayer, selectAround, setCaret, startText } from "./text/session";
import { drawOverflow, drawTextEdit } from "./text/overlay";
import { TextInput } from "./text/TextInput";
import {
  cachedOutline,
  combine,
  deriveCaches,
  selOutline,
  ellipseSel,
  polygonSel,
  rectSel,
  type Sel,
  type SelectMode,
} from "./selection/selection";
import { ctx2d } from "./pixels";
import { toolOf, useEd, type BrushOpts, type EdState, type PixelPatch } from "./store";
import { brushKey } from "./tools/keys";
import { platform } from "../../shortcuts/registry";
import {
  canvasOf,
  canvasSurface,
  overlap,
  selImage,
  tilesIn,
  TileSurface,
  type Rect,
} from "./tools/tiles";
import { aspectValue } from "./aspects";
import { CREAM, MAGENTA, NAVY } from "./colors";
import * as obj from "./tools/objectSelect";
import type { RetouchStroke } from "./tools/retouchStroke";
import * as rt from "./tools/retouchTools";
import { drawGridAndGuides, drawGuide, drawRulers, guideAt, RULER } from "./tools/guides";
import { gridTargets, guideTargets } from "./tools/layout";
import { dragQuad, rectQuad } from "./compositor/perspective";
import { invert, layerMatrix } from "./compositor/transform";

type Drag =
  | { kind: "pan"; from: Pt; pan: Pt }
  /** Brush size (sideways) and hardness (up and down) by dragging. */
  | { kind: "brush"; from: Pt; at: Pt; size: number; hardness: number }
  | {
      kind: "move";
      from: Pt;
      start: Map<string, { x: number; y: number }>;
      /** Linked masks that move along. */
      masks: Map<string, { x: number; y: number }>;
      box: Rect | null;
    }
  | { kind: "retouch"; stroke: RetouchStroke; key: string; toTarget: (p: Pt) => Pt }
  | { kind: "liquify"; d: rt.LiquifyDrag }
  | { kind: "quad"; k: number; start: Layer }
  | { kind: "guide"; index: number; axis: "x" | "y"; at: number }
  | { kind: "scale"; k: number; start: Layer }
  | { kind: "rotate"; from: Pt; start: Layer }
  | { kind: "crop"; handle: CropHandle; from: Pt; start: Rect }
  | {
      kind: "stroke";
      stroke: Stroke;
      key: string;
      toTarget: (p: Pt) => Pt;
      /** Selection brush and spot: the coverage painted so far, shown as a tint. */
      sel?: {
        tiles: TileSurface;
        base: Sel | null;
        data: Uint8Array;
        /** Painted since the last redraw, and in the whole stroke. */
        changed: Rect[];
        rects: Rect[];
      };
      /** Spot removal: the stroke marks the spot. */
      spot?: boolean;
    }
  | { kind: "rect"; from: Pt; to: Pt; shape: "marquee" | "ellipse" | "shape" | "object" | "text" }
  /** Selecting text that is being typed, from character `anchor`. */
  | { kind: "caret"; anchor: number }
  | { kind: "textscale"; k: number; start: TextLayer }
  | { kind: "textbox"; handle: BoxHandle; start: TextLayer }
  | { kind: "lasso"; pts: Pt[] }
  | { kind: "gradient"; from: Pt; to: Pt };

type CropHandle = "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w";
const HANDLE = 6;
const mac = platform === "macos";
/** Colour of painted selections (0xBBGGRR), the same as `hexOf(224, 86, 155)`. */
const TINT = 0x9b56e0;
/** Main-thread time per frame for building outline and tint blocks of a new selection. */
const BLOCK_MS = 6;
const IDENTITY = { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 };

/** Pointer positions since the last event, for round fast strokes (none on synthetic events). */
const coalesced = (e: RPointerEvent) => {
  const all = e.nativeEvent.getCoalescedEvents?.() ?? [];
  return all.length ? all : [e.nativeEvent];
};
const pressureOf = (e: PointerEvent) => (e.pointerType === "pen" ? e.pressure : 1);

export const paintTarget = act.paintTarget;

function modeOf(e: { shiftKey: boolean; altKey: boolean }, fallback: SelectMode): SelectMode {
  if (e.shiftKey && e.altKey) return "intersect";
  if (e.shiftKey) return "add";
  if (e.altKey) return "subtract";
  return fallback;
}

export function Stage({ c }: { c: Ctx }) {
  const store = c.store;
  const root = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const selLayer = useRef<HTMLCanvasElement>(null);
  /** Pointer position in document pixels. A ref: moving the pointer must not render anything. */
  const cursor = useRef<Pt | null>(null);
  const [dragging, setDragging] = useState<null | "pan" | "tool">(null);
  const [poly, setPoly] = useState<Pt[]>([]);
  const [guides, setGuides] = useState<{ axis: "x" | "y"; at: number }[]>([]);
  const drag = useRef<Drag | null>(null);
  /** The press started a brush resize: no context menu for it. */
  const noMenu = useRef(false);
  const frame = useRef(0);
  const phase = useRef(0);

  const doc = useEd(store, (s) => s.doc);
  const view = useEd(store, (s) => s.view);
  /** The held key's tool while there is one. */
  const tool = useEd(store, toolOf);
  const hold = useEd(store, (s) => s.hold);
  const sel = useEd(store, (s) => s.sel);
  const selShow = useEd(store, (s) => s.selShow);
  const crop = useEd(store, (s) => s.crop);
  const active = useEd(store, (s) => s.active);
  const target = useEd(store, (s) => s.target);
  const mode = useEd(store, (s) => s.mode);
  const space = useEd(store, (s) => s.space);
  const textEdit = useEd(store, (s) => s.textEdit);
  const D = { w: doc.width, h: doc.height };

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setBox({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Fit on open and when asked (fit button, crop).
  useEffect(() => {
    if (!box.w || !view.fit) return;
    store.set({ view: { zoom: fitZoom({ w: D.w, h: D.h }, box), panX: 0, panY: 0, fit: false } });
  }, [box, view.fit, D.w, D.h, store]);

  const draw = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const s = store.s;
      if (!box.w || !box.h) return;
      flushStroke();
      const dpr = window.devicePixelRatio || 1;
      const v = compView(s.view, { w: s.doc.width, h: s.doc.height }, box, dpr);
      const gl = c.comp.canvas;
      if (gl.width !== v.width) gl.width = v.width;
      if (gl.height !== v.height) gl.height = v.height;
      const before = s.compare || s.split !== null ? beforeDoc(s) : null;
      c.comp.renderScreen(s.doc, v, {
        before,
        split: s.compare ? 1 : (s.split ?? 0),
        paste: [0.11, 0.13, 0.19],
      });
      drawSelection();
      drawOverlay();
    });
  };
  const drawRef = useRef(draw);
  drawRef.current = draw;

  useEffect(() => obj.subscribeObj(() => drawRef.current()), []);

  useEffect(() => {
    const unsub = store.subscribe(() => drawRef.current());
    drawRef.current();
    return () => {
      unsub();
      cancelAnimationFrame(frame.current);
    };
  }, [store]);
  useEffect(() => drawRef.current(), [box]);
  // Cursor, polygon points, snap guides and drag previews (marquee, lasso, guide, gradient) live only
  // in the 2D overlay: redraw that alone, once per frame, never the layer composite under it.
  const overlayFrame = useRef(0);
  const drawOverlayRef = useRef(drawOverlay);
  drawOverlayRef.current = drawOverlay;
  const overlaySoon = () => {
    cancelAnimationFrame(overlayFrame.current);
    overlayFrame.current = requestAnimationFrame(() => drawOverlayRef.current());
  };
  /** Shows selection brush dabs in the next frame, without the layer composite. */
  const selectionSoon = () => {
    cancelAnimationFrame(selFrame.current);
    selFrame.current = requestAnimationFrame(() => {
      flushStroke();
      drawSelectionRef.current();
    });
  };
  useEffect(() => {
    overlaySoon();
    return () => cancelAnimationFrame(overlayFrame.current);
  }, [poly, guides, space, hold, dragging]);

  // The caret blinks, and stands still for a moment after every key.
  const blink = useRef(true);
  useEffect(() => {
    if (!textEdit) return;
    blink.current = true;
    const id = window.setInterval(() => {
      blink.current = !blink.current;
      cancelAnimationFrame(overlayFrame.current);
      overlayFrame.current = requestAnimationFrame(() => drawOverlayRef.current());
    }, 530);
    return () => window.clearInterval(id);
  }, [textEdit, doc]);
  const clicks = useRef({ n: 0, at: 0, x: 0, y: 0 });

  // Marching ants.
  useEffect(() => {
    if (!sel || selShow !== "ants") return;
    const id = window.setInterval(() => {
      // The ants stand still during a stroke: re-stroking a complex outline costs frames.
      if (store.painting) return;
      phase.current = (phase.current + 1) % 8;
      drawSelectionRef.current();
    }, 160);
    return () => window.clearInterval(id);
  }, [sel, selShow, store]);

  /** Brings the pixels painted since the last frame to the GPU (at most once per frame). */
  function flushStroke() {
    const d = drag.current;
    if (d?.kind !== "stroke" && d?.kind !== "retouch") return;
    const rects = d.stroke.flush();
    if (!rects.length) return;
    if (d.kind === "stroke" && d.sel) {
      d.sel.tiles.collect(rects, d.sel.data);
      d.sel.changed.push(...rects);
      d.sel.rects.push(...rects);
    } else c.pixels.touched(d.key, rects);
  }

  const selDrawn = useRef<unknown[]>([]);
  /** Blocks of the tint that are not built yet; later frames add them. */
  const selTodo = useRef(new Set<number>());
  const selFrame = useRef(0);
  const drawSelectionRef = useRef(drawSelection);
  drawSelectionRef.current = drawSelection;
  useEffect(() => () => cancelAnimationFrame(selFrame.current), []);

  /**
   * The selection on its own canvas under the overlay: marching ants, the tint, or the coverage a
   * selection brush stroke is painting. Redrawn only when one of these or the view changes; a stroke
   * redraws the part it touched.
   */
  function drawSelection() {
    const el = selLayer.current;
    if (!el || !box.w) return;
    const s = store.s;
    const dpr = window.devicePixelRatio || 1;
    const [W, H] = [Math.round(box.w * dpr), Math.round(box.h * dpr)];
    const d = drag.current;
    const live = d?.kind === "stroke" ? d.sel : undefined;
    const base = live ? live.base : s.sel;
    const tint = !!live || s.selShow === "tint";
    const key = [
      base,
      live,
      tint,
      s.view,
      s.doc.width,
      s.doc.height,
      W,
      H,
      tint ? 0 : phase.current,
    ];
    const same = key.every((v, i) => v === selDrawn.current[i]);
    const todo = selTodo.current;
    if (same && !live?.changed.length && !todo.size) return;
    selDrawn.current = key;
    if (!same) todo.clear();
    if (el.width !== W) el.width = W;
    if (el.height !== H) el.height = H;
    const g = el.getContext("2d");
    if (!g) return;
    const [ox, oy] = docToCss(s.view, { w: s.doc.width, h: s.doc.height }, box, 0, 0);
    const z = s.view.zoom * dpr;
    /** Device pixels of a document rectangle, on whole pixels so that blocks meet without seams. */
    const place = (r: Rect): Rect => {
      const x = Math.round(ox * dpr + r.x * z);
      const y = Math.round(oy * dpr + r.y * z);
      return {
        x,
        y,
        w: Math.round(ox * dpr + (r.x + r.w) * z) - x,
        h: Math.round(oy * dpr + (r.y + r.h) * z) - y,
      };
    };
    const shown = { x: 0, y: 0, w: W, h: H };
    const visible = tilesIn(
      { x: 0, y: 0, w: s.doc.width, h: s.doc.height },
      s.doc.width,
      s.doc.height,
    ).filter((t) => {
      const q = overlap(place(t), shown);
      return q.w > 0 && q.h > 0;
    });
    const until = performance.now() + BLOCK_MS;
    let missing = false;
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (tint) {
      g.imageSmoothingEnabled = s.view.zoom < 1;
      g.globalAlpha = 0.45;
      const changed = same ? (live?.changed ?? []) : null;
      for (const t of visible) {
        const hit = (r: Rect) => overlap(r, t).w > 0 && overlap(r, t).h > 0;
        if (changed && !todo.has(t.id) && !changed.some(hit)) continue;
        todo.delete(t.id);
        const q = place(t);
        g.clearRect(q.x, q.y, q.w, q.h);
        let img: HTMLCanvasElement | null | undefined = live?.tiles.tiles.get(t.id)?.c;
        if (!img && base) {
          img = tintBlock(base, t, !live, performance.now() < until);
          if (img === undefined) todo.add(t.id);
        }
        if (img) g.drawImage(img, q.x, q.y, q.w, q.h);
      }
      if (!changed) clearOutside(g, place({ x: 0, y: 0, w: s.doc.width, h: s.doc.height }), shown);
      if (live) live.changed = [];
      g.globalAlpha = 1;
      missing = todo.size > 0;
    } else {
      todo.clear();
      g.clearRect(0, 0, W, H);
      if (base) {
        g.save();
        g.setTransform(z, 0, 0, z, ox * dpr, oy * dpr);
        const px = dpr / z;
        g.lineWidth = px;
        const paths: Path2D[] = [];
        for (const t of visible) {
          const seg =
            cachedOutline(base, t.id) ??
            (performance.now() < until ? selOutline(base, t.id) : undefined);
          if (!seg) missing = true;
          else if (seg.length) paths.push(pathOf(seg));
        }
        g.strokeStyle = "white";
        for (const p of paths) g.stroke(p);
        g.strokeStyle = "black";
        g.setLineDash([4 * px, 4 * px]);
        g.lineDashOffset = -phase.current * px;
        for (const p of paths) g.stroke(p);
        g.restore();
      }
    }
    if (missing) {
      if (!tint) selDrawn.current = [];
      cancelAnimationFrame(selFrame.current);
      selFrame.current = requestAnimationFrame(() => drawSelectionRef.current());
    }
  }

  function beforeDoc(s: EdState) {
    const bg = s.opened.layers.find((l) => l.id === "background") ?? s.opened.layers[0];
    return bg ? { ...s.opened, layers: [{ ...bg, id: "before" }] } : null;
  }

  function drawOverlay() {
    const el = overlay.current;
    if (!el || !box.w) return;
    const s = store.s;
    const dpr = window.devicePixelRatio || 1;
    if (el.width !== Math.round(box.w * dpr)) el.width = Math.round(box.w * dpr);
    if (el.height !== Math.round(box.h * dpr)) el.height = Math.round(box.h * dpr);
    const g = el.getContext("2d");
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, box.w, box.h);
    const Dd = { w: s.doc.width, h: s.doc.height };
    const toCss = (x: number, y: number) => docToCss(s.view, Dd, box, x, y);
    const d = drag.current;
    const at0 = cursor.current;

    if (s.tool === "object") drawObject(g, toCss);
    drawGridAndGuides(g, s, box, toCss);
    if (d?.kind === "guide") drawGuide(g, d.axis, d.at, box, toCss, true);

    const l = findLayer(s.doc.layers, s.active);
    // Transform box of the active layer.
    if (s.tool === "move" && l && l.kind !== "adjustment" && s.mode === "full") {
      const pts = layerCorners(l).map(([x, y]) => toCss(x, y));
      g.strokeStyle = "rgba(245, 239, 224, 0.9)";
      g.lineWidth = 1;
      g.beginPath();
      pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.closePath();
      g.stroke();
      if (l.kind !== "group") {
        for (const [x, y] of pts) handle(g, x, y);
        for (const [x, y] of sideHandles(l)) handle(g, ...toCss(x, y));
        const [rx, ry] = rotateHandle(pts);
        g.beginPath();
        g.arc(rx, ry, HANDLE - 1, 0, Math.PI * 2);
        g.fillStyle = CREAM;
        g.fill();
        g.stroke();
      }
    }
    if (l?.kind === "text" && (s.tool === "move" || s.tool === "text")) {
      if (s.textEdit?.id === l.id) {
        drawTextEdit(g, l, s.textEdit, toCss, blink.current);
        if (!l.text.point) for (const k of boxHandles(l)) handle(g, ...toCss(...k.at));
      }
      drawOverflow(g, l, toCss);
    }
    // Snap guides.
    g.lineWidth = 1;
    g.strokeStyle = MAGENTA;
    for (const gd of guides) {
      g.beginPath();
      if (gd.axis === "x") {
        const [x] = toCss(gd.at, 0);
        g.moveTo(x, 0);
        g.lineTo(x, box.h);
      } else {
        const [, y] = toCss(0, gd.at);
        g.moveTo(0, y);
        g.lineTo(box.w, y);
      }
      g.stroke();
    }
    // Crop box.
    if (s.tool === "crop" && s.crop) {
      const r = s.crop;
      const [x0, y0] = toCss(r.x, r.y);
      const [x1, y1] = toCss(r.x + r.w, r.y + r.h);
      g.fillStyle = "rgba(0, 0, 0, 0.5)";
      g.beginPath();
      g.rect(0, 0, box.w, box.h);
      g.rect(x0, y0, x1 - x0, y1 - y0);
      g.fill("evenodd");
      g.strokeStyle = CREAM;
      g.strokeRect(x0, y0, x1 - x0, y1 - y0);
      g.globalAlpha = 0.35;
      for (const k of [1, 2]) {
        g.beginPath();
        g.moveTo(x0 + ((x1 - x0) * k) / 3, y0);
        g.lineTo(x0 + ((x1 - x0) * k) / 3, y1);
        g.moveTo(x0, y0 + ((y1 - y0) * k) / 3);
        g.lineTo(x1, y0 + ((y1 - y0) * k) / 3);
        g.stroke();
      }
      g.globalAlpha = 1;
      for (const [x, y] of cropHandles(x0, y0, x1, y1)) handle(g, x, y);
    }
    // Tool previews.
    g.setLineDash([4, 4]);
    g.strokeStyle = CREAM;
    if (d?.kind === "rect") {
      const r = dragRect(d.from, d.to, false, false);
      const [x0, y0] = toCss(r.x, r.y);
      const w = r.w * s.view.zoom;
      const h = r.h * s.view.zoom;
      g.beginPath();
      if (d.shape === "ellipse" || (d.shape === "shape" && s.shape === "ellipse"))
        g.ellipse(x0 + w / 2, y0 + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      else if (d.shape === "shape" && s.shape === "line") {
        const [ax, ay] = toCss(...d.from);
        const [bx, by] = toCss(...d.to);
        g.moveTo(ax, ay);
        g.lineTo(bx, by);
      } else g.rect(x0, y0, w, h);
      g.stroke();
    }
    if (d?.kind === "lasso" || poly.length) {
      const pts =
        d?.kind === "lasso" ? d.pts : [...poly, ...(cursor.current ? [cursor.current] : [])];
      g.beginPath();
      pts.forEach(([x, y], i) => {
        const [cx, cy] = toCss(x, y);
        if (i) g.lineTo(cx, cy);
        else g.moveTo(cx, cy);
      });
      g.stroke();
    }
    if (d?.kind === "gradient") {
      const [ax, ay] = toCss(...d.from);
      const [bx, by] = toCss(...d.to);
      g.beginPath();
      g.moveTo(ax, ay);
      g.lineTo(bx, by);
      g.stroke();
    }
    g.setLineDash([]);
    if ((s.tool === "clone" || s.tool === "heal") && s.clone.src) {
      const off = s.clone.offset;
      const at: Pt =
        d?.kind === "retouch" && at0 && off ? [at0[0] + off[0], at0[1] + off[1]] : s.clone.src;
      const [sx, sy] = toCss(...at);
      g.strokeStyle = CREAM;
      g.beginPath();
      g.moveTo(sx - 7, sy);
      g.lineTo(sx + 7, sy);
      g.moveTo(sx, sy - 7);
      g.lineTo(sx, sy + 7);
      g.stroke();
    }
    if (
      at0 &&
      rt.BRUSH_CURSOR.has(d ? s.tool : toolOf(s)) &&
      !(s.space && !d) &&
      d?.kind !== "pan"
    ) {
      const size = rt.brushSize(s) * s.view.zoom;
      const [cx, cy] = toCss(...at0);
      g.strokeStyle = "rgba(0,0,0,0.6)";
      g.beginPath();
      g.arc(cx, cy, Math.max(1, size / 2), 0, Math.PI * 2);
      g.stroke();
      g.strokeStyle = "rgba(255,255,255,0.9)";
      g.beginPath();
      g.arc(cx, cy, Math.max(1, size / 2 - 1), 0, Math.PI * 2);
      g.stroke();
    }
    if (s.rulers) drawRulers(g, s, box, toCss, (x, y) => cssToDoc(s.view, Dd, box, x, y), at0);
  }

  const hoverCache = useRef<{ plane: obj.ObjState["hover"]; c: HTMLCanvasElement } | null>(null);
  /** Object select: the hover preview as a tint, the session's points and box. */
  function drawObject(
    g: CanvasRenderingContext2D,
    toCss: (x: number, y: number) => [number, number],
  ) {
    const o = obj.objState();
    const s = store.s;
    if (o.hover && !drag.current) {
      if (hoverCache.current?.plane !== o.hover) {
        const { w, h, data } = o.hover;
        const cv = document.createElement("canvas");
        cv.width = w;
        cv.height = h;
        const img = new ImageData(w, h);
        for (let i = 0; i < data.length; i++) {
          img.data[i * 4] = 120;
          img.data[i * 4 + 1] = 200;
          img.data[i * 4 + 2] = 255;
          img.data[i * 4 + 3] = data[i] ?? 0;
        }
        ctx2d(cv).putImageData(img, 0, 0);
        hoverCache.current = { plane: o.hover, c: cv };
      }
      const [x0, y0] = toCss(0, 0);
      g.save();
      g.globalAlpha = 0.4;
      g.drawImage(
        hoverCache.current.c,
        x0,
        y0,
        s.doc.width * s.view.zoom,
        s.doc.height * s.view.zoom,
      );
      g.restore();
    }
    const se = o.session;
    if (!se) return;
    if (se.box) {
      const [ax, ay] = toCss(se.box[0], se.box[1]);
      const [bx, by] = toCss(se.box[2], se.box[3]);
      g.setLineDash([4, 4]);
      g.strokeStyle = CREAM;
      g.strokeRect(ax, ay, bx - ax, by - ay);
      g.setLineDash([]);
    }
    for (const [x, y, label] of se.points) {
      const [cx, cy] = toCss(x, y);
      g.beginPath();
      g.arc(cx, cy, 5, 0, Math.PI * 2);
      g.fillStyle = label ? CREAM : MAGENTA;
      g.fill();
      g.strokeStyle = NAVY;
      g.lineWidth = 1.5;
      g.stroke();
      g.beginPath();
      g.moveTo(cx - 3, cy);
      g.lineTo(cx + 3, cy);
      if (label) {
        g.moveTo(cx, cy - 3);
        g.lineTo(cx, cy + 3);
      }
      g.stroke();
      g.lineWidth = 1;
    }
  }

  function handle(g: CanvasRenderingContext2D, x: number, y: number) {
    g.fillStyle = CREAM;
    g.strokeStyle = NAVY;
    g.fillRect(x - HANDLE / 2, y - HANDLE / 2, HANDLE, HANDLE);
    g.strokeRect(x - HANDLE / 2, y - HANDLE / 2, HANDLE, HANDLE);
  }

  function layerCorners(l: Layer): Pt[] {
    if (l.kind === "group") {
      const pts: Pt[] = [];
      walk(l.children, (ch) => {
        if (ch.kind !== "group" && ch.kind !== "adjustment") pts.push(...layerCorners(ch));
      });
      if (!pts.length) return [];
      const b = bounds(pts);
      return [
        [b.x, b.y],
        [b.x + b.w, b.y],
        [b.x + b.w, b.y + b.h],
        [b.x, b.y + b.h],
      ];
    }
    if (l.kind === "adjustment") return [];
    return layerQuad(l);
  }

  /** Edge handles of a text box (they change its width and height). */
  function sideHandles(l: Layer): Pt[] {
    if (l.kind !== "text" || l.text.box_w_pct === undefined || store.s.transformMode !== "scale")
      return [];
    return boxHandles(l)
      .slice(4)
      .map((h) => h.at);
  }

  function rotateHandle(pts: Pt[]): Pt {
    const [a, b] = [pts[0] as Pt, pts[1] as Pt];
    const mx = (a[0] + b[0]) / 2;
    const my = (a[1] + b[1]) / 2;
    const c0 = pts.reduce((s, p) => [s[0] + p[0] / 4, s[1] + p[1] / 4], [0, 0] as Pt);
    const dx = mx - c0[0];
    const dy = my - c0[1];
    const len = Math.hypot(dx, dy) || 1;
    return [mx + (dx / len) * 22, my + (dy / len) * 22];
  }

  function cropHandles(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): [number, number, CropHandle][] {
    const mx = (x0 + x1) / 2;
    const my = (y0 + y1) / 2;
    return [
      [x0, y0, "nw"],
      [x1, y0, "ne"],
      [x0, y1, "sw"],
      [x1, y1, "se"],
      [mx, y0, "n"],
      [mx, y1, "s"],
      [x0, my, "w"],
      [x1, my, "e"],
    ];
  }

  const local = (e: { clientX: number; clientY: number }): Pt => {
    const r = root.current?.getBoundingClientRect();
    return [e.clientX - (r?.left ?? 0), e.clientY - (r?.top ?? 0)];
  };
  const toDoc = (p: Pt): Pt =>
    cssToDoc(store.s.view, { w: store.s.doc.width, h: store.s.doc.height }, box, p[0], p[1]);

  function commitSelShape(shape: Sel, e: { shiftKey: boolean; altKey: boolean }) {
    const s = store.s;
    store.commitSel(combine(s.sel, shape, modeOf(e, s.selectMode)), "select");
  }

  function onDown(e: RPointerEvent<HTMLDivElement>) {
    const resize = brushKey(store.s.tool) && e.altKey && (mac ? e.ctrlKey : e.button === 2);
    noMenu.current = !!resize;
    // Ctrl + click on macOS is the right click.
    if (!resize && ((mac && e.ctrlKey) || (e.button !== 0 && e.button !== 1))) return;
    down(e, !!resize);
    const d = drag.current;
    store.painting = d?.kind === "stroke" || d?.kind === "retouch" || d?.kind === "liquify";
    setDragging(d && (d.kind === "pan" ? "pan" : "tool"));
  }

  function down(e: RPointerEvent<HTMLDivElement>, resize: boolean) {
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointers cannot be captured; dragging still works.
    }
    const s = { ...store.s, tool: toolOf(store.s) };
    const css = local(e);
    const p = toDoc(css);
    const key = brushKey(store.s.tool);
    if (resize && key) {
      const b = store.s[key];
      const hardness = "hardness" in b ? b.hardness : 0;
      drag.current = { kind: "brush", from: css, at: p, size: b.size, hardness };
      cursor.current = p;
      return;
    }
    if ((s.space && s.tool !== "zoom") || s.tool === "hand" || e.button === 1) {
      drag.current = { kind: "pan", from: css, pan: [s.view.panX, s.view.panY] };
      return;
    }
    if (s.rulers && s.mode === "full" && (css[0] < RULER || css[1] < RULER)) {
      const axis = css[1] < RULER ? "y" : "x";
      drag.current = { kind: "guide", index: -1, axis, at: axis === "x" ? p[0] : p[1] };
      return;
    }
    const toCss = (x: number, y: number) => docToCss(s.view, D, box, x, y);
    const gi = s.tool === "move" && !s.hold ? guideAt(s, css, toCss) : -1;
    const hitGuide = gi >= 0 ? s.doc.guides?.[gi] : undefined;
    if (hitGuide) {
      drag.current = { kind: "guide", index: gi, axis: hitGuide.axis, at: hitGuide.at };
      return;
    }
    /** Paints coverage (selection brush, spot) on tiles seeded with `base`. */
    const coverStroke = (
      opts: BrushOpts,
      how: "paint" | "erase",
      base: Sel | null,
      spot = false,
    ) => {
      const tiles = new TileSurface(
        s.doc.width,
        s.doc.height,
        base ? (r) => selImage(base, r, TINT) : undefined,
      );
      const stroke = new Stroke(tiles, opts, how, hexOf(224, 86, 155), null, IDENTITY, 1);
      const data = base ? base.data.slice() : new Uint8Array(tiles.width * tiles.height);
      const sel = { tiles, base, data, changed: [], rects: [] };
      drag.current = { kind: "stroke", stroke, key: "", toTarget: (q) => q, sel, spot };
      stroke.to(p, pressureOf(e.nativeEvent));
      drawRef.current();
    };
    const l = findLayer(s.doc.layers, s.active);
    switch (s.tool) {
      case "zoom": {
        const next = stepZoom(s.view.zoom, e.altKey || s.hold === "zoomOut" ? -1 : 1);
        store.set({ view: zoomAt(s.view, box, next, css) });
        return;
      }
      case "move": {
        if (!l || l.locked || l.kind === "adjustment") return;
        const pts = layerCorners(l).map(([x, y]) => docToCss(s.view, D, box, x, y));
        if (l.kind !== "group" && pts.length && !s.hold) {
          const [rx, ry] = rotateHandle(pts);
          if (Math.hypot(css[0] - rx, css[1] - ry) <= HANDLE + 3) {
            drag.current = { kind: "rotate", from: p, start: l.kind === "text" ? hugText(l) : l };
            return;
          }
          const k = pts.findIndex(
            ([x, y]) => Math.abs(css[0] - x) <= HANDLE && Math.abs(css[1] - y) <= HANDLE,
          );
          if (k >= 0) {
            drag.current =
              s.transformMode !== "scale"
                ? { kind: "quad", k, start: l.kind === "text" ? hugText(l) : l }
                : l.kind === "text"
                  ? { kind: "textscale", k, start: l }
                  : { kind: "scale", k, start: l };
            return;
          }
          const side = sideHandles(l).findIndex(([x, y]) => near(css, toCss(x, y)));
          if (side >= 0 && l.kind === "text") {
            const handle = boxHandles(l)[side + 4]?.id ?? "e";
            drag.current = { kind: "textbox", handle, start: l };
            return;
          }
        }
        const start = new Map<string, { x: number; y: number }>();
        const masks = new Map<string, { x: number; y: number }>();
        const add = (x: Layer) => {
          start.set(x.id, { x: x.transform.x, y: x.transform.y });
          if (x.mask?.linked) masks.set(x.id, { x: x.mask.x, y: x.mask.y });
        };
        if (l.kind === "group") {
          if (l.mask?.linked) masks.set(l.id, { x: l.mask.x, y: l.mask.y });
          walk(l.children, add);
        } else add(l);
        const pts0 = layerCorners(l);
        drag.current = {
          kind: "move",
          from: p,
          start,
          masks,
          box: pts0.length ? bounds(pts0) : null,
        };
        return;
      }
      case "crop": {
        const r = s.crop ?? { x: 0, y: 0, w: s.doc.width, h: s.doc.height };
        const [x0, y0] = docToCss(s.view, D, box, r.x, r.y);
        const [x1, y1] = docToCss(s.view, D, box, r.x + r.w, r.y + r.h);
        const hit = cropHandles(x0, y0, x1, y1).find(
          ([x, y]) => Math.abs(css[0] - x) <= HANDLE + 2 && Math.abs(css[1] - y) <= HANDLE + 2,
        );
        const inside = css[0] > x0 && css[0] < x1 && css[1] > y0 && css[1] < y1;
        if (!s.crop) store.set({ crop: r });
        drag.current = {
          kind: "crop",
          handle: hit?.[2] ?? (inside ? "move" : "se"),
          from: p,
          start: hit || inside ? r : { x: p[0], y: p[1], w: 1, h: 1 },
        };
        return;
      }
      case "brush":
      case "eraser":
      case "selbrush": {
        const pressure = pressureOf(e.nativeEvent);
        if (s.tool === "selbrush") {
          coverStroke(s.selbrush, e.altKey ? "erase" : "paint", s.sel);
          return;
        }
        const tg = paintTarget(c, s);
        if (!tg) return;
        const canvas = c.pixels.canvas(tg.key) as HTMLCanvasElement;
        const { toTarget, scale } = act.targetMaps(c, tg.layer, s.target);
        const onMask = tg.key.endsWith(":mask");
        const erase = s.tool === "eraser";
        const color = onMask ? grey(erase ? s.bg : s.fg) : s.fg;
        const stroke = new Stroke(
          canvasSurface(canvas),
          s[s.tool],
          erase && !onMask ? "erase" : "paint",
          color,
          s.sel,
          toTarget,
          scale,
        );
        const map = (q: Pt): Pt => [
          toTarget.a * q[0] + toTarget.b * q[1] + toTarget.c,
          toTarget.d * q[0] + toTarget.e * q[1] + toTarget.f,
        ];
        drag.current = { kind: "stroke", stroke, key: tg.key, toTarget: map };
        stroke.to(map(p), pressure);
        drawRef.current();
        return;
      }
      case "clone":
      case "heal":
      case "dodge":
      case "burn":
      case "sponge":
      case "blur":
      case "sharpen":
      case "smudge": {
        const r = rt.startRetouch(c, s, p, e.altKey);
        if (r) {
          drag.current = { kind: "retouch", stroke: r.stroke, key: r.key, toTarget: r.map };
          r.stroke.to(r.map(p), pressureOf(e.nativeEvent));
        }
        drawRef.current();
        return;
      }
      case "spot":
      case "remove":
        coverStroke(s.spot, "paint", null, true);
        return;
      case "liquify": {
        const d = rt.startLiquify(c, s, p);
        if (d) drag.current = { kind: "liquify", d };
        drawRef.current();
        return;
      }
      case "marquee":
      case "ellipse":
      case "shape":
      case "object":
        {
          const q = snapPoint(p);
          setGuides([]);
          drag.current = { kind: "rect", from: q, to: q, shape: s.tool };
        }
        if (s.tool === "object") void obj.hover(c, null);
        return;
      case "lasso":
        drag.current = { kind: "lasso", pts: [p] };
        return;
      case "polygon": {
        const first = poly[0];
        if (first && poly.length > 2) {
          const [fx, fy] = docToCss(s.view, D, box, first[0], first[1]);
          if (Math.hypot(css[0] - fx, css[1] - fy) < 8) {
            commitSelShape(polygonSel(s.doc.width, s.doc.height, poly), e);
            setPoly([]);
            return;
          }
        }
        setPoly([...poly, p]);
        return;
      }
      case "wand": {
        commitSelShape(act.wandAt(c, p[0], p[1]), e);
        return;
      }
      case "fill": {
        const tg = paintTarget(c, s);
        if (!tg) return;
        const canvas = c.pixels.canvas(tg.key) as HTMLCanvasElement;
        const { toTarget } = act.targetMaps(c, tg.layer, s.target);
        const q: Pt = [
          toTarget.a * p[0] + toTarget.b * p[1] + toTarget.c,
          toTarget.d * p[0] + toTarget.e * p[1] + toTarget.f,
        ];
        const onMask = tg.key.endsWith(":mask");
        const patch = bucket(
          tg.key,
          canvas,
          q,
          onMask ? grey(s.fg) : s.fg,
          s.fill.tolerance,
          s.fill.contiguous,
          s.sel,
          toTarget,
        );
        if (patch) finishPixels("fill", [patch], [patchRect(patch)]);
        return;
      }
      case "gradient":
        drag.current = { kind: "gradient", from: p, to: p };
        return;
      case "eyedropper": {
        const [r, g, b] = c.comp.sample(s.doc, p[0], p[1]);
        store.set(e.altKey && !s.hold ? { bg: hexOf(r, g, b) } : { fg: hexOf(r, g, b) });
        drawRef.current();
        return;
      }
      case "text":
        textDown(e, css, p);
        return;
    }
  }

  const near = (a: Pt, b: Pt) => Math.abs(a[0] - b[0]) <= HANDLE && Math.abs(a[1] - b[1]) <= HANDLE;

  /** Text tool: into the text being typed, into another one, out of it, or a new one. */
  function textDown(e: RPointerEvent, css: Pt, p: Pt) {
    const s = store.s;
    const last = clicks.current;
    const again =
      e.timeStamp - last.at < 450 && Math.abs(css[0] - last.x) < 4 && Math.abs(css[1] - last.y) < 4;
    clicks.current = { n: again ? last.n + 1 : 1, at: e.timeStamp, x: css[0], y: css[1] };
    const cur = findLayer(s.doc.layers, s.textEdit?.id ?? null);
    if (s.textEdit && cur?.kind === "text") {
      const grip = cur.text.point
        ? undefined
        : boxHandles(cur).find((h) => near(css, docToCss(s.view, D, box, ...h.at)));
      if (grip) {
        drag.current = { kind: "textbox", handle: grip.id, start: cur };
        return;
      }
      if (!textAt([{ ...cur, visible: true }], p, null, 8 / s.view.zoom)) {
        store.text?.end();
        return;
      }
      const i = indexAt(cur, p);
      const { start, end, back } = s.textEdit;
      const anchor = e.shiftKey ? (back ? end : start) : i;
      drag.current = { kind: "caret", anchor };
      if (clicks.current.n > 1 && !e.shiftKey) {
        drag.current = null;
        selectAround(c, i, clicks.current.n > 2);
      } else setCaret(c, Math.min(i, anchor), Math.max(i, anchor), i < anchor);
      return;
    }
    const hit = textAt(s.doc.layers, p, s.active, 3 / s.view.zoom);
    if (hit) {
      openText(c, hit.id, p);
      whenReady(hit.text, () => {
        if (drag.current === null) return;
        const i = store.s.textEdit?.start ?? 0;
        drag.current = { kind: "caret", anchor: i };
      });
      drag.current = { kind: "caret", anchor: store.s.textEdit?.start ?? 0 };
      return;
    }
    if (p[0] < 0 || p[1] < 0 || p[0] > s.doc.width || p[1] > s.doc.height) return;
    drag.current = { kind: "rect", from: p, to: p, shape: "text" };
  }

  const grey = (hex: string) => {
    const v = greyOf(hex);
    return hexOf(v, v, v);
  };

  /** Records a pixel edit; `shown` are the rectangles the compositor does not have yet. */
  function finishPixels(label: string, patches: PixelPatch[], shown: Rect[]) {
    const key = patches[0]?.key;
    if (!key) return;
    c.pixels.touched(key, shown);
    const l = store.activeLayer();
    if (key.endsWith(":mask") && l?.mask)
      c.pixels.settle(key, patches.map(patchRect), l.mask.feather);
    store.commitPixels(label, patches);
  }

  /** Canvas, guides, grid lines near `box` and the other visible layers' boxes. */
  function snapTargets(box: Rect, skip: { has: (id: string) => boolean }) {
    const s = store.s;
    const targets = [
      { x: 0, y: 0, w: s.doc.width, h: s.doc.height },
      ...(s.guidesShown ? guideTargets(s.doc.guides) : []),
      ...(s.grid.show ? gridTargets(box, s.grid.size) : []),
    ];
    walk(s.doc.layers, (x) => {
      if (
        !skip.has(x.id) &&
        x.id !== s.active &&
        x.kind !== "group" &&
        x.kind !== "adjustment" &&
        x.visible
      )
        targets.push(bounds(layerCorners(x)));
    });
    return targets;
  }

  /** A dragged point (crop edge, marquee corner, transform handle) pulled onto nearby targets. */
  function snapPoint(p: Pt, skip: { has: (id: string) => boolean } = new Set<string>()): Pt {
    const s = store.s;
    if (!s.snap) return p;
    const box = { x: p[0], y: p[1], w: 0, h: 0 };
    const snap = snapBox(box, snapTargets(box, skip), 6 / s.view.zoom);
    setGuides(snap.guides);
    return [p[0] + snap.dx, p[1] + snap.dy];
  }

  function onMove(e: RPointerEvent<HTMLDivElement>) {
    const css = local(e);
    const raw = toDoc(css);
    const dg = drag.current;
    // The active layer is skipped as a target anyway (snapTargets), so handles snap to the others.
    const p =
      dg && ["crop", "rect", "scale", "quad", "textscale", "textbox"].includes(dg.kind)
        ? snapPoint(raw)
        : raw;
    const s = store.s;
    if (rt.BRUSH_CURSOR.has(s.tool) || s.tool === "polygon" || s.rulers) {
      cursor.current = p;
      overlaySoon();
    }
    const d = drag.current;
    if (d?.kind === "brush") cursor.current = d.at;
    if (!d && s.tool === "object") void obj.hover(c, p);
    if (!d) return;
    switch (d.kind) {
      case "brush": {
        const key = brushKey(s.tool);
        if (!key) return;
        const size = d.size + ((css[0] - d.from[0]) * 2) / s.view.zoom;
        const hardness = d.hardness - (css[1] - d.from[1]) / 2;
        const next = {
          size: Math.round(Math.max(1, Math.min(1000, size))),
          ...("hardness" in s[key]
            ? { hardness: Math.round(Math.max(0, Math.min(100, hardness))) }
            : {}),
        };
        store.set({ [key]: { ...s[key], ...next } });
        return;
      }
      case "pan":
        store.set({
          view: {
            ...s.view,
            panX: d.pan[0] + css[0] - d.from[0],
            panY: d.pan[1] + css[1] - d.from[1],
            fit: false,
          },
        });
        return;
      case "move": {
        let dx = p[0] - d.from[0];
        let dy = p[1] - d.from[1];
        if (e.shiftKey && Math.abs(dx) > Math.abs(dy)) dy = 0;
        else if (e.shiftKey) dx = 0;
        if (d.box && s.snap) {
          const moved = { ...d.box, x: d.box.x + dx, y: d.box.y + dy };
          const snap = snapBox(moved, snapTargets(moved, d.start), 6 / s.view.zoom);
          dx += snap.dx;
          dy += snap.dy;
          setGuides(snap.guides);
        }
        let doc = s.doc;
        for (const [id, st] of d.start)
          doc = updateLayer(doc, id, (x) => ({
            ...x,
            transform: { ...x.transform, x: st.x + dx, y: st.y + dy },
          }));
        for (const [id, m] of d.masks)
          doc = updateLayer(doc, id, (x) =>
            x.mask
              ? { ...x, mask: { ...x.mask, x: Math.round(m.x + dx), y: Math.round(m.y + dy) } }
              : x,
          );
        store.commit(doc, "move", "move");
        return;
      }
      case "scale": {
        const l = d.start;
        const { w, h } = contentSize(l, s.doc);
        const next = scaleFromCorner(l.transform, w, h, d.k, p, e.shiftKey);
        store.commit(
          updateLayer(s.doc, l.id, (x) => ({ ...x, transform: next })),
          "transform",
          "transform",
        );
        return;
      }
      case "textscale":
        patchLayer(c, () => scaleText(d.start, d.k, p, e.shiftKey), "scale");
        return;
      case "textbox":
        patchLayer(c, () => resizeBox(d.start, d.handle, p), "box");
        return;
      case "caret": {
        const l = findLayer(s.doc.layers, s.textEdit?.id ?? null);
        if (l?.kind !== "text") return;
        const i = indexAt(l, p);
        setCaret(c, Math.min(i, d.anchor), Math.max(i, d.anchor), i < d.anchor);
        return;
      }
      case "quad": {
        const l = d.start;
        if (l.kind === "text") {
          const mode = s.transformMode === "perspective" ? "perspective" : "distort";
          const quad = dragTextQuad(l, d.k, p, mode);
          if (quad)
            store.commit(
              updateLayer(s.doc, l.id, () => ({ ...l, transform: { ...l.transform, quad } })),
              "transform",
              "transform",
            );
          return;
        }
        const { w, h } = contentSize(l, s.doc);
        const m = invert(layerMatrix(l.transform, w, h));
        const local: Pt = [m.a * p[0] + m.b * p[1] + m.c, m.d * p[0] + m.e * p[1] + m.f];
        const quad = dragQuad(
          l.transform.quad ?? rectQuad(w, h),
          d.k,
          local,
          s.transformMode === "perspective" ? "perspective" : "distort",
        );
        if (quad)
          store.commit(
            updateLayer(s.doc, l.id, (x) => ({ ...x, transform: { ...x.transform, quad } })),
            "transform",
            "transform",
          );
        return;
      }
      case "retouch": {
        for (const x of coalesced(e)) d.stroke.to(d.toTarget(toDoc(local(x))), pressureOf(x));
        drawRef.current();
        return;
      }
      case "liquify":
        rt.liquifyTo(c, s, d.d, p);
        drawRef.current();
        return;
      case "guide":
        d.at = d.axis === "x" ? p[0] : p[1];
        overlaySoon();
        return;
      case "rotate": {
        const next = rotateBy(d.start.transform, d.from, p, e.shiftKey);
        store.commit(
          updateLayer(s.doc, d.start.id, () => ({ ...d.start, transform: next })),
          "transform",
          "transform",
        );
        return;
      }
      case "crop": {
        const ratio = aspectValue(s.cropAspect, s.doc.width, s.doc.height);
        const r = dragCropRect(d.start, d.handle, p[0] - d.from[0], p[1] - d.from[1], ratio);
        store.set({ crop: r });
        return;
      }
      case "stroke": {
        for (const x of coalesced(e)) d.stroke.to(d.toTarget(toDoc(local(x))), pressureOf(x));
        if (d.sel) selectionSoon();
        else drawRef.current();
        return;
      }
      case "rect":
        d.to = p;
        overlaySoon();
        return;
      case "lasso":
        d.pts.push(p);
        overlaySoon();
        return;
      case "gradient":
        d.to = e.shiftKey ? snap45(d.from, p) : p;
        overlaySoon();
        return;
    }
  }

  function onUp(e: RPointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (d?.kind === "stroke") flushStroke();
    drag.current = null;
    store.painting = false;
    setDragging(null);
    setGuides([]);
    if (!d) return;
    const s = store.s;
    const { width: W, height: H } = s.doc;
    switch (d.kind) {
      case "move":
      case "scale":
      case "rotate":
      case "quad":
      case "textscale":
      case "textbox":
        if (!s.textEdit) store.seal();
        return;
      case "retouch": {
        const { patches, rects } = d.stroke.finish(d.key);
        finishPixels(s.tool, patches, rects);
        return;
      }
      case "liquify":
        rt.endLiquify(c, d.d);
        return;
      case "guide": {
        const css = local(e);
        const off =
          css[0] < (s.rulers ? RULER : 0) ||
          css[1] < (s.rulers ? RULER : 0) ||
          d.at < 0 ||
          d.at > (d.axis === "x" ? W : H);
        const list = [...(s.doc.guides ?? [])];
        if (d.index >= 0) list.splice(d.index, 1);
        if (!off) list.push({ axis: d.axis, at: Math.round(d.at) });
        if (d.index < 0 && off) return;
        store.commit({ ...s.doc, guides: list }, off ? "guideRemove" : "guide");
        return;
      }
      case "stroke": {
        if (d.sel) {
          const next = { w: W, h: H, data: d.sel.data };
          deriveCaches(d.sel.base, next, d.sel.rects);
          drawRef.current();
          if (d.spot && s.tool === "remove") rt.brushRemove(c, next);
          else if (d.spot) void rt.spotRemove(c, next);
          else store.commitSel(next, "selbrush");
          return;
        }
        finishPixels(s.tool, d.stroke.finish(d.key), []);
        return;
      }
      case "rect": {
        if (d.shape === "object") {
          const r = dragRect(d.from, d.to, false, false);
          // A small drag is a click (pointers jitter a few pixels).
          if (r.w * s.view.zoom < 5 && r.h * s.view.zoom < 5) void obj.click(c, d.from, e.altKey);
          else void obj.box(c, r);
          return;
        }
        if (d.shape === "text") {
          const r = dragRect(d.from, d.to, false, false);
          const drawn = Math.max(r.w, r.h) * s.view.zoom >= 6;
          startText(c, d.from, drawn ? r : undefined);
          return;
        }
        const r = dragRect(d.from, d.to, e.shiftKey && d.shape !== "marquee", false);
        if (d.shape === "shape") {
          if (r.w < 2 && r.h < 2) return;
          if (s.shape === "line")
            act.addShape(
              c,
              { x: d.from[0], y: d.from[1], w: d.to[0] - d.from[0], h: d.to[1] - d.from[1] },
              "line",
            );
          else act.addShape(c, r, s.shape);
          return;
        }
        if (r.w < 1 || r.h < 1) {
          if (modeOf(e, s.selectMode) === "replace") act.deselect(c);
          return;
        }
        commitSelShape(d.shape === "ellipse" ? ellipseSel(W, H, r) : rectSel(W, H, r), e);
        return;
      }
      case "lasso":
        if (d.pts.length > 2) commitSelShape(polygonSel(W, H, d.pts), e);
        return;
      case "gradient": {
        if (Math.hypot(d.to[0] - d.from[0], d.to[1] - d.from[1]) < 1) return;
        const tg = paintTarget(c, s);
        if (!tg) return;
        const canvas = c.pixels.canvas(tg.key) as HTMLCanvasElement;
        const { toTarget } = act.targetMaps(c, tg.layer, s.target);
        const map = (q: Pt): Pt => [
          toTarget.a * q[0] + toTarget.b * q[1] + toTarget.c,
          toTarget.d * q[0] + toTarget.e * q[1] + toTarget.f,
        ];
        const onMask = tg.key.endsWith(":mask");
        const patch = gradient(
          tg.key,
          canvas,
          map(d.from),
          map(d.to),
          onMask ? grey(s.fg) : s.fg,
          s.gradient.toTransparent && !onMask ? null : onMask ? grey(s.bg) : s.bg,
          s.gradient.kind,
          s.sel,
          toTarget,
        );
        finishPixels("gradient", [patch], [patchRect(patch)]);
        return;
      }
      default:
        return;
    }
  }

  function onDouble(e: { shiftKey: boolean; altKey: boolean; clientX?: number; clientY?: number }) {
    if (store.s.tool === "move" && store.s.mode === "full" && e.clientX !== undefined) {
      const p = toDoc(local({ clientX: e.clientX, clientY: e.clientY ?? 0 }));
      const hit = textAt(store.s.doc.layers, p, store.s.active, 3 / store.s.view.zoom);
      if (hit) openText(c, hit.id, p);
    }
    if (store.s.tool === "polygon" && poly.length > 2) {
      commitSelShape(polygonSel(store.s.doc.width, store.s.doc.height, poly), e);
      setPoly([]);
    }
  }

  // Polygon lasso keys; undo/redo of pixel patches is wired here because the canvases live here.
  useEffect(() => {
    store.applyPatches = (patches, side) => {
      const masks = new Map<string, PixelPatch[]>();
      for (const p of patches) {
        if ("field" in p) {
          const f = c.pixels.field(p.key);
          if (f) {
            f.data.set(side === "before" ? (p.before ?? new Float32Array(f.data.length)) : p.after);
            c.pixels.touchedField(p.key);
          }
          continue;
        }
        const cv = c.pixels.canvas(p.key);
        if (!cv) continue;
        applyPatch(cv, p, side);
        c.pixels.touched(p.key, p.full ? undefined : [patchRect(p)]);
        if (p.key.endsWith(":mask")) masks.set(p.key, [...(masks.get(p.key) ?? []), p]);
      }
      for (const [k, list] of masks) {
        const feather = findLayer(store.s.doc.layers, k.slice(0, -5))?.mask?.feather ?? 0;
        if (list.some((p) => p.full)) c.pixels.upload(k, feather);
        else c.pixels.settle(k, list.map(patchRect), feather);
      }
    };
    const key = (e: KeyboardEvent) => {
      if (store.s.tool !== "polygon" || !poly.length) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        setPoly([]);
      } else if (e.key === "Backspace") setPoly(poly.slice(0, -1));
      else if (e.key === "Enter" && poly.length > 2) onDouble({ shiftKey: false, altKey: false });
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });

  useEffect(
    () => store.subscribe(() => store.s.tool !== "polygon" && setPoly((p) => (p.length ? [] : p))),
    [store],
  );

  // Wheel: zoom around the cursor (pinch arrives as ctrl+wheel); plain wheel without ctrl pans.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const s = store.s;
      const at = local(e);
      if (e.ctrlKey || e.metaKey || e.deltaMode !== 0 || !e.deltaX) {
        const k = wheelFactor(e.deltaY, e.deltaMode, e.ctrlKey);
        store.set({ view: zoomAt(s.view, box, s.view.zoom * k, at) });
      } else
        store.set({
          view: {
            ...s.view,
            panX: s.view.panX - e.deltaX,
            panY: s.view.panY - e.deltaY,
            fit: false,
          },
        });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });

  const zooming = tool === "zoom";
  const hand = dragging === "pan" || tool === "hand" || (space && !zooming && !dragging);
  const toolCursor =
    hold === "zoomOut"
      ? "zoom-out"
      : tool === "zoom"
        ? "zoom-in"
        : tool === "move"
          ? "move"
          : tool === "text"
            ? "text"
            : rt.BRUSH_CURSOR.has(tool)
              ? "none"
              : "crosshair";

  const blocked =
    mode === "full" &&
    (((tool === "brush" ||
      tool === "eraser" ||
      tool === "fill" ||
      tool === "gradient" ||
      rt.isRetouch(tool)) &&
      !paintTarget(c, store.s)) ||
      (tool === "liquify" && !rt.canLiquify(c, store.s)));

  return (
    <div
      ref={root}
      className="edp-stage"
      style={{
        cursor: hand
          ? dragging === "pan"
            ? "grabbing"
            : "grab"
          : blocked
            ? "not-allowed"
            : toolCursor,
      }}
      onPointerDown={onDown}
      onMouseDown={(e) => {
        // The click must not take the focus from the text input.
        if (store.s.tool === "text") e.preventDefault();
      }}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onPointerLeave={() => {
        cursor.current = null;
        overlaySoon();
        void obj.hover(c, null);
      }}
      onContextMenu={(e) => {
        if (noMenu.current || drag.current) e.preventDefault();
      }}
      onDoubleClick={(e) => onDouble(e)}
      data-active={active ?? ""}
      data-target={target}
      data-crop={crop ? "1" : "0"}
    >
      <div
        className="edp-gl"
        ref={(el) => {
          if (el && c.comp.canvas.parentElement !== el) el.appendChild(c.comp.canvas);
        }}
      />
      <canvas ref={selLayer} className="edp-overlay edp-selection" aria-hidden />
      <canvas ref={overlay} className="edp-overlay" aria-hidden />
      {textEdit && (
        <TextInput
          key={textEdit.id}
          c={c}
          edit={textEdit}
          toCss={(x, y) => docToCss(view, D, box, x, y)}
        />
      )}
    </div>
  );
}

const patchRect = (p: PixelPatch): Rect => ({
  x: p.x,
  y: p.y,
  w: p.after.width,
  h: p.after.height,
});

const paths = new WeakMap<Float32Array, Path2D>();
function pathOf(seg: Float32Array): Path2D {
  let path = paths.get(seg);
  if (!path) {
    path = new Path2D();
    for (let i = 0; i + 3 < seg.length; i += 4) {
      path.moveTo(seg[i] as number, seg[i + 1] as number);
      path.lineTo(seg[i + 2] as number, seg[i + 3] as number);
    }
    paths.set(seg, path);
  }
  return path;
}

const tints = new WeakMap<Sel, Map<string, HTMLCanvasElement | null>>();
/**
 * Block `t` of a selection as a tint (of the unselected area when `outside`), null when it has none
 * and undefined when it is not built yet and `build` is false.
 */
function tintBlock(s: Sel, t: Rect & { id: number }, outside: boolean, build: boolean) {
  let blocks = tints.get(s);
  if (!blocks) tints.set(s, (blocks = new Map<string, HTMLCanvasElement | null>()));
  const key = `${outside ? "o" : "i"}${t.id}`;
  const hit = blocks.get(key);
  if (hit !== undefined || !build) return hit;
  const img = selImage(s, t, TINT, outside);
  let made: HTMLCanvasElement | null = null;
  if (new Uint32Array(img.data.buffer).some((v) => v !== 0)) {
    made = canvasOf(t.w, t.h);
    ctx2d(made).putImageData(img, 0, 0);
  }
  blocks.set(key, made);
  return made;
}

/** Clears `all` around the rectangle `r`. */
function clearOutside(g: CanvasRenderingContext2D, r: Rect, all: Rect) {
  g.clearRect(0, 0, all.w, r.y);
  g.clearRect(0, r.y + r.h, all.w, all.h - r.y - r.h);
  g.clearRect(0, 0, r.x, all.h);
  g.clearRect(r.x + r.w, 0, all.w - r.x - r.w, all.h);
}

function snap45(a: Pt, b: Pt): Pt {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const len = Math.hypot(dx, dy);
  return [a[0] + Math.cos(ang) * len, a[1] + Math.sin(ang) * len];
}
