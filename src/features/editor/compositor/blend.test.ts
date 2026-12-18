import { describe, expect, it } from "vitest";
import { BLEND_MODES, blendRgb, compositeOver, type Rgb } from "./blend";

const close = (a: number[], b: number[]) =>
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i] ?? 0, 5));

describe("blend modes", () => {
  const b: Rgb = [0.2, 0.5, 0.8];
  const s: Rgb = [0.6, 0.3, 0.1];

  it("separable modes follow the W3C formulas", () => {
    close(blendRgb("normal", b, s), s);
    close(blendRgb("multiply", b, s), [0.12, 0.15, 0.08]);
    close(blendRgb("screen", b, s), [0.68, 0.65, 0.82]);
    close(blendRgb("darken", b, s), [0.2, 0.3, 0.1]);
    close(blendRgb("lighten", b, s), [0.6, 0.5, 0.8]);
    close(blendRgb("difference", b, s), [0.4, 0.2, 0.7]);
    close(blendRgb("exclusion", b, s), [0.56, 0.5, 0.74]);
    // overlay = hard light with the operands swapped
    close(blendRgb("overlay", b, s), blendRgb("hard_light", s, b));
    close(blendRgb("hard_light", b, s), [0.2 + 0.2 - 0.2 * 0.2, 0.3, 0.16]);
  });

  it("dodge and burn handle their edge cases", () => {
    close(blendRgb("color_dodge", [0, 0.5, 0.5], [1, 1, 0.5]), [0, 1, 1]);
    close(blendRgb("color_burn", [1, 0.5, 0.5], [0, 0, 1]), [1, 0, 0.5]);
  });

  it("soft light leaves the backdrop alone at 0.5", () => {
    close(blendRgb("soft_light", b, [0.5, 0.5, 0.5]), b);
  });

  it("non-separable modes keep the luminosity they promise", () => {
    const lum = (c: Rgb) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
    expect(lum(blendRgb("color", b, s))).toBeCloseTo(lum(b), 5);
    expect(lum(blendRgb("hue", b, s))).toBeCloseTo(lum(b), 5);
    expect(lum(blendRgb("luminosity", b, s))).toBeCloseTo(lum(s), 5);
    close(blendRgb("saturation", [0.5, 0.5, 0.5], s), [0.5, 0.5, 0.5]);
  });

  it("every mode stays in 0..1", () => {
    const vals = [0, 0.1, 0.5, 0.9, 1];
    for (const m of BLEND_MODES)
      for (const x of vals)
        for (const y of vals)
          for (const v of blendRgb(m, [x, y, 1 - x], [y, x, 0.5])) {
            expect(v).toBeGreaterThanOrEqual(-1e-9);
            expect(v).toBeLessThanOrEqual(1 + 1e-9);
          }
  });
});

describe("compositeOver", () => {
  it("is plain source-over for normal", () => {
    close(compositeOver("normal", [1, 0, 0, 1], [0, 0, 1, 0.25]), [0.75, 0, 0.25, 1]);
  });

  it("shows the source unblended over a transparent backdrop", () => {
    close(compositeOver("multiply", [0, 0, 0, 0], [0.6, 0.3, 0.1, 1]), [0.6, 0.3, 0.1, 1]);
  });

  it("keeps the backdrop where the source is transparent", () => {
    close(compositeOver("difference", [0.2, 0.5, 0.8, 1], [1, 1, 1, 0]), [0.2, 0.5, 0.8, 1]);
  });
});
