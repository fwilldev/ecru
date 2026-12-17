import { describe, expect, it } from "vitest";
import type { Character } from "../core";
import { actions, getState } from "./store";

const ch = (id: string, ids: string[]): Character =>
  ({
    id,
    name: id,
    refName: id,
    description: "",
    updatedAt: "",
    images: ids.map((assetId, i) => ({
      view: ["face", "body", "side"][i] ?? `extra:${assetId}`,
      assetId,
    })),
  }) as unknown as Character;

describe("switching characters in the Composer", () => {
  it("drops the previous character's images", () => {
    actions.setCharacters([ch("a", ["a1", "a2", "a3"]), ch("b", ["b1"])]);
    actions.useCharacter("a");
    const withA = getState().composer.slots.filter(Boolean);
    expect(withA.length).toBeGreaterThan(0);
    expect(withA.every((x) => x?.startsWith("a"))).toBe(true);

    actions.useCharacter("b");
    const withB = getState().composer.slots.filter(Boolean);
    expect(withB.some((x) => x?.startsWith("b"))).toBe(true);
    expect(withB.some((x) => x?.startsWith("a"))).toBe(false);
  });
});
