import { describe, expect, it } from "vitest";
import {
  convex,
  contentToCanvas,
  dragQuad,
  inv,
  mul,
  project,
  rectQuad,
  squareToQuad,
} from "./compositor/perspective";
import { corners } from "./compositor/transform";
import { dab, isIdentity, newField, sample } from "./tools/liquify";
import { applyDab, dabWeight, heal, lowPass, rangeWeight, tonePixel } from "./tools/retouch";
import {
  alignBoxes,
  distributeBoxes,
  gridTargets,
  guideTargets,
  snapPoint,
  unionBox,
} from "./tools/layout";
import { snapBox } from "./compositor/transform";
import {
  cropDocument,
  defaultEffect,
  identity,
  parseDocument,
  pixelRefs,
  rasterLayer,
  turnDocument,
  type EditorDocument,
} from "./document";
import { parsePresets } from "./userPresets";
import { exportSize } from "./panels/ExportDialog";
import { batchDocument } from "./panels/BatchDialog";
import { effectReach } from "./compositor/compositor";

const close = (a: number[], b: number[], eps = 1e-6) =>
  a.every((v, i) => Math.abs(v - (b[i] as number)) < eps);

describe("perspective", () => {
  it("maps the unit square onto any quad", () => {
    const q: [number, number][] = [
      [10, 5],
      [90, 0],
      [100, 80],
      [0, 70],
    ];
    const H = squareToQuad(q);
    expect(close(project(H, 0, 0), q[0] as number[])).toBe(true);
    expect(close(project(H, 1, 0), q[1] as number[])).toBe(true);
    expect(close(project(H, 1, 1), q[2] as number[])).toBe(true);
    expect(close(project(H, 0, 1), q[3] as number[])).toBe(true);
    const back = mul(inv(H), H);
    expect(close(back, [1, 0, 0, 0, 1, 0, 0, 0, 1], 1e-9)).toBe(true);
  });

  it("a rectangle quad is the plain placement", () => {
    const t = { ...identity(200, 100), x: 300, y: 200, rotation: 30 };
    const plain = contentToCanvas(t, 200, 100);
    const quad = contentToCanvas({ ...t, quad: rectQuad(200, 100) }, 200, 100);
    for (const [x, y] of [
      [0, 0],
      [200, 0],
      [37, 81],
    ] as const)
      expect(close(project(plain, x, y), project(quad, x, y), 1e-6)).toBe(true);
    expect(corners({ ...t, quad: rectQuad(200, 100) }, 200, 100)).toEqual(corners(t, 200, 100));
  });

  it("distort moves one corner; perspective mirrors the neighbour; concave is refused", () => {
    const q = rectQuad(100, 100);
    expect(dragQuad(q, 1, [120, -10], "distort")?.[1]).toEqual([120, -10]);
    const p = dragQuad(q, 0, [20, 2], "perspective") as [number, number][];
    expect(p[0]).toEqual([20, 0]);
    expect(p[1]).toEqual([80, 0]);
    expect(p[3]).toEqual([0, 100]);
    expect(dragQuad(q, 0, [150, 150], "distort")).toBeNull();
    expect(convex(q)).toBe(true);
  });
});

describe("liquify field", () => {
  it("push moves the look along the stroke; reconstruct brings it back", () => {
    const f = newField(200, 200);
    expect(isIdentity(f)).toBe(true);
    dab(f, "push", [100, 100], 40, 1, [10, 0]);
    const [dx] = sample(f, 100, 100);
    // The centre now shows what was 10 px to the left.
    expect(dx).toBeCloseTo(-10, 0);
    expect(sample(f, 180, 180)).toEqual([0, 0]);
    for (let i = 0; i < 30; i++) dab(f, "reconstruct", [100, 100], 60, 1);
    expect(Math.abs(sample(f, 100, 100)[0])).toBeLessThan(0.5);
  });

  it("bloat samples nearer the centre, pucker farther out", () => {
    const b = newField(200, 200);
    dab(b, "bloat", [100, 100], 50, 1);
    const p = newField(200, 200);
    dab(p, "pucker", [100, 100], 50, 1);
    // Right of the centre: bloat looks left (towards the centre), pucker right.
    expect(sample(b, 120, 100)[0]).toBeLessThan(0);
    expect(sample(p, 120, 100)[0]).toBeGreaterThan(0);
  });

  it("keeps fields coarse", () => {
    const f = newField(8000, 4000);
    expect(f.w).toBe(1024);
    expect(f.h).toBe(512);
  });
});

describe("retouch maths", () => {
  it("brush weight: solid core, soft edge, nothing outside", () => {
    expect(dabWeight(0, 10, 0.5)).toBe(1);
    expect(dabWeight(4, 10, 0.5)).toBe(1);
    expect(dabWeight(8, 10, 0.5)).toBeGreaterThan(0);
    expect(dabWeight(8, 10, 0.5)).toBeLessThan(1);
    expect(dabWeight(10, 10, 0.5)).toBe(0);
  });

  it("dodge lightens, burn darkens, sponge (de)saturates", () => {
    const mid: [number, number, number] = [120, 100, 90];
    expect(tonePixel(mid, "dodge", 0.5, "midtones", false)[0]).toBeGreaterThan(120);
    expect(tonePixel(mid, "burn", 0.5, "midtones", false)[0]).toBeLessThan(120);
    const grey = tonePixel([200, 100, 50], "sponge", 1, "midtones", false);
    expect(Math.max(...grey) - Math.min(...grey)).toBeLessThan(1);
    const sat = tonePixel([150, 100, 80], "sponge", 0.5, "midtones", true);
    expect(sat[0] - sat[2]).toBeGreaterThan(70);
    expect(rangeWeight(0.05, "shadows")).toBeGreaterThan(rangeWeight(0.95, "shadows"));
    expect(rangeWeight(0.95, "highlights")).toBeGreaterThan(rangeWeight(0.05, "highlights"));
  });

  it("a dab stays inside its radius and the selection", () => {
    const w = 20;
    const data = new Uint8ClampedArray(w * w * 4).fill(128);
    const sel = new Uint8ClampedArray(w * w);
    for (let y = 0; y < w; y++) for (let x = 0; x < 10; x++) sel[y * w + x] = 255;
    applyDab(
      { data, w, h: w },
      10,
      10,
      6,
      { mode: "dodge", strength: 1, hardness: 1, range: "midtones", saturate: false },
      sel,
    );
    expect(data[(10 * w + 8) * 4]).toBeGreaterThan(128);
    expect(data[(10 * w + 12) * 4]).toBe(128);
    expect(data[(0 * w + 0) * 4]).toBe(128);
  });

  it("blur evens out an edge; sharpen raises its contrast", () => {
    const w = 10;
    const make = () => {
      const d = new Uint8ClampedArray(w * w * 4);
      for (let i = 0; i < w * w; i++) {
        const v = i % w < 5 ? 0 : 255;
        d.set([v, v, v, 255], i * 4);
      }
      return d;
    };
    const o = { strength: 1, hardness: 1, range: "midtones" as const, saturate: false };
    const b = make();
    applyDab({ data: b, w, h: w }, 5, 5, 3, { ...o, mode: "blur" });
    expect(b[(5 * w + 4) * 4]).toBeGreaterThan(0);
    const s = make();
    applyDab({ data: s, w, h: w }, 5, 5, 3, { ...o, mode: "sharpen" });
    expect(s[(5 * w + 5) * 4]).toBe(255);
  });

  it("healing keeps the source's texture and takes the destination's light", () => {
    const w = 16;
    const src = new Uint8ClampedArray(w * w * 4);
    const dst = new Uint8ClampedArray(w * w * 4);
    for (let i = 0; i < w * w; i++) {
      const tex = (i % 2) * 20;
      src.set([60 + tex, 60 + tex, 60 + tex, 255], i * 4);
      dst.set([180, 180, 180, 255], i * 4);
    }
    const none = heal(src, dst, new Uint8ClampedArray(w * w), w, w, 6);
    expect([...none]).toEqual([...dst]);
    const out = heal(src, dst, new Uint8ClampedArray(w * w).fill(255), w, w, 6);
    const c = (8 * w + 8) * 4;
    const mean = ((out[c] as number) + (out[c + 4] as number)) / 2;
    expect(mean).toBeGreaterThan(160);
    expect(Math.abs((out[c + 4] as number) - (out[c] as number))).toBeGreaterThan(10);
    expect(lowPass(dst, w, w, 2)[0]).toBeCloseTo(180, 3);
  });
});

describe("layout", () => {
  const boxes = [
    { x: 0, y: 0, w: 10, h: 10 },
    { x: 50, y: 20, w: 20, h: 10 },
    { x: 200, y: 40, w: 10, h: 30 },
  ];
  it("aligns to the joint bounds or a target box", () => {
    expect(alignBoxes(boxes, "left", unionBox(boxes))).toEqual([
      [0, 0],
      [-50, 0],
      [-200, 0],
    ]);
    expect(alignBoxes([boxes[0]!], "hcenter", { x: 0, y: 0, w: 100, h: 100 })).toEqual([[45, 0]]);
    expect(alignBoxes(boxes, "bottom", unionBox(boxes))[0]).toEqual([0, 60]);
  });

  it("distributes centres evenly, keeping the outer two", () => {
    const d = distributeBoxes(boxes, "horizontal");
    expect(d[0]).toEqual([0, 0]);
    expect(d[2]).toEqual([0, 0]);
    // Centres 5 and 205: the middle one moves to 105.
    expect(d[1]).toEqual([45, 0]);
    expect(distributeBoxes(boxes.slice(0, 2), "vertical")).toEqual([
      [0, 0],
      [0, 0],
    ]);
  });

  it("snaps to guides and the grid", () => {
    const targets = [
      ...guideTargets([{ axis: "x", at: 100 }]),
      ...gridTargets({ x: 30, y: 30, w: 10, h: 10 }, 32),
    ];
    const r = snapBox({ x: 97, y: 31, w: 10, h: 10 }, targets, 4);
    // The centre (102) is nearer the guide than the left edge (97).
    expect(r.dx).toBe(-2);
    expect(r.dy).toBe(1);
    expect(snapPoint([98, 63], targets, 4)).toEqual([100, 64]);
  });
});

describe("document v2", () => {
  const base = (): EditorDocument => ({
    v: 2,
    width: 400,
    height: 300,
    seed: 1,
    layers: [
      {
        ...rasterLayer("A", { file: "a" }, 100, 100),
        id: "a",
        effects: [{ ...defaultEffect("drop_shadow"), distance: 20 }],
        liquify: { file: "a.liq", w: 50, h: 50 },
        transform: { ...identity(100, 100), quad: rectQuad(100, 100) },
        mask: {
          ref: { file: "a.mask" },
          x: 0,
          y: 0,
          w: 400,
          h: 300,
          enabled: true,
          invert: false,
          feather: 0,
          density: 1,
          linked: false,
        },
      },
    ],
    guides: [
      { axis: "x", at: 100 },
      { axis: "y", at: 50 },
    ],
  });

  it("round-trips effects, quads, liquify, guides and links; drops junk", () => {
    const d = parseDocument(JSON.stringify(base())) as EditorDocument;
    const l = d.layers[0]!;
    expect(d.v).toBe(2);
    expect(l.effects?.[0]?.distance).toBe(20);
    expect(l.liquify).toEqual({ file: "a.liq", w: 50, h: 50 });
    expect(l.transform.quad).toHaveLength(4);
    expect(l.mask?.linked).toBe(false);
    expect(d.guides).toHaveLength(2);
    expect(pixelRefs(d)).toContainEqual({ file: "a.liq" });
    const junk = parseDocument(
      JSON.stringify({
        ...base(),
        guides: [{ axis: "z", at: 1 }],
        layers: [
          { ...base().layers[0], effects: [{ type: "bevel" }], transform: { quad: [[0, 0]] } },
        ],
      }),
    ) as EditorDocument;
    expect(junk.guides).toBeUndefined();
    expect(junk.layers[0]?.effects).toBeUndefined();
    expect(junk.layers[0]?.transform.quad).toBeUndefined();
  });

  it("older masks are linked; v1 documents still open", () => {
    const old = { ...base(), v: 1 } as unknown as Record<string, unknown>;
    const layer = { ...(base().layers[0] as object), mask: { ref: { file: "m" } } };
    const d = parseDocument({ ...old, layers: [layer] }) as EditorDocument;
    expect(d.v).toBe(2);
    expect(d.layers[0]?.mask?.linked).toBe(true);
  });

  it("crop and canvas turns move guides", () => {
    const cropped = cropDocument(base(), { x: 10, y: 20, w: 200, h: 200 });
    expect(cropped.guides).toEqual([
      { axis: "x", at: 90 },
      { axis: "y", at: 30 },
    ]);
    const turned = turnDocument(base(), "cw");
    expect(turned.guides).toEqual([
      { axis: "y", at: 100 },
      { axis: "x", at: 250 },
    ]);
  });
});

describe("presets, export, batch", () => {
  it("parses user presets and drops LUTs and broken entries", () => {
    const list = parsePresets(
      JSON.stringify([
        { kind: "adjust", name: "Warm", adjust: { type: "posterize", levels: 6 } },
        { kind: "adjust", name: "Lut", adjust: { type: "lut", intensity: 50 } },
        {
          kind: "ai",
          name: "Sky",
          action: "fill",
          prompt: "blue sky",
          count: 9,
          strength: 30,
          model: "fal|x",
        },
        { kind: "ai", name: "" },
        "nope",
      ]),
    );
    expect(list.map((p) => p.name)).toEqual(["Warm", "Sky"]);
    expect(list[1]).toMatchObject({ kind: "ai", count: 4, model: "fal|x" });
    expect(parsePresets("{bad")).toEqual([]);
  });

  it("export size scales and stays within the canvas limit", () => {
    expect(exportSize(1000, 500, 50)).toEqual({ w: 500, h: 250 });
    expect(exportSize(6000, 3000, 200)).toEqual({ w: 8192, h: 4096 });
  });

  it("effect reach covers shadow offset and blur", () => {
    expect(effectReach({ ...defaultEffect("drop_shadow"), distance: 10, size: 5 })).toBe(20);
    expect(effectReach(defaultEffect("color_overlay"))).toBe(0);
  });

  it("batch documents copy adjustment layers with fresh ids and no masks", () => {
    const adj = {
      ...rasterLayer("x", { file: "x" }, 1, 1),
      id: "adj1",
      kind: "adjustment" as const,
      adjust: { type: "invert" as const },
      mask: base0Mask(),
    };
    const d = batchDocument("asset1", 640, 480, [adj]);
    expect(d.width).toBe(640);
    expect(d.layers[0]).toMatchObject({ kind: "raster", pixels: { asset: "asset1" } });
    expect(d.layers[1]).toMatchObject({ kind: "adjustment", name: "x" });
    expect(d.layers[1]?.id).not.toBe("adj1");
    expect(d.layers[1]?.mask).toBeUndefined();
  });
});

function base0Mask() {
  return {
    ref: { file: "m" },
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    enabled: true,
    invert: false,
    feather: 0,
    density: 1,
    linked: true,
  };
}
