// Brush probe (WebKit, preview data, nothing paid): 120 Hz pointer strokes dispatched in the page on a
// 4000 × 6000 photo-like layer. Matrix: tool × size × selection × zoom; prints per-event cost, frame
// times, stroke start and end latency, main-thread stalls in the 3 s after the stroke (autosave) and
// the React components rendered per move. Usage: `pnpm exec vite --port 5651`, then
// `node scripts/perf-editor-brush.mjs http://localhost:5651 [dpr] [json file]`.
/* global window, document, requestAnimationFrame, PointerEvent, DataTransfer, DragEvent, ImageData */
import { writeFileSync } from "node:fs";
import { webkit } from "playwright";

const [base = "http://localhost:5651", dpr = "2", out] = process.argv.slice(2);
const [W, H] = [4000, 6000];
const b = await webkit.launch();
const p = await b.newPage({
  viewport: { width: 1512, height: 945 },
  deviceScaleFactor: Number(dpr),
});
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const pause = (ms = 400) => p.waitForTimeout(ms);

// React's own commit hook counts the components that really rendered; no counters in the app.
await p.addInitScript(() => {
  const r = (window.__renders = { on: false, commits: 0, names: {} });
  const walk = (f, prev) => {
    if (!f || f === prev) return;
    if (typeof f.type === "function" && f.flags & 1) {
      const n = f.type.displayName || f.type.name || "?";
      r.names[n] = (r.names[n] ?? 0) + 1;
    }
    if (f.child !== prev?.child) for (let c = f.child; c; c = c.sibling) walk(c, c.alternate);
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onCommitFiberUnmount() {},
    onCommitFiberRoot(_id, root) {
      if (!r.on) return;
      r.commits++;
      walk(root.current, root.current.alternate);
    },
  };
});

await p.goto(`${base}/#/editor`);
await p.getByRole("combobox", { name: "Canvas size" }).click();
await p.getByRole("option", { name: /Custom/ }).click();
await p.getByRole("spinbutton", { name: "Width" }).fill(String(W));
await p.getByRole("spinbutton", { name: "Height" }).fill(String(H));
await p.getByRole("button", { name: "Create canvas" }).click();
await p.locator(".edp-stage").waitFor({ timeout: 15000 });
await pause(1000);

// A photo-like image (soft shapes plus grain) dropped on the canvas as a layer.
await p.evaluate(
  async ([w, h]) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d");
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    g.fillStyle = "rgb(120,130,140)";
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 400; i++) {
      const [x, y, r] = [rnd() * w, rnd() * h, 80 + rnd() * 500];
      const f = g.createRadialGradient(x, y, 0, x, y, r);
      const col = [rnd(), rnd(), rnd()].map((v) => Math.round(v * 255)).join(",");
      f.addColorStop(0, `rgba(${col},0.8)`);
      f.addColorStop(1, `rgba(${col},0)`);
      g.fillStyle = f;
      g.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    for (let y = 0; y < h; y += 500) {
      const img = g.getImageData(0, y, w, 500);
      for (let i = 0; i < img.data.length; i += 4) {
        const n = (rnd() - 0.5) * 24;
        img.data[i] += n;
        img.data[i + 1] += n;
        img.data[i + 2] += n;
      }
      g.putImageData(new ImageData(img.data, w, 500), 0, y);
    }
    const blob = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.95));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], "photo.jpg", { type: "image/jpeg" }));
    document
      .querySelector(".edp-stage-wrap")
      .dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  },
  [W, H],
);
await p.waitForFunction(() => window.ecruEditor.state().doc.layers.length === 2, null, {
  timeout: 60000,
});
await pause(4000);
const box = await p.locator(".edp-stage").boundingBox();
const fit = p.locator(".edp-head").getByRole("button", { name: "Fit to window" });

/** One stroke (a curve across the middle of the view) and the `after` ms that follow it. */
const stroke = (after = 3000, ms = 700) =>
  p.evaluate(
    async ({ after, ms }) => {
      const el = document.querySelector(".edp-stage");
      const rect = el.getBoundingClientRect();
      const s = window.ecruEditor.state();
      const half = [
        Math.min(rect.width * 0.4, s.doc.width * s.view.zoom * 0.42),
        Math.min(rect.height * 0.35, s.doc.height * s.view.zoom * 0.42),
      ];
      const at = (k) => {
        const a = k * Math.PI * 4;
        return {
          clientX: rect.left + rect.width / 2 + Math.cos(a) * half[0] * (1 - k * 0.6),
          clientY: rect.top + rect.height / 2 + Math.sin(a) * half[1] * (1 - k * 0.6),
        };
      };
      const send = (type, k) =>
        el.dispatchEvent(
          new PointerEvent(type, {
            ...at(k),
            bubbles: true,
            cancelable: true,
            pointerId: 1,
            pointerType: "mouse",
            button: type === "pointermove" ? -1 : 0,
            buttons: 1,
          }),
        );
      const timed = (fn) => {
        const t = performance.now();
        fn();
        return performance.now() - t;
      };
      const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      // Main-thread stalls: gaps of a 0 ms timer (WebKit has no long-task observer).
      const gaps = [];
      const frames = [];
      let phase = "stroke";
      let run = true;
      let last = performance.now();
      const tick = () => {
        const t = performance.now();
        if (t - last > 50) gaps.push([phase, Math.round(t - last)]);
        last = t;
        if (run) setTimeout(tick, 0);
      };
      tick();
      let lf = performance.now();
      const loop = (t) => {
        if (phase === "stroke") frames.push(t - lf);
        lf = t;
        if (run) requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
      send("pointermove", 0);
      await frame();
      const t0 = performance.now();
      const downSync = timed(() => send("pointerdown", 0));
      await frame();
      const down = performance.now() - t0;
      window.__renders.commits = 0;
      window.__renders.names = {};
      window.__renders.on = true;
      let busy = 0;
      let worst = 0;
      let n = 0;
      await new Promise((done) => {
        const start = performance.now();
        const id = setInterval(() => {
          const k = (performance.now() - start) / ms;
          const d = timed(() => send("pointermove", Math.min(1, k)));
          busy += d;
          worst = Math.max(worst, d);
          n++;
          if (k >= 1) {
            clearInterval(id);
            done();
          }
        }, 8);
      });
      await frame();
      window.__renders.on = false;
      const { commits, names } = window.__renders;
      phase = "end";
      const t1 = performance.now();
      const upSync = timed(() => send("pointerup", 1));
      await frame();
      const up = performance.now() - t1;
      phase = "after";
      await new Promise((r) => setTimeout(r, after));
      run = false;
      frames.sort((a, z) => a - z);
      return {
        event: busy / n,
        worst,
        events: n,
        fps: 1000 / (frames.reduce((a, v) => a + v, 0) / frames.length),
        p95: frames[Math.floor(frames.length * 0.95)],
        downSync,
        down,
        upSync,
        up,
        gaps,
        commits,
        names,
      };
    },
    { after, ms },
  );

const key = async (k) => {
  await p.locator(".edp").focus();
  await p.keyboard.press(k);
  await pause(250);
};
const f = (v, n = 1) => v.toFixed(n).padStart(6);
const rows = [];
const line = (name, r) => {
  rows.push({ name, ...r });
  const stall = (ph) =>
    r.gaps
      .filter((g) => g[0] === ph)
      .map((g) => g[1])
      .join(",") || "-";
  console.log(
    `${name.padEnd(38)} event=${f(r.event, 2)} worst=${f(r.worst)} fps=${f(r.fps, 0)} p95=${f(r.p95)} down=${f(r.downSync)}/${f(r.down)} up=${f(r.upSync)}/${f(r.up)} renders/event=${(r.commits / r.events).toFixed(2)} stalls stroke:${stall("stroke")} end:${stall("end")} after:${stall("after")}`,
  );
};

console.log(`document ${W} x ${H}, 2 layers, stage ${box.width} x ${box.height}, dpr ${dpr}`);
console.log("times in ms; down and up: handler / until the next frame is done; stalls > 50 ms");
for (const sel of ["none", "complex"]) {
  if (sel === "complex") {
    await fit.click();
    await key("w");
    await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await p.waitForFunction(() => !!window.ecruEditor.state().sel, null, { timeout: 60000 });
    await pause(1500);
  }
  for (const zoom of ["fit", "100 %"]) {
    if (zoom === "fit") await fit.click();
    else await p.locator(".edp-zoom").click();
    await pause(500);
    for (const [k, tool] of [
      ["b", "brush"],
      ["Shift+E", "eraser"],
      ["q", "selbrush"],
    ])
      for (const size of [40, 500]) {
        await key(k);
        const now = await p.evaluate(
          ([t, z]) => {
            const s = window.ecruEditor.state();
            s[t].size = z;
            return s.tool;
          },
          [tool, size],
        );
        if (now !== tool) throw new Error(`tool ${now}, wanted ${tool}`);
        // Only pixel strokes autosave, and at 100 % it is the same work as at fit.
        const after = tool !== "selbrush" && zoom === "fit" ? 3000 : 600;
        line(`${tool} ${size} px, sel ${sel}, ${zoom}`, await stroke(after));
        if (tool === "selbrush") {
          await p.keyboard.press("Meta+z");
          await pause(300);
        }
      }
  }
}
// The autosave of one stroke must not hit the next one.
await key("b");
await stroke(1000, 400);
line("brush 500 px, 1 s after a stroke", await stroke(3000, 2000));
const names = {};
for (const r of rows) for (const [n, v] of Object.entries(r.names)) names[n] = (names[n] ?? 0) + v;
const total = rows.reduce((a, r) => a + r.events, 0);
console.log(
  `components rendered during ${total} moves: ${
    Object.entries(names)
      .sort((a, z) => z[1] - a[1])
      .slice(0, 12)
      .map(([n, v]) => `${n} ${v}`)
      .join(", ") || "none"
  }`,
);
if (out) writeFileSync(out, JSON.stringify(rows, null, 1));
console.log(errors.length ? `page errors: ${errors.join(" | ")}` : "no page errors");
await b.close();
