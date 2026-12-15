import { describe, expect, it } from "vitest";
import { sampleAssets, type Asset, type AssetRef } from "../../data/assets";
import {
  BREAK_W,
  PX_PER_MIN,
  cardWidth,
  clampTimeScale,
  layoutTimeline,
  lineageOf,
  remapX,
  timeToX,
} from "./layout";

const MIN = 60_000;
const asset = (id: string, minute: number, refs: [string, AssetRef["role"]][] = []): Asset =>
  ({
    id,
    createdAt: minute * MIN,
    ratio: "16x9",
    refs: refs.map(([assetId, role]) => ({ assetId, role, field: "images" })),
  }) as Asset;

describe("timeline layout", () => {
  it("places derived assets in their source's lane when it is free", () => {
    const l = layoutTimeline([asset("a", 0), asset("b", 1), asset("c", 5, [["a", "reference"]])]);
    expect(l.placed.get("a")?.lane).toBe(0);
    // b overlaps a in time, so it takes the next lane.
    expect(l.placed.get("b")?.lane).toBe(1);
    expect(l.placed.get("c")?.lane).toBe(0);
  });

  it("moves to the nearest free lane around the source when its lane is taken", () => {
    const l = layoutTimeline([
      asset("a", 0),
      asset("b", 0.2),
      asset("c", 0.4),
      asset("d", 1, [["b", "style"]]),
    ]);
    expect(l.placed.get("b")?.lane).toBe(1);
    expect(l.placed.get("d")?.lane).toBe(3);
  });

  it("never overlaps cards in a lane", () => {
    const l = layoutTimeline(sampleAssets(300, 3, 0));
    const byLane = new Map<number, { x: number; w: number }[]>();
    for (const p of l.placed.values()) byLane.set(p.lane, [...(byLane.get(p.lane) ?? []), p]);
    for (const cards of byLane.values()) {
      cards.sort((a, b) => a.x - b.x);
      for (let i = 1; i < cards.length; i++) {
        const prev = cards[i - 1] as { x: number; w: number };
        expect((cards[i] as { x: number }).x).toBeGreaterThanOrEqual(prev.x + prev.w);
      }
    }
  });

  it("draws time to scale and collapses long pauses into a break", () => {
    const l = layoutTimeline([asset("a", 0), asset("b", 2), asset("c", 600)]);
    expect(l.placed.get("b")?.x).toBe(2 * PX_PER_MIN);
    expect(l.placed.get("c")?.x).toBe(2 * PX_PER_MIN + BREAK_W);
    expect(l.segments).toHaveLength(2);
    expect(timeToX(l.segments, 1 * MIN)).toBe(PX_PER_MIN);
    expect(timeToX(l.segments, 300 * MIN)).toBeUndefined();
  });

  it("stretches time and breaks, not cards, with the time scale", () => {
    const list = [asset("a", 0), asset("b", 2), asset("c", 600)];
    const l = layoutTimeline(list, 3);
    expect(l.placed.get("b")?.x).toBe(6 * PX_PER_MIN);
    expect(l.placed.get("c")?.x).toBe(6 * PX_PER_MIN + 3 * BREAK_W);
    expect(l.placed.get("a")?.w).toBe(layoutTimeline(list).placed.get("a")?.w);
    expect(timeToX(l.segments, 1 * MIN, l.pxPerMin)).toBe(3 * PX_PER_MIN);
  });

  it("spreads crowded cards into fewer lanes when time is stretched", () => {
    const list = [asset("a", 0), asset("b", 1), asset("c", 2)];
    expect(layoutTimeline(list).lanes).toBe(3);
    expect(layoutTimeline(list, 4).lanes).toBe(1);
  });

  it("keeps a point's time when remapping x to another time scale", () => {
    const list = [asset("a", 0), asset("b", 4), asset("c", 600), asset("d", 604)];
    const one = layoutTimeline(list);
    const two = layoutTimeline(list, 2);
    // Minute 1 in the first segment, minute 602 in the second.
    expect(remapX(one, two, PX_PER_MIN)).toBe(2 * PX_PER_MIN);
    const c1 = one.placed.get("c")?.x ?? 0;
    const c2 = two.placed.get("c")?.x ?? 0;
    expect(remapX(one, two, c1 + 2 * PX_PER_MIN)).toBe(c2 + 4 * PX_PER_MIN);
    // Inside a break the offset from the segment end scales with the break width.
    expect(remapX(one, two, 4 * PX_PER_MIN + 10)).toBe(8 * PX_PER_MIN + 20);
  });

  it("clamps the time scale and falls back to 1", () => {
    expect(clampTimeScale(100)).toBe(16);
    expect(clampTimeScale(0)).toBe(0.25);
    expect(clampTimeScale(Number.NaN)).toBe(1);
  });

  it("creates one thread per reference, with its role, only between visible assets", () => {
    const l = layoutTimeline([
      asset("a", 0),
      asset("b", 3, [
        ["a", "first"],
        ["gone", "style"],
      ]),
    ]);
    expect(l.threads).toEqual([{ id: "a>b:first", source: "a", target: "b", role: "first" }]);
  });

  it("sizes cards by aspect ratio with a minimum width", () => {
    expect(cardWidth({ ratio: "16x9" })).toBe(156);
    expect(cardWidth({ ratio: "9x16" })).toBe(136);
  });
});

describe("lineage", () => {
  it("collects ancestors and descendants but not siblings", () => {
    const list = [
      asset("root", 0),
      asset("mid", 1, [["root", "reference"]]),
      asset("leaf", 2, [["mid", "first"]]),
      asset("sibling", 3, [["root", "style"]]),
      asset("other", 4),
    ];
    expect([...lineageOf("mid", list)].sort()).toEqual(["leaf", "mid", "root"]);
  });
});

describe("sample data", () => {
  it("contains running, failed and every thread role", () => {
    const list = sampleAssets();
    expect(list.filter((a) => a.status === "running")).toHaveLength(2);
    expect(list.filter((a) => a.status === "failed").map((a) => a.error === "cancelled")).toEqual([
      false,
      true,
    ]);
    const roles = new Set(list.flatMap((a) => a.refs.map((r) => r.role)));
    expect(roles).toEqual(new Set(["first", "last", "reference", "style"]));
    expect(new Set(list.map((a) => a.kind))).toEqual(new Set(["image", "video"]));
  });
});
