import { describe, expect, it } from "vitest";
import { withCharacter } from "../characters/phrase";
import type { CatalogModel } from "../catalog/types";
import { diffWords, findModel, recreateValues, splitSent } from "./recreate";

const outfits = [{ name: "Coat", prompt: "a red wool coat" }];

describe("splitSent", () => {
  it.each([
    ["Mara, adult woman", "a red wool coat"],
    ["Mara, adult woman", ""],
    ["", "a red wool coat"],
    ["", ""],
  ])("undoes withCharacter (phrase %j, wear %j)", (phrase, wear) => {
    const sent = withCharacter("A portrait in the rain", phrase, wear);
    const got = splitSent(sent, "Mara, adult woman", outfits);
    expect(got.prompt.replace(/\.$/, "")).toBe("A portrait in the rain");
    expect(got.phraseOn).toBe(!!phrase);
    expect(got.outfit).toBe(wear ? "Coat" : undefined);
  });

  it("leaves a prompt without the phrase alone", () => {
    expect(splitSent("A cat", "Mara", outfits)).toEqual({ prompt: "A cat", phraseOn: false });
  });
});

describe("findModel", () => {
  const m = (provider: string, model: string, name: string) =>
    ({ provider, model, name }) as CatalogModel;
  const cat = [m("a", "flux", "Flux"), m("b", "flux-x", "Flux")];
  const asset = { provider: "gone", model: "flux", modelName: "Flux" };
  it("prefers the exact offer, then the same model elsewhere, else none", () => {
    expect(findModel(cat, cat, { provider: "b", model: "flux-x", modelName: "Flux" })).toEqual({
      model: cat[1],
      exact: true,
    });
    expect(findModel(cat, cat, asset)).toEqual({ model: cat[0], exact: false });
    expect(findModel(cat, [], asset).model).toBeUndefined();
  });
});

describe("recreateValues", () => {
  const model = {
    controls: [
      { kind: "seed", field: "seed" },
      { kind: "aspect_ratio", field: "ar", options: [] },
    ],
    extra: { steps: { type: "integer" } },
  } as unknown as CatalogModel;
  it("keeps the model's fields and falls back to the asset seed", () => {
    expect(recreateValues(model, { prompt: "x", ar: "16:9", steps: 4, other: 1 }, 42)).toEqual({
      ar: "16:9",
      steps: 4,
      seed: 42,
    });
    expect(recreateValues(model, { seed: 7 }, 42)).toEqual({ seed: 7 });
  });
});

describe("diffWords", () => {
  it("marks added and removed words", () => {
    expect(diffWords("a kitchen behind her", "a living room behind her")).toEqual([
      { text: "a ", kind: "same" },
      { text: "living room ", kind: "add" },
      { text: "kitchen ", kind: "del" },
      { text: "behind her ", kind: "same" },
    ]);
  });
});
