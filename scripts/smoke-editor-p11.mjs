// Editor Pro P11 smoke (WebKit, preview stand-ins): Photoshop keys, held keys, context menus, every
// command on a real document, guided AI (Auto, picks, empty fill, similar, Harmonize, Remove brush,
// model guide). Usage: `pnpm exec vite --port 5661`, then
// `node scripts/smoke-editor-p11.mjs http://localhost:5661 docs/report-editor-pro/p11`.
/* global document, window, MouseEvent, KeyboardEvent */
import { webkit } from "playwright";

const [base = "http://localhost:5661", out = "."] = process.argv.slice(2);
const b = await webkit.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const check = (ok, what) => {
  console.log(`${ok ? "ok" : "FAIL"}: ${what}`);
  if (!ok) process.exitCode = 1;
};
const shot = (name) => p.screenshot({ path: `${out}/${name}.jpg`, type: "jpeg", quality: 70 });
const pause = (ms = 200) => p.waitForTimeout(ms);
const key = async (k) => {
  await p.locator(".edp").focus();
  await p.keyboard.press(k);
  await pause(120);
};
/** The parts of the state the checks need (never the pixels). */
const st = () =>
  p.evaluate(() => {
    const s = window.ecruEditor.state();
    const l = s.doc.layers.find((x) => x.id === s.active);
    let px = 0;
    if (s.sel) for (const v of s.sel.data) px += v > 0 ? 1 : 0;
    return {
      tool: s.tool,
      hold: s.hold,
      space: s.space,
      sel: px,
      layers: s.doc.layers.map((x) => x.name),
      kinds: s.doc.layers.map((x) => x.kind),
      active: s.doc.layers.indexOf(l),
      opacity: l?.opacity,
      clip: !!l?.clip,
      brush: s.brush,
      panels: s.panels,
      dialog: s.dialog,
      index: s.index,
      label: s.history[s.index]?.label,
      grid: s.grid.show,
      zoom: s.view.zoom,
      fg: s.fg,
      last: s.doc.layers.at(-1)?.gen,
      docAt: s.doc.width,
    };
  });
const stage = async () => {
  const box = await p.locator(".edp-stage").boundingBox();
  return { at: (fx, fy) => [box.x + fx * box.width, box.y + fy * box.height] };
};
const drag = async (from, to) => {
  await p.mouse.move(...from);
  await p.mouse.down();
  await p.mouse.move(...to, { steps: 6 });
  await p.mouse.up();
  await pause();
};
const menu = p.locator("[role=menu]").first();
const entry = (name) => p.locator(`[role=menu] [data-command="${name}"]`);
const rightClick = async (x, y, modifiers = []) => {
  await p.mouse.move(x, y);
  for (const m of modifiers) await p.keyboard.down(m);
  await p.mouse.click(x, y, { button: modifiers.length ? "left" : "right" });
  for (const m of modifiers) await p.keyboard.up(m);
  await pause(250);
};
const closeMenu = async () => {
  await p.keyboard.press("Escape");
  await pause(200);
};
const bar = p.locator(".edp-ai");
const pickAction = async (name) => {
  await bar.getByRole("combobox", { name: "AI action" }).click();
  await p.getByRole("option", { name, exact: true }).click();
  await pause();
};
const idle = async () => {
  await p.waitForFunction(() => !document.querySelector(".edp-ai [aria-busy=true]"), null, {
    timeout: 15000,
  });
  await pause(700);
};
const run = async () => {
  await bar.getByRole("button", { name: "Run" }).click();
  await idle();
};
const accept = async () => {
  const strip = p.locator(".edp-variants");
  if (await strip.isVisible()) await strip.getByRole("button", { name: "Accept" }).click();
  await pause();
};
const model = () => bar.getByRole("button", { name: "Model", exact: true });

/* 1. Editor home: the model guide */
await p.goto(`${base}/#/editor`);
await p.waitForFunction(() => !!window.ecruEditor);
await p.evaluate(() => localStorage.removeItem("editor.ai"));
await p.reload();
await p.getByRole("button", { name: "Which model for what?" }).click();
await p.locator(".edp-guide-row").first().waitFor();
await pause(400);
check((await p.locator(".edp-guide-row").count()) === 16, "guide lists all 16 AI functions");
const fillRow = p.locator('.edp-guide-row[data-action="fill"]');
check(
  /Auto · /.test(await fillRow.innerText()) && /Elo \d+|\$/.test(await fillRow.innerText()),
  `guide: ${(await fillRow.innerText()).replace(/\s+/g, " ")}`,
);
await shot("1-model-guide-home");
await p.keyboard.press("Escape");

/* 2. Keys on a photo */
await p.goto(`${base}/#/library`);
const tile = p.locator(".tile:has(.tile-media img)").nth(4);
await tile.waitFor({ timeout: 20000 });
await p.locator("#splash").waitFor({ state: "detached" });
await tile.click();
await p.keyboard.press("e");
await p.locator(".edp-stage").waitFor({ timeout: 15000 });
await pause(1000);
const source = await p.evaluate(() => window.ecruEditor.state().doc.layers[0].pixels.asset);
const s = await stage();
for (const [k, want] of [
  ["m", "marquee"],
  ["Shift+m", "ellipse"],
  ["Shift+m", "marquee"],
  ["w", "object"],
  ["Shift+w", "wand"],
  ["j", "spot"],
  ["Shift+j", "remove"],
  ["o", "dodge"],
  ["q", "selbrush"],
  ["b", "brush"],
])
  await key(k).then(async () => check((await st()).tool === want, `${k} → ${want}`));
await key("w");
check((await st()).tool === "wand", "W comes back to the last used tool of its group");

await key("m");
await drag(s.at(0.35, 0.3), s.at(0.6, 0.55));
const selected = (await st()).sel;
check(selected > 0, "marquee selects");
await key("Meta+d");
check((await st()).sel === 0, "⌘D deselects");
await key("Meta+Shift+d");
check((await st()).sel === selected, "⌘⇧D brings the selection back");
await key("Meta+j");
let now = await st();
check(now.layers.length === 2 && now.label === "layerViaCopy", "⌘J: selection to a new layer");
await key("Meta+[");
check((await st()).active === 0, "⌘[ sends the layer back");
await key("Meta+]");
await key("5");
await pause(1000);
check((await st()).opacity === 0.5, "digit 5: layer opacity 50 %");
await key("Meta+Alt+g");
check((await st()).clip, "⌘⌥G: clipping mask");
await key("Meta+l");
now = await st();
check(now.kinds.at(-1) === "adjustment", "⌘L adds Levels");
await key("Meta+m");
check((await st()).layers.length === 4, "⌘M adds Curves");
await key("Meta+Shift+e");
check((await st()).layers.length === 1, "⌘⇧E merges the visible layers");
while ((await st()).index > 0) await key("Meta+z");
await key("b");
await key("3");
await key("5");
await pause(1000);
await key("Shift+4");
now = await st();
check(now.brush.opacity === 35 && now.brush.flow === 40, "3 5 → opacity 35 %, ⇧4 → flow 40 %");
await key("0");
await key("Shift+0");
const size = (await st()).brush.size;
await key("]");
check((await st()).brush.size > size, "] makes the brush bigger");
await p.evaluate(() =>
  document.querySelector(".edp").dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "ö",
      code: "Semicolon",
      bubbles: true,
      cancelable: true,
    }),
  ),
);
await pause(100);
check(Math.abs((await st()).brush.size - size) <= 1, "German Ö makes it smaller again");
await key("Tab");
check(!(await st()).panels, "Tab hides the panels");
await key("Tab");
check((await st()).panels, "Tab shows them");

/* 3. Held keys, restored on release and on window blur */
await p.locator(".edp").focus();
await p.mouse.move(...s.at(0.5, 0.5));
for (const [k, hold] of [
  ["Alt", "eyedropper"],
  ["Meta", "move"],
]) {
  await p.keyboard.down(k);
  await pause(80);
  check((await st()).hold === hold, `${k} held with the brush → ${hold}`);
  await p.keyboard.up(k);
  await pause(80);
  check((await st()).hold === null, `${k} released → brush`);
}
await p.keyboard.down("Space");
await p.keyboard.down("Meta");
await pause(80);
check((await st()).hold === "zoom", "⌘Space → zoom");
await p.evaluate(() => window.dispatchEvent(new Event("blur")));
await pause(80);
now = await st();
check(now.hold === null && !now.space, "window blur restores the tool");
await p.keyboard.up("Meta");
await p.keyboard.up("Space");
const zoom = (await st()).zoom;
await p.keyboard.down("Alt");
await p.mouse.click(...s.at(0.5, 0.5));
await p.keyboard.up("Alt");
now = await st();
check(now.index === 0 && now.zoom === zoom && now.tool === "brush", "⌥-click picks, never paints");

/* 4. Context menus */
await rightClick(...s.at(0.5, 0.5));
check(await p.locator(".edp-brush-popup").isVisible(), "brush: popup at the pointer");
check((await st()).index === 0, "right click does not paint");
await shot("2-brush-popup");
await closeMenu();
await rightClick(...s.at(0.5, 0.5), ["Control"]);
check(
  (await p.locator(".edp-brush-popup").isVisible()) && (await st()).index === 0,
  "Ctrl-click opens it too and does not paint",
);
await closeMenu();
await key("m");
await drag(s.at(0.35, 0.3), s.at(0.6, 0.55));
await rightClick(...s.at(0.45, 0.4));
check((await st()).sel === selected, "right click keeps the selection");
check(
  (await entry("deselect").innerText()).includes("⌘") ||
    (await entry("deselect").innerText()).includes("Ctrl"),
  "Deselect shows its key",
);
check(
  (await entry("reselect").getAttribute("data-disabled")) !== null,
  "Reselect is disabled, not missing",
);
for (const id of ["generativeFill", "removeArea", "editWithAi", "layerViaCut", "feather"])
  check(await entry(id).isVisible(), `selection menu: ${id}`);
await shot("3-menu-selection");
const native = await p.evaluate(() => {
  const e = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    clientX: 600,
    clientY: 400,
  });
  document.querySelector(".edp-stage").dispatchEvent(e);
  return e.defaultPrevented;
});
check(native, "the system menu is suppressed");
await closeMenu();
await rightClick(...s.at(0.45, 0.4));
await entry("copy").click();
await pause(300);
await key("Meta+d");
await rightClick(...s.at(0.45, 0.4));
check(await entry("generativeExpand").isVisible(), "canvas menu without a selection");
await shot("4-menu-canvas");
await entry("paste").click();
await pause(900);
now = await st();
check(now.layers.length === 2 && now.label === "paste", "copy and paste make a layer");
await key("v");
await rightClick(...s.at(0.45, 0.4));
check(
  (await p.locator("[role=menu] [data-layer]").count()) === 2,
  "move tool: both layers by name",
);
await shot("5-menu-move");
await entry("clip").click();
await pause();
check((await st()).clip, "a menu entry runs");
await key("c");
await rightClick(...s.at(0.45, 0.4));
check(await entry("cropReset").isVisible(), "crop menu");
await closeMenu();
await key("v");
const row = p.locator(".edp-layers [data-layer]").first();
await row.click({ button: "right" });
await pause(250);
check(await entry("rename").isVisible(), "Layers panel menu");
await shot("6-menu-layers");
await entry("addMask").click();
await pause(300);

await p
  .locator(".edp-layers [data-layer]")
  .first()
  .locator(".edp-thumb")
  .nth(1)
  .click({ button: "right" });
await pause(250);
check(
  (await entry("invertMask").isVisible()) && (await entry("deleteMask").isVisible()),
  "mask thumbnail menu",
);
await closeMenu();

await key("b");
const drawn = (await st()).index;
const was = (await st()).brush;
await p.mouse.move(...s.at(0.5, 0.5));
await p.keyboard.down("Control");
await p.keyboard.down("Alt");
await drag(s.at(0.5, 0.5), s.at(0.6, 0.4));
await p.keyboard.up("Alt");
await p.keyboard.up("Control");
now = await st();
check(
  now.brush.size > was.size && now.index === drawn && !(await menu.isVisible()),
  `Ctrl+Alt-drag resizes the brush (${was.size} → ${Math.round(now.brush.size)}), no paint, no menu`,
);

await key("t");
await p.mouse.click(...s.at(0.3, 0.2));
await p.keyboard.type("Hello");
await pause(200);
const [tx, ty] = s.at(0.31, 0.19);
await rightClick(tx, ty);
check(
  (await entry("textPaste").isVisible()) && (await entry("textSelectAll").isVisible()),
  "text menu while typing",
);
await entry("textSelectAll").click();
await pause(200);
await rightClick(tx, ty);
check(
  (await entry("textCopy").getAttribute("data-disabled")) === null,
  "the text stays open and all of it is picked",
);
await closeMenu();
await p.keyboard.press("Meta+Enter");
await pause(200);
await key("Meta+z");
await key("v");

const pasted = (await st()).layers.length;
await p.evaluate(async () => {
  const c = Object.assign(document.createElement("canvas"), { width: 37, height: 23 });
  c.getContext("2d").fillRect(0, 0, 37, 23);
  const blob = await new Promise((ok) => c.toBlob(ok, "image/png"));
  const e = new Event("paste", { bubbles: true, cancelable: true });
  const file = new window.File([blob], "outside.png", { type: "image/png" });
  Object.defineProperty(e, "clipboardData", {
    value: { files: [file], items: [], types: ["Files"], getData: () => "" },
  });
  document.querySelector(".edp").dispatchEvent(e);
});
await pause(900);
check((await st()).layers.length === pasted + 1, "an image from another app pastes as a layer");
await key("Meta+z");

/* 5. Every command runs on a real document */
const failed = await p.evaluate(async () => {
  const E = window.ecruEditor;
  const store = E.store();
  const bad = [];
  const W = store.s.doc.width;
  const H = store.s.doc.height;
  const data = new Uint8Array(W * H);
  for (let y = 40; y < 200; y++) data.fill(255, y * W + 40, y * W + 240);
  const sel = { w: W, h: H, data };
  const skip = new Set(["save"]);
  const at = store.s.index;
  for (const withSel of [true, false])
    for (const id of E.commands) {
      if (skip.has(id)) continue;
      store.set({
        sel: withSel ? sel : null,
        tool: "move",
        crop: null,
        dialog: null,
        mode: "full",
      });
      try {
        await E.run(id);
        await new Promise((r) => setTimeout(r, 5));
      } catch (e) {
        bad.push(`${id}: ${e}`);
      }
      if (document.body.innerText.includes("That did not work")) {
        bad.push(id);
        break;
      }
      store.text?.end();
      while (store.s.index > at) store.undo();
      if (store.s.index < at) store.redo();
    }
  store.set({
    sel: null,
    tool: "move",
    dialog: null,
    compare: false,
    panels: true,
    renaming: null,
  });
  return bad;
});
await pause(500);
check(failed.length === 0, `every command runs (${failed.join(", ") || "no error"})`);

/* 6. Guided AI: Auto, picks, prompt help */
await key("m");
await drag(s.at(0.35, 0.3), s.at(0.6, 0.55));
await key("Shift+Backspace");
check(await p.getByRole("dialog").isVisible(), "⇧⌫ opens Fill");
await p.getByRole("dialog").getByRole("button", { name: "Generative fill…" }).click();
await pause(300);
const chosen = bar.getByRole("combobox", { name: "AI action" });
check(
  (await chosen.innerText()).includes("Generative fill"),
  "Fill dialog leads to Generative fill",
);
const autoName = await model().innerText();
check(/Auto · /.test(autoName), `model field: ${autoName.replace(/\s+/g, " ")}`);
check(/\$|Free/.test(await bar.locator(".edp-ai-price").innerText()), "price visible before Run");
await chosen.click();
await pause(200);
await shot("7-action-groups");
await p.keyboard.press("Escape");
await model().click();
await pause(400);
const heads = (await p.locator(".model-pop [cmdk-group-heading]").allInnerTexts()).map((x) =>
  x.toLowerCase(),
);
check(heads[0] === "best for this", `picks lead the list (${heads.join(", ")})`);
check(/best quality/i.test(await p.locator(".model-pop").innerText()), "Best quality pick");
await shot("8-model-picks");
await p.locator(".model-pop .model-row", { hasText: "FLUX.1 Fill Pro" }).first().click();
await pause(300);
check(!/Auto · /.test(await model().innerText()), "manual choice sticks");
await bar.getByRole("textbox", { name: "Prompt" }).fill("remove the bin");
await pause(200);
check(
  /does not follow commands/.test(await bar.innerText()),
  "command for a description model: warning",
);
await shot("9-command-warning");
await bar.getByRole("button", { name: /^Use / }).click();
await pause(200);
check(!/does not follow commands/.test(await bar.innerText()), "one click switches the model");
await model().click();
await p
  .locator(".model-pop")
  .getByText(/^Auto · /)
  .first()
  .click();
await pause(300);
check(/Auto · /.test(await model().innerText()), "back to Auto");

/* 7. Empty Generative fill, Generate similar */
await bar.getByRole("textbox", { name: "Prompt" }).fill("");
await run();
now = await st();
check(now.kinds.at(-1) === "generative", "Generative fill runs with an empty prompt");
const variants = now.last.variants.length;
const similar = p.locator(".edp-variants").getByRole("button", { name: /^Generate similar · / });
check(await similar.isVisible(), `similar shows its price (${await similar.innerText()})`);
await shot("10-generate-similar");
await similar.click();
await idle();
now = await st();
check(now.last.variants.length === variants + 1, "Generate similar adds a variant");
await accept();
await key("Meta+d");

/* 8. Harmonize a pasted layer */
await key("m");
await drag(s.at(0.62, 0.4), s.at(0.75, 0.7));
await key("Meta+Shift+c");
await pause(300);
await key("Meta+d");
await key("Meta+v");
await pause(900);
now = await st();
const before = now.layers.length;
await pickAction("Harmonize");
check(/matched copy/i.test(await bar.innerText()), "Harmonize says what it does");
await run();
now = await st();
check(now.layers.length === before + 1 && now.label === "ai-harmonize", "Harmonize adds a layer");
await shot("11-harmonize");
await accept();

/* 9. Remove brush: the price once, then on release */
await key("j");
while ((await st()).tool !== "remove") await key("Shift+j");
check(await p.locator("[data-remove-model]").isVisible(), "Remove brush names model and price");
let steps = (await st()).index;
await drag(s.at(0.45, 0.6), s.at(0.5, 0.62));
const ask = p.getByRole("dialog");
check(/costs/.test(await ask.innerText()), "first stroke asks with the price");
await shot("12-remove-price");
await ask.getByRole("button", { name: "Cancel" }).click();
await pause(300);
check((await st()).index === steps, "cancel changes nothing");
await drag(s.at(0.45, 0.6), s.at(0.5, 0.62));
await ask.getByRole("button", { name: /^Remove · / }).click();
await p.waitForFunction((n) => window.ecruEditor.state().index > n, steps, { timeout: 15000 });
await idle();
check(
  (await st()).label === "ai-remove" && (await st()).sel === 0,
  "stroke removed, no selection left",
);
steps = (await st()).index;
await accept();
await drag(s.at(0.3, 0.6), s.at(0.33, 0.62));
check(
  (await p.getByRole("dialog", { name: "Remove what you paint over?" }).count()) === 0,
  "the second stroke does not ask",
);
await p.waitForFunction((n) => window.ecruEditor.state().index > n, steps, { timeout: 15000 });
await idle();
await shot("13-remove-brush");
await accept();

/* 10. The chat takes the same Auto model */
const chat = await p.evaluate(async (source) => {
  const E = window.ecruEditor;
  const m = await E.chat();
  const box = { op: "select", by: "box", rect: { x: 0.1, y: 0.1, w: 0.3, h: 0.3 } };
  const ops = [box, { op: "ai", action: "fill" }];
  const step = await m.editorStep({ source, ops, project: null, name: "Auto" });
  return {
    fill: (await m.editorGet(source)).actions.fill.models,
    quote: await m.editorQuote(source, ops),
    kinds: step.layers.map((l) => l.kind),
    preview: (await m.editorPreview(source, ops, 256)).skipped,
  };
}, source);
const auto = chat.fill.filter((m) => m.auto);
check(
  auto.length === 1 && chat.quote.paid[0].model === auto[0].id,
  `chat: a fill without model or prompt runs the Auto model (${auto[0]?.name})`,
);
check(
  chat.kinds.includes("generative") && chat.preview.length === 1,
  "chat: the step runs with an empty prompt, a preview skips the paid fill",
);

/* 11. The overview, and the smallest window */
await key("?");
await pause(300);
check(/quick mask/i.test(await p.getByRole("dialog").innerText()), "overview explains Q");
await p.getByRole("dialog").getByText("Editor: tools", { exact: false }).scrollIntoViewIfNeeded();
await shot("14-overview");
await p.keyboard.press("Escape");
await p.setViewportSize({ width: 960, height: 600 });
await key("v");
await pause(500);
const fits = await p.evaluate(() => {
  const r = (q) => document.querySelector(q).getBoundingClientRect();
  return (
    r(".edp-save").right <= window.innerWidth &&
    r(".edp-tools").bottom >=
      [...document.querySelectorAll(".edp-tools button")].at(-1).getBoundingClientRect().bottom - 1
  );
});
check(fits, "960 × 600: header and tools fit");
const s2 = await stage();
await rightClick(...s2.at(0.4, 0.4));
const mb = await menu.boundingBox();
check(mb.y >= 0 && mb.y + mb.height <= 600, "the menu stays in the window");
await shot("15-960x600");

check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
await b.close();
