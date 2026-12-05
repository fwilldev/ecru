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
