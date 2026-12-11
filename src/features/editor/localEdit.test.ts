import { describe, expect, it } from "vitest";
import en from "../../i18n/en.json";
import {
  ANCHORS,
  anchorBox,
  cropToAspect,
  fontOf,
  layout,
  parseAspect,
  wrapText,
  type LocalOp,
  type TextDraw,
} from "./localEdit";
import { outputSize } from "./geometry";
import { FULL_CROP } from "./recipe";

/** Every character is half the font size wide. */
const measure = (font: string, s: string) =>
  s.length * Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1]) * 0.5;
const plan = (ops: LocalOp[], w = 1000, h = 500, logos = {}) => layout(ops, w, h, logos, measure);

describe("local edit layout", () => {
  it("places boxes at the nine anchors with a margin", () => {
    expect(anchorBox("top-left", 100, 50, 10, 5, 2)).toEqual([2, 2]);
    expect(anchorBox("center", 100, 50, 10, 5, 2)).toEqual([45, 22.5]);
    expect(anchorBox("bottom-right", 100, 50, 10, 5, 2)).toEqual([88, 43]);
    expect(anchorBox("bottom", 100, 50, 10, 5, 2)).toEqual([45, 43]);
    expect(ANCHORS).toHaveLength(9);
  });

  it("crops to an aspect ratio at an anchor, in pixels of the frame", () => {
    expect(parseAspect("16:9")).toBeCloseTo(16 / 9);
    expect(parseAspect("wide")).toBeNull();
    // 1000×500 frame, square crop: 500 px wide = 0.5 of the width.
    expect(cropToAspect(FULL_CROP, 1, "center", 1000, 500)).toEqual({
      x: 0.25,
      y: 0,
      w: 0.5,
      h: 1,
    });
    expect(cropToAspect(FULL_CROP, 1, "left", 1000, 500).x).toBe(0);
    expect(cropToAspect(FULL_CROP, 1, "top-right", 1000, 500).x).toBe(0.5);
    const p = plan([{ op: "crop", aspect: "1:1" }]);
    expect([p.width, p.height]).toEqual([500, 500]);
  });

  it("wraps text by words, keeps newlines and breaks a word that is too long", () => {
    const m = (s: string) => s.length;
    expect(wrapText("one two three", 7, m)).toEqual(["one two", "three"]);
    expect(wrapText("a\nb", 10, m)).toEqual(["a", "b"]);
    expect(wrapText("abcdefghij", 4, m)).toEqual(["abcd", "efgh", "ij"]);
  });

  it("applies geometry in op order: a rotation after a crop keeps the cropped part", () => {
    const p = plan(
      [
        { op: "crop", aspect: "16:9", anchor: "top" },
        { op: "rotate", degrees: 90 },
      ],
      1000,
      1000,
    );
    expect([p.width, p.height]).toEqual([563, 1000]);
    expect(p.recipe.geometry.rotate).toBe(90);
    // A flip before a quarter turn ends up on the other axis (the recipe flips after rotating).
    const f = plan([
      { op: "flip", axis: "h" },
      { op: "rotate", degrees: 90 },
    ]);
    expect([f.recipe.geometry.flipH, f.recipe.geometry.flipV]).toEqual([false, true]);
    expect([f.width, f.height]).toEqual([500, 1000]);
  });

  it("resizes by the longest side or to an exact size without stretching", () => {
    expect((({ width, height }) => [width, height])(plan([{ op: "resize", max: 400 }]))).toEqual([
      400, 200,
    ]);
    const exact = plan([{ op: "resize", width: 300, height: 300 }]);
    expect([exact.width, exact.height]).toEqual([300, 300]);
    // The source was cropped to a square first.
    expect(outputSize(1000, 500, exact.recipe.geometry)).toEqual([500, 500]);
  });

  it("copies adjustments into the recipe, clamped", () => {
    const p = plan([{ op: "adjust", contrast: 20, exposure: 9 }]);
    expect(p.recipe.adjust.contrast).toBe(20);
    expect(p.recipe.adjust.exposure).toBe(3);
  });

  it("sizes logos by the image width and anchors them after the resize", () => {
    const p = plan(
      [
        { op: "resize", max: 500 },
        {
          op: "overlay_image",
          asset: "logo",
          anchor: "bottom-right",
          width_pct: 20,
          margin_pct: 4,
        },
      ],
      1000,
      500,
      { logo: { w: 200, h: 100 } },
    );
    // 500×250 output, logo 100×50, margin 4 % of 250 = 10.
    expect(p.draws[0]).toEqual({
      kind: "image",
      asset: "logo",
      x: 390,
      y: 190,
      w: 100,
      h: 50,
      opacity: 1,
    });
  });

  it("lays out text from the bottom centre by default, sized by the image height", () => {
    const p = plan([{ op: "text", text: "test", shadow: true }]);
    const d = p.draws[0] as TextDraw;
    // 6 % of 500 = 30 px; 4 chars × 15 = 60 px wide; line 36 px; margin 3 % of 500 = 15.
    expect(d.size).toBe(30);
    expect(d.align).toBe("center");
    expect(d.lines).toEqual([{ text: "test", x: 500, y: 500 - 15 - 36 + 3 }]);
    expect(d.shadow).toBe(true);
    expect(d.box).toBeUndefined();
  });

  it("wraps long text inside max width and draws a background box with padding", () => {
    const p = plan([
      {
        op: "text",
        text: "aaaa bbbb cccc",
        anchor: "top-left",
        size_pct: 10,
        max_width_pct: 25,
        background: "black",
        padding_pct: 2,
      },
    ]);
    const d = p.draws[0] as TextDraw;
    // 50 px font → 25 px per char; 250 − 2×10 px padding = 230 px fits "aaaa bbbb" (225 px).
    expect(d.lines.map((l) => l.text)).toEqual(["aaaa bbbb", "cccc"]);
    expect(d.align).toBe("left");
    expect(d.box).toMatchObject({ x: 15, y: 15, w: 225 + 20, h: 2 * 60 + 20 });
    expect(d.lines[0]?.x).toBe(25);
  });

  it("places text by percentage around its centre", () => {
    const d = plan([{ op: "text", text: "ab", x_pct: 50, y_pct: 10, size_pct: 10 }])
      .draws[0] as TextDraw;
    expect(d.lines[0]).toEqual({ text: "ab", x: 500, y: 50 - 30 + 5 });
  });

  it("builds the font from family and weight", () => {
    expect(fontOf({ font: "georgia", weight: "bold" }, 20)).toBe("700 20px Georgia, serif");
    expect(fontOf({}, 10)).toMatch(/^600 10px "Archivo Variable"/);
  });

  it("has a readable label for every anchor", () => {
    for (const a of ANCHORS) expect(en.chat.local.anchor[a]).toBeTruthy();
  });
});
