import { describe, expect, it } from "vitest";
import raw from "../../providers/spicyapi/fixtures/raw/character-catalog.json";
import pinned from "../../providers/spicyapi/fixtures/raw/character-run-inputs.json";
import refOverride from "../../providers/spicyapi/overrides/gpt-image-2-edit-references.yaml?raw";
import { toCatalogModels, type CatalogEntry, type Override } from "../catalog/schema";
import { VIEWS, characterModels, portraitModels, viewPrompt, ADULT_PROMPT } from "./characters";
import { stepEstimate, stepInput, type Step } from "./studio";

/** The test character of the paid Phase 5 run: neutral, clearly adult, fully clothed. */
export const DESCRIPTION =
  "a man in his forties, medium build, short grey hair, trimmed grey beard, brown eyes, friendly calm face";

/** SpicyAPI items mapped like providers/spicyapi/catalog.yaml does in the core. */
const entries: CatalogEntry[] = raw.data.items.map((m) => ({
  id: m.model,
  name: m.displayName,
  family: m.family,
  modality: m.modality,
  tasks: m.tasks,
  schema: m.inputSchema as CatalogEntry["schema"],
  pricing: m.pricing as CatalogEntry["pricing"],
  quantityField: m.quantityField,
  explicit: m.mature,
  tags: m.badges,
}));
const models = toCatalogModels("spicyapi", entries, [], "permissive");
const t2i = portraitModels(models)[0];
const edit = characterModels(models)[0];

const step = (s: Omit<Step, "count" | "draft">): Step => ({ ...s, count: 1, draft: true });

describe("Character Studio inputs (pinned for the paid run in src-tauri/src/e2e.rs)", () => {
  it("finds the portrait and the multi-reference edit model", () => {
    expect(t2i?.model).toBe("openai/gpt-image-2/text-to-image");
    expect(edit?.model.model).toBe("openai/gpt-image-2/edit");
    expect(edit?.suitable).toBe(true);
    expect(edit?.refs).toBe(10);
  });

  it("face, body and side view: draft tier, references as asset placeholders", () => {
    if (!t2i || !edit) throw new Error("models missing");
    const face = step({
      view: "face",
      model: t2i,
      prompt: viewPrompt("face", DESCRIPTION),
      refs: [],
    });
    const body = step({
      view: "body",
      model: edit.model,
      prompt: viewPrompt("body", DESCRIPTION),
      refs: ["FACE_ASSET"],
    });
    const side = step({
      view: "side",
      model: edit.model,
      prompt: viewPrompt("side", DESCRIPTION),
      refs: ["FACE_ASSET", "BODY_ASSET"],
    });
    const inputs = { face: stepInput(face), body: stepInput(body), side: stepInput(side) };
    expect(inputs.face).toMatchObject({ aspect_ratio: "1:1", quality: "low", resolution: "1k" });
    expect(inputs.body).toMatchObject({ aspect_ratio: "9:16", quality: "low", resolution: "1k" });
    expect(inputs.body.image_urls).toEqual(["{{asset:FACE_ASSET}}"]);
    expect(inputs.side.image_urls).toEqual(["{{asset:FACE_ASSET}}", "{{asset:BODY_ASSET}}"]);
    for (const i of Object.values(inputs)) expect(String(i.prompt)).toContain(ADULT_PROMPT);
    // Catalog estimates; the edit endpoint's price grows with the reference images (lower bound).
    expect(stepEstimate(face)?.totalUsd).toBe(0.0051);
    expect(stepEstimate(body)?.totalUsd).toBeGreaterThan(0);
    expect(stepEstimate(body)?.floor).toBe(true);
    // Exactly what the paid run sent (src-tauri/src/e2e.rs real_character_run_spicyapi).
    expect(inputs).toEqual(pinned);
  });

  it("the package's per-reference charge brings edit estimates close to the real price", () => {
    if (!edit) throw new Error("model missing");
    const each = Number(refOverride.match(/each:\s*([\d.]+)/)?.[1]);
    const ov: Override = { match: "openai/gpt-image-2/edit", reference_price: { each } };
    const priced = toCatalogModels("spicyapi", entries, [ov], "permissive").find(
      (m) => m.model === "openai/gpt-image-2/edit",
    );
    if (!priced) throw new Error("model missing");
    const at = (refs: string[]) =>
      stepEstimate({
        ...step({ view: "body", model: edit.model, prompt: "x", refs }),
        model: priced,
      });
    const none = at([])?.totalUsd ?? 0;
    // Real Phase 5 runs and free quotes: 0.0130544 (one reference), 0.0227008 (two).
    for (const [refs, real] of [
      [["FACE_ASSET"], 0.0130544],
      [["FACE_ASSET", "BODY_ASSET"], 0.0227008],
    ] as const) {
      const est = at([...refs]);
      expect(est?.totalUsd).toBeCloseTo(none + each * refs.length, 6);
      expect(est?.totalUsd).toBeLessThanOrEqual(real);
      expect(est?.totalUsd).toBeGreaterThan(real * 0.9);
      expect(est?.floor).toBe(true);
    }
  });

  it("without draft the model defaults stay", () => {
    if (!t2i) throw new Error("model missing");
    const i = stepInput({ view: "face", model: t2i, prompt: "x", refs: [], count: 1 });
    expect(i.quality).toBeUndefined();
    expect(VIEWS).toContain("profile");
  });
});
