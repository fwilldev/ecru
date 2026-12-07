import { describe, expect, it, vi } from "vitest";
import type { QuoteSpec } from "../core";
import type { CatalogModel, Task } from "../catalog/types";
import { blockerOf, getState, promptRequired, quoteOf } from "./store";

const fetches: { url: string; body: unknown }[] = [];
vi.mock("../core", async (orig) => ({
  ...(await orig<typeof import("../core")>()),
  quoteInput: vi.fn(async (_provider: string, input: Record<string, unknown>) =>
    JSON.parse(JSON.stringify(input).replace(/\{\{asset:[^}]+\}\}/g, "data:image/png;base64,AA")),
  ),
  providerFetch: vi.fn(async (_p: string, url: string, init?: { body?: unknown }) => {
    fetches.push({ url, body: init?.body });
    return { status: 200, body: JSON.stringify({ cost: 0.035 }) };
  }),
}));

const model: CatalogModel = {
  provider: "nanogpt",
  model: "minimax-h3/image-edit",
  name: "MiniMax H3 Edit",
  modality: "image",
  tasks: ["t2i", "edit"],
  controls: [],
  extra: {},
  media: { images: [{ field: "imageDataUrls", max: 9, list: true }] },
  content: "filtered",
  pricing: {
    tiers: [{ variant: {}, unit: "image", usd: 0.03 }],
    variantFields: [],
    defaults: {},
    floor: false,
  },
};

describe("quotes and balances", () => {
  it("resolves local references before the quote, so it prices them", async () => {
    const spec: QuoteSpec = {
      url: "https://api.nano-gpt.com/api/estimate-image-cost",
      body: { $merge: "{{input}}", model: "{{model}}", nImages: 1 },
      price: "/cost",
    };
    const usd = await quoteOf(model, spec, {
      prompt: "p",
      imageDataUrls: ["{{asset:a}}", "{{asset:b}}"],
    });
    expect(usd).toBe(0.035);
    expect(fetches[0]?.body).toEqual({
      model: "minimax-h3/image-edit",
      nImages: 1,
      prompt: "p",
      imageDataUrls: ["data:image/png;base64,AA", "data:image/png;base64,AA"],
    });
  });

  it("blocks Generate when the estimate exceeds the provider balance", () => {
    const s = {
      ...getState(),
      scenario: "live" as const,
      catalog: [model],
      budgets: [],
      composer: {
        ...getState().composer,
        offer: "nanogpt:minimax-h3/image-edit",
        prompt: "x",
        task: "t2i" as const,
        count: 2,
      },
    };
    expect(blockerOf({ ...s, balances: { nanogpt: 0.05 } })).toBe("balance");
    expect(blockerOf({ ...s, balances: { nanogpt: 0.06 } })).toBeNull();
    expect(blockerOf({ ...s, balances: {} })).toBeNull();
  });
});

describe("prompt requirement (A4)", () => {
  const video = (required?: string[], promptField?: string | null): CatalogModel => ({
    ...model,
    modality: "video",
    tasks: ["t2v", "i2v"],
    required,
    promptField,
  });

  it("needs a prompt unless the task starts from an input and the schema leaves it optional", () => {
    expect(promptRequired(video(["prompt"]), "i2v")).toBe(true);
    expect(promptRequired(video([]), "i2v")).toBe(false);
    expect(promptRequired(video([]), "t2v")).toBe(true);
    expect(promptRequired(video(undefined), "i2v")).toBe(true);
    expect(promptRequired(video([], null), "t2v")).toBe(false);
    expect(promptRequired(video(["prompt"]), "upscale")).toBe(false);
    expect(promptRequired(video(["text"], "text"), "i2v")).toBe(true);
  });

  it("blocks Generate on an empty or blank prompt", () => {
    const s = {
      ...getState(),
      scenario: "live" as const,
      catalog: [model],
      budgets: [],
      balances: {},
      composer: {
        ...getState().composer,
        offer: "nanogpt:minimax-h3/image-edit",
        task: "t2i" as const,
        count: 1,
      },
    };
    expect(blockerOf({ ...s, composer: { ...s.composer, prompt: " " } })).toBe("needsPrompt");
    expect(blockerOf({ ...s, composer: { ...s.composer, prompt: "a cat" } })).toBeNull();
  });
});

describe("every pre-generate check is a blocker", () => {
  const base = {
    ...getState(),
    scenario: "live" as const,
    catalog: [model],
    budgets: [],
    balances: {},
    composer: {
      ...getState().composer,
      offer: "nanogpt:minimax-h3/image-edit",
      prompt: "a cat",
      task: "t2i" as Task,
      slots: [] as (string | null)[],
      count: 1,
    },
  };
  type S = typeof base;
  const withModel = (m: Partial<CatalogModel>, c: Partial<S["composer"]> = {}): S => ({
    ...base,
    catalog: [{ ...model, ...m }],
    composer: { ...base.composer, ...c },
  });

  it("names the reason for each check", () => {
    expect(blockerOf(base)).toBeNull();
    expect(blockerOf({ ...base, composer: { ...base.composer, offer: "x:y" } })).toBe("noModel");
    expect(blockerOf(withModel({}, { task: "edit" }))).toBe("needsInput");
    expect(
      blockerOf(
        withModel(
          {
            media: {
              images: [{ field: "image", max: 1 }],
              mask: { field: "mask", required: true },
            },
          },
          { task: "edit", slots: ["a1", null] },
        ),
      ),
    ).toBe("needsMask");
    expect(
      blockerOf(
        withModel({
          workflow: { missingNodes: ["KSamplerX"], missingModels: [] } as never,
        }),
      ),
    ).toBe("localMissing");
    expect(blockerOf({ ...base, composer: { ...base.composer, prompt: "" } })).toBe("needsPrompt");
    expect(blockerOf({ ...base, budgets: [{ scope: "global", limitUsd: 1, spentUsd: 1 }] })).toBe(
      "budget",
    );
    expect(blockerOf({ ...base, balances: { nanogpt: 0.01 } })).toBe("balance");
  });
});
