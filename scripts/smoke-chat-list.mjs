// The chat list (search, time, collapse, multi-select delete) and favorites in the model lists, in
// WebKit against the browser preview (mock LLM and catalog, nothing paid).
// Usage: `pnpm exec vite --port 5199` in one shell, then
// `node scripts/smoke-chat-list.mjs http://localhost:5199 smoke-shots/chat-list`.
import { webkit } from "playwright";

const [base = "http://localhost:5199", out = "."] = process.argv.slice(2);
const b = await webkit.launch();
const p = await b.newPage({ viewport: { width: 1400, height: 860 }, deviceScaleFactor: 2 });
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const snap = (name) => p.screenshot({ path: `${out}/${name}.png` });
const check = (name, ok, got) => {
  console.log(`${ok ? "ok" : "FAIL"}: ${name}${ok ? "" : ` (${JSON.stringify(got)})`}`);
  if (!ok) process.exitCode = 1;
};
const items = p.locator(".chat-item");
const titles = () => p.locator(".chat-item-title").allTextContents();

await p.goto(`${base}/#/chat`);
const input = p.locator(".chat-composer textarea");
await input.waitFor({ timeout: 20000 });
await p.waitForSelector("#splash", { state: "detached", timeout: 15000 }).catch(() => undefined);
for (const text of [
  "A neon portrait of a woman in the rain",
  "Bakery logo with a golden croissant",
  "Slow drone clip over a misty forest",
  "Ein Bär im Wald, please make it darker",
]) {
  await p.getByRole("button", { name: "New chat" }).first().click();
  await input.fill(text);
  await input.press("Enter");
  await p.getByRole("button", { name: "Stop the answer" }).waitFor();
  await p.getByRole("button", { name: "Stop the answer" }).waitFor({ state: "detached" });
}
await p.waitForTimeout(400);
const date = (await p.locator(".chat-item-when").first().textContent()) ?? "";
check("four chats", (await items.count()) === 4, await titles());
check("date with time", /\d{1,2}[:.]\d{2}/.test(date), date);
await snap("list");

const search = p.getByRole("searchbox", { name: "Search chats" });
await search.fill("golden CROISSANT");
await p.waitForTimeout(500);
check("search finds a message", (await items.count()) === 1, await titles());
check("words are marked", (await p.locator(".chat-item-hit mark").count()) === 2);
await snap("search");
await items.first().locator(".chat-item-open").click();
await p.waitForTimeout(400);
check(
  "the hit opens its chat",
  (await p.locator(".chat-thread").textContent())?.includes("golden croissant"),
);
await search.fill("zebra");
await p.waitForTimeout(400);
check("no match says so", await p.getByText("No chat matches").isVisible());
await search.press("Escape");
check("Escape clears the search", (await items.count()) === 4);

await p.getByRole("button", { name: "Hide the chat list" }).click();
await p.waitForTimeout(700);
const w = async () => (await p.locator(".chat-list-slot").boundingBox())?.width ?? 0;
check("collapsed completely", (await w()) === 0, await w());
await snap("collapsed");
await input.focus();
await p.keyboard.press("ControlOrMeta+b");
await p.waitForTimeout(700);
check("the shortcut opens it again, also while typing", (await w()) === 248, await w());

await items
  .nth(0)
  .locator(".chat-item-open")
  .click({ modifiers: ["ControlOrMeta"] });
await items
  .nth(2)
  .locator(".chat-item-open")
  .click({ modifiers: ["Shift"] });
check("Shift extends", await p.getByText("3 selected").isVisible());
await snap("select");
await p.keyboard.press("Escape");
check("Escape stops selecting", (await p.locator(".chat-list-selection").count()) === 0);
await p.getByRole("button", { name: "Select chats" }).click();
await items.nth(1).locator(".chat-item-open").click();
await items.nth(3).locator(".chat-item-open").click();
await p.locator(".chat-list-selection").getByRole("button", { name: "Delete" }).click();
await p.waitForTimeout(300);
await snap("delete");
await p.getByRole("dialog").getByRole("button", { name: "Delete 2 chats" }).click();
await p.waitForTimeout(400);
check("two chats are gone", (await items.count()) === 2, await titles());
await p.locator(".composer-resize").first().dblclick();
for (let i = 0; i < 4; i++) await p.keyboard.press("ArrowLeft");
await p.getByRole("button", { name: "Select chats" }).click();
await snap("narrow");
await p.keyboard.press("Escape");

// Favorites: star in the Composer's picker, filter, then the Models page.
await p.goto(`${base}/#/studio`);
await p.locator(".model-card .model-main").first().click();
const rows = p.locator(".model-row");
await rows.first().waitFor();
const last = (await rows.last().locator(".menu-text").textContent()) ?? "";
await rows.last().locator(".mt-star").click();
await p.waitForTimeout(200);
const first = await rows.first().locator(".menu-text").textContent();
check("the starred model leads, the list stays open", first === last, [first, last]);
await p.locator(".cmd-list").evaluate((e) => (e.scrollTop = 0));
await snap("picker-favorite");
await p.locator(".cmd-input .chip").click();
check("only favorites", (await rows.count()) === 1, await rows.count());
await snap("picker-only-favorites");
await p.keyboard.press("Escape");
await p.goto(`${base}/#/models`);
await p.locator(".models-row .star-btn").nth(6).waitFor();
await p.locator(".models-row .star-btn").nth(6).click();
await p.waitForTimeout(300);
check("Models page groups favorites", await p.getByText("All other models").isVisible());
await snap("models");
await p.goto(`${base}/#/chat`);
await p.locator(".chat-item").first().waitFor();
await p.waitForTimeout(800);
await p.locator(".chat-llm-btn").click();
await p.getByRole("radio", { name: "OpenRouter" }).click();
await p.waitForTimeout(400);
check("the text picker has stars too", (await rows.locator(".mt-star").count()) > 1);
await snap("picker-text");

check("no page errors", errors.length === 0, errors);
await b.close();
