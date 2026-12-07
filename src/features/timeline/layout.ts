import type { ImageRole } from "../../catalog/types";
import { RATIO_VALUE, type Asset } from "../../data/assets";

export const THUMB_H = 88;
export const META_H = 46;
export const CARD_H = THUMB_H + META_H;
export const LANE_H = 160;
export const MIN_CARD_W = 136;
export const PX_PER_MIN = 56;
/** Time-axis stretch on top of PX_PER_MIN; 1 is the original spacing. Cards keep their size. */
export const MIN_TIME_SCALE = 0.25;
export const MAX_TIME_SCALE = 16;
export const clampTimeScale = (s: number) =>
  Number.isFinite(s) ? Math.min(MAX_TIME_SCALE, Math.max(MIN_TIME_SCALE, s)) : 1;
/** Pauses longer than this collapse into a break of BREAK_W, so a weekend is not a kilometre of grid. */
export const BREAK_AFTER_MIN = 10;
export const BREAK_W = 120;
/**
 * Breaks follow the time scale (within 0.5–4×): sessions of a few far-apart generations are almost
 * all breaks, so a fixed width made the time-scale buttons look dead.
 */
export const breakWidth = (timeScale: number) => BREAK_W * Math.min(4, Math.max(0.5, timeScale));
const GAP = 24;

export interface Placed {
  id: string;
  x: number;
  y: number;
  lane: number;
  w: number;
}

/** A stretch of time drawn to scale; consecutive segments are separated by a collapsed break. */
export interface Segment {
  x0: number;
  t0: number;
  t1: number;
}

export interface Thread {
  id: string;
  source: string;
  target: string;
  role: ImageRole;
}

export interface Layout {
  /** Asset ids in time order. */
  order: string[];
  placed: Map<string, Placed>;
  lanes: number;
  segments: Segment[];
  threads: Thread[];
  width: number;
  pxPerMin: number;
  breakW: number;
}

export const cardWidth = (a: Pick<Asset, "ratio" | "aspect">) =>
  Math.max(
    MIN_CARD_W,
    Math.min(THUMB_H * 3, Math.round(THUMB_H * (a.aspect ?? RATIO_VALUE[a.ratio]))),
  );

/**
 * Time runs left to right, lanes are assigned greedily: a derived asset tries its first source's
 * lane, then the nearest free lane around it, so lineage chains stay together and threads stay short.
 */
export function layoutTimeline(assets: Asset[], timeScale = 1): Layout {
  const pxPerMin = PX_PER_MIN * timeScale;
  const breakW = breakWidth(timeScale);
  const sorted = [...assets].sort((a, b) => a.createdAt - b.createdAt);
  const placed = new Map<string, Placed>();
  const laneEnd: number[] = [];
  const segments: Segment[] = [];
  let x = 0;
  let prevT: number | undefined;

  for (const a of sorted) {
    if (prevT === undefined) {
      segments.push({ x0: 0, t0: a.createdAt, t1: a.createdAt });
    } else {
      const dx = ((a.createdAt - prevT) / 60_000) * pxPerMin;
      if (a.createdAt - prevT > BREAK_AFTER_MIN * 60_000) {
        x += breakW;
        segments.push({ x0: x, t0: a.createdAt, t1: a.createdAt });
      } else {
        x += dx;
        const seg = segments[segments.length - 1];
        if (seg) seg.t1 = a.createdAt;
      }
    }
    prevT = a.createdAt;

    const w = cardWidth(a);
    const fits = (l: number) => (laneEnd[l] ?? -Infinity) <= x;
    const parentLane = a.refs
      .map((r) => placed.get(r.assetId)?.lane)
      .find((l): l is number => l !== undefined);
    let lane = -1;
    const pref = parentLane ?? 0;
    for (let d = 0; d <= laneEnd.length; d++) {
      if (fits(pref + d)) {
        lane = pref + d;
        break;
      }
      if (d > 0 && pref - d >= 0 && fits(pref - d)) {
        lane = pref - d;
        break;
      }
    }
    if (lane < 0) lane = laneEnd.length;
    laneEnd[lane] = x + w + GAP;
    placed.set(a.id, { id: a.id, x, y: lane * LANE_H, lane, w });
  }

  const threads: Thread[] = [];
  for (const a of sorted) {
    for (const r of a.refs) {
      if (!placed.has(r.assetId)) continue;
      threads.push({
        id: `${r.assetId}>${a.id}:${r.role}`,
        source: r.assetId,
        target: a.id,
        role: r.role,
      });
    }
  }

  const width = Math.max(0, ...[...placed.values()].map((p) => p.x + p.w));
  return {
    order: sorted.map((a) => a.id),
    placed,
    lanes: Math.max(1, laneEnd.length),
    segments,
    threads,
    width,
    pxPerMin,
    breakW,
  };
}

/** Flow x of a timestamp, or undefined inside a collapsed break. */
export function timeToX(segments: Segment[], t: number, pxPerMin = PX_PER_MIN): number | undefined {
  for (const s of segments) {
    if (t >= s.t0 - 30 * 60_000 && t <= s.t1 + 30 * 60_000) {
      return s.x0 + ((t - s.t0) / 60_000) * pxPerMin;
    }
  }
  return undefined;
}

/**
 * Where flow x of `from` lands in `to`, the same assets laid out at another time scale. Inside a
 * segment the time stays put; inside a break the offset from the segment end scales with its width.
 */
export function remapX(from: Layout, to: Layout, x: number): number {
  const ratio = to.pxPerMin / from.pxPerMin;
  if (from.segments.length !== to.segments.length) return x * ratio;
  let i = 0;
  while (i + 1 < from.segments.length && (from.segments[i + 1] as Segment).x0 <= x) i++;
  const a = from.segments[i];
  const b = to.segments[i];
  if (!a || !b) return x * ratio;
  const aEnd = a.x0 + ((a.t1 - a.t0) / 60_000) * from.pxPerMin;
  if (x <= aEnd || i + 1 === from.segments.length) return b.x0 + (x - a.x0) * ratio;
  return b.x0 + ((b.t1 - b.t0) / 60_000) * to.pxPerMin + (x - aEnd) * (to.breakW / from.breakW);
}

/** The asset itself plus every ancestor and descendant. */
export function lineageOf(id: string, assets: Pick<Asset, "id" | "refs">[]): Set<string> {
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  for (const a of assets) {
    for (const r of a.refs) {
      parents.set(a.id, [...(parents.get(a.id) ?? []), r.assetId]);
      children.set(r.assetId, [...(children.get(r.assetId) ?? []), a.id]);
    }
  }
  // In a DAG no asset is both ancestor and descendant, so one visited set serves both walks.
  const out = new Set([id]);
  for (const graph of [parents, children]) {
    const stack = [id];
    while (stack.length) {
      for (const next of graph.get(stack.pop() as string) ?? []) {
        if (out.has(next)) continue;
        out.add(next);
        stack.push(next);
      }
    }
  }
  return out;
}
