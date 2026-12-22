/**
 * Router data → the UI's `Asset` records. The Rust core merges router jobs, assets and the thread roles
 * from app.db (`LibraryItem`); this adds what the catalog knows (display name, content level, task).
 */
import { withoutRefLine } from "./refs";
import type { CatalogModel, ContentLevel, ImageRole, Task } from "../catalog/types";
import { mediaUrl, type LibraryItem, type RouterJob } from "../core";
import type { Asset, AssetRef, Ratio } from "./assets";
import { readWorkflow } from "../catalog/workflow";
import { progressView } from "./progress";

/** Percent and line of a running job: the core's progress when it has one, else the router's text. */
function progressOf(job: RouterJob | null, local: boolean): { fraction?: number; text?: string } {
  const v = progressView(job?.progressInfo, { local });
  return { fraction: v.fraction ?? undefined, text: v.text ?? job?.progress ?? undefined };
}

const ROLES: ImageRole[] = ["first", "last", "reference", "style"];
const SNIPPET = /\{\{snippet:([^}]+)\}\}/g;

export function nearestRatio(w: number, h: number): Ratio {
  const r = w / h;
  const all: [Ratio, number][] = [
    ["16x9", 16 / 9],
    ["9x16", 9 / 16],
    ["1x1", 1],
    ["3x4", 3 / 4],
  ];
  return all.reduce((a, b) => (Math.abs(b[1] - r) < Math.abs(a[1] - r) ? b : a))[0];
}

/** Job cost in USD: the provider's reported cost, else our estimate. Failed jobs cost nothing. */
export function jobCost(job: RouterJob | null): number {
  if (!job || job.status === "failed") return 0;
  if (job.cost_unit === "USD" && typeof job.cost === "number") return job.cost;
  return job.estimate_usd ?? 0;
}

function taskOf(model: CatalogModel | undefined, video: boolean, refs: AssetRef[]): Task {
  const hasRef = refs.length > 0;
  const want: Task[] = video
    ? hasRef
      ? ["i2v", "v2v", "r2v", "extend"]
      : ["t2v"]
    : hasRef
      ? ["edit", "upscale"]
      : ["t2i"];
  return want.find((t) => model?.tasks.includes(t)) ?? want[0] ?? "t2i";
}

/** Only a job still in the router's queue is running; one done without output did not succeed. */
export function statusOf(hasAsset: boolean, jobStatus?: string): Asset["status"] {
  if (hasAsset) return "done";
  return jobStatus === "failed" || jobStatus === "done" ? "failed" : "running";
}

export function toAsset(item: LibraryItem, catalog: CatalogModel[], project: string | null): Asset {
  const { asset: a, job } = item;
  const model = job
    ? catalog.find((m) => m.provider === job.provider && m.model === job.model)
    : undefined;
  const video =
    a?.mime?.startsWith("video/") ??
    (model?.modality === "video" || job?.model.startsWith("video:") === true);
  const refs: AssetRef[] = item.refs.map((r) => ({
    assetId: r.sourceAssetId,
    role: (ROLES as string[]).includes(r.role) ? (r.role as ImageRole) : "reference",
    field: r.slotField ?? "",
  }));
  // A ComfyUI job's input is the whole graph; the flat fields read back from it stand in for it.
  const raw = job?.input ?? {};
  const input = model?.workflow ? readWorkflow(model.workflow, raw) : raw;
  const promptField = model?.promptField === undefined ? "prompt" : model.promptField;
  const rawPrompt =
    (promptField && typeof input[promptField] === "string" ? input[promptField] : null) ??
    a?.prompt ??
    "";
  const presets = [...String(rawPrompt).matchAll(SNIPPET)].map((m) => m[1] ?? "");
  const prompt = withoutRefLine(String(rawPrompt).replace(SNIPPET, "").replace(/\s+/g, " ").trim());
  const negative = model?.controls.find((c) => c.kind === "negative")?.field;
  const width = a?.width ?? 0;
  const height = a?.height ?? 0;
  const status = statusOf(!!a, job?.status);
  const imported = !job && !!a;
  const content: ContentLevel = model?.content ?? "filtered";
  return {
    id: item.id,
    kind: a?.mime === "image/svg+xml" ? "svg" : video ? "video" : "image",
    status,
    createdAt: item.createdAt,
    provider: imported ? "local" : (job?.provider ?? "local"),
    model: job?.model ?? "import",
    modelName: model?.name ?? job?.model ?? a?.prompt ?? item.id,
    task: imported
      ? "import"
      : job?.provider === "local" && !model
        ? "extract"
        : taskOf(model, video, refs),
    content,
    prompt: imported ? "" : prompt,
    negative:
      negative && typeof input[negative] === "string" ? (input[negative] as string) : undefined,
    presets,
    loras: (item.loras ?? []).map((l) => ({ id: l.loraId, name: l.name, scale: l.scale })),
    input,
    refs,
    width,
    height,
    duration: a?.duration_secs ?? undefined,
    cost: jobCost(job),
    costEstimated:
      !!job &&
      job.status !== "failed" &&
      !(job.cost_unit === "USD" && typeof job.cost === "number"),
    seed: typeof input.seed === "number" ? input.seed : undefined,
    jobId: job?.id ?? "",
    jobSeconds: a && job ? Math.max(0, a.created_at - job.created_at) : 0,
    theme: "abstract-amber",
    ratio: width && height ? nearestRatio(width, height) : video ? "16x9" : "1x1",
    aspect: width && height ? width / height : undefined,
    file: {
      size: a?.bytes ?? 0,
      format: a?.mime ?? "",
      hash: a?.id ?? "",
      path: a?.path ?? "",
    },
    error: job?.status === "failed" ? (job.error ?? undefined) : undefined,
    progress: status === "running" ? progressOf(job, !!model?.workflow).fraction : undefined,
    progressText: status === "running" ? progressOf(job, !!model?.workflow).text : undefined,
    retryable: job?.retryable,
    via: job?.mcpClient,
    rating: a?.rating ?? 0,
    tags: a?.tags ? a.tags.split(/\s+/).filter(Boolean) : [],
    collections: item.collections ?? (project ? [project] : []),
    notes: a?.description ?? "",
    reviewStatus: (a?.status as Asset["reviewStatus"]) ?? "draft",
    media: a
      ? {
          // Without ffmpeg there is no preview; a video file cannot stand in for a thumbnail.
          thumb: a.preview ? mediaUrl("preview", a.id) : video ? "" : mediaUrl("asset", a.id),
          full: mediaUrl("asset", a.id),
          video: video ? mediaUrl("asset", a.id) : undefined,
        }
      : undefined,
  };
}
