import { describe, expect, it } from "vitest";
import { buildInput } from "../catalog/input";
import type { CatalogModel } from "../catalog/types";
import type { Lora } from "../core";
import {
  clampScale,
  keepFor,
  knownFamilies,
  loraProblem,
  loraRef,
  pickable,
  withTriggerWords,
} from "./loras";

const model = (over: Partial<CatalogModel["lora"]> = {}, provider = "spicyapi"): CatalogModel => ({
  provider,
  model: "black-forest-labs/flux-1-schnell-lora/text-to-image",
  name: "FLUX.1 schnell LoRA",
  modality: "image",
  tasks: ["t2i"],
  controls: [],
  extra: {},
  media: {},
  content: "permissive",
  lora: {
    field: "loras",
    max: 3,
    itemShape: "custom",
    template: { path: "{{url}}", scale: "{{scale}}" },
    source: ["url", "provider_upload"],
    baseFamilies: ["flux.1"],
    scale: { min: 0, max: 4, default: 1 },
    ...over,
  },
});

const lora = (over: Partial<Lora> = {}): Lora => ({
  id: "l1",
  name: "3D Render",
  baseFamily: "flux.1",
  sourceKind: "url",
  url: "https://huggingface.co/goofyai/3D_Render_for_Flux/resolve/main/3D_render_flux.safetensors",
  fileName: null,
  filePath: null,
  fileSize: null,
  routerAssetId: null,
  provider: null,
  providerRef: null,
  triggerWords: ["3D render"],
  defaultScale: 1,
  previewAssetId: null,
  notes: "",
  characterId: null,
  createdAt: "",
  updatedAt: "",
  ...over,
});

describe("LoRA compatibility", () => {
  it("filters by base family, case-insensitively; untagged LoRAs pass", () => {
    expect(loraProblem(lora(), model())).toBeNull();
    expect(loraProblem(lora({ baseFamily: "FLUX.1" }), model())).toBeNull();
    expect(loraProblem(lora({ baseFamily: "sdxl" }), model())).toBe("family");
    expect(loraProblem(lora({ baseFamily: "" }), model())).toBeNull();
    expect(loraProblem(lora({ baseFamily: "sdxl" }), model({ baseFamilies: [] }))).toBeNull();
  });

  it("checks the source against what the provider takes", () => {
    const local = lora({ sourceKind: "localFile", url: null, filePath: "/x.safetensors" });
    expect(loraProblem(local, model())).toBeNull();
    expect(loraProblem(local, model({ source: ["url"] }))).toBe("upload");
    expect(
      loraProblem({ ...local, url: "https://fal.media/x.safetensors" }, model({ source: ["url"] })),
    ).toBeNull();
    const there = lora({ sourceKind: "providerRef", provider: "fal", providerRef: "x", url: null });
    expect(loraProblem(there, model())).toBe("provider");
    expect(loraProblem(there, model({}, "fal"))).toBeNull();
    expect(loraProblem(lora(), model({ itemShape: "id_scale", source: ["provider_id"] }))).toBe(
      "noRef",
    );
    const noLora = { ...model(), lora: undefined };
    expect(loraProblem(lora(), noLora)).toBe("family");
  });

  it("offers fitting LoRAs first", () => {
    const list = pickable(
      [lora({ id: "a", name: "Zeta", baseFamily: "sdxl" }), lora({ id: "b", name: "Beta" })],
      model(),
    );
    expect(list.map((x) => [x.lora.id, x.problem])).toEqual([
      ["b", null],
      ["a", "family"],
    ]);
  });
});

describe("strength", () => {
  it("clamps to the model's schema range", () => {
    const s = model().lora;
    expect(clampScale(5, s)).toBe(4);
    expect(clampScale(-1, s)).toBe(0);
    expect(clampScale(0.833, s)).toBe(0.83);
    expect(clampScale(Number.NaN, s)).toBe(1);
    expect(clampScale(-0.5, model({ scale: { min: -1, max: 3, default: 1 } }).lora)).toBe(-0.5);
    expect(clampScale(9, undefined)).toBe(2);
  });

  it("keeps compatible LoRAs within max when the model changes", () => {
    const loras = [lora({ id: "a" }), lora({ id: "b", baseFamily: "sdxl" }), lora({ id: "c" })];
    const chosen = [
      { id: "a", name: "A", scale: 3.5 },
      { id: "b", name: "B", scale: 1 },
      { id: "c", name: "C", scale: 1 },
    ];
    expect(
      keepFor(chosen, loras, model({ max: 1, scale: { min: 0, max: 3, default: 1 } })),
    ).toEqual([{ id: "a", name: "A", scale: 3 }]);
    expect(keepFor(chosen, loras, { ...model(), lora: undefined })).toEqual([]);
  });
});

describe("trigger words", () => {
  it("are put in front once (idempotent)", () => {
    const p = withTriggerWords("a lantern on a table", ["3D render"]);
    expect(p).toBe("3D render, a lantern on a table");
    expect(withTriggerWords(p, ["3D render"])).toBe(p);
    expect(withTriggerWords("A 3d RENDER of a fox", ["3D render"])).toBe("A 3d RENDER of a fox");
    expect(withTriggerWords("", ["mara_tw", " ", "mara_tw"])).toBe("mara_tw");
    expect(withTriggerWords("mara_twin", ["mara_tw"])).toBe("mara_tw, mara_twin");
    expect(withTriggerWords("x (1.2)", ["(1.2)"])).toBe("x (1.2)");
  });
});

describe("job input", () => {
  it("fills the item template with the library placeholder and the strength", () => {
    const input = buildInput(model(), {
      prompt: "x",
      values: {},
      snippets: [],
      images: [],
      videos: [],
      loras: [
        { ref: loraRef("a"), scale: 0.8 },
        { ref: loraRef("b"), scale: 1.2 },
        { ref: loraRef("c"), scale: 1 },
        { ref: loraRef("d"), scale: 1 },
      ],
    });
    expect(input.loras).toEqual([
      { path: "{{lora:a}}", scale: 0.8 },
      { path: "{{lora:b}}", scale: 1.2 },
      { path: "{{lora:c}}", scale: 1 },
    ]);
    const url = buildInput(model({ itemShape: "url_scale", template: undefined }), {
      prompt: "x",
      values: {},
      snippets: [],
      images: [],
      videos: [],
      loras: [{ ref: loraRef("a"), scale: 0.5 }],
    });
    expect(url.loras).toEqual([{ url: "{{lora:a}}", scale: 0.5 }]);
  });

  it("merges families from every source, folds aliases, common ones first", () => {
    const local = {
      ...model(),
      lora: undefined,
      family: "SD1.5",
      workflow: {} as CatalogModel["workflow"],
    };
    expect(
      knownFamilies(
        [model({ baseFamilies: ["z-image", "SDXL-1.0"] }), local],
        ["wan2.2", "chroma", "sdxl", ""],
      ),
    ).toEqual(["sdxl", "sd1.5", "z-image", "wan2.2", "chroma"]);
  });

  it("matches LoRA families through aliases", () => {
    expect(
      loraProblem(lora({ baseFamily: "FLUX-1" }), model({ baseFamilies: ["flux.1"] })),
    ).toBeNull();
    expect(loraProblem(lora({ baseFamily: "sdxl" }), model({ baseFamilies: ["flux.1"] }))).toBe(
      "family",
    );
  });

  it("lists known families", () => {
    expect(knownFamilies([model(), model({ baseFamilies: ["z-image", "flux.1"] })])).toEqual([
      "flux.1",
      "z-image",
    ]);
  });
});
