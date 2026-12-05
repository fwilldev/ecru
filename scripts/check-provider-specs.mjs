#!/usr/bin/env node
// Validates every providers/<key>/router.toml with the pinned router's offline `spec check`
// and replays its fixtures (no network). Needs the sidecar from scripts/fetch-router.
// Usage: node scripts/check-provider-specs.mjs   (ROUTER_BIN overrides the binary path)
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

const root = join(import.meta.dirname, "..");
const triples = {
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "win32-x64": "x86_64-pc-windows-msvc",
};
const exe = process.platform === "win32" ? ".exe" : "";
const bin =
  process.env.ROUTER_BIN ??
  join(
    root,
    "src-tauri",
    "binaries",
    `ai-media-router-${triples[`${process.platform}-${process.arch}`]}${exe}`,
  );
if (!existsSync(bin)) {
  console.error(`check-provider-specs: router not found at ${bin}; run pnpm fetch-router`);
  process.exit(1);
}

const failures = [];
const providers = join(root, "providers");
for (const key of readdirSync(providers).sort()) {
  const spec = join(providers, key, "router.toml");
  if (!existsSync(spec)) continue;
  const home = mkdtempSync(join(tmpdir(), "ecru-spec-"));
  try {
    const fixtures = join(home, "providers", "fixtures", key);
    mkdirSync(fixtures, { recursive: true });
    const own = join(providers, key, "fixtures");
    // Only top-level *.json files are router fixtures; raw/ holds catalog samples.
    for (const f of existsSync(own) ? readdirSync(own) : []) {
      if (f.endsWith(".json")) cpSync(join(own, f), join(fixtures, f));
    }
    // A key in the environment is never needed: check_spec sends nothing.
    const env = { ...process.env, AI_MEDIA_ROUTER_HOME: home };
    const out = execFileSync(bin, ["spec", "check", key, "--file", spec], {
      env,
      encoding: "utf8",
    });
    const result = JSON.parse(out);
    const problems = [];
    if (!result.valid) problems.push(`invalid: ${result.error}`);
    if (!result.fixtures?.length) problems.push("no fixtures replayed");
    for (const f of result.fixtures ?? []) {
      if (!f.ok) problems.push(`fixture ${f.name}: ${f.error}`);
    }
    if (problems.length) failures.push(`${key}:\n  ${problems.join("\n  ")}`);
    else console.log(`check-provider-specs: ${key} ok (${result.fixtures.length} fixtures)`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

if (failures.length) {
  console.error(`check-provider-specs: failed\n${failures.join("\n")}`);
  process.exit(1);
}
