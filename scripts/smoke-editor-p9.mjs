// Editor Pro P9 smoke (WebKit, preview stand-ins): brush pixels and undo, autosave waiting for strokes,
// hand cursor, model selector at four window sizes, alpha notice. Usage: `pnpm exec vite --port 5659`,
// then `node scripts/smoke-editor-p9.mjs http://localhost:5659 docs/report-editor-pro/p9`.
/* global document, window, getComputedStyle, Worker, ImageData, requestAnimationFrame, innerWidth, innerHeight */
import { readFileSync, readdirSync } from "node:fs";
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
const shot = (name) => p.screenshot({ path: `${out}/${name}.jpg`, type: "jpeg", quality: 70 });
const pause = (ms = 250) => p.waitForTimeout(ms);
const key = async (k) => {
  await p.locator(".edp").focus();
  await p.keyboard.press(k);
  await pause(120);
};
const stage = async () => {
  const box = await p.locator(".edp-stage").boundingBox();
  return { box, at: (fx, fy) => [box.x + fx * box.width, box.y + fy * box.height] };
};
const cursor = () => p.locator(".edp-stage").evaluate((el) => getComputedStyle(el).cursor);
/** The picture on the stage (without the overlay), and the largest difference of two of them. */
const picture = () => p.evaluate(() => document.querySelector(".edp-gl canvas").toDataURL());
const differ = (a, z) =>
  p.evaluate(
    async (urls) => {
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
      for (let i = 0; i < px[0].length; i++) max = Math.max(max, Math.abs(px[0][i] - px[1][i]));
      return max;
    },
    [a, z],
  );

// Counts the strips the autosave hands to its worker.
await p.addInitScript(() => {
  window.__strips = 0;
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (m, ...rest) {
    if (m?.img instanceof ImageData) window.__strips++;
    return post.call(this, m, ...rest);
  };
});

/* 1. Alpha notice on the Editor page */
await p.goto(`${base}/#/editor`);
await p.waitForFunction(() => !!window.ecruEditor);
await p.evaluate(() => localStorage.removeItem("editor.ai"));
await p.reload();
const line = p.locator(".edh-alpha");
await line.waitFor();
await p.locator("#splash").waitFor({ state: "detached" });
check(await p.locator(".edh .edp-alpha").isVisible(), "Editor page: Alpha badge");
await shot("1-alpha-home");
await line.getByRole("button", { name: "Dismiss" }).click();
check((await line.count()) === 0, "alpha line dismissed");
await p.reload();
await p.locator(".edh .edp-alpha").waitFor();
await pause();
check((await line.count()) === 0, "dismissal is stored");

/* 2. Painted pixels against the plain algorithm */
const paint = await p.evaluate(() => window.ecruEditor.checkPaint());
for (const [name, d] of Object.entries(paint)) {
  const exact = /undone|update/.test(name);
  check(
    exact ? d.max === 0 : d.max <= 8 && Math.abs(d.mean) < 0.01,
    `${name}: max ${d.max.toFixed(1)}, mean ${d.mean.toFixed(4)}`,
  );
}

/* 3. Strokes on a photo */
await p.goto(`${base}/#/library`);
const tile = p.locator(".tile:has(.tile-media img)").nth(4);
await tile.waitFor({ timeout: 20000 });
await tile.click();
await p.keyboard.press("e");
await p.locator(".edp-stage").waitFor({ timeout: 15000 });
await pause(1000);
const s = await stage();
const start = await picture();
await key("b");
await p.mouse.move(...s.at(0.35, 0.3));
await p.mouse.down();
await p.mouse.move(...s.at(0.6, 0.5), { steps: 10 });
await pause(100);
const during = await picture();
check((await differ(start, during)) > 20, "the stroke shows while painting");
await p.mouse.up();
await pause(100);
check((await differ(during, await picture())) <= 1, "nothing jumps when the stroke ends");
await key("Meta+z");
check((await differ(start, await picture())) <= 1, "undo restores the pixels");
await key("Meta+Shift+z");
check((await differ(during, await picture())) <= 1, "redo paints them again");

/* 4. The autosave waits for the stroke that started meanwhile */
await pause(2500);
const saved = await p.evaluate(() => window.__strips);
check(saved > 0, `autosave encodes in the worker (${saved} strips)`);
await p.mouse.move(...s.at(0.4, 0.6));
await p.mouse.down();
await p.mouse.move(...s.at(0.5, 0.6), { steps: 5 });
await p.mouse.up();
await pause(600);
await p.mouse.down();
for (let i = 0; i < 10; i++) {
  await p.mouse.move(...s.at(0.5 + i * 0.01, 0.65));
  await pause(180);
}
check((await p.evaluate(() => window.__strips)) === saved, "no autosave during a stroke");
await p.mouse.up();
await pause(3000);
check((await p.evaluate(() => window.__strips)) > saved, "autosave runs after it");

/* 5. Selection brush */
await key("q");
await p.mouse.move(...s.at(0.4, 0.35));
await p.mouse.down();
await p.mouse.move(...s.at(0.55, 0.4), { steps: 10 });
await pause(120);
await shot("2-selection-brush");
const tint = () =>
  p.evaluate(() => {
    const c = document.querySelector(".edp-selection");
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
    return n;
  });
check((await tint()) > 1000, "the painted selection shows as a tint");
await p.mouse.up();
await pause();
const painted = await p.evaluate(() => {
  const sel = window.ecruEditor.state().sel;
  return sel.data.reduce((n, v) => n + (v ? 1 : 0), 0);
});
check(painted > 1000 && (await tint()) > 0, "a selection with marching ants after it");
await p.keyboard.down("Alt");
await p.mouse.move(...s.at(0.45, 0.3));
await p.mouse.down();
await p.mouse.move(...s.at(0.45, 0.45), { steps: 6 });
await p.mouse.up();
await p.keyboard.up("Alt");
await pause();
const left = await p.evaluate(() =>
  window.ecruEditor.state().sel.data.reduce((n, v) => n + (v > 127 ? 1 : 0), 0),
);
check(left < painted, "Alt subtracts");

/* 6. Hand cursor */
await key("b");
check((await cursor()) === "none", "brush: own circle, no system cursor");
await p.keyboard.down("Space");
check((await cursor()) === "grab", "Space shows the hand without a mouse move");
await p.mouse.down();
await p.mouse.move(...s.at(0.5, 0.5), { steps: 3 });
check((await cursor()) === "grabbing", "dragging with Space: grabbing");
await p.mouse.up();
check((await cursor()) === "grab", "still the hand while Space is held");
await p.keyboard.up("Space");
check((await cursor()) === "none", "Space released: brush again");
await p.keyboard.down("Space");
await p.evaluate(() => window.dispatchEvent(new Event("blur")));
await p.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
check((await cursor()) === "none", "window blur ends the temporary hand");
await p.keyboard.up("Space");
await p.mouse.down({ button: "middle" });
await p.mouse.move(...s.at(0.52, 0.5), { steps: 2 });
check((await cursor()) === "grabbing", "middle button: grabbing");
await p.mouse.up({ button: "middle" });
await key("h");
check((await cursor()) === "grab", "Hand tool: grab");
await key("b");
await p.keyboard.down("Space");
await p.evaluate(() => (window.location.hash = "#/library"));
await pause();
await p.evaluate(() => (window.location.hash = "#/editor"));
await pause();
check((await cursor()) === "none", "hiding the workspace ends the temporary hand");
await p.keyboard.up("Space");
const prompt = p.locator(".edp-ai").getByRole("textbox", { name: "Prompt" });
await prompt.click();
await p.keyboard.type("a b");
check((await prompt.inputValue()) === "a b", "Space types a space in a text field");
await prompt.fill("");
await p.locator(".edp-head").getByRole("button", { name: "Fit to window" }).click();

/* 7. Alpha badge in the header */
await p.locator(".edp-head .edp-alpha").click();
await pause();
const pop = p.locator(".edp-alpha-pop");
check((await pop.innerText()).includes("never changed"), "Alpha explanation");
check(await pop.getByRole("button", { name: /Report an issue/ }).isVisible(), "report link");
await shot("3-alpha-popover");
await p.keyboard.press("Escape");
await pause();

/* 8. Model selector: docked and floating, with and without panels, at four window sizes */
const bar = p.locator(".edp-ai");
const pick = bar.getByRole("button", { name: "Model", exact: true });
const menu = p.locator(".model-pop");
const dir = "src/catalog/__snapshots__";
/** Every image model name of the catalog snapshots. */
const names = readdirSync(dir)
  .filter((f) => f.endsWith(".models.json"))
  .flatMap((f) => JSON.parse(readFileSync(`${dir}/${f}`, "utf8")))
  .filter((m) => m.modality === "image")
  .map((m) => m.name);
for (const floating of [false, true]) {
  await key("Meta+d");
  if (floating) {
    await key("m");
    const st = await stage();
    await p.mouse.move(...st.at(0.42, 0.25));
    await p.mouse.down();
    await p.mouse.move(...st.at(0.58, 0.42), { steps: 6 });
    await p.mouse.up();
    await pause();
  }
  for (const [w, h] of [
    [960, 600],
    [1100, 700],
    [1280, 800],
    [1440, 900],
    [1920, 1080],
  ])
    for (const panels of [true, false]) {
      await p.setViewportSize({ width: w, height: h });
      const shown = (await p.locator(".edp-panel").count()) > 0;
      if (shown !== panels)
        await p
          .locator(".edp-head")
          .getByRole("button", { name: /panels/ })
          .click();
      await p.locator(".edp-head").getByRole("button", { name: "Fit to window" }).click();
      await pause(350);
      const tag = `${w} x ${h}, panels ${panels ? "on" : "off"}, ${floating ? "selection" : "docked"}`;
      const m = await p.evaluate(() => {
        const r = (q) => document.querySelector(q).getBoundingClientRect();
        const [st, ba] = [r(".edp-stage"), r(".edp-ai")];
        const n = document.querySelector(".edp-ai .model-select-name");
        return {
          inside:
            ba.left >= st.left &&
            ba.right <= st.right &&
            ba.top >= st.top &&
            ba.bottom <= st.bottom,
          width: Math.round(ba.width),
          rows: [...document.querySelectorAll(".edp-ai-row")].map((e) =>
            Math.round(e.offsetHeight),
          ),
          cut: n.scrollWidth > n.clientWidth,
          head: Math.max(
            ...[...document.querySelectorAll(".edp-head button")].map(
              (e) => e.getBoundingClientRect().right,
            ),
          ),
          docked: document.querySelector(".edp-ai").classList.contains("is-docked"),
        };
      });
      check(
        m.inside && !m.cut,
        `${tag}: bar ${m.width} px inside the stage, full name (rows ${m.rows.join("/")}, ${m.docked ? "docked" : "floating"})`,
      );
      check(
        m.rows.every((r) => r < 40) && m.head <= w,
        `${tag}: rows do not wrap, header ends at ${Math.round(m.head)}`,
      );
      await shot(`4-bar-${w}-${panels ? "panels" : "wide"}-${floating ? "sel" : "docked"}`);
      if (!panels) continue;
      await pick.click();
      await pause(300);
      const sw = menu.getByRole("switch", { name: "Show all compatible models" });
      if (!(await sw.isChecked())) await sw.click();
      await pause(200);
      const l = await p.evaluate(() => {
        const pop = document.querySelector(".model-pop").getBoundingClientRect();
        const cells = [...document.querySelectorAll(".model-pop .model-row .menu-text")];
        const rec = [...document.querySelectorAll(".model-pop [cmdk-group]")].find((g) =>
          /^recommended/i.test(g.querySelector("[cmdk-group-heading]")?.textContent ?? ""),
        );
        return {
          width: Math.round(pop.width),
          height: Math.round(pop.height),
          inside:
            pop.left >= 0 && pop.right <= innerWidth && pop.top >= 0 && pop.bottom <= innerHeight,
          cut: cells.filter((c) => c.scrollWidth > c.clientWidth).map((c) => c.textContent),
          badges: rec?.querySelectorAll(".mt-pick").length ?? -1,
        };
      });
      check(l.inside, `${tag}: list ${l.width} x ${l.height} inside the window`);
      check(l.cut.length === 0, `${tag}: no name cut ${l.cut.join("; ")}`);
      check(l.badges === 0, `${tag}: no Recommended badge inside the Recommended group`);
      if (w >= 1280) {
        // Worst case: rows with their own reason, so the reason column takes room too.
        const cut = await p.evaluate((all) => {
          const row = document.querySelector(".model-pop .model-row:has(.mt-elo):has(.mt-prov)");
          const text = row.querySelector(".menu-text");
          const was = text.textContent;
          const why = document.createElement("span");
          why.className = "mt-why";
          why.textContent = "Follows instructions";
          row.querySelector(".mt-name").after(why);
          const bad = all.filter((n) => {
            text.textContent = n;
            return text.scrollWidth > text.clientWidth;
          });
          text.textContent = was;
          why.remove();
          return bad;
        }, names);
        check(
          names.length > 100 && cut.length === 0,
          `${tag}: ${names.length} snapshot names fit next to a reason ${cut.join("; ")}`,
        );
      }
      await shot(`5-list-${w}-${floating ? "sel" : "docked"}`);
      await p.keyboard.press("Escape");
      await pause(150);
    }
}
check(errors.length === 0, `no page errors ${errors.join(" | ")}`);
await b.close();
