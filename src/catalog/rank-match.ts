/**
 * Matches Artificial Analysis model names to catalog models. Pure; also imported by
 * scripts/update-rankings.mjs and scripts/check-rankings.mjs. Never fuzzy: no Elo beats a wrong Elo.
 */

/** Makers a catalog or AA name may carry in front ("Google Veo 4" = "Veo 4"). */
const MAKERS = [
  "alibaba",
  "black forest labs",
  "bytedance seed",
  "bytedance",
  "dreamina",
  "google",
  "lightricks",
  "minimax",
  "openai",
  "runway",
  "tencent",
  "xai",
];

/** Words one side spells differently from the other (whole words, after lower-casing). */
const SYNONYMS: Record<string, string> = {
  hy: "hunyuan",
  hunyuanimage: "hunyuan image",
};

/** Bracketed AA qualifiers that name a quality, speed or resolution variant of one model. */
const VARIANT =
  /^(max|high|very high|medium|low|very low|quality|fast|ultra|pro|standard|agentic|\d{3,4}p)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Lower-case key of a model name: no vendor prefix, no brackets, version dots = dashes = spaces, "3.0" = "3". */
export function normName(name: string): string {
  let s = (name.split(" · ")[0] ?? name)
    .toLowerCase()
    .replace(/^[^:]{1,40}:\s+/, "")
    // "HunyuanImage 3.5 (Preview)" = "Hy Image 3.5 Preview".
    .replace(/\s*\(preview\)/g, " preview")
    .replace(/\s*\([^)]*\)/g, "")
    // Resolution is a setting, not a model: "Kling 3.0 1080p" = "Kling 3.0".
    .replace(/\b\d{3,4}p\b/g, " ")
    .replace(/(\d)[._-]0(?![\d]|[._-]\d)/g, "$1")
    .replace(/(\d)[._-](?=\d)/g, "$1 ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const maker = MAKERS.find((m) => s.startsWith(`${m} `));
  if (maker) s = s.slice(maker.length + 1);
  return s
    .split(" ")
    .map((w) => (/^v\d+$/.test(w) ? w.slice(1) : (SYNONYMS[w] ?? w)))
    .join(" ");
}

/** A name split into its key, a bracketed variant ("max", "fast") and a bracketed date. */
function parts(name: string): { key: string; variant?: string; date?: string } {
  const inner = [...name.matchAll(/\(([^)]*)\)/g)].map((m) => (m[1] ?? "").trim().toLowerCase());
  return {
    key: normName(name),
    variant: inner.find((s) => VARIANT.test(s)),
    date: inner.find((s) => DATE.test(s)),
  };
}

/** Makers that appear under several names ("ByteDance Seed" = "bytedance", "SpaceXAI" = "xAI"). */
const SAME_MAKER: Record<string, string> = {
  bytedanceseed: "bytedance",
  dreamina: "bytedance",
  doubao: "bytedance",
  spacexai: "xai",
  spacexsi: "xai",
  bfl: "blackforestlabs",
  qwen: "alibaba",
  wan: "alibaba",
  alibabaath: "alibaba",
  happyhorse: "alibaba",
  klingai: "kling",
  kuaishou: "kling",
  hunyuan: "tencent",
  microsoftai: "microsoft",
  lumalabs: "luma",
  gemini: "google",
  pruna: "prunaai",
};

/** Hosts AA sometimes names as creator ("MiniMax H3 Max" by Fal): they say nothing about the maker. */
const HOSTS = new Set(["fal", "falai"]);

const makerKey = (s: string) => {
  const k = s.toLowerCase().replace(/[^a-z0-9]/g, "");
  return HOSTS.has(k) ? "" : (SAME_MAKER[k] ?? k);
};

/** Both makers known and different: Tencent's "Hy Image" never takes another maker's Elo. */
export function makersDiffer(a?: string, b?: string): boolean {
  const [x, y] = [makerKey(a ?? ""), makerKey(b ?? "")];
  return !!x && !!y && x !== y;
}

/** AA slug → catalog name patterns (a trailing `*` matches a prefix) or `id:` + provider model id. */
export type Aliases = Record<string, string[]>;

export interface RankEntry {
  slug: string;
  name: string;
  creator: string;
  elo: number;
  ci95: number;
  /** AA's stable model id (snapshots from 2026-12 on). */
  id?: string;
  /** AA's creator id, e.g. "openai" (snapshots from 2026-12 on). */
  creatorId?: string;
}

/** What the catalog knows about one offer: its display name, provider model id and maker. */
export interface RankQuery {
  name: string;
  id?: string;
  maker?: string;
}

/** A match; `upTo` when AA ranked a named variant ("(max)", "(Fast)") the offer does not state. */
export interface RankHit {
  entry: RankEntry;
  upTo: boolean;
}

/** The maker an offer states: OpenRouter's "Maker: Name", or a `maker/model` family (SpicyAPI). */
export function makerOf(rawName: string, family?: string): string | undefined {
  const prefix = /^([^:]{1,40}):\s+/.exec(rawName)?.[1];
  if (prefix) return prefix;
  return family?.includes("/") ? family.split("/")[0] : undefined;
}

/**
 * A second key from a short provider model id ("video:heygen/heygen-video-1" → "heygen video 1"),
 * only when it keeps every word of the name: "seedance-2-0" must not drop "Seedance 2.0 Turbo"'s "turbo".
 */
function idKey(id: string | undefined, nameKey: string): string | undefined {
  const segs = id?.replace(/^\w+:/, "").split("/") ?? [];
  const last = segs.length <= 2 ? segs[segs.length - 1] : undefined;
  if (!last || !/[a-z]/i.test(last) || !/\d/.test(last)) return undefined;
  const key = normName(last);
  const words = new Set(key.split(" "));
  return nameKey.split(" ").every((w) => words.has(w)) ? key : undefined;
}

/** A variant as a key suffix: "Very High" → "very high". */
const vkey = (v: string) => v.replace(/[^a-z0-9]+/g, " ").trim();

const best = (list: RankEntry[]) => list.reduce((a, b) => (b.elo > a.elo ? b : a));

const hit = (entry: RankEntry, full: string): RankHit => {
  const p = parts(entry.name);
  return { entry, upTo: !!p.variant && full !== `${p.key} ${vkey(p.variant)}` };
};

/**
 * The AA entry for a catalog offer, by exact key: the plain entry first, then an entry whose
 * bracketed variant the offer names ("FLUX 3.1 Image Quality"), then the best of the variants
 * (marked `upTo`). The provider model id is a second key; aliases come last. Entries by another
 * maker or with another date never match.
 */
export function matchEntry(
  query: string | RankQuery,
  board: RankEntry[],
  aliases: Aliases | null = {},
): RankHit | undefined {
  const q = typeof query === "string" ? { name: query } : query;
  const own = parts(q.name);
  const usable = board.filter(
    (e) =>
      !makersDiffer(q.maker, e.creator) &&
      !(own.date && parts(e.name).date && own.date !== parts(e.name).date),
  );
  const full0 = own.variant ? `${own.key} ${vkey(own.variant)}` : own.key;
  const fulls = [full0, idKey(q.id, full0)].filter((k): k is string => !!k);
  for (const full of fulls) {
    const plain = usable.filter((e) => {
      const p = parts(e.name);
      return !p.variant && p.key === full;
    });
    if (plain.length) return hit(best(plain), full);
    const named = usable.filter((e) => {
      const p = parts(e.name);
      return p.variant && `${p.key} ${vkey(p.variant)}` === full;
    });
    if (named.length) return hit(best(named), full);
    const variants = usable.filter((e) => parts(e.name).key === full);
    if (variants.length) return { entry: best(variants), upTo: true };
  }
  const id = q.id?.toLowerCase();
  const matches = (p: string) => {
    if (p.startsWith("id:")) {
      const want = p.slice(3).toLowerCase();
      return !!id && (want.endsWith("*") ? id.startsWith(want.slice(0, -1)) : id === want);
    }
    const n = normName(p.replace(/\*$/, ""));
    return fulls.some((k) => (p.endsWith("*") ? k === n || k.startsWith(`${n} `) : k === n));
  };
  const aliased = usable.find((e) => (aliases?.[e.slug] ?? []).some(matches));
  return aliased && hit(aliased, fulls[0] ?? "");
}

/** Maintainer report only: AA entries sharing the most words with `name`, best first. Never used at runtime. */
export function candidates(name: string, board: RankEntry[], n = 3): RankEntry[] {
  const words = new Set(normName(name).split(" "));
  const score = (e: RankEntry) => {
    const other = normName(e.name).split(" ");
    const shared = other.filter((w) => words.has(w)).length;
    return shared / new Set([...words, ...other]).size;
  };
  return board
    .map((e) => [score(e), e] as const)
    .filter(([s]) => s > 0.3)
    .sort((a, b) => b[0] - a[0])
    .slice(0, n)
    .map(([, e]) => e);
}
