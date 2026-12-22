// Editor Pro P2 smoke in WebKit against the browser preview (sample data, stand-in results from
// `ai/mock.ts`, nothing paid): the prompt bar, every image AI action, variants and regenerate, with
// screenshots. Usage: `pnpm exec vite --port 5652`, then
// `node scripts/smoke-editor-p2.mjs http://localhost:5652 docs/report-editor-pro/p2`.
/* global document */
import { webkit } from "playwright";

const [base = "http://localhost:5652", out = "."] = process.argv.slice(2);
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
const bar = p.locator(".edp-ai");
const pickAction = async (name) => {
  await bar.getByRole("combobox", { name: "AI action" }).click();
  await p.getByRole("option", { name, exact: true }).click();
  await pause(200);
};
const run = async () => {
  await bar.getByRole("button", { name: "Run" }).click();
  await p.waitForFunction(() => !document.querySelector(".edp-ai [aria-busy=true]"), null, {
    timeout: 15000,
  });
  await pause(900);
};
const select = async (fx0, fy0, fx1, fy1) => {
  await p.keyboard.press("m");
  const s = await stage();
  await drag(s.at(fx0, fy0), s.at(fx1, fy1));
};

/* 1. Open: the bar is docked with "Edit image" */
await p.goto(`${base}/#/library`);
const tile = p.locator(".tile:has(.tile-media img)").nth(4);
await tile.waitFor({ timeout: 20000 });
await tile.click();
await p.keyboard.press("e");
await p.locator(".edp-stage").waitFor({ timeout: 15000 });
await pause(1200);
check(await bar.isVisible(), "prompt bar shown");
check(
  (await bar.getAttribute("class")).includes("is-docked"),
  "docked to the bottom without a selection",
);
check(
  (await bar.getByRole("combobox", { name: "AI action" }).innerText()).includes("Edit image"),
  "default action without a selection is Edit image",
);
await shot("1-bar-docked");

/* 2. A selection: the bar floats under it and suggests Edit selection (P8); pick Fill */
await select(0.35, 0.3, 0.55, 0.55);
check(!(await bar.getAttribute("class")).includes("is-docked"), "bar floats under the selection");
check(
  (await bar.getByRole("combobox", { name: "AI action" }).innerText()).includes("Edit selection"),
  "a selection suggests Edit selection",
);
await pickAction("Generative fill");
await bar.getByRole("textbox", { name: "Prompt" }).fill("a bunch of yellow tulips");
await bar.getByRole("combobox", { name: "Variants" }).click();
await p.getByRole("option", { name: "3 variants" }).click();
const price = await bar.locator(".edp-ai-price").innerText();
check(/≈ \$/.test(price), `price shown before Run (${price})`);
await shot("2-fill-bar");

/* 3. Run Fill: a generative layer with three variants */
await run();
const names = await layerNames();
check(names[0] === "a bunch of yellow tulips", `generative layer on top (${names[0]})`);
const strip = p.locator(".edp-variants");
check(await strip.isVisible(), "variants strip open");
check((await strip.locator(".edp-variant").count()) === 3, "three variants");
await strip.getByRole("button", { name: "Variant 2" }).click();
await pause(600);
check(
  (await strip.locator(".edp-variant.is-active").getAttribute("aria-label")) === "Variant 2",
  "variant 2 chosen",
);
await shot("3-variants");

/* 4. Properties: change the prompt and regenerate (one more variant) */
await p.locator(".edp-props textarea").fill("red tulips in a vase");
await p.locator(".edp-props").getByRole("button", { name: "Regenerate" }).click();
await p.waitForFunction(() => document.querySelectorAll(".edp-variant").length === 4, null, {
  timeout: 15000,
});
check(true, "regenerate adds a fourth variant");
await shot("4-regenerated");
await strip.getByRole("button", { name: "Accept" }).click();
await pause();
check(!(await strip.isVisible()), "accept closes the strip");

/* 5. Remove on a new selection */
await select(0.6, 0.6, 0.75, 0.75);
await pickAction("Remove");
check(!(await bar.getByRole("textbox", { name: "Prompt" }).count()), "Remove takes no prompt");
await run();
check((await layerNames()).length >= 3, "Remove adds a layer");
await shot("5-remove");
await p.locator(".edp-variants").getByRole("button", { name: "Accept" }).click();

/* 6. Select by text: a selection from the segmentation result */
await p.keyboard.press("Meta+d");
await pause();
await pickAction("Select by text");
await bar.getByRole("textbox", { name: "Prompt" }).fill("the subject");
const before = (await layerNames()).length;
await run();
check((await layerNames()).length === before, "Select by text adds no layer");
check(await p.evaluate(() => !!document.querySelector(".edp-overlay")), "selection drawn");
await shot("6-select-by-text");

/* 7. Extract to layer (local, free) */
await pickAction("Extract to layer");
check(
  (await bar.locator(".edp-ai-price").innerText()).includes("Free"),
  "Extract is free and local",
);
await run();
check((await layerNames()).length === before + 1, "Extract adds a layer");

/* 8. Remove background: a layer with a mask */
await p.keyboard.press("Meta+d");
await pause();
await pickAction("Remove background");
await run();
check(
  (await p.locator(".edp-layer").first().locator(".edp-layer-mask, [data-mask]").count()) > 0 ||
    (await layerNames()).length === before + 2,
  "Remove background adds a masked layer",
);
await shot("7-cutout");

/* 9. Expand: canvas grows, the new area becomes a generative layer */
const sizeBefore = await p.locator(".ed-size").innerText();
await pickAction("Generative expand");
await bar.getByRole("combobox", { name: "Expand to" }).click();
await p.getByRole("option", { name: "1:1" }).click();
await run();
const sizeAfter = await p.locator(".ed-size").innerText();
check(sizeAfter !== sizeBefore, `canvas grows (${sizeBefore} → ${sizeAfter})`);
await shot("8-expand");
await p.locator(".edp-variants").getByRole("button", { name: "Accept" }).click();

/* 10. Split into layers */
const n = (await layerNames()).length;
await pickAction("Split into layers");
await run();
check((await layerNames()).length === n + 2, "Split adds two layers");
await shot("9-split");

/* 11. Undo goes back step by step */
await p.locator(".edp-stage").click({ position: { x: 5, y: 5 } });
await p.keyboard.press("Meta+z");
await p.keyboard.press("Meta+z");
await pause();
check((await layerNames()).length === n, "undo removes the split layers");

/* 12. Collapse and reopen the bar; minimum window */
await bar.getByRole("button", { name: "Hide AI bar" }).click();
check(await p.locator(".edp-ai.is-closed").isVisible(), "bar collapses");
await p.locator(".edp-ai.is-closed").getByRole("button", { name: "AI" }).click();
await p.setViewportSize({ width: 960, height: 600 });
await pause(600);
await select(0.3, 0.3, 0.5, 0.5);
await shot("10-960x600");

check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
await b.close();
