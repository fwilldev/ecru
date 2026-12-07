import { describe, expect, it } from "vitest";
import { viewPrompt } from "./characters";
import {
  characterText,
  emptyFields,
  insertSuggestion,
  outfitView,
  parseCharacter,
  parseExpand,
  parseFieldSuggestions,
  parseIdeas,
  parseOutfitView,
  serializeCharacter,
} from "./fields";

const DESCRIPTION = "a man in his forties, medium build, short grey hair, trimmed grey beard";

const fields = {
  ...emptyFields(),
  general: "a woman in her thirties, Mediterranean.",
  face: "oval face,\ngreen eyes",
  hair: "short dark curls",
};

describe("character fields", () => {
  it("round-trip through the stored description, outfits included", () => {
    const spec = {
      fields,
      outfits: [{ name: "Casual: weekend", prompt: "denim jacket, white tee" }],
    };
    const text = serializeCharacter(spec);
    expect(text).toBe(
      "General: a woman in her thirties, Mediterranean.\nFace: oval face, green eyes\nHair: short dark curls\nOutfit Casual weekend: denim jacket, white tee",
    );
    expect(parseCharacter(text)).toEqual({
      fields: { ...fields, face: "oval face, green eyes" },
      outfits: [{ name: "Casual weekend", prompt: "denim jacket, white tee" }],
    });
  });

  it("a plain description from before the fields lands in General", () => {
    expect(parseCharacter(DESCRIPTION)).toEqual({
      fields: { ...emptyFields(), general: DESCRIPTION },
      outfits: [],
    });
    expect(parseCharacter("tall man\nHair: red").fields).toMatchObject({
      general: "tall man",
      hair: "red",
    });
  });

  it("composes the prompt: General leads, the rest labelled; General alone stays unchanged", () => {
    expect(characterText(fields)).toBe(
      "a woman in her thirties, Mediterranean; face: oval face, green eyes; hair: short dark curls",
    );
    expect(characterText({ ...emptyFields(), general: DESCRIPTION })).toBe(DESCRIPTION);
    expect(viewPrompt("face", characterText({ ...emptyFields(), general: DESCRIPTION }))).toBe(
      viewPrompt("face", DESCRIPTION),
    );
    expect(characterText({ ...emptyFields(), body: "slim" })).toBe("a person; body: slim");
  });

  it("outfit prompts replace the clothing and keep the adult rule", () => {
    const p = viewPrompt("body", "a man", { outfit: "navy suit.", underwear: true });
    expect(p).toContain("wearing navy suit,");
    expect(p).not.toContain("underwear");
    expect(p).toContain("at least 21");
    expect(viewPrompt("back", "a man", { outfit: "navy suit" })).toContain("back view");
  });

  it("outfit views round-trip", () => {
    expect(outfitView("Night: out", "side")).toBe("outfit:Night out:side");
    expect(parseOutfitView("outfit:Night out:side")).toEqual({ name: "Night out", side: "side" });
    expect(parseOutfitView("side")).toBeNull();
  });

  it("inserts a suggestion: replace when empty, else append", () => {
    expect(insertSuggestion("  ", "red hair")).toBe("red hair");
    expect(insertSuggestion("long,", "red hair")).toBe("long, red hair");
  });
});

describe("prompt AI answers", () => {
  it("field suggestions: one per line, bullets and quotes stripped, at most four", () => {
    expect(
      parseFieldSuggestions(
        'Here are options:\n- "short red bob"\n2. long black braid\n**pixie cut**\n\nbuzz cut\nmohawk',
      ),
    ).toEqual(["short red bob", "long black braid", "pixie cut", "buzz cut"]);
  });

  it("expand: JSON per field, tolerant of fences and labels; plain text falls back to General", () => {
    expect(
      parseExpand('```json\n{"general": "a man", "Face": "square jaw", "hair": "", "x": 1}\n```'),
    ).toEqual({ general: "a man", face: "square jaw" });
    expect(parseExpand("A tall man with red hair.")).toEqual({
      general: "A tall man with red hair.",
    });
    expect(parseExpand("{broken")).toEqual({ general: "{broken" });
    expect(parseExpand("")).toEqual({});
  });

  it("character ideas: JSON array, or `Name: description` lines", () => {
    expect(
      parseIdeas('Sure:\n[{"name": "Mara", "general": "woman, 30s", "hair": "red"}, {"name": ""}]'),
    ).toEqual([{ name: "Mara", fields: { general: "woman, 30s", hair: "red" } }]);
    expect(parseIdeas("Mara: tall woman, 30s\n- **Ivo**: wiry man")).toEqual([
      { name: "Mara", fields: { general: "tall woman, 30s" } },
      { name: "Ivo", fields: { general: "wiry man" } },
    ]);
    expect(parseIdeas('[{"name": "Mara", "general": ')).toEqual([]);
  });
});
