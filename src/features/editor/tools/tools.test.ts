// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { apply } from "../geometry";
import { identity } from "../document";
import {
  corners,
  invert,
  layerMatrix,
  rotateBy,
  scaleFromCorner,
  snapBox,
  compose,
} from "../compositor/transform";
import {
  cssToDoc,
  docToCss,
  dragCropRect,
  dragRect,
  fitZoom,
  stepZoom,
  zoomAt,
  compView,
} from "./view";
import { dabsAlong, greyOf, smooth } from "./paint";
import { EdStore, initialState, trimHistory, type Entry } from "../store";
import { newDocument, updateLayer } from "../document";
import { aspectValue } from "../aspects";
import { BLACK, WHITE } from "../colors";

const close = (a: number[], b: number[]) =>
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i] ?? NaN, 6));

describe("layer transform", () => {
  it("maps content to canvas and back, with flips and rotation", () => {
    const t = {
      ...identity(40, 20),
      x: 100,
      y: 50,
      scaleX: 2,
      scaleY: 0.5,
      rotation: 30,
      flipH: true,
    };
    const m = layerMatrix(t, 40, 20);
    const back = compose(m, invert(m));
    close([back.a, back.b, back.c, back.d, back.e, back.f], [1, 0, 0, 0, 1, 0]);
    close(apply(m, 20, 10), [100, 50]);
    const id = layerMatrix(identity(40, 20), 40, 20);
    close(apply(id, 0, 0), [0, 0]);
    // flipH: the content's left edge lands on the right.
    const f = layerMatrix({ ...identity(40, 20), flipH: true }, 40, 20);
    close(apply(f, 0, 0), [40, 0]);
  });

  it("scaling from a corner keeps the opposite corner fixed", () => {
    const t = { ...identity(40, 20), x: 100, y: 100, rotation: 25 };
    const before = corners(t, 40, 20);
    const s = scaleFromCorner(
      t,
      40,
      20,
      2,
      [before[2]?.[0] ?? 0 + 30, (before[2]?.[1] ?? 0) + 30],
      false,
    );
    const after = corners(s, 40, 20);
    close(after[0] ?? [], before[0] ?? []);
    expect(s.scaleX).toBeCloseTo(s.scaleY);
    const free = scaleFromCorner({ ...identity(40, 20), x: 20, y: 10 }, 40, 20, 2, [80, 15], true);
    expect(free.scaleX).toBeCloseTo(2);
    expect(free.scaleY).toBeCloseTo(0.75);
    close(corners(free, 40, 20)[0] ?? [], [0, 0]);
  });

  it("rotates around the centre and snaps to 15°", () => {
    const t = { ...identity(10, 10), x: 0, y: 0 };
    expect(rotateBy(t, [10, 0], [0, 10], false).rotation).toBeCloseTo(90);
    expect(rotateBy(t, [10, 0], [10, 3], true).rotation).toBe(15);
  });

  it("snaps a box to canvas edges and centres within the threshold", () => {
    const r = snapBox({ x: 3, y: 47, w: 10, h: 10 }, [{ x: 0, y: 0, w: 100, h: 100 }], 4);
    expect(r.dx).toBe(-3);
    expect(r.dy).toBe(-2);
    expect(
      snapBox({ x: 20, y: 20, w: 10, h: 10 }, [{ x: 0, y: 0, w: 100, h: 100 }], 4).guides,
    ).toEqual([]);
  });
});

describe("stage view", () => {
  const v = { zoom: 2, panX: 30, panY: -10, fit: false };
  const doc = { w: 400, h: 300 };
  const stage = { w: 800, h: 600 };

  it("converts both ways and zooms around the cursor", () => {
    const [x, y] = docToCss(v, doc, stage, 123, 45);
    close(cssToDoc(v, doc, stage, x, y), [123, 45]);
    const z = zoomAt(v, stage, 5, [x, y]);
    close(docToCss(z, doc, stage, 123, 45), [x, y]);
    const cv = compView(v, doc, stage, 2);
    expect(cv.width).toBe(1600);
    close([cv.ox + (10 / cv.scale) * 2, cv.oy], cssToDoc(v, doc, stage, 10, 0));
    expect(fitZoom(doc, stage)).toBeCloseTo(Math.min(752 / 400, 552 / 300));
    expect(stepZoom(1, 1)).toBe(2);
    expect(stepZoom(1, -1)).toBeCloseTo(0.6667);
  });

  it("drag rectangles: square and centred", () => {
    expect(dragRect([10, 10], [0, 4], false, false)).toEqual({ x: 0, y: 4, w: 10, h: 6 });
    expect(dragRect([10, 10], [14, 12], true, false)).toEqual({ x: 10, y: 10, w: 4, h: 4 });
    expect(dragRect([10, 10], [14, 12], false, true)).toEqual({ x: 6, y: 8, w: 8, h: 4 });
  });

  it("crop handles reach beyond the canvas and keep a ratio", () => {
    const r = { x: 0, y: 0, w: 100, h: 50 };
    expect(dragCropRect(r, "se", 20, 10, null)).toEqual({ x: 0, y: 0, w: 120, h: 60 });
    expect(dragCropRect(r, "nw", -10, 0, null)).toEqual({ x: -10, y: 0, w: 110, h: 50 });
    const sq = dragCropRect(r, "e", 0, 0, 1);
    expect(sq.w).toBeCloseTo(sq.h);
    expect(aspectValue("16:9", 1, 1)).toBeCloseTo(16 / 9);
    expect(aspectValue("original", 400, 200)).toBe(2);
    expect(aspectValue("free", 1, 1)).toBeNull();
  });
});

describe("brush maths", () => {
  it("pulled-string smoothing lags by the radius", () => {
    expect(smooth([0, 0], [3, 4], 10)).toEqual([0, 0]);
    close(smooth([0, 0], [30, 40], 10), [24, 32]);
  });

  it("spaces dabs evenly across segments", () => {
    const a = dabsAlong([0, 0], [10, 0], 4, 0);
    expect(a.dabs.map((d) => d[0])).toEqual([4, 8]);
    const b = dabsAlong([10, 0], [20, 0], 4, a.carry);
    expect(b.dabs.map((d) => d[0])).toEqual([12, 16, 20]);
    expect(greyOf(WHITE)).toBe(255);
    expect(greyOf(BLACK)).toBe(0);
  });
});

describe("history", () => {
  it("folds keyed edits until sealed, undoes, redoes and drops the future on a new edit", () => {
    const doc = newDocument("s", 10, 10);
    const st = new EdStore(initialState("d", doc));
    const op = (o: number) => updateLayer(st.s.doc, "background", (l) => ({ ...l, opacity: o }));
    st.commit(op(0.5), "opacity", "k");
    st.commit(op(0.4), "opacity", "k");
    expect(st.s.history).toHaveLength(2);
    st.seal();
    st.commit(op(0.3), "opacity", "k");
    expect(st.s.history).toHaveLength(3);
    st.undo();
    expect(st.s.doc.layers[0]?.opacity).toBe(0.4);
    st.undo();
    st.undo();
    expect(st.s.doc).toBe(doc);
    st.redo();
    st.commit(op(0.9), "opacity");
    expect(st.s.history.map((e) => e.doc.layers[0]?.opacity)).toEqual([1, 0.4, 0.9]);
  });

  it("replays pixel patches in order and trims to the budget", () => {
    const st = new EdStore(initialState("d", newDocument("s", 2, 2)));
    const seen: string[] = [];
    st.applyPatches = (ps, side) => ps.forEach((p) => seen.push(`${p.key}:${side}`));
    const img = { data: new Uint8ClampedArray(4) } as ImageData;
    st.commitPixels("brush", [{ key: "a", x: 0, y: 0, before: img, after: img }]);
    st.commitPixels("brush", [{ key: "b", x: 0, y: 0, before: img, after: img }]);
    st.goto(0);
    expect(seen).toEqual(["b:before", "a:before"]);
    st.goto(2);
    expect(seen.slice(2)).toEqual(["a:after", "b:after"]);
    const big = { data: new Uint8ClampedArray(100) } as ImageData;
    const entries: Entry[] = Array.from({ length: 5 }, () => ({
      label: "x",
      doc: st.s.doc,
      sel: null,
      patches: [{ key: "k", x: 0, y: 0, before: big, after: big }],
    }));
    const t = trimHistory(entries, 4, 450);
    expect(t.history).toHaveLength(2);
    expect(t.index).toBe(1);
  });
});
