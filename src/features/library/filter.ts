/** Library filters (Phase 9): the same facets as the timeline plus rating, review, tags, collection, date. */
import type { ContentLevel } from "../../catalog/types";
import type { Asset, AssetKind } from "../../data/assets";

export type ReviewState = NonNullable<Asset["reviewStatus"]>;
export type Sort = "newest" | "oldest" | "cost" | "rating";

export interface LibraryFilter {
  query: string;
  kinds: AssetKind[];
  providers: string[];
  models: string[];
  content: ContentLevel[];
  /** 0 = any. */
  minRating: number;
  review: ReviewState[];
  /** Every tag must be present. */
  tags: string[];
  collection: string | null;
  /** `YYYY-MM-DD`, local time, inclusive. */
  from: string;
  to: string;
}

export const EMPTY_FILTER: LibraryFilter = {
  query: "",
  kinds: [],
  providers: [],
  models: [],
  content: [],
  minRating: 0,
  review: [],
  tags: [],
  collection: null,
  from: "",
  to: "",
};

const dayStart = (d: string) => new Date(`${d}T00:00:00`).getTime();
const dayEnd = (d: string) => new Date(`${d}T23:59:59.999`).getTime();

/** Words of the search box found in the asset's own text (prompt, model, tags, notes, id). */
export function textMatch(a: Asset, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay =
    `${a.prompt} ${a.modelName} ${a.tags.join(" ")} ${a.notes ?? ""} ${a.id}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

/**
 * `hits`: ids from the router's full-text search for the same query (it also searches review notes and
 * matches whole words); an asset passes the query when either side finds it.
 */
export function matches(a: Asset, f: LibraryFilter, hits: Set<string> | null = null): boolean {
  if (f.kinds.length && !f.kinds.includes(a.kind)) return false;
  if (f.providers.length && !f.providers.includes(a.provider)) return false;
  if (f.models.length && !f.models.includes(a.modelName)) return false;
  if (f.content.length && !f.content.includes(a.content)) return false;
  if (f.minRating && a.rating < f.minRating) return false;
  if (f.review.length && !f.review.includes(a.reviewStatus ?? "draft")) return false;
  if (f.tags.length && !f.tags.every((t) => a.tags.includes(t))) return false;
  if (f.collection && !a.collections.includes(f.collection)) return false;
  if (f.from && a.createdAt < dayStart(f.from)) return false;
  if (f.to && a.createdAt > dayEnd(f.to)) return false;
  if (f.query.trim() && !textMatch(a, f.query) && !hits?.has(a.id)) return false;
  return true;
}

const BY: Record<Sort, (a: Asset, b: Asset) => number> = {
  newest: (a, b) => b.createdAt - a.createdAt,
  oldest: (a, b) => a.createdAt - b.createdAt,
  cost: (a, b) => b.cost - a.cost,
  rating: (a, b) => b.rating - a.rating || b.createdAt - a.createdAt,
};

/**
 * The visible list. With `similar` (ids best first) only those assets show, in that order; the
 * other filters still apply.
 */
export function filterAssets(
  assets: Asset[],
  f: LibraryFilter,
  sort: Sort,
  hits: Set<string> | null = null,
  similar: string[] | null = null,
): Asset[] {
  if (similar) {
    const byId = new Map(assets.map((a) => [a.id, a]));
    return similar.flatMap((id) => {
      const a = byId.get(id);
      return a && matches(a, f, hits) ? [a] : [];
    });
  }
  return assets.filter((a) => matches(a, f, hits)).sort(BY[sort]);
}

/** How many filters are set (the "Clear filters" button shows it). */
export function activeFilters(f: LibraryFilter): number {
  return (
    f.kinds.length +
    f.providers.length +
    f.models.length +
    f.content.length +
    f.review.length +
    f.tags.length +
    (f.minRating ? 1 : 0) +
    (f.collection ? 1 : 0) +
    (f.from ? 1 : 0) +
    (f.to ? 1 : 0)
  );
}

/** Values with their counts, most frequent first, for a facet list. */
export function counted<T extends string>(values: T[]): [T, number][] {
  const m = new Map<T, number>();
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** Tags typed into a field: split at commas and whitespace runs inside commas become dashes. */
export function parseTags(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(",")) {
    const t = raw.trim().split(/\s+/).filter(Boolean).join("-");
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}
