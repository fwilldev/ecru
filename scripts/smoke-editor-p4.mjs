// Editor Pro P4 smoke (WebKit, browser preview): Editor page and P4 tools, with screenshots.
// Usage: `pnpm exec vite --port 5653`, then
// `node scripts/smoke-editor-p4.mjs http://localhost:5653 docs/report-editor-pro/p4`.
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
const drag = async (from, to, steps = 12, mods = []) => {
  for (const m of mods) await p.keyboard.down(m);
  await p.mouse.move(...from);
  await p.mouse.down();
  await p.mouse.move(...to, { steps });
  await p.mouse.up();
  for (const m of mods) await p.keyboard.up(m);
  await pause(300);
};
const state = () => p.evaluate(() => window.ecruEditor?.state());
const history = async () => (await state()).history.map((h) => h.label);
const lastLabel = async () => (await history()).at(-1);
const layerNames = () => p.locator(".edp-layer-name").allInnerTexts();
const activeLayer = () =>
  p.evaluate(() => {
    const s = window.ecruEditor?.state();
    const find = (ls) => {
      for (const l of ls) {
        if (l.id === s.active) return l;
        if (l.kind === "group") {
          const r = find(l.children);
          if (r) return r;
        }
      }
      return null;
    };
    return find(s.doc.layers);
  });
const probe = (x, y, w, h) =>
  p.evaluate(
    ([x, y, w, h]) => {
      const gl = document.querySelector(".edp-gl canvas");
      const c = document.createElement("canvas");
      c.width = gl.width;
      c.height = gl.height;
      const g = c.getContext("2d");
      g.drawImage(gl, 0, 0);
      const d = g.getImageData(
        x * c.width,
        y * c.height,
        Math.max(1, w * c.width),
        Math.max(1, h * c.height),
      ).data;
      let r = 0;
      let gg = 0;
      let bb = 0;
      const n = d.length / 4;
      for (let i = 0; i < d.length; i += 4) {
        r += d[i];
        gg += d[i + 1];
        bb += d[i + 2];
      }
      return [r / n, gg / n, bb / n];
    },
    [x, y, w, h],
  );
const tool = async (key) => {
  // Keys reach the editor only with focus inside it (a closed dialog may have taken it).
  await p.locator(".edp").focus();
  await p.locator(".edp-stage").hover();
  await p.keyboard.press(key);
  await pause(200);
};
const opts = p.locator(".edp-options");
const slot = async (name) => {
  await opts.getByRole("combobox", { name: "Tool in this group" }).click();
  await p.getByRole("option", { name }).click();
  await p
    .locator("[role=listbox]")
    .waitFor({ state: "detached" })
    .catch(() => undefined);
  await pause(300);
};

/* 1. The Editor page in the main navigation */
await p.goto(`${base}/#/library`);
await p.locator(".tile:has(.tile-media img)").first().waitFor({ timeout: 20000 });
await p.getByRole("link", { name: "Editor", exact: true }).click();
await p.getByRole("heading", { name: "Continue editing" }).waitFor({ timeout: 10000 });
check(p.url().endsWith("#/editor"), "Editor tab opens #/editor");
for (const t of ["Open image", "New blank canvas", "Open a PSD"])
  check(await p.getByRole("heading", { name: t }).isVisible(), `home card "${t}"`);
await pause(800);
await shot("1-editor-home-empty");

/* 2. New blank canvas (Story preset, colour) */
await p.getByRole("combobox", { name: "Canvas size" }).click();
await p.getByRole("option", { name: /^Story/ }).click();
await p.getByRole("combobox", { name: "Background" }).click();
await p.getByRole("option", { name: "Colour" }).click();
await p.getByRole("button", { name: "Create canvas" }).click();
await p.locator(".edp-stage").waitFor({ timeout: 15000 });
await pause(1000);
let s0 = await state();
check(s0.doc.width === 1080 && s0.doc.height === 1920, "blank canvas 1080 × 1920");
check((await layerNames()).length === 1, "one pixel layer");
{
  const st = await stage();
  await tool("b");
  await drag(st.at(0.4, 0.3), st.at(0.6, 0.5));
}
await shot("2-blank-canvas");
await p.getByRole("button", { name: "Close", exact: true }).click();
await p.getByRole("button", { name: "Keep draft" }).click();
await pause(1500);
check((await p.locator(".edh-doc").count()) === 1, "the draft is listed under Continue editing");
check((await p.locator(".edh-thumb img").count()) === 1, "the draft has a thumbnail");
await p.getByRole("button", { name: "Duplicate" }).first().click();
await pause(600);
check((await p.locator(".edh-doc").count()) === 2, "duplicate adds a second document");
await p.getByRole("button", { name: "Delete" }).first().click();
await p.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
await pause(600);
check((await p.locator(".edh-doc").count()) === 1, "delete removes one");
await shot("3-editor-home-drafts");

/* 3. Open image › From library */
await p.getByRole("button", { name: "From library" }).click();
await p.getByRole("dialog").locator("img").nth(3).click();
const pickBtn = p.getByRole("dialog").getByRole("button", { name: /^(Use|Add|Choose|Pick)/ });
if (await pickBtn.count()) await pickBtn.first().click();
await p.locator(".edp-stage").waitFor({ timeout: 15000 });
await pause(1500);
s0 = await state();
check(!!s0 && s0.doc.layers[0].kind === "raster", "library image opens in the editor");
const s = await stage();

/* 4. Clone stamp: Alt-click a source, then paint */
await tool("s");
check((await state()).tool === "clone", "S picks the clone stamp");
await drag(s.at(0.5, 0.5), s.at(0.62, 0.55));
check((await lastLabel()) !== "clone", "no clone before a source is set");
await p.keyboard.down("Alt");
await p.mouse.click(...s.at(0.3, 0.3));
await p.keyboard.up("Alt");
await pause(200);
check(!!(await state()).clone.src, "Alt-click sets the clone source");
await drag(s.at(0.5, 0.5), s.at(0.62, 0.55));
check((await lastLabel()) === "clone", "clone stroke is one undo step");
await shot("4-clone");

/* 5. Healing brush, dodge, sponge, blur, smudge */
await tool("j");
check((await state()).tool === "heal", "J picks the healing brush");
await drag(s.at(0.55, 0.6), s.at(0.65, 0.62));
check((await lastLabel()) === "heal", "heal stroke");
await tool("Shift+o");
check((await state()).tool === "dodge", "Shift+O picks dodge");
const beforeDodge = await probe(0.4, 0.4, 0.04, 0.04);
await opts.getByRole("radio", { name: "Highlights" }).click();
await opts.getByRole("radio", { name: "Midtones" }).click();
await drag(s.at(0.36, 0.42), s.at(0.46, 0.42), 8);
const afterDodge = await probe(0.4, 0.4, 0.04, 0.04);
check(
  afterDodge[0] + afterDodge[1] + afterDodge[2] > beforeDodge[0] + beforeDodge[1] + beforeDodge[2],
  `dodge brightens (${beforeDodge.map(Math.round)} → ${afterDodge.map(Math.round)})`,
);
await slot("Sponge");
check((await state()).tool === "sponge", "slot switch to sponge");
await drag(s.at(0.3, 0.7), s.at(0.4, 0.72));
await shot("5-dodge-sponge");
await tool("Shift+r");
check((await state()).tool === "blur", "Shift+R picks the blur brush");
await drag(s.at(0.6, 0.3), s.at(0.7, 0.32));
await slot("Smudge");
await drag(s.at(0.6, 0.4), s.at(0.7, 0.45));
check((await lastLabel()) === "smudge", "smudge stroke");
check(
  (await p.locator(".edp-tools button[aria-pressed=true]").getAttribute("aria-label")) === "Smudge",
  "the toolbar slot shows the tool in use",
);

/* 6. Spot removal: offers the local model, then removes the spot as its own layer */
await tool("s");
await slot("Spot removal");
check(
  (await opts.innerText()).includes("Spot removal uses the local Remove model"),
  "spot asks for the model",
);
await shot("6-spot-needs-model");
await opts.getByRole("button", { name: /^Download / }).click();
await opts.getByText("Paint over a spot").waitFor({ timeout: 15000 });
await drag(s.at(0.45, 0.45), s.at(0.5, 0.48), 6);
await p.waitForFunction(
  () => window.ecruEditor?.state()?.history.at(-1)?.label !== "smudge",
  null,
  {
    timeout: 15000,
  },
);
await pause(800);
check((await layerNames()).includes("Spot removal"), "spot removal adds a layer");
await shot("7-spot-removed");

/* 7. Liquify on a pixel layer */
await p.locator(".edp-layer-name", { hasText: /./ }).last().click();
await tool("Meta+Shift+x");
check((await state()).tool === "liquify", "⌘⇧X picks liquify");
await drag(s.at(0.4, 0.5), s.at(0.5, 0.5), 10);
const liq = await activeLayer();
check(!!liq?.liquify, "liquify stores a displacement field on the layer");
await opts.getByRole("radio", { name: "Bloat" }).click();
await drag(s.at(0.6, 0.6), s.at(0.6, 0.6), 1);
await shot("8-liquify");
check((await opts.innerText()).includes("Remove liquify"), "liquified layer offers Remove liquify");
await tool("b");
check(
  (await opts.innerText()).includes("distorted or liquified"),
  "painting on a liquified layer asks to rasterize",
);

/* 8. Text layer with effects (drop shadow, stroke) */
await tool("t");
await p.mouse.click(...s.at(0.3, 0.2));
await pause(600);
const fx = p.locator(".edp-props section", { hasText: "Effects" });
await fx.getByRole("button", { name: "Add effect" }).click();
await p.getByRole("menuitem", { name: "Drop shadow" }).click();
await fx.getByRole("button", { name: "Add effect" }).click();
await p.getByRole("menuitem", { name: "Stroke" }).click();
await pause(600);
const txt = await activeLayer();
check(
  txt?.kind === "text" && txt.effects?.map((e) => e.type).join() === "drop_shadow,stroke",
  "text layer carries drop shadow and stroke",
);
await shot("9-effects");

/* 9. Perspective with the move tool */
await tool("v");
await opts.getByRole("radio", { name: "Perspective" }).click();
const box = await p
  .evaluate(() => {
    const s = window.ecruEditor.state();
    const l = s.doc.layers.find((x) => x.id === s.active);
    const b = { w: l.frame.w, h: l.frame.h };
    return {
      tl: window.ecruEditor.docToCss(s.view, { w: s.doc.width, h: s.doc.height }, null, 0, 0),
      b,
    };
  })
  .catch(() => null);
void box;
// Drag the top-right handle of the text layer's box (its corner sits at the canvas corner).
const handle = await p.evaluate(() => {
  const s = window.ecruEditor.state();
  const el = document.querySelector(".edp-stage").getBoundingClientRect();
  const [x, y] = window.ecruEditor.docToCss(
    s.view,
    { w: s.doc.width, h: s.doc.height },
    { w: el.width, h: el.height },
    s.doc.width,
    0,
  );
  return [el.x + x, el.y + y];
});
await drag(handle, [handle[0] - 80, handle[1]], 8);
check(!!(await activeLayer())?.transform.quad, "perspective drag stores a quad");
await shot("10-perspective");
await opts.getByRole("radio", { name: "Scale" }).click();

/* 10. Rulers, guides and grid */
await p.getByRole("button", { name: "View", exact: true }).click();
await p.getByRole("menuitem", { name: "Show rulers" }).click();
await p.getByRole("button", { name: "View", exact: true }).click();
await p.getByRole("menuitem", { name: "Grid 64 px" }).click();
const el = await p.locator(".edp-stage").boundingBox();
await drag([el.x + 200, el.y + 8], [el.x + 200, el.y + el.height * 0.5], 10);
check((await state()).doc.guides?.length === 1, "dragging from the ruler adds a guide");
check((await state()).grid.show, "grid shown");
await shot("11-rulers-guides-grid");

/* 11. Align: three duplicates, distribute and align left */
await p
  .locator(".edp-layer-name", { hasText: "Spot removal" })
  .click()
  .catch(() => undefined);
await p.keyboard.press("Meta+j");
await p.keyboard.press("Meta+j");
await pause(300);
const names = await layerNames();
const xs = async () =>
  p.evaluate(() => {
    const s = window.ecruEditor.state();
    return s.doc.layers
      .filter((l) => s.picked.includes(l.id))
      .map((l) => Math.round(l.transform.x));
  });
await p.locator(".edp-layer-name").nth(0).click();
await p
  .locator(".edp-layer-name")
  .nth(1)
  .click({ modifiers: ["Meta"] });
await p
  .locator(".edp-layer-name")
  .nth(2)
  .click({ modifiers: ["Meta"] });
await p.keyboard.press("ArrowRight");
await opts.getByRole("button", { name: "Align left edges" }).click();
await pause(300);
const left = await xs();
check(left.length === 3 && new Set(left).size === 1, `align left lines up three layers (${left})`);
void names;
await shot("12-align");

/* 12. Adjustment preset */
await p.getByRole("button", { name: "Add layer" }).click();
await p.getByRole("menuitem", { name: "Curves" }).click();
await pause(400);
await p.getByRole("button", { name: "Save current as preset…" }).click();
await p.getByRole("textbox", { name: "Preset name" }).fill("Soft curve");
await p.getByRole("dialog").getByRole("button", { name: "Save preset" }).click();
await pause(300);
check(await p.locator(".edp-chip-x", { hasText: "Soft curve" }).isVisible(), "curves preset saved");
await shot("13-preset");

/* 13. AI preset in the prompt bar */
await p.locator(".edp-ai").getByRole("button", { name: "Presets" }).click();
await p.getByRole("menuitem", { name: "Save current as preset…" }).click();
await p.getByRole("textbox", { name: "Preset name" }).fill("My edit");
await p.getByRole("dialog").getByRole("button", { name: "Save preset" }).click();
await pause(300);
await p.locator(".edp-ai").getByRole("button", { name: "Presets" }).click();
check(
  await p.getByRole("menuitem", { name: "My edit", exact: true }).isVisible(),
  "AI preset listed",
);
await p.keyboard.press("Escape");

/* 14. Export dialog and PSD round trip */
await p.getByRole("button", { name: "Image", exact: true }).click();
await p.getByRole("menuitem", { name: "Export…" }).click();
await p.getByRole("dialog").getByRole("radio", { name: "JPEG" }).click();
await shot("14-export-jpeg");
await p.getByRole("dialog").getByRole("radio", { name: "PSD (layers)" }).click();
await shot("15-export-psd");
await p.keyboard.press("Escape");
const psd = await p.evaluate(() => window.ecruEditor.psd());
const kinds = psd.layers.map((l) => l.kind);
check(psd.bytes > 1000, `PSD written (${psd.bytes} bytes)`);
check(kinds.includes("adjustment"), "curves survives as an adjustment layer");
check(
  psd.layers.some((l) => l.effects.join() === "drop_shadow,stroke"),
  "text effects survive the round trip",
);
check(
  psd.lost.includes("text") && psd.lost.includes("warp"),
  `PSD reports what it cannot keep (${psd.lost})`,
);
console.log(JSON.stringify(psd.layers));

/* 15. Batch dialog */
await p.getByRole("button", { name: "Image", exact: true }).click();
await p.getByRole("menuitem", { name: "Batch apply adjustments…" }).click();
await p.getByRole("dialog").getByRole("button", { name: "Add images" }).click();
await p.getByRole("dialog").last().locator("img").nth(1).click();
const addBtn = p
  .getByRole("dialog")
  .last()
  .getByRole("button", { name: /^(Use|Add|Choose|Pick)/ });
if (await addBtn.count()) await addBtn.first().click();
await pause(400);
await shot("16-batch");
await p
  .getByRole("dialog")
  .getByRole("button", { name: /^Apply to/ })
  .click();
await p.waitForFunction(() => !document.querySelector(".edp-batch .spin"), null, {
  timeout: 20000,
});
await pause(400);
check(
  (await p.locator(".edp-batch-item svg[aria-label=Done]").count()) === 1,
  "batch renders the image",
);
await shot("16b-batch-done");
// The first Esc may only leave the result toast.
for (let i = 0; i < 3 && (await p.locator(".edp-batch").count()); i++) {
  await p.keyboard.press("Escape");
  await pause(300);
}

/* 16. Minimum window */
await p.setViewportSize({ width: 960, height: 600 });
await pause(600);
await tool("j");
check((await state()).tool === "heal", "J picks the healing brush at 960 × 600");
await shot("17-960x600-retouch");
const tb = await p.locator(".edp-tools").boundingBox();
check(tb.y + tb.height <= 600, "toolbar fits at 960 × 600");
await tool("v");
check((await state()).tool === "move", "V picks the move tool at 960 × 600");
await shot("18-960x600-move");
await p.getByRole("button", { name: "Close", exact: true }).click();
await p.getByRole("button", { name: "Keep draft" }).click();
await pause(1500);
await shot("19-960x600-home");
const nav = await p.locator("nav.tabs").boundingBox();
check(!!nav && nav.x + nav.width <= 960, "navigation fits at 960 px");

check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
await b.close();
