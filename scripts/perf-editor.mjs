// Editor frame-time probe in WebKit against the browser preview (sample data, nothing paid): opens an
// image, then measures frame times for pan, zoom, brush-cursor moves and idle marching ants, without
// and with a selection. Usage: `pnpm exec vite --port 5651`, then
// `node scripts/perf-editor.mjs http://localhost:5651 [dpr]`. Prints one line per scenario.
/* global window, requestAnimationFrame */
import { webkit } from "playwright";

const [base = "http://localhost:5651", dpr = "2"] = process.argv.slice(2);
const b = await webkit.launch();
const p = await b.newPage({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: Number(dpr),
});
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const pause = (ms = 400) => p.waitForTimeout(ms);

// Large document (A4 at 300 dpi, about 2480 × 3508): the size of a real photo, unlike the small
// library samples of the preview.
await p.goto(`${base}/#/editor`);
await p.getByRole("combobox", { name: "Canvas size" }).click();
await p.getByRole("option", { name: /A4 at 300 dpi/ }).click();
await p.getByRole("button", { name: "Create canvas" }).click();
await p.locator(".edp-stage").waitFor({ timeout: 15000 });
await pause(1500);
const box = await p.locator(".edp-stage").boundingBox();
const at = (fx, fy) => [box.x + fx * box.width, box.y + fy * box.height];

/** Records rAF deltas and main-thread busy time while `act` runs. */
async function measure(name, act) {
  await p.evaluate(() => {
    const w = window;
    w.__f = [];
    w.__run = true;
    let last = performance.now();
    const loop = (t) => {
      w.__f.push(t - last);
      last = t;
      if (w.__run) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
  const t0 = Date.now();
  await act();
  const wall = Date.now() - t0;
  const f = await p.evaluate(() => {
    window.__run = false;
    return window.__f.slice(1);
  });
  f.sort((a, z) => a - z);
  const avg = f.reduce((s, v) => s + v, 0) / Math.max(1, f.length);
  const p95 = f[Math.floor(f.length * 0.95)] ?? 0;
  const slow = f.filter((v) => v > 50).length;
  console.log(
    `${name.padEnd(34)} frames=${String(f.length).padStart(4)} avg=${avg.toFixed(1).padStart(6)}ms p95=${p95.toFixed(1).padStart(6)}ms max=${(f.at(-1) ?? 0).toFixed(0).padStart(5)}ms >50ms=${slow} wall=${wall}ms`,
  );
}

const pan = async () => {
  await p.mouse.move(...at(0.5, 0.5));
  for (let i = 0; i < 40; i++) await p.mouse.wheel(i % 20 < 10 ? 18 : -18, i % 20 < 10 ? 12 : -12);
};
const zoom = async () => {
  await p.mouse.move(...at(0.5, 0.5));
  await p.keyboard.down("Control");
  for (let i = 0; i < 30; i++) await p.mouse.wheel(0, i < 15 ? -20 : 20);
  await p.keyboard.up("Control");
};
const brushMoves = async () => {
  await p.keyboard.press("b");
  await pause(200);
  await p.mouse.move(...at(0.2, 0.3));
  await p.mouse.move(...at(0.8, 0.7), { steps: 60 });
};
const idle = () => pause(2000);

async function scenarios(tag) {
  await measure(`${tag} idle 2 s`, idle);
  await measure(`${tag} pan (wheel)`, pan);
  await measure(`${tag} zoom (ctrl+wheel)`, zoom);
  await measure(`${tag} brush cursor move`, brushMoves);
  await p.keyboard.press("v");
}

await scenarios("no selection");
// Rectangle-like selection with an irregular edge: ellipse marquee.
await p.keyboard.press("m");
await p.keyboard.press("Shift+m");
await pause(200);
await p.mouse.move(...at(0.3, 0.3));
await p.mouse.down();
await p.mouse.move(...at(0.7, 0.75), { steps: 10 });
await p.mouse.up();
await pause(500);
await scenarios("selection");
console.log(errors.length ? `page errors: ${errors.join(" | ")}` : "no page errors");
await b.close();
