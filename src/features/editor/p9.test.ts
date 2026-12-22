import { describe, expect, it } from "vitest";
import { barWidth } from "./ai/PromptBar";
import { parseAiPrefs } from "./ai/prefs";
import {
  BLOCK,
  cachedOutline,
  deriveCaches,
  isEmpty,
  rectSel,
  selBounds,
  selOutline,
  type Sel,
} from "./selection/selection";
import { tilesIn } from "./tools/tiles";

const fresh = (s: Sel): Sel => ({ ...s, data: s.data.slice() });

describe("tiles", () => {
  it("covers a rectangle once, clipped to the surface", () => {
    const w = 2 * BLOCK + 10;
    const h = BLOCK + 5;
    expect(tilesIn({ x: 0, y: 0, w, h }, w, h).reduce((n, t) => n + t.w * t.h, 0)).toBe(w * h);
    expect(tilesIn({ x: BLOCK - 1, y: 3, w: 2, h: 2 }, w, h).map((t) => t.id)).toEqual([0, 1]);
    expect(tilesIn({ x: -50, y: -50, w: 20, h: 20 }, w, h)).toEqual([]);
  });
});

describe("selection caches after a stroke", () => {
  const w = 2 * BLOCK;
  const prev = rectSel(w, BLOCK, { x: 10, y: 10, w: 100, h: 50 });
  const change = (r: { x: number; y: number; w: number; h: number }, v: number) => {
    selBounds(prev);
    selOutline(prev, 0);
    selOutline(prev, 1);
    const next = fresh(prev);
    for (let y = r.y; y < r.y + r.h; y++) next.data.fill(v, y * w + r.x, y * w + r.x + r.w);
    deriveCaches(prev, next, [r]);
    return next;
  };
  const same = (next: Sel) => {
    const plain = fresh(next);
    expect(selBounds(next)).toEqual(selBounds(plain));
    expect(isEmpty(next)).toBe(isEmpty(plain));
    for (const id of [0, 1]) expect(selOutline(next, id)).toEqual(selOutline(plain, id));
  };

  it("matches a full scan for added, removed and block-border areas", () => {
    same(change({ x: 700, y: 100, w: 40, h: 40 }, 255));
    same(change({ x: 10, y: 10, w: 60, h: 50 }, 0));
    same(change({ x: 10, y: 10, w: 100, h: 50 }, 0));
    same(change({ x: BLOCK - 20, y: 5, w: 20, h: 20 }, 255));
  });

  it("keeps the outline of untouched blocks", () => {
    const next = change({ x: 700, y: 100, w: 40, h: 40 }, 255);
    expect(cachedOutline(next, 0)).toBe(selOutline(prev, 0));
    expect(cachedOutline(next, 1)).toBeUndefined();
  });
});

describe("prompt bar and alpha notice", () => {
  it("grows with the stage from 600 to 820 px and never leaves it", () => {
    expect([500, 700, 900, 1400].map(barWidth)).toEqual([484, 600, 675, 820]);
  });

  it("stores the dismissed alpha line and reads older settings", () => {
    expect(parseAiPrefs('{"alphaHidden":true}').alphaHidden).toBe(true);
    expect(parseAiPrefs('{"showAll":true,"last":{}}')).toEqual({ showAll: true, last: {} });
  });
});
