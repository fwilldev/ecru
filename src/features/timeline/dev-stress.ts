/**
 * Debug builds only: `ECRU_STRESS=<assets> ECRU_STRESS_SECS=<n>` loads the stress fixture and drives the
 * timeline itself (fit, zoom in, pan, fit again) inside the real Tauri window, logging the rendered node
 * count to the app log every 10 s. Memory is measured from outside (scripts/stress-tauri.sh).
 */
import { invoke } from "@tauri-apps/api/core";
import { actions } from "../../data/store";
import { studioView } from "../studio/view";

interface DevStress {
  assets: number;
  secs: number;
}

const counts = () => ({
  nodes: document.querySelectorAll(".react-flow__node").length,
  edges: document.querySelectorAll(".react-flow__edge").length,
  imgs: document.querySelectorAll(".tl-view img").length,
  dom: document.getElementsByTagName("*").length,
  clusters: Number(document.querySelector(".tl-lod")?.getAttribute("data-points") ?? 0),
});

export async function runDevStress() {
  const opts = await invoke<DevStress | null>("dev_stress").catch(() => null);
  if (!opts) return;
  actions.setScenario(opts.assets > 2000 ? "stress5000" : "stress");
  await new Promise((r) => setTimeout(r, 2000));
  const log = (line: string) => invoke("dev_log", { line }).catch(() => undefined);
  const start = Date.now();
  let step = 0;
  let next = 0;
  void log(`stress start ${JSON.stringify({ ...opts, ...counts() })}`);
  const timer = setInterval(() => {
    const t = (Date.now() - start) / 1000;
    if (t > opts.secs) {
      clearInterval(timer);
      studioView.fit();
      setTimeout(() => void log(`stress end ${JSON.stringify(counts())}`), 500);
      return;
    }
    // 8 s cycle: fully zoomed out, card level in a moving spot, pan across, back out.
    const phase = step++ % 80;
    if (phase === 0) studioView.fit();
    else if (phase === 20 || (phase > 20 && phase < 60)) {
      const zoom = phase < 40 ? 0.3 : 0.7;
      studioView.setViewport({
        x: -((step * 211) % 40000) * zoom - (phase - 20) * 40,
        y: -((step * 7) % 600) * zoom,
        zoom,
      });
    }
    if (t >= next) {
      next += 10;
      void log(`stress t=${Math.round(t)} ${JSON.stringify({ phase, ...counts() })}`);
    }
  }, 100);
}

/**
 * Debug builds only: `ECRU_SMOKE=1` with the mock provider running (scripts/mock-provider.mjs) and its
 * key in the profile drives the live path in the real window: catalog → Composer → preflight → submit →
 * job event → timeline card → thumbnail over media://. Results go to the app log (scripts/smoke-tauri.sh).
 */
export async function runDevSmoke() {
  const on = await invoke<boolean>("dev_smoke").catch(() => false);
  if (!on) return;
  const { actions, getState, catalogOf, live } = await import("../../data/store");
  const log = (line: string) => invoke("dev_log", { line }).catch(() => undefined);
  const until = async (what: string, ok: () => boolean, ms = 30_000) => {
    const end = Date.now() + ms;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  };
  try {
    await until("catalog", () => catalogOf(getState()).some((m) => m.provider === "mock"));
    await until("library", () => getState().library === "ready");
    const before = getState().assets.length;
    await actions.createProject("Smoke");
    actions.setModality("image");
    actions.setTask("t2i");
    const model = catalogOf(getState()).find((m) => m.model === "mock/still-fast");
    if (!model) throw new Error("mock/still-fast missing");
    actions.setModel(model.name);
    actions.composer({ prompt: "a red paper lantern, smoke test", count: 2 });
    void log(`smoke composer ${getState().composer.offer}`);
    actions.generate();
    await until(
      "two placeholders",
      () => getState().assets.filter((a) => a.status === "running").length >= 1,
      10_000,
    );
    void log(`smoke submitted ${JSON.stringify({ preflight: getState().preflight })}`);
    await until(
      "two results",
      () => getState().assets.filter((a) => a.status === "done").length >= before + 2,
      60_000,
    );
    await new Promise((r) => setTimeout(r, 1500));
    const imgs = [...document.querySelectorAll<HTMLImageElement>(".tl-view img")];
    const loaded = imgs.filter((i) => i.complete && i.naturalWidth > 0).length;
    const done = getState().assets.filter((a) => a.status === "done");
    void log(
      `smoke done ${JSON.stringify({
        assets: done.length,
        project: getState().project,
        ids: done.map((a) => a.id),
        costs: done.map((a) => a.cost),
        cards: document.querySelectorAll(".react-flow__node").length,
        imgs: imgs.length,
        loaded,
        src: imgs[0]?.src,
      })}`,
    );
    await live.loadLibrary(true);
    void log(`smoke reload ${JSON.stringify({ assets: getState().assets.length })}`);
    void log("smoke ok");
  } catch (e) {
    void log(`smoke failed ${String(e)}`);
  }
}
