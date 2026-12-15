#!/usr/bin/env node
// Refreshes config/rankings/arena.json from Arena's public Hugging Face dataset
// lmarena-ai/leaderboard-dataset (CC BY 4.0; never scrape arena.ai) and lists the Arena models no
// cached catalog offers. No key needed. The core builds the same file at runtime (src-tauri/src/intel.rs).
// Usage: pnpm rankings:update
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { matchEntry } from "../src/catalog/rank-match.ts";
import { catalogQueries, query, readAliases, root } from "./lib/rankings.mjs";

const out = join(root, "config/rankings/arena.json");
const DATASET = "lmarena-ai/leaderboard-dataset";
const BOARDS = {
  t2i: "text_to_image",
  edit: "image_edit",
  t2v: "text_to_video",
  i2v: "image_to_video",
  v2v: "video_edit",
};

/** "GPT-Image-2.6 Sunburst (Medium)" → "gpt-image-2-6-sunburst-medium"; the key of aliases.yaml. */
const slug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

async function rows(config) {
  const all = [];
  for (let offset = 0; ; offset += 100) {
    const url = new URL("https://datasets-server.huggingface.co/filter");
    url.search = new URLSearchParams({
      dataset: DATASET,
      config,
      split: "latest",
      where: `"category"='overall'`,
      offset: String(offset),
      length: "100",
    }).toString();
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${config}: HTTP ${res.status}`);
    const page = await res.json();
    all.push(...page.rows.map((r) => r.row));
    if (!page.rows.length || all.length >= page.num_rows_total) return all;
  }
}

const boards = {};
const published = {};
for (const [id, config] of Object.entries(BOARDS)) {
  const list = await rows(config);
  published[id] = list[0]?.leaderboard_publish_date ?? "";
  boards[id] = list
    .map((r) => ({
      slug: slug(r.model_name),
      name: r.model_name,
      creator: r.organization,
      elo: Math.round(r.rating),
      ci95: Math.round((r.rating_upper - r.rating_lower) / 2),
      votes: r.vote_count,
    }))
    .sort((a, b) => b.elo - a.elo || a.slug.localeCompare(b.slug));
}
writeFileSync(
  out,
  `${JSON.stringify(
    {
      source: `https://huggingface.co/datasets/${DATASET}`,
      license: "CC BY 4.0",
      fetched_at: new Date().toISOString(),
      published,
      boards,
    },
    null,
    2,
  )}\n`,
);
console.log(
  `wrote ${out}: ${Object.entries(boards)
    .map(([b, l]) => `${b} ${l.length}`)
    .join(", ")}`,
);

// Which Arena models does no catalog offer? `pnpm rankings:check` lists the other direction.
const aliases = readAliases();
const { boards: offers } = catalogQueries();
for (const [board, list] of Object.entries(boards)) {
  const hit = new Set(
    (offers[board] ?? []).map((q) => matchEntry(query(q), list, aliases)?.entry.slug),
  );
  const miss = list.filter((e) => !hit.has(e.slug));
  console.log(`\n${board}: ${list.length - miss.length}/${list.length} Arena models offered`);
  for (const e of miss.slice(0, 30)) console.log(`  ${e.elo}  ${e.name} (${e.creator})`);
}
