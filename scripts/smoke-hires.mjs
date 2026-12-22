// Hires smoke in WebKit against the browser preview (sample data, mock chat; nothing paid): dialog,
// Composer toggle, Tools page, chat plan step, a small-max refiner, generator refine; screenshots.
// Usage: `pnpm exec vite --port 5642`, then
// `node scripts/smoke-hires.mjs http://localhost:5642 smoke-shots/hires`.
import { webkit } from "playwright";

const [base = "http://localhost:5642", out = "."] = process.argv.slice(2);
const b = await webkit.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 });
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const check = (ok, what) => {
  console.log(`${ok ? "ok" : "FAIL"}: ${what}`);
  if (!ok) process.exitCode = 1;
};

/* 1. Asset actions → Hires… (the Inspector's menu has the asset menu's items; WebKit headless opens
   no right-click menu) */
await p.goto(`${base}/#/library`);
const tile = p.locator(".tile:has(.tile-media img)").nth(4);
await tile.waitFor({ timeout: 20000 });
await tile.click();
await p.locator(".insp-more").first().click();
await p.getByRole("menuitem", { name: "Hires…" }).click();
const dialog = p.getByRole("dialog");
await dialog.waitFor();
await p.waitForTimeout(400);
check(await dialog.getByText("Refiner", { exact: true }).isVisible(), "dialog shows the refiner");
check(await dialog.getByText("2304 · standard").isVisible(), "dialog offers 2304 standard");
check(await dialog.getByRole("button", { name: "Run hires" }).isEnabled(), "Run is enabled");
// A refiner whose output reaches the target is preselected (8192×4608 needs more than Krea's 2k).
check(!/None · upscale only/.test(await dialog.innerText()), "a refiner is preselected");
check(/≈ \$/.test(await dialog.innerText()), "price for both steps before Run");
await p.screenshot({ path: `${out}/1-dialog-asset-menu.png` });
await p.keyboard.press("Escape");

/* 2. Composer toggle + chip */
await p.goto(`${base}/#/studio`);
await p
  .getByRole("radio", { name: "Image" })
  .or(p.getByRole("button", { name: "Image" }))
  .first()
  .click();
const toggle = p.getByText("Hires after generation");
await toggle.waitFor({ timeout: 20000 });
await toggle.click();
const chip = p.getByRole("button", { name: "Hires settings" });
await chip.waitFor();
check(/2304 px/.test(await chip.innerText()), "chip names refiner and size");
await p.screenshot({ path: `${out}/2-composer-toggle.png` });
await chip.click();
await p.locator(".hires-popover").waitFor();
await p.waitForTimeout(300);
check(
  (await p.locator(".hires-popover").getByRole("button", { name: "Run hires" }).count()) === 0,
  "the Composer popover has no Run button",
);
await p.screenshot({ path: `${out}/3-composer-settings.png` });
await p.keyboard.press("Escape");

/* 3. Tools page */
await p.goto(`${base}/#/tools`);
await p.getByRole("button", { name: "Hires", exact: true }).first().click();
await p.getByRole("button", { name: "From library" }).first().click();
await p.locator(".picker-cell").first().click();
await p.waitForTimeout(400);
check(await p.getByRole("button", { name: "Run hires" }).isEnabled(), "Tools: Run after picking");
await p.getByText("Advanced", { exact: true }).click();
await p.waitForTimeout(300);
check(await p.getByText("Prompt", { exact: true }).isVisible(), "Tools: advanced fields open");
await p.screenshot({ path: `${out}/4-tools-hires.png` });

/* 4. Chat plan step */
await p.goto(`${base}/#/chat`);
await p.getByRole("textbox", { name: "Message" }).waitFor();
await p.getByRole("textbox", { name: "Message" }).fill("Mach das in Hires");
await p.keyboard.press("Enter");
const card = p.locator(".plan-card").last();
await card.waitFor({ timeout: 20000 });
await p.waitForTimeout(1500);
check(/Hires/.test(await card.innerText()), "plan card shows a hires step");
await p.screenshot({ path: `${out}/5-chat-plan-step.png` });

/* 5. A refiner below the target: selectable, the run stops at its max */
const openDialogOn = async (name) => {
  await p.goto(`${base}/#/library`);
  // The Inspector of an earlier pick stays open over the grid.
  await p.keyboard.press("Escape");
  await p.waitForTimeout(300);
  const t = p
    .locator(".tile:has(.tile-media img)", { has: p.locator(".tile-name", { hasText: name }) })
    .first();
  await t.waitFor({ timeout: 20000 });
  await t.click();
  await p.waitForTimeout(400);
  // The action is a head button when it fits, else in the More menu.
  const direct = p.locator(".insp-actions, [class*=insp]").getByRole("button", { name: "Hires…" });
  if (
    await direct
      .first()
      .isVisible()
      .catch(() => false)
  )
    await direct.first().click();
  else {
    await p.locator(".insp-more:visible").first().click();
    await p.getByRole("menuitem", { name: "Hires…" }).click();
  }
  await p.getByRole("dialog", { name: /Hires/ }).waitFor();
  await p.waitForTimeout(400);
};
await openDialogOn("Seedream 4");
await p.getByRole("dialog").getByLabel("Refiner").click();
await p.getByText("SDXL checkpoint", { exact: true }).first().click();
await p.keyboard.press("Escape");
await p.waitForTimeout(400);
const small = p.getByRole("dialog");
check(/Max \d+ px/.test(await small.innerText()), "small-max refiner shows its max");
await p.screenshot({ path: `${out}/6-small-max-clamped.png` });
await p.keyboard.press("Escape");

/* 6. Refine with the generator (Seedream 4 edits, no strength) */
await openDialogOn("Seedream 4");
const gen = p.getByText("Refine with the generator (Seedream 4)");
check(await gen.isVisible(), "generator refine offered for a Seedream image");
await gen.click();
await p.waitForTimeout(300);
const g = p.getByRole("dialog");
check(/No strength control/.test(await g.innerText()), "generator note");
check(!(await g.getByText("Denoise", { exact: true }).count()), "no denoise for the generator");
await p.screenshot({ path: `${out}/7-generator-refine.png` });
await p.keyboard.press("Escape");

check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
await b.close();
