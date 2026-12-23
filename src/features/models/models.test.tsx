// @vitest-environment jsdom
import { fireEvent, act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import {
  ModelMenu,
  TooltipProvider,
  markKey,
  modelMarks,
  normModelName,
  setModelMarks,
  variantKey,
} from "../../components";
import { isRecommendedRow } from "../../components/model-marks";
import type { CatalogModel } from "../../catalog/types";
import {
  isFavorite,
  loadFavorites,
  applyModelNotes,
  contentFor,
  noteFor,
  setFavorite,
  setRowFavorite,
  type ModelNotesFile,
} from "../../data/favorites";
import notes from "../../data/model-notes.json";
import {
  aliasOf,
  filterEntries,
  hasUncensored,
  isFavoriteEntry,
  mediaEntries,
  shorten,
  sortEntries,
  textEntries,
  variantCount,
  type ModelEntry,
  type ModelsDev,
} from "./data";
import { ModelCard } from "./ModelsPage";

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

  it("ships the editorial picks as Recommended, never as favorites", () => {
    const picks = (notes.notes as { kind: string; name: string; recommended?: boolean }[]).filter(
      (n) => n.recommended,
    );
    expect(picks.filter((n) => n.kind === "media").map((n) => n.name)).toEqual([
      "Seedream 5.5",
      "Nano Banana 3",
      "GPT Image 2.6 Sunburst",
    ]);
    expect(
      picks
        .filter((n) => n.kind === "text")
        .map((n) => n.name)
        .sort(),
    ).toEqual(
      [
        "Claude Haiku 5.5",
        "Claude Sonnet 5.6",
        "Claude Opus 5.6",
        "GPT-6.3 Astra",
        "GPT-6.2 Sol",
        "DeepSeek V4.1 Flash",
        "Gemini 3.8 Flash",
        "Gemini Helium",
      ].sort(),
    );
    expect(modelMarks().recommended.has(markKey("media", "Nano Banana 3"))).toBe(true);
    // Text picks match every provider's id of the model and its snapshots, not its Pro tier.
    const { recommended } = modelMarks();
    for (const id of [
      "openai/gpt-6.3-astra",
      "anthropic/claude-haiku-5.5",
      "anthropic/claude-sonnet-5.6:thinking",
      "claude-opus-5-6",
      "google/gemini-helium",
      "google/gemini-3.8-flash",
      "deepseek/deepseek-v4.1-flash-1214",
      "openai/gpt-6.2-sol",
    ])
      expect(isRecommendedRow(recommended, "text", { value: id, name: id }), id).toBe(true);
    for (const id of [
      "anthropic/claude-opus-5.5",
      "openai/gpt-6.2-astra",
      "openai/gpt-6.3-astra-pro",
      "google/gemini-4-argon",
      "deepseek/deepseek-v4.1-flash-1214-uncensored",
    ])
      expect(isRecommendedRow(recommended, "text", { value: id, name: id }), id).toBe(false);
    expect(modelMarks().favorites.size).toBe(0);
    for (const n of notes.notes) expect(n.text?.length ?? 0, n.name).toBeLessThanOrEqual(260);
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
      content: "permissive",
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
    // Ecru's level, and which providers filter on top (catalog level `filtered`).
    expect(seedream?.content).toBe("open");
    expect(seedream?.offers.map((o) => o.providerFilter)).toEqual([false, true]);

    const obscure = rows.find((r) => r.name === "Obscure Model");
    expect(obscure?.available).toBe(false);
    expect(obscure?.noted).toBe(false);
    expect(obscure?.content).toBeUndefined();
    expect(obscure?.description?.length).toBeLessThanOrEqual(241);
    expect(rows.find((r) => r.name === "Kling 3.0")?.tab).toBe("video");

    // Recommended first, then what the user can run.
    expect(sortEntries(rows, "default")[0]?.name).toBe("Seedream 5.5");
    // Favorites lead in every order.
    const starred = new Set([markKey("media", "Obscure Model")]);
    for (const by of ["default", "name", "elo", "price"] as const)
      expect(sortEntries(rows, by, starred)[0]?.name).toBe("Obscure Model");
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

  it("builds one text row per base model, with every variant as an offer", () => {
    const md: ModelsDev = {
      provider_map: { openrouter: "openrouter", nanogpt: "nano-gpt", anthropic: "anthropic" },
      providers: {
        openrouter: ["deepseek/deepseek-v4.1-flash", "anthropic/claude-opus-5.5", "z-ai/glm-9"],
        "nano-gpt": [
          "lyber/deepseek-v4.1-flash-1017-abliterated:thinking",
          "deepseek/deepseek-v4.1-flash-1017",
          "TEE/deepseek-v4.1-flash",
          "deepseek/deepseek-v4.1-flash",
        ],
        anthropic: ["claude-opus-5-5"],
      },
      models: {
        "deepseek/deepseek-v4.1-flash": {
          name: "DeepSeek V4.1 Flash",
          tool_call: true,
          modalities: { input: ["text", "image"] },
          limit: { context: 1_048_576 },
        },
        "lyber/deepseek-v4.1-flash-1017-abliterated:thinking": {
          name: "DeepSeek V4.1 Flash 1017 Abliterated Thinking (Lyber)",
          modalities: { input: ["text"] },
          limit: { context: 262_144 },
        },
        "deepseek/deepseek-v4.1-flash-1017": { name: "DeepSeek V4.1 Flash 1017" },
        "TEE/deepseek-v4.1-flash": { name: "DeepSeek V4.1 Flash TEE" },
        "anthropic/claude-opus-5.5": { name: "Claude Opus 5.5" },
        "claude-opus-5-5": { name: "Claude Opus 5.5" },
        "z-ai/glm-9": { name: "GLM 9" },
      },
      descriptions: {
        "deepseek v 4.1 flash": "From models.dev.",
        "glm 9": "Z.ai's model, per models.dev.",
      },
    };
    const rows = textEntries(
      md,
      [
        { id: "nanogpt", name: "NanoGPT", keySet: false },
        { id: "openrouter", name: "OpenRouter", keySet: true },
        { id: "anthropic", name: "Anthropic", keySet: false },
      ],
      {
        openrouter: [
          {
            id: "deepseek/deepseek-v4.1-flash",
            name: "DeepSeek: DeepSeek V4.1 Flash",
            price: [1e-7, 4e-7],
          },
        ],
      },
    );
    expect(rows.map((r) => r.name)).toEqual(["DeepSeek V4.1 Flash", "Claude Opus 5.5", "GLM 9"]);
    const [flash, opus, glm] = rows;
    // Description: Ecru's note › models.dev › nothing.
    expect([flash?.description, flash?.fromModelsDev]).toEqual([
      noteFor("text", "DeepSeek V4.1 Flash")?.text,
      undefined,
    ]);
    expect([glm?.description, glm?.fromModelsDev, glm?.noted]).toEqual([
      "Z.ai's model, per models.dev.",
      true,
      false,
    ]);
    // Content filter: the base as noted, uncensored variants open, other variants as their base.
    expect(flash?.content).toBe("strict");
    const levels = Object.fromEntries(flash?.offers.map((o) => [o.model, o.content]) ?? []);
    expect(levels["lyber/deepseek-v4.1-flash-1017-abliterated:thinking"]).toBe("open");
    expect(levels["TEE/deepseek-v4.1-flash"]).toBe("strict");
    expect(glm?.content).toBeUndefined();
    // Plain offers first (set up first), then the variants.
    expect(flash?.offers.map((o) => [o.providerName, o.model])).toEqual([
      ["OpenRouter", "deepseek/deepseek-v4.1-flash"],
      ["NanoGPT", "deepseek/deepseek-v4.1-flash"],
      ["NanoGPT", "deepseek/deepseek-v4.1-flash-1017"],
      ["NanoGPT", "lyber/deepseek-v4.1-flash-1017-abliterated:thinking"],
      ["NanoGPT", "TEE/deepseek-v4.1-flash"],
    ]);
    expect(variantCount(flash as ModelEntry)).toBe(3);
    expect(aliasOf("deepseek flash", "deepseek v 4.1 flash")).toBe(true);
    expect(aliasOf("deepseek r 1 distill qwen 32 b", "deepseek r 1 qwen")).toBe(false);
    expect(hasUncensored(flash as ModelEntry)).toBe(true);
    expect(flash?.offers[3]?.facets).toEqual({
      publisher: "Lyber",
      snapshot: "1017",
      thinking: true,
      uncensored: "abliterated",
    });
    // Abilities from the plain model, not the first variant seen.
    expect([flash?.vision, flash?.context, flash?.maker]).toEqual([true, 1_048_576, "DeepSeek"]);
    expect(flash?.offers[0]?.tokenPrice).toEqual([1e-7, 4e-7]);
    expect(opus?.offers.map((o) => o.providerName)).toEqual(["OpenRouter", "Anthropic"]);

    const base = { onlyAvailable: false, onlyRecommended: false, onlyFavorites: false };
    expect(
      filterEntries(rows, { ...base, query: "", onlyUncensored: true, favorites: new Set() }),
    ).toEqual([flash]);
    expect(
      filterEntries(rows, { ...base, query: "lyber/", favorites: new Set() }).map((r) => r.name),
    ).toEqual(["DeepSeek V4.1 Flash"]);
    const all = { ...base, query: "", favorites: new Set<string>() };
    expect(filterEntries(rows, { ...all, content: "open" })).toEqual([flash]);
    // Claude is strict through its family level.
    expect(filterEntries(rows, { ...all, content: "strict" })).toEqual([flash, opus]);
    expect(opus?.content).toBe("strict");
    expect(filterEntries(rows, { ...all, content: "mixed" })).toEqual([]);
    const starred = new Set([variantKey("TEE/deepseek-v4.1-flash")]);
    expect(isFavoriteEntry(flash as ModelEntry, starred)).toBe(true);
    expect(isFavoriteEntry(opus as ModelEntry, starred)).toBe(false);
  });

  it("puts the no-guarantee lines into the model card", () => {
    const [seedream, obscure] = ["Seedream 5.5", "Obscure Model"].map((n) =>
      mediaEntries(catalog, names, new Set()).find((r) => r.name === n),
    );
    const general = /Information without guarantee/;
    const filter = /Content filter levels are Ecru's own assessment, without guarantee/;
    render(
      <TooltipProvider>
        <ModelCard entry={seedream ?? null} onClose={() => undefined} />
      </TooltipProvider>,
    );
    expect(screen.getByText(general)).toBeTruthy();
    expect(screen.getByText(filter)).toBeTruthy();
    cleanup();
    // Unrated: no level, so no assessment line; the general line stays.
    render(
      <TooltipProvider>
        <ModelCard entry={obscure ?? null} onClose={() => undefined} />
      </TooltipProvider>,
    );
    expect(screen.getByText(general)).toBeTruthy();
    expect(screen.queryByText(filter)).toBeNull();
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

  it("star a row in the list, keep favorites first when sorted and show only them", async () => {
    setModelMarks({ favorites: new Set() });
    const onSelect = vi.fn();
    const priced = rows.map((r, i) => ({ ...r, price: `$${i}`, cost: i }));
    render(
      <TooltipProvider>
        <ModelMenu rows={priced} onSelect={onSelect} />
      </TooltipProvider>,
    );
    const names = () =>
      screen.getAllByRole("option").map((o) => o.querySelector(".menu-text")?.textContent);
    const wan = screen.getByRole("option", { name: /Wan 2\.6/ });
    fireEvent.click(within(wan).getByRole("button", { name: "Add to favorites" }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(isFavorite("media", "Wan 2.6")).toBe(true);
    expect(names()[0]).toBe("Wan 2.6");
    fireEvent.click(screen.getByRole("button", { name: "From" }));
    expect(names()).toEqual(["Wan 2.6", "Seedream 5.5", "Flux Pro", "Kling 3.0"]);
    const only = screen.getByRole("button", { name: "Favorites" });
    fireEvent.click(only);
    expect(names()).toEqual(["Wan 2.6"]);
    fireEvent.click(screen.getByRole("button", { name: "Remove from favorites" }));
    expect(screen.queryAllByRole("option")).toEqual([]);
    expect(await screen.findByText(/No favorites in this list yet/)).toBeTruthy();
    fireEvent.click(only);
    expect(names()).toHaveLength(4);
  });

  it("star a plain text row as the base model, a variant row alone, and clear both", async () => {
    setModelMarks({ favorites: new Set() });
    const row = (id: string) => ({ value: id, name: id });
    await setRowFavorite("text", row("z-ai/glm-5.3:thinking"), true);
    expect([...modelMarks().favorites]).toEqual([variantKey("z-ai/glm-5.3:thinking")]);
    await setRowFavorite("text", row("z-ai/glm-5.3"), true);
    expect(modelMarks().favorites.has(markKey("text", "z-ai/glm-5.3"))).toBe(true);
    await setRowFavorite("text", row("z-ai/glm-5.3:thinking"), false);
    expect(modelMarks().favorites.size).toBe(0);
  });

  it("pin a text base model with all its variants, or exactly one variant", () => {
    const ids = [
      "deepseek/deepseek-v4.1-flash",
      "deepseek/deepseek-v4.1-flash:thinking",
      "lyber/deepseek-v4.1-flash-1017-abliterated",
      "deepseek/deepseek-v4-flash",
      "z-ai/glm-5.3",
      "z-ai/glm-5.3:thinking",
    ];
    const text = ids.map((id) => ({ value: id, name: id, family: "x", providers: [] }));
    const favs = () =>
      within(screen.getAllByRole("group")[0] as HTMLElement)
        .getAllByRole("option")
        .map((o) => o.textContent);
    setModelMarks({
      favorites: new Set([
        markKey("text", "DeepSeek V4.1 Flash"),
        variantKey("z-ai/glm-5.3:thinking"),
      ]),
    });
    render(
      <TooltipProvider>
        <ModelMenu kind="text" rows={text} onSelect={() => undefined} />
      </TooltipProvider>,
    );
    // DeepSeek V4.1 Flash is a text pick: its own variants say so, the abliterated re-upload not.
    expect(favs()).toEqual([
      "deepseek/deepseek-v4.1-flashRecommended",
      "deepseek/deepseek-v4.1-flash:thinkingRecommended",
      "lyber/deepseek-v4.1-flash-1017-abliterated",
      "z-ai/glm-5.3:thinking",
    ]);
    setModelMarks({ favorites: new Set() });
  });
});

describe("model notes swapped at runtime", () => {
  it("shows a new pick as Recommended and a changed content level", () => {
    const bundled = notes as ModelNotesFile;
    const rows = ["Wan 2.6", "Seedream 5.5"].map((name) => ({
      value: name,
      name,
      family: "x",
      providers: [],
    }));
    render(
      <TooltipProvider>
        <ModelMenu rows={rows} onSelect={() => undefined} />
      </TooltipProvider>,
    );
    const wan = () => screen.getByRole("option", { name: /Wan 2\.6/ });
    expect(within(wan()).queryByText("Recommended")).toBeNull();
    expect(contentFor("media", "Seedream 5.5")).toBe("open");

    const next: ModelNotesFile = {
      ...bundled,
      version: bundled.version + 1,
      notes: [
        ...bundled.notes.map((n) => (n.name === "Seedream 5.5" ? { ...n, content: "mixed" } : n)),
        { kind: "media", name: "Wan 2.6", recommended: true },
      ] as ModelNotesFile["notes"],
    };
    act(() => applyModelNotes(next));
    expect(within(wan()).getByText("Recommended")).toBeTruthy();
    const seedream = mediaEntries([offer("spicyapi", "Seedream 5.5")], {}, new Set())[0];
    expect(seedream?.content).toBe("mixed");

    act(() => applyModelNotes(bundled));
    expect(within(wan()).queryByText("Recommended")).toBeNull();
    expect(contentFor("media", "Seedream 5.5")).toBe("open");
  });
});
