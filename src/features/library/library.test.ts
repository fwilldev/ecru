import { describe, expect, it } from "vitest";
import type { Asset } from "../../data/assets";
import {
  EMPTY_FILTER,
  activeFilters,
  counted,
  filterAssets,
  matches,
  parseTags,
  textMatch,
} from "./filter";
import { GAP, gridLayout, inWindow, lassoHits, masonryLayout, range } from "./layout";

const day = (d: string, h = 12) => new Date(`${d}T${String(h).padStart(2, "0")}:00:00`).getTime();

const asset = (id: string, p: Partial<Asset> = {}): Asset =>
  ({
    id,
    kind: "image",
    status: "done",
    createdAt: day("2026-12-01"),
    provider: "mock",
    model: "m",
    modelName: "Mock Still",
    task: "t2i",
    content: "filtered",
    prompt: "",
    presets: [],
    loras: [],
    input: {},
    refs: [],
    width: 1,
    height: 1,
    cost: 0,
    jobId: "",
    jobSeconds: 0,
    theme: "",
    ratio: "1x1",
    file: { size: 0, format: "", hash: "", path: "" },
    rating: 0,
    tags: [],
    collections: [],
    notes: "",
    reviewStatus: "draft",
    ...p,
  }) as Asset;

describe("library filters", () => {
  const list = [
    asset("a", { prompt: "red lantern at night", tags: ["hero", "night"], rating: 5 }),
    asset("b", {
      kind: "video",
      provider: "spicyapi",
      content: "explicit",
      collections: ["Boards"],
      createdAt: day("2026-12-03"),
      cost: 0.2,
      reviewStatus: "approved",
    }),
    asset("c", {
      notes: "keep the reflections",
      tags: ["hero"],
      rating: 3,
      reviewStatus: "rejected",
      createdAt: day("2026-11-20"),
    }),
  ];
  const ids = (l: Asset[]) => l.map((a) => a.id);

  it("combines facets with AND and tags with AND", () => {
    expect(ids(filterAssets(list, { ...EMPTY_FILTER, tags: ["hero"] }, "newest"))).toEqual([
      "a",
      "c",
    ]);
    expect(ids(filterAssets(list, { ...EMPTY_FILTER, tags: ["hero", "night"] }, "newest"))).toEqual(
      ["a"],
    );
    expect(ids(filterAssets(list, { ...EMPTY_FILTER, kinds: ["video"] }, "newest"))).toEqual(["b"]);
    expect(
      ids(filterAssets(list, { ...EMPTY_FILTER, providers: ["mock"], minRating: 4 }, "newest")),
    ).toEqual(["a"]);
    expect(ids(filterAssets(list, { ...EMPTY_FILTER, review: ["approved"] }, "newest"))).toEqual([
      "b",
    ]);
    expect(ids(filterAssets(list, { ...EMPTY_FILTER, collection: "Boards" }, "newest"))).toEqual([
      "b",
    ]);
    expect(ids(filterAssets(list, { ...EMPTY_FILTER, content: ["explicit"] }, "newest"))).toEqual([
      "b",
    ]);
  });

  it("filters by local day, inclusive", () => {
    const f = { ...EMPTY_FILTER, from: "2026-12-01", to: "2026-12-01" };
    expect(ids(filterAssets(list, f, "newest"))).toEqual(["a"]);
    expect(matches(asset("x", { createdAt: day("2026-12-01", 23) }), f)).toBe(true);
    expect(matches(asset("x", { createdAt: day("2026-12-02", 0) }), f)).toBe(false);
  });

  it("searches its own text and accepts the router's full-text hits", () => {
    expect(textMatch(list[2] as Asset, "REFLECTIONS keep")).toBe(true);
    expect(textMatch(list[0] as Asset, "lantern dragon")).toBe(false);
    const f = { ...EMPTY_FILTER, query: "dragon" };
    expect(ids(filterAssets(list, f, "newest"))).toEqual([]);
    expect(ids(filterAssets(list, f, "newest", new Set(["c"])))).toEqual(["c"]);
  });

  it("sorts and keeps the similarity order", () => {
    expect(ids(filterAssets(list, EMPTY_FILTER, "oldest"))).toEqual(["c", "a", "b"]);
    expect(ids(filterAssets(list, EMPTY_FILTER, "cost"))[0]).toBe("b");
    expect(ids(filterAssets(list, EMPTY_FILTER, "rating"))).toEqual(["a", "c", "b"]);
    expect(ids(filterAssets(list, EMPTY_FILTER, "newest", null, ["c", "zz", "a"]))).toEqual([
      "c",
      "a",
    ]);
    expect(
      ids(filterAssets(list, { ...EMPTY_FILTER, minRating: 4 }, "newest", null, ["c", "a"])),
    ).toEqual(["a"]);
  });

  it("counts filters, facets and typed tags", () => {
    expect(activeFilters(EMPTY_FILTER)).toBe(0);
    expect(activeFilters({ ...EMPTY_FILTER, tags: ["a", "b"], minRating: 2, from: "x" })).toBe(4);
    expect(counted(["b", "a", "b"])).toEqual([
      ["b", 2],
      ["a", 1],
    ]);
    expect(parseTags("hero shot, night,, night , blue  sky")).toEqual([
      "hero-shot",
      "night",
      "blue-sky",
    ]);
  });
});

describe("library layout", () => {
  it("lays out a square grid and finds the rows in view", () => {
    const g = gridLayout(2000, 1000);
    expect(g.boxes).toHaveLength(2000);
    const cols = g.boxes.filter((b) => b.y === GAP).length;
    expect(cols).toBe(4);
    const shown = inWindow(g.boxes, 5000, 5800);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.length).toBeLessThanOrEqual(cols * 4);
    expect(g.height).toBeGreaterThan(g.boxes[1999]?.y ?? Infinity);
  });

  it("puts masonry tiles into the shortest column", () => {
    const m = masonryLayout([1, 0.5, 1, 1, 2], 700);
    const cols = new Set(m.boxes.map((b) => b.x)).size;
    expect(cols).toBe(3);
    // The tall tile (aspect 0.5) makes its column the longest, so tile 4 avoids it.
    expect(m.boxes[3]?.x).not.toBe(m.boxes[1]?.x);
    expect(m.boxes[1]?.h).toBeGreaterThan(m.boxes[0]?.h ?? Infinity);
    expect(masonryLayout([0, 100], 700).boxes[1]?.h).toBeGreaterThan(0);
  });

  it("lasso hits by geometry in any drag direction, shift ranges in list order", () => {
    const g = gridLayout(12, 1000);
    const hits = lassoHits(g.boxes, { x: 300, y: 300 }, { x: 0, y: 0 });
    expect(hits).toEqual([0, 1, 4, 5]);
    expect(lassoHits(g.boxes, { x: 1, y: 1 }, { x: 2, y: 2 })).toEqual([]);
    expect(range(["a", "b", "c", "d"], "c", "a")).toEqual(["a", "b", "c"]);
    expect(range(["a", "b"], "zz", "b")).toEqual(["b"]);
  });
});
