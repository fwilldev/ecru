/* global document */
// Screenshots of the LoRA wizard (base model, shot list, where to train, review) and the training
// list with samples, in WebKit against the browser preview (src/loras/mock.ts; not the app). Usage:
// `pnpm dev --port 5391` in one shell, then `node scripts/smoke-lora-wizard.mjs http://localhost:5391 <dir>`.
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
await b.close();
