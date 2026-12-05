// Timeline stress run in a real WebKit engine (Playwright's WebKit build, the engine behind
// WKWebView): loads the stress fixture, zooms fully out, then pans and zooms for a while and
// samples rendered nodes and the RSS of all WebKit processes.
// Usage: pnpm dev & node scripts/stress-timeline.mjs [assets=2000] [seconds=300] [out.json]
// Exits non-zero when the node cap at minimum zoom is exceeded or memory keeps growing.
/* global window, document */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { webkit } from "playwright";

const count = Number(process.argv[2] ?? 2000);
const seconds = Number(process.argv[3] ?? 300);
const out = process.argv[4];
const base = process.env.BASE ?? "http://localhost:1420/";
/** Same value as MAX_NODES in src/features/timeline/lod.ts. */
const NODE_CAP = Number(process.env.NODE_CAP ?? 400);

const mockTauri = () => {
  let id = 0;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback: () => ++id,
    invoke: async (cmd) => {
      if (cmd === "router_status")
        return { state: "healthy", port: 41234, version: "0.1.0", error: null };
      if (cmd === "plugin:event|listen") return ++id;
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
};

/** RSS in MB of every process of Playwright's WebKit build (UI, WebContent, networking, GPU). */
function webkitRss() {
  const ps = execFileSync("ps", ["-axo", "rss=,command="], { encoding: "utf8" });
  let kb = 0;
  for (const line of ps.split("\n")) {
    if (!line.includes("ms-playwright/webkit")) continue;
    kb += Number(line.trim().split(/\s+/)[0]) || 0;
  }
  return Math.round(kb / 1024);
}

const browser = await webkit.launch();
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
await page.addInitScript(mockTauri);
let crashed = false;
page.on("crash", () => (crashed = true));
await page.goto(`${base}?platform=macos&stress=${count}#/studio`);
await page.waitForSelector(".react-flow__renderer", { timeout: 60_000 });
await page.waitForTimeout(1500);

const counts = () =>
  page.evaluate(() => ({
    nodes: document.querySelectorAll(".react-flow__node").length,
    edges: document.querySelectorAll(".react-flow__edge").length,
    imgs: document.querySelectorAll(".tl-view img").length,
    videos: document.querySelectorAll(".tl-view video").length,
    dom: document.getElementsByTagName("*").length,
    clusters: Number(document.querySelector(".tl-lod")?.getAttribute("data-points") ?? 0),
  }));

// Fully zoomed out: "fit all" (Shift+1) frames every asset, clamped to the minimum zoom.
const fitAll = async () => {
  await page.keyboard.press("Shift+Digit1");
  await page.waitForTimeout(400);
};
await page.click(".tl-toolbar h2");
await fitAll();
await page.waitForTimeout(1500);
const minZoom = { zoom: await page.textContent(".tl-zoom-value"), ...(await counts()) };
console.log("fully zoomed out:", minZoom);

const samples = [];
const start = Date.now();
let i = 0;
while (!crashed && Date.now() - start < seconds * 1000) {
  // One cycle: click into the overview (zooms to the card level there), drag-pan, pinch a little,
  // then fit everything again.
  const target = await page.evaluate((n) => {
    // A drawn cluster pixel, so the click lands on assets rather than empty grid.
    const c = document.querySelector(".tl-clusters");
    if (!c) return null;
    const ctx = c.getContext("2d");
    const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
    const hits = [];
    for (let y = 0; y < height; y += 6)
      for (let x = 0; x < width; x += 6) if (data[(y * width + x) * 4 + 3] > 0) hits.push([x, y]);
    const [x, y] = hits[(n * 7919) % Math.max(1, hits.length)] ?? [0, 0];
    const r = c.getBoundingClientRect();
    return { x: r.left + (x * r.width) / width, y: r.top + (y * r.height) / height };
  }, i);
  if (target) await page.mouse.click(target.x, target.y);
  await page.waitForTimeout(350);
  await page.mouse.move(1000, 600);
  await page.mouse.down();
  await page.mouse.move(500, 640, { steps: 10 });
  await page.mouse.up();
  await page.keyboard.down("Control");
  for (let k = 0; k < 3; k++) await page.mouse.wheel(0, i % 2 ? -20 : 20);
  await page.keyboard.up("Control");
  await page.waitForTimeout(250);
  const mid = { zoom: await page.textContent(".tl-zoom-value"), ...(await counts()) };
  await fitAll();
  const low = await counts();
  if (i++ % 5 === 0) {
    const s = { t: Math.round((Date.now() - start) / 1000), rssMb: webkitRss(), mid, low };
    samples.push(s);
    console.log(JSON.stringify(s));
  }
}
await browser.close();

const rss = samples.map((s) => s.rssMb);
const third = Math.max(1, Math.floor(rss.length / 3));
const avg = (l) => Math.round(l.reduce((a, b) => a + b, 0) / Math.max(1, l.length));
const result = {
  engine: "playwright-webkit",
  assets: count,
  seconds,
  crashed,
  minZoom,
  maxNodes: Math.max(minZoom.nodes, ...samples.map((s) => Math.max(s.mid.nodes, s.low.nodes))),
  rssFirstThirdMb: avg(rss.slice(0, third)),
  rssLastThirdMb: avg(rss.slice(-third)),
  rssMaxMb: Math.max(0, ...rss),
  samples,
};
console.log(JSON.stringify({ ...result, samples: undefined }, null, 2));
if (out) writeFileSync(out, JSON.stringify(result, null, 2));
const growing = result.rssLastThirdMb > result.rssFirstThirdMb * 1.5 + 100;
if (crashed || minZoom.nodes > NODE_CAP || growing) process.exit(1);
