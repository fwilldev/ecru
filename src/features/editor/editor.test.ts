import { describe, expect, it } from "vitest";
import en from "../../i18n/en.json";
import {
  apply,
  aspectRatioN,
  dragCrop,
  fitAspect,
  flipCrop,
  outToSrc,
  outputSize,
  straightenScale,
  turnCrop,
} from "./geometry";
import { edit, history, redo, seal, undo } from "./history";
import { PRESETS, activePreset, presetAdjust } from "./presets";
import {
  ADJUST,
  ADJUST_KEYS,
  defaultGeometry,
  defaultRecipe,
  isDefaultRecipe,
  parseRecipe,
  serializeRecipe,
  type Geometry,
} from "./recipe";
import { exportType } from "./save";

const close = (a: [number, number], b: [number, number]) => {
  expect(a[0]).toBeCloseTo(b[0], 6);
  expect(a[1]).toBeCloseTo(b[1], 6);
};
const geo = (g: Partial<Geometry>): Geometry => ({ ...defaultGeometry(), ...g });

describe("recipe", () => {
  it("defines every adjustment once, with its default inside the range", () => {
    expect(ADJUST.map((d) => d.key)).toEqual([...ADJUST_KEYS]);
    for (const d of ADJUST) expect(d.default).toBeGreaterThanOrEqual(d.min);
    for (const d of ADJUST) expect(d.default).toBeLessThanOrEqual(d.max);
    for (const d of ADJUST) expect(en.editor.adjust[d.key]).toBeTruthy();
  });

  it("round-trips through JSON and repairs bad input", () => {
    const r = defaultRecipe();
    r.adjust.exposure = 1.25;
    r.geometry = geo({
      rotate: 90,
      flipH: true,
      straighten: 3,
      crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.4 },
    });
    expect(parseRecipe(serializeRecipe(r))).toEqual(r);
    expect(parseRecipe("nope")).toBeNull();
    const fixed = parseRecipe(
      '{"adjust":{"contrast":999,"bogus":1},"geometry":{"rotate":45,"straighten":-90,"crop":{"x":0.9,"w":0.5}}}',
    );
    expect(fixed?.adjust.contrast).toBe(100);
    expect(fixed?.adjust).not.toHaveProperty("bogus");
    expect(fixed?.geometry.rotate).toBe(0);
    expect(fixed?.geometry.straighten).toBe(-45);
    const crop = fixed?.geometry.crop ?? { x: 1, w: 1 };
    expect(crop.x + crop.w).toBeLessThanOrEqual(1);
    expect(isDefaultRecipe(defaultRecipe())).toBe(true);
    expect(isDefaultRecipe(r)).toBe(false);
  });
});

describe("geometry", () => {
  it("maps output pixels to source coordinates for rotate and flip", () => {
    const id = outToSrc(400, 200, geo({}));
    close(apply(id, 0, 0), [0, 0]);
    close(apply(id, 400, 200), [1, 1]);
    // A clockwise quarter turn: the output's top-left shows the source's bottom-left.
    const cw = outToSrc(400, 200, geo({ rotate: 90 }));
    expect(outputSize(400, 200, geo({ rotate: 90 }))).toEqual([200, 400]);
    close(apply(cw, 0, 0), [0, 1]);
    close(apply(cw, 200, 0), [0, 0]);
    close(apply(cw, 200, 400), [1, 0]);
    const r180 = outToSrc(400, 200, geo({ rotate: 180 }));
    close(apply(r180, 0, 0), [1, 1]);
    const fh = outToSrc(400, 200, geo({ flipH: true }));
    close(apply(fh, 0, 0), [1, 0]);
    const fv = outToSrc(400, 200, geo({ flipV: true }));
    close(apply(fv, 0, 0), [0, 1]);
  });

  it("crops in output pixels and keeps a straightened frame inside the source", () => {
    const crop = { x: 0.25, y: 0.5, w: 0.5, h: 0.5 };
    expect(outputSize(400, 200, geo({ crop }))).toEqual([200, 100]);
    close(apply(outToSrc(400, 200, geo({ crop })), 0, 0), [0.25, 0.5]);
    expect(straightenScale(400, 200, 0)).toBe(1);
    const g = geo({ straighten: 10 });
    const m = outToSrc(400, 200, g);
    for (const [x, y] of [
      [0, 0],
      [400, 0],
      [0, 200],
      [400, 200],
    ] as const) {
      const [u, v] = apply(m, x, y);
      expect(u).toBeGreaterThanOrEqual(-1e-9);
      expect(u).toBeLessThanOrEqual(1 + 1e-9);
      expect(v).toBeGreaterThanOrEqual(-1e-9);
      expect(v).toBeLessThanOrEqual(1 + 1e-9);
    }
  });

  it("fits aspect presets, turns, flips and drags crops", () => {
    const rn = aspectRatioN("1:1", 400, 200);
    expect(rn).toBe(0.5);
    expect(fitAspect({ x: 0, y: 0, w: 1, h: 1 }, rn)).toEqual({ x: 0.25, y: 0, w: 0.5, h: 1 });
    expect(aspectRatioN("free", 400, 200)).toBeNull();
    const c = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
    const back = turnCrop(turnCrop(c, 1), -1);
    for (const k of ["x", "y", "w", "h"] as const) expect(back[k]).toBeCloseTo(c[k]);
    const twice = flipCrop(flipCrop(c, "h"), "h");
    expect(twice.x).toBeCloseTo(c.x);
    const moved = dragCrop(c, "move", 2, 0, null);
    expect(moved.x).toBeCloseTo(0.7);
    const grown = dragCrop(c, "se", 1, 1, null);
    expect(grown.x + grown.w).toBeCloseTo(1);
    expect(grown.y + grown.h).toBeCloseTo(1);
    const square = dragCrop(c, "nw", -0.05, 0, 1);
    expect(square.w).toBeCloseTo(square.h);
    expect(square.x + square.w).toBeCloseTo(c.x + c.w);
  });
});

describe("history", () => {
  it("coalesces a drag into one step and undoes/redoes", () => {
    let h = history(0);
    h = edit(h, 1, "exposure");
    h = edit(h, 2, "exposure");
    h = seal(h);
    h = edit(h, 3, "exposure");
    expect(h.past).toEqual([0, 2]);
    h = undo(h);
    expect(h.present).toBe(2);
    h = undo(h);
    expect(h.present).toBe(0);
    h = undo(h);
    expect(h.present).toBe(0);
    h = redo(redo(h));
    expect(h.present).toBe(3);
    h = edit(undo(h), 9);
    expect(h.future).toEqual([]);
  });
});

describe("presets", () => {
  it("are unique, labelled, in range, and recognised once applied", () => {
    const ids = PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of PRESETS) {
      expect((en.editor.presets as Record<string, string>)[p.id]).toBeTruthy();
      const a = presetAdjust(p);
      for (const d of ADJUST) {
        expect(a[d.key]).toBeGreaterThanOrEqual(d.min);
        expect(a[d.key]).toBeLessThanOrEqual(d.max);
      }
      expect(activePreset(a)).toBe(p.id);
    }
  });

  it("export keeps PNG for lossless sources and JPEG for lossy ones", () => {
    expect(exportType("image/png")).toBe("image/png");
    expect(exportType("image/jpeg")).toBe("image/jpeg");
    expect(exportType("image/webp")).toBe("image/jpeg");
  });
});
