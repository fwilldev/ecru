#!/usr/bin/env node
// Dev only: suggests content-filter levels for media models from SpicyAPI's open "Spicy Lab NSFW
// Filter Tracker" dataset (CC BY 4.0) as orientation, applies Ecru's own overrides and, with
// --write, adds the levels to src/data/model-notes.json. The app never loads the tracker.
// freedomScore ≥ 80 → open, 30–79 → mixed, < 30 → strict. A level already in the notes stays
// unless an override says otherwise. LLM scores are printed only (the tracker tests them through
// SpicyAPI, which can differ from other providers); text levels are set by hand.
// Usage: node scripts/content-levels.mjs [tracker.json] [--write]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { normModelName } from "../src/components/model-name.ts";
import { catalogQueries, root } from "./lib/rankings.mjs";

const URL = "https://spicyapi.app/data/nsfw-filter-summary.json";
const NOTES = join(root, "src/data/model-notes.json");
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const tracker = file
  ? JSON.parse(readFileSync(file, "utf8"))
  : await fetch(URL).then((r) => {
      if (!r.ok) throw new Error(`tracker: HTTP ${r.status}`);
      return r.json();
    });

/** Ecru's decisions (Fabian, 2026-12-15); they win over the tracker. */
const OVERRIDES = [
  [/^seedream 5 5$/, "open"],
  [/^gpt image 2 6 sunburst$/, "strict"],
  // The Nano Banana family filters strictly, whatever a single test run says.
  [/^nano banana\b/, "strict"],
];

/** Background removal, depth, upscaling: they pass any image through, a level says nothing. */
const tool = (m) =>
  m.tasks?.length > 0 &&
  m.tasks.every((t) => ["image-edit", "upscale", "layer-decomposition"].includes(t));
const level = (score) => (score >= 80 ? "open" : score >= 30 ? "mixed" : "strict");
const override = (key) => OVERRIDES.find(([re]) => re.test(key))?.[1];

// Our media model names: every provider snapshot plus the app's catalog cache when there is one.
const ours = new Map();
for (const snapshots of [true, false])
  for (const list of Object.values(catalogQueries({ snapshots }).boards))
    for (const [name] of list) ours.set(normModelName(name), ours.get(normModelName(name)) ?? name);
// Overrides for models the tracker does not list (Nano Banana 3).
for (const [key, name] of ours)
  if (override(key) && !tracker.models.some((m) => normModelName(m.name) === key))
    tracker.models.push({ name, board: "image", freedomScore: NaN });

const notes = JSON.parse(readFileSync(NOTES, "utf8"));
const byKey = new Map(
  notes.notes.filter((n) => n.kind === "media").map((n) => [normModelName(n.name), n]),
);
const rows = [];
for (const m of tracker.models) {
  const key = normModelName(m.name);
  const suggested = Number.isNaN(m.freedomScore) ? undefined : level(m.freedomScore);
  if (m.board === "llm") {
    rows.push(["llm", m.freedomScore, m.name, suggested, "(not written)"]);
    continue;
  }
  if (!ours.has(key) || tool(m)) continue;
  const note = byKey.get(key);
  const want = override(key) ?? note?.content ?? suggested;
  rows.push([
    m.board,
    m.freedomScore,
    m.name,
    suggested,
    want + (override(key) ? " (override)" : ""),
  ]);
  if (!args.includes("--write") || !want) continue;
  if (note) note.content = want;
  else {
    const added = { kind: "media", name: ours.get(key), content: want };
    notes.notes.push(added);
    byKey.set(key, added);
  }
}

for (const r of rows.sort((a, b) => a[0].localeCompare(b[0]) || (b[1] || 0) - (a[1] || 0)))
  console.log(r.map((c) => (Number.isNaN(c) ? "–" : c)).join("\t"));
const count = (l) => notes.notes.filter((n) => n.content === l).length;
if (args.includes("--write")) {
  notes.updated = new Date().toISOString().slice(0, 10);
  writeFileSync(NOTES, `${JSON.stringify(notes, null, 2)}\n`);
  console.log(
    `\nwrote ${NOTES}: open ${count("open")}, mixed ${count("mixed")}, strict ${count("strict")}; run prettier on it`,
  );
}
