import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryItem, RouterAsset, RouterJob } from "../core";
import { SAMPLE_CATALOG } from "./catalog";
import { jobCost, toAsset } from "./live";

const pages: LibraryItem[] = [];
const calls: { offset: number; limit: number; refresh: boolean }[] = [];
vi.mock("../core", async (orig) => ({
  ...(await orig<typeof import("../core")>()),
  libraryPage: vi.fn(async (_p: string | null, offset: number, limit: number, refresh: boolean) => {
    calls.push({ offset, limit, refresh });
    return { items: pages.slice(offset, offset + limit), total: pages.length };
  }),
}));

const asset = (id: string, extra: Partial<RouterAsset> = {}): RouterAsset => ({
  id,
  path: `/home/router/assets/${id}.png`,
  mime: "image/png",
  bytes: 1000,
  job_id: null,
  prompt: null,
  tags: "",
  description: "",
  created_at: 100,
  status: "draft",
  rating: null,
  preview: `/home/router/assets/previews/${id}.jpg`,
  width: 1344,
  height: 768,
  duration_secs: null,
  has_audio: null,
  ...extra,
});

const job = (extra: Partial<RouterJob> = {}): RouterJob => ({
  id: "job1",
  provider: "spicyapi",
  model: "wan-2.5",
  input: { prompt: "rain {{snippet:kodak_2383}}", images: ["{{asset:src1}}"], seed: 7 },
  status: "done",
  error: null,
  progress: null,
  cost: 0.25,
  cost_unit: "USD",
  created_at: 90,
  ...extra,
});

describe("router items → assets", () => {
  it("maps a finished job output with its thread and catalog data", () => {
    const a = toAsset(
      {
        id: "out1",
        asset: asset("out1", { mime: "video/mp4", job_id: "job1", duration_secs: 5 }),
        job: job(),
        refs: [{ sourceAssetId: "src1", role: "first", slotField: "images" }],
        createdAt: 100_000,
      },
      SAMPLE_CATALOG,
      "Night Shift",
    );
    expect(a).toMatchObject({
      kind: "video",
      status: "done",
      provider: "spicyapi",
      modelName: "Wan 2.5",
      content: "permissive",
      task: "i2v",
      prompt: "rain",
      presets: ["kodak_2383"],
      seed: 7,
      cost: 0.25,
      costEstimated: false,
      jobSeconds: 10,
      refs: [{ assetId: "src1", role: "first", field: "images" }],
      collections: ["Night Shift"],
    });
    expect(a.media?.thumb).toMatch(/\/preview\/out1$/);
    expect(a.media?.video).toMatch(/\/asset\/out1$/);
    expect(a.aspect).toBeCloseTo(1344 / 768);
  });

  it("shows running and failed jobs as placeholders and imports as local", () => {
    const running = toAsset(
      {
        id: "job2",
        asset: null,
        job: job({
          status: "running",
          cost: null,
          cost_unit: null,
          estimate_usd: 0.05,
          progress: "IN_QUEUE",
        }),
        refs: [],
        createdAt: 1,
      },
      SAMPLE_CATALOG,
      null,
    );
    expect(running).toMatchObject({
      status: "running",
      cost: 0.05,
      costEstimated: true,
      progressText: "IN_QUEUE",
    });
    expect(running.media).toBeUndefined();
    const failed = toAsset(
      {
        id: "job3",
        asset: null,
        job: job({ status: "failed", error: "provider_error" }),
        refs: [],
        createdAt: 1,
      },
      SAMPLE_CATALOG,
      null,
    );
    expect(failed).toMatchObject({ status: "failed", cost: 0, error: "provider_error" });
    const imported = toAsset(
      { id: "imp", asset: asset("imp", { preview: null }), job: null, refs: [], createdAt: 1 },
      [],
      null,
    );
    expect(imported).toMatchObject({ provider: "local", task: "import", status: "done" });
    expect(imported.media?.thumb).toMatch(/\/asset\/imp$/);
  });

  it("prices jobs like the router's budgets", () => {
    expect(jobCost(job())).toBe(0.25);
    expect(jobCost(job({ cost: 3, cost_unit: "credits", estimate_usd: 0.02 }))).toBe(0.02);
    expect(jobCost(job({ status: "failed" }))).toBe(0);
    expect(jobCost(null)).toBe(0);
  });
});

describe("library paging", () => {
  beforeEach(() => {
    pages.length = 0;
    calls.length = 0;
  });

  it("loads the library page by page, refreshing only the first request", async () => {
    for (let i = 0; i < 1200; i++)
      pages.push({
        id: `a${i}`,
        asset: asset(`a${i}`),
        job: null,
        refs: [],
        createdAt: (1200 - i) * 1000,
      });
    const { live, getState, PAGE_SIZE } = await import("./store");
    await live.loadLibrary(true);
    expect(calls).toEqual([
      { offset: 0, limit: PAGE_SIZE, refresh: true },
      { offset: PAGE_SIZE, limit: PAGE_SIZE, refresh: false },
      { offset: PAGE_SIZE * 2, limit: PAGE_SIZE, refresh: false },
    ]);
    const s = getState();
    expect(s.library).toBe("ready");
    expect(s.assets).toHaveLength(1200);
    // Pages come newest first; the timeline keeps oldest first.
    expect(s.assets[0]?.id).toBe("a1199");
  });
});
