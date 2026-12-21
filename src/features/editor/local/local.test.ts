import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setIntel } from "../../../catalog/intel";
import { bundledIntel } from "../../../catalog/intel.fixture";
import type { CatalogModel } from "../../../catalog/types";
import { modelsFor, unavailable } from "../ai/guide";
import { localOffers } from "./catalog";
import { defaultModel, missingModel, modelsState } from "./models";
import { decontaminate, depthRange, refineSel } from "./refine";
import * as mock from "./mock";

const cloud = (model: string, tasks: CatalogModel["tasks"]): CatalogModel => ({
  provider: "fal",
  model,
  name: model,
  modality: "image",
  tasks,
  controls: [],
  extra: {},
  media: { images: [{ field: "image_url", max: 1 }] },
  content: "filtered",
});

const offers = (installed: string[]) =>
  localOffers(modelsState().list.map((m) => ({ ...m, installed: installed.includes(m.id) })));

describe("local models", () => {
  it("has one default per purpose, pinned downloads and a licence each", () => {
    const list = modelsState().list;
    for (const p of ["object", "subject", "parts", "depth", "erase"] as const)
      expect(defaultModel(p).purpose).toBe(p);
    for (const m of list) {
      expect(m.licence).toMatch(/^(MIT|Apache-2.0)$/);
      expect(m.bytes).toBe(m.files.reduce((n, f) => n + f.bytes, 0));
      for (const f of m.files) expect(f.url).not.toContain("/resolve/main/");
    }
  });

  it("reads the model to download from core errors", () => {
    expect(missingModel("model_missing:sam2.1-tiny")).toBe("sam2.1-tiny");
    expect(missingModel(new Error("model_missing:migan"))).toBe("migan");
    expect(missingModel("network down")).toBeNull();
  });
});

describe("local offers in the action pickers", () => {
  beforeAll(() => setIntel(bundledIntel()));
  afterAll(() => setIntel(null));
  const eraser = cloud("fal-ai/bria/eraser", ["erase"]);
  const edit = { ...cloud("edit", ["edit"]), name: "Nano Banana 2" };

  it("lead when installed and close the list when not", () => {
    const missing = modelsFor("remove", [eraser, edit, ...offers([])]).map((m) => m.model);
    expect(missing.slice(0, 2)).toEqual(["fal-ai/bria/eraser", "edit"]);
    expect(missing.slice(2)).toEqual(["migan", "lama"]);
    const ready = modelsFor("remove", [eraser, edit, ...offers(["lama"])]).map((m) => m.model);
    expect(ready).toEqual(["lama", "fal-ai/bria/eraser", "edit", "migan"]);
  });

  it("stay out of actions they cannot run", () => {
    const cat = [eraser, ...offers(["migan", "birefnet-lite", "selfie-multiclass"])];
    expect(modelsFor("fill", cat).some((m) => m.provider === "local")).toBe(false);
    expect(modelsFor("select_text", cat).some((m) => m.provider === "local")).toBe(false);
    expect(modelsFor("bg_remove", cat).map((m) => m.model)).toEqual(["birefnet-lite", "modnet"]);
    expect(modelsFor("select_parts", cat).map((m) => m.model)).toEqual(["selfie-multiclass"]);
  });

  it("make Remove, Select subject and person parts available without any provider", () => {
    const cat = offers([]);
    expect(unavailable("remove", cat, true)).toBeNull();
    expect(unavailable("select_subject", cat, false)).toBeNull();
    expect(unavailable("select_parts", cat, false)).toBeNull();
    expect(unavailable("fill", cat, true)?.reason).toBe("noModel");
  });
});

describe("refine", () => {
  it("selects a depth range with a soft falloff", () => {
    const d = Uint8Array.from([0, 100, 150, 200, 255]);
    expect([...depthRange(d, 150, 255, 0)]).toEqual([0, 0, 255, 255, 255]);
    const soft = depthRange(d, 150, 255, 100);
    expect(soft[1]).toBe(128);
    expect(soft[0]).toBe(0);
    // Swapped bounds mean the same range.
    expect([...depthRange(d, 255, 150, 0)]).toEqual([...depthRange(d, 150, 255, 0)]);
  });

  it("shifts, smooths and feathers the edge", () => {
    const w = 20;
    const sel = { w, h: w, data: new Uint8Array(w * w) };
    for (let y = 5; y < 15; y++) for (let x = 5; x < 15; x++) sel.data[y * w + x] = 255;
    const count = (s: { data: Uint8Array }) => s.data.filter((v) => v > 127).length;
    expect(count(refineSel(sel, { smooth: 0, feather: 0, shift: 2 }))).toBeGreaterThan(100);
    expect(count(refineSel(sel, { smooth: 0, feather: 0, shift: -2 }))).toBeLessThan(100);
    const f = refineSel(sel, { smooth: 0, feather: 3, shift: 0 });
    expect(f.data.some((v) => v > 0 && v < 255)).toBe(true);
    expect(refineSel(sel, { smooth: 0, feather: 0, shift: 0 })).toBe(sel);
  });

  it("decontaminates the edge with the subject's colour and keeps alpha", () => {
    // Red subject in the left half, green background; one soft column between.
    const w = 6;
    const h = 2;
    const rgba = new Uint8ClampedArray(w * h * 4);
    const cov = new Uint8Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const subject = x < 3;
        rgba.set(subject ? [200, 0, 0, 255] : [0, 200, 0, 255], i * 4);
        cov[i] = subject ? 255 : x === 3 ? 128 : 0;
      }
    const out = decontaminate(rgba, cov, w, h, 4);
    expect([...out.slice(3 * 4, 3 * 4 + 4)]).toEqual([200, 0, 0, 255]);
    expect([...out.slice(0, 4)]).toEqual([200, 0, 0, 255]);
    // Nothing to do without an edge.
    expect([...decontaminate(rgba, new Uint8Array(w * h).fill(255), w, h)]).toEqual([...rgba]);
  });
});

describe("preview stand-ins", () => {
  it("fill the hole and keep known pixels", () => {
    const img = {
      w: 3,
      h: 1,
      data: Uint8ClampedArray.from([10, 10, 10, 0, 0, 0, 0, 255, 30, 30, 30, 0]),
    };
    const out = mock.inpaint(img);
    expect([...out.slice(4, 8)]).toEqual([20, 20, 20, 255]);
    expect([...out.slice(0, 4)]).toEqual([10, 10, 10, 255]);
  });

  it("select the clicked region and honour remove points and the box", () => {
    const w = 4;
    const data = new Uint8ClampedArray(w * 1 * 4);
    for (let x = 0; x < w; x++) data.set(x < 2 ? [255, 0, 0, 255] : [0, 0, 255, 255], x * 4);
    const img = { w, h: 1, data };
    expect([...mock.sam(img, { points: [[0, 0, 1]], box: null })]).toEqual([255, 255, 0, 0]);
    expect([
      ...mock.sam(img, {
        points: [
          [0, 0, 1],
          [3, 0, 0],
        ],
        box: [0, 0, 0, 0],
      }),
    ]).toEqual([255, 0, 0, 0]);
  });
});
