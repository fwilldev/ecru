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
  nsfw: true,
  source: "import",
  imported: [
    {
      assetId: "z1",
      name: "0001.png",
      group: "face",
      caption: "a close-up portrait",
      zipCaption: null,
      nude: true,
      analyzed: true,
    },
  ],
  vision: { providerId: "openrouter", model: "google/gemini-flash" },
  zipCaptions: false,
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

  it("reads an old draft (before NSFW and import) with defaults", () => {
    const { nsfw, source, imported, vision, zipCaptions, ...old } = draft;
    expect(parseLoraDraft(JSON.stringify(old))).toMatchObject({
      nsfw: false,
      source: "generate",
      imported: [],
      vision: null,
      zipCaptions: true,
    });
    void [nsfw, source, imported, vision, zipCaptions];
  });

  it("drops broken imported images and unknown groups", () => {
    const got = parseLoraDraft(
      JSON.stringify({ ...draft, imported: [{ name: "x" }, { assetId: "a", group: "hands" }] }),
    );
    expect(got?.imported).toEqual([
      { assetId: "a", name: "", group: "other", caption: "", zipCaption: null, analyzed: false },
    ]);
  });

  it("drops broken items and rejects non-drafts", () => {
    const got = parseLoraDraft(JSON.stringify({ ...draft, items: { a: { caption: 1 } }, refs: 5 }));
    expect(got?.items).toEqual({});
    expect(got?.refs).toBeNull();
    expect(parseLoraDraft("nope")).toBeNull();
    expect(parseLoraDraft(JSON.stringify({ step: 2 }))).toBeNull();
  });
});
