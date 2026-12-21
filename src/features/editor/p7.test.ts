import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setIntel } from "../../catalog/intel";
import { bundledIntel } from "../../catalog/intel.fixture";
import type { CatalogModel } from "../../catalog/types";
import { adjustmentLayer, newDocument, textLayer } from "./document";
import { defaultAdjustment } from "./adjustments";
import { describeLayers, pickModel, resolveLayer, selectAction } from "./chat";
import { sizeRule } from "./ai/actions";
import { modelsFor } from "./ai/guide";
import { EDITOR_SAMPLES } from "./ai/samples";
import { DEFAULT_RULE, snapSize } from "./ai/region";
import { isEditorInput, EDITOR_INPUT_TAG } from "../../data/assets";

const doc = () => {
  const d = newDocument("a1", 1000, 800);
  const text = textLayer("Sale", { op: "text", text: "Sale" }, 1000, 800);
  const adj = adjustmentLayer("Warm", defaultAdjustment("basic"), 1000, 800);
  return { ...d, layers: [...d.layers, text, adj] };
};

describe("chat editor ops", () => {
  it("resolves layers by id, name, top and active", () => {
    const d = doc();
    const [bg, text, adj] = d.layers;
    expect(resolveLayer(d, text?.id, null)?.id).toBe(text?.id);
    expect(resolveLayer(d, "sale", null)?.id).toBe(text?.id);
    expect(resolveLayer(d, "top", null)?.id).toBe(adj?.id);
    expect(resolveLayer(d, "active", bg?.id ?? null)?.id).toBe(bg?.id);
    expect(resolveLayer(d, "nope", null)).toBeNull();
  });

  it("describes layers top first without pixels", () => {
    const out = describeLayers(doc()) as Record<string, unknown>[];
    expect(out.map((l) => l.kind)).toEqual(["adjustment", "text", "raster"]);
    expect(out[0]?.adjustment).toBe("basic");
    expect(out[1]?.text).toBe("Sale");
    expect(JSON.stringify(out)).not.toContain("data:");
  });

  it("maps select ops to the selection actions", () => {
    expect(selectAction("subject")).toBe("select_subject");
    expect(selectAction("background")).toBe("select_subject");
    expect(selectAction("part")).toBe("select_parts");
    expect(selectAction("text")).toBe("select_text");
    expect(selectAction("box")).toBeNull();
  });

  it("picks the named model or the first usable one, and says why not", () => {
    expect(pickModel("fill", EDITOR_SAMPLES).model).toBe("fal-ai/flux-pro/v1/fill");
    expect(pickModel("remove", EDITOR_SAMPLES, "fal:fal-ai/bria/eraser").model).toBe(
      "fal-ai/bria/eraser",
    );
    expect(() => pickModel("fill", EDITOR_SAMPLES, "fal:fal-ai/codeformer")).toThrow(/cannot run/);
    expect(() => pickModel("face", [])).toThrow(/no configured provider/);
  });
});

describe("prompt bar models and sizes", () => {
  beforeAll(() => setIntel(bundledIntel()));
  afterAll(() => setIntel(null));
  it("offers no inpaint-only model for instruction edits", () => {
    const names = modelsFor("instruct", EDITOR_SAMPLES).map((m) => m.name);
    expect(names).toContain("Nano Banana edit");
    expect(names).not.toContain("FLUX.1 Fill [pro]");
    expect(modelsFor("fill", EDITOR_SAMPLES).map((m) => m.name)).toContain("FLUX.1 Fill [pro]");
  });

  it("derives size rules from the catalog entry", () => {
    const base = EDITOR_SAMPLES[0] as CatalogModel;
    expect(sizeRule(base)).toEqual(DEFAULT_RULE);
    const big: CatalogModel = {
      ...base,
      controls: [{ kind: "resolution", field: "resolution", options: ["1K", "2K", "4K"] }],
    };
    expect(sizeRule(big).maxSide).toBe(4096);
    const capped: CatalogModel = {
      ...base,
      extra: { width: { type: "integer", minimum: 256, maximum: 1024 } },
    };
    const r = sizeRule(capped);
    expect(r.maxSide).toBe(1024);
    expect(Math.max(...snapSize(3000, 2000, r))).toBeLessThanOrEqual(1024);
    expect(sizeRule({ ...base, workflow: {} } as unknown as CatalogModel).multiple).toBe(8);
  });

  it("tags editor inputs", () => {
    expect(isEditorInput({ tags: [EDITOR_INPUT_TAG] })).toBe(true);
    expect(isEditorInput({ tags: ["x"] })).toBe(false);
  });
});
