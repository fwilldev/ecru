// P0 compositor spike in Playwright WebKit: blend-mode check against the TS reference, then frame
// time and memory for several document sizes. Memory = summed RSS of Playwright's WebKit processes
// (macOS `ps`), sampled after each scenario. Usage: `pnpm exec vite --port 5643`, then
// `node scripts/spike-compositor.mjs http://localhost:5643 docs/report-editor-pro/p0`.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { webkit } from "playwright";

const [base = "http://localhost:5643", out = "docs/report-editor-pro/p0"] = process.argv.slice(2);
mkdirSync(out, { recursive: true });

const rssMB = () =>
  execFileSync("ps", ["-axo", "rss=,command="], { encoding: "utf8" })
    .split("\n")
    .filter((l) => /ms-playwright\/webkit/i.test(l))
    .reduce((sum, l) => sum + Number(l.trim().split(/\s+/)[0] || 0), 0) / 1024;

const scenarios = [
  { size: 4096, layers: 12, adjustments: 2, composite: "full", view: 1600, frames: 20 },
  { size: 4096, layers: 12, adjustments: 2, composite: "view", view: 1600, frames: 20 },
  { size: 4096, layers: 24, adjustments: 4, composite: "view", view: 1600, frames: 20 },
  { size: 8192, layers: 4, adjustments: 1, composite: "view", view: 1600, frames: 10 },
  { size: 8192, layers: 12, adjustments: 2, composite: "view", view: 1600, frames: 10 },
];

const b = await webkit.launch();
const results = { userAgent: "", blendMaxError: {}, scenarios: [] };
const idle = rssMB();
for (const [i, s] of scenarios.entries()) {
  // A fresh page per scenario, so one scenario's textures do not count for the next.
  const p = await b.newPage({ viewport: { width: 1700, height: 1700 } });
  await p.goto(`${base}/src/features/editor/compositor/spike.html`);
  await p.waitForFunction(() => globalThis.ecruSpike);
  if (i === 0) {
    results.userAgent = await p.evaluate(() => navigator.userAgent);
    results.blendMaxError = await p.evaluate(() => globalThis.ecruSpike.checkBlend());
  }
  const before = rssMB();
  const r = await p.evaluate((o) => globalThis.ecruSpike.runSpike(o), s);
  const after = rssMB();
  r.processRssMB = { idle: Math.round(idle), before: Math.round(before), after: Math.round(after) };
  results.scenarios.push(r);
  const tag = `${s.size}-${s.layers}l-${s.composite}`;
  if (r.ok && i === 0)
    await p.screenshot({ path: `${out}/compositor-${tag}.jpg`, type: "jpeg", quality: 60 });
  console.log(
    `${tag}: ${r.ok ? "ok" : `FAIL ${r.error}`} median ${r.frameMs.median.toFixed(1)} ms p95 ${r.frameMs.p95.toFixed(1)} ms, ` +
      `alloc ${r.allocMs.toFixed(0)} ms, upload ${r.uploadMs.toFixed(0)} ms, est ${r.estimatedMB.total.toFixed(0)} MB, ` +
      `RSS ${Math.round(before)} → ${Math.round(after)} MB`,
  );
  await p.close();
}
await b.close();
console.log("blend max error", results.blendMaxError);
writeFileSync(`${out}/compositor-spike.json`, JSON.stringify(results, null, 2) + "\n");
