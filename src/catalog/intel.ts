/**
 * Elo and capability tags per catalog model: Arena leaderboard scores (Hugging Face dataset
 * `lmarena-ai/leaderboard-dataset`, CC BY 4.0; bundled, refreshed by the core) plus curated and
 * derived tags.
 */
import { modelIntelGet } from "../core";
import { setArenaPicks } from "../data/favorites";
import { inTauri } from "../shell/window-controls";
import { markKey } from "../components/model-marks";
import { displayName } from "./merge";
import { makerOf, matchEntry, normName, type Aliases, type RankEntry } from "./rank-match";
import type { CatalogModel, Task } from "./types";

export type Board = "t2i" | "edit" | "t2v" | "i2v" | "v2v";

export interface Elo {
  board: Board;
  value: number;
  ci95: number;
  /** 1 = best of `total` ranked models on the board. */
  rank: number;
  total: number;
  /** Arena ranked only named variants: the best one's name ("GPT-Image-2 (Medium)"); the offer may score differently. */
  upTo?: string;
}

export interface IntelData {
  rankings: { boards: Record<Board, RankEntry[]> };
  aliases: Aliases;
  capabilities: { families: { match: string[]; tags: string[] }[] };
}

const BOARD_OF: Partial<Record<Task, Board>> = {
  t2i: "t2i",
  edit: "edit",
  t2v: "t2v",
  i2v: "i2v",
  v2v: "v2v",
};

let data: IntelData | null = null;

/**
 * Lookups per model object and task. A lookup matches names against every family rule and board
 * entry (a few hundred regex and fuzzy matches), and lists sort by it, so the editor's model lists
 * asked for it hundreds of thousands of times per render. Catalog entries are not changed in place,
 * so the object is the key; new data replaces the whole cache.
 */
let cache = new WeakMap<CatalogModel, Map<string, { elo?: Elo; tags: string[] }>>();
let version = 0;

/** Changes whenever the data changes: a cache key for results derived from `modelIntel`. */
export const intelVersion = () => version;

export const setIntel = (d: IntelData | null) => {
  data = d && sane(d);
  cache = new WeakMap();
  version++;
};

/** Entries with a name and an Elo. */
const entries = (list: unknown): RankEntry[] =>
  Array.isArray(list)
    ? list.filter(
        (e: Partial<RankEntry> | null) => typeof e?.name === "string" && typeof e.elo === "number",
      )
    : [];

/** The core's JSON with every part defaulted: a comment-only YAML file arrives as null. */
function sane(d: Partial<IntelData> | null | undefined): IntelData {
  const boards = (d?.rankings?.boards ?? {}) as Partial<Record<Board, unknown>>;
  return {
    rankings: {
      boards: {
        t2i: entries(boards.t2i),
        edit: entries(boards.edit),
        t2v: entries(boards.t2v),
        i2v: entries(boards.i2v),
        v2v: entries(boards.v2v),
      },
    },
    aliases: d?.aliases && typeof d.aliases === "object" ? d.aliases : {},
    capabilities: {
      families: Array.isArray(d?.capabilities?.families) ? d.capabilities.families : [],
    },
  };
}

/** Loads the data from the core once; outside the desktop app there is none and the lookups stay empty. */
export async function loadIntel(): Promise<boolean> {
  // The browser preview (dev only) reads the bundled snapshot, without aliases.
  if (!data && !inTauri && import.meta.env.DEV) {
    const rankings = await import("../../config/rankings/arena.json");
    const caps = await import("../../config/model-capabilities.yaml?raw");
    setIntel({
      rankings: rankings.default as unknown as IntelData["rankings"],
      aliases: {},
      capabilities: { families: parseFamilies(caps.default) },
    });
  }
  if (data || !inTauri) return !!data;
  const raw = (await modelIntelGet().catch(() => null)) as Partial<IntelData> | null;
  setIntel(raw ? sane(raw) : null);
  return !!data;
}

/**
 * The `families` of `config/model-capabilities.yaml` without a YAML parser (browser preview and
 * tests; the app gets them parsed from the core). Relies on the file's flow lists.
 */
export function parseFamilies(text: string): IntelData["capabilities"]["families"] {
  const list = (s: string) =>
    s
      .split(",")
      .map((x) => x.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
  const body = text.replace(/#.*$/gm, "");
  return [...body.matchAll(/match:\s*\[([^\]]*)\]\s*tags:\s*\[([^\]]*)\]/g)].map((m) => ({
    match: list(m[1] ?? ""),
    tags: list(m[2] ?? ""),
  }));
}

const glob = (p: string) => new RegExp(`^${p.toLowerCase().split("*").map(escape).join(".*")}$`);
const escape = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

const FAST = /\b(fast|turbo|flash|lightning|schnell|klein|instant|lite)\b/i;

/** Tags the catalog entry itself implies. */
function derivedTags(m: CatalogModel): string[] {
  const tags: string[] = [];
  if (m.modality === "video") tags.push("motion");
  if (m.media?.mask) tags.push("edit-precision");
  if (
    m.tasks.includes("r2v") ||
    m.media?.images?.some((s) => s.max > (s.roles?.length ?? 0) && s.max > 1)
  )
    tags.push("references");
  if (FAST.test(m.name)) tags.push("fast");
  const price = m.priceHint;
  if (price && price.usd <= (price.unit === "second" ? 0.05 : 0.02)) tags.push("budget");
  return tags;
}

/** Elo on the board of `task` (default: the model's first ranked task) and capability tags. */
export function modelIntel(m: CatalogModel, task?: Task): { elo?: Elo; tags: string[] } {
  let byTask = cache.get(m);
  if (!byTask) cache.set(m, (byTask = new Map()));
  const key = task ?? "";
  const hit = byTask.get(key);
  if (hit) return hit;
  const r = lookup(m, task);
  byTask.set(key, r);
  return r;
}

function lookup(m: CatalogModel, task?: Task): { elo?: Elo; tags: string[] } {
  const tags = new Set(derivedTags(m));
  const first = task ?? m.tasks[0] ?? "t2i";
  if (!data) return { tags: [...tags] };
  const key = normName(displayName(m, first));
  for (const f of data.capabilities.families) {
    const hit = (p: unknown) =>
      typeof p === "string" &&
      (p.startsWith("id:") ? glob(p.slice(3)).test(m.model.toLowerCase()) : glob(p).test(key));
    if ((f.match ?? []).some(hit)) {
      (f.tags ?? []).forEach((t) => tags.add(t));
      break;
    }
  }
  const tasks = task ? [task] : m.tasks;
  for (const t of tasks) {
    const board = BOARD_OF[t];
    const list = board && data.rankings.boards[board];
    const hit =
      list &&
      matchEntry(
        { name: displayName(m, t), id: m.model, maker: makerOf(m.name, m.family) },
        list,
        data.aliases,
      );
    if (board && list && hit)
      return {
        elo: {
          board,
          value: hit.entry.elo,
          ci95: hit.entry.ci95,
          rank: list.indexOf(hit.entry) + 1,
          total: list.length,
          ...(hit.upTo ? { upTo: hit.entry.name } : {}),
        },
        tags: [...tags],
      };
  }
  return { tags: [...tags] };
}

/** Models ranked this high on one of their Arena boards count as "Recommended" (Fabian, 2026-12-16). */
export const ARENA_TOP = 10;

/**
 * Media mark keys (`markKey("media", name)`) of every catalog model in the top `ARENA_TOP` of an
 * Arena board for one of its tasks. Follows the daily rankings refresh; empty without rankings.
 */
export function arenaTopKeys(models: CatalogModel[]): string[] {
  const keys = new Set<string>();
  for (const m of models)
    for (const t of m.tasks) {
      const elo = modelIntel(m, t).elo;
      if (elo && elo.rank <= ARENA_TOP) keys.add(markKey("media", displayName(m, t)));
    }
  return [...keys];
}

/** Loads the rankings if needed and marks `models`' Arena top 10 as recommended (every list). */
export const refreshArenaPicks = (models: CatalogModel[]) =>
  loadIntel().then(
    () => setArenaPicks(arenaTopKeys(models)),
    () => undefined,
  );
