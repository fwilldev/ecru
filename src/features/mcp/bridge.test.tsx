// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { toCatalogModels, type CatalogEntry, type Override } from "../../catalog/schema";
import type { CatalogModel } from "../../catalog/types";
import { TooltipProvider } from "../../components";
import type { Character } from "../../core";
import { handleBridge, listModels, planGenerate, type PlanContext } from "./bridge";
import { McpConfirmHost, askConfirm } from "./confirm";

const replies = vi.hoisted(() => [] as [string, unknown, string | null][]);
vi.mock("../../core", async (orig) => ({
  ...(await orig<typeof import("../../core")>()),
  mcpBridgeReply: vi.fn(async (id: string, result: unknown, error: string | null) => {
    replies.push([id, result, error]);
    return null;
  }),
}));

const snapshot = import.meta.glob<{ entries: CatalogEntry[]; overrides: Override[] }>(
  "../../../providers/mock/fixtures/snapshots/entries.json",
  { eager: true, import: "default" },
);
const e2eInput = import.meta.glob<unknown>("../../../providers/mock/fixtures/raw/e2e-input.json", {
  eager: true,
  import: "default",
});
const mock = Object.values(snapshot)[0];
if (!mock) throw new Error("mock snapshot missing");
const catalog: CatalogModel[] = toCatalogModels("mock", mock.entries, mock.overrides);

const ava: Character = {
  id: "c1",
  name: "Ava Stone",
  refName: "ava",
  description: "A tall woman with short silver hair.",
  images: [
    { view: "face", assetId: "face1" },
    { view: "body", assetId: "body1" },
  ],
  updatedAt: "",
};

const ctx = (over: Partial<PlanContext> = {}): PlanContext => ({
  catalog,
  characters: [ava],
  lastOffer: null,
  settings: {},
  project: "Film",
  phrase: () => ({ text: "Ava, silver hair", on: true, wearOn: true }),
  ...over,
});

afterEach(() => {
  cleanup();
  replies.length = 0;
});

describe("MCP bridge", () => {
  it("builds the same input the Composer and the Rust round trip use", () => {
    const p = planGenerate({ prompt: "a red paper lantern", model: "mock:mock/still-fast" }, ctx());
    expect(p.request.input).toEqual(Object.values(e2eInput)[0]);
    expect(p.request).toMatchObject({
      provider: "mock",
      model: "mock/still-fast",
      estimatedCostUsd: 0.002,
      project: "Film",
      threads: [],
    });
    expect(p.count).toBe(1);
  });

  it("maps controls and refuses values the model does not take", () => {
    const p = planGenerate(
      { prompt: "x", model: "mock:mock/still-fast", aspect_ratio: "16x9", seed: 7, count: 3 },
      ctx(),
    );
    expect(p.request.input).toMatchObject({ aspect_ratio: "16:9", seed: 7 });
    expect(p.count).toBe(3);
    expect(() =>
      planGenerate({ prompt: "x", model: "mock:mock/still-fast", aspect_ratio: "5:4" }, ctx()),
    ).toThrow(/takes aspect ratio .*16:9.*not 5:4/);
    expect(() =>
      planGenerate({ prompt: "x", model: "mock:mock/still-fast", duration: 5 }, ctx()),
    ).toThrow(/has no duration/);
    expect(() => planGenerate({ prompt: "x", model: "mock:gone" }, ctx())).toThrow(/list_models/);
  });

  it("auto takes the Composer's model when it fits, else the cheapest priced one", () => {
    const last = planGenerate({ prompt: "x" }, ctx({ lastOffer: "mock:mock/still-lora" }));
    expect(last.model.model).toBe("mock/still-lora");
    const cheapest = planGenerate({ prompt: "x" }, ctx({ lastOffer: "mock:mock/motion-loop" }));
    expect(cheapest.model.model).toBe("mock/still-fast");
  });

  it("fills references and characters into the slots and tags the character", () => {
    const p = planGenerate(
      { prompt: "on a beach", task: "image-to-video", character: "ava stone", tags: ["beach day"] },
      ctx(),
    );
    expect(p.model.model).toBe("mock/motion-loop");
    expect(p.request.input.prompt).toContain("on a beach");
    expect(p.request.input.prompt).toContain("Ava, silver hair");
    expect(p.request.threads.map((t) => t.sourceAssetId)).toContain("body1");
    expect(p.tags).toEqual(["Ava-Stone", "beach-day"]);

    const edit = planGenerate({ prompt: "x", references: ["a1"] }, ctx());
    expect(edit.model.model).toBe("mock/still-uncensored");
    expect(edit.request.threads).toEqual([
      { sourceAssetId: "a1", role: "reference", slotField: "image_urls" },
    ]);
    expect(() => planGenerate({ prompt: "x", task: "image-to-image" }, ctx())).toThrow(
      /needs at least one image/,
    );
    expect(() => planGenerate({ prompt: "x", character: "Nobody" }, ctx())).toThrow(
      /list_characters/,
    );
  });

  it("lists usable models cheapest first with what generate accepts", () => {
    const all = listModels(catalog, {});
    expect(all.models[0]?.price?.usd).toBeLessThanOrEqual(all.models.at(-1)?.price?.usd ?? 0);
    const t2i = listModels(catalog, { task: "text-to-image", query: "fast" });
    expect(t2i.models).toHaveLength(1);
    expect(t2i.models[0]).toMatchObject({
      id: "mock:mock/still-fast",
      tasks: ["text-to-image"],
      price: { usd: 0.002, unit: "image" },
      seed: true,
    });
    expect(t2i.models[0]?.aspectRatios).toContain("16:9");
    expect(listModels(catalog, { provider: "other" }).total).toBe(0);
  });

  it("answers the core, errors included", async () => {
    await handleBridge({ id: "1", op: "teleport", args: {} });
    expect(replies).toEqual([["1", null, "unknown bridge op teleport"]]);
  });

  it("asks before a paid generation and reports the answer", async () => {
    render(
      <TooltipProvider>
        <McpConfirmHost />
      </TooltipProvider>,
    );
    let answer: Promise<boolean> = Promise.resolve(false);
    act(() => {
      answer = askConfirm({
        client: "Claude Code",
        model: "Mock",
        prompt: "a cat",
        count: 2,
        usd: 0.25,
      });
    });
    expect(screen.getByText("Claude Code wants to generate")).toBeTruthy();
    expect(screen.getByText("2 results with Mock for about $0.25.")).toBeTruthy();
    fireEvent.click(screen.getByText("Generate"));
    await expect(answer).resolves.toBe(true);
    expect(screen.queryByText("Claude Code wants to generate")).toBeNull();
  });
});
