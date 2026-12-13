// Screenshots of the model table and the shared text-model picker in WebKit against the browser
// preview (mock catalog and mock LLM, nothing paid).
// Usage: `pnpm exec vite --port 5199` in one shell, then
// `node scripts/smoke-model-table.mjs http://localhost:5199 docs/phase-reports/model-table`.
import { webkit } from "playwright";

const [base = "http://localhost:5199", out = "."] = process.argv.slice(2);
const b = await webkit.launch();
const errors = [];

async function shots(width, height) {
  const p = await b.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
  p.on("pageerror", (e) => errors.push(e.message));
  const tag = `${width}`;
  const snap = (name) => p.screenshot({ path: `${out}/${name}-${tag}.png` });
  const close = () => p.keyboard.press("Escape");
  const step = async (name, run) => {
    try {
      await run();
      await p.waitForTimeout(250);
      await snap(name);
      console.log(`ok: ${name}-${tag}`);
    } catch (e) {
      console.log(`FAIL: ${name}-${tag}: ${String(e).split("\n")[0]}`);
      process.exitCode = 1;
    }
    await close();
  };

  await p.goto(`${base}/#/dev/components`);
  const pickers = p.locator(".dc-picker");
  await pickers.first().waitFor();
  await step("dev-model-picker", async () => {
    await pickers.nth(0).locator(".model-main").scrollIntoViewIfNeeded();
    await pickers.nth(0).locator(".model-main").click();
  });
  await step("dev-model-select", () => pickers.nth(1).locator(".select-trigger").click());
  await step("dev-text-model", () => pickers.nth(2).locator(".select-trigger").click());
  await step("dev-text-model-plan", async () => {
    await pickers.nth(2).locator(".select-trigger").click();
    await p.getByRole("radio", { name: "Claude (plan)" }).click();
  });

  await p.goto(`${base}/#/studio`);
  await step("composer-picker", () => p.locator(".model-main").first().click());
  await step("composer-picker-sorted", async () => {
    await p.locator(".model-main").first().click();
    await p.locator(".mt-sort.mt-price").click();
  });

  await p.goto(`${base}/#/chat`);
  await step("chat-text-model", () => p.locator(".chat-llm-btn").click());

  // Settings › Prompts and the default text model need the desktop app (no browser preview).
  await p.close();
}

await shots(1280, 800);
await shots(800, 600);
await shots(400, 700);
await b.close();
if (errors.length) {
  console.log(`page errors:\n${errors.join("\n")}`);
  process.exitCode = 1;
}
