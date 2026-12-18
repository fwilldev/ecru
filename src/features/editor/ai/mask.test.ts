import { describe, expect, it } from "vitest";
import { decodeMask, encodeMask, invertCoverage } from "./mask";

// Two pixels: selected (255) and half selected (128); plus one unselected.
const cov = new Uint8Array([255, 128, 0]);
const px = (rgba: Uint8ClampedArray, i: number) => Array.from(rgba.slice(i * 4, i * 4 + 4));

describe("mask adapters", () => {
  it("bw, white edits (the default)", () => {
    const m = encodeMask(cov, {});
    expect(px(m, 0)).toEqual([255, 255, 255, 255]);
    expect(px(m, 1)).toEqual([128, 128, 128, 255]);
    expect(px(m, 2)).toEqual([0, 0, 0, 255]);
  });

  it("bw, black edits (Ideogram inpaint)", () => {
    const m = encodeMask(cov, { polarity: "black_edits" });
    expect(px(m, 0)).toEqual([0, 0, 0, 255]);
    expect(px(m, 2)).toEqual([255, 255, 255, 255]);
  });

  it("alpha mask, transparent edits (OpenAI style)", () => {
    const m = encodeMask(cov, { format: "alpha", polarity: "black_edits" });
    expect(px(m, 0)[3]).toBe(0);
    expect(px(m, 1)[3]).toBe(127);
    expect(px(m, 2)[3]).toBe(255);
  });

  it("alpha in the image keeps colours and multiplies existing alpha", () => {
    const img = new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 128]);
    const m = encodeMask(cov, { format: "alpha_in_image", polarity: "black_edits" }, img);
    expect(px(m, 0)).toEqual([10, 20, 30, 0]);
    expect(px(m, 1)).toEqual([40, 50, 60, 127]);
    expect(px(m, 2)).toEqual([70, 80, 90, 128]);
  });

  it("alpha in the image needs the image", () => {
    expect(() => encodeMask(cov, { format: "alpha_in_image" })).toThrow();
  });

  it("decodes every format back to the same coverage", () => {
    const specs = [
      {},
      { polarity: "black_edits" as const },
      { format: "alpha" as const },
      { format: "alpha" as const, polarity: "black_edits" as const },
    ];
    for (const spec of specs) expect(decodeMask(encodeMask(cov, spec), spec)).toEqual(cov);
    const img = new Uint8ClampedArray(12).fill(255);
    const spec = { format: "alpha_in_image" as const, polarity: "black_edits" as const };
    expect(decodeMask(encodeMask(cov, spec, img), spec)).toEqual(cov);
  });

  it("converts b/w to alpha through coverage", () => {
    const bw = encodeMask(cov, {});
    const alpha = encodeMask(decodeMask(bw, {}), { format: "alpha" });
    expect([0, 1, 2].map((i) => px(alpha, i)[3])).toEqual([255, 128, 0]);
  });

  it("reads a transparent pixel of a b/w mask as black", () => {
    expect(decodeMask(new Uint8ClampedArray([255, 255, 255, 0]), {})).toEqual(new Uint8Array([0]));
  });

  it("inverts coverage", () => {
    expect(invertCoverage(cov)).toEqual(new Uint8Array([0, 127, 255]));
  });
});
