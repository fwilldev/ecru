import { describe, expect, it } from "vitest";
import { adjustmentLayer, newDocument } from "./document";
import { defaultAdjustment } from "./adjustments";
import { quickAdjustLayer, setQuickAdjust, type Ctx } from "./actions";
import { EdStore, initialState } from "./store";

const ctx = (doc = newDocument("s", 100, 80)): Ctx => ({
  store: new EdStore(initialState("d", doc)),
  comp: {} as Ctx["comp"],
  pixels: {} as Ctx["pixels"],
  name: (key, n) => `${key}${n ? `:${n}` : ""}`,
});

describe("quick adjust", () => {
  it("creates one Basic adjustment layer on top on the first move and keeps the active layer", () => {
    const c = ctx();
    const active = c.store.s.active;
    setQuickAdjust(c, { saturation: 20 }, "quick:saturation");
    setQuickAdjust(c, { saturation: 35 }, "quick:saturation");
    const layers = c.store.s.doc.layers;
    expect(layers).toHaveLength(2);
    const top = layers[1];
    expect(
      top?.kind === "adjustment" && top.adjust.type === "basic" && top.adjust.adjust.saturation,
    ).toBe(35);
    expect(c.store.s.active).toBe(active);
    // One drag is one undo step that removes the layer again.
    expect(c.store.s.history).toHaveLength(2);
    c.store.undo();
    expect(c.store.s.doc.layers).toHaveLength(1);
  });

  it("edits the topmost unmasked Basic layer and skips masked or other adjustments", () => {
    const d = newDocument("s", 100, 80);
    const basic = adjustmentLayer("A", defaultAdjustment("basic"), 100, 80);
    const masked = {
      ...adjustmentLayer("B", defaultAdjustment("basic"), 100, 80),
      mask: {
        ref: { file: "m" },
        x: 0,
        y: 0,
        w: 100,
        h: 80,
        enabled: true,
        invert: false,
        feather: 0,
        density: 1,
        linked: true,
      },
    };
    const curves = adjustmentLayer("C", defaultAdjustment("curves"), 100, 80);
    const doc = { ...d, layers: [...d.layers, basic, masked, curves] };
    expect(quickAdjustLayer(doc)?.id).toBe(basic.id);
    const c = ctx(doc);
    setQuickAdjust(c, { contrast: 10 }, null);
    expect(c.store.s.doc.layers).toHaveLength(4);
    const edited = c.store.s.doc.layers.find((l) => l.id === basic.id);
    expect(
      edited?.kind === "adjustment" &&
        edited.adjust.type === "basic" &&
        edited.adjust.adjust.contrast,
    ).toBe(10);
  });
});
