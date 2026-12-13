#!/usr/bin/env node
// Refreshes config/rankings/artificialanalysis.json from the Artificial Analysis free API and lists
// the AA models no cached catalog offers. Key: AA_API_KEY or ~/.ecru-secrets/artificialanalysis.key.
// Usage: pnpm rankings:update
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { matchEntry } from "../src/catalog/rank-match.ts";
import { catalogQueries, query, readAliases, root } from "./lib/rankings.mjs";

const out = join(root, "config/rankings/artificialanalysis.json");
const BOARDS = {
  t2i: "text-to-image",
  edit: "image-editing",
  t2v: "text-to-video",
  i2v: "image-to-video",
};

const keyFile = join(homedir(), ".ecru-secrets/artificialanalysis.key");
const key =
  process.env.AA_API_KEY ?? (existsSync(keyFile) ? readFileSync(keyFile, "utf8").trim() : "");
if (!key) {
  console.error("No key: set AA_API_KEY or create ~/.ecru-secrets/artificialanalysis.key");
  process.exit(1);
}

const boards = {};
for (const [id, path] of Object.entries(BOARDS)) {
  const res = await fetch(`https://artificialanalysis.ai/api/v2/media/${path}/models/free`, {
    headers: { "x-api-key": key },
  });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  const { data } = await res.json();
  boards[id] = data
    .map((m) => ({
      slug: m.slug,
      name: m.name,
      creator: m.model_creator?.name ?? "",
      elo: m.elo,
      ci95: m.ci_95,
      // Stable ids for matching; readers that predate them ignore unknown fields.
      ...(m.id ? { id: m.id } : {}),
      ...(m.model_creator?.id ? { creatorId: m.model_creator.id } : {}),
    }))
    .sort((a, b) => b.elo - a.elo || a.slug.localeCompare(b.slug));
}
writeFileSync(
  out,
  `${JSON.stringify({ source: "https://artificialanalysis.ai", fetched_at: new Date().toISOString(), boards }, null, 2)}\n`,
);
console.log(
  `wrote ${out}: ${Object.entries(boards)
    .map(([b, l]) => `${b} ${l.length}`)
    .join(", ")}`,
);

// Which AA models does no catalog offer? `pnpm rankings:check` lists the other direction.
const aliases = readAliases();
const { boards: offers } = catalogQueries();
for (const [board, list] of Object.entries(boards)) {
  const hit = new Set(
    (offers[board] ?? []).map((q) => matchEntry(query(q), list, aliases)?.entry.slug),
  );
  const miss = list.filter((e) => !hit.has(e.slug));
  console.log(`\n${board}: ${list.length - miss.length}/${list.length} AA models offered`);
  for (const e of miss.slice(0, 30)) console.log(`  ${e.elo}  ${e.name} (${e.slug})`);
}
