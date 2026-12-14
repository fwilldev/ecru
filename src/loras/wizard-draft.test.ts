import { describe, expect, it } from "vitest";
import { parseLoraDraft, type LoraDraft } from "./wizard-draft";

const draft: LoraDraft = {
  step: 2,
  seen: 3,
  baseId: "civitai:flux",
  model: "fal:seedream",
  count: 20,
  items: {
    a: { assetId: "x1", generated: true, caption: "" },
    b: { assetId: "x2", generated: false, own: true, caption: "at the cafe" },
    c: null,
  },
  trigger: "mara_lora",
  style: "tags",
  refs: ["x3"],
};

describe("parseLoraDraft", () => {
  it("round-trips a draft", () => {
    expect(parseLoraDraft(JSON.stringify(draft))).toEqual(draft);
  });

  it("reopens a review-step draft on step 3 (the training choice is not kept)", () => {
    expect(parseLoraDraft(JSON.stringify({ ...draft, step: 4, seen: 4 }))).toMatchObject({
      step: 3,
      seen: 3,
    });
  });

  it("drops broken items and rejects non-drafts", () => {
    const got = parseLoraDraft(JSON.stringify({ ...draft, items: { a: { caption: 1 } }, refs: 5 }));
    expect(got?.items).toEqual({});
    expect(got?.refs).toBeNull();
    expect(parseLoraDraft("nope")).toBeNull();
    expect(parseLoraDraft(JSON.stringify({ step: 2 }))).toBeNull();
  });
});
