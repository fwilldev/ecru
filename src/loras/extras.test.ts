import { describe, expect, it } from "vitest";
import { ADULT_PROMPT } from "../characters/characters";
import {
  countLabel,
  extraCaption,
  extraCaptionOf,
  extraPrompt,
  extrasDataset,
  newExtra,
  parseExtras,
  undescribed,
  type Extra,
} from "./extras";

const lib = (caption = "", assetId: string | null = "a1"): Extra => ({
  id: "extra:1",
  group: "upper",
  ...(assetId ? { assetId } : {}),
  caption,
  source: "library",
  own: true,
});

describe("extra images", () => {
  it("prompt: identity, framing, the user's text, clothed and adult", () => {
    const p = extraPrompt("face", "short blonde bob haircut, in a sunny café.", "Mara, 30", false);
    expect(p).toContain("same person as in the reference images");
    expect(p).toContain(": Mara, 30.");
    expect(p).toContain(
      "Close-up portrait, head and shoulders, short blonde bob haircut, in a sunny café.",
    );
    expect(p).toContain("Fully clothed");
    expect(p.endsWith(ADULT_PROMPT)).toBe(true);
  });

  it("prompt with NSFW on drops the clothing rule but stays adult; other has no framing", () => {
    const p = extraPrompt("other", "on a beach", "", true);
    expect(p).not.toMatch(/clothed|Close-up|Upper-body|Full-body/);
    expect(p).toContain("on a beach.");
    expect(p).toContain(ADULT_PROMPT);
  });

  it("default caption: framing + the user's text in the base's style", () => {
    expect(extraCaption("face", "short blonde bob haircut, in a sunny café.", "natural")).toBe(
      "A close-up portrait, short blonde bob haircut, in a sunny café.",
    );
    expect(extraCaption("full", "Short Bob,  sunny café", "tags")).toBe(
      "full body, short bob, sunny café",
    );
    expect(extraCaption("other", "red glasses", "natural")).toBe("Red glasses.");
  });

  it("an empty description falls back to the framing caption and counts as undescribed", () => {
    expect(extraCaptionOf(lib(), "natural")).toBe("An upper-body photo.");
    expect(extraCaptionOf(lib(), "tags")).toBe("upper body");
    expect(extraCaptionOf(lib("  wearing red glasses "), "tags")).toBe("wearing red glasses");
    expect(undescribed([lib(), lib("x"), lib("", null)])).toBe(1);
  });

  it("dataset: ready extras with the trigger in front; a pending prompt extra stays out", () => {
    expect(extrasDataset([lib("with glasses"), lib("", null)], "natural", "mara_ecru")).toEqual([
      { assetId: "a1", caption: "mara_ecru, with glasses" },
    ]);
  });

  it("count label", () => {
    expect(countLabel(50, 0, 0)).toBe("50");
    expect(countLabel(50, 4, 0)).toBe("50 + 4");
    expect(countLabel(50, 0, 3)).toBe("50 + 3");
    expect(countLabel(50, 4, 3)).toBe("50 + 4 + 3");
  });

  it("draft field: round-trips, drops broken entries, old drafts read []", () => {
    const e = newExtra("face", {
      assetId: "z",
      caption: "c",
      source: "prompt",
      prompt: "bob",
      generated: true,
    });
    expect(e.id).toMatch(/^extra:[0-9a-f-]{36}$/);
    expect(parseExtras(JSON.parse(JSON.stringify([e, lib()])))).toEqual([e, lib()]);
    expect(
      parseExtras([{ id: "x", group: "face", source: "file" }, { ...lib(), group: "hands" }, 5]),
    ).toEqual([]);
    expect(parseExtras(undefined)).toEqual([]);
  });
});
