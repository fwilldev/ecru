import { describe, expect, it } from "vitest";
import en from "../i18n/en.json";
import { viewPrompt } from "./characters";
import { emptyFields } from "./fields";
import {
  TRAIT_GROUPS,
  applyTraits,
  cleanTraits,
  composeTraits,
  shuffleTraits,
  toggleTrait,
  type TraitSelection,
} from "./traits";

/** Deterministic generator (mulberry32). */
const seeded = (seed: number) => () => {
  let t = (seed += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe("influencer traits", () => {
  it("compose readable field text, pronouns following the gender", () => {
    const sel: TraitSelection = {
      gender: ["man"],
      age: ["late20s"],
      vibe: ["fitness"],
      eyeColor: ["hazel"],
      hairstyle: ["fade"],
      hairColor: ["darkBrown"],
      build: ["athletic"],
      features: ["freckles", "glasses"],
    };
    expect(composeTraits(sel)).toEqual({
      general: "a man, in his late 20s, fitness influencer, sporty and energetic",
      face: "hazel eyes",
      hair: "short fade with a textured top, dark brown color",
      body: "athletic build",
      features: "light freckles, wears stylish glasses",
    });
    expect(composeTraits({ age: ["30s"] }).general).toBe("a person, in her 30s");
  });

  it("toggle single groups by replacing, multi groups by adding", () => {
    let sel = toggleTrait({}, "gender", "woman");
    sel = toggleTrait(sel, "gender", "man");
    expect(sel.gender).toEqual(["man"]);
    sel = toggleTrait(toggleTrait(sel, "features", "freckles"), "features", "dimples");
    expect(sel.features).toEqual(["freckles", "dimples"]);
    expect(toggleTrait(sel, "gender", "man").gender).toBeUndefined();
  });

  it("replace only the part the tiles wrote; user text stays", () => {
    const a = { gender: ["woman"], age: ["mid20s"] };
    let f = applyTraits(emptyFields(), {}, a);
    expect(f.general).toBe("a woman, in her mid 20s");
    f = { ...f, general: `${f.general}, warm smile` };
    const b = { gender: ["woman"], age: ["30s"] };
    f = applyTraits(f, a, b);
    expect(f.general).toBe("a woman, in her 30s, warm smile");
    // Edited away: the new part goes in front, nothing is lost.
    f = applyTraits({ ...f, general: "my own words" }, b, { gender: ["man"] });
    expect(f.general).toBe("a man, my own words");
    // Clearing removes the managed part.
    expect(applyTraits(f, { gender: ["man"] }, {}).general).toBe("my own words");
  });

  it("shuffle: plausible, adult, gender-consistent", () => {
    const ages = TRAIT_GROUPS.find((g) => g.id === "age")?.options ?? [];
    for (const o of ages) expect(o.text).not.toMatch(/\b(1\d|teen|child|kid|girl|boy)\b/i);
    for (let i = 0; i < 300; i++) {
      const sel = shuffleTraits(seeded(i));
      const gender = sel.gender?.[0];
      expect(gender === "woman" || gender === "man").toBe(true);
      expect(sel.hairstyle).toHaveLength(1);
      for (const g of TRAIT_GROUPS) {
        for (const id of sel[g.id] ?? []) {
          const o = g.options.find((x) => x.id === id);
          expect(o).toBeDefined();
          if (o?.only) expect(o.only).toBe(gender);
        }
        if (!g.multi) expect((sel[g.id] ?? []).length).toBeLessThanOrEqual(1);
      }
      if (gender === "woman") expect(sel.facialHair).toBeUndefined();
      expect(new Set(sel.features ?? []).size).toBe((sel.features ?? []).length);
    }
  });

  it("clean stored selections and label every tile", () => {
    expect(cleanTraits({ gender: ["man", "woman"], bogus: ["x"], age: ["teen", "40s"] })).toEqual({
      gender: ["man"],
      age: ["40s"],
    });
    const labels = en.influencer as unknown as {
      group: Record<string, string>;
      option: Record<string, Record<string, string>>;
    };
    for (const g of TRAIT_GROUPS) {
      expect(labels.group[g.id]).toBeTruthy();
      for (const o of g.options) expect(labels.option[g.id]?.[o.id]).toBeTruthy();
    }
  });

  it("face from a photo keeps the person of the reference", () => {
    const p = viewPrompt("face", "a woman in her 20s", { fromPhoto: true });
    expect(p).toContain("same person as in the reference image");
    expect(p).toContain("at least 21");
  });
});
