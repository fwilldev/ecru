/**
 * The activity commands for the browser preview (no core): an in-memory log with the core's step
 * rules (docs/activity.md) and sample entries for every kind and state, so the popover and the
 * Activity page can be seen, tested and screenshotted. The app never calls it inside Ecru.
 */
import type { UnlistenFn } from "@tauri-apps/api/event";
import type {
  Activity,
  ActivityBegin,
  ActivityDetail,
  ActivityFinish,
  ActivityQuery,
  ActivityStep,
  ActivityStepReq,
} from "../core";
import type { Asset } from "./assets";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const rows = new Map<string, ActivityDetail>();
const listeners = new Set<(a: Activity) => void>();
let retention = "30";
let seq = 0;

const strip = (a: ActivityDetail): Activity => {
  const copy: ActivityDetail = { ...a, steps: a.steps.map((s) => ({ ...s })) };
  delete copy.request;
  delete copy.trace;
  return copy;
};

function emit(a: ActivityDetail) {
  a.updatedAt = Math.max(Date.now(), a.updatedAt + 1);
  const out = strip(a);
  listeners.forEach((l) => l(out));
}

const terminal = (s: Activity["state"]) => s === "done" || s === "failed" || s === "cancelled";

export const activityMock = {
  async list(q: ActivityQuery): Promise<Activity[]> {
    const search = q.search?.toLowerCase();
    return [...rows.values()]
      .filter(
        (a) =>
          (q.includeDismissed || !a.dismissed) &&
          (q.before === undefined || a.createdAt < q.before) &&
          (!q.state || q.state.includes(a.state)) &&
          (!q.kind || q.kind.includes(a.kind)) &&
          (!q.project || a.project?.toLowerCase() === q.project.toLowerCase()) &&
          (!search ||
            [a.title, a.model, a.provider, a.error, a.id, a.project].some((x) =>
              x?.toLowerCase().includes(search),
            )),
      )
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, q.limit ?? 200)
      .map(strip);
  },

  async get(id: string): Promise<ActivityDetail> {
    const a = rows.get(id);
    if (!a) throw new Error(`no activity ${id}`);
    return { ...a, steps: a.steps.map((s) => ({ ...s })) };
  },

  async begin(req: ActivityBegin): Promise<string> {
    const now = Date.now();
    const id = `act_mock${(++seq).toString(36)}${now.toString(36)}`;
    const a: ActivityDetail = {
      id,
      kind: req.kind,
      source: req.source,
      title: req.title ?? null,
      state: "preparing",
      project: req.project ?? null,
      provider: req.provider ?? null,
      model: req.model ?? null,
      count: req.count ?? 1,
      jobIds: [],
      outputs: [],
      costUsd: null,
      costEstimated: false,
      dismissed: false,
      createdAt: now,
      updatedAt: now,
      steps: [],
      request: req.request ?? null,
      trace: null,
    };
    rows.set(id, a);
    emit(a);
    return id;
  },

  /** Same key and job while running: updated in place; a new key closes the running step. */
  async step(req: ActivityStepReq): Promise<null> {
    const a = rows.get(req.id);
    if (!a || terminal(a.state)) return null;
    const now = Date.now();
    const jobId = req.jobId ?? null;
    const same = [...a.steps]
      .reverse()
      .find((s) => s.key === req.key && (s.jobId ?? null) === jobId && s.state === "running");
    if (same) {
      Object.assign(same, {
        params: req.params ?? same.params,
        state: req.state,
        fraction: req.fraction ?? same.fraction,
        detail: req.detail ?? same.detail,
        endedAt: req.state === "running" ? null : now,
      });
    } else {
      for (const s of a.steps)
        if (s.state === "running" && (s.jobId ?? null) === jobId) {
          s.state = "done";
          s.endedAt = now;
        }
      a.steps.push({
        key: req.key,
        params: req.params,
        state: req.state,
        startedAt: now,
        endedAt: req.state === "running" ? null : now,
        fraction: req.fraction ?? null,
        detail: req.detail ?? null,
        jobId,
      });
    }
    if (jobId && !a.jobIds.includes(jobId)) a.jobIds.push(jobId);
    if (req.key === "queued" && a.state === "preparing") a.state = "queued";
    if (req.key === "running" || req.key === "progress" || req.key === "toolRun")
      a.state = "running";
    emit(a);
    return null;
  },

  async finish(req: ActivityFinish): Promise<null> {
    const a = rows.get(req.id);
    if (!a || terminal(a.state)) return null;
    const now = Date.now();
    for (const s of a.steps)
      if (s.state === "running") {
        s.state = req.state === "done" ? "done" : req.errorStep === s.key ? "failed" : "skipped";
        s.endedAt = now;
      }
    Object.assign(a, {
      state: req.state,
      error: req.error ?? null,
      errorStep: req.errorStep ?? null,
      outputs: [...a.outputs, ...(req.outputs ?? [])],
      finishedAt: now,
    });
    emit(a);
    return null;
  },

  async dismiss(ids: string[]): Promise<null> {
    for (const id of ids) {
      const a = rows.get(id);
      if (!a) continue;
      a.dismissed = true;
      emit(a);
    }
    return null;
  },

  async remove(ids: string[]): Promise<null> {
    ids.forEach((id) => rows.delete(id));
    return null;
  },

  async clear(req: { finishedOnly: boolean }): Promise<null> {
    for (const [id, a] of rows) if (!req.finishedOnly || terminal(a.state)) rows.delete(id);
    return null;
  },

  async listen(cb: (a: Activity) => void): Promise<UnlistenFn> {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },

  async retention(): Promise<string> {
    return retention;
  },

  async setRetention(days: string): Promise<null> {
    retention = days;
    return null;
  },
};

/* Sample history */

let seeded = false;

const step = (
  key: string,
  at: number,
  ms: number | null,
  over: Partial<ActivityStep> = {},
): ActivityStep => ({
  key,
  state: ms === null ? "running" : "done",
  startedAt: at,
  endedAt: ms === null ? null : at + ms,
  ...over,
});

const PROVIDER_ERROR =
  'provider_error · HTTP 422 from fal.ai: {"detail":[{"loc":["body","image_size"],"msg":"value is not a valid enumeration member; permitted: \'square_hd\', \'square\', \'portrait_4_3\', \'portrait_16_9\', \'landscape_4_3\', \'landscape_16_9\'","type":"type_error.enum","ctx":{"enum_values":["square_hd","square","portrait_4_3","portrait_16_9","landscape_4_3","landscape_16_9"]}}],"request_id":"0e9a2c71-6b0d-4c41-9a51-2f8d9b1c1d55"}';

/** Fills the log once with sample entries; `assets` are the preview's sample assets. */
export function seedActivityMock(assets: Asset[], now = Date.now()) {
  if (seeded) return;
  seeded = true;
  const done = assets.filter((a) => a.status === "done");
  const images = done.filter((a) => a.kind === "image");
  const img = (i: number) => images[i % Math.max(1, images.length)]?.id;
  const ids = (...i: number[]) => i.map(img).filter((x): x is string => !!x);
  const flux = done.find((a) => a.kind === "image") ?? images[0];
  const base = (over: Partial<ActivityDetail> & Pick<ActivityDetail, "id" | "createdAt">) => {
    const a: ActivityDetail = {
      kind: "generate",
      source: "composer",
      title: null,
      state: "done",
      project: null,
      provider: "fal",
      model: "fal-ai/flux-2-pro",
      count: 1,
      jobIds: [],
      outputs: [],
      costUsd: null,
      costEstimated: false,
      dismissed: false,
      updatedAt: over.createdAt,
      steps: [],
      request: null,
      trace: null,
      ...over,
    };
    a.updatedAt = Math.max(a.updatedAt, a.finishedAt ?? a.createdAt);
    rows.set(a.id, a);
  };
  const request = (model: string, prompt: string, extra: Record<string, unknown> = {}) => ({
    provider: model.split("/")[0] === "fal-ai" ? "fal" : "spicyapi",
    model,
    input: { prompt, image_size: "portrait_4_3", num_inference_steps: 28, seed: 418_223, ...extra },
    estimatedCostUsd: 0.05,
    project: "Neon Courier",
    threads: ids(3, 4).map((id, i) => ({
      sourceAssetId: id,
      role: i ? "style" : "reference",
      slotField: "image_urls",
    })),
    loras: [{ loraId: "lora_mira", name: "Mira v3", scale: 0.8 }],
    authorization: "Bearer sk-live-should-never-show",
  });

  // 1. Running training with the pod phase (another project).
  let t = now - 14 * MIN;
  base({
    id: "act_sample_training",
    kind: "training",
    source: "loras",
    title: "Mira v3",
    state: "running",
    project: "Character work",
    provider: "runpod",
    model: "ostris/ai-toolkit · flux.1",
    createdAt: t,
    updatedAt: now - 20_000,
    costUsd: 0.42,
    costEstimated: true,
    links: { trainingId: "tr_sample_mira", loraId: "lora_mira" },
    steps: [
      step("upload", t, 48_000, { params: { name: "mira-dataset.zip", mb: 86 }, fraction: 1 }),
      step("podPhase", t + 50_000, 95_000, { params: { phase: "pod" } }),
      step("podPhase", t + 145_000, null, {
        params: { phase: "boot" },
        detail: "RTX 4090 · EU-RO-1 · $0.69/h",
      }),
    ],
    request: { name: "Mira v3", trainer: "runpod:ai-toolkit", steps: 2000, images: 24 },
  });

  // 2. Preparing: a LoRA going up to the provider.
  t = now - 2 * MIN;
  base({
    id: "act_sample_preparing",
    state: "preparing",
    provider: "spicyapi",
    model: "flux-dev-lora",
    count: 2,
    createdAt: t,
    updatedAt: now - 3000,
    steps: [
      step("budget", t, 120),
      step("loraResolve", t + 150, 900, { params: { name: "Mira v3" } }),
      step("loraUpload", t + 1100, null, { params: { name: "Mira v3", mb: 164 }, fraction: 0.62 }),
    ],
    request: request("flux-dev-lora", "Mira at the night market, rain, neon reflections"),
  });

  // 3. Queued at the provider.
  t = now - 50_000;
  base({
    id: "act_sample_queued",
    state: "queued",
    provider: "spicyapi",
    model: "wan-2.5-i2v",
    createdAt: t,
    updatedAt: now - 5000,
    jobIds: ["job_sample_q1"],
    costUsd: 0.25,
    costEstimated: true,
    steps: [
      step("budget", t, 80),
      step("preflight", t + 100, 700),
      step("refsPrepare", t + 820, 1600, { params: { n: 1 } }),
      step("submit", t + 2500, 600, { params: { n: 1, total: 1 }, jobId: "job_sample_q1" }),
      step("queued", t + 3200, null, { params: { position: 3 }, jobId: "job_sample_q1" }),
    ],
    request: request("wan-2.5-i2v", "Slow push-in on the courier under a flickering sign"),
  });

  // 4. Preflight failure (never reached the provider).
  t = now - 25 * MIN;
  base({
    id: "act_sample_preflight",
    state: "failed",
    provider: "fal",
    model: "fal-ai/flux-2-pro/edit",
    createdAt: t,
    finishedAt: t + 1400,
    error:
      "inputs: image_urls[0] is 6240×4160 px; this model takes at most 4096 px on the long side. Shrink the reference or let Ecru downscale it.",
    errorStep: "preflight",
    steps: [
      step("budget", t, 90),
      step("preflight", t + 100, 1300, {
        state: "failed",
        detail: "image_urls[0]: 6240×4160 > 4096",
      }),
    ],
    request: request("fal-ai/flux-2-pro/edit", "Swap the jacket for a yellow raincoat"),
  });

  // 5. LoRA upload failure.
  t = now - 40 * MIN;
  base({
    id: "act_sample_lora",
    state: "failed",
    provider: "spicyapi",
    model: "flux-dev-lora",
    createdAt: t,
    finishedAt: t + 74_000,
    error:
      "LoRA upload failed: the provider closed the connection after 71 MB (HTTP 413 Payload Too Large).",
    errorStep: "loraUpload",
    steps: [
      step("budget", t, 70),
      step("loraResolve", t + 90, 600, { params: { name: "Neon Alley" } }),
      step("loraUpload", t + 700, 73_000, {
        state: "failed",
        params: { name: "Neon Alley", mb: 228 },
        fraction: 0.31,
        detail: "HTTP 413 Payload Too Large",
      }),
    ],
    request: request("flux-dev-lora", "Neon alley, rain, cinematic wide shot"),
  });

  // 6. Three jobs, one failed: done with a summary.
  t = now - 70 * MIN;
  const jobs = ["job_sample_a1", "job_sample_a2", "job_sample_a3"];
  base({
    id: "act_sample_multi",
    state: "done",
    project: "Neon Courier",
    provider: "fal",
    model: flux?.model ?? "fal-ai/flux-2-pro",
    count: 3,
    jobIds: jobs,
    outputs: ids(0, 1),
    costUsd: 0.1,
    createdAt: t,
    finishedAt: t + 41_000,
    error: "1 of 3 failed: provider_error · content policy: the output was flagged and withheld",
    steps: [
      step("budget", t, 60),
      step("preflight", t + 80, 500),
      ...jobs.flatMap((j, i) => {
        const s = t + 700 + i * 400;
        return [
          step("submit", s, 380, { params: { n: i + 1, total: 3 }, jobId: j }),
          step("progress", s + 400, 18_000 + i * 2000, {
            params: { step: 28, total: 28 },
            fraction: 1,
            jobId: j,
          }),
          i === 1
            ? step("failed", s + 19_000 + i * 2000, 0, {
                state: "failed",
                jobId: j,
                detail: "content policy: the output was flagged and withheld",
              })
            : step("saved", s + 19_000 + i * 2000, 900, { params: { n: 1 }, jobId: j }),
        ];
      }),
    ],
    request: request(flux?.model ?? "fal-ai/flux-2-pro", "The courier on a rooftop, dawn"),
  });

  // 7. Long provider error with a JSON trace.
  t = now - 3 * HOUR;
  base({
    id: "act_sample_provider",
    state: "failed",
    provider: "fal",
    model: "fal-ai/flux-2-pro",
    jobIds: ["job_sample_e1"],
    createdAt: t,
    finishedAt: t + 6200,
    error: PROVIDER_ERROR,
    errorStep: "running",
    steps: [
      step("budget", t, 50),
      step("preflight", t + 60, 420),
      step("submit", t + 500, 700, { params: { n: 1, total: 1 }, jobId: "job_sample_e1" }),
      step("running", t + 1200, 5000, {
        state: "failed",
        jobId: "job_sample_e1",
        detail: "HTTP 422",
      }),
    ],
    request: request("fal-ai/flux-2-pro", "Portrait, studio light", { image_size: "4:5" }),
    trace: [
      {
        step: "submit",
        request: {
          method: "POST",
          url: "https://queue.fal.run/fal-ai/flux-2-pro",
          headers: { authorization: "Key fal-should-never-show" },
          body: { prompt: "Portrait, studio light", image_size: "4:5" },
        },
        response: { status: 200, body: { request_id: "0e9a2c71", status: "IN_QUEUE" } },
      },
      {
        step: "status",
        response: {
          status: 422,
          body: {
            detail: [
              { loc: ["body", "image_size"], msg: "value is not a valid enumeration member" },
            ],
          },
        },
      },
    ],
  });

  // 8. Hires chain, done.
  t = now - 5 * HOUR;
  base({
    id: "act_sample_chain",
    kind: "chain",
    source: "chain",
    title: "Hires",
    project: "Neon Courier",
    provider: null,
    model: null,
    outputs: ids(2),
    costUsd: 0.04,
    createdAt: t,
    finishedAt: t + 96_000,
    links: { chainRunId: "run_sample_hires" },
    steps: [
      step("chainStep", t, 52_000, { params: { n: 1, total: 2, name: "Upscale ×4 (local)" } }),
      step("chainStep", t + 52_000, 44_000, { params: { n: 2, total: 2, name: "Refine · SDXL" } }),
      step("saved", t + 96_000, 300, { params: { n: 1 } }),
    ],
    request: { name: "Hires", steps: 2, source: img(2), target: 2304 },
  });

  // 9. Local upscale, done.
  t = now - 6 * HOUR;
  base({
    id: "act_sample_upscale",
    kind: "upscale",
    source: "tools",
    title: "Real-ESRGAN ×4",
    provider: "local",
    model: null,
    outputs: ids(5),
    createdAt: t,
    finishedAt: t + 18_400,
    steps: [
      step("toolRun", t, 16_800, { params: { tool: "Real-ESRGAN" }, fraction: 1 }),
      step("render", t + 16_800, 1200),
      step("saved", t + 18_000, 400, { params: { n: 1 } }),
    ],
    request: { assetId: img(5), height: 2160 },
  });

  // 10. Yesterday and before: import, export, auto-tag, a cancelled media tool, a dataset export.
  t = now - DAY - 2 * HOUR;
  base({
    id: "act_sample_import",
    kind: "import",
    source: "library",
    title: "moodboard-03.jpg",
    provider: null,
    model: null,
    outputs: ids(6),
    createdAt: t,
    finishedAt: t + 900,
    steps: [step("import", t, 900, { params: { n: 1 } })],
  });
  base({
    id: "act_sample_autotag",
    kind: "autoTag",
    source: "composer",
    provider: "openrouter",
    model: "deepseek/deepseek-v4.1-flash",
    createdAt: t + 5 * MIN,
    finishedAt: t + 5 * MIN + 2100,
    steps: [step("autoTag", t + 5 * MIN, 2100, { detail: "neon, rain, courier" })],
  });
  base({
    id: "act_sample_trim",
    kind: "mediaTool",
    source: "tools",
    title: "Trim",
    state: "cancelled",
    provider: "local",
    model: null,
    createdAt: t + 30 * MIN,
    finishedAt: t + 30 * MIN + 4000,
    steps: [step("toolRun", t + 30 * MIN, 4000, { params: { tool: "trim" }, state: "skipped" })],
  });
  base({
    id: "act_sample_export",
    kind: "export",
    source: "library",
    title: "12 assets.zip",
    provider: null,
    model: null,
    createdAt: now - 3 * DAY,
    finishedAt: now - 3 * DAY + 5200,
    dismissed: true,
    steps: [step("export", now - 3 * DAY, 5200, { detail: "~/Downloads/ecru-export.zip" })],
  });
  base({
    id: "act_sample_dataset",
    kind: "dataset",
    source: "loras",
    title: "Mira dataset",
    provider: null,
    model: null,
    project: "Character work",
    createdAt: now - 4 * DAY,
    finishedAt: now - 4 * DAY + 3100,
    steps: [step("export", now - 4 * DAY, 3100, { params: {} })],
  });

  // Older generations, enough to page through ("Load more").
  for (let i = 0; i < 240; i++) {
    t = now - 5 * DAY - i * 7 * HOUR;
    const failed = i % 9 === 4;
    base({
      id: `act_sample_old${String(i).padStart(3, "0")}`,
      state: failed ? "failed" : "done",
      dismissed: true,
      provider: i % 3 ? "fal" : "spicyapi",
      model: i % 3 ? "fal-ai/flux-2-pro" : "flux-dev-lora",
      project: i % 4 ? "Neon Courier" : null,
      jobIds: [`job_sample_o${i}`],
      outputs: failed ? [] : ids(i),
      costUsd: failed ? null : 0.03,
      createdAt: t,
      finishedAt: t + 15_000,
      error: failed ? "provider_error · timed out after 600 s" : null,
      errorStep: failed ? "running" : null,
      steps: [
        step("preflight", t, 300),
        step("submit", t + 300, 500, { params: { n: 1, total: 1 }, jobId: `job_sample_o${i}` }),
        step("running", t + 800, 14_000, {
          jobId: `job_sample_o${i}`,
          state: failed ? "failed" : "done",
        }),
      ],
    });
  }
}
