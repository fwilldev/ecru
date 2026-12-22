import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseDocument, serializeDocument, newDocument, textLayer, textRect } from "../document";
import type { TextLayer } from "../document";
import { textDraw, type TextOp } from "../localEdit";
import { project } from "../compositor/perspective";
import { layoutText, toRich, type Metrics } from "./layout";
import { applyStyle, cleanText, pieces, retype, splice, styleAt } from "./style";
import {
  convertText,
  editText,
  frameToCanvas,
  hugText,
  layerQuad,
  layoutOf,
  makeText,
  resizeBox,
  scaleText,
  setMetrics,
  setTextFields,
  textAt,
  unhugText,
} from "./layer";

/** Every character is half its size wide; the baseline sits 0.8 em under the top. */
const px = (font: string) => Number(/([\d.]+)px/.exec(font)?.[1]);
const m: Metrics = {
  width: (font, s) => [...s].length * px(font) * 0.5,
  top: (font) => px(font) * 0.8,
};
const W = 1000;
const H = 1000;
const op = (o: Partial<TextOp>): TextOp => ({ op: "text", text: "", size_pct: 10, ...o });
const point = (text: string, o: Partial<TextOp> = {}) =>
  op({ text, point: true, align: "left", ...o });
const near = (a: number[], b: number[]) =>
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i] as number, 3));

beforeAll(() => setMetrics(m));
afterAll(() => setMetrics(null));

describe("style runs", () => {
  const o = applyStyle(op({ text: "one two three" }), 4, 7, { weight: 800, color: "red" });

  it("restyles a word and joins equal neighbours", () => {
    expect(o.runs).toEqual([{ start: 4, end: 7, weight: 800, color: "red" }]);
    expect(applyStyle(o, 7, 9, { weight: 800, color: "red" }).runs).toEqual([
      { start: 4, end: 9, weight: 800, color: "red" },
    ]);
    expect(applyStyle(o, 4, 7, { weight: 600, color: "white" }).runs).toBeUndefined();
    expect(pieces(o).map((p) => [p.start, p.end])).toEqual([
      [0, 4],
      [4, 7],
      [7, 13],
    ]);
  });

  it("a change of the whole text replaces that field in the runs only", () => {
    const all = applyStyle(o, 0, 0, { color: "blue" });
    expect(all.color).toBe("blue");
    expect(all.runs).toEqual([{ start: 4, end: 7, weight: 800 }]);
    const bigger = applyStyle(applyStyle(o, 0, 3, { size_pct: 20 }), 0, 13, (s) => ({
      size_pct: s.size_pct * 2,
    }));
    expect([0, 4, 9].map((i) => styleAt(bigger, i).size_pct)).toEqual([40, 20, 20]);
    expect(styleAt(bigger, 5).weight).toBe(800);
  });

  it("typing keeps the runs: inside, behind, before and over them", () => {
    expect(splice(o, 5, 5, "xx").runs?.[0]).toMatchObject({ start: 4, end: 9 });
    expect(splice(o, 7, 7, "!").runs?.[0]).toMatchObject({ start: 4, end: 8 });
    expect(splice(o, 4, 4, "!").runs?.[0]).toMatchObject({ start: 5, end: 8 });
    expect(splice(o, 0, 4, "").runs?.[0]).toMatchObject({ start: 0, end: 3 });
    expect(splice(o, 2, 5, "Z").runs?.[0]).toMatchObject({ start: 3, end: 5 });
    expect(splice(o, 4, 7, "").runs).toBeUndefined();
    expect(splice(o, 5, 13, "new")).toMatchObject({
      text: "one tnew",
      runs: [{ start: 4, end: 8 }],
    });
  });

  it("finds the typed edit from the caret", () => {
    const a = applyStyle(op({ text: "aaa" }), 2, 3, { italic: true });
    expect(retype(a, "aaaa", 1).runs?.[0]).toMatchObject({ start: 3, end: 4 });
    expect(retype(a, "aaaa", 4).runs?.[0]).toMatchObject({ start: 2, end: 4 });
  });

  it("cleans what chat, MCP and files bring", () => {
    const c = cleanText(
      op({
        text: "Big sale today",
        h_scale: 99999,
        underline: "yes" as unknown as boolean,
        runs: [
          { match: "sale", color: "red", size_pct: 20 },
          { start: 5, end: 2, italic: true },
          { start: 10, end: 99, italic: true },
          null,
        ] as unknown as TextOp["runs"],
      }),
    );
    expect(c.h_scale).toBe(1000);
    expect(c).not.toHaveProperty("underline");
    expect(c.runs).toEqual([
      { start: 4, end: 8, color: "red", size_pct: 20 },
      { start: 10, end: 14, italic: true },
    ]);
  });
});

describe("text layout", () => {
  it("point text wraps only at line breaks", () => {
    const l = layoutText(point("a long line without a box\nx"), W, H, m);
    expect(l.lines).toHaveLength(2);
    expect(l.block.w).toBe(25 * 50);
    expect(l.block.h).toBeCloseTo(240);
  });

  it("a box wraps, breaks long words, aligns, justifies and hides what does not fit", () => {
    const o = op({ text: "aa bb cc abcdefghijkl", box_w_pct: 30 });
    const l = layoutText(o, W, H, m);
    expect(l.lines.map((x) => o.text.slice(x.start, x.end))).toEqual([
      "aa bb",
      "cc",
      "abcdef",
      "ghijkl",
    ]);
    const just = layoutText({ ...o, align: "justify" }, W, H, m);
    expect(just.lines[0]).toMatchObject({ w: 300, extra: 50 });
    expect(just.lines[3]?.extra).toBe(0);
    const right = layoutText({ ...o, align: "right" }, W, H, m);
    expect((right.lines[1]?.x ?? 0) + (right.lines[1]?.w ?? 0)).toBeCloseTo(right.block.x + 300);
    const small = layoutText({ ...o, box_h_pct: 25 }, W, H, m);
    expect(small.overflow).toBe(true);
    expect(small.lines.map((x) => x.hidden)).toEqual([false, false, true, true]);
    const low = layoutText({ ...o, box_h_pct: 100, valign: "bottom" }, W, H, m);
    expect((low.lines[3]?.y ?? 0) + 120).toBeCloseTo(low.block.y + 1000);
  });

  it("caret and hit test agree, with spacing, wide letters and capitals that grow", () => {
    const o = point("Straße ok", { uppercase: true, letter_spacing: 0.1, h_scale: 150 });
    const l = layoutText(o, W, H, m);
    for (let i = 0; i <= o.text.length; i++) {
      const c = l.caret(i);
      expect(l.indexAt(c.x, c.y + 10)).toBe(i);
    }
    expect(l.glyphs.map((g) => g.text).join("")).toBe("STRASSEOK");
    // ß became two letters: its advance is twice as wide.
    expect(l.caret(5).x - l.caret(4).x).toBeCloseTo(2 * (l.caret(4).x - l.caret(3).x));
  });

  it("the caret does not stop inside an emoji", () => {
    const o = point("a👩‍👩‍👧b");
    const l = layoutText(o, W, H, m);
    const stops = new Set<number>();
    for (let x = l.block.x; x <= l.block.x + l.block.w; x += 5) stops.add(l.indexAt(x, 500));
    expect([...stops]).toEqual([0, 1, 9, 10]);
  });

  it("mixed sizes share a baseline and the biggest sets the line height", () => {
    const o = applyStyle(point("ab cd"), 3, 5, { size_pct: 20 });
    const l = layoutText(o, W, H, m);
    expect(l.lines[0]?.h).toBe(240);
    expect(new Set(l.glyphs.map((g) => g.y)).size).toBe(1);
  });

  it("local-edit text turned into editor text lands on the same pixels", () => {
    for (const o of [
      op({ text: "Hello there", x_pct: 40, y_pct: 30 }),
      op({
        text: "a fairly long line that has to wrap",
        anchor: "bottom-right",
        max_width_pct: 50,
      }),
      op({
        text: "left  and wrapped text",
        anchor: "top-left",
        max_width_pct: 40,
        background: "black",
      }),
      op({ text: "shrinks to fit the width", fit: true, max_width_pct: 60, max_height_pct: 15 }),
      op({ text: "spaced", letter_spacing: 0.2, align: "center" }),
    ]) {
      const old = textDraw(o, W, H, m.width);
      const l = layoutText(toRich(o, W, H, m), W, H, m);
      expect(l.lines).toHaveLength(old.lines.length);
      old.lines.forEach((want, i) => {
        const line = l.lines[i];
        const u = old.align === "left" ? 0 : old.align === "right" ? 1 : 0.5;
        near([(line?.x ?? 0) + (line?.w ?? 0) * u], [want.x]);
        near([line?.baseline ?? 0], [want.y + old.size * 0.8]);
      });
    }
  });
});

describe("text layers", () => {
  const at = { x: 420, y: 610, scaleX: 1, scaleY: 1, rotation: 30, flipH: false, flipV: false };
  const layer = (o: TextOp): TextLayer => ({ ...textLayer("t", o, W, H), transform: at });
  const onCanvas = (l: TextLayer, i: number) => {
    const line = layoutOf(l).lines[0];
    return project(frameToCanvas(l), layoutOf(l).caret(i).x, line?.baseline ?? 0);
  };

  it("hugging the text moves nothing", () => {
    const l = layer(point("Hello", { x_pct: 30, y_pct: 40 }));
    const tight = hugText(l);
    near(onCanvas(tight, 3), onCanvas(l, 3));
    expect(textRect(tight).w).toBeLessThan(500);
    near(onCanvas(unhugText(tight), 3), onCanvas(l, 3));
    near(layerQuad(tight).flat(), layerQuad(l).flat());
  });

  it("an old layer's scale and rotation move into the text", () => {
    const l = layer(op({ text: "Hello", rotation: 20 }));
    l.transform = { ...at, scaleX: 2, scaleY: 2 };
    const tight = hugText(l);
    expect(tight.transform).toMatchObject({ scaleX: 1, scaleY: 1, rotation: 50 });
    expect(tight.text.size_pct).toBe(20);
    near(layerQuad(tight).flat(), layerQuad(l).flat());
  });

  it("typing keeps the aligned edge, in a turned and in a distorted layer", () => {
    for (const quad of [
      undefined,
      [
        [0, 0],
        [1100, 80],
        [900, 1000],
        [0, 900],
      ] as [number, number][],
    ]) {
      const l = layer(point("Hello"));
      if (quad) l.transform = { ...at, quad };
      const a = editText(l, (o) => splice(o, 5, 5, " world"));
      near(onCanvas(a, 0), onCanvas(l, 0));
      near(onCanvas(a, 5), onCanvas(l, 5));
      const r = editText(layer(point("Hello", { align: "right" })), (o) => splice(o, 0, 0, "Oh "));
      near(onCanvas(r, 8), onCanvas(layer(point("Hello", { align: "right" })), 5));
    }
  });

  it("a corner drag sets the font size with the opposite corner fixed", () => {
    const l = hugText(layer(point("Hello")));
    const q = layerQuad(l);
    const [a, c] = [q[0] as [number, number], q[2] as [number, number]];
    const big = scaleText(l, 2, [a[0] + 2 * (c[0] - a[0]), a[1] + 2 * (c[1] - a[1])], false);
    expect(big.text.size_pct).toBeCloseTo(20);
    near(layerQuad(big)[0] as [number, number], a);
    expect(big.transform.scaleX).toBe(1);
  });

  it("box handles resize the box, not the letters", () => {
    const l = hugText(layer(op({ text: "aa bb cc", box_w_pct: 40 })));
    const q = layerQuad(l);
    const [tl, tr] = [q[0] as [number, number], q[1] as [number, number]];
    const half: [number, number] = [(tl[0] + tr[0]) / 2, (tl[1] + tr[1]) / 2];
    const slim = resizeBox(l, "e", half);
    expect(slim.text.box_w_pct).toBeCloseTo(20);
    expect(slim.text.size_pct).toBe(10);
    expect(slim.text.box_h_pct).toBeUndefined();
    expect(layoutOf(slim).lines).toHaveLength(3);
    near(layerQuad(slim)[0] as [number, number], tl);
  });

  it("box ↔ point keeps lines and styles", () => {
    const o = applyStyle(op({ text: "aa bb cc", box_w_pct: 30 }), 6, 8, { italic: true });
    const p = convertText(layer(o));
    expect(p.text).toMatchObject({ text: "aa bb\ncc", point: true, runs: [{ start: 6, end: 8 }] });
    near(onCanvas(p, 0), onCanvas(layer(o), 0));
    const back = convertText(p);
    expect(back.text.point).toBeUndefined();
    expect(layoutOf(back).lines).toHaveLength(2);
  });

  it("starts a new text with its first baseline where the click was", () => {
    const l = makeText(point(""), W, H, [200, 300]);
    near(onCanvas(l, 0), [200, 300]);
    expect(textAt([l], [201, 280], null, 4)?.id).toBe(l.id);
    expect(textAt([l], [600, 280], null, 4)).toBeNull();
  });

  it("chat fields: old text stays local-edit text, new ones make it editor text", () => {
    const l = textLayer("t", op({ text: "Hi", anchor: "top" }), W, H);
    const plain = setTextFields(l, { color: "red" }, cleanText);
    expect(plain.block).toBeUndefined();
    expect(plain.text).toEqual({ ...l.text, color: "red" });
    const rich = setTextFields(l, { underline: true, x_pct: 25, y_pct: 75 }, cleanText);
    const b = layoutOf(rich).block;
    near(project(frameToCanvas(rich), b.x + b.w / 2, b.y + b.h / 2), [250, 750]);
    expect(layoutOf(rich).rules).toHaveLength(1);
  });

  it("documents keep text layers; older ones read back as they are", () => {
    const old = textLayer("t", op({ text: "Hi", anchor: "top" }), W, H);
    const now = hugText(textLayer("u", applyStyle(point("Hello"), 0, 2, { strike: true }), W, H));
    const doc = { ...newDocument("a", W, H), layers: [old, now] };
    expect(parseDocument(serializeDocument(doc))?.layers).toEqual([old, now]);
  });
});
