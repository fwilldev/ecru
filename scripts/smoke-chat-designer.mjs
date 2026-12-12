// Screenshots of the chat as a designer in WebKit against the browser preview (mock LLM, sample
// images, real local rendering): a free design with its live draft, the result with "Edit design",
// a revision card, the Edit design dialog, font search, and the plan card at 960×600.
// Usage: `pnpm dev --port 5199` in one shell, then
// `node scripts/smoke-chat-designer.mjs http://localhost:5199 docs/phase-reports/chat-designer`.
/* global document */
import { webkit } from "playwright";

const [base = "http://localhost:5199", out = "."] = process.argv.slice(2);
const b = await webkit.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 });
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const check = (ok, what) => {
  console.log(`${ok ? "ok" : "FAIL"}: ${what}`);
  if (!ok) process.exitCode = 1;
};
const send = async (text) => {
  await p.locator("textarea").fill(text);
  await p.keyboard.press("Enter");
};

await p.goto(`${base}/#/chat`);
await p.locator("textarea").waitFor();
await send(
  "Mach mir einen Instagram-Post mit dem letzten Bild, Text 'Sommerfest im Studio' in Fraunces, Logo unten rechts",
);
const draft = p.locator(".msg-working-draft");
await draft.waitFor({ timeout: 15000 }).catch(() => undefined);
check(await draft.isVisible().catch(() => false), "the working row shows the draft it looked at");
await p
  .locator(".msg-working")
  .last()
  .screenshot({ path: `${out}/1-looking-at-the-draft.png` })
  .catch(() => undefined);

const card = p.locator(".plan-card").last();
await card.waitFor();
await p.waitForFunction(() =>
  [...document.querySelectorAll(".plan-card .design-preview img")].some((i) =>
    i.src.startsWith("data:image/"),
  ),
);
check(await card.locator(".plan-layer-id").first().isVisible(), "layers are listed with their ids");
await card.screenshot({ path: `${out}/2-design-card-live-preview.png` });

// A field change re-renders the draft before Run.
const before = await card.locator(".design-preview img").getAttribute("src");
await card.getByLabel("Text").first().fill("Sommerfest 2026");
await p.waitForTimeout(1500);
const after = await card.locator(".design-preview img").getAttribute("src");
check(before !== after, "the draft updates when a field changes");

await card.getByRole("button", { name: "Run" }).click();
await p.locator(".plan-card.is-done").last().waitFor({ timeout: 30000 });
await p.waitForTimeout(1200);
check(
  await p.getByRole("button", { name: "Edit design" }).last().isVisible(),
  "a design result offers Edit design",
);
await p
  .locator(".msg-assistant")
  .last()
  .screenshot({ path: `${out}/3-result-edit-design.png` });

await send("Headline größer und weiter oben");
const rev = p.locator(".plan-card").last();
await rev.locator(".plan-revision").waitFor({ timeout: 20000 });
await p.waitForTimeout(2500);
check(
  await rev.locator(".plan-revision .chat-thumb").isVisible(),
  "the revision card shows the previous version",
);
await rev.screenshot({ path: `${out}/4-revision-card.png` });

await p.getByRole("button", { name: "Edit design" }).first().click();
const dialog = p.getByRole("dialog");
await dialog.waitFor();
await p.waitForFunction(() =>
  [...document.querySelectorAll("[role=dialog] .design-preview img")].some((i) =>
    i.src.startsWith("data:image/"),
  ),
);
await dialog.getByLabel("Text").first().fill("Sommerfest im Studio · 12. Juli");
await p.waitForTimeout(1500);
await p.screenshot({ path: `${out}/5-edit-design-dialog.png` });
await dialog.getByRole("button", { name: "Save new version" }).click();
await p.getByText("Saved as a new version").waitFor({ timeout: 20000 });
check(true, "Edit design saves a new version");

await p.setViewportSize({ width: 960, height: 600 });
await p.waitForTimeout(800);
await rev.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/6-revision-960x600.png` });
await p.setViewportSize({ width: 1440, height: 960 });

await p.goto(`${base}/#/templates`);
await p.waitForTimeout(1500);
await p
  .getByRole("radio", { name: "Brand kits" })
  .click()
  .catch(() => p.getByText("Brand kits").first().click());
await p.waitForTimeout(600);
await p
  .getByRole("button", { name: "Fonts" })
  .click()
  .catch(() => p.getByText("Fonts", { exact: true }).click());
await p.waitForTimeout(600);
await p.getByLabel("Font name or description, e.g. handwritten, elegant serif").fill("handwritten");
await p.getByRole("button", { name: "Search" }).last().click();
await p.locator(".tpl-font-find li").first().waitFor();
check((await p.locator(".tpl-font-find li").count()) >= 3, "font search lists catalog fonts");
await p.locator(".tpl-font-find").screenshot({ path: `${out}/7-find-fonts.png` });

check(errors.length === 0, `no page errors ${errors.join(" | ")}`);
await b.close();
