import { describe, expect, it } from "vitest";
import en from "../../i18n/en.json";
import {
  ADJUSTMENT_TYPES,
  FILTER_TYPES,
  HSL_RANGES,
  curveTable,
  curvesTexture,
  defaultAdjustment,
  defaultFilter,
  filterReach,
  hslWeight,
  levels,
  parseAdjustment,
  parseCube,
  parseFilter,
  posterize,
} from "./adjustments";

describe("curves", () => {
  it("the identity curve maps every value to itself", () => {
    const t = curveTable([
      [0, 0],
      [255, 255],
    ]);
    expect(Array.from(t)).toEqual(Array.from({ length: 256 }, (_, i) => i));
  });

  it("passes through its points, never overshoots and stays monotone between them", () => {
    const pts: [number, number][] = [
      [0, 0],
      [64, 40],
      [128, 200],
      [192, 210],
      [255, 255],
    ];
    const t = curveTable(pts);
    for (const [x, y] of pts) expect(t[x]).toBe(y);
    for (let i = 1; i < 256; i++) expect(t[i] ?? 0).toBeGreaterThanOrEqual(t[i - 1] ?? 0);
    // Flat runs stay flat (no ringing past the plateau).
    const flat = curveTable([
      [0, 0],
      [100, 128],
      [160, 128],
      [255, 255],
    ]);
    for (let x = 100; x <= 160; x++) expect(flat[x]).toBe(128);
  });

  it("composes channel curves after the master curve", () => {
    const a = defaultAdjustment("curves");
    if (a.type !== "curves") throw new Error();
    const tex = curvesTexture({
      ...a,
      rgb: [
        [0, 255],
        [255, 0],
      ],
    });
    expect([tex[0], tex[1], tex[2], tex[3]]).toEqual([255, 255, 255, 255]);
    expect(tex[255 * 4]).toBe(0);
  });
});

describe("tone maths", () => {
  it("levels, posterize", () => {
    const l = { inBlack: 0, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 };
    expect(levels(0.5, l)).toBeCloseTo(0.5);
    expect(levels(0.5, { ...l, inBlack: 128 })).toBeCloseTo(0);
    expect(levels(1, { ...l, outWhite: 128 })).toBeCloseTo(128 / 255);
    expect(levels(0.25, { ...l, gamma: 2 })).toBeCloseTo(0.5);
    expect(posterize(0.49, 2)).toBe(0);
    expect(posterize(0.51, 2)).toBe(1);
    expect(posterize(0.4, 4)).toBeCloseTo(1 / 3);
  });

  it("HSL ranges weigh 1 at their centre and share the hue between neighbours", () => {
    expect(hslWeight(0, "reds")).toBe(1);
    expect(hslWeight(120, "greens")).toBe(1);
    expect(hslWeight(15, "reds") + hslWeight(15, "oranges")).toBeCloseTo(1);
    expect(hslWeight(90, "yellows") + hslWeight(90, "greens")).toBeCloseTo(1);
    expect(hslWeight(180, "reds")).toBe(0);
    expect(hslWeight(350, "reds") + hslWeight(350, "magentas")).toBeCloseTo(1);
  });
});

describe("parsing", () => {
  it("every adjustment and filter type has defaults that survive parsing and a label", () => {
    const labels = en.editorPro as unknown as {
      adjustment: Record<string, string>;
      filter: Record<string, string>;
    };
    for (const t of ADJUSTMENT_TYPES) {
      const a = defaultAdjustment(t);
      expect(parseAdjustment(JSON.parse(JSON.stringify(a)))).toEqual(a);
      expect(labels.adjustment[t]).toBeTruthy();
    }
    for (const t of FILTER_TYPES) {
      const f = defaultFilter(t);
      expect(parseFilter(JSON.parse(JSON.stringify(f)))).toEqual(f);
      expect(labels.filter[t]).toBeTruthy();
    }
    expect(Object.keys(defaultAdjustment("hsl").type === "hsl" ? HSL_RANGES : [])).toHaveLength(8);
  });

  it("clamps values and refuses unknown types", () => {
    expect(parseAdjustment({ type: "posterize", levels: 1000 })).toEqual({
      type: "posterize",
      levels: 255,
    });
    expect(parseAdjustment({ type: "basic", adjust: { exposure: 99, nope: 1 } })).toMatchObject({
      adjust: { exposure: 3 },
    });
    expect(parseAdjustment({ type: "sepia" })).toBeNull();
    expect(parseFilter({ type: "blur", radius: -4 })).toEqual({
      type: "blur",
      enabled: true,
      radius: 0,
    });
    expect(filterReach({ type: "blur", enabled: true, radius: 10 })).toBe(31);
    expect(filterReach({ type: "blur", enabled: false, radius: 10 })).toBe(0);
  });

  it("reads .cube 3D LUTs with domains and refuses broken ones", () => {
    const lines = ['TITLE "Test"', "LUT_3D_SIZE 2", "DOMAIN_MIN 0 0 0", "DOMAIN_MAX 2 2 2"];
    for (let b = 0; b < 2; b++)
      for (let g = 0; g < 2; g++)
        for (let r = 0; r < 2; r++) lines.push(`${r * 2} ${g * 2} ${b * 2}`);
    const lut = parseCube(lines.join("\n"));
    expect(lut.size).toBe(2);
    expect(lut.title).toBe("Test");
    expect(Array.from(lut.data.slice(3, 6))).toEqual([1, 0, 0]);
    expect(() => parseCube("LUT_3D_SIZE 2\n0 0 0")).toThrow();
    expect(() => parseCube("LUT_1D_SIZE 4")).toThrow();
  });
});
