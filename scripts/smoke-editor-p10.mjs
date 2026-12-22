// Editor Pro P10 smoke (WebKit, preview stand-ins): the text tool. Typing on the canvas, one undo
// step, no jump on commit, point and box text, style runs, options bar and panel, transform handles,
// input methods, old documents. Usage: `pnpm exec vite --port 5659`, then
// `node scripts/smoke-editor-p10.mjs http://localhost:5659 docs/report-editor-pro/p10`.
/* global document, window, CompositionEvent, InputEvent, requestAnimationFrame */
import { webkit } from "playwright";

const [base = "http://localhost:5659", out = "."] = process.argv.slice(2);
const b = await webkit.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const check = (ok, what) => {
  console.log(`${ok ? "ok" : "FAIL"}: ${what}`);
  if (!ok) process.exitCode = 1;
};
const shot = (name) => p.screenshot({ path: `${out}/${name}.jpg`, type: "jpeg", quality: 75 });
const pause = (ms = 150) => p.waitForTimeout(ms);
const key = async (k) => {
  await p.keyboard.press(k);
  await pause(60);
};
/** What the checks need of the editor's state. */
const st = () =>
  p.evaluate(() => {
    const s = window.ecruEditor.state();
    const all = (ls) => ls.flatMap((l) => [l, ...(l.children ? all(l.children) : [])]);
    const texts = all(s.doc.layers).filter((l) => l.kind === "text");
    return {
      tool: s.tool,
      steps: s.history.length,
      index: s.index,
      edit: s.textEdit,
      active: s.active,
      fg: s.fg,
      zoom: s.view.zoom,
      doc: { w: s.doc.width, h: s.doc.height },
      sel: !!s.sel,
      texts: JSON.parse(JSON.stringify(texts)),
      kinds: all(s.doc.layers).map((l) => l.kind),
      layer: JSON.parse(JSON.stringify(all(s.doc.layers).find((l) => l.id === s.active) ?? null)),
    };
  });
const text = async () => (await st()).layer?.text;
/** Canvas fractions → page pixels. */
const at = (fx, fy) =>
  p.evaluate(
    ([u, v]) => {
      const s = window.ecruEditor.state();
      const r = document.querySelector(".edp-stage").getBoundingClientRect();
      const d = { w: s.doc.width, h: s.doc.height };
      const [x, y] = window.ecruEditor.docToCss(
        s.view,
        d,
        { w: r.width, h: r.height },
        u * d.w,
        v * d.h,
      );
      return [r.x + x, r.y + y];
    },
    [fx, fy],
  );
/** Page pixels of the corner or edge handles of the active text's box (block in frame space). */
const spot = (u, v) =>
  p.evaluate(
    ([u, v]) => {
      const s = window.ecruEditor.state();
      const all = (ls) => ls.flatMap((l) => [l, ...(l.children ? all(l.children) : [])]);
      const texts = all(s.doc.layers).filter((x) => x.kind === "text");
      const l = texts.find((x) => x.id === s.active) ?? texts[0];
      const [x, y] = window.ecruEditor.textPoint(l, u, v);
      const r = document.querySelector(".edp-stage").getBoundingClientRect();
      const d = { w: s.doc.width, h: s.doc.height };
      const q = window.ecruEditor.docToCss(s.view, d, { w: r.width, h: r.height }, x, y);
      return [r.x + q[0], r.y + q[1]];
    },
    [u, v],
  );
const drag = async (from, to, steps = 8) => {
  await p.mouse.move(...from);
  await p.mouse.down();
  await p.mouse.move(...to, { steps });
  await p.mouse.up();
  await pause();
};
/** The picture without the overlay, and the largest difference of two of them. */
const picture = async () => {
  await pause(250);
  return p.evaluate(() => document.querySelector(".edp-gl canvas").toDataURL());
};
const differ = (a, z, mean = false) =>
  p.evaluate(
    async ([urls, mean]) => {
      const px = await Promise.all(
        urls.map(
          (u) =>
            new Promise((ok) => {
              const i = document.createElement("img");
              i.onload = () => {
                const c = document.createElement("canvas");
                c.width = i.width;
                c.height = i.height;
                const g = c.getContext("2d");
                g.drawImage(i, 0, 0);
                ok(g.getImageData(0, 0, c.width, c.height).data);
              };
              i.src = u;
            }),
        ),
      );
      let max = 0;
      let sum = 0;
      for (let i = 0; i < px[0].length; i++) {
        const d = Math.abs(px[0][i] - px[1][i]);
        max = Math.max(max, d);
        sum += d;
      }
      return mean ? sum / px[0].length : max;
    },
    [[a, z], mean],
  );
const opts = p.locator(".edp-options");
const props = p.locator(".edp-props");

await p.goto(`${base}/#/library`);
await p.waitForFunction(() => !!window.ecruEditor);
await p.evaluate(() => localStorage.removeItem("editor.ai"));
await p.reload();
const tile = p.locator(".tile:has(.tile-media img)").nth(4);
await tile.waitFor({ timeout: 20000 });
await tile.click();
await p.keyboard.press("e");
await p.locator(".edp-stage").waitFor({ timeout: 15000 });
await pause(1000);
const clean = await picture();

/* 1. Point text: typed in place, one undo step, no jump on commit */
await key("t");
await shot("1-options");
await p.mouse.click(...(await at(0.1, 0.2)));
await pause();
let s = await st();
check(
  !!s.edit && s.texts.length === 1 && s.steps === 1,
  "click starts typing, no history step yet",
);
await p.keyboard.type("Hello big world");
await pause();
s = await st();
check(
  s.layer.text.text === "Hello big world" && s.tool === "text",
  "letters (b, i, g, w …) are text, not shortcuts",
);
const pct = s.layer.text.size_pct;
const seen = (pct / 100) * s.doc.h * s.zoom;
check(seen > 14 && seen < 80, `default size fits the view (${seen.toFixed(0)} px on screen)`);
await shot("2-typing");
let before = await picture();
await key("Escape");
s = await st();
check(
  !s.edit && s.steps === 2 && s.layer.name === "Hello big world",
  "Esc commits one undo step, layer named by its text",
);
check((await differ(before, await picture())) <= 1, "nothing jumps on commit");
await key("Meta+z");
check(
  (await st()).texts.length === 0 && (await differ(clean, await picture())) <= 1,
  "one undo removes the text",
);
await key("Meta+Shift+z");
check((await st()).texts.length === 1, "redo brings it back");

/* 2. Empty text leaves nothing */
await p.mouse.click(...(await at(0.6, 0.8)));
await pause();
await key("Escape");
s = await st();
check(s.texts.length === 1 && s.steps === 2, "an empty text leaves no layer and no step");

/* 3. Click into the text, word and paragraph selection, runs, own undo */
await p.mouse.click(...(await spot(0.02, 0.5)));
await pause();
s = await st();
check(s.edit?.start === s.edit?.end && s.edit?.start <= 1, "clicking a text puts the caret there");
await pause(500);
await p.mouse.dblclick(...(await spot(0.42, 0.5)));
await pause();
s = await st();
check(
  s.edit && s.layer.text.text.slice(s.edit.start, s.edit.end) === "big",
  "double click selects the word",
);
await key("Meta+b");
await key("Meta+i");
await key("Meta+Shift+Period");
await opts.getByLabel("Text colour").fill("#ff3300");
await pause();
let o = await text();
check(
  o.runs?.length === 1 &&
    o.runs[0].start === 6 &&
    o.runs[0].end === 9 &&
    o.runs[0].italic &&
    o.runs[0].color === "#ff3300" &&
    o.runs[0].size_pct > o.size_pct,
  "weight, italic, size and colour change only the selected word",
);
await shot("3-runs");
await p.locator("[data-canvas-text]").focus();
await key("Meta+z");
await key("Meta+z");
o = await text();
check(!!(await st()).edit && !o.runs?.[0]?.color, "undo while typing steps back inside the text");
await key("Meta+Shift+z");
await key("Meta+Shift+z");
await key("End");
await p.keyboard.type("!");
await key("Shift+Home");
s = await st();
check(
  s.edit.start === 0 && s.edit.end === 16 && s.edit.back,
  "Shift+Home selects to the line start",
);
await key("Meta+Shift+c");
check((await text()).align === "center", "⌘⇧C centres");
await key("Meta+Shift+l");
await key("ArrowLeft");
for (let i = 0; i < 3; i++) await key("ArrowRight");
await key("Alt+ArrowRight");
o = await text();
check(
  o.runs.some((r) => r.start === 2 && r.end === 3 && r.letter_spacing > 0),
  "⌥→ kerns at the caret",
);
await key("Meta+u");
check((await text()).underline === true, "⌘U without a selection underlines the whole text");
await key("Meta+u");
before = await picture();
await p.mouse.click(...(await at(0.8, 0.9)));
await pause();
s = await st();
check(
  !s.edit && s.texts.length === 1 && s.steps === 3,
  "a click outside only commits: one step for the session",
);
check((await differ(before, await picture())) <= 1, "nothing jumps with mixed styles");

/* 4. Copy, paste, input method, dead key */
await p.mouse.click(...(await at(0.1, 0.4)));
await pause();
await p.evaluate(() => {
  const el = document.querySelector("[data-canvas-text]");
  const put = (value, type) => {
    el.value = value;
    el.setSelectionRange(value.length, value.length);
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: type }));
  };
  el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  put("に", "insertCompositionText");
  put("にほ", "insertCompositionText");
});
await pause();
s = await st();
check(
  s.layer.text.text === "にほ" && s.edit.composing?.join() === "0,2",
  "an input method composes in place",
);
await shot("4-ime");
await p.evaluate(() => {
  const el = document.querySelector("[data-canvas-text]");
  el.value = "日本";
  el.setSelectionRange(2, 2);
  el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromComposition" }));
  el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "日本" }));
});
await pause();
s = await st();
check(s.layer.text.text === "日本" && !s.edit.composing, "the composed text is taken once");
await key("Meta+a");
await key("Meta+c");
await key("ArrowRight");
await key("Meta+v");
check((await text()).text === "日本日本", "copy and paste inside the text");
await key("Meta+a");
await key("Backspace");
await key("Escape");
s = await st();
check(s.texts.length === 1 && s.steps === 3, "typed and emptied again: nothing left behind");

/* 5. Text box: wraps, reflows, align, vertical align, justify */
await drag(await at(0.1, 0.45), await at(0.6, 0.75));
await p.keyboard.type("The quick brown fox jumps over the lazy dog and runs away over the hills.");
await pause();
s = await st();
const boxW = s.layer.text.box_w_pct;
check(boxW > 48 && boxW < 52 && !s.layer.text.point, "drag makes a text box of that width");
const h0 = s.layer.block.h;
await shot("5-box");
await key("Escape");
await key("v");
await drag(await spot(1, 0.5), await at(0.9, 0.6));
s = await st();
check(
  s.layer.text.box_w_pct > boxW + 20 && s.layer.block.h === h0,
  "side handle widens the box, height stays",
);
check(s.layer.transform.scaleX === 1, "the box is resized, not scaled");
await props.getByRole("button", { name: "Justify" }).click();
await props.getByRole("radio", { name: "Bottom" }).click();
await pause();
o = await text();
check(o.align === "justify" && o.valign === "bottom", "justify and vertical alignment");
await shot("6-box-justify");
await props.getByRole("radio", { name: "Point text" }).click();
await pause();
o = await text();
check(
  o.point === true && o.box_w_pct === undefined && o.text.includes("\n"),
  "box to point text keeps its lines",
);
await props.getByRole("radio", { name: "Text box" }).click();
await pause();
check((await text()).box_w_pct > 0, "and back to a box");
await key("Meta+z");
await key("Meta+z");
check(
  (await text()).align === "justify" && (await text()).box_h_pct > 0,
  "undo gives the box back",
);

/* 5b. Mouse and arrow keys inside a box, ⌘↵, sliders of the panel */
await p.mouse.dblclick(...(await spot(0.5, 0.9)));
await pause(600);
await p.mouse.click(...(await spot(0.3, 0.9)));
await pause();
const low = (await st()).edit.start;
await key("ArrowUp");
const up = (await st()).edit.start;
await key("ArrowDown");
check(
  up < low && (await st()).edit.start === low,
  `up and down keep the column (${low} → ${up} → ${low})`,
);
await pause(500);
await drag(await spot(0.1, 0.9), await spot(0.35, 0.9));
s = await st();
check(s.edit.end - s.edit.start > 3 && !s.edit.back, "dragging selects characters");
await pause(500);
await p.mouse.click(...(await spot(0.3, 0.9)), { clickCount: 3 });
await pause();
s = await st();
check(
  s.edit.start === 0 && s.edit.end === s.layer.text.text.length,
  "triple click selects the paragraph",
);
const slide = async (label) => {
  const thumb = props.getByRole("slider", { name: label, exact: true });
  await thumb.focus();
  await p.keyboard.press("ArrowRight");
  await pause(80);
};
await props.getByRole("checkbox", { name: "Automatic line height" }).click();
for (const l of [
  "Tracking",
  "Line height",
  "Baseline shift",
  "Horizontal scale",
  "Space after paragraph",
])
  await slide(l);
o = await text();
check(
  o.letter_spacing > 0 &&
    o.line_height > 1.2 &&
    o.baseline_shift > 0 &&
    o.h_scale === 101 &&
    o.paragraph_spacing > 0,
  "tracking, line height, baseline shift, width and paragraph spacing sliders",
);
await p.locator("[data-canvas-text]").focus();
await key("Meta+Enter");
check((await st()).edit === null, "⌘↵ commits");
await key("Meta+z");
check((await text()).line_height === undefined, "all of it was one undo step");
await key("v");

/* 6. Point text with the Move tool: box hugs, corner scales the size, double click edits */
await p.mouse.click(...(await spot(0.5, 0.5)));
await p.locator(".edp-layer-name", { hasText: "Hello" }).click();
await pause();
s = await st();
check(s.layer.block.w < s.doc.w * 0.8 && s.layer.block.h < s.doc.h * 0.2, "the box hugs the text");
const size0 = s.layer.text.size_pct;
const [cx, cy] = await spot(1, 1);
const [nx, ny] = await spot(0, 0);
await drag([cx, cy], [cx + (cx - nx) * 0.5, cy + (cy - ny) * 0.5]);
s = await st();
check(
  Math.abs(s.layer.text.size_pct / size0 - 1.5) < 0.06 && s.layer.transform.scaleX === 1,
  `corner drag changes the font size (× ${(s.layer.text.size_pct / size0).toFixed(2)})`,
);
await shot("7-move-scale");
await p.keyboard.down("Shift");
const [ex, ey] = await spot(1, 1);
await drag([ex, ey], [ex + 60, ey]);
await p.keyboard.up("Shift");
check((await text()).h_scale > 105, "Shift with a corner stretches the letters");
await key("Meta+z");
// Turn it, then type in the turned text.
await p.evaluate(() => {
  const store = window.ecruEditor.store();
  const s = store.s;
  const layers = s.doc.layers.map((l) =>
    l.id === s.active ? { ...l, transform: { ...l.transform, rotation: 20 } } : l,
  );
  store.commit({ ...s.doc, layers }, "transform");
});
await pause();
await p.mouse.dblclick(...(await spot(0.5, 0.5)));
await pause();
s = await st();
check(!!s.edit && s.tool === "text", "double click with Move edits the text");
await key("End");
await p.keyboard.type("?");
await pause();
await shot("8-rotated");
before = await picture();
await key("v");
check((await st()).edit !== null, "V while typing is a letter");
await key("Backspace");
await opts.getByLabel("Font", { exact: true }).click();
await p.getByPlaceholder("Search fonts").fill("playf");
await pause(600);
await shot("9-fonts");
await key("Enter");
await pause(400);
check(
  !!(await st()).edit && (await text()).font === "playfair-display",
  "font picker: search, Enter, still typing",
);
check(
  await p.evaluate(() => document.activeElement?.hasAttribute("data-canvas-text")),
  "the keys are back with the text",
);
await p.locator(".edp-tools, .edp-toolbar").getByRole("button", { name: /^Move/ }).click();
await pause();
check((await st()).edit === null, "switching the tool commits");

/* 7. Panel: size in px, outline width, background, shadow through the layer effect */
const num = props.getByLabel("Size in px");
await num.fill("120");
await num.press("Enter");
await pause();
s = await st();
check(Math.abs((s.layer.text.size_pct * s.doc.h) / 100 - 120) < 0.6, "size field in px");
for (const name of ["Outline", "Background", "Shadow"]) {
  await props.getByRole("checkbox", { name, exact: true }).click();
  await pause(80);
}
s = await st();
check(
  !!s.layer.text.outline &&
    s.layer.text.outline_width > 0 &&
    s.layer.text.padding_pct > 0 &&
    s.layer.effects?.[0]?.type === "drop_shadow",
  "outline with a width, background with padding, shadow as layer effect",
);
await props.locator(".edp-text-shadow").scrollIntoViewIfNeeded();
await shot("10-panel");
await props.getByRole("button", { name: "All caps", exact: true }).click();
await props.getByRole("button", { name: "Strikethrough" }).click();
await pause();
o = await text();
check(o.uppercase && o.strike, "all caps and strikethrough");
await shot("11-caps");

/* 8. Commands */
await props.getByRole("button", { name: "Selection from text" }).click();
await pause(400);
check((await st()).sel, "text to selection");
await key("Meta+d");
await p.locator(".edp-layer-name", { hasText: "Hello" }).click();
let n = (await st()).texts.length;
await props.getByRole("button", { name: "Duplicate" }).click();
await pause(400);
check((await st()).texts.length === n + 1, "duplicate");
before = await picture();
await props.getByRole("button", { name: "Convert to pixels" }).click();
await pause(500);
s = await st();
check(s.layer.kind === "raster" && s.texts.length === n, "convert to pixels");
const converted = await differ(before, await picture(), true);
check(converted < 0.3, `converted text looks the same (mean difference ${converted.toFixed(3)})`);
await key("Meta+z");

/* 9. Style before the click and remembered style */
await key("t");
await p.evaluate(() => {
  const store = window.ecruEditor.store();
  store.set({ active: "background", picked: ["background"] });
});
await pause();
await opts.getByLabel("Size in px").fill("77");
await opts.getByLabel("Size in px").press("Enter");
await opts.getByRole("button", { name: "Italic" }).click();
await p.mouse.click(...(await at(0.55, 0.12)));
await pause();
await p.keyboard.type("Next");
await pause();
s = await st();
o = s.layer.text;
check(
  Math.abs((o.size_pct * s.doc.h) / 100 - 77) < 0.6 && o.italic && o.font === "playfair-display",
  `the bar's values and the last style apply to a new text (${JSON.stringify(o)})`,
);
await key("Escape");
await opts.getByRole("button", { name: "Reset style" }).click();
await pause();
o = await text();
check(!o.italic && o.font === "archivo", "reset style");

/* 10. Text of an earlier build: same picture, also after it was opened and changed back */
await p.evaluate(() => {
  const store = window.ecruEditor.store();
  const s = store.s;
  const l = s.doc.layers.find((x) => x.kind === "text");
  const { width: w, height: h } = s.doc;
  const old = {
    ...l,
    id: "old-text",
    name: "Old text",
    effects: undefined,
    block: undefined,
    transform: {
      x: w / 2,
      y: h / 2,
      scaleX: 1.2,
      scaleY: 1.2,
      rotation: 5,
      flipH: false,
      flipV: false,
    },
    text: {
      op: "text",
      text: "From an earlier build, with a long line",
      x_pct: 45,
      y_pct: 80,
      size_pct: 5,
      max_width_pct: 50,
      color: "#ffee00",
      outline: "#102030",
      background: "#204060",
      rotation: -8,
    },
  };
  delete old.effects;
  delete old.block;
  store.commit({ ...s.doc, layers: [...s.doc.layers, old] }, "add", null, {
    active: "old-text",
    picked: ["old-text"],
  });
});
await pause(400);
const old = await picture();
await shot("12-old-text");
const steps = (await st()).steps;
await p.mouse.dblclick(...(await spot(0.5, 0.5)));
await pause(300);
const opened = await differ(old, await picture());
await shot("13-old-text-open");
await key("Escape");
s = await st();
check(
  s.steps === steps && !s.layer.block,
  "opening an old text without a change leaves it as it was",
);
check((await differ(old, await picture())) <= 1, "and it looks the same after it");
console.log(
  `   old text, scaled and turned, redrawn sharp while open: largest difference ${opened}`,
);

/* 11. Typing cost on a full-size document */
await key("t");
await p.evaluate(() => {
  window.ecruEditor.store().set({ active: "background", picked: ["background"] });
});
await p.mouse.click(...(await at(0.05, 0.93)));
await pause();
const cost = await p.evaluate(async () => {
  const el = document.querySelector("[data-canvas-text]");
  const times = [];
  for (const ch of "The quick brown fox jumps over the dog") {
    const t = performance.now();
    el.value += ch;
    el.setSelectionRange(el.value.length, el.value.length);
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: ch }));
    await new Promise((r) => requestAnimationFrame(() => window.setTimeout(r)));
    times.push(performance.now() - t);
  }
  times.sort((a, z) => a - z);
  return { mid: times[Math.floor(times.length / 2)], max: times[times.length - 1] };
});
check(
  cost.mid < 50,
  `a letter is on screen in ${cost.mid.toFixed(0)} ms (longest ${cost.max.toFixed(0)} ms)`,
);
await key("Escape");

/* 12. PSD, reload of the draft */
const psd = await p.evaluate(() => window.ecruEditor.psd());
check(
  psd.layers.some((l) => l.name === "Next"),
  "PSD export and import keep the text layers (as pixels)",
);
await pause(2500);
/* 13. The draft reopens as it was, with its fonts; small window */
await pause(1500);
const ids = (await st()).texts.map((l) => l.text.text).join("|");
const last = await picture();
await p.locator("button.btn-ghost", { hasText: /^Close$/ }).click();
await p.getByRole("button", { name: "Keep draft" }).click();
await pause(800);
await p.getByRole("link", { name: "Editor", exact: true }).click();
await p.locator(".edh-doc").first().waitFor({ timeout: 10000 });
await p
  .locator(".edh-doc")
  .first()
  .getByRole("button", { name: /Open|Continue/ })
  .first()
  .click();
await p.locator(".edp-stage").waitFor({ timeout: 15000 });
await pause(1500);
check(
  (await st()).texts.map((l) => l.text.text).join("|") === ids,
  "the draft reopens with its texts",
);
const reopened = await differ(last, await picture());
check(reopened <= 1, `and looks the same (${reopened})`);
await p.setViewportSize({ width: 960, height: 600 });
await key("t");
await p.mouse.click(...(await at(0.3, 0.3)));
await p.keyboard.type("Small window");
await pause(300);
await shot("14-small-window");
await key("Escape");

/* 14. The chat's editor ops */
const chat = await p.evaluate(async () => {
  const m = await window.ecruEditor.chat();
  const source = window.ecruEditor.state().doc.source;
  const ops = [
    {
      op: "text",
      text: "Big sale today",
      box_w_pct: 40,
      box_h_pct: 30,
      valign: "middle",
      underline: true,
      outline: "#000000",
      outline_width: 0.1,
      runs: [{ match: "sale", color: "#ff0000", weight: 800 }],
    },
    { op: "text", text: "Plain", anchor: "bottom", size_pct: 8 },
    {
      op: "set_layer",
      layer: "Big sale today",
      set: { text: "Big sale now", align: "center", point: true },
    },
  ];
  return (await m.editorStep({ source, ops, project: null, name: "Chat edit" })).layers;
});
const [plain, sale] = chat;
check(
  sale.style.point &&
    !sale.style.box_w_pct &&
    sale.style.align === "center" &&
    sale.text === "Big sale now",
  "chat: text box with a styled word, then changed to centred point text",
);
check(
  sale.style.runs?.[0]?.start === 4 && sale.style.runs[0].end === 8,
  "chat: the run stays on its word",
);
check(
  plain.style.point === undefined && plain.style.anchor === "bottom",
  "chat: a plain text op stays as before",
);

check(!errors.length, `no page errors ${errors.join(" · ")}`);
await b.close();
