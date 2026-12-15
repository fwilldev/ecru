// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import "../../i18n";
import {
  ModelMenu,
  TooltipProvider,
  markKey,
  modelMarks,
  normModelName,
  setModelMarks,
} from "../../components";
import type { CatalogModel } from "../../catalog/types";
import { isFavorite, loadFavorites, noteFor, setFavorite } from "../../data/favorites";
import notes from "../../data/model-notes.json";
import {
  filterEntries,
  mediaEntries,
  shorten,
  sortEntries,
  textEntries,
  type ModelsDev,
} from "./data";

afterEach(cleanup);

const offer = (
  provider: string,
  name: string,
  extra: Partial<CatalogModel> = {},
): CatalogModel => ({
  provider,
  model: `${provider}/${name.toLowerCase().replace(/\s+/g, "-")}`,
  name,
  modality: "image",
  tasks: ["t2i"],
  controls: [],
  extra: {},
  media: {},
  content: "filtered",
  ...extra,
});

describe("model names and marks", () => {
  it("normalises spellings of the same model to one key", () => {
    const same = [
      "GPT Image 2.6 Sunburst",
      "OpenAI: GPT-Image 2.6 Sunburst",
      "gpt image v2.6 sunburst",
      "GPT Image 2.6 Sunburst · Text to Image",
    ].map(normModelName);
    expect(new Set(same)).toEqual(new Set(["gpt image 2.6 sunburst"]));
    expect(normModelName("FLUX.2 [pro]")).toBe(normModelName("FLUX.2 Pro"));
    expect(normModelName("anthropic/claude-opus-5.5")).toBe(normModelName("Claude Opus 5.5"));
    expect(normModelName("Seedream 5.0 Lite")).not.toBe(normModelName("Seedream 5.0 Pro"));
  });

  it("ships the three editorial picks as Recommended, never as favorites", () => {
    const picks = (notes.notes as { name: string; recommended?: boolean }[])
      .filter((n) => n.recommended)
      .map((n) => n.name);
    expect(picks).toEqual(["Seedream 5.5", "Nano Banana 3", "GPT Image 2.6 Sunburst"]);
    expect(modelMarks().recommended.has(markKey("media", "Nano Banana 3"))).toBe(true);
    expect(modelMarks().favorites.size).toBe(0);
    for (const n of notes.notes) expect(n.text.length, n.name).toBeLessThanOrEqual(260);
  });

  it("keeps favorites in localStorage in the browser preview", async () => {
    await setFavorite("media", "Seedream 5.5", true);
    expect(isFavorite("media", "seedream 5.5")).toBe(true);
    setModelMarks({ favorites: new Set() });
    await loadFavorites();
    expect(isFavorite("media", "Seedream 5.5")).toBe(true);
    await setFavorite("media", "Seedream 5.5", false);
    expect(modelMarks().favorites.size).toBe(0);
  });
});

describe("Models page rows", () => {
  const catalog = [
    offer("spicyapi", "Seedream 5.5", {
      tasks: ["t2i", "edit"],
      priceHint: { unit: "image", usd: 0.03 },
    }),
    offer("fal", "Seedream 5.5 Edit", { tasks: ["edit"], priceHint: { unit: "image", usd: 0.02 } }),
    offer("fal", "Obscure Model", { description: `${"A long sentence about it. ".repeat(20)}` }),
    offer("nanogpt", "Kling 3.0", { modality: "video", tasks: ["t2v"], family: "kling" }),
  ];
  const names = { spicyapi: "SpicyAPI", fal: "fal.ai", nanogpt: "NanoGPT" };

  it("groups offers across providers and tasks, with availability, picks and notes", () => {
    const rows = mediaEntries(catalog, names, new Set(["spicyapi"]));
    const seedream = rows.find((r) => r.name === "Seedream 5.5");
    expect(seedream?.offers.map((o) => [o.providerName, o.setUp])).toEqual([
      ["SpicyAPI", true],
      ["fal.ai", false],
    ]);
    expect(seedream?.tasks).toEqual(["t2i", "edit"]);
    expect(seedream?.from).toEqual({ unit: "image", usd: 0.02 });
    expect(seedream?.recommended && seedream.available && seedream.noted).toBe(true);
    expect(seedream?.description).toBe(noteFor("media", "Seedream 5.5")?.text);
    expect(seedream?.maker).toBe("ByteDance");

    const obscure = rows.find((r) => r.name === "Obscure Model");
    expect(obscure?.available).toBe(false);
    expect(obscure?.noted).toBe(false);
    expect(obscure?.description?.length).toBeLessThanOrEqual(241);
    expect(rows.find((r) => r.name === "Kling 3.0")?.tab).toBe("video");

    // Recommended first, then what the user can run.
    expect(sortEntries(rows, "default")[0]?.name).toBe("Seedream 5.5");
    const only = filterEntries(rows, {
      query: "",
      onlyAvailable: true,
      onlyRecommended: false,
      onlyFavorites: false,
      favorites: new Set(),
    });
    expect(only.map((r) => r.name)).toEqual(["Seedream 5.5"]);
    expect(
      filterEntries(rows, {
        query: "fal.ai",
        onlyAvailable: false,
        onlyRecommended: false,
        onlyFavorites: false,
        favorites: new Set(),
      }).length,
    ).toBe(2);
  });

  it("builds text rows from models.dev and live lists, without provider variants", () => {
    const md: ModelsDev = {
      provider_map: { openrouter: "openrouter", anthropic: "anthropic" },
      providers: {
        openrouter: [
          "anthropic/claude-opus-5.5",
          "x/claude-uncensored",
          "~anthropic/claude-latest",
        ],
        anthropic: ["claude-opus-5-5"],
      },
      models: {
        "anthropic/claude-opus-5.5": {
          name: "Claude Opus 5.5",
          tool_call: true,
          modalities: { input: ["text", "image"] },
          limit: { context: 1_000_000 },
        },
        "claude-opus-5-5": { name: "Claude Opus 5.5" },
        "x/claude-uncensored": { name: "Claude Uncensored" },
        "~anthropic/claude-latest": { name: "Claude Latest" },
      },
    };
    const rows = textEntries(
      md,
      [
        { id: "openrouter", name: "OpenRouter", keySet: true },
        { id: "anthropic", name: "Anthropic", keySet: false },
      ],
      {
        openrouter: [
          { id: "anthropic/claude-opus-5.5", name: "Claude Opus 5.5", price: [3e-6, 1.5e-5] },
        ],
      },
    );
    expect(rows.map((r) => r.name)).toEqual(["Claude Opus 5.5"]);
    const [opus] = rows;
    expect(opus?.offers.map((o) => [o.providerName, o.setUp])).toEqual([
      ["OpenRouter", true],
      ["Anthropic", false],
    ]);
    expect([opus?.vision, opus?.tools, opus?.context, opus?.maker]).toEqual([
      true,
      true,
      1_000_000,
      "Anthropic",
    ]);
    expect(opus?.offers[0]?.tokenPrice).toEqual([3e-6, 1.5e-5]);
  });

  it("cuts long catalog descriptions at a sentence or word", () => {
    expect(shorten("Short.")).toBe("Short.");
    const s = shorten(`${"word ".repeat(80)}`);
    expect(s.endsWith("…") && s.length <= 241).toBe(true);
  });
});

describe("model pickers", () => {
  const rows = ["Seedream 5.5", "Flux Pro", "Kling 3.0", "Wan 2.6"].map((name) => ({
    value: name,
    name,
    family: "x",
    providers: [],
  }));

  it("lead with Favorites, then the caller's pinned rows, and mark editorial picks", () => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    Element.prototype.scrollIntoView ??= () => undefined;
    setModelMarks({ favorites: new Set([markKey("media", "Kling 3.0")]) });
    render(
      <TooltipProvider>
        <ModelMenu
          rows={rows}
          onSelect={() => undefined}
          pinned={{ heading: "Pinned", values: ["Kling 3.0", "Wan 2.6"] }}
        />
      </TooltipProvider>,
    );
    const groups = screen.getAllByRole("group").map((g) => ({
      head: document.getElementById(g.getAttribute("aria-labelledby") ?? "")?.textContent,
      rows: within(g)
        .queryAllByRole("option")
        .map((o) => o.textContent),
    }));
    expect(groups[0]).toEqual({ head: "Favorites", rows: ["Kling 3.0"] });
    expect(groups[1]).toEqual({ head: "Pinned", rows: ["Wan 2.6"] });
    const seedream = screen.getByRole("option", { name: /Seedream 5\.5/ });
    expect(within(seedream).getByText("Recommended")).toBeTruthy();
    setModelMarks({ favorites: new Set() });
  });
});
