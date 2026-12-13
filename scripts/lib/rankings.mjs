// Shared by update-rankings.mjs and check-rankings.mjs: the aliases file and the catalog offers per
// AA board, from the app's catalog cache (read-only) or the test fixture.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { displayName } from "../../src/catalog/merge.ts";
import { makerOf } from "../../src/catalog/rank-match.ts";

export const root = join(import.meta.dirname, "../..");
export const FIXTURE = join(root, "src/catalog/fixtures/catalog-names.json");
const CACHE = join(homedir(), "Library/Application Support/de.wss.ecru/catalog");

/** config/rankings/aliases.yaml (slug: list of patterns) without a YAML dependency. */
export function readAliases() {
  const file = join(root, "config/rankings/aliases.yaml");
  const aliases = {};
  let slug = "";
  for (const line of existsSync(file) ? readFileSync(file, "utf8").split("\n") : []) {
    const s = /^([\w.-]+):\s*$/.exec(line);
    const p = /^\s+-\s+(.+?)\s*(#.*)?$/.exec(line);
    if (s) slug = s[1];
    else if (p && slug) (aliases[slug] ??= []).push(p[1].replace(/^["']|["']$/g, ""));
  }
  return aliases;
}

// The cache holds each provider's own task names.
const RAW = {
  t2i: ["t2i", "text-to-image"],
  edit: ["edit", "image-edit", "image-to-image"],
  t2v: ["t2v", "text-to-video"],
  i2v: ["i2v", "image-to-video"],
};

/** `{ board: [[displayName, modelId, maker]] }`, distinct, from the cache when there is one. */
export function catalogQueries({ fixture = false } = {}) {
  if (fixture || !existsSync(CACHE))
    return { from: FIXTURE, boards: JSON.parse(readFileSync(FIXTURE, "utf8")) };
  const entries = readdirSync(CACHE)
    .filter((f) => f.endsWith(".json"))
    .flatMap((f) => JSON.parse(readFileSync(join(CACHE, f), "utf8")).entries ?? []);
  const boards = {};
  for (const [board, raw] of Object.entries(RAW)) {
    const seen = new Map();
    for (const e of entries.filter((e) => (e.tasks ?? []).some((t) => raw.includes(t)))) {
      const q = [displayName({ name: e.name }, board), e.id, makerOf(e.name, e.family) ?? ""];
      seen.set(q.join("|"), q);
    }
    boards[board] = [...seen.values()];
  }
  return { from: CACHE, boards };
}

export const query = ([name, id, maker]) => ({ name, id, maker: maker || undefined });
