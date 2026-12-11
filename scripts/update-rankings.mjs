#!/usr/bin/env node
// Refreshes config/rankings/artificialanalysis.json from the Artificial Analysis free API and lists
// the AA models no cached catalog offers. Key: AA_API_KEY or ~/.ecru-secrets/artificialanalysis.key.
// Usage: pnpm rankings:update
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { matchEntry } from "../src/catalog/rank-match.ts";

const root = join(import.meta.dirname, "..");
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

// Which AA models does no cached catalog offer? Needs the app's catalog cache (read-only).
const dir = join(homedir(), "Library/Application Support/de.wss.ecru/catalog");
if (!existsSync(dir)) process.exit(0);
const aliasFile = join(root, "config/rankings/aliases.yaml");
const aliases = {};
let slug = "";
for (const line of existsSync(aliasFile) ? readFileSync(aliasFile, "utf8").split("\n") : []) {
  const s = /^([\w.-]+):\s*$/.exec(line);
  const p = /^\s+-\s+(.+?)\s*$/.exec(line);
  if (s) slug = s[1];
  else if (p && slug) (aliases[slug] ??= []).push(p[1].replace(/^["']|["']$/g, ""));
}
const entries = readdirSync(dir)
  .filter((f) => f.endsWith(".json"))
  .flatMap((f) => JSON.parse(readFileSync(join(dir, f), "utf8")).entries ?? []);
// The cache holds each provider's own task names.
const RAW = {
  t2i: ["t2i", "text-to-image"],
  edit: ["edit", "image-edit", "image-to-image"],
  t2v: ["t2v", "text-to-video"],
  i2v: ["i2v", "image-to-video"],
};
for (const [board, list] of Object.entries(boards)) {
  const names = entries
    .filter((e) => (e.tasks ?? []).some((t) => RAW[board].includes(t)))
    .map((e) => e.name);
  const hit = new Set(names.map((n) => matchEntry(n, list, aliases)?.slug));
  const miss = list.filter((e) => !hit.has(e.slug));
  console.log(`\n${board}: ${list.length - miss.length}/${list.length} AA models offered`);
  for (const e of miss.slice(0, 30)) console.log(`  ${e.elo}  ${e.name} (${e.slug})`);
}
