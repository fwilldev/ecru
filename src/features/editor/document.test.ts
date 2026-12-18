import { describe, expect, it } from "vitest";
import {
  cropDocument,
  flatten,
  groupLayers,
  moveLayer,
  newDocument,
  parseDocument,
  rasterLayer,
  turnDocument,
  turnMaskRect,
  ungroup,
  pixelRefs,
  type EditorDocument,
} from "./document";
import { corners } from "./compositor/transform";

const doc3 = (): EditorDocument => {
  const d = newDocument("src1", 100, 50);
  return {
    ...d,
    layers: [
      ...d.layers,
      { ...rasterLayer("A", { file: "a" }, 10, 10), id: "a" },
      { ...rasterLayer("B", { file: "b" }, 10, 10), id: "b" },
    ],
  };
};

const ids = (d: EditorDocument) => flatten(d.layers).map((r) => r.layer.id);

describe("parseDocument", () => {
  it("fills defaults, clamps, drops unknown keys and bad layers", () => {
    const d = parseDocument(
      JSON.stringify({
        v: 2,
        width: 99999,
        height: 20,
        extra: true,
        layers: [
          {
            kind: "raster",
            id: "bg",
            pixels: { asset: "a1" },
            w: 20,
            h: 20,
            opacity: 7,
            blend: "nope",
            junk: 1,
          },
          { kind: "raster", id: "bg", pixels: { file: "f.png" }, w: 5, h: 5 },
          { kind: "raster", pixels: { asset: "../x" }, w: 5, h: 5 },
          { kind: "adjustment", adjust: { type: "levels", gamma: 50 } },
          { kind: "text", text: { text: "hi", size_pct: 5 } },
          { kind: "video" },
        ],
      }),
    );
    expect(d).not.toBeNull();
    if (!d) return;
    expect(d.width).toBe(8192);
    expect(d.layers.map((l) => l.kind)).toEqual(["raster", "raster", "adjustment", "text"]);
    const [a, b, adj, text] = d.layers;
    expect(a?.opacity).toBe(1);
    expect(a?.blend).toBe("normal");
    expect(a && "junk" in a).toBe(false);
    expect(b?.id).not.toBe("bg");
    expect(adj?.kind === "adjustment" && adj.adjust.type === "levels" && adj.adjust.gamma).toBe(
      9.99,
    );
    expect(text?.kind === "text" && text.text.op).toBe("text");
    expect(parseDocument("nope")).toBeNull();
    expect(parseDocument({ layers: "x" })).toBeNull();
  });

  it("round-trips a document", () => {
    const d = doc3();
    expect(parseDocument(JSON.stringify(d))).toEqual(d);
    expect(pixelRefs(d)).toEqual([{ asset: "src1" }, { file: "a" }, { file: "b" }]);
  });
});

describe("layer tree", () => {
  it("moves layers within and between lists, never into themselves", () => {
    const d = doc3();
    expect(ids(moveLayer(d, "background", null, 3))).toEqual(["background", "b", "a"]);
    expect(ids(moveLayer(d, "b", null, 0))).toEqual(["a", "background", "b"]);
    const g = groupLayers(d, ["a", "b"], "G");
    const gid = g.layers[1]?.id ?? "";
    expect(g.layers.map((l) => l.kind)).toEqual(["raster", "group"]);
    expect(ids(g)).toEqual([gid, "b", "a", "background"]);
    expect(moveLayer(g, gid, gid, 0)).toBe(g);
    const out = moveLayer(g, "a", null, 0);
    expect(ids(out)).toEqual([gid, "b", "background", "a"]);
    expect(ids(ungroup(g, gid))).toEqual(["b", "a", "background"]);
  });

  it("crops by shifting layers and masks; the canvas may grow", () => {
    const d = doc3();
    const withMask: EditorDocument = {
      ...d,
      layers: d.layers.map((l) =>
        l.id === "a"
          ? {
              ...l,
              mask: {
                ref: { file: "m" },
                x: 0,
                y: 0,
                w: 100,
                h: 50,
                enabled: true,
                invert: false,
                feather: 0,
                density: 1,
                linked: true,
              },
            }
          : l,
      ),
    };
    const c = cropDocument(withMask, { x: -10, y: 5, w: 130, h: 40 });
    expect([c.width, c.height]).toEqual([130, 40]);
    expect(c.layers[0]?.transform.x).toBe(60);
    expect(c.layers[0]?.transform.y).toBe(20);
    expect(c.layers[1]?.mask).toMatchObject({ x: 10, y: -5 });
  });

  it("turns the canvas: a quarter turn maps corners onto the turned canvas", () => {
    const d = newDocument("s", 100, 50);
    const t = turnDocument(d, "cw");
    expect([t.width, t.height]).toEqual([50, 100]);
    const bg = t.layers[0];
    if (!bg || bg.kind !== "raster") throw new Error("raster");
    const pts = corners(bg.transform, bg.w, bg.h).map(([x, y]) => [
      Math.round(x) + 0,
      Math.round(y) + 0,
    ]);
    // The source's top-left ends at the top-right after a clockwise turn.
    expect(pts[0]).toEqual([50, 0]);
    const f = turnDocument(d, "h");
    const fb = f.layers[0];
    if (!fb || fb.kind !== "raster") throw new Error("raster");
    expect(corners(fb.transform, fb.w, fb.h)[0]?.map((v) => Math.round(v) + 0)).toEqual([100, 0]);
    expect(turnMaskRect({ x: 10, y: 5, w: 20, h: 10 }, 100, 50, "cw")).toEqual({
      x: 35,
      y: 10,
      w: 10,
      h: 20,
    });
    expect(turnMaskRect({ x: 10, y: 5, w: 20, h: 10 }, 100, 50, "h")).toEqual({
      x: 70,
      y: 5,
      w: 20,
      h: 10,
    });
  });
});
