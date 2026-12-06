/**
 * Chain builder (Phase 9): a list of simple steps → the core's chain steps (`src-tauri/src/chains.rs`).
 * A generation step takes its image from an earlier step (its output or, for a video, its last frame);
 * a concat step joins earlier video steps. Placeholders are `{{step:N}}` / `{{step:N:last_frame}}`.
 */
import { buildInput, type Values } from "../../catalog/input";
import { estimateCost } from "../../catalog/price";
import type { CatalogModel, ImageRole, Task } from "../../catalog/types";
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
  const want: Task[] = withInput ? ["i2v", "edit", "i2i", "r2v"] : ["t2i", "t2v"];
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

const cheapest = (list: CatalogModel[]) =>
  [...list].sort((a, b) => (a.priceHint?.usd ?? Infinity) - (b.priceHint?.usd ?? Infinity))[0];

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

/** Builder steps back from saved chain steps (best effort: prompt, model, source). */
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
    return emptyStep({
      offer: m ? offerKey(m) : `${s.provider}:${s.model}`,
      prompt: field && typeof s.input[field] === "string" ? (s.input[field] as string) : "",
      from: src ? Number(src[1]) : 0,
      lastFrame: !!src?.[2],
    });
  });
}
