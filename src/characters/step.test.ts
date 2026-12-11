import { describe, expect, it } from "vitest";
import type { Character } from "../core";
import { characterOutfits } from "./characters";
import { parseCharacter, serializeCharacter } from "./fields";
import { applyCharacterStep, characterChanges, stepImages } from "./step";

const ecru: Character = {
  id: "c1",
  name: "Ecru",
  refName: "Ecru",
  description:
    "General: adult woman, 30s\nHair: long brown hair\nPrompt phrase: Ecru, brown hair\nOutfit Casual: jeans and a white t-shirt",
  images: [
    { view: "face", assetId: "f1" },
    { view: "outfit:Casual:front", assetId: "c-front" },
    { view: "outfit:Gala:front", assetId: "g-front" },
  ],
  updatedAt: "",
};

describe("applyCharacterStep", () => {
  it("saves a new outfit with its sides, serialised like the Studio", () => {
    const out = applyCharacterStep(ecru, {
      character_op: "add_outfit",
      character: "ecru",
      outfit: "Hand:werk",
      outfit_prompt: "blue overalls, brown boots",
      images: { front: "h1", back: "h3" },
    });
    expect(out.id).toBe("c1");
    expect(out.name).toBe("Ecru");
    const spec = parseCharacter(ecru.description);
    expect(out.description).toBe(
      serializeCharacter({
        ...spec,
        outfits: [...spec.outfits, { name: "Hand werk", prompt: "blue overalls, brown boots" }],
      }),
    );
    const o = characterOutfits({ ...ecru, ...out }).find((x) => x.name === "Hand werk");
    expect(o?.prompt).toBe("blue overalls, brown boots");
    expect(o?.images.map((i) => [i.side, i.assetId])).toEqual([
      ["front", "h1"],
      ["back", "h3"],
    ]);
  });

  it("updates an outfit's prompt and only the given sides; an image-only outfit gets a prompt line", () => {
    const out = applyCharacterStep(ecru, {
      character_op: "update_outfit",
      character: "Ecru",
      outfit: "gala",
      outfit_prompt: "black evening dress",
      images: { front: "g2", side: "g-side" },
    });
    const gala = characterOutfits({ ...ecru, ...out }).find((o) => o.name === "Gala");
    expect(gala?.prompt).toBe("black evening dress");
    expect(gala?.images.map((i) => i.assetId)).toEqual(["g2", "g-side"]);
    // The replaced front stays with the character as an extra.
    expect(out.images).toContainEqual({ view: "extra:g-front", assetId: "g-front" });
  });

  it("renames and removes outfits without losing images", () => {
    const renamed = applyCharacterStep(ecru, {
      character_op: "rename_outfit",
      character: "Ecru",
      outfit: "Casual",
      rename: "Weekend",
    });
    expect(renamed.description).toContain("Outfit Weekend: jeans and a white t-shirt");
    expect(renamed.images).toContainEqual({ view: "outfit:Weekend:front", assetId: "c-front" });

    const removed = applyCharacterStep(ecru, {
      character_op: "remove_outfit",
      character: "Ecru",
      outfit: "Casual",
    });
    expect(removed.description).not.toContain("Casual");
    expect(removed.images).toContainEqual({ view: "extra:c-front", assetId: "c-front" });
    expect(removed.images).toHaveLength(ecru.images.length);
  });

  it("creates a character and updates fields, phrase and name with a readable diff", () => {
    const made = applyCharacterStep(undefined, {
      character_op: "create",
      character: " Mara ",
      fields: { general: "adult man, 40s", hair: "grey buzz cut" },
      images: { face: "m1" },
      extras: ["m2"],
    });
    expect(made).toEqual({
      id: null,
      name: "Mara",
      description: "General: adult man, 40s\nHair: grey buzz cut",
      images: [
        { view: "face", assetId: "m1" },
        { view: "extra:m2", assetId: "m2" },
      ],
    });

    const step = {
      character_op: "update" as const,
      character: "Ecru",
      rename: "Ecru Prime",
      fields: { hair: "short red hair", face: "green eyes" },
      phrase: "",
    };
    expect(applyCharacterStep(ecru, step).description).toBe(
      "General: adult woman, 30s\nFace: green eyes\nHair: short red hair\nOutfit Casual: jeans and a white t-shirt",
    );
    expect(characterChanges(ecru, step)).toEqual([
      { key: "name", from: "Ecru", to: "Ecru Prime" },
      { key: "face", from: "", to: "green eyes" },
      { key: "hair", from: "long brown hair", to: "short red hair" },
      { key: "phrase", from: "Ecru, brown hair", to: "" },
    ]);
  });

  it("adds images to a view and as extras; lists step images sides first", () => {
    const out = applyCharacterStep(ecru, {
      character_op: "add_images",
      character: "Ecru",
      images: { profile: "p1" },
      extras: ["x1", "f1"],
    });
    expect(out.images.slice(-2)).toEqual([
      { view: "profile", assetId: "p1" },
      { view: "extra:x1", assetId: "x1" },
    ]);
    expect(
      stepImages({
        character_op: "add_outfit",
        character: "Ecru",
        images: { back: "b", front: "{{step:1}}" },
      }).map((i) => i.view),
    ).toEqual(["front", "back"]);
  });
});
