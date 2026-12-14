/* global document */
// Screenshots of Settings › Data (export options with sizes, import preview with renames, summary,
// backups) in WebKit against the browser preview (src/features/settings/data-mock.ts; not the app).
// Usage: `pnpm dev --port 5391` in one shell, then
// `node scripts/smoke-data-transfer.mjs http://localhost:5391 <dir>`.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webkit } from "playwright";

const [base = "http://localhost:5391", out = "."] = process.argv.slice(2);
const b = await webkit.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 2 });
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const check = (ok, what) => {
  console.log(`${ok ? "ok" : "FAIL"}: ${what}`);
  if (!ok) process.exitCode = 1;
};
const top = () => p.evaluate(() => document.querySelector(".page-body")?.scrollTo(0, 0));

await p.goto(`${base}/#/settings/data`);
await p.getByText("Export everything").waitFor({ timeout: 15000 });
await p.getByText(/About 2\.\d+ GB/).waitFor({ timeout: 5000 });
await p.waitForTimeout(2500); // the splash fades out
await p.screenshot({ path: `${out}/1-export.png` });
check(await p.getByText("38 files, 1.84 GB").isVisible(), "video size is shown");
check(await p.getByText("API keys are not included").isVisible(), "keys note");

await p.getByRole("button", { name: "Export…" }).click();
await p.getByText(/Exported \(/).waitFor({ timeout: 5000 });
check(await p.getByRole("button", { name: /Show in/ }).isVisible(), "reveal after export");

const dir = mkdtempSync(join(tmpdir(), "ecru-smoke-"));
const file = join(dir, "ecru-export-2026-12-14.ecru");
writeFileSync(file, "mock");
await p.locator('input[type="file"]').setInputFiles(file);
await p.getByText("Exported on Studio-MacBook").waitFor({ timeout: 5000 });
await p.getByText("Character Mara → Mara (2)").scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/2-import-preview.png`, fullPage: false });
check(await p.getByRole("cell", { name: "371" }).isVisible(), "preview counts");
check(
  !(await p.getByRole("rowheader", { name: "Settings" }).isVisible()),
  "settings hidden while off",
);
await p.getByRole("switch", { name: "Also import settings" }).click();
check(
  await p.getByRole("rowheader", { name: "Settings" }).isVisible(),
  "settings row with switch on",
);

await p.getByRole("button", { name: "Import", exact: true }).click();
await p.getByText("Import finished").waitFor({ timeout: 5000 });
await p.getByText("Import finished").scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/3-import-summary.png` });

await p.getByText("Before the import on").first().scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/4-backups.png` });
await p.getByRole("button", { name: "Restore" }).first().click();
await p.getByText("Restore this backup?").waitFor({ timeout: 5000 });
await p.screenshot({ path: `${out}/5-restore-confirm.png` });
check(
  await p.getByRole("button", { name: "Restore and restart" }).isVisible(),
  "restore asks first",
);
await top();

check(errors.length === 0, `no page errors ${errors.join(" | ")}`);
await b.close();
