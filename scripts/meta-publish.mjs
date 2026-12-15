#!/usr/bin/env node
// Signs src/data/model-notes.json for the public ecru-meta repo (docs/model-notes.md › Updating
// without an app release). Validates like the app (src-tauri/src/model_notes.rs), refuses a version
// that is not higher than the published one, signs with the updater key and writes model-notes.json,
// model-notes.json.sig and README.md into --out. No git: it prints the commands to publish.
//
//   pnpm meta:publish [--out <dir>]   (default ../ecru-meta, a local clone)
//
// Key: TAURI_SIGNING_PRIVATE_KEY(_PATH) and _PASSWORD from the env, else ~/.ecru-secrets/updater.env.
// ECRU_META_URL and ECRU_META_PUBKEY override the published URL and the public key (tests only).
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadEnv, root, secrets } from "./lib/release-common.mjs";
import { verifyUpdaterSignature } from "./lib/updater-sig.mjs";

const { values: opts } = parseArgs({ options: { out: { type: "string" } } });
const out = resolve(opts.out ?? join(root, "../ecru-meta"));
const say = (m) => console.log(`\x1b[1mmeta:publish:\x1b[0m ${m}`);
const die = (m) => {
  console.error(`\x1b[1;31mmeta:publish: ${m}\x1b[0m`);
  process.exit(1);
};

/** Same rules as `parse` in model_notes.rs; returns the first problem or null. */
function problem(text) {
  if (Buffer.byteLength(text) > 1024 * 1024) return "larger than 1 MB";
  let f;
  try {
    f = JSON.parse(text);
  } catch (e) {
    return `not JSON: ${e.message}`;
  }
  const only = (o, keys, where) =>
    Object.keys(o).find((k) => !keys.includes(k)) && `unknown field in ${where}`;
  const name = (s) => typeof s === "string" && s.trim() !== "" && [...s].length <= 120;
  const kind = (k) => k === "media" || k === "text";
  const content = (c) => ["strict", "mixed", "open"].includes(c);
  if (f.schema !== 1) return "schema must be 1";
  if (!Number.isInteger(f.version) || f.version < 0) return "version must be a whole number";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.updated ?? "")) return "updated must be YYYY-MM-DD";
  const top = only(f, ["schema", "version", "updated", "families", "notes"], "the file");
  if (top) return top;
  if (!Array.isArray(f.notes) || f.notes.length > 5000) return "notes must be a list of ≤ 5000";
  for (const fam of f.families ?? []) {
    const bad = only(fam, ["kind", "prefix", "content"], "a family");
    if (bad) return bad;
    if (!kind(fam.kind) || !content(fam.content)) return `bad family ${fam.prefix}`;
    if (!/^[a-z0-9]+( [a-z0-9]+)*$/.test(fam.prefix ?? "") || fam.prefix.length > 120)
      return `bad family prefix ${JSON.stringify(fam.prefix)}`;
  }
  for (const n of f.notes) {
    const bad = only(n, ["kind", "name", "maker", "recommended", "text", "content"], n.name);
    if (bad) return bad;
    if (!kind(n.kind) || !name(n.name)) return `bad kind or name in ${JSON.stringify(n.name)}`;
    if (n.maker !== undefined && !name(n.maker)) return `bad maker in ${n.name}`;
    if (n.recommended !== undefined && typeof n.recommended !== "boolean")
      return `recommended of ${n.name} must be true or false`;
    if (n.content !== undefined && !content(n.content)) return `bad content in ${n.name}`;
    if (n.text !== undefined && (typeof n.text !== "string" || [...n.text].length > 400))
      return `text of ${n.name} must be ≤ 400 characters`;
  }
  return null;
}

const src = join(root, "src/data/model-notes.json");
const text = readFileSync(src, "utf8");
const bad = problem(text);
if (bad) die(`src/data/model-notes.json: ${bad}`);
const { version } = JSON.parse(text);

const meta = JSON.parse(readFileSync(join(root, "config/meta.json"), "utf8"));
const url = process.env.ECRU_META_URL ?? meta.notes;
try {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (res.status === 404) say("nothing published yet");
  else if (!res.ok) throw new Error(`HTTP ${res.status}`);
  else {
    const published = (await res.json()).version;
    if (!(version > published))
      die(`version ${version} is not higher than the published ${published}; bump it first`);
    say(`published: ${published}, new: ${version}`);
  }
} catch (e) {
  console.warn(`\x1b[1;33mmeta:publish: could not read ${url} (${e.message}); continuing\x1b[0m`);
}

const keyEnv = {};
if (!process.env.TAURI_SIGNING_PRIVATE_KEY && !process.env.TAURI_SIGNING_PRIVATE_KEY_PATH) {
  const f = loadEnv("updater.env", true, "docs/model-notes.md");
  keyEnv.TAURI_SIGNING_PRIVATE_KEY_PATH =
    f.TAURI_SIGNING_PRIVATE_KEY_PATH ?? join(secrets, "updater.key");
  keyEnv.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = f.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "";
}
keyEnv.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "";

mkdirSync(out, { recursive: true });
const file = join(out, "model-notes.json");
copyFileSync(src, file);
execFileSync("pnpm", ["-s", "tauri", "signer", "sign", file], {
  cwd: root,
  stdio: ["ignore", "ignore", "inherit"],
  env: { ...process.env, ...keyEnv },
});
const conf = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
try {
  verifyUpdaterSignature({
    pubkey: process.env.ECRU_META_PUBKEY ?? conf.plugins.updater.pubkey,
    signature: readFileSync(`${file}.sig`, "utf8"),
    data: readFileSync(file),
  });
} catch (e) {
  die(`signature check failed (${e.message}); is the key the updater key?`);
}

writeFileSync(
  join(out, "README.md"),
  `# ecru-meta

Model data for Ecru, the desktop AI media studio: editorial picks, short model notes and
content-filter levels. Ecru loads \`model-notes.json\` on start and at most once a day, checks its
minisign signature (\`model-notes.json.sig\`, Ecru's updater key) and uses it when its \`version\` is
newer than the data it has. Edits happen in the Ecru repo and are published here with
\`pnpm meta:publish\`; do not edit these files by hand, the signature would no longer match.

All information is without guarantee. Content-filter levels are Ecru's own assessment and only
orientation.

Licence: the data is [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Initial levels for
image and video models were informed by the Spicy Lab NSFW Filter Tracker (SpicyAPI, CC BY 4.0).
`,
);

say(`version ${version} signed into ${out}`);
console.log(`
Next:
  cd ${out}
  git add model-notes.json model-notes.json.sig README.md
  git commit -m "Model notes ${version}"
  git push`);
