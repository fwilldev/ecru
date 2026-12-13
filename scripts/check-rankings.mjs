#!/usr/bin/env node
// Offline maintainer report: catalog models without an Elo per board, each with the closest AA
// names as candidates for config/rankings/aliases.yaml. Reads the app's catalog cache, else the
// test fixture. `--fixture` forces the fixture; `--write-fixture` refreshes it from the cache.
// Usage: pnpm rankings:check [--fixture | --write-fixture]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { candidates, matchEntry, normName } from "../src/catalog/rank-match.ts";
import { FIXTURE, catalogQueries, query, readAliases, root } from "./lib/rankings.mjs";

const args = process.argv.slice(2);
const { boards } = JSON.parse(
  readFileSync(join(root, "config/rankings/artificialanalysis.json"), "utf8"),
);
const aliases = readAliases();
const { from, boards: offers } = catalogQueries({ fixture: args.includes("--fixture") });
console.log(`catalog: ${from}`);

const trimmed = {};
for (const [board, list] of Object.entries(boards)) {
  const queries = offers[board] ?? [];
  const keys = new Map();
  const misses = [];
  for (const q of queries) {
    const hit = matchEntry(query(q), list, aliases);
    const key = normName(q[0]);
    keys.set(key, keys.get(key) || !!hit);
    const near = hit ? [] : candidates(q[0], list);
    if (!hit && near.length) misses.push([q, near]);
    // The fixture keeps what matching can confuse; LoRA endpoints only repeat their base model.
    if ((hit || near.length) && !/lora/i.test(q.join(" "))) (trimmed[board] ??= []).push(q);
  }
  const hits = [...keys.values()].filter(Boolean).length;
  console.log(
    `\n${board}: ${hits}/${keys.size} catalog names have an Elo; unmatched with candidates:`,
  );
  for (const [[name, id, maker], near] of misses)
    console.log(
      `  ${name}  (${id}${maker ? `, ${maker}` : ""})\n      ? ${near.map((e) => `${e.name} [${e.creator}] ${e.slug}`).join("  |  ")}`,
    );
}

if (args.includes("--write-fixture")) {
  for (const b of Object.keys(trimmed)) trimmed[b].sort((a, b) => a.join().localeCompare(b.join()));
  writeFileSync(FIXTURE, `${JSON.stringify(trimmed, null, 1)}\n`);
  console.log(`\nwrote ${FIXTURE}; run \`pnpm exec prettier --write\` on it`);
}
