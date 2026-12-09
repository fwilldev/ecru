import { describe, expect, it } from "vitest";
import { parseQuery } from "../library/filter";
import { SETTINGS, categoryOf } from "../../shell/settings-registry";
import { FAQ, parseFaq } from "../../help/faq";
import { normalizeTag, parseAutoTags } from "../../prompt-ai/prompts";
import { excerpt } from "./search";

describe("search prefixes", () => {
  it("splits prefixed terms from the free words", () => {
    expect(parseQuery('red tag:Neon provider:spicy prompt:"black cat" car')).toEqual({
      text: "red car",
      tag: ["neon"],
      provider: ["spicy"],
      prompt: ["black cat"],
    });
    expect(parseQuery("tag: hello").tag).toEqual([]);
    expect(parseQuery("TAG:a tag:b").tag).toEqual(["a", "b"]);
  });

  it("marks the first searched term in the prompt", () => {
    expect(excerpt("A black cat on a roof", parseQuery("cat"))).toEqual([
      "A black ",
      "cat",
      " on a roof",
    ]);
  });
});

const SOURCES = import.meta.glob<string>("../../**/*.tsx", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** Every `"<category>.<name>"` literal on a line with `data-setting-id` in src. */
function settingIdsInCode(): Set<string> {
  const out = new Set<string>();
  for (const text of Object.values(SOURCES))
    for (const line of text.split("\n"))
      if (line.includes("data-setting-id"))
        for (const m of line.matchAll(/"([a-z]+\.[A-Za-z]+)"/g)) if (m[1]) out.add(m[1]);
  return out;
}

describe("settings registry", () => {
  it("has an entry for every data-setting-id and an element for every entry", () => {
    const inCode = [...settingIdsInCode()].sort();
    expect(SETTINGS.map((s) => s.id).sort()).toEqual(inCode);
  });

  it("files every setting under its category", () => {
    for (const s of SETTINGS) expect(s.id.startsWith(`${categoryOf(s.id)}.`)).toBe(true);
  });
});

describe("faq", () => {
  it("loads the nine entries with a question and text", () => {
    expect(FAQ).toHaveLength(9);
    for (const f of FAQ) {
      expect(f.question.endsWith("?") || f.question.length > 10).toBe(true);
      expect(f.body.length).toBeGreaterThan(0);
    }
    expect(parseFaq("x", "# Q?\n\nOne\nline.\n\nTwo.")).toEqual({
      id: "x",
      question: "Q?",
      body: ["One line.", "Two."],
    });
  });
});

describe("auto-tags", () => {
  it("normalizes to the router's rule", () => {
    expect(normalizeTag(" Golden Hour ")).toBe("golden-hour");
    expect(normalizeTag("#Neon_City!")).toBe("neon-city");
  });

  it("takes 3 tags, drops duplicates and the character's tag", () => {
    expect(
      parseAutoTags('```json\n["Portrait", "neon city", "portrait", "Mila", "night"]\n```', [
        "Mila",
      ]),
    ).toEqual(["portrait", "neon-city", "night"]);
    expect(parseAutoTags("1. beach\n2. sunset\n3. Calm Sea\n4. extra")).toEqual([
      "beach",
      "sunset",
      "calm-sea",
    ]);
  });
});
