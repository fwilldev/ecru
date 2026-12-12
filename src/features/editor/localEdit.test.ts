import { describe, expect, it } from "vitest";
import en from "../../i18n/en.json";
import {
  ANCHORS,
  anchorBox,
  cropToAspect,
  fontOf,
  layout,
  parseAspect,
  scalePlan,
  videoSpec,
  VIDEO_OPS,
  wrapText,
  contrast,
  designReport,
  type ImageDraw,
  type LocalOp,
  type ShapeDraw,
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
    expect(p.draws[0]).toMatchObject({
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
    expect(fontOf({ font: "georgia", weight: "bold" }, 20)).toBe('700 20px "Georgia", serif');
    expect(fontOf({}, 10)).toMatch(/^600 10px "Archivo Variable"/);
  });

  it("has a readable label for every anchor", () => {
    for (const a of ANCHORS) expect(en.chat.local.anchor[a]).toBeTruthy();
  });
});

describe("canvas, shapes and text extras", () => {
  it("covers a fixed canvas by cropping at the anchor", () => {
    const p = plan([{ op: "canvas", width: 1080, height: 1350, fit: "cover", anchor: "left" }]);
    expect([p.width, p.height]).toEqual([1080, 1350]);
    expect(p.frame).toBeUndefined();
    expect(p.recipe.geometry.crop.x).toBe(0);
    expect(p.recipe.geometry.crop.w).toBeCloseTo((500 * 0.8) / 1000);
  });

  it("contains the whole image on a blurred or coloured background", () => {
    const p = plan([{ op: "canvas", width: 1080, height: 1920, fit: "contain" }]);
    expect([p.width, p.height]).toEqual([1080, 1920]);
    expect(p.frame).toEqual({ x: 0, y: 690, w: 1080, h: 540, background: "blur" });
    const c = plan([
      { op: "canvas", width: 1000, height: 1000, fit: "contain", background: "navy" },
    ]);
    expect(c.frame?.background).toBe("navy");
  });

  it("places shapes by anchor or position, with a clamped radius", () => {
    const p = plan([
      { op: "canvas", width: 1000, height: 1000 },
      {
        op: "shape",
        anchor: "bottom",
        w_pct: 100,
        h_pct: 30,
        gradient: { from: "transparent", to: "black" },
      },
      { op: "shape", x_pct: 10, y_pct: 20, w_pct: 10, h_pct: 4, fill: "red", radius_pct: 90 },
    ]);
    expect(p.draws[0]).toMatchObject({ kind: "shape", x: 0, y: 700, w: 1000, h: 300 });
    expect(p.draws[0]).toMatchObject({ gradient: { direction: "bottom" } });
    expect(p.draws[1]).toMatchObject({ x: 100, y: 200, w: 100, h: 40, r: 20 });
  });

  it("shrinks text to fit, upper-cases it and spaces letters", () => {
    const long = "A long headline that needs several lines";
    const big = plan([{ op: "text", text: long, size_pct: 20, max_width_pct: 50 }], 1000, 1000);
    const fit = plan(
      [{ op: "text", text: long, size_pct: 20, max_width_pct: 50, fit: true, max_height_pct: 20 }],
      1000,
      1000,
    );
    const a = big.draws[0] as TextDraw;
    const b = fit.draws[0] as TextDraw;
    expect(b.size).toBeLessThan(a.size);
    expect(b.lines.length * b.size * 1.2).toBeLessThanOrEqual(200.5);
    const up = plan([{ op: "text", text: "hi", uppercase: true, letter_spacing: 0.1 }], 1000, 1000)
      .draws[0] as TextDraw;
    expect(up.lines[0]?.text).toBe("HI");
    expect(up.spacing).toBeCloseTo(6);
  });

  it("gives the core an even video size and the crop in source pixels", () => {
    const cover = plan([{ op: "canvas", width: 1080, height: 1920 }], 1920, 1080);
    expect(videoSpec(cover, 1920, 1080)).toMatchObject({ width: 1080, height: 1920 });
    expect(videoSpec(cover, 1920, 1080).crop?.w).toBeCloseTo(607.5);
    const contain = plan([{ op: "canvas", width: 1081, height: 1921, fit: "contain" }], 1920, 1080);
    const s = videoSpec(contain, 1920, 1080);
    expect([s.width, s.height, s.crop, s.background]).toEqual([1080, 1920, undefined, "blur"]);
    expect(VIDEO_OPS).toEqual(["canvas", "shape", "overlay_image", "text"]);
  });

  it("scales a plan for previews", () => {
    const p = plan([{ op: "text", text: "x", size_pct: 10 }], 1000, 1000);
    const half = scalePlan(p, 0.5);
    expect([half.width, (half.draws[0] as TextDraw).size]).toEqual([500, 50]);
    expect((half.draws[0] as TextDraw).font).toContain("50px");
  });

  it("places free design layers: offsets, rotation, boxes, masks, lines, italic, max lines", () => {
    const p = plan(
      [
        {
          op: "text",
          id: "headline",
          text: "Hi",
          x_pct: 50,
          y_pct: 50,
          offset_y_pct: -10,
          rotation: -5,
          italic: true,
          opacity: 0.5,
        },
        {
          op: "overlay_image",
          id: "photo",
          asset: "p",
          x_pct: 50,
          y_pct: 50,
          width_pct: 40,
          height_pct: 40,
          fit: "cover",
          mask: "circle",
          border: "white",
          rotation: 3,
        },
        {
          op: "shape",
          id: "rule",
          kind: "line",
          anchor: "bottom",
          w_pct: 50,
          h_pct: 0,
          stroke: "white",
        },
        { op: "text", id: "body", text: "aa bb cc dd", max_lines: 2, max_width_pct: 1.2 },
      ],
      1000,
      1000,
      { p: { w: 200, h: 100 } },
    );
    const t = p.draws[0] as TextDraw;
    // 60 px text: block 60 wide, 72 high, centred at 500/500, then 100 px up.
    expect(t.block).toEqual({ x: 470, y: 364, w: 60, h: 72 });
    expect([t.rotation, t.opacity, t.id]).toEqual([-5, 0.5, "headline"]);
    expect(t.font).toMatch(/^italic 600 60px/);
    const img = p.draws[1] as ImageDraw;
    expect([img.x, img.y, img.w, img.h]).toEqual([300, 300, 400, 400]);
    // Cover: the 2:1 image fills the 400 box at 800×400, centred and clipped.
    expect(img.img).toEqual({ x: 100, y: 300, w: 800, h: 400 });
    expect([img.circle, img.border?.color, img.rotation]).toEqual([true, "white", 3]);
    const line = p.draws[2] as ShapeDraw;
    expect([line.shape, line.h, line.stroke?.color]).toEqual(["line", 0, "white"]);
    const body = p.draws[3] as TextDraw;
    expect(body.lines.length).toBe(2);
    expect(body.lines[1]?.text.endsWith("…")).toBe(true);
    expect(body.cut).toBe(true);
  });

  it("reports overlaps, text outside the image, cut text and weak contrast", () => {
    const p = plan(
      [
        { op: "shape", id: "scrim", anchor: "bottom", w_pct: 100, h_pct: 40, fill: "black" },
        { op: "text", id: "headline", text: "Hello", anchor: "bottom" },
        { op: "overlay_image", id: "logo", asset: "l", anchor: "bottom", width_pct: 20 },
        { op: "text", id: "side", text: "x", x_pct: 100, y_pct: 50 },
      ],
      1000,
      1000,
      { l: { w: 100, h: 100 } },
    );
    const r = designReport(p, {
      headline: { fg: [255, 255, 255], bg: [250, 250, 250], spread: 0.3 },
    });
    expect([r.width, r.height]).toEqual([1000, 1000]);
    const by = Object.fromEntries(r.layers.map((l) => [l.id, l]));
    expect(by.headline?.overlaps).toEqual(["logo"]);
    expect(by.logo?.overlaps).toEqual(["headline"]);
    // Shapes are backgrounds: never reported as overlapping.
    expect(by.scrim?.overlaps).toBeUndefined();
    expect(by.headline?.contrast).toBe(1);
    expect(by.headline?.busy).toBe(true);
    expect(by.headline?.problems).toEqual([
      "weak contrast against the area behind it",
      "busy area behind the text",
    ]);
    expect(by.headline?.lines).toEqual(["Hello"]);
    expect(by.side?.problems).toContain("partly outside the image");
    expect(by.headline?.box_pct.w).toBe(15);
    expect(contrast([255, 255, 255], [0, 0, 0])).toBe(21);
  });
});
