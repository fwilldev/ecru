import { describe, expect, it } from "vitest";
import { toImagePoint } from "./MaskEditor";

describe("mask brush coordinates", () => {
  it("map the displayed canvas onto the picture's pixels and stay inside it", () => {
    const rect = { left: 100, top: 50, width: 400, height: 300 };
    expect(toImagePoint(300, 200, rect, 1600, 1200)).toEqual([800, 600]);
    expect(toImagePoint(100, 50, rect, 1600, 1200)).toEqual([0, 0]);
    expect(toImagePoint(900, -20, rect, 1600, 1200)).toEqual([1600, 0]);
    expect(toImagePoint(10, 10, { left: 0, top: 0, width: 0, height: 0 }, 64, 64)).toEqual([
      64, 64,
    ]);
  });
});
