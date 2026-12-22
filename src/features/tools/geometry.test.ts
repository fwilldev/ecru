import { describe, expect, it } from "vitest";
import { anchored, cropWindow, overlayHeight, overlayWidth, parseRatio } from "./geometry";

describe("tool previews", () => {
  it("centres the crop window", () => {
    expect(cropWindow(16 / 9, 1)).toEqual({ left: 0.21875, top: 0, width: 0.5625, height: 1 });
    const tall = cropWindow(1, 16 / 9);
    expect(tall.width).toBe(1);
    expect(tall.height).toBeCloseTo(0.5625);
    expect(cropWindow(1.5, 1.5)).toEqual({ left: 0, top: 0, width: 1, height: 1 });
    expect(parseRatio("9:16")).toBeCloseTo(0.5625);
  });

  it("places an overlay in base pixels", () => {
    const base = { width: 1000, height: 500 };
    const logo = { width: 200, height: 100 };
    expect(overlayWidth(0, logo)).toBe(200);
    expect(overlayHeight(100, logo)).toBe(50);
    expect(anchored(base, logo, 200, 0, 0)).toEqual({ x: 20, y: 20 });
    expect(anchored(base, logo, 200, 1, 1)).toEqual({ x: 780, y: 380 });
    expect(anchored(base, logo, 200, 0.5, 0.5)).toEqual({ x: 400, y: 200 });
    // Larger than the base: never negative, the router rejects that.
    expect(anchored(base, logo, 2000, 1, 1)).toEqual({ x: 0, y: 0 });
  });
});
