import { describe, expect, it } from "vitest";
import { sampleAssets } from "../../data/assets";
import { layoutTimeline } from "./layout";
import {
  CELL_PX,
  LOD_AGGREGATE,
  MAX_NODES,
  MIN_ZOOM,
  clusters,
  cull,
  fitViewport,
  modeOf,
  renderRect,
  xsOf,
} from "./lod";

const W = 1872;
const H = 1000;

describe("timeline level of detail", () => {
  const assets5k = sampleAssets(5000, 11, 0, undefined, 0.6);
  const layout = layoutTimeline(assets5k);
  const xs = xsOf(layout);
  const status = new Map(assets5k.map((a) => [a.id, a.status]));

  it("culls exactly the cards inside the rectangle", () => {
    const r = { x0: 20_000, y0: 0, x1: 24_000, y1: 800 };
    const got = cull(layout, xs, r);
    const brute = layout.order.filter((id) => {
      const p = layout.placed.get(id);
      return p && p.x + p.w >= r.x0 && p.x <= r.x1 && p.y + 134 >= r.y0 && p.y <= r.y1;
    });
    expect(got).toEqual(brute);
    expect(got.length).toBeGreaterThan(0);
  });

  it("aggregates when zoomed out or over the node cap", () => {
    expect(modeOf(1, 50)).toBe("nodes");
    expect(modeOf(LOD_AGGREGATE - 0.01, 10)).toBe("aggregate");
    expect(modeOf(0.5, MAX_NODES + 1)).toBe("aggregate");
    expect(modeOf(0.5, MAX_NODES)).toBe("nodes");
  });

  it("renders no DOM nodes fully zoomed out, and the clusters stay bounded by the window", () => {
    const v = fitViewport(layout, W, H);
    expect(v.zoom).toBe(MIN_ZOOM);
    const r = renderRect(v, W, H);
    const visible = cull(layout, xs, r);
    expect(modeOf(v.zoom, visible.length)).toBe("aggregate");
    const cl = clusters(layout, xs, r, v.zoom, (id) => status.get(id) ?? "done");
    expect(cl.reduce((n, c) => n + c.count, 0)).toBe(visible.length);
    // At most one cluster per lane and cell across the padded rectangle (3 screens wide).
    expect(cl.length).toBeLessThanOrEqual(layout.lanes * Math.ceil((3 * W) / CELL_PX));
    expect(cl.length).toBeLessThan(visible.length);
  });

  it("caps rendered nodes at every zoom where cards are shown", () => {
    for (const zoom of [LOD_AGGREGATE, 0.2, 0.4, 0.8, 1.5]) {
      for (const x of [0, -5_000, -50_000]) {
        const v = { x: x * zoom, y: 0, zoom };
        const n = cull(layout, xs, renderRect(v, W, H)).length;
        if (modeOf(zoom, n) === "nodes") expect(n).toBeLessThanOrEqual(MAX_NODES);
      }
    }
  });

  it("keeps the render rectangle stable for small pans", () => {
    const a = renderRect({ x: -1000, y: 0, zoom: 1 }, W, H);
    const b = renderRect({ x: -1100, y: -20, zoom: 1 }, W, H);
    expect(b).toEqual(a);
    const far = renderRect({ x: -1000 - W, y: 0, zoom: 1 }, W, H);
    expect(far.x0).toBeGreaterThan(a.x0);
  });
});
