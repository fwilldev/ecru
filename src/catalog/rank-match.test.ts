import { describe, expect, it } from "vitest";
import rankings from "../../config/rankings/artificialanalysis.json";
import names from "./fixtures/catalog-names.json";
import { makersDiffer, matchEntry, normName, type Aliases, type RankEntry } from "./rank-match";

// Real catalog names (pnpm rankings:check --write-fixture) against the bundled AA snapshot.
type Board = "t2i" | "edit" | "t2v" | "i2v";
const boards = rankings.boards as Record<Board, RankEntry[]>;
const fixture = names as Record<Board, [string, string, string][]>;
// The confirmed entries of config/rankings/aliases.yaml.
const ALIASES: Aliases = {
  "wan-2-7": ["WAN 2.7 Image"],
  "wan-2-7-pro": ["WAN 2.7 Image Pro"],
  "muse-image-1.0": ["Muse Image 1.0"],
  "gpt-image-2": ["GPT-5.4 Image 2"],
};

const find = (board: Board, name: string, id?: string) => {
  const q = fixture[board].find(([n, i]) => n === name && (!id || i === id));
  if (!q) throw new Error(`not in the fixture: ${board} ${name}`);
  return matchEntry({ name: q[0], id: q[1], maker: q[2] || undefined }, boards[board], ALIASES);
};

describe("matchEntry on real catalog names", () => {
  it("matches the known pairs", () => {
    expect(find("t2i", "Qwen Image 3", "image:qwen/qwen-image-3")?.entry.slug).toBe(
      "qwen-image-3-0",
    );
    expect(find("t2i", "Qwen Image 3 Pro", "image:qwen/qwen-image-3-pro")?.entry.slug).toBe(
      "qwen-image-3-0-pro",
    );
    expect(find("t2i", "Hy Image 3.5 Preview")?.entry.slug).toBe("hunyuanimage-3-5-preview");
    expect(find("t2i", "Ideogram 4.0")).toMatchObject({
      entry: { name: "Ideogram 4.0" },
      upTo: false,
    });
    expect(find("t2i", "FIBO 2")?.entry.slug).toBe("fibo-2-0");
    expect(find("t2v", "Kling 3.0 Pro")).toMatchObject({
      entry: { name: "Kling 3.0 1080p (Pro)" },
      upTo: false,
    });
    expect(find("t2v", "HeyGen Video", "video:heygen/heygen-video-1")?.entry.slug).toBe(
      boards.t2v.find((e) => e.name === "HeyGen Video 1")?.slug,
    );
    expect(find("t2i", "WAN 2.7 Image")?.entry.slug).toBe("wan-2-7");
    expect(find("t2i", "Muse Image 1.0")?.entry.slug).toBe("muse-image-1.0");
  });

  it("takes the best variant as 'up to' when the offer names none", () => {
    const flux = find("t2i", "FLUX 3.1 Image", "image:black-forest-labs/flux-3-1-image");
    const variants = boards.t2i.filter((e) => normName(e.name) === "flux 3 1 image");
    expect(variants.length).toBe(2);
    expect(flux?.upTo).toBe(true);
    expect(flux?.entry.elo).toBe(Math.max(...variants.map((e) => e.elo)));
    expect(find("t2i", "GPT Image 2", "image:openai/gpt-image-2")).toMatchObject({
      entry: { name: "GPT Image 2 (high)" },
      upTo: true,
    });
  });

  it("gives OpenRouter's GPT-5.4 Image 2 the Elo of GPT Image 2 by alias", () => {
    expect(find("t2i", "GPT-5.4 Image 2")?.entry.name).toBe("GPT Image 2 (high)");
  });

  it("leaves the known non-pairs without an Elo", () => {
    // Another dated release, a qualifier the id drops, models AA does not rank, unconfirmed pairs.
    expect(find("t2i", "Qwen Image 2.0 Pro (2026-03-03)")).toBeUndefined();
    expect(find("t2v", "Seedance 2.0 Turbo")).toBeUndefined();
    expect(find("t2i", "Seedream 5.0 Flash", "bytedance/seedream-v5.0-flash")).toBeUndefined();
    expect(find("t2i", "Recraft V4.1", "image:recraft/recraft-v4.1")).toBeUndefined();
    expect(find("t2i", "FLUX.2 Turbo")).toBeUndefined();
  });

  it("never matches across makers", () => {
    expect(makersDiffer("ByteDance Seed", "bytedance")).toBe(false);
    expect(makersDiffer("Qwen", "Alibaba")).toBe(false);
    expect(makersDiffer("MiniMax", "Fal")).toBe(false);
    expect(makersDiffer("Google", "Meta")).toBe(true);
    expect(matchEntry({ name: "Muse Image", maker: "Google" }, boards.t2i)).toBeUndefined();
    expect(matchEntry({ name: "Muse Image", maker: "Meta" }, boards.t2i)).toBeDefined();
  });

  it("keeps the match rate (distinct names with an Elo per board)", () => {
    const rate = (b: Board) => {
      const keys = new Map<string, boolean>();
      for (const [name, id, maker] of fixture[b]) {
        const hit = !!matchEntry({ name, id, maker: maker || undefined }, boards[b], ALIASES);
        keys.set(normName(name), keys.get(normName(name)) || hit);
      }
      return [...keys.values()].filter(Boolean).length;
    };
    // Measured 2026-12-13 (docs/phase-reports/model-data.md); lower means a regression.
    expect(rate("t2i")).toBeGreaterThanOrEqual(65);
    expect(rate("edit")).toBeGreaterThanOrEqual(55);
    expect(rate("t2v")).toBeGreaterThanOrEqual(33);
    expect(rate("i2v")).toBeGreaterThanOrEqual(34);
  });
});
