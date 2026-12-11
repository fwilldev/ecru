// Screenshots of the Templates tab and a template plan in the chat, in WebKit against the browser
// preview (templates mock, mock LLM, sample images). Usage: `pnpm dev --port 5199` in one shell, then
// `node scripts/smoke-templates.mjs http://localhost:5199 <screenshot dir>`.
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
const previews = () =>
  p.evaluate(
    () =>
      [...document.querySelectorAll("main img")].filter((i) => i.src.startsWith("data:image/"))
        .length,
  );

await p.goto(`${base}/#/templates`);
await p.waitForTimeout(4000);
await p.screenshot({ path: `${out}/1-templates.png` });
check((await previews()) >= 3, "cards show rendered previews");

await p
  .getByRole("button", { name: "Use Instagram post 4:5" })
  .click()
  .catch(async () => {
    await p.getByRole("button", { name: "Use" }).first().click();
  });
await p.waitForTimeout(800);
await p.getByRole("button", { name: "From library" }).first().click();
await p.locator(".ref-picker button").first().click();
await p.locator(".dialog-foot button").click();
await p.waitForTimeout(500);
const headline = p.getByLabel("Headline").first();
if (await headline.isVisible().catch(() => false)) await headline.fill("Sommerfest im Studio");
await p.waitForTimeout(7000);
await p.screenshot({ path: `${out}/2-use-template.png` });
check((await previews()) >= 1, "use form shows a live preview");

await p.goto(`${base}/#/studio`);
await p.goto(`${base}/#/templates`);
await p.waitForTimeout(1500);
await p.getByRole("button", { name: "Edit" }).first().click();
await p.waitForTimeout(3500);
await p.screenshot({ path: `${out}/3-template-editor.png` });

await p.goto(`${base}/#/studio`);
await p.goto(`${base}/#/templates`);
await p.waitForTimeout(1000);
await p
  .getByRole("radio", { name: "Brand kits" })
  .click()
  .catch(() => p.getByText("Brand kits").first().click());
await p.waitForTimeout(800);
await p.getByText("Ecru Studio").first().click();
await p.waitForTimeout(1500);
await p.screenshot({ path: `${out}/4-brand-kit.png` });

await p.goto(`${base}/#/chat`);
await p.locator("textarea").waitFor();
await p
  .locator("textarea")
  .fill(
    "Instagram post für Ecru Studio mit dem letzten Bild, Logo unten rechts, Text 'Sommerfest im Studio'",
  );
await p.keyboard.press("Enter");
const card = p.locator(".plan-card").last();
await card.waitFor();
await p.waitForTimeout(2500);
check(await card.locator(".plan-template").isVisible(), "plan card shows the template header");
await card.screenshot({ path: `${out}/5-chat-template-card.png` });
await card.getByRole("button", { name: "Run" }).click();
await p.locator(".plan-card.is-done").last().waitFor({ timeout: 30000 });
await p.waitForTimeout(1500);
await p.screenshot({ path: `${out}/6-chat-result.png` });

await p.goto(`${base}/#/studio`);
await p.goto(`${base}/#/templates`);
await p.waitForTimeout(1500);
await p.getByRole("button", { name: "Use Product shot" }).click();
await p.waitForTimeout(800);
await p.getByRole("button", { name: "From library" }).first().click();
await p.locator(".ref-picker button").nth(2).click();
await p.locator(".dialog-foot button").click();
await p.waitForTimeout(2500);
const modelSelect = p.locator(".model-select").first();
check(await modelSelect.isVisible(), "product shot form shows the model select");
const estimate = await p.locator(".tpl-run .t-mono").first().innerText();
check(estimate.startsWith("$"), `product shot shows a paid estimate (${estimate})`);
await p.screenshot({ path: `${out}/8-product-shot-form.png` });

await p.setViewportSize({ width: 960, height: 600 });
await p.goto(`${base}/#/templates`);
await p.waitForTimeout(2500);
await p.screenshot({ path: `${out}/7-templates-960x600.png` });
check(errors.length === 0, `no page errors ${errors.join("; ")}`);
await b.close();
