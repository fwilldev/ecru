// Rendering smoke test of chat local edits in WebKit against the browser preview (mock LLM, sample
// images): text + logo, then a 9:16 crop picked on the plan card. Checks the result's pixels and
// saves screenshots. Usage: `pnpm dev --port 5199` in one shell, then
// `node scripts/smoke-local-edit.mjs http://localhost:5199 <screenshot dir>`.
/* global document */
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
  await p.locator("textarea").fill(text);
  await p.keyboard.press("Enter");
  await card().waitFor();
  await p.waitForTimeout(1500);
};
const run = async () => {
  await card().getByRole("button", { name: "Run" }).click();
  await p.locator(".plan-card.is-done").last().waitFor({ timeout: 20000 });
  await p.waitForTimeout(1200);
};
/** Size of the newest result and the share of near-white pixels in a box (fractions of the image). */
const probe = (box) =>
  p.evaluate(async ([x, y, w, h]) => {
    const imgs = [...document.querySelectorAll(".chat-gallery img")];
    const img = imgs[imgs.length - 1];
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(x * c.width, y * c.height, w * c.width, h * c.height).data;
    let white = 0;
    for (let i = 0; i < d.length; i += 4)
      if (d[i] > 230 && d[i + 1] > 230 && d[i + 2] > 230) white++;
    return { w: c.width, h: c.height, white: white / (d.length / 4) };
  }, box);
const check = (ok, what) => {
  if (!ok) {
    console.error(`FAIL: ${what}`);
    process.exitCode = 1;
  } else console.log(`ok: ${what}`);
};

await send("Add the text 'test' and our logo");
check(await card().getByText("Text “test”").isVisible(), "plan card summarises the text op");
await card().screenshot({ path: `${out}/1-plan-card.png` });
await card().getByLabel("Size %").fill("10");
await run();
await p.screenshot({ path: `${out}/2-result-text-logo.png` });
const text = await probe([0.35, 0.8, 0.3, 0.18]);
const top = await probe([0.35, 0.05, 0.3, 0.2]);
check(
  text.white > 0.05 && top.white < 0.01,
  `white text at the bottom centre (${text.white.toFixed(3)})`,
);

await send("Now crop it square");
await card().getByLabel("Aspect").click();
await p.getByRole("option", { name: "9:16" }).click();
await p.waitForTimeout(800);
await card().screenshot({ path: `${out}/3a-crop-card.png` });
await run();
await p.screenshot({ path: `${out}/3-crop.png` });
const crop = await probe([0, 0, 1, 1]);
check(Math.abs(crop.w / crop.h - 9 / 16) < 0.01, `crop is 9:16 (${crop.w}×${crop.h})`);
check(errors.length === 0, `no page errors ${errors.join("; ")}`);
await b.close();
