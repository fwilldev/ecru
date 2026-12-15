import { describe, expect, it } from "vitest";
import rankings from "../../config/rankings/arena.json";
import names from "./fixtures/catalog-names.json";
import { makersDiffer, matchEntry, normName, type Aliases, type RankEntry } from "./rank-match";

// Real catalog names (pnpm rankings:check --write-fixture) against the bundled Arena snapshot.
type Board = "t2i" | "edit" | "t2v" | "i2v" | "v2v";
const boards = rankings.boards as Record<Board, RankEntry[]>;
const fixture = names as Record<Board, [string, string, string][]>;
// The confirmed entries of config/rankings/aliases.yaml.
const ALIASES: Aliases = {
  "muse-image": ["Muse Image 1.0"],
  "gpt-image-2-medium": ["GPT-5.4 Image 2"],
  "qwen-image-2512": ["Qwen Image 2512"],
  "cosmos3-super-text2image": ["Cosmos 3 Super"],
  "runway-gen-4": ["Runway Gen-4 Image", "Gen-4 Image"],
  "wan-2-7-image": ["Wan 2.7"],
  "wan-2-7-image-pro": ["Wan 2.7 Pro"],
  "gemini-omni-1-1-flash": ["Gemini Omni Flash 1.1"],
};

const find = (board: Board, name: string, id?: string) => {
  const q = fixture[board].find(([n, i]) => n === name && (!id || i === id));
  if (!q) throw new Error(`not in the fixture: ${board} ${name}`);
  return matchEntry({ name: q[0], id: q[1], maker: q[2] || undefined }, boards[board], ALIASES);
};
const named = (board: Board, name: string) => find(board, name)?.entry.name;

describe("matchEntry on real catalog names", () => {
  it("matches the known pairs", () => {
    expect(named("t2i", "Seedream 5.5")).toBe("Seedream 5.5");
    expect(named("edit", "Seedream 5.5")).toBe("Seedream 5.5");
    expect(named("t2i", "Qwen Image 3 Pro")).toBe("Qwen-Image-3.0-Pro");
    expect(named("t2i", "FLUX.2 Pro")).toBe("FLUX.2 [pro]");
    expect(named("t2i", "Wan 2.7")).toBe("Wan 2.7 Image");
    expect(named("t2i", "Muse Image 1.0")).toBe("Muse Image");
    expect(named("t2i", "Qwen Image 2512")).toBe("Qwen-Image (2512)");
    expect(named("i2v", "Pixverse v5.6")).toBe("PixVerse V5.6");
  });

  it("drops Arena's Gemini prefix of Nano Banana", () => {
    expect(matchEntry({ name: "Nano Banana 3", maker: "Google" }, boards.t2i)?.entry.name).toBe(
      "Gemini Nano Banana 3",
    );
  });

  it("reads Arena's qualifiers: codenames, resolution, audio, dates", () => {
    // The codename in brackets is a second key; a preview's codename stays a preview.
    expect(named("t2i", "Nano Banana Pro")).toBe("Gemini 3 Pro Image (nano-banana-pro, 2K)");
    expect(named("t2i", "Nano Banana Pro Preview")).toBe(
      "Gemini 3 Pro Image Preview (nano-banana-pro)",
    );
    expect(find("t2i", "Nano Banana Pro")?.upTo).toBe(false);
    // Resolution and audio say nothing about the model.
    expect(find("t2v", "Seedance 2.0")).toMatchObject({
      entry: { name: "Dreamina Seedance 2.0 (720p)" },
      upTo: false,
    });
    expect(named("t2v", "Veo 3.1")).toBe("Veo 3.1 (Audio)");
    // An unbracketed date suffix, and an undated offer prefers the undated entry.
    expect(named("t2v", "Kling 4.0")).toBe("kling-4.0-20261103");
    expect(named("t2i", "Grok Imagine Image 2.0")).toBe("Grok Imagine Image 2.0");
    expect(named("edit", "Grok Imagine Image Quality")).toBe(
      "Grok Imagine Image (Quality, 20260519)",
    );
  });

  it("takes the best variant as 'up to' when the offer names none", () => {
    expect(find("t2i", "GPT Image 2.6 Sunburst")).toMatchObject({
      entry: { name: "GPT-Image-2.6 Sunburst (Medium)" },
      upTo: true,
    });
    expect(find("t2i", "Ideogram 4.0")).toMatchObject({
      entry: { name: "Ideogram 4.0 (Quality)" },
      upTo: true,
    });
  });

  it("gives OpenRouter's GPT-5.4 Image 2 the score of GPT Image 2 by alias", () => {
    expect(named("t2i", "GPT-5.4 Image 2")).toBe("GPT-Image-2 (Medium)");
  });

  it("leaves the known non-pairs without a score", () => {
    // Another dated release, a qualifier the id drops, models Arena does not rank, a preview only.
    expect(find("t2i", "Qwen Image 2.0 Pro (2026-03-03)")).toBeUndefined();
    expect(find("t2v", "Seedance 2.0 Turbo")).toBeUndefined();
    expect(find("t2i", "Seedream 5.0 Flash", "bytedance/seedream-v5.0-flash")).toBeUndefined();
    expect(find("t2i", "Recraft V4.1", "image:recraft/recraft-v4.1")).toBeUndefined();
    expect(find("t2i", "FLUX.2 Turbo")).toBeUndefined();
    expect(find("t2i", "Nano Banana")).toBeUndefined();
  });

  it("never matches across makers", () => {
    expect(makersDiffer("ByteDance Seed", "bytedance")).toBe(false);
    expect(makersDiffer("Qwen", "alibaba")).toBe(false);
    expect(makersDiffer("black-forest-labs", "bfl")).toBe(false);
    expect(makersDiffer("Luma", "luma-ai")).toBe(false);
    expect(makersDiffer("MiniMax", "Fal")).toBe(false);
    expect(makersDiffer("Google", "meta")).toBe(true);
    expect(matchEntry({ name: "Muse Image", maker: "Google" }, boards.t2i)).toBeUndefined();
    expect(matchEntry({ name: "Muse Image", maker: "Meta" }, boards.t2i)).toBeDefined();
  });

  it("keeps the match rate (distinct names with a score per board)", () => {
    const rate = (b: Board) => {
      const keys = new Map<string, boolean>();
      for (const [name, id, maker] of fixture[b]) {
        const hit = !!matchEntry({ name, id, maker: maker || undefined }, boards[b], ALIASES);
        keys.set(normName(name), keys.get(normName(name)) || hit);
      }
      return [...keys.values()].filter(Boolean).length;
    };
    // Measured 2026-12-15 (docs/phase-reports/model-data.md); lower means a regression.
    expect(rate("t2i")).toBeGreaterThanOrEqual(62);
    expect(rate("edit")).toBeGreaterThanOrEqual(44);
    expect(rate("t2v")).toBeGreaterThanOrEqual(32);
    expect(rate("i2v")).toBeGreaterThanOrEqual(34);
    expect(rate("v2v")).toBeGreaterThanOrEqual(8);
  });
});
