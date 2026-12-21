/**
 * Guided model choice for the editor's AI actions (docs/editor.md, "AI actions"): each model's edit
 * style, derived from catalog data and the Arena edit board (never a hand-kept list of offers), and
 * per action the compatible models in recommendation order with a short reason per row.
 *
 * Edit styles (`actions.ts › editStyle`):
 * - `instruct`: follows commands ("remove these plants"): an entry on the Arena image edit board or
 *   the curated family tag `instruct-edit` (`config/model-capabilities.yaml`).
 * - `inpaint`: a mask field and not instruct: needs a description of the new content.
 * - `img2img`: other edit models (repaint the crop from a description, no mask).
 * - `task`: a model made for the action's own task (eraser, outpainter, relighter, …).
 */
import { intelVersion, modelIntel } from "../../../catalog/intel";
import { refinerOf } from "../../../catalog/refiner";
import { modelKey } from "../../../catalog/merge";
import type { CatalogModel } from "../../../catalog/types";
import { isLocal } from "../local/catalog";
import { ACTION_DEFS, editStyle, type ActionId } from "./actions";

/** Why a model is listed for an action: the reason chip of its row. */
export type Reason = "instruct" | "describe" | "noPrompt" | "local" | "task" | "img2img";

export interface Choice {
  model: CatalogModel;
  reason: Reason;
  recommended: boolean;
}

/** Arena image edit Elo of an edit model, if ranked. */
export const editElo = (m: CatalogModel): number | undefined =>
  m.tasks.includes("edit") ? modelIntel(m, "edit").elo?.value : undefined;

/** Instruction models of the recommended group of an instruction action. */
const TOP = 6;
/** Instruction models recommended after an action's own models. */
const BACKUP = 3;
/** Inpaint models recommended for Fill. */
const INPAINT_TOP = 4;

/** The first `n` models of `list` with every offer of them (a model offered by five providers counts once). */
function top(list: CatalogModel[], n: number): CatalogModel[] {
  const keys: string[] = [];
  return list.filter((m) => {
    const k = modelKey(m, "edit");
    if (!keys.includes(k)) {
      if (keys.length >= n) return false;
      keys.push(k);
    }
    return true;
  });
}

/** Best Arena edit Elo first, then cheapest; unranked models after the ranked ones. */
function byElo(list: CatalogModel[]): CatalogModel[] {
  const price = (m: CatalogModel) => m.priceHint?.usd ?? Number.MAX_VALUE;
  return [...list].sort(
    (a, b) => (editElo(b) ?? -Infinity) - (editElo(a) ?? -Infinity) || price(a) - price(b),
  );
}

/**
 * The models that can run `a`, recommended ones first (in recommendation order), each with its
 * reason. Models that cannot do the action are never listed: inpaint models never run instruction
 * edits or Remove (an empty description), img2img models only Fill (behind "Show all").
 */
export function choicesFor(a: ActionId, catalog: CatalogModel[]): Choice[] {
  // The prompt bar asks for every action on each render (availability of the action list); the
  // catalog array is replaced, never changed in place, so it keys the cache with the intel version.
  let byKey = choiceCache.get(catalog);
  if (!byKey) choiceCache.set(catalog, (byKey = new Map()));
  const key = `${a}|${intelVersion()}`;
  const hit = byKey.get(key);
  if (hit) return hit;
  const list = computeChoices(a, catalog);
  byKey.set(key, list);
  return list;
}

const choiceCache = new WeakMap<CatalogModel[], Map<string, Choice[]>>();

function computeChoices(a: ActionId, catalog: CatalogModel[]): Choice[] {
  const def = ACTION_DEFS[a];
  const local = catalog.filter(isLocal).filter((m) => m.purpose === def.local);
  const ready = local.filter((m) => m.installed);
  const later = local.filter((m) => !m.installed);
  const images = catalog.filter((m) => m.modality === "image" && !isLocal(m));
  const own = images.filter((m) => def.tasks.some((t) => m.tasks.includes(t)));
  const editors = images.filter(
    (m) => m.tasks.includes("edit") && !own.includes(m) && !!m.media.images?.length,
  );
  const style = new Map(editors.map((m) => [m, editStyle(m)]));
  const instruct = byElo(editors.filter((m) => style.get(m) === "instruct"));
  const inpaint = editors.filter((m) => style.get(m) === "inpaint");
  const img2img = editors.filter((m) => style.get(m) === "img2img");

  const reason = (m: CatalogModel): Reason => {
    if (isLocal(m)) return "local";
    if (def.prompt === "none") return "noPrompt";
    if (own.includes(m) || a === "detail") return "task";
    const s = style.get(m);
    return s === "instruct" ? "instruct" : s === "inpaint" ? "describe" : "img2img";
  };
  const pack = (rec: CatalogModel[], rest: CatalogModel[]): Choice[] => {
    const seen = new Set<CatalogModel>();
    const out: Choice[] = [];
    for (const [list, recommended] of [
      [rec, true],
      [rest, false],
    ] as const)
      for (const m of list)
        if (!seen.has(m)) {
          seen.add(m);
          out.push({ model: m, reason: reason(m), recommended });
        }
    return out;
  };

  switch (a) {
    case "instruct": {
      // The best ranked models; unranked instruction models fill a short list up to BACKUP.
      const ranked = top(
        instruct.filter((m) => editElo(m) !== undefined),
        TOP,
      );
      const models = new Set(ranked.map((m) => modelKey(m, "edit"))).size;
      const fillUp = instruct.filter((m) => editElo(m) === undefined);
      return pack([...ranked, ...top(fillUp, Math.max(0, BACKUP - models))], instruct);
    }
    case "fill":
      return pack(
        [...top(inpaint, INPAINT_TOP), ...top(instruct, BACKUP)],
        [...inpaint, ...instruct, ...img2img],
      );
    case "remove":
      return pack([...ready, ...own, ...top(instruct, BACKUP), ...later], instruct);
    case "expand":
      return pack(
        [...ready, ...own, ...top(inpaint, BACKUP), ...top(instruct, BACKUP)],
        [...inpaint, ...instruct],
      );
    case "bg_replace":
      return pack([...own, ...top(instruct, BACKUP)], [...instruct, ...inpaint]);
    case "relight":
      return pack([...own, ...top(instruct, BACKUP)], instruct);
    case "detail":
      return pack(
        images.filter((m) => !m.tasks.includes("upscale") && !!refinerOf(m)),
        [],
      );
    default:
      return pack([...ready, ...own, ...later], []);
  }
}

/** Every model that can run `a`, recommended first. */
export const modelsFor = (a: ActionId, catalog: CatalogModel[]): CatalogModel[] =>
  choicesFor(a, catalog).map((c) => c.model);

export type Unavailable =
  { reason: "local" } | { reason: "selection" } | { reason: "noModel"; tasks: string[] };

/** Why `a` cannot run now, or null. `extract` is local and only needs a selection. */
export function unavailable(
  a: ActionId,
  catalog: CatalogModel[],
  hasSelection: boolean,
): Unavailable | null {
  const def = ACTION_DEFS[a];
  if (def.selection === "need" && !hasSelection) return { reason: "selection" };
  if (def.result === "local") return null;
  if (modelsFor(a, catalog).length) return null;
  const tasks: string[] = [...def.tasks];
  if (def.editFallback) tasks.push("edit");
  if (a === "detail") tasks.push("hires");
  return { reason: "noModel", tasks };
}

const usable = (m: CatalogModel) => !isLocal(m) || m.installed;

/**
 * The model an action starts with: the user's last choice for it (an offer key) while it can still
 * run the action, else the best recommended usable model, else the first usable one.
 */
export function defaultChoice(
  choices: Choice[],
  last: string | undefined,
  key: (m: CatalogModel) => string,
): CatalogModel | undefined {
  const prev = last ? choices.find((c) => key(c.model) === last && usable(c.model)) : undefined;
  return (
    prev?.model ??
    choices.find((c) => c.recommended && usable(c.model))?.model ??
    choices.find((c) => usable(c.model))?.model ??
    choices[0]?.model
  );
}

/** What a run of `a` will change, as an i18n key under `editorAi.effect`. */
export function effectKey(a: ActionId, hasSel: boolean, layer: boolean): string {
  const def = ACTION_DEFS[a];
  if (def.result === "selection") return "select";
  if (a === "extract") return "extract";
  if (a === "split") return "split";
  if (a === "expand") return "expand";
  if (a === "bg_remove") return "bgRemove";
  if (a === "bg_replace") return hasSel ? "bgReplaceSel" : "bgReplace";
  if (layer) return "layer";
  if (hasSel && def.selection !== "none") return a === "upscale" || a === "face" ? "tight" : "sel";
  return "whole";
}
