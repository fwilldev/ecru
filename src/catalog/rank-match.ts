/**
 * Matches Arena leaderboard model names (Hugging Face dataset `lmarena-ai/leaderboard-dataset`) to
 * catalog models. Pure; also imported by scripts/update-rankings.mjs and scripts/check-rankings.mjs.
 * Never fuzzy: no Elo beats a wrong Elo.
 */

/** Makers a catalog or Arena name may carry in front ("Google Veo 4" = "Veo 4", "Luma Ray3" = "Ray 3"). */
const MAKERS = [
  "alibaba",
  "black forest labs",
  "bytedance seed",
  "bytedance",
  "dreamina",
  "google",
  "lightricks",
  "luma",
  "minimax",
  "openai",
  "runway",
  "tencent",
  "xai",
  "z ai",
];

/** Words one side spells differently from the other (whole words, after lower-casing). */
const SYNONYMS: Record<string, string> = {
  hy: "hunyuan",
  hunyuanimage: "hunyuan image",
  hunyuanvideo: "hunyuan video",
};

/** Bracketed qualifiers that name a quality, speed or mode variant of one model. */
const VARIANT =
  /^(max|high|very high|medium|low|very low|quality|fast|ultra|pro|standard|agentic|high fidelity|high res|web search|prompt extend)$/;
/** Snapshot dates: "2026-06-22", "20260801", "2512" (YYMM). */
const DATE = /^(\d{4}-\d{2}-\d{2}|20\d{6}|\d{4})$/;
/** Bracketed words that say nothing about the model: resolution, audio, the host, an API revision. */
const NEUTRAL = /^(\d{3,4}p|\d+k|audio|fal|generate-\d+)$/;
/** A codename in brackets: "Gemini 3 Pro Image (nano-banana-pro, 2K)". */
const CODENAME = /^[a-z][a-z0-9]*(-[a-z0-9.]+)+$/;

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
    // "Ray3" = "Ray 3", "Cosmos3" = "Cosmos 3"; "V3", "H3", "Q3" stay one word.
    .replace(/([a-z]{2,})(\d)/g, "$1 $2")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const maker = MAKERS.find((m) => s.startsWith(`${m} `));
  if (maker) s = s.slice(maker.length + 1);
  return (
    s
      .split(" ")
      .map((w) => (/^v\d+$/.test(w) ? w.slice(1) : (SYNONYMS[w] ?? w)))
      .join(" ")
      // Arena's "Gemini Nano Banana 3" = "Nano Banana 3".
      .replace(/^gemini (?=nano banana)/, "")
  );
}

/**
 * A name split into its keys (the name, plus a bracketed codename), a bracketed variant ("max",
 * "medium") and a snapshot date (bracketed, or Arena's "kling-4.0-20261103").
 */
function parts(name: string): { key: string; keys: string[]; variant?: string; date?: string } {
  let date = /[-\s](20\d{6})$/.exec(name)?.[1];
  const base = date ? name.slice(0, -date.length - 1) : name;
  const inner = [...base.matchAll(/\(([^)]*)\)/g)].flatMap((m) =>
    (m[1] ?? "").split(",").map((x) => x.trim().toLowerCase()),
  );
  const key = normName(base);
  const keys = [key];
  const variants: string[] = [];
  for (const w of inner) {
    if (NEUTRAL.test(w)) continue;
    if (DATE.test(w)) date ??= w;
    else if (VARIANT.test(w)) variants.push(w);
    else if (CODENAME.test(w)) {
      // The codename of a preview stays a preview.
      const alt = normName(w);
      keys.push(/\bpreview\b/.test(key) && !/\bpreview\b/.test(alt) ? `${alt} preview` : alt);
    }
  }
  return { key, keys, variant: variants.length ? variants.join(" ") : undefined, date };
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
  lumaai: "luma",
  shengshu: "vidu",
  gemini: "google",
  pruna: "prunaai",
};

/** Hosts a leaderboard sometimes names as creator ("MiniMax H3 Max" by Fal): they say nothing about the maker. */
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

/** Arena slug → catalog name patterns (a trailing `*` matches a prefix) or `id:` + provider model id. */
export type Aliases = Record<string, string[]>;

export interface RankEntry {
  slug: string;
  name: string;
  creator: string;
  elo: number;
  ci95: number;
  votes?: number;
}

/** What the catalog knows about one offer: its display name, provider model id and maker. */
export interface RankQuery {
  name: string;
  id?: string;
  maker?: string;
}

/** A match; `upTo` when Arena ranked a named variant ("(Medium)", "(Quality)") the offer does not state. */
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
  return {
    entry,
    upTo: !!p.variant && !p.keys.some((k) => full === `${k} ${vkey(p.variant ?? "")}`),
  };
};

/**
 * The Arena entry for a catalog offer, by exact key: the plain entry first, then an entry whose
 * bracketed variant the offer names ("Grok Imagine Image Quality"), then the best of the variants
 * (marked `upTo`). A bracketed codename is a second key of the entry, the provider model id a second
 * key of the offer; aliases come last. Entries by another maker or with another date never match,
 * and an offer without a date prefers the undated entry.
 */
export function matchEntry(
  query: string | RankQuery,
  board: RankEntry[],
  aliases: Aliases | null = {},
): RankHit | undefined {
  const q = typeof query === "string" ? { name: query } : query;
  const own = parts(q.name);
  const usable = board
    .map((e) => ({ e, p: parts(e.name) }))
    .filter(
      ({ e, p }) =>
        !makersDiffer(q.maker, e.creator) && !(own.date && p.date && own.date !== p.date),
    );
  const pick = (list: typeof usable) => {
    const undated = own.date ? [] : list.filter((x) => !x.p.date);
    return best((undated.length ? undated : list).map((x) => x.e));
  };
  const full0 = own.variant ? `${own.key} ${vkey(own.variant)}` : own.key;
  const fulls = [full0, idKey(q.id, full0)].filter((k): k is string => !!k);
  for (const full of fulls) {
    const plain = usable.filter(({ p }) => !p.variant && p.keys.includes(full));
    if (plain.length) return hit(pick(plain), full);
    const named = usable.filter(
      ({ p }) => p.variant && p.keys.some((k) => `${k} ${vkey(p.variant ?? "")}` === full),
    );
    if (named.length) return hit(pick(named), full);
    const variants = usable.filter(({ p }) => p.keys.includes(full));
    if (variants.length) return { entry: pick(variants), upTo: true };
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
  const aliased = usable.find(({ e }) => (aliases?.[e.slug] ?? []).some(matches));
  return aliased && hit(aliased.e, fulls[0] ?? "");
}

/** Maintainer report only: Arena entries sharing the most words with `name`, best first. Never used at runtime. */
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
