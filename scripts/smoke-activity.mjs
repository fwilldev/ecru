// Activity log smoke in WebKit against the browser preview (src/data/activity-mock.ts; nothing paid,
// no core): topbar popover, Activity page with a preflight failure, a multi-job partial failure, a
// running training, technical details, the narrow layout and Settings › Data; screenshots.
// Usage: `pnpm exec vite --port 5643`, then
// `node scripts/smoke-activity.mjs http://localhost:5643 docs/report-activity`.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { webkit } from "playwright";

const [base = "http://localhost:5643", out = "."] = process.argv.slice(2);
const b = await webkit.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 });
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const check = (ok, what) => {
  console.log(`${ok ? "ok" : "FAIL"}: ${what}`);
  if (!ok) process.exitCode = 1;
};
const shots = [];
const shot = async (name) => {
  const path = `${out}/${name}.png`;
  await p.screenshot({ path });
  shots.push(path);
};
const item = (text) => p.locator(".act-item", { hasText: text }).first();
const titled = (text) =>
  p
    .locator(".act-item")
    .filter({ has: p.locator(".act-title", { hasText: text }) })
    .first();

/* 1. Popover: running first, then failed, then done; Generate adds an entry at once */
await p.goto(`${base}/#/studio`);
const button = p.getByRole("button", { name: "Activity", exact: true });
await button.waitFor({ timeout: 20000 });
await p.waitForTimeout(2500); // the splash fades out
check(await p.locator(".act-dot").isVisible(), "error dot for unseen failures");
await button.click();
const pop = p.locator(".jobs-pop");
await pop.waitFor();
await p.waitForTimeout(600); // the popover's open animation
const states = await pop
  .locator(".act-row")
  .evaluateAll((rows) => rows.map((r) => r.dataset.state));
const rank = { preparing: 0, queued: 0, running: 0, failed: 1, done: 2, cancelled: 2 };
check(
  states.every((s, i) => i === 0 || rank[states[i - 1]] <= rank[s]),
  `popover order active → failed → done (${states.join(",")})`,
);
check(states.filter((s) => s === "done" || s === "cancelled").length <= 5, "at most 5 done rows");
check(await pop.getByText("Character work").first().isVisible(), "project chip on another project");
check(await pop.getByText(/Uploading LoRA Mira v3/).isVisible(), "translated step line");
check(!(await p.locator(".act-dot").isVisible()), "opening the popover clears the dot");
await shot("1-popover");
await p.keyboard.press("Escape");

await p.keyboard.press("Meta+Enter");
await p.waitForTimeout(300);
await button.click();
await p.waitForTimeout(600);
check(
  (await pop.locator(".act-row").count()) > states.length,
  "Generate shows a new entry at once",
);
await shot("2-popover-after-generate");

/* 2. Activity page from the popover footer; a preflight failure */
await pop.getByRole("button", { name: "Show all activity" }).click();
await p.locator(".act-page").waitFor();
check((await p.locator(".act-day-head").count()) >= 3, "list grouped by day");
await item("flux-2-pro/edit").click();
await p.locator(".act-detail-title").waitFor();
check(await p.getByText("Failed at: Checking the input").isVisible(), "failing step named");
check((await p.locator(".act-step.is-failed").count()) === 1, "failing step highlighted");
check(await p.getByRole("button", { name: "Copy diagnostics" }).isVisible(), "Copy diagnostics");
check(await p.getByRole("button", { name: "Open in Composer" }).isVisible(), "Open in Composer");
await shot("3-page-preflight-failure");

/* 3. Multi-job run, 1 of 3 failed */
await item("1 of 3 failed").click();
await p.waitForTimeout(300);
check((await p.locator(".act-step-group").count()) === 4, "preparation + 3 job groups");
check(
  (await p.locator(".act-step-group-head").allInnerTexts()).some((x) => /job 2/i.test(x)),
  "per-job grouping",
);
check((await p.locator(".act-thumbs .act-thumb").count()) >= 2, "outputs as thumbnails");
await shot("4-page-multi-job");

/* 4. Running training with the pod phase */
await titled("Mira v3").click();
await p.waitForTimeout(300);
check(
  await p.locator(".act-step").getByText("GPU pod · Starting the pod").isVisible(),
  "pod phase step",
);
check(await p.getByRole("button", { name: "Open the LoRA page" }).isVisible(), "LoRA link");
check(await p.getByRole("button", { name: "Cancel" }).first().isVisible(), "Cancel while running");
await shot("5-page-training");

/* 5. Long provider error, technical details with the trace */
await p.getByRole("combobox", { name: "State" }).click();
await p.getByRole("option", { name: "Failed" }).click();
await p.waitForTimeout(300);
const failedOnly = await p.locator(".act-item").evaluateAll((l) => l.map((x) => x.dataset.state));
check(failedOnly.length > 0 && failedOnly.every((s) => s === "failed"), "state filter");
await item("permitted").click();
await p.getByText("Technical details").click();
await p.locator(".act-json pre").first().waitFor();
const tech = await p.locator(".act-detail").innerText();
check(/Provider trace/i.test(tech), "trace shown");
check(!/should-never-show/.test(tech), "secrets redacted");
await p.locator(".act-json").last().scrollIntoViewIfNeeded();
await shot("6-technical-details");

/* 6. Load more */
await p.getByRole("combobox", { name: "State" }).click();
await p.getByRole("option", { name: "All" }).click();
await p.waitForTimeout(300);
const before = await p.locator(".act-item").count();
await p.getByRole("button", { name: "Load more" }).click();
await p.waitForTimeout(400);
check((await p.locator(".act-item").count()) > before, "Load more adds older entries");

/* 7. Narrow window: list and detail stacked with a back button */
await p.setViewportSize({ width: 1000, height: 900 });
await p.waitForTimeout(300);
check(!(await p.locator(".act-side").isVisible()), "narrow: detail alone");
await p.getByRole("button", { name: "Back to the list" }).click();
check(await p.locator(".act-side").isVisible(), "narrow: back shows the list");
await titled("Mira v3").click();
await p.waitForTimeout(300);
await shot("7-narrow-detail");
await p.setViewportSize({ width: 1440, height: 960 });

/* 8. Settings › Data › Activity history */
await p.goto(`${base}/#/settings/data#data.activity`);
await p.getByText("Keep activity history").waitFor({ timeout: 15000 });
await p.waitForTimeout(1800);
check(await p.getByRole("combobox", { name: "Keep activity history" }).isVisible(), "retention");
check((await p.getByRole("button", { name: "Clear history" }).count()) === 1, "Clear history");
await shot("8-settings");
await p.getByRole("button", { name: "Clear history" }).click();
check(await p.getByRole("dialog", { name: "Clear the activity history?" }).isVisible(), "confirm");
await p.keyboard.press("Escape");

const hashes = shots.map((f) => createHash("md5").update(readFileSync(f)).digest("hex"));
check(new Set(hashes).size === hashes.length, "every screenshot differs (md5)");
check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
await b.close();
