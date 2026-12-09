import { mediaOf, type Asset } from "../../data/assets";
import { PROVIDERS } from "../../data/catalog";
import { getState } from "../../data/store";
import { librarySearch, mediaUrl } from "../../core";
import { navigate } from "../../shell/routes";
import { inTauri } from "../../shell/window-controls";
import { EMPTY_FILTER, matches, parseQuery, type Query } from "../library/filter";

export const SEARCH_LIMIT = 20;

export interface Hit {
  id: string;
  kind: "image" | "video";
  provider: string;
  model: string;
  prompt: string;
  thumb?: string;
}

export interface Results {
  total: number;
  hits: Hit[];
}

/** One supplier of hits; a later one (image content, package D) is appended to `SOURCES`. */
export type Source = (q: Query, raw: string) => Promise<Results>;

/** A provider term may be a display name ("Spicy"): the router only knows ids. */
const providerId = (v: string) =>
  Object.entries(PROVIDERS).find(([, name]) => name.toLowerCase().includes(v))?.[0] ?? v;

const hitOf = (a: Asset): Hit => ({
  id: a.id,
  kind: a.kind === "video" ? "video" : "image",
  provider: a.provider,
  model: a.modelName,
  prompt: a.prompt,
  thumb: mediaOf(a).thumb,
});

/** The core's library search (the MCP tool's), or the loaded assets outside the desktop app. */
const library: Source = async (q, raw) => {
  const s = getState();
  if (!inTauri || s.scenario !== "live") {
    const found = s.assets
      .filter((a) => a.status === "done" && matches(a, { ...EMPTY_FILTER, query: raw }))
      .sort((a, b) => b.createdAt - a.createdAt);
    return { total: found.length, hits: found.slice(0, SEARCH_LIMIT).map(hitOf) };
  }
  const res = await librarySearch({
    query: q.text,
    tag: q.tag,
    prompt: q.prompt,
    providerTerm: q.provider.map(providerId),
    limit: SEARCH_LIMIT,
  });
  const loaded = new Map(s.assets.map((a) => [a.id, a]));
  return {
    total: res.total,
    hits: res.items.map((it) => {
      const a = loaded.get(it.id);
      return a
        ? hitOf(a)
        : {
            id: it.id,
            kind: it.kind === "video" ? "video" : "image",
            provider: it.provider,
            model: it.model,
            prompt: it.prompt,
            thumb: mediaUrl("preview", it.id),
          };
    }),
  };
};

export const SOURCES: Source[] = [library];

export async function search(raw: string): Promise<Results> {
  const q = parseQuery(raw);
  if (!q.text && !q.tag.length && !q.provider.length && !q.prompt.length)
    return { total: 0, hits: [] };
  const all = await Promise.all(SOURCES.map((src) => src(q, raw).catch(() => null)));
  const seen = new Set<string>();
  const hits: Hit[] = [];
  let total = 0;
  for (const r of all) {
    if (!r) continue;
    total += r.total;
    for (const h of r.hits) if (!seen.has(h.id) && seen.add(h.id)) hits.push(h);
  }
  return { total, hits: hits.slice(0, SEARCH_LIMIT) };
}

/** Prompt excerpt around the first searched term: `[before, match, after]`. */
export function excerpt(prompt: string, q: Query, width = 90): [string, string, string] {
  const lower = prompt.toLowerCase();
  const terms = [...q.prompt, ...q.text.toLowerCase().split(" ")].filter(Boolean);
  const at = terms.map((w) => [lower.indexOf(w), w.length]).find(([i]) => (i ?? -1) >= 0);
  if (!at) return [prompt.slice(0, width), "", ""];
  const [i = 0, n = 0] = at;
  const from = Math.max(0, i - Math.floor(width / 3));
  return [
    (from ? "…" : "") + prompt.slice(from, i),
    prompt.slice(i, i + n),
    prompt.slice(i + n, from + width),
  ];
}

/** A request for the Library page: show this search and/or open this asset. */
export interface LibraryJump {
  query?: string;
  id?: string;
}

let jump: LibraryJump | null = null;
const listeners = new Set<() => void>();

export function openInLibrary(j: LibraryJump) {
  jump = j;
  listeners.forEach((l) => l());
  navigate("library");
}

/** Hands each jump (also one made before the Library mounted) to `cb` once. */
export function onJump(cb: (j: LibraryJump) => void): () => void {
  const take = () => {
    const j = jump;
    jump = null;
    if (j) cb(j);
  };
  take();
  listeners.add(take);
  return () => listeners.delete(take);
}
