// Editor Pro P7 smoke (WebKit, browser preview with stand-in results): the AI actions P2 left out,
// prompt-bar options, object select on one layer, snapping, the chat's headless editor step and the
// minimum window. Usage: `pnpm exec vite --port 5653`, then
// `node scripts/smoke-editor-p7.mjs http://localhost:5653 docs/report-editor-pro/p7`.
/* global document, window */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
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
const digest = (name) =>
  createHash("sha1")
    .update(readFileSync(`${out}/${name}.jpg`))
    .digest("hex");
const pause = (ms = 400) => p.waitForTimeout(ms);
const state = () => p.evaluate(() => window.ecruEditor?.state());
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
const key = async (k) => {
  await p.locator(".edp").focus();
  await p.locator(".edp-stage").hover();
  await p.keyboard.press(k);
  await pause(200);
};
const layerNames = () => p.locator(".edp-layer-name").allInnerTexts();
const bar = p.locator(".edp-ai");
const pickAction = async (name) => {
  await bar.getByRole("combobox", { name: "AI action" }).click();
  await p.getByRole("option", { name, exact: true }).click();
  await pause(200);
};
const modelButton = () => bar.getByRole("button", { name: "Model", exact: true });
const modelRows = () => p.locator(".model-pop .model-row");
const pickModel = async (name) => {
  await modelButton().click();
  await modelRows().filter({ hasText: name }).first().click();
  await pause(200);
};
const price = () => bar.locator(".edp-ai-price").innerText();
const run = async () => {
  await bar.getByRole("button", { name: "Run" }).click();
  await p.waitForFunction(() => !document.querySelector(".edp-ai [aria-busy=true]"), null, {
    timeout: 15000,
  });
  await pause(900);
};
const accept = async () => {
  const s = p.locator(".edp-variants");
  if (await s.isVisible()) await s.getByRole("button", { name: "Accept" }).click();
  await pause(200);
};
const select = async (fx0, fy0, fx1, fy1) => {
  await key("m");
  const s = await stage();
  await drag(s.at(fx0, fy0), s.at(fx1, fy1));
};

const openImage = async (reload = true) => {
  // A hash-only goto keeps the page (and the hidden editor session): reload for a fresh one.
  if (reload) {
    await p.goto(`${base}/#/library`);
    await p.reload();
  }
  const tile = p.locator(".tile:has(.tile-media img)").nth(4);
  await tile.waitFor({ timeout: 20000 });
  await tile.click();
  await p.keyboard.press("e");
  await p.locator(".edp-stage").waitFor({ timeout: 15000 });
  await pause(1200);
};

/* 1. The unavailable hint: providers set up, none with a face-restore model (sample left out) */
await p.goto(`${base}/#/library`);
await p.waitForFunction(() => !!window.ecruEditor);
await p.evaluate(() => window.ecruEditor.hideSampleTask("face_restore"));
await pause(300);
await openImage(false);
await pickAction("Restore face");
const hint = bar.locator(".edp-ai-blocked");
check(
  (await hint.count()) === 1 && (await hint.innerText()).includes("Set up a provider"),
  `Restore face without a model explains why (${(await hint.innerText().catch(() => "")).replace(/\s+/g, " ")})`,
);
await shot("0-unavailable-hint");

/* Fresh page: every sample model again */
await openImage();

/* 2. Each action lists only models that can do it (no fill model for Edit by instruction) */
await pickAction("Edit image");
await modelButton().click();
const instructModels = await modelRows().allInnerTexts();
await p.keyboard.press("Escape");
check(
  !instructModels.some((m) => /Fill \[pro\]|Fill LoRA/.test(m)),
  `Edit by instruction offers no inpaint-only model (${instructModels.map((m) => m.split("\n")[0]).join("; ")})`,
);

/* 3. References for a model with several image slots */
await bar.getByRole("textbox", { name: "Prompt" }).fill("make it a winter scene");
await pickModel("GPT Image 2");
await bar.getByRole("button", { name: "References" }).click();
await p.getByRole("dialog").locator("img").nth(2).click();
const usePick = p.getByRole("dialog").getByRole("button", { name: /^(Use|Add|Choose|Pick)/ });
if (await usePick.count()) await usePick.first().click();
await pause(400);
check(
  (
    await bar
      .getByRole("button", { name: /reference/i })
      .first()
      .innerText()
  ).includes("1"),
  "one reference image picked",
);
await shot("1-references");
await run();
check((await layerNames())[0] === "make it a winter scene", "Edit by instruction adds a layer");
await accept();

/* 4. Layer-scoped Upscale (the active layer alone) */
await pickAction("Upscale");
await bar.getByRole("combobox", { name: "Apply to" }).click();
await p.getByRole("option", { name: "Active layer" }).click();
await pause(200);
const activeBefore = (await state()).active;
await shot("2-upscale-layer");
await run();
const afterUp = await state();
const hidden = afterUp.doc.layers.find((l) => l.id === activeBefore);
check(hidden && !hidden.visible, "upscaled layer replaces the active one (original hidden)");
await accept();

/* 5. Improve detail, Restore face, Relight, Replace background on a selection */
await select(0.3, 0.2, 0.7, 0.7);
await pickAction("Improve detail");
check(/\$|Free|unknown/i.test(await price()), `Improve detail shows a price (${await price()})`);
await shot("3-improve-detail");
await run();
await accept();
await pickAction("Restore face");
await run();
check(
  (await layerNames()).some((n) => /Restore face/i.test(n)),
  "Restore face adds a generated layer",
);
await accept();
await pickAction("Relight");
await bar.getByRole("textbox", { name: "Prompt" }).fill("warm sunset light from the left");
await run();
check((await layerNames())[0] === "warm sunset light from the left", "Relight adds a layer");
await accept();
await shot("4-relight");
await pickAction("Replace background");
await bar.getByRole("textbox", { name: "Prompt" }).fill("a snowy forest");
await run();
check((await layerNames())[0] === "a snowy forest", "Replace background adds a layer");
await accept();
await shot("5-replace-background");

/* 6. LoRA choice for an inpaint model that takes LoRAs */
await pickAction("Generative fill");
await bar.getByRole("textbox", { name: "Prompt" }).fill("a red balloon");
await pickModel("Fill LoRA");
check(await bar.getByRole("button", { name: "LoRAs" }).isVisible(), "LoRA picker for a LoRA model");
await bar.getByRole("button", { name: "LoRAs" }).click();
await pause(300);
await shot("6-lora-pick");
await p.keyboard.press("Escape");

/* 8. Object select: "All layers" switch shared with the magic wand */
await key("w");
const objAll = p.locator(".edp-options").getByRole("checkbox", { name: "All layers" });
check(await objAll.isVisible(), "Object select shows the All layers switch");
await objAll.click();
await pause(300);
check((await state()).wand.allLayers === false, "the switch is the wand's (shared)");
await shot("7-object-current-layer");
await objAll.click();

/* 9. Snapping: a marquee corner snaps to a guide */
await p.keyboard.press("Meta+d");
await key("Meta+r");
const guideX = 0.25;
{
  const s = await stage();
  const ruler = await p.locator(".edp-stage").boundingBox();
  await drag([ruler.x + 8, ruler.y + ruler.height / 2], s.at(guideX, 0.5));
}
const guides = (await state()).doc.guides ?? [];
check(guides.length === 1, "a guide from the ruler");
await select(guideX + 0.002, 0.3, 0.6, 0.6);
const sel = (await state()).sel;
const g = guides[0]?.at ?? -1;
let left = -1;
if (sel) {
  outer: for (let x = 0; x < sel.w; x++)
    for (let y = 0; y < sel.h; y += 8)
      if (sel.data[y * sel.w + x]) {
        left = x;
        break outer;
      }
}
check(Math.abs(left - g) <= 1, `marquee edge snaps to the guide (${left} vs ${g})`);
await shot("8-snap-marquee");
await p.keyboard.press("Meta+d");
await key("Meta+r");

/* 10. Close; the chat's headless editor step on the same image, then open its document */
const sourceId = (await state()).doc.layers[0]?.pixels?.asset;
await p.locator("button.btn-ghost", { hasText: /^Close$/ }).click();
const discard = p.getByRole("button", { name: "Discard" });
if (await discard.count()) await discard.click();
await pause(800);
const step = await p.evaluate(async (source) => {
  const chat = await window.ecruEditor.chat();
  const ops = [
    { op: "select", by: "box", rect: { x: 0.1, y: 0.55, w: 0.35, h: 0.35 } },
    {
      op: "ai",
      action: "fill",
      prompt: "a small sailing boat",
      model: "fal:fal-ai/flux-pro/v1/fill",
    },
    { op: "text", text: "Summer", anchor: "top", size_pct: 9, color: "#ffffff", shadow: true },
    { op: "adjustment", type: "basic", values: { temperature: 25, contrast: 10 } },
  ];
  const quote = await chat.editorQuote(source, ops);
  const preview = await chat.editorPreview(source, ops, 512);
  const res = await chat.editorStep({ source, ops, project: null, name: "Chat edit" });
  return { quote, preview: { skipped: preview.skipped, n: preview.layers.length }, res };
}, sourceId);
check(step.quote.paid.length === 1 && step.quote.totalUsd > 0, "the quote names the paid fill");
check(step.preview.skipped.length === 1, "the free preview skips the paid op");
check(step.res.layers.length === 4, `the step lands as layers (${step.res.layers.length})`);
await p.getByRole("link", { name: "Editor", exact: true }).click();
await p.getByRole("heading", { name: "Continue editing" }).waitFor({ timeout: 10000 });
await pause(800);
await shot("9-chat-document-listed");
await p
  .locator(".edh-doc")
  .first()
  .getByRole("button", { name: /Open|Continue/ })
  .first()
  .click();
await p.locator(".edp-stage").waitFor({ timeout: 15000 });
await pause(1200);
const names = await layerNames();
check(
  names.includes("Summer") && names.includes("a small sailing boat"),
  `the chat's document opens as layers (${names.join(", ")})`,
);
await shot("10-chat-document-open");

/* 11. Minimum window: tool column whole, compact bar and strip, each state really reached */
await p.setViewportSize({ width: 960, height: 600 });
await pause(600);
const tb = await p.locator(".edp-tools").boundingBox();
const lastTool = await p.locator(".edp-tools .edp-tool").last().boundingBox();
check(
  lastTool.y + lastTool.height <= tb.y + tb.height + 1,
  "last tool button visible at 960 × 600",
);
await key("j");
await key("Shift+j");
await key("Shift+j");
check((await state()).tool === "heal", "⇧J reaches the healing brush");
await shot("11-960x600-retouch");
await key("v");
check((await state()).tool === "move", "V picks the move tool");
await shot("12-960x600-move");
check(digest("11-960x600-retouch") !== digest("12-960x600-move"), "the two shots differ");
await select(0.3, 0.3, 0.6, 0.6);
await pickAction("Generative fill");
await bar.getByRole("textbox", { name: "Prompt" }).fill("a lighthouse");
await run();
const stageBox = await p.locator(".edp-stage").boundingBox();
const barBox = await bar.boundingBox();
const stripBox = await p.locator(".edp-variants").boundingBox();
const covered = ((barBox?.height ?? 0) + (stripBox?.height ?? 0)) / stageBox.height;
check(covered < 0.45, `bar and strip cover ${Math.round(covered * 100)} % of the stage height`);
await shot("13-960x600-variants");

check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
await b.close();
