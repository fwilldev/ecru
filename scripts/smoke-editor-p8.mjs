// Editor Pro P8 smoke (WebKit, browser preview with stand-in results): AI edits respect the
// selection, guided model choice (Recommended group, "Show all compatible models", reason chips),
// the context rectangle, the pixel-preservation check per action × mask mode and 960 × 600. Usage:
// `pnpm exec vite --port 5658`, then
// `node scripts/smoke-editor-p8.mjs http://localhost:5658 docs/report-editor-pro/p8`.
/* global document, window */
import { webkit } from "playwright";

const [base = "http://localhost:5658", out = "."] = process.argv.slice(2);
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
const key = async (k) => {
  await p.locator(".edp").focus();
  await p.locator(".edp-stage").hover();
  await p.keyboard.press(k);
  await pause(200);
};
const bar = p.locator(".edp-ai");
const actionBox = () => bar.getByRole("combobox", { name: "AI action" });
const pickAction = async (name) => {
  await actionBox().click();
  await p.getByRole("option", { name, exact: true }).click();
  await pause(200);
};
const modelButton = () => bar.getByRole("button", { name: "Model" });
const menu = p.locator(".model-pop");
const rows = () => menu.locator(".model-row");
const rowNames = async () =>
  (await rows().locator(".menu-text").allInnerTexts()).map((s) => s.trim());
const groups = () => menu.locator("[cmdk-group-heading]").allInnerTexts();
const effect = () => bar.locator(".edp-ai-effect").innerText();
// Tags are upper-cased by CSS.
const menuHas = async (text) => (await menu.innerText()).toLowerCase().includes(text.toLowerCase());
const select = async (fx0, fy0, fx1, fy1) => {
  await key("m");
  const s = await stage();
  await drag(s.at(fx0, fy0), s.at(fx1, fy1));
};
const run = async () => {
  await bar.getByRole("button", { name: "Run" }).click();
  await p.waitForFunction(() => !document.querySelector(".edp-ai [aria-busy=true]"), null, {
    timeout: 15000,
  });
  await pause(900);
};

await p.goto(`${base}/#/library`);
await p.waitForFunction(() => !!window.ecruEditor);
await p.evaluate(() => localStorage.removeItem("editor.ai"));
const tile = p.locator(".tile:has(.tile-media img)").nth(4);
await tile.waitFor({ timeout: 20000 });
await tile.click();
await p.keyboard.press("e");
await p.locator(".edp-stage").waitFor({ timeout: 15000 });
await pause(1200);

/* 1. Without a selection: Edit image on the whole image */
check((await actionBox().innerText()).includes("Edit image"), "no selection: Edit image");
check((await effect()).includes("whole image"), `effect line: ${await effect()}`);
await shot("5-edit-image-no-selection");

/* 2. A selection: Edit selection by default, Recommended group with reason chips */
await select(0.3, 0.3, 0.55, 0.6);
check((await actionBox().innerText()).includes("Edit selection"), "selection: Edit selection");
check((await effect()).startsWith("Only the selected area changes"), `effect: ${await effect()}`);
check(
  (await bar.getByRole("textbox", { name: "Prompt" }).getAttribute("placeholder")).includes(
    "Remove these plants",
  ),
  "command placeholder",
);
const ctx = p.locator(".edp-ai-context");
check((await ctx.count()) === 1, "context rectangle on the stage");
await modelButton().click();
await pause(300);
const editRec = await rowNames();
check(
  (await groups()).some((g) => /^recommended$/i.test(g.trim())),
  `Recommended group (${(await groups()).join(", ")})`,
);
check(await menuHas("Follows instructions"), "reason chip 'Follows instructions'");
check(
  !editRec.some((n) => /Fill/.test(n)),
  `Edit selection lists no inpaint model (${editRec.join("; ")})`,
);
await shot("1-edit-selection-recommended");

/* 3. The switch shows every compatible model (still no inpaint model) and is remembered */
const sw = menu.getByRole("switch", { name: "Show all compatible models" });
await sw.click();
await pause(300);
const editAll = await rowNames();
check(editAll.length >= editRec.length, `switch on: ${editAll.length} vs ${editRec.length} rows`);
check(!editAll.some((n) => /Fill/.test(n)), "still no inpaint model with the switch on");
check(
  (await p.evaluate(() => localStorage.getItem("editor.ai"))).includes('"showAll":true'),
  "switch remembered",
);
await shot("2-show-all-on");
await sw.click();
await pause(200);
await p.keyboard.press("Escape");

/* 4. Fill selection: inpaint models first, instruction models after */
await pickAction("Fill selection");
check(
  (await bar.getByRole("textbox", { name: "Prompt" }).getAttribute("placeholder")).includes(
    "Describe what should appear",
  ),
  "description placeholder",
);
await modelButton().click();
await pause(300);
const fillRec = await rowNames();
check(/Fill/.test(fillRec[0] ?? ""), `Fill starts with an inpaint model (${fillRec.join("; ")})`);
check(await menuHas("Needs a description"), "reason chip 'Needs a description'");
await shot("3-fill-selection");
await p.keyboard.press("Escape");

/* 5. Remove: local / erasers first, no inpaint model */
await pickAction("Remove");
await modelButton().click();
await pause(300);
const removeRec = await rowNames();
check(
  !removeRec.some((n) => /Fill \[|Fill LoRA/.test(n)),
  `Remove lists no inpaint model (${removeRec.join("; ")})`,
);
check(await menuHas("No prompt"), "reason chip 'No prompt'");
await shot("4-remove");
await p.keyboard.press("Escape");

/* 6. The context rectangle encloses the selection */
await pickAction("Edit selection");
const sel = await p.evaluate(() => {
  const s = window.ecruEditor.state();
  let x0 = s.sel.w,
    y0 = s.sel.h,
    x1 = 0,
    y1 = 0;
  for (let y = 0; y < s.sel.h; y++)
    for (let x = 0; x < s.sel.w; x++)
      if (s.sel.data[y * s.sel.w + x]) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
  return { x0, y0, x1, y1 };
});
const box = await ctx.boundingBox();
const st = await p.locator(".edp-stage").boundingBox();
const css = await p.evaluate(
  ([s, stg]) => {
    const e = window.ecruEditor;
    const v = e.state();
    const D = { w: v.doc.width, h: v.doc.height };
    const a = e.docToCss(v.view, D, stg, s.x0, s.y0);
    const z = e.docToCss(v.view, D, stg, s.x1, s.y1);
    return { a, z };
  },
  [sel, { w: st.width, h: st.height }],
);
check(
  box.x <= st.x + css.a[0] + 1 &&
    box.y <= st.y + css.a[1] + 1 &&
    box.x + box.width >= st.x + css.z[0] - 1 &&
    box.y + box.height >= st.y + css.z[1] - 1,
  "context rectangle encloses the selection",
);
await shot("6-context-rectangle");

/* 7. Run Edit selection: only the selected area changes (stand-in result) */
await bar.getByRole("textbox", { name: "Prompt" }).fill("Remove these plants");
await run();
const names = await p.locator(".edp-layer-name").allInnerTexts();
check(names[0] === "Remove these plants", `Edit selection adds a layer (${names[0]})`);
const strip = p.locator(".edp-variants");
if (await strip.isVisible()) await strip.getByRole("button", { name: "Accept" }).click();
await pause(200);

/* 8. Pixel preservation per action × mask mode (real compositor, stand-ins change every pixel) */
const rowsPx = await p.evaluate(() => window.ecruEditor.preserve());
for (const r of rowsPx)
  check(
    r.changedOutside === 0 && r.changedInside > 0,
    `${r.action} × ${r.mode}: ${r.changedInside} px changed inside, ${r.changedOutside} outside`,
  );

/* 9. Deselect: Edit image again, no rectangle */
await key("Meta+d");
check((await actionBox().innerText()).includes("Edit image"), "deselected: Edit image");
check((await ctx.count()) === 0, "no context rectangle without a selection");

/* 10. 960 × 600 with a selection */
await p.setViewportSize({ width: 960, height: 600 });
await pause(600);
await select(0.35, 0.3, 0.6, 0.55);
const barBox = await bar.boundingBox();
const stBox = await p.locator(".edp-stage").boundingBox();
check(
  barBox.y + barBox.height <= stBox.y + stBox.height + 1 && barBox.x >= stBox.x - 1,
  "AI bar inside the stage at 960 × 600",
);
await shot("7-960x600");

check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
await b.close();
