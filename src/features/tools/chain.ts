/**
 * Chain builder (Phase 9): a list of simple steps → the core's chain steps (`src-tauri/src/chains.rs`).
 * A generation step takes its image from an earlier step (its output or, for a video, its last frame);
 * a concat step joins earlier video steps. Placeholders are `{{step:N}}` / `{{step:N:last_frame}}`.
 */
import { buildInput, defaultValues, fieldOf, type Values } from "../../catalog/input";
import { cheapestFirst, estimateCost } from "../../catalog/price";
import type { CatalogModel, ImageRole, Task } from "../../catalog/types";
import { readWorkflow } from "../../catalog/workflow";
import type { ChainStep } from "../../core";
import { offerKey } from "../../data/catalog";

export interface BuilderStep {
  kind: "generate" | "concat";
  /** `offerKey` of the catalog model (generations). */
  offer: string;
  prompt: string;
  /** 0 = no input; else the 1-based step whose result is the input image. */
  from: number;
  /** Use the last frame of that step (a video) instead of its output. */
  lastFrame: boolean;
  values: Values;
  /** Concat: the 1-based steps whose videos are joined, in order. */
  join: number[];
}

export const emptyStep = (p: Partial<BuilderStep> = {}): BuilderStep => ({
  kind: "generate",
  offer: "",
  prompt: "",
  from: 0,
  lastFrame: false,
  values: {},
  join: [],
  ...p,
});

const PLACEHOLDER = "@chain-source";

/** The model's task for this step: image-to-video / edit when it gets an input, else text-to-x. */
export function stepTask(m: CatalogModel, withInput: boolean): Task | undefined {
  const want: Task[] = withInput ? ["i2v", "edit", "r2v"] : ["t2i", "t2v"];
  return want.find((t) => m.tasks.includes(t));
}

/** The image field that takes the input, preferring a start-frame slot. */
function inputSlot(m: CatalogModel): { field: string; role: ImageRole } | null {
  for (const s of m.media.images ?? []) {
    if (s.roles?.[0] === "first") return { field: s.field, role: "first" };
  }
  const s = m.media.images?.[0];
  return s ? { field: s.field, role: s.roles?.[0] ?? "reference" } : null;
}

/** Models a step can use: with an input image when `withInput`, else text-to-image/-video. */
export function stepModels(catalog: CatalogModel[], withInput: boolean): CatalogModel[] {
  return catalog.filter((m) => !!stepTask(m, withInput) && (!withInput || !!inputSlot(m)));
}

export type BuildError =
  "empty" | "model" | "order" | "lastFrame" | "task" | "prompt" | "concatTwo" | "concatVideos";

export type BuildResult =
  { steps: ChainStep[]; total: number | null } | { error: BuildError; at: number };

export function buildSteps(builder: BuilderStep[], catalog: CatalogModel[]): BuildResult {
  const steps: ChainStep[] = [];
  let total: number | null = 0;
  const kinds: ("image" | "video")[] = [];
  for (const [i, b] of builder.entries()) {
    const at = i + 1;
    if (b.kind === "concat") {
      if (b.join.length < 2) return { error: "concatTwo", at };
      if (b.join.some((n) => n >= at || kinds[n - 1] !== "video"))
        return { error: "concatVideos", at };
      steps.push({
        label: `Concat ${b.join.join(" + ")}`,
        kind: "edit",
        op: "concat",
        input: { asset_ids: b.join.map((n) => `{{step:${n}}}`) },
      });
      kinds.push("video");
      continue;
    }
    const m = catalog.find((x) => offerKey(x) === b.offer);
    if (!m) return { error: "model", at };
    const withInput = b.from > 0;
    if (withInput && b.from >= at) return { error: "order", at };
    if (b.lastFrame && kinds[b.from - 1] !== "video") return { error: "lastFrame", at };
    if (!stepTask(m, withInput)) return { error: "task", at };
    const slot = withInput ? inputSlot(m) : null;
    if (withInput && !slot) return { error: "task", at };
    const promptless = m.promptField === null;
    if (!promptless && !b.prompt.trim()) return { error: "prompt", at };
    const built = buildInput(m, {
      prompt: b.prompt,
      values: b.values,
      snippets: [],
      images: slot ? [{ assetId: PLACEHOLDER, role: slot.role, field: slot.field }] : [],
      videos: [],
      loras: [],
    });
    const source = `{{step:${b.from}${b.lastFrame ? ":last_frame" : ""}}}`;
    const input = JSON.parse(
      JSON.stringify(built).replaceAll(`{{asset:${PLACEHOLDER}}}`, source),
    ) as Record<string, unknown>;
    const estimate = estimateCost(m, built, 1)?.totalUsd ?? null;
    total = total === null || estimate === null ? null : total + estimate;
    steps.push({
      label: m.name,
      kind: "generate",
      provider: m.provider,
      model: m.model,
      input,
      estimatedCostUsd: estimate,
      roles: slot ? { [slot.field]: slot.role } : {},
    });
    kinds.push(m.modality === "video" ? "video" : "image");
  }
  if (!steps.length) return { error: "empty", at: 0 };
  return { steps, total };
}

/** What each step produces, or null while its model is not chosen. */
export function stepKinds(steps: BuilderStep[], catalog: CatalogModel[]) {
  return steps.map((s): "image" | "video" | null => {
    if (s.kind === "concat") return "video";
    const m = catalog.find((x) => offerKey(x) === s.offer);
    return m ? (m.modality === "video" ? "video" : "image") : null;
  });
}

/** Rewrites every step number (`from`, `join`); `to` returns 0 for a step that is gone. */
const renumber = (steps: BuilderStep[], to: (n: number) => number): BuilderStep[] =>
  steps.map((s) => ({
    ...s,
    from: s.from && to(s.from),
    join: s.join
      .map(to)
      .filter(Boolean)
      .sort((a, b) => a - b),
  }));

/** Inserts a step so that it becomes index `at`; later steps keep their sources. */
export function insertStep(steps: BuilderStep[], at: number, step: BuilderStep): BuilderStep[] {
  const next = renumber(steps, (n) => (n > at ? n + 1 : n));
  return [...next.slice(0, at), step, ...next.slice(at)];
}

/** Removes a step; steps that used its result take its own source instead. */
export function removeStep(steps: BuilderStep[], index: number): BuilderStep[] {
  const gone = steps[index];
  if (!gone) return steps;
  const n = index + 1;
  const rewired = steps
    .filter((_, k) => k !== index)
    .map((s) => (s.from === n ? { ...s, from: gone.from, lastFrame: gone.lastFrame } : s));
  return renumber(rewired, (k) => (k === n ? 0 : k > n ? k - 1 : k));
}

const uses = (s: BuilderStep | undefined, n: number) =>
  !!s && (s.kind === "concat" ? s.join.includes(n) : s.from === n);

/** Neighbours can swap unless the later one works on the earlier one's result. */
export const canSwap = (steps: BuilderStep[], upper: number) =>
  upper >= 0 && upper + 1 < steps.length && !uses(steps[upper + 1], upper + 1);

export function swapSteps(steps: BuilderStep[], upper: number): BuilderStep[] {
  const [a, b] = [steps[upper], steps[upper + 1]];
  if (!a || !b || !canSwap(steps, upper)) return steps;
  const [x, y] = [upper + 1, upper + 2];
  const next = steps.map((s, k) => (k === upper ? b : k === upper + 1 ? a : s));
  return renumber(next, (n) => (n === x ? y : n === y ? x : n));
}

const cheapest = (list: CatalogModel[]) => cheapestFirst(list)[0];

/** The starter chain: text to image → image to video → image to video from its last frame → concat. */
export function starterChain(catalog: CatalogModel[], prompt = ""): BuilderStep[] {
  const image = cheapest(catalog.filter((m) => m.modality === "image" && m.tasks.includes("t2i")));
  const video = cheapest(
    stepModels(catalog, true).filter((m) => m.modality === "video" && m.tasks.includes("i2v")),
  );
  return [
    emptyStep({ offer: image ? offerKey(image) : "", prompt }),
    emptyStep({ offer: video ? offerKey(video) : "", prompt, from: 1 }),
    emptyStep({ offer: video ? offerKey(video) : "", prompt, from: 2, lastFrame: true }),
    emptyStep({ kind: "concat", join: [2, 3] }),
  ];
}

/** Starting points; models are the cheapest that fit, so the price is a floor to change from. */
export const TEMPLATES = ["clip", "retouch", "story"] as const;
export type ChainTemplate = (typeof TEMPLATES)[number];

export function chainFrom(
  template: ChainTemplate,
  catalog: CatalogModel[],
  prompt = "",
): BuilderStep[] {
  const story = starterChain(catalog, prompt);
  if (template === "story") return story;
  const clip = story.slice(0, 2);
  if (template === "clip") return clip;
  const edit = cheapest(
    stepModels(catalog, true).filter((m) => m.modality === "image" && m.tasks.includes("edit")),
  );
  return insertStep(clip, 1, emptyStep({ offer: edit ? offerKey(edit) : "", from: 1 })).map(
    (s, k) => (k === 2 ? { ...s, from: 2 } : s),
  );
}

/** Changed settings of a saved step; values equal to the model's defaults stay out. */
function savedValues(m: CatalogModel, input: Record<string, unknown>): Values {
  const defaults = defaultValues(m);
  const fields = [
    ...m.controls.flatMap((c) => (c.field && c.kind !== "camera" ? [c.field] : [])),
    ...Object.keys(m.extra),
  ];
  const out: Values = {};
  for (const k of fields) {
    const v = fieldOf(input, k);
    if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") continue;
    if (v !== defaults[k] && v !== m.extra[k]?.default) out[k] = v;
  }
  return out;
}

/** Builder steps back from saved chain steps (best effort: prompt, model, source, settings). */
export function fromSteps(steps: ChainStep[], catalog: CatalogModel[]): BuilderStep[] {
  return steps.map((s) => {
    if (s.kind === "edit") {
      const ids = (s.input.asset_ids as string[] | undefined) ?? [];
      return emptyStep({
        kind: "concat",
        join: ids.map((x) => Number(/\{\{step:(\d+)/.exec(x)?.[1] ?? 0)).filter(Boolean),
      });
    }
    const m = catalog.find((x) => x.provider === s.provider && x.model === s.model);
    const text = JSON.stringify(s.input);
    const src = /\{\{step:(\d+)(:last_frame)?\}\}/.exec(text);
    const field = m?.promptField === undefined ? "prompt" : m.promptField;
    const input = m?.workflow ? readWorkflow(m.workflow, s.input) : s.input;
    const prompt = field ? fieldOf(input, field) : "";
    return emptyStep({
      offer: m ? offerKey(m) : `${s.provider}:${s.model}`,
      prompt: typeof prompt === "string" ? prompt : "",
      values: m ? savedValues(m, input) : {},
      from: src ? Number(src[1]) : 0,
      lastFrame: !!src?.[2],
    });
  });
}
