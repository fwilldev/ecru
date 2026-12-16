import { afterEach, describe, expect, it } from "vitest";
import { arenaTopKeys, setIntel, modelIntel, type IntelData } from "./intel";
import { matchEntry, normName } from "./rank-match";
import type { CatalogModel } from "./types";

const entry = (slug: string, name: string, elo: number) => ({
  slug,
  name,
  creator: "",
  elo,
  ci95: 10,
});
const DATA: IntelData = {
  rankings: {
    boards: {
      t2i: [
        entry("gpt-image-2-6-sunburst-medium", "GPT-Image-2.6 Sunburst (Medium)", 1266),
        entry("flux-2-pro", "FLUX.2 [pro]", 1002),
        entry("x", "Mystery Model", 900),
      ],
      edit: [],
      t2v: [],
      i2v: [],
      v2v: [],
    },
  },
  aliases: { x: ["Mystery*"] },
  capabilities: { families: [{ match: ["flux 2*"], tags: ["photoreal"] }] },
};

const model = (name: string, over: Partial<CatalogModel> = {}): CatalogModel => ({
  provider: "p",
  model: name,
  name,
  modality: "image",
  tasks: ["t2i"],
  controls: [],
  extra: {},
  media: {},
  content: "filtered",
  ...over,
});

afterEach(() => setIntel(null));

describe("normName", () => {
  it("drops vendor prefixes, brackets-free suffixes and version punctuation", () => {
    expect(normName("GPT Image 2.6 Sunburst (max)")).toBe("gpt image 2 6 sunburst");
    expect(normName("Black Forest Labs: FLUX.2 [pro]")).toBe("flux 2 pro");
    expect(normName("Google Veo 4")).toBe("veo 4");
    expect(normName("Kling V3 · Text to Video")).toBe("kling 3");
    expect(normName("Seedream 4-5")).toBe("seedream 4 5");
    expect(normName("Qwen-Image-3.0-Pro")).toBe("qwen image 3 pro");
    expect(normName("Tencent: Hy Image 3.5 Preview")).toBe("hunyuan image 3 5 preview");
    expect(normName("HunyuanImage 3.5 (Preview)")).toBe("hunyuan image 3 5 preview");
    expect(normName("Kling 3.0 1080p (Pro)")).toBe("kling 3");
    expect(normName("Gemini Nano Banana 3")).toBe("nano banana 3");
    expect(normName("Luma Ray3")).toBe("ray 3");
    expect(normName("FLUX.2 [klein] 9B")).toBe("flux 2 klein 9b");
  });
});

describe("matchEntry", () => {
  const board = DATA.rankings.boards.t2i;
  it("matches by normalised name, then by alias prefix", () => {
    expect(matchEntry("OpenAI: GPT Image 2.6 Sunburst", board)?.entry.elo).toBe(1266);
    expect(matchEntry("Mystery Model Turbo", board, DATA.aliases)?.entry.slug).toBe("x");
    expect(matchEntry("Mystery Model Turbo", board)).toBeUndefined();
  });
});

describe("modelIntel", () => {
  it("is empty without data and derives tags from the catalog", () => {
    expect(modelIntel(model("FLUX.2 Turbo", { priceHint: { unit: "image", usd: 0.01 } }))).toEqual({
      tags: ["fast", "budget"],
    });
  });

  it("adds Elo with rank and curated tags", () => {
    setIntel(DATA);
    const got = modelIntel(model("FLUX.2 [pro]"), "t2i");
    expect(got.elo).toEqual({ board: "t2i", value: 1002, ci95: 10, rank: 2, total: 3 });
    // Arena ranked only the "(Medium)" variant: shown as "up to", naming it.
    expect(modelIntel(model("GPT Image 2.6 Sunburst"), "t2i").elo?.upTo).toBe(
      "GPT-Image-2.6 Sunburst (Medium)",
    );
    expect(got.tags).toContain("photoreal");
    expect(modelIntel(model("Unknown")).elo).toBeUndefined();
  });
});

describe("intel data from the core", () => {
  afterEach(() => setIntel(null));

  it("drops broken entries and reads a snapshot without the video edit board", () => {
    setIntel({
      ...DATA,
      rankings: {
        boards: {
          ...DATA.rankings.boards,
          v2v: undefined as unknown as [],
          t2i: [
            { ...entry("flux-2-pro", "FLUX.2 [pro]", 1002), votes: 1200 },
            { slug: "broken" } as unknown as ReturnType<typeof entry>,
          ],
        },
      },
    });
    expect(modelIntel(model("FLUX.2 [pro]"), "t2i").elo).toMatchObject({ value: 1002, total: 1 });
  });

  it("survives null parts (a comment-only aliases.yaml arrives as null)", () => {
    setIntel({
      ...DATA,
      aliases: null,
      capabilities: null,
    } as unknown as IntelData);
    expect(() => modelIntel(model("Unranked Model"))).not.toThrow();
    expect(modelIntel(model("GPT Image 2.6 Sunburst")).elo?.value).toBe(1266);
  });
});

describe("arenaTopKeys", () => {
  it("marks models in the top 10 of one of their boards, by display name", () => {
    const t2i = Array.from({ length: 12 }, (_, i) =>
      entry(`m-${i + 1}`, `Model ${i + 1}`, 1500 - i),
    );
    setIntel({ ...DATA, aliases: {}, rankings: { boards: { ...DATA.rankings.boards, t2i } } });
    const keys = arenaTopKeys([
      model("Model 1"),
      model("Model 10", { provider: "q" }),
      model("Model 11"),
      model("Unranked"),
      model("Model 2", { modality: "video", tasks: ["t2v"] }),
    ]);
    expect(keys).toEqual(["media:model 1", "media:model 10"]);
  });

  it("is empty without rankings", () => {
    expect(arenaTopKeys([model("Model 1")])).toEqual([]);
  });
});
