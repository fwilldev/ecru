import { describe, expect, it } from "vitest";
import {
  allSel,
  colorRangeSel,
  combine,
  edgeMap,
  ellipseSel,
  emptySel,
  featherSel,
  fromChannel,
  growSel,
  invertSel,
  isEmpty,
  polygonSel,
  rectSel,
  selBounds,
  selOutline,
  shrinkSel,
  smoothSel,
  wandSel,
  type Sel,
} from "./selection";

const count = (s: Sel, min = 128) => s.data.reduce((n, v) => n + (v >= min ? 1 : 0), 0);
const at = (s: Sel, x: number, y: number) => s.data[y * s.w + x] ?? -1;

describe("shapes", () => {
  it("rectangle, ellipse and polygon fill the expected pixels", () => {
    const r = rectSel(20, 10, { x: 2, y: 3, w: 5, h: 4 });
    expect(count(r)).toBe(20);
    expect(selBounds(r)).toEqual({ x: 2, y: 3, w: 5, h: 4 });
    expect(count(rectSel(10, 10, { x: -5, y: -5, w: 8, h: 8 }))).toBe(9);
    const e = ellipseSel(40, 40, { x: 0, y: 0, w: 40, h: 40 });
    expect(Math.abs(count(e) - Math.PI * 400)).toBeLessThan(40);
    expect(at(e, 20, 20)).toBe(255);
    expect(at(e, 0, 0)).toBe(0);
    const tri = polygonSel(10, 10, [
      [0, 0],
      [10, 0],
      [0, 10],
    ]);
    expect(at(tri, 1, 1)).toBe(255);
    expect(at(tri, 9, 9)).toBe(0);
    expect(Math.abs(count(tri) - 50)).toBeLessThanOrEqual(6);
  });

  it("combines with replace, add, subtract and intersect", () => {
    const a = rectSel(10, 1, { x: 0, y: 0, w: 6, h: 1 });
    const b = rectSel(10, 1, { x: 4, y: 0, w: 6, h: 1 });
    expect(count(combine(a, b, "replace"))).toBe(6);
    expect(count(combine(a, b, "add"))).toBe(10);
    expect(count(combine(a, b, "subtract"))).toBe(4);
    expect(count(combine(a, b, "intersect"))).toBe(2);
    expect(count(combine(null, b, "add"))).toBe(6);
    expect(isEmpty(combine(null, b, "subtract"))).toBe(true);
    expect(count(invertSel(a))).toBe(4);
    expect(count(allSel(3, 3))).toBe(9);
  });
});

describe("colour selections", () => {
  // 4×1: red, red, blue, red
  const px = new Uint8ClampedArray([
    255, 0, 0, 255, 250, 5, 0, 255, 0, 0, 255, 255, 255, 0, 0, 255,
  ]);

  it("magic wand: contiguous stops at the blue pixel, global does not", () => {
    expect(Array.from(wandSel(px, 4, 1, 0, 0, 10, true).data)).toEqual([255, 255, 0, 0]);
    expect(Array.from(wandSel(px, 4, 1, 0, 0, 10, false).data)).toEqual([255, 255, 0, 255]);
    expect(Array.from(wandSel(px, 4, 1, 0, 0, 4, true).data)).toEqual([255, 0, 0, 0]);
    expect(isEmpty(wandSel(px, 4, 1, 9, 0, 10, true))).toBe(true);
  });

  it("colour range is soft and full inside the fuzziness", () => {
    const s = colorRangeSel(px, 4, 1, [255, 0, 0], 10);
    expect(s.data[0]).toBe(255);
    expect(s.data[1]).toBe(255);
    expect(s.data[2]).toBe(0);
  });

  it("loads alpha and grey channels", () => {
    const img = new Uint8ClampedArray([255, 255, 255, 128, 0, 0, 0, 255]);
    expect(Array.from(fromChannel(img, 2, 1, "alpha").data)).toEqual([128, 255]);
    expect(Array.from(fromChannel(img, 2, 1, "grey").data)).toEqual([128, 0]);
  });
});

describe("morphology", () => {
  it("grow and shrink move the edge by the radius (Euclidean)", () => {
    const s = rectSel(41, 41, { x: 15, y: 15, w: 11, h: 11 });
    const g = growSel(s, 5);
    expect(selBounds(g)).toEqual({ x: 10, y: 10, w: 21, h: 21 });
    // Round corners: the diagonal grows by 5 px in distance, not 5 per axis.
    expect(at(g, 10, 10)).toBe(0);
    const k = shrinkSel(s, 3);
    expect(selBounds(k)).toEqual({ x: 18, y: 18, w: 5, h: 5 });
    expect(isEmpty(shrinkSel(s, 6))).toBe(true);
  });

  it("feather keeps the total coverage and softens the edge; smooth removes specks", () => {
    const s = rectSel(60, 60, { x: 20, y: 20, w: 20, h: 20 });
    const f = featherSel(s, 6);
    const sum = (x: Sel) => x.data.reduce((a, v) => a + v, 0);
    expect(Math.abs(sum(f) - sum(s)) / sum(s)).toBeLessThan(0.02);
    expect(at(f, 30, 30)).toBe(255);
    expect(at(f, 20, 30)).toBeGreaterThan(60);
    expect(at(f, 20, 30)).toBeLessThan(200);
    const speck = combine(emptySel(30, 30), rectSel(30, 30, { x: 5, y: 5, w: 1, h: 1 }), "add");
    expect(isEmpty(smoothSel(speck, 4))).toBe(true);
  });

  it("finds edges at view size", () => {
    const s = rectSel(10, 10, { x: 2, y: 2, w: 6, h: 6 });
    const e = edgeMap(s, 10, 10, (x, y) => [x, y]);
    expect(e[2 * 10 + 2]).toBe(1);
    expect(e[5 * 10 + 5]).toBe(0);
    expect(e[0]).toBe(0);
  });

  it("outlines a selection as merged runs along pixel borders", () => {
    const s = rectSel(10, 10, { x: 2, y: 3, w: 6, h: 4 });
    const runs = Array.from(selOutline(s), Number);
    const segs: number[][] = [];
    for (let i = 0; i < runs.length; i += 4) segs.push(runs.slice(i, i + 4));
    expect(segs).toHaveLength(4);
    expect(segs).toContainEqual([2, 3, 8, 3]);
    expect(segs).toContainEqual([2, 7, 8, 7]);
    expect(segs).toContainEqual([2, 3, 2, 7]);
    expect(segs).toContainEqual([8, 3, 8, 7]);
    expect(selOutline(s)).toBe(selOutline(s));
    expect(selOutline(emptySel(4, 4))).toHaveLength(0);
  });

  it("caches scans per selection object", () => {
    const s = rectSel(10, 10, { x: 1, y: 1, w: 2, h: 2 });
    expect(selBounds(s)).toBe(selBounds(s));
    expect(isEmpty(s)).toBe(false);
    expect(isEmpty(emptySel(3, 3))).toBe(true);
  });
});
