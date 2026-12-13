#!/usr/bin/env node
// Refreshes config/models-dev.json: the text-model capabilities (vision, tools, reasoning, context)
// Ecru fills into provider model lists that leave them open. Source: models.dev (MIT, public, no
// key). The Rust core (src-tauri/src/models_dev.rs) bundles it and refreshes from models.dev daily.
// Usage: pnpm models:update [path/to/api.json]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const root = join(import.meta.dirname, "..");
const out = join(root, "config/models-dev.json");

const file = process.argv[2];
const api = file
  ? JSON.parse(readFileSync(file, "utf8"))
  : await fetch("https://models.dev/api.json").then((r) => {
      if (!r.ok) throw new Error(`models.dev: HTTP ${r.status}`);
      return r.json();
    });

// Written into the file as `provider_map`/`makers`: the core reads both from there.
// Ecru provider id → models.dev provider id, for the "same provider + id" lookup.
const PROVIDERS = {
  openrouter: "openrouter",
  nanogpt: "nano-gpt",
  anthropic: "anthropic",
  "claude-code": "anthropic",
  openai: "openai",
  chatgpt: "openai",
  gemini: "google",
  xai: "xai",
  deepseek: "deepseek",
  mistral: "mistral",
  groq: "groq",
  together: "togetherai",
  deepinfra: "deepinfra",
  huggingface: "huggingface",
  novita: "novita-ai",
  venice: "venice",
  vercel: "vercel",
  minimax: "minimax",
  lmstudio: "lmstudio",
  ai302: "302ai",
};
// Makers' own lists: the fallback by model id for providers and endpoints without a mapping.
const MAKERS = ["alibaba", "moonshotai", "zai", "cohere"];

/** The fields Ecru reads, in a fixed order; unknown ones are left out. Output is always text here. */
const pick = (m, id) => {
  const o = {};
  if (m.name && m.name !== id) o.name = m.name;
  if (m.family) o.family = m.family;
  for (const k of ["attachment", "reasoning", "tool_call"])
    if (typeof m[k] === "boolean") o[k] = m[k];
  if (m.modalities?.input?.length) o.modalities = { input: m.modalities.input };
  if (m.limit?.context) o.limit = { context: m.limit.context };
  return o;
};

// Dedup by model id: the first provider's entry owns the id; another provider whose entry differs
// gets "<id>@<models.dev provider>".
const models = {};
const providers = {};
const keyOf = (mdProvider, id, m) => {
  const v = JSON.stringify(pick(m, id));
  if (!models[id] || JSON.stringify(models[id]) === v) {
    models[id] ??= pick(m, id);
    return id;
  }
  const own = `${id}@${mdProvider}`;
  models[own] = pick(m, id);
  return own;
};
const textOut = (m) => (m.modalities?.output ?? ["text"]).includes("text");
for (const md of [...new Set([...Object.values(PROVIDERS), ...MAKERS])]) {
  for (const [id, m] of Object.entries(api[md]?.models ?? {})) {
    if (!textOut(m)) continue;
    const key = keyOf(md, id, m);
    (providers[md] ??= []).push(key);
  }
}
for (const list of Object.values(providers)) list.sort();

const sorted = Object.fromEntries(Object.entries(models).sort(([a], [b]) => a.localeCompare(b)));
// One model per line: small diffs, still readable.
const body = [
  "{",
  `"source": "https://models.dev",`,
  `"license": "MIT",`,
  `"fetched_at": ${JSON.stringify(new Date().toISOString())},`,
  // The core compares its cached copy's file time with this (seconds since 1970).
  `"fetched_unix": ${Math.floor(Date.now() / 1000)},`,
  `"provider_map": ${JSON.stringify(PROVIDERS)},`,
  `"makers": ${JSON.stringify(MAKERS)},`,
  `"providers": ${JSON.stringify(providers)},`,
  `"models": {`,
  Object.entries(sorted)
    .map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`)
    .join(",\n"),
  "}",
  "}",
].join("\n");
JSON.parse(body);
writeFileSync(out, `${body}\n`);
console.log(
  `wrote ${out}: ${Object.keys(sorted).length} models, ${Object.keys(providers).length} providers, ${(body.length / 1024).toFixed(0)} KB`,
);
