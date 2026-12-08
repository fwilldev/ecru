import { describe, expect, it } from "vitest";
import { parseCharacter, serializeCharacter, emptyFields } from "./fields";
import { defaultPhrase, phraseOf, withPhrase } from "./phrase";

describe("character prompt phrase", () => {
  it("is appended once, as its own sentence", () => {
    expect(withPhrase("A woman on a pier", "Mara, olive skin")).toBe(
      "A woman on a pier. Mara, olive skin",
    );
    expect(withPhrase("A woman on a pier!", "Mara")).toBe("A woman on a pier! Mara");
    expect(withPhrase("  ", "Mara")).toBe("Mara");
    expect(withPhrase("A pier", "  ")).toBe("A pier");
  });

  it("is not appended twice when the prompt already holds it", () => {
    const once = withPhrase("A pier at dusk", "Mara, olive skin.");
    expect(withPhrase(once, "Mara, olive skin.")).toBe(once);
    expect(withPhrase("mara,  OLIVE skin on a pier", "Mara, olive skin")).toBe(
      "mara,  OLIVE skin on a pier",
    );
  });

  it("defaults to the name plus the first sentence; a saved phrase wins", () => {
    const description = "General: woman in her thirties, calm. Likes the sea\nHair: dark curls";
    expect(defaultPhrase("Mara", description)).toBe("Mara, woman in her thirties, calm");
    expect(defaultPhrase("Ivo", "")).toBe("Ivo");
    expect(defaultPhrase("Ren", "Hair: black ponytail")).toBe("Ren, black ponytail");
    const saved = serializeCharacter({
      fields: { ...emptyFields(), general: "woman" },
      outfits: [],
      phrase: "Mara with green eyes",
    });
    expect(parseCharacter(saved).phrase).toBe("Mara with green eyes");
    expect(parseCharacter(saved).fields.general).toBe("woman");
    expect(phraseOf({ name: "Mara", description: saved })).toBe("Mara with green eyes");
    expect(phraseOf({ name: "Mara", description: "old free text" })).toBe("Mara, old free text");
  });
});
