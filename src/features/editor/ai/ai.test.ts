import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setIntel } from "../../../catalog/intel";
import { bundledIntel } from "../../../catalog/intel.fixture";
import type { CatalogModel } from "../../../catalog/types";
import { toCatalogModel, applyOverrides } from "../../../catalog/schema";
import {
  blendLayer,
  contextRegion,
  cropCoverage,
  deriveMasks,
  expandCoverage,
  sidesForAspect,
  snapSize,
} from "./region";
import { expandFields, jobInput, maskMode, nearestRatio } from "./actions";
import { modelsFor, unavailable } from "./guide";
import { EDITOR_SAMPLES } from "./samples";
import falModels from "../../../catalog/__snapshots__/fal.models.json";
import openaiModels from "../../../catalog/__snapshots__/openai.models.json";
import bflModels from "../../../catalog/__snapshots__/bfl.models.json";
import wavespeedModels from "../../../catalog/__snapshots__/wavespeed.models.json";

const model = (over: Partial<CatalogModel>): CatalogModel => ({
  provider: "p",
  model: "m",
  name: "M",
  modality: "image",
  tasks: ["edit"],
  controls: [],
  extra: {},
  media: { images: [{ field: "image_url", max: 1 }] },
  content: "filtered",
  ...over,
});

describe("region", () => {
  it("grows the selection by the context factor and stays inside the canvas", () => {
    const r = contextRegion({ x: 900, y: 10, w: 100, h: 50 }, 1000, 800, 0.5, 64);
    expect(r).toEqual({ x: 800, y: 0, w: 200, h: 150 });
    expect(r.x + r.w).toBeLessThanOrEqual(1000);
  });

  it("widens small regions to the model's minimum side where the canvas allows", () => {
    const r = contextRegion({ x: 500, y: 400, w: 20, h: 20 }, 1000, 800, 0.5, 512);
    expect([r.w, r.h]).toEqual([512, 512]);
    expect(r.x).toBe(254);
  });

  it("snaps sizes to the rule: area, sides, multiples", () => {
    expect(snapSize(4000, 3000)).toEqual([1680, 1248]);
    const [w, h] = snapSize(200, 100);
    expect(Math.min(w, h)).toBeGreaterThanOrEqual(512);
    expect((w % 16) + (h % 16)).toBe(0);
    expect(snapSize(1024, 1024)).toEqual([1024, 1024]);
  });

  it("crops coverage and treats outside as unselected", () => {
    const sel = { w: 4, h: 2, data: Uint8Array.from([0, 255, 255, 0, 0, 255, 0, 0]) };
    expect([...cropCoverage(sel, { x: 1, y: 0, w: 4, h: 2 })]).toEqual([
      255, 255, 0, 0, 255, 0, 0, 0,
    ]);
  });

  it("derives a grown model mask, a soft falloff and a blend mask inside it", () => {
    const w = 21;
    const cov = new Uint8Array(w * w);
    cov[10 * w + 10] = 255;
    const m = deriveMasks(cov, w, w, 4);
    const at = (a: Uint8Array, x: number, y: number) => a[y * w + x] ?? 0;
    expect(at(m.model, 14, 10)).toBe(255);
    expect(at(m.model, 16, 10)).toBe(0);
    expect(at(m.blend, 10, 10)).toBeGreaterThan(at(m.blend, 13, 10));
    expect(at(m.blend, 16, 10)).toBe(0);
    expect(at(m.falloff, 10, 10)).toBeGreaterThan(0);
  });

  it("keeps pixels outside the blend mask transparent", () => {
    const out = blendLayer(
      Uint8ClampedArray.from([10, 20, 30, 255, 40, 50, 60, 255]),
      Uint8Array.from([0, 128]),
    );
    expect([...out]).toEqual([10, 20, 30, 0, 40, 50, 60, 128]);
  });

  it("computes sides for an aspect and the coverage of a canvas growth", () => {
    expect(sidesForAspect(1600, 900, 1)).toEqual({ left: 0, right: 0, top: 350, bottom: 350 });
    expect(sidesForAspect(900, 900, 16 / 9)).toEqual({ left: 350, right: 350, top: 0, bottom: 0 });
    const cov = expandCoverage(6, 1, { x: 2, y: 0, w: 2, h: 1 }, 0);
    expect([...cov]).toEqual([255, 255, 0, 0, 255, 255]);
    expect([...expandCoverage(6, 1, { x: 2, y: 0, w: 2, h: 1 }, 1)]).toEqual([
      255, 255, 255, 255, 255, 255,
    ]);
  });
});

describe("actions", () => {
  beforeAll(() => setIntel(bundledIntel()));
  afterAll(() => setIntel(null));
  const fill = model({
    model: "fill",
    media: { images: [{ field: "image_url", max: 1 }], mask: { field: "mask_url" } },
  });
  const instruct = model({ model: "instruct", name: "Nano Banana 2" });
  const eraser = model({
    model: "eraser",
    tasks: ["erase"],
    promptField: null,
    media: { images: [{ field: "image_url", max: 1 }], mask: { field: "mask_url" } },
  });
  const video = model({ model: "v", modality: "video", tasks: ["edit"] });

  it("offers erasers first, then instruction models, never inpaint models for Remove", () => {
    expect(modelsFor("remove", [instruct, fill, eraser, video]).map((m) => m.model)).toEqual([
      "eraser",
      "instruct",
    ]);
    expect(modelsFor("face", [instruct, fill])).toEqual([]);
  });

  it("says why an action is unavailable", () => {
    expect(unavailable("fill", [fill], false)).toEqual({ reason: "selection" });
    expect(unavailable("fill", [fill], true)).toBeNull();
    expect(unavailable("face", [fill], true)).toEqual({
      reason: "noModel",
      tasks: ["face_restore"],
    });
    expect(unavailable("extract", [], true)).toBeNull();
  });

  it("knows how a model takes the region", () => {
    expect(maskMode(fill)).toBe("field");
    expect(maskMode(instruct)).toBe("composite");
    expect(maskMode(model({ media: { mask: { field: "image", format: "alpha_in_image" } } }))).toBe(
      "in_image",
    );
  });

  it("builds inputs with the mask, an auto prompt for stand-ins and none for own models", () => {
    expect(
      jobInput({
        action: "fill",
        model: fill,
        prompt: "tulips",
        image: "a1",
        mask: "m1",
        size: [512, 512],
      }),
    ).toEqual({
      prompt: "tulips",
      image_url: "{{asset:a1}}",
      mask_url: "{{asset:m1}}",
    });
    const viaEdit = jobInput({
      action: "remove",
      model: instruct,
      prompt: "",
      image: "a1",
      mask: "m1",
      size: [512, 512],
    });
    expect(viaEdit.prompt).toMatch(/Remove/);
    expect(viaEdit).not.toHaveProperty("mask_url");
    expect(
      jobInput({
        action: "remove",
        model: eraser,
        prompt: "",
        image: "a1",
        mask: "m1",
        size: [512, 512],
      }),
    ).toEqual({
      image_url: "{{asset:a1}}",
      mask_url: "{{asset:m1}}",
    });
  });

  it("maps every expand shape", () => {
    const sides = { left: 100, right: 100, top: 0, bottom: 50 };
    expect(
      expandFields(
        { shape: "pixels_per_side", left: "l", right: "r", top: "t", bottom: "b" },
        800,
        600,
        sides,
      ),
    ).toEqual({ l: 100, r: 100, t: 0, b: 50 });
    expect(
      expandFields(
        { shape: "ratio_per_side", left: "l", right: "r", top: "t", bottom: "b" },
        800,
        600,
        sides,
      ),
    ).toEqual({ l: 0.13, r: 0.13, t: 0, b: 0.08 });
    expect(
      expandFields({ shape: "canvas_and_position", size: "s", position: "p" }, 800, 600, sides),
    ).toEqual({ s: "[1000,650]", p: "[100,0]" });
    expect(
      expandFields(
        { shape: "aspect_ratio", field: "ar", options: ["1:1", "16:9", "3:2"] },
        800,
        600,
        sides,
      ),
    ).toEqual({ ar: "3:2" });
    expect(
      expandFields(
        { shape: "target_size", field: "res", options: ["1024x1024", "1536x1024"] },
        800,
        600,
        sides,
      ),
    ).toEqual({ res: "1536x1024" });
    expect(nearestRatio(["auto", "9:16", "16:9"], 1.7)).toBe("16:9");
  });

  it("sends canvas-and-position expand values as arrays", () => {
    const bria = EDITOR_SAMPLES.find((m) => m.model === "fal-ai/bria/expand") as CatalogModel;
    const input = jobInput({
      action: "expand",
      model: bria,
      prompt: "",
      image: "a",
      size: [800, 600],
      sides: { left: 100, right: 100, top: 0, bottom: 0 },
    });
    expect(input.canvas_size).toEqual([1000, 600]);
    expect(input.original_image_location).toEqual([100, 0]);
  });
});

describe("catalog capabilities", () => {
  it("reads mask polarity and format from x-ecru and the expand shape from the schema", () => {
    const m = toCatalogModel("ideogram", {
      id: "edit",
      name: "Edit",
      modality: "image",
      tasks: ["inpainting"],
      schema: {
        type: "object",
        "x-ecru": { expand: { shape: "target_size", field: "resolution" } },
        properties: {
          prompt: { type: "string" },
          image: { type: "string", format: "uri" },
          mask: { type: "string", format: "uri", "x-ecru": { polarity: "black_edits" } },
        },
        required: ["mask"],
      },
    });
    expect(m?.tasks).toEqual(["edit"]);
    expect(m?.media.mask).toEqual({ field: "mask", required: true, polarity: "black_edits" });
    expect(m?.expand).toEqual({ shape: "target_size", field: "resolution" });
  });

  it("maps the new task labels and lets overrides set mask and expand", () => {
    const m = toCatalogModel("x", {
      id: "e",
      name: "E",
      modality: "image",
      tasks: ["object-removal", "image-segmentation", "layerize"],
      schema: { type: "object", properties: { image_url: { type: "string", format: "uri" } } },
    });
    expect(m?.tasks).toEqual(["erase", "segment", "layer_decompose"]);
    const o = applyOverrides(m as CatalogModel, [
      {
        match: "e",
        media: { mask: { field: "mask", format: "alpha", polarity: "black_edits" } },
        expand: { shape: "aspect_ratio", field: "aspect_ratio" },
      },
    ]);
    expect(o.media.mask?.format).toBe("alpha");
    expect(o.expand?.shape).toBe("aspect_ratio");
  });
});

describe("real fal entries (catalog snapshot)", () => {
  const fal = falModels as unknown as CatalogModel[];
  const get = (id: string) => fal.find((m) => m.model === id) as CatalogModel;
  const sides = { left: 128, right: 128, top: 0, bottom: 0 };

  it("routes every editor action to a fal endpoint except segmentation", () => {
    for (const a of [
      "fill",
      "remove",
      "expand",
      "bg_replace",
      "bg_remove",
      "relight",
      "face",
      "split",
    ] as const)
      expect(modelsFor(a, fal).length, a).toBeGreaterThan(0);
    expect(modelsFor("select_text", fal)).toEqual([]);
  });

  it("builds Bria expand and FLUX.2 outpaint inputs without a competing ratio", () => {
    const bria = jobInput({
      action: "expand",
      model: get("fal-ai/bria/expand"),
      prompt: "",
      image: "a",
      size: [1024, 768],
      sides,
    });
    expect(bria).toMatchObject({ canvas_size: [1280, 768], original_image_location: [128, 0] });
    expect(bria).not.toHaveProperty("aspect_ratio");
    const flux = jobInput({
      action: "expand",
      model: get("fal-ai/flux-2-pro/outpaint"),
      prompt: "",
      image: "a",
      size: [1024, 768],
      sides,
    });
    expect(flux).toMatchObject({
      expand_left: 128,
      expand_right: 128,
      expand_top: 0,
      expand_bottom: 0,
    });
  });

  it("sends FLUX.1 Fill the mask and the eraser no prompt", () => {
    expect(
      jobInput({
        action: "fill",
        model: get("fal-ai/flux-pro/v1/fill"),
        prompt: "x",
        image: "a",
        mask: "m",
        size: [1024, 1024],
      }),
    ).toMatchObject({ image_url: "{{asset:a}}", mask_url: "{{asset:m}}", prompt: "x" });
    expect(
      jobInput({
        action: "remove",
        model: get("fal-ai/bria/eraser"),
        prompt: "",
        image: "a",
        mask: "m",
        size: [1024, 1024],
      }),
    ).not.toHaveProperty("prompt");
  });
});

describe("other providers' editor entries (catalog snapshots)", () => {
  it("OpenAI edits send the mask as an alpha image in mask.image_url", () => {
    const m = (openaiModels as unknown as CatalogModel[]).find(
      (x) => x.model === "edit:gpt-image-2.6-flare",
    ) as CatalogModel;
    expect(maskMode(m)).toBe("field");
    expect(m.media.mask).toMatchObject({ polarity: "black_edits", format: "alpha" });
    const input = jobInput({
      action: "fill",
      model: m,
      prompt: "x",
      image: "a",
      mask: "k",
      size: [1024, 1024],
    });
    expect(input.mask).toEqual({ image_url: "{{asset:k}}" });
    expect(input.images).toEqual([{ image_url: "{{asset:a}}" }]);
  });

  it("BFL expand takes pixels per side, WaveSpeed SAM 3 segments without overlay", () => {
    const bfl = (bflModels as unknown as CatalogModel[]).find(
      (x) => x.model === "flux-pro-1.0-expand",
    ) as CatalogModel;
    expect(
      jobInput({
        action: "expand",
        model: bfl,
        prompt: "",
        image: "a",
        size: [1000, 1000],
        sides: { left: 0, right: 0, top: 100, bottom: 100 },
      }),
    ).toMatchObject({ top: 100, bottom: 100, image: "{{asset:a}}" });
    const ws = wavespeedModels as unknown as CatalogModel[];
    const sam = ws.find((x) => x.model === "wavespeed-ai/sam3-image") as CatalogModel;
    expect(modelsFor("select_text", ws)).toContain(sam);
    expect(
      jobInput({
        action: "select_text",
        model: sam,
        prompt: "the dog",
        image: "a",
        size: [1024, 1024],
      }),
    ).toMatchObject({ prompt: "the dog", apply_mask: false, image: "{{asset:a}}" });
  });
});

describe("P7 provider editor entries (catalog snapshots)", () => {
  const snaps = import.meta.glob<CatalogModel[]>(
    "../../../catalog/__snapshots__/{recraft,deepinfra,kie,runware,segmind}.models.json",
    { eager: true, import: "default" },
  );
  const list = (p: string) => snaps[`../../../catalog/__snapshots__/${p}.models.json`] ?? [];
  const get = (p: string, id: string) => {
    const m = list(p).find((x) => x.model === id);
    if (!m) throw new Error(`${p} ${id} missing`);
    return m;
  };
  const sides = { left: 0, right: 0, top: 100, bottom: 100 };

  it("Recraft tools: inpaint and erase take image_url + mask_url, outpaint pixels per side", () => {
    const rc = list("recraft");
    const inpaint = get("recraft", "tool:inpaint");
    expect(modelsFor("fill", rc)[0]).toBe(inpaint);
    expect(
      jobInput({
        action: "fill",
        model: inpaint,
        prompt: "a cat",
        image: "a",
        mask: "k",
        size: [1024, 1024],
      }),
    ).toMatchObject({ image_url: "{{asset:a}}", mask_url: "{{asset:k}}", prompt: "a cat" });
    const erase = get("recraft", "tool:eraseRegion");
    expect(modelsFor("remove", rc)).toContain(erase);
    expect(
      jobInput({
        action: "remove",
        model: erase,
        prompt: "",
        image: "a",
        mask: "k",
        size: [1024, 1024],
      }),
    ).toEqual({ image_url: "{{asset:a}}", mask_url: "{{asset:k}}" });
    expect(
      jobInput({
        action: "expand",
        model: get("recraft", "tool:outpaint"),
        prompt: "",
        image: "a",
        size: [1000, 1000],
        sides,
      }),
    ).toMatchObject({
      expand_top: 100,
      expand_bottom: 100,
      expand_left: 0,
      image_url: "{{asset:a}}",
    });
    expect(modelsFor("bg_replace", rc).map((m) => m.model)).toEqual(
      expect.arrayContaining(["tool:replaceBackground", "tool:generateBackground"]),
    );
    expect(modelsFor("bg_remove", rc).map((m) => m.model)).toContain("tool:removeBackground");
  });

  it("Kie Ideogram V3 Edit sends a black = edit mask", () => {
    const m = get("kie", "ideogram/v3-edit");
    expect(m.media.mask).toMatchObject({
      field: "mask_url",
      polarity: "black_edits",
      format: "bw",
    });
    expect(modelsFor("fill", list("kie"))[0]).toBe(m);
    expect(modelsFor("bg_remove", list("kie")).map((x) => x.model)).toContain(
      "recraft/remove-background",
    );
  });

  it("Runware nests inputs.* and outpaint.* for FLUX Fill, Erase and Expand", () => {
    const fill = get("runware", "image:bfl:1@2");
    expect(
      jobInput({
        action: "fill",
        model: fill,
        prompt: "a cat",
        image: "a",
        mask: "k",
        size: [1024, 1024],
      }),
    ).toMatchObject({
      positivePrompt: "a cat",
      inputs: { seedImage: "{{asset:a}}", maskImage: "{{asset:k}}" },
    });
    expect(
      jobInput({
        action: "remove",
        model: get("runware", "image:bfl:flux@erase"),
        prompt: "",
        image: "a",
        mask: "k",
        size: [1024, 1024],
      }),
    ).toMatchObject({ inputs: { image: "{{asset:a}}", mask: "{{asset:k}}" } });
    expect(
      jobInput({
        action: "expand",
        model: get("runware", "image:bfl:1@3"),
        prompt: "",
        image: "a",
        size: [1000, 1000],
        sides,
      }),
    ).toMatchObject({
      inputs: { seedImage: "{{asset:a}}" },
      outpaint: { top: 100, bottom: 100, left: 0, right: 0 },
    });
  });

  it("DeepInfra and Segmind Bria tools: masks, aspect-ratio expand, CodeFormer for faces", () => {
    const di = list("deepinfra");
    expect(modelsFor("remove", di).map((m) => m.model)).toContain("Bria/erase");
    expect(
      jobInput({
        action: "expand",
        model: get("deepinfra", "Bria/expand"),
        prompt: "",
        image: "a",
        size: [1000, 1000],
        sides,
      }),
    ).toMatchObject({ aspect_ratio: "4:5", image: "{{asset:a}}" });
    const sg = list("segmind");
    expect(get("segmind", "flux-fill-pro").media.mask).toMatchObject({
      field: "mask",
      polarity: "white_edits",
    });
    const cf = get("segmind", "codeformer");
    expect(modelsFor("face", sg)).toContain(cf);
    expect(
      jobInput({ action: "face", model: cf, prompt: "", image: "a", size: [512, 512] }),
    ).toMatchObject({
      image: "{{asset:a}}",
      scale: 1,
    });
  });
});
