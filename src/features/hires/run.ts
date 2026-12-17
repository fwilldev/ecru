/** Starting hires runs: prompt (with an automatic description for foreign pictures), steps, chain. */
import type { CatalogModel } from "../../catalog/types";
import { chainStart, type ChainRun } from "../../core";
import type { Asset } from "../../data/assets";
import { choiceFor, runAi } from "../../prompt-ai/state";
import {
  hiresPrompt,
  hiresSteps,
  isGenerator,
  resolved,
  type HiresSettings,
  type HiresSource,
} from "./hires";

export const sourceOf = (a: Asset): HiresSource => ({
  id: a.id,
  width: a.width,
  height: a.height,
  prompt: a.prompt,
  loras: a.loras.flatMap((l) => (l.id ? [{ id: l.id, name: l.name, scale: l.scale }] : [])),
  generator: a.provider && a.model ? `${a.provider}:${a.model}` : undefined,
});

/** A short description through Prompt AI's Describe (vision model); null without one or on error. */
export function describe(assetId: string): Promise<string | null> {
  if (!choiceFor("describe")) return Promise.resolve(null);
  return new Promise((resolve) => {
    runAi(
      "describe",
      { prompt: "", modality: "image", imageAssetId: assetId, task: "edit", refs: 1 },
      { onText: () => undefined, onDone: (t) => resolve(t || null), onError: () => resolve(null) },
    );
  });
}

/** The prompt of a run: a foreign picture without one gets a description first. */
export async function promptFor(src: HiresSource, s: HiresSettings): Promise<string> {
  const needs = !s.prompt.trim() && !src.prompt.trim();
  return hiresPrompt(s, src, needs ? await describe(src.id) : null);
}

/** Hires runs started in this session: their end is reported with a toast (`watchHires`). */
export const hiresRuns = new Set<string>();

/** The readable part of a failed step's error: the provider's message without router hints. */
export function stepError(msg: string): string {
  const first = msg.split("\n")[0] ?? msg;
  const provider = /HTTP \d{3}: ([^;{]+)/.exec(first)?.[1]?.trim();
  const text = provider || first;
  return text.length > 300 ? `${text.slice(0, 297)}…` : text;
}

export async function startHires(
  src: HiresSource,
  s: HiresSettings,
  catalog: CatalogModel[],
  project: string | null,
): Promise<ChainRun> {
  const r = resolved(s, catalog, src);
  const plan = hiresSteps(src, r, catalog, isGenerator(r.refiner) ? "" : await promptFor(src, s));
  if ("error" in plan) throw new Error(plan.error);
  const run = await chainStart({ name: "Hires", steps: plan.steps }, project);
  hiresRuns.add(run.id);
  return run;
}

/** Composer follow-up: each finished image of the generation gets its hires run. */
export function followUp(
  results: Promise<Asset[]>[],
  s: HiresSettings,
  catalog: () => CatalogModel[],
  project: string | null,
  onError: (e: unknown) => void,
) {
  for (const r of results)
    void r
      .then((made) => {
        const a = made.find((x) => x.kind === "image");
        return a ? startHires(sourceOf(a), s, catalog(), project) : undefined;
      })
      .catch(onError);
}
