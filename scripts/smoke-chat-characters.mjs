// Smoke test of chat character steps in WebKit against the browser preview (mock LLM, sample images):
// "save the outfit" proposes a free character step; Run saves it and the card links to Characters.
// Also an update with a field diff. Usage: `pnpm dev --port 5199` in one shell, then
// `node scripts/smoke-chat-characters.mjs http://localhost:5199 <screenshot dir>`.
import { webkit } from "playwright";

const [base = "http://localhost:5199", out = "."] = process.argv.slice(2);
const b = await webkit.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
await p.goto(`${base}/#/chat`);
await p.locator("textarea").waitFor();

const card = () => p.locator(".plan-card").last();
const send = async (text) => {
  const n = await p.locator(".plan-card").count();
  await p.locator("textarea").fill(text);
  await p.keyboard.press("Enter");
  await p.locator(".plan-card").nth(n).waitFor();
  await p.waitForTimeout(800);
};
const check = (ok, what) => {
  if (!ok) {
    console.error(`FAIL: ${what}`);
    process.exitCode = 1;
  } else console.log(`ok: ${what}`);
};

await send("Speichere das Outfit!");
check(
  await card().getByText("Save outfit “Handwerk” to Ecru").isVisible(),
  "card names the outfit step",
);
check(await card().getByText("free").first().isVisible(), "step is free");
await card().getByLabel("Outfit prompt").fill("faded blue work overalls, brown leather boots");
await p.waitForTimeout(300);
await card().screenshot({ path: `${out}/1-outfit-card.png` });
await card().getByRole("button", { name: "Run" }).click();
await p.locator(".plan-card.is-done").last().waitFor({ timeout: 10000 });
check(await card().getByText("Saved to Ecru.").isVisible(), "success line after Run");
await card().screenshot({ path: `${out}/2-outfit-saved.png` });

await send("Give her red hair");
check(
  await card().locator(".plan-char-diff").getByText("Hair", { exact: true }).isVisible(),
  "update shows a diff",
);
await card().screenshot({ path: `${out}/3-update-diff.png` });

await card().getByRole("button", { name: "Run" }).click();
await p.locator(".plan-card.is-done").last().waitFor({ timeout: 10000 });
await card().getByRole("button", { name: "Open in Characters" }).click();
await p.waitForTimeout(1500);
check(p.url().includes("references"), "link opens the References page");
await p.screenshot({ path: `${out}/4-character-page.png` });

check(errors.length === 0, `no page errors ${errors.join(" | ")}`);
await b.close();
