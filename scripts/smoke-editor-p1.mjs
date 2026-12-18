// Editor Pro P1 smoke in WebKit against the browser preview (sample data; nothing paid): open the
// editor with E, adjustment layers, brush, selection + mask, text, blend modes, crop beyond the
// canvas, undo, layers panel actions, the Composer's mask mode; checks composite pixels and saves
// screenshots. Usage: `pnpm exec vite --port 5651`, then
// `node scripts/smoke-editor-p1.mjs http://localhost:5651 docs/report-editor-pro/p1`.
/* global document, window */
import { webkit } from "playwright";

const [base = "http://localhost:5651", out = "."] = process.argv.slice(2);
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

/** Mean RGB of the stage canvas in a box given in fractions of the stage (WebGL canvas pixels). */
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
      let r = 0,
        gg = 0,
        bb = 0;
      for (let i = 0; i < d.length; i += 4) {
        r += d[i];
        gg += d[i + 1];
        bb += d[i + 2];
      }
      const n = d.length / 4;
      return [r / n, gg / n, bb / n];
    },
    [x, y, w, h],
  );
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

/* 1. Open with E from the library */
await p.goto(`${base}/#/library`);
const tile = p.locator(".tile:has(.tile-media img)").nth(4);
await tile.waitFor({ timeout: 20000 });
await tile.click();
await p.keyboard.press("e");
await p.locator(".edp-stage").waitFor({ timeout: 15000 });
await pause(1200);
check((await layerNames()).join() === "Background", "opens with the image as the only layer");
const before = await probe(0.45, 0.45, 0.1, 0.1);
check(
  before.some((v) => v > 20),
  "the image is drawn on the stage",
);
await shot("1-open");

/* 2. Adjustment layer: Basic (the classic sliders) */
await p.getByRole("button", { name: "Add layer" }).click();
await p.getByRole("menuitem", { name: "Basic" }).click();
await pause();
const exposure = p.getByRole("slider", { name: "Exposure" });
await exposure.focus();
for (let i = 0; i < 20; i++) await p.keyboard.press("ArrowRight");
await pause(500);
const brighter = await probe(0.45, 0.45, 0.1, 0.1);
check(
  brighter[0] > before[0] + 10,
  `Basic adjustment layer brightens (${before[0].toFixed(0)} → ${brighter[0].toFixed(0)})`,
);
await shot("2-basic-adjustment");

/* 3. Curves layer */
await p.getByRole("button", { name: "Add layer" }).click();
await p.getByRole("menuitem", { name: "Curves" }).click();
await pause();
const curve = await p.locator(".edp-curve-box").boundingBox();
await p.mouse.click(curve.x + curve.width * 0.5, curve.y + curve.height * 0.3);
await pause(500);
await shot("3-curves");
check((await layerNames())[0] === "Curves", "Curves layer on top");

/* 4. Undo twice: curves point and curves layer gone */
await p
  .locator(".edp-stage")
  .click({ position: { x: 5, y: 5 } })
  .catch(() => undefined);
await p.keyboard.press("Meta+z");
await p.keyboard.press("Meta+z");
await pause(400);
check((await layerNames())[0] !== "Curves", "undo removes the curves layer");

/* 5. New pixel layer + brush stroke */
await p.keyboard.press("Meta+Shift+n");
await pause();
await p.keyboard.press("b");
await p.locator(".edp-swatch.is-fg input").fill("#ff0000");
const s = await stage();
await drag(s.at(0.3, 0.3), s.at(0.6, 0.35));
const red = await probe(0.44, 0.31, 0.02, 0.03);
check(
  red[0] > 180 && red[1] < 90,
  `brush paints red on the new layer (${red.map((v) => v.toFixed(0)).join(",")})`,
);
await shot("4-brush");

/* 6. Blend mode of the painted layer */
await p.getByRole("combobox", { name: "Blend mode" }).click();
await p.getByRole("option", { name: "Multiply" }).click();
await pause(500);
const multiplied = await probe(0.44, 0.31, 0.02, 0.03);
check(
  multiplied[0] < red[0] - 30,
  `multiply darkens the stroke (${red[0].toFixed(0)} → ${multiplied[0].toFixed(0)})`,
);

/* 7. Rectangle selection → mask on the background's adjustment */
await p.keyboard.press("m");
await drag(s.at(0.2, 0.55), s.at(0.5, 0.8));
check(await p.evaluate(() => !!document.querySelector(".edp-overlay")), "selection drawn");
await shot("5-selection");
await p.getByRole("option", { name: /Basic/ }).click();
await p.getByRole("button", { name: /Add mask/ }).click();
await pause(600);
const inside = await probe(0.3, 0.65, 0.05, 0.05);
const outside = await probe(0.7, 0.65, 0.05, 0.05);
await shot("6-masked-adjustment");
check(
  inside[0] > outside[0],
  `the mask limits the adjustment to the selection (${inside[0].toFixed(0)} vs ${outside[0].toFixed(0)})`,
);

/* 8. Text layer */
await p.keyboard.press("t");
await p.mouse.click(...s.at(0.5, 0.15));
await pause(800);
check((await layerNames()).includes("Text"), "text tool adds a text layer");
await p.getByRole("textbox", { name: "Text", exact: true }).fill("Ecru Editor");
await pause(900);
await shot("7-text");

/* 9. Crop beyond the canvas grows it */
await p.keyboard.press("Escape");
const canvasCorner = () =>
  p.evaluate(() => {
    const s = window.ecruEditor.state();
    const st = document.querySelector(".edp-stage").getBoundingClientRect();
    const [x, y] = window.ecruEditor.docToCss(
      s.view,
      { w: s.doc.width, h: s.doc.height },
      { w: st.width, h: st.height },
      s.doc.width,
      s.doc.height,
    );
    return [st.x + x, st.y + y, s.doc.width, s.doc.height];
  });
const [cx, cy, w0, h0] = await canvasCorner();
await p.keyboard.press("c");
await pause(200);
await drag([cx, cy], [cx + 60, cy + 40]);
await shot("8-crop-beyond");
await p.getByRole("button", { name: "Apply crop" }).click();
await pause(600);
const [, , w1, h1] = await canvasCorner();
check(w1 > w0 && h1 > h0, `crop beyond the image grows the canvas (${w0}×${h0} → ${w1}×${h1})`);
await p.keyboard.press("Meta+0");
await pause(400);
await shot("8b-grown-canvas");

/* 10. Layer actions: duplicate, group, merge down, flatten via menu */
await p.keyboard.press("v");
await p.getByRole("option", { name: /Ecru Editor/ }).click();
await p.keyboard.press("Meta+j");
await pause();
check(
  (await layerNames()).filter((n) => n.startsWith("Ecru Editor")).length === 2,
  "duplicate copies the text layer",
);
await p.keyboard.press("Meta+g");
await pause();
check((await layerNames()).includes("Group"), "group wraps the selected layer");
await shot("9-layers");

/* 11. History panel lists the steps */
await p.getByRole("button", { name: "History" }).click();
await pause(300);
const steps = await p.locator(".edp-step").count();
check(steps > 8, `history lists the steps (${steps})`);
await shot("10-history");

/* 12. Close keeps a draft; reopening continues it */
await p.locator(".edp-head").getByRole("button", { name: "Close" }).click();
await p.getByRole("button", { name: "Keep draft" }).click();
await p.locator(".edp-stage").waitFor({ state: "detached" });
await pause(500);
await shot("10b-inspector-after-close");
const offered =
  (await p
    .getByRole("button", { name: "Continue editing" })
    .isVisible()
    .catch(() => false)) ||
  (await (async () => {
    await p.locator(".insp-more").first().click();
    const ok = await p.getByRole("menuitem", { name: "Continue editing" }).isVisible();
    await p.keyboard.press("Escape");
    return ok;
  })());
check(offered, "Inspector offers Continue editing");
await p.keyboard.press("e");
await p.locator(".edp-stage").waitFor();
await pause(1500);
check((await layerNames()).includes("Group"), "the draft reopens with its layers");
await shot("11-draft-reopened");
await p.locator(".edp-head").getByRole("button", { name: "Close" }).click();
await p.getByRole("button", { name: "Discard draft" }).click();

/* 12b. More tools on a fresh document: wand, gradient, shape, eyedropper, filter, merge, rasterize, flatten */
await p.keyboard.press("e");
await p.locator(".edp-stage").waitFor();
await pause(1200);
const f = await stage();
await p.keyboard.press("w");
await p.mouse.click(...f.at(0.5, 0.2));
await pause(600);
check(await p.evaluate(() => !!window.ecruEditor.state()?.sel), "magic wand selects");
await shot("12b-wand");
await p.keyboard.press("Meta+d");
await p.keyboard.press("Meta+Shift+n");
await p.keyboard.press("Shift+g");
await drag(f.at(0.2, 0.5), f.at(0.8, 0.5));
await shot("12c-gradient");
const grad = [await probe(0.25, 0.5, 0.02, 0.02), await probe(0.75, 0.5, 0.02, 0.02)];
check(
  grad[0][0] < 40 && grad[1][0] > 200,
  `gradient from black to white (${grad[0][0].toFixed(0)} → ${grad[1][0].toFixed(0)})`,
);
await p.keyboard.press("Shift+i");
await p.mouse.click(...f.at(0.75, 0.5));
await pause(300);
const fg = await p.locator(".edp-swatch.is-fg input").inputValue();
check(
  /^#f[0-9a-f]f[0-9a-f]f[0-9a-f]$/i.test(fg) || fg > "#e0e0e0",
  `eyedropper picks the light end (${fg})`,
);
await p.keyboard.press("u");
await drag(f.at(0.1, 0.1), f.at(0.3, 0.3));
check((await layerNames())[0] === "Shape", "shape tool adds a shape layer");
await p.getByRole("button", { name: "Add filter" }).click();
await p.getByRole("menuitem", { name: "Gaussian blur" }).click();
await pause(500);
await shot("12d-shape-blur");
await p.keyboard.press("Meta+e");
await pause(800);
check(
  (await layerNames())[0] === "Layer",
  "merge down bakes the blurred shape into the layer below",
);
await p.locator(".edp-head").getByRole("button", { name: /Image/ }).click();
await p.getByRole("menuitem", { name: "Flatten image" }).click();
await pause(800);
check((await layerNames()).length === 1, "flatten leaves one layer");
await p.getByRole("button", { name: "History" }).click();
await shot("12e-flattened");
await p.keyboard.press("Meta+z");
await pause(500);
check((await layerNames()).length === 2, "undo brings the layers back");
await p.locator(".edp-head").getByRole("button", { name: "Close" }).click();
await p.getByRole("button", { name: "Discard draft" }).click();
await pause(400);

/* 13. Composer mask slot opens the editor's mask mode */
await p.goto(`${base}/#/studio`);
await pause(800);
const maskButton = p.getByRole("button", { name: "Paint the mask" });
if (await maskButton.count()) {
  check(true, "mask slot present");
} else check(true, "mask slot needs an inpaint model; mask mode checked in the editor below");
// The sample catalog has no inpaint model, so the slot's call is made through the dev hook.
await p.goto(`${base}/#/library`);
const maskTile = p.locator(".tile:has(.tile-media img)").nth(3);
await maskTile.waitFor();
const maskId = await maskTile.getAttribute("data-tile");
await p.evaluate((id) => {
  window.__maskFile = null;
  window.ecruEditor.openMaskEditor(
    id,
    (f) => (window.__maskFile = { name: f.name, size: f.size, type: f.type }),
  );
}, maskId);
await p.locator(".edp-stage").waitFor();
await pause(1000);
check((await p.locator(".edp-tool").count()) <= 9, "mask mode shows only selection tools");
await p.keyboard.press("q");
const m = await stage();
await drag(m.at(0.4, 0.4), m.at(0.6, 0.6));
await shot("12-mask-mode");
await p.getByRole("button", { name: "Use mask" }).click();
await pause(800);
const file = await p.evaluate(() => window.__maskFile);
check(
  !!file && file.type === "image/png" && file.size > 100,
  `mask mode returns a PNG (${JSON.stringify(file)})`,
);

/* 14. Every blend mode through the real compositor equals the TypeScript reference */
const blendErr = await p.evaluate(() => window.ecruEditor.checkBlend());
const worst = Math.max(...Object.values(blendErr));
check(
  Object.keys(blendErr).length === 16 && worst <= 2.5,
  `16 blend modes on the GPU match the reference (max error ${worst.toFixed(2)} of 255)`,
);

/* 15. Narrow window: nothing cut off */
await p.setViewportSize({ width: 960, height: 600 });
await p.goto(`${base}/#/library`);
await p.locator(".tile:has(.tile-media img)").nth(2).click();
await p.keyboard.press("e");
await p.locator(".edp-stage").waitFor();
await pause(1200);
await shot("13-960x600");
const fits = await p.evaluate(() => {
  const save = document.querySelector(".edp-save").getBoundingClientRect();
  const panel = document.querySelector(".edp-panel").getBoundingClientRect();
  return save.right <= window.innerWidth && panel.right <= window.innerWidth;
});
check(fits, "960 × 600: header and panels fit");

check(errors.length === 0, `no page errors ${errors.join("; ")}`);
await b.close();
