import { describe, expect, it } from "vitest";
import { clampPan, panAt, wheelFactor } from "./zoom";

describe("viewer zoom", () => {
  it("zooms in on wheel up, out on wheel down, proportional to the distance", () => {
    expect(wheelFactor(-100)).toBeGreaterThan(1);
    expect(wheelFactor(100)).toBeLessThan(1);
    expect(wheelFactor(-100) * wheelFactor(100)).toBeCloseTo(1);
    // A trackpad's small steps add up to about the same as one notch.
    const small = Array.from({ length: 10 }, () => wheelFactor(-10)).reduce((a, b) => a * b, 1);
    expect(small).toBeCloseTo(wheelFactor(-100));
    // Line mode (Firefox-style) counts like pixels; huge jumps are capped.
    expect(wheelFactor(-3, 1)).toBeCloseTo(wheelFactor(-48));
    expect(wheelFactor(-5000)).toBeCloseTo(wheelFactor(-120));
  });

  it("keeps the point under the cursor in place", () => {
    const pan = { x: 10, y: -20 };
    const at = { x: 200, y: 50 };
    const next = panAt(pan, 1, 2, at);
    // The image point under the cursor: (at - pan) / scale, before and after.
    expect((at.x - next.x) / 2).toBeCloseTo((at.x - pan.x) / 1);
    expect((at.y - next.y) / 2).toBeCloseTo((at.y - pan.y) / 1);
    expect(panAt(pan, 1, 1, at)).toEqual(pan);
  });

  it("never pans a zoomed image away from the stage, and centres a small one", () => {
    const stage = { w: 800, h: 600 };
    expect(clampPan({ x: 999, y: -999 }, { w: 1600, h: 1200 }, stage)).toEqual({ x: 400, y: -300 });
    expect(clampPan({ x: 50, y: 50 }, { w: 400, h: 300 }, stage)).toEqual({ x: 0, y: 0 });
  });
});
