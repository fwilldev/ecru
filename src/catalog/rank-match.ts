/** Matches Artificial Analysis model names to catalog model names. Pure; also imported by scripts/update-rankings.mjs. */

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

/** Lower-case key of a model name: no vendor prefix, no "(max)"-style suffix, version dots = dashes = spaces. */
export function normName(name: string): string {
  let s = (name.split(" · ")[0] ?? name)
    .toLowerCase()
    .replace(/^[^:]{1,40}:\s+/, "")
    .replace(/\s*\([^)]*\)/g, "")
    .replace(/(\d)[._-](?=\d)/g, "$1 ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const maker = MAKERS.find((m) => s.startsWith(`${m} `));
  if (maker) s = s.slice(maker.length + 1);
  return s
    .split(" ")
    .map((w) => (/^v\d+$/.test(w) ? w.slice(1) : w))
    .join(" ");
}

/** AA slug → catalog name patterns; a trailing `*` matches a prefix. */
export type Aliases = Record<string, string[]>;

export interface RankEntry {
  slug: string;
  name: string;
  creator: string;
  elo: number;
  ci95: number;
}

/** The AA entry for a catalog model name: by normalised name first, then by alias. */
export function matchEntry(
  name: string,
  board: RankEntry[],
  aliases: Aliases | null = {},
): RankEntry | undefined {
  const key = normName(name);
  const hit = (p: string) => {
    const n = normName(p.replace(/\*$/, ""));
    return p.endsWith("*") ? key === n || key.startsWith(`${n} `) : key === n;
  };
  return (
    board.find((e) => normName(e.name) === key) ??
    board.find((e) => (aliases?.[e.slug] ?? []).some(hit))
  );
}
