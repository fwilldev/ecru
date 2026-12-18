import { describe, expect, it } from "vitest";
import { fromLocalOps, fromRecipe, placeOf } from "./legacy";
import { outToSrc, outputSize, apply } from "./geometry";
import { defaultRecipe, type Recipe } from "./recipe";
import type { LocalOp } from "./localEdit";
import { parseStoredEdit } from "./save";

const measure = (_font: string, s: string) => s.length * 10;

describe("recipe v1 → document", () => {
  it("an untouched recipe is the source alone at identity", () => {
    const d = fromRecipe(defaultRecipe(), "src", 400, 300);
    expect([d.width, d.height]).toEqual([400, 300]);
    expect(d.layers).toHaveLength(1);
    const bg = d.layers[0];
    expect(bg?.transform).toMatchObject({
      x: 200,
      y: 150,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      flipH: false,
    });
  });

  it("places the source exactly where the classic geometry samples it", () => {
    const recipe: Recipe = {
      ...defaultRecipe(),
      adjust: { ...defaultRecipe().adjust, exposure: 1 },
      geometry: {
        rotate: 90,
        flipH: true,
        flipV: false,
        straighten: 7,
        crop: { x: 0.1, y: 0.2, w: 0.6, h: 0.5 },
        aspect: "free",
      },
    };
    const [W, H] = outputSize(400, 300, recipe.geometry);
    const d = fromRecipe(recipe, "src", 400, 300);
    expect([d.width, d.height]).toEqual([W, H]);
    expect(d.layers.map((l) => l.kind)).toEqual(["raster", "adjustment"]);
    const bg = d.layers[0];
    if (!bg || bg.kind !== "raster") throw new Error("raster");
    const m = outToSrc(400, 300, recipe.geometry);
    for (const [x, y] of [
      [0, 0],
      [W, 0],
      [W / 2, H / 3],
      [W, H],
    ] as const) {
      const [u, v] = apply(m, x, y);
      const [px, py] = placeOf(bg, u * 400, v * 300);
      expect(px).toBeCloseTo(x, 6);
      expect(py).toBeCloseTo(y, 6);
    }
  });
});

describe("chat design → document", () => {
  it("keeps the canvas size, the adjustment and the layers in op order", () => {
    const ops: LocalOp[] = [
      { op: "adjust", contrast: 20 },
      { op: "canvas", width: 1080, height: 1920, fit: "contain", background: "navy" },
      { op: "shape", w_pct: 100, h_pct: 20, anchor: "bottom", fill: "black", opacity: 0.5 },
      { op: "text", text: "Hello", anchor: "bottom" },
      { op: "overlay_image", asset: "logo1", width_pct: 20, mask: "circle" },
    ];
    const d = fromLocalOps(ops, "src", 1600, 900, { logo1: { w: 200, h: 100 } }, measure);
    expect([d.width, d.height]).toEqual([1080, 1920]);
    expect(d.layers.map((l) => `${l.kind}:${l.name}`)).toEqual([
      "shape:Background colour",
      "raster:Image",
      "adjustment:Adjustments",
      "shape:shape 3",
      "text:Hello",
      "raster:overlay_image 5",
    ]);
    const img = d.layers[1];
    if (!img || img.kind !== "raster") throw new Error("raster");
    // Contained: the 16:9 source spans the width, centred vertically.
    const [x0, y0] = placeOf(img, 0, 0);
    const [x1, y1] = placeOf(img, 1600, 900);
    expect(x0).toBeCloseTo(0);
    expect(x1).toBeCloseTo(1080);
    expect(y0 + y1).toBeCloseTo(1920);
    expect(d.layers[2]?.clip).toBe(true);
    const logo = d.layers[5];
    expect(logo?.kind === "raster" && logo.look?.circle).toBe(true);
  });
});

describe("stored edits", () => {
  it("tell recipes, documents and chat designs apart", () => {
    expect(parseStoredEdit(JSON.stringify({ v: 2, kind: "document", doc: "d1" }))).toEqual({
      kind: "document",
      doc: "d1",
    });
    expect(parseStoredEdit(JSON.stringify({ v: 1, adjust: { exposure: 1 } }))?.kind).toBe("recipe");
    expect(
      parseStoredEdit(
        undefined,
        JSON.stringify({ v: 1, kind: "local_edit", ops: [{ op: "text" }] }),
      ),
    ).toEqual({
      kind: "local",
      ops: [{ op: "text" }],
    });
    expect(parseStoredEdit("not json")).toBeNull();
    expect(parseStoredEdit()).toBeNull();
  });
});
