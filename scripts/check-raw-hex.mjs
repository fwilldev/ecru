#!/usr/bin/env node
// Fails when a hex color appears in src/ outside the token file. Components use tokens only.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import process from "node:process";

const root = join(import.meta.dirname, "..");
const allowed = new Set(["src/styles/tokens.css"]);
const hex = /#[0-9a-fA-F]{3,8}\b/g;
const exts = /\.(css|ts|tsx)$/;

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (exts.test(e.name)) yield p;
  }
}

const hits = [];
for (const file of walk(join(root, "src"))) {
  const rel = relative(root, file).split("\\").join("/");
  if (allowed.has(rel)) continue;
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, i) => {
      // Hash routes like "#/studio" never match because "/" is not a hex digit.
      for (const m of line.matchAll(hex)) hits.push(`${rel}:${i + 1}  ${m[0]}`);
    });
}

if (hits.length) {
  console.error(`Raw hex colors outside src/styles/tokens.css:\n${hits.join("\n")}`);
  process.exit(1);
}
