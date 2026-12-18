// Editor Pro P3 smoke in WebKit against the browser preview: local models (download stand-ins in
// memory, synthetic results from `local/mock.ts`), Object select, Select subject / person parts,
// Depth range, Refine edge, local Remove and Settings › Local › Editor models, with screenshots.
// Usage: `pnpm exec vite --port 5653`, then
// `node scripts/smoke-editor-p3.mjs http://localhost:5653 docs/report-editor-pro/p3`.
/* global document, window */
import { webkit } from "playwright";

const [base = "http://localhost:5653", out = "."] = process.argv.slice(2);
const b = await webkit.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const check = (ok, what) => {
  console.log(`${ok ? "ok" : "FAIL"}: ${what}`);
  if (!ok) process.exitCode = 1;
};
const shot = (name) => p.screenshot({ path: `${out}/${name}.jpg`, type: "jpeg", quality: 70 });
const pause = (ms = 400) => p.waitForTimeout(ms);
const stage = async () => {
  const box = await p.locator(".edp-stage").boundingBox();
  return { at: (fx, fy) => [box.x + fx * box.width, box.y + fy * box.height] };
};
const drag = async (from, to, steps = 12) => {
  await p.mouse.move(...from);
  await p.mouse.down();
  await p.mouse.move(...to, { steps });
  await p.mouse.up();
  await pause(300);
};
const layerNames = () => p.locator(".edp-layer-name").allInnerTexts();
const selected = () =>
  p.evaluate(() => {
    const s = window.ecruEditor?.state()?.sel;
    return s ? s.data.reduce((n, v) => n + (v > 127 ? 1 : 0), 0) : 0;
  });
const bar = p.locator(".edp-ai");
const pickAction = async (name) => {
  await bar.getByRole("combobox", { name: "AI action" }).click();
  await p.getByRole("option", { name, exact: true }).click();
  await pause(200);
};
const idle = () =>
  p.waitForFunction(() => !document.querySelector(".edp-ai [aria-busy=true]"), null, {
    timeout: 15000,
  });
const download = async (scope) => {
  await scope.getByRole("button", { name: /^Download / }).click();
  await p.waitForFunction(() => !document.querySelector(".edp-dl [role=status]"), null, {
    timeout: 15000,
  });
  await pause(300);
};
const pickModel = async (name) => {
  await bar.getByRole("button", { name: "Model" }).click();
  // The group heading carries the same text; the row comes after it.
  await p.locator(".model-pop").getByText(name, { exact: true }).last().click();
  await pause(300);
};
const selectMenu = async (item) => {
  await p.getByRole("button", { name: "Select", exact: true }).click();
  await p.getByRole("menuitem", { name: item }).click();
  await pause(300);
};

/* 1. Open an image; Object select asks for its model */
await p.goto(`${base}/#/library`);
const tile = p.locator(".tile:has(.tile-media img)").nth(4);
await tile.waitFor({ timeout: 20000 });
await tile.click();
await p.keyboard.press("e");
await p.locator(".edp-stage").waitFor({ timeout: 15000 });
await pause(1200);
await p.keyboard.press("Shift+W");
await pause(300);
const opts = p.locator(".edp-options");
check((await opts.innerText()).includes("Object select needs SAM 2.1 tiny"), "SAM missing");
check(
  await opts.getByRole("button", { name: /Download SAM 2.1 tiny \(155/ }).isVisible(),
  "download offered with its size",
);
await shot("1-object-needs-model");

/* 2. Download, then click, ⌥-click and drag a box */
await download(opts);
await p.waitForFunction(
  () => document.querySelector(".edp-options")?.textContent?.includes("Click to add"),
  null,
  { timeout: 10000 },
);
check(true, "model installed, image analysed");
const s = await stage();
await p.mouse.move(...s.at(0.5, 0.45));
await pause(500);
await p.mouse.move(...s.at(0.52, 0.47), { steps: 3 });
await pause(500);
await p.mouse.click(...s.at(0.5, 0.45));
await pause(600);
const first = await selected();
check(first > 0, `click selects (${first} px)`);
await p.keyboard.down("Alt");
await p.mouse.click(...s.at(0.15, 0.15));
await p.keyboard.up("Alt");
await pause(500);
check((await opts.innerText()).includes("2 prompts"), "two prompts in the session");
await drag(s.at(0.3, 0.25), s.at(0.7, 0.75));
await pause(500);
check((await opts.innerText()).includes("3 prompts"), "box added to the session");
await shot("2-object-select");
await p.keyboard.press("Enter");
await pause(300);
check(!(await opts.innerText()).includes("prompts"), "Enter ends the session");
check((await selected()) > 0, "selection kept");

/* 3. Refine edge into a new layer with a mask (decontaminated) */
await selectMenu("Refine edge…");
const dlg = p.getByRole("dialog");
await dlg.getByRole("radio", { name: "New layer with mask" }).click();
check(
  await dlg.getByRole("checkbox", { name: "Decontaminate colours" }).isVisible(),
  "decontaminate option",
);
await shot("3-refine-edge");
const n0 = (await layerNames()).length;
await dlg.getByRole("button", { name: "Apply" }).click();
await pause(600);
check((await layerNames()).length === n0 + 1, "refine edge adds a layer");
await p.keyboard.press("Meta+d");
await pause(300);

/* 4. Select subject from the prompt bar: local model, free, download in place */
await pickAction("Select subject");
await pickModel("BiRefNet lite");
check((await bar.innerText()).includes("BiRefNet lite"), "local subject model offered");
await download(bar);
check((await bar.locator(".edp-ai-price").innerText()).includes("Free"), "local run is free");
await bar.getByRole("button", { name: "Run" }).click();
await idle();
await pause(600);
check((await selected()) > 0, "subject selected");
await shot("4-select-subject");

/* 5. Person parts: hair */
await p.keyboard.press("Meta+d");
await pause(200);
await pickAction("Select person parts");
await bar.getByRole("combobox", { name: "Part" }).click();
await p.getByRole("option", { name: "Hair", exact: true }).click();
await download(bar);
await bar.getByRole("button", { name: "Run" }).click();
await idle();
await pause(600);
check((await selected()) > 0, "hair selected");
await shot("5-select-hair");

/* 6. Depth range */
await p.keyboard.press("Meta+d");
await selectMenu("Depth range…");
await download(dlg);
await dlg.getByText("Nearest").waitFor({ timeout: 10000 });
await pause(500);
check((await selected()) > 0, "depth range previews a selection");
await shot("6-depth-range");
await dlg.getByRole("button", { name: "Select", exact: true }).click();
await pause(300);
check((await selected()) > 0, "depth range selects");

/* 7. Remove with MI-GAN on a rectangle */
await p.getByRole("button", { name: "Rectangle select" }).click();
await drag(s.at(0.6, 0.6), s.at(0.72, 0.72));
await pickAction("Remove");
await pickModel("MI-GAN");
await download(bar);
check((await bar.locator(".edp-ai-price").innerText()).includes("Free"), "MI-GAN is free");
const n1 = (await layerNames()).length;
await bar.getByRole("button", { name: "Run" }).click();
await idle();
await pause(800);
check((await layerNames()).length === n1 + 1, "local Remove adds a generative layer");
await shot("7-remove-local");
await p.locator(".edp-variants").getByRole("button", { name: "Accept" }).click();

/* 8. Minimum window with the object tool */
await p.setViewportSize({ width: 960, height: 600 });
await p.keyboard.press("Shift+W");
await pause(600);
await shot("8-960x600");

/* 9. Settings › Local › Editor models */
await p.setViewportSize({ width: 1440, height: 900 });
await p.locator(".edp-head").getByText("Close", { exact: true }).click();
const discard = p.getByRole("button", { name: /Discard/ });
if (await discard.isVisible().catch(() => false)) await discard.click();
await pause(400);
await p.goto(`${base}/#/settings/local`);
await p.getByText("Editor models").first().waitFor({ timeout: 10000 });
await p.locator("[data-setting-id='local.editorModels']").scrollIntoViewIfNeeded();
await pause(400);
const settings = await p.locator("main, body").first().innerText();
check(settings.includes("Apache-2.0") && settings.includes("MIT"), "licences listed");
check(/MI-GAN[\s\S]*Delete/.test(settings), "installed models can be deleted");
await shot("9-settings-models");

check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
await b.close();
