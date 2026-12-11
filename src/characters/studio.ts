import { buildInput, defaultValues, type Values } from "../catalog/input";
import { estimateCost, type Estimate } from "../catalog/price";
import type { CatalogModel } from "../catalog/types";
import type { JobRequest } from "../core";
import { makeAsset, newAssetId, rng, type Asset } from "../data/assets";
import { actions, awaitJob, getState, live } from "../data/store";
import { characterTag } from "../data/trash";
import type { View } from "./characters";

/** Aspect ratio per view, the first one the model offers. */
const RATIOS: Record<"portrait" | "full", string[]> = {
  portrait: ["1:1", "3:4", "4:5", "2:3"],
  full: ["9:16", "2:3", "3:4", "4:5", "1:1"],
};

export interface Step {
  view: View;
  model: CatalogModel;
  prompt: string;
  /** Library asset ids sent as references (face, body). */
  refs: string[];
  count: number;
  /** Cheapest price tier for the chosen aspect ratio (quality, resolution …) instead of the model defaults. */
  draft?: boolean;
  /** Aspect ratio wanted instead of the view's default, when the model offers it. */
  ratio?: string;
  /** The character's name: its results carry it as a tag (`characterTag`). */
  character?: string;
}

export function stepValues(s: Pick<Step, "view" | "model" | "draft" | "ratio">): Values {
  const v = defaultValues(s.model);
  const aspect = s.model.controls.find((c) => c.kind === "aspect_ratio");
  if (aspect && aspect.kind === "aspect_ratio") {
    const want = [
      ...(s.ratio ? [s.ratio] : []),
      ...RATIOS[s.view === "face" || s.view === "profile" ? "portrait" : "full"],
    ];
    const pick = want.find((r) => aspect.options.includes(r));
    if (pick) v[aspect.field] = pick;
  }
  const p = s.model.pricing;
  if (s.draft && p?.tiers.length) {
    const fixed = aspect?.field;
    const best = p.tiers
      .filter((t) => !fixed || t.variant[fixed] === undefined || t.variant[fixed] === v[fixed])
      .sort((a, b) => a.usd - b.usd)[0];
    for (const [k, val] of Object.entries(best?.variant ?? {})) if (k !== fixed) v[k] = val;
  }
  return v;
}

export function stepInput(s: Step): Record<string, unknown> {
  return buildInput(s.model, {
    prompt: s.prompt,
    values: stepValues(s),
    snippets: [],
    images: s.refs.map((assetId) => ({ assetId, role: "reference" })),
    videos: [],
    loras: [],
  });
}

export const stepEstimate = (s: Step): Estimate | null =>
  estimateCost(s.model, stepInput(s), s.count);

/** Field each reference lands in, for the timeline threads. */
function threads(s: Step, input: Record<string, unknown>) {
  const field = (id: string) =>
    (s.model.media.images ?? []).find((slot) =>
      JSON.stringify(input[slot.field] ?? "").includes(id),
    )?.field ?? null;
  return s.refs.map((id) => ({ sourceAssetId: id, role: "reference", slotField: field(id) }));
}

/**
 * Runs one wizard step through the same preflight, budget and job path as the Composer and waits
 * for the results. `onJobs` gets the job ids once submitted. Sample scenarios fake the result with
 * placeholder art.
 */
export async function runStep(s: Step, onJobs?: (ids: string[]) => void): Promise<Asset[]> {
  const input = stepInput(s);
  if (getState().scenario !== "live") {
    await new Promise((r) => setTimeout(r, 900));
    const rnd = rng(Date.now());
    const made = Array.from({ length: s.count }, (_, k) => {
      const a = makeAsset({
        model: s.model,
        task: s.refs.length ? "edit" : "t2i",
        request: {
          prompt: s.prompt,
          values: stepValues(s),
          snippets: [],
          images: [],
          videos: [],
          loras: [],
        },
        refs: s.refs.map((assetId) => ({ assetId, role: "reference", field: "image" })),
        theme: "portrait-red",
        createdAt: Date.now() + k,
        id: newAssetId(rnd),
        seed: Math.floor(rnd() * 999_999),
        rnd,
      });
      return { ...a, ratio: s.view === "face" || s.view === "profile" ? "1x1" : "3x4" } as Asset;
    });
    actions.addAssets(made);
    return made;
  }
  const req: JobRequest = {
    provider: s.model.provider,
    model: s.model.model,
    input,
    // The quote sees the references (after the router's upload); the catalog is the fallback.
    estimatedCostUsd:
      (await live.quote(s.model, input)) ?? estimateCost(s.model, input, 1)?.totalUsd ?? null,
    project: getState().project,
    threads: threads(s, input),
  };
  const tag = s.character ? characterTag(s.character) : "";
  const ids = await live.run(req, s.count, undefined, tag || undefined);
  onJobs?.(ids);
  const results = await Promise.all(ids.map(awaitJob));
  return results.flat().filter((a) => a.kind === "image");
}
