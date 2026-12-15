/* global document */
// Screenshots of the LoRA wizard (base model, shot list, where to train, review) and the training
// list with samples, in WebKit against the browser preview (src/loras/mock.ts; not the app). Usage:
// `pnpm dev --port 5391` in one shell, then `node scripts/smoke-lora-wizard.mjs http://localhost:5391 <dir>`.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { webkit } from "playwright";

const [base = "http://localhost:5391", out = "."] = process.argv.slice(2);
const b = await webkit.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const top = () => p.evaluate(() => document.querySelector(".scroll-root")?.scrollTo(0, 0));
const check = (ok, what) => {
  console.log(`${ok ? "ok" : "FAIL"}: ${what}`);
  if (!ok) process.exitCode = 1;
};
await p.addInitScript(() => {
  globalThis.localStorage.setItem(
    "ecru.references.view",
    JSON.stringify({ kind: "lora", id: "mock-mara" }),
  );
});

await p.goto(`${base}/#/references`);
await p.getByRole("radio", { name: /^Pony/ }).first().waitFor({ timeout: 15000 });
await p.getByRole("radio", { name: /^Pony/ }).first().click();
await p.waitForTimeout(400);
await p.screenshot({ path: `${out}/1-base-model.png` });
check(
  await p.getByText("Not trainable here yet").first().isVisible(),
  "untrainable names stay listed",
);

await p.getByRole("button", { name: "Next" }).click();
await p.waitForTimeout(800);
await top();
await p.screenshot({ path: `${out}/2-references.png` });
check(
  await p
    .getByText(/covered/)
    .first()
    .isVisible(),
  "shot list shows covered slots",
);
check(
  (await p.locator("textarea").first().inputValue()).includes("portrait"),
  "captions are prefilled in the base's style",
);
check(
  await p.locator(".dataset-refs .dataset-ref").first().isVisible(),
  "the references used for generating are shown",
);
const refsBefore = await p.locator(".dataset-refs .dataset-ref").count();
await p.locator(".dataset-refs .dataset-ref").first().hover();
await p.getByRole("button", { name: "Remove this reference" }).first().click();
check(
  (await p.locator(".dataset-refs .dataset-ref").count()) === refsBefore - 1,
  "a reference can be removed",
);
await p.getByRole("button", { name: "Add a reference" }).click();
await p.getByRole("menuitem", { name: "From library" }).click();
await p.locator(".ref-pick").first().click();
await p.getByRole("button", { name: /^Add/ }).click();
await p.waitForTimeout(300);
check(
  (await p.locator(".dataset-refs .dataset-ref").count()) === refsBefore,
  "a library image can be added as reference",
);
await p.screenshot({ path: `${out}/2a-refs-edited.png` });
await p.getByRole("button", { name: "Reset" }).click();
const missingBefore = await p.locator(".dataset-missing").count();
await p
  .locator(".dataset-item.is-off")
  .first()
  .getByRole("button", { name: "Use your own image" })
  .click();
await p.getByRole("menuitem", { name: "From library" }).click();
await p.locator(".ref-pick").first().click();
await p.getByRole("button", { name: /^Add/ }).click();
await p.waitForTimeout(400);
check(
  (await p.locator(".dataset-missing").count()) === missingBefore - 1 &&
    (await p
      .getByText(/your image/)
      .first()
      .isVisible()),
  "an own library image fills a missing slot",
);
await p.screenshot({ path: `${out}/2b-own-image.png` });
check(await p.getByText("Draft saved").isVisible(), "the draft is saved");
await p.waitForTimeout(600); // the store write follows after a short pause
await p.reload();
await p
  .getByText(/your image/)
  .first()
  .waitFor({ timeout: 15000 });
check(
  (await p.locator(".dataset-missing").count()) === missingBefore - 1,
  "the draft is restored after reopening (step, own image)",
);
await p.waitForTimeout(600); // the store write follows after a short pause
await p.goto(`${base}/#/loras`);
await p.getByText("LoRA drafts").waitFor({ timeout: 15000 });
await p.waitForTimeout(1500);
await p.screenshot({ path: `${out}/2c-drafts-on-loras-page.png` });
await p.locator(".lora-draft-open").first().click();
await p
  .getByText(/your image/)
  .first()
  .waitFor({ timeout: 15000 });
check(true, "a draft is listed on the LoRAs page and reopens the wizard");

// Fixed shot list: 50 by default, NSFW adds 4, the slider goes to 100.
check((await p.locator(".dataset-item").count()) === 50, "50 slots by default");
await p.getByText("NSFW enabled").click();
await p.waitForTimeout(400);
check(
  (await p.locator(".dataset-item").count()) === 54 && (await p.getByText("50 + 4").isVisible()),
  "NSFW on adds 4 slots (50 + 4)",
);
check(
  await p.getByText(/Some providers and models refuse nude images/).isVisible(),
  "the NSFW hint is shown",
);
await top();
await p.screenshot({ path: `${out}/2d-nsfw-54.png` });
await p.getByText("NSFW enabled").click();
await p.getByRole("slider", { name: "Images" }).focus();
await p.keyboard.press("End");
await p.waitForTimeout(600);
const portraits = await p
  .locator(".section", { has: p.getByRole("heading", { name: "Portrait" }) })
  .locator(".dataset-item")
  .count();
check(
  (await p.locator(".dataset-item").count()) === 100 && portraits === 12,
  "slider at 100: 100 slots, 12 portraits",
);
await top();
await p.screenshot({ path: `${out}/2e-slider-100.png` });

// Extra images per group: "+ Add" menu (library, computer, prompt), description, Describe, prompt dialog.
const group = (name) =>
  p.locator(".section", { has: p.getByRole("heading", { name, exact: true }) });
const addFromLibrary = async (name) => {
  await group(name).getByRole("button", { name: "Add", exact: true }).click();
  await p.getByRole("menuitem", { name: "From library" }).click();
  await p.locator(".ref-pick").first().click();
  await p.getByRole("button", { name: /^Add/ }).click();
  await p.waitForTimeout(300);
};
await group("Portrait").getByRole("button", { name: "Add", exact: true }).click();
check(
  (await p.getByRole("menuitem", { name: "From library" }).isVisible()) &&
    (await p.getByRole("menuitem", { name: "From this computer…" }).isVisible()) &&
    (await p.getByRole("menuitem", { name: "Generate from prompt…" }).isVisible()) &&
    (await p.getByText(/Varying hair, glasses or makeup/).isVisible()),
  'the "+ Add" menu has library, computer, prompt and the hair hint',
);
await p.screenshot({ path: `${out}/2h-extras-menu.png` });
await p.keyboard.press("Escape");
await addFromLibrary("Portrait");
const portraitExtra = group("Portrait").locator(".is-extra");
check(
  (await portraitExtra.count()) === 1 &&
    (await portraitExtra.getByText("Added").isVisible()) &&
    (await p.getByText("100 + 1").isVisible()),
  "a library extra is added on top (100 + 1) with the Added badge",
);
await portraitExtra.getByRole("textbox", { name: "Description" }).fill("short red hair, glasses");
check(
  (await portraitExtra.getByRole("textbox", { name: "Description" }).inputValue()) ===
    "short red hair, glasses",
  "the extra's description is editable",
);
await addFromLibrary("Upper body");
await p.getByRole("button", { name: "Describe 1 image without description" }).click();
await p.waitForTimeout(800);
check(
  (
    await group("Upper body")
      .locator(".is-extra")
      .getByRole("textbox", { name: "Description" })
      .inputValue()
  ).startsWith("sample"),
  "Describe fills an empty description with the vision model (preview mock)",
);
await addFromLibrary("Full body");
await group("Full body").getByRole("button", { name: "Add", exact: true }).click();
await p.getByRole("menuitem", { name: "Generate from prompt…" }).click();
await p
  .getByRole("textbox", { name: "What changes" })
  .fill("short blonde bob haircut, in a sunny café");
await p.getByRole("dialog").getByRole("radio", { name: "2" }).click();
check(
  (await p
    .getByRole("dialog")
    .getByText(/^Estimate/)
    .isVisible()) &&
    (await p
      .getByRole("dialog")
      .getByText(/Varying hair/)
      .isVisible()),
  "the prompt dialog shows the price and the hint before Run",
);
await p.screenshot({ path: `${out}/2i-extras-prompt-dialog.png` });
await p.getByRole("button", { name: "Generate 2 images" }).click();
await p.waitForTimeout(1500);
const made = group("Full body").locator(".is-extra", { has: p.locator("img") });
check(
  (await made.count()) === 3 &&
    (await group("Full body").locator(".is-extra textarea").last().inputValue()) ===
      "full body, short blonde bob haircut, in a sunny café",
  "two prompt extras are made (mock) with the framing + text caption in the base's style",
);
await p.getByText("NSFW enabled").click();
await p.waitForTimeout(300);
check(await p.getByText("100 + 4 + 5").isVisible(), "count label 100 + 4 + 5 with NSFW");
await p.getByText("NSFW enabled").click();
await p.screenshot({ path: `${out}/2j-extras-added.png`, fullPage: true });

// ZIP import with the preview's vision model and sample ZIP (no core, no paid call).
await p.getByRole("radio", { name: "Import ZIP" }).click();
await p.waitForTimeout(300);
await p.locator('input[type="file"][accept*="zip"]').setInputFiles({
  name: "dataset.zip",
  mimeType: "application/zip",
  buffer: Buffer.from("PK"),
});
await p.getByText("14 images imported").first().waitFor({ timeout: 5000 });
check(await p.getByText("Use captions from the ZIP").isVisible(), "ZIP captions found");
check(
  (await p.locator(".dataset-item:not(.is-extra) textarea").first().inputValue()) ===
    "sample caption 1",
  "the old trigger word is dropped from ZIP captions",
);
await top();
await p.screenshot({ path: `${out}/2f-import-zip.png` });
await p.getByRole("button", { name: "Analyze 14 images" }).click();
await p.getByRole("button", { name: /Analyze 2 images/ }).waitFor({ timeout: 10000 });
check((await p.getByText(/refused this image/).count()) === 2, "refusals show at their image");
for (const g of ["Portrait", "Upper body", "Full body", "Other"])
  check(await p.getByRole("heading", { name: g }).isVisible(), `group ${g} is shown`);
await p.getByRole("button", { name: "Analyze 2 images" }).click();
await p.getByText(/Portraits \d+ · upper body/).waitFor();
await p.waitForTimeout(800);
check((await p.getByText(/refused this image/).count()) === 0, "a retry analyzes them again");
await top();
await p.screenshot({ path: `${out}/2g-import-analyzed.png` });
check(
  (await group("Other").locator(".is-extra").count()) === 0 &&
    (await group("Full body").locator(".is-extra").count()) === 3,
  "extras show in their group of the import too",
);
await group("Other").getByRole("button", { name: "Add", exact: true }).click();
check(
  await p.getByRole("menuitem", { name: "Generate from prompt…" }).isVisible(),
  'the import\'s groups (incl. Other) have the "+ Add" menu',
);
await p.screenshot({ path: `${out}/2k-import-extras-menu.png` });
await p.keyboard.press("Escape");

await p.getByRole("button", { name: "Next" }).click();
await p.waitForTimeout(800);
await p
  .getByRole("radio", { name: /RunPod/ })
  .first()
  .click();
await p.waitForTimeout(800);
await top();
await p.screenshot({ path: `${out}/3-where-to-train.png` });
check(
  await p.getByRole("radio", { name: "Fast" }).first().isVisible(),
  "presets replace raw steps",
);

await p.getByRole("button", { name: "Next" }).click();
await p.waitForTimeout(600);
await top();
await p.screenshot({ path: `${out}/4-review.png` });
check(await p.getByText("Cost limit").first().isVisible(), "review shows the cost limit");
check(
  await p.getByText("1 added image has no description of its own").isVisible(),
  "review warns about the added image without description",
);

await p.goto(`${base}/#/loras`);
await p.waitForTimeout(1200);
await p
  .getByRole("button", { name: /^Samples/ })
  .first()
  .click();
await p.waitForTimeout(800);
await p.screenshot({ path: `${out}/5-training-samples.png` });
check((await p.locator(".sample-grid img").count()) > 0, "samples show in the training list");

check(errors.length === 0, `no page errors ${errors.join(" | ")}`);
const shots = readdirSync(out).filter((f) => f.endsWith(".png"));
const sums = shots.map((f) =>
  createHash("md5")
    .update(readFileSync(`${out}/${f}`))
    .digest("hex"),
);
check(new Set(sums).size === shots.length, `${shots.length} screenshots, all different (md5)`);
await b.close();
