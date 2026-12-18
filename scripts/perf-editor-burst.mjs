// Editor frame-time probe with trackpad-like input: wheel events are dispatched inside the page at
// 120 Hz without waiting (as a trackpad sends them), with a complex selection (magic wand on a photo).
// Prints frame times and the main-thread time spent per event. Usage: `pnpm exec vite --port 5651`,
// then `node scripts/perf-editor-burst.mjs http://localhost:5651 [dpr]`.
/* global window, document, requestAnimationFrame, WheelEvent, PointerEvent */
import { webkit } from "playwright";

const [base = "http://localhost:5651", dpr = "2"] = process.argv.slice(2);
const b = await webkit.launch();
const p = await b.newPage({
  viewport: { width: 1512, height: 945 },
  deviceScaleFactor: Number(dpr),
});
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const pause = (ms = 400) => p.waitForTimeout(ms);

await p.goto(`${base}/#/library`);
const tile = p.locator(".tile:has(.tile-media img)").nth(4);
await tile.waitFor({ timeout: 20000 });
await tile.click();
await p.keyboard.press("e");
await p.locator(".edp-stage").waitFor({ timeout: 15000 });
await pause(1500);
const size = await p.evaluate(() => {
  const s = document.querySelector(".edp-stage");
  return s ? `${s.clientWidth}x${s.clientHeight}` : "?";
});
const box = await p.locator(".edp-stage").boundingBox();
const at = (fx, fy) => [box.x + fx * box.width, box.y + fy * box.height];

/** 2 s of wheel events at 120 Hz (ctrl = pinch zoom), measured with rAF deltas. */
async function burst(name, { ctrl = false, cursor = false } = {}) {
  const r = await p.evaluate(
    async ({ ctrl, cursor }) => {
      const el = document.querySelector(".edp-stage");
      const rect = el.getBoundingClientRect();
      const frames = [];
      let last = performance.now();
      let run = true;
      const loop = (t) => {
        frames.push(t - last);
        last = t;
        if (run) requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
      let busy = 0;
      let n = 0;
      await new Promise((done) => {
        const t0 = performance.now();
        const id = window.setInterval(() => {
          const k = Math.floor((performance.now() - t0) / 500) % 2 ? -1 : 1;
          const x = rect.left + rect.width * (0.4 + 0.2 * Math.random());
          const y = rect.top + rect.height * (0.4 + 0.2 * Math.random());
          const s = performance.now();
          if (cursor)
            el.dispatchEvent(
              new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }),
            );
          else
            el.dispatchEvent(
              new WheelEvent("wheel", {
                deltaX: ctrl ? 0 : 6 * k,
                deltaY: ctrl ? -3 * k : 4 * k,
                ctrlKey: ctrl,
                clientX: x,
                clientY: y,
                bubbles: true,
                cancelable: true,
              }),
            );
          busy += performance.now() - s;
          n++;
          if (performance.now() - t0 > 2000) {
            window.clearInterval(id);
            done();
          }
        }, 8);
      });
      await new Promise((r) => setTimeout(r, 100));
      run = false;
      return { frames: frames.slice(1), busy, n };
    },
    { ctrl, cursor },
  );
  const f = r.frames.sort((a, z) => a - z);
  const avg = f.reduce((s, v) => s + v, 0) / Math.max(1, f.length);
  console.log(
    `${name.padEnd(30)} fps=${(1000 / avg).toFixed(0).padStart(3)} p95=${(f[Math.floor(f.length * 0.95)] ?? 0).toFixed(0).padStart(4)}ms max=${(f.at(-1) ?? 0).toFixed(0).padStart(4)}ms events=${r.n} handler=${(r.busy / r.n).toFixed(2)}ms/event`,
  );
}

console.log(`stage ${size} css px, dpr ${dpr}`);
await burst("no selection: pan");
await burst("no selection: pinch zoom", { ctrl: true });
await p.keyboard.press("b");
await burst("no selection: brush cursor", { cursor: true });
// Complex selection: magic wand on the photo.
await p.keyboard.press("w");
await pause(200);
await p.mouse.click(...at(0.5, 0.5));
await pause(800);
const segs = await p.evaluate(() => window.__edpOutlineSegments ?? "n/a");
console.log(`outline segments: ${segs}`);
await burst("wand selection: idle ants", { cursor: true });
await burst("wand selection: pan");
await burst("wand selection: pinch zoom", { ctrl: true });
await p.keyboard.press("b");
await burst("wand selection: brush cursor", { cursor: true });
console.log(errors.length ? `page errors: ${errors.join(" | ")}` : "no page errors");
await b.close();
