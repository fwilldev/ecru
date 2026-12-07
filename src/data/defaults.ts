import type { CatalogModel, Modality, Task } from "../catalog/types";

/** Settings key of the Composer's last model (JSON `LastModel`), restored on start. */
export const SETTING_LAST_MODEL = "composer.lastModel";

/** Settings key of a provider's default model for a modality (router model id; missing = none). */
export const defaultModelKey = (provider: string, modality: Modality) =>
  `composer.default.${provider}.${modality}`;

export interface LastModel {
  modality: string;
  task: Task;
  offer: string;
}

const key = (m: CatalogModel) => `${m.provider}:${m.model}`;

/** The saved last model if it is still in the catalog, with its task (or the model's first one). */
export function restoreLast(
  catalog: CatalogModel[],
  saved: string | undefined,
): { model: CatalogModel; task: Task } | null {
  let last: Partial<LastModel>;
  try {
    last = JSON.parse(saved ?? "") as Partial<LastModel>;
  } catch {
    return null;
  }
  const model = catalog.find((m) => key(m) === last.offer);
  const task = model && (last.task && model.tasks.includes(last.task) ? last.task : model.tasks[0]);
  return model && task ? { model, task } : null;
}

/**
 * The model the Composer resets to: the default of the active provider, else of the first provider
 * (in `providers` order) that has one, for `modality` first and then any modality. Null = no default
 * set or the model is gone (the caller keeps its old behaviour).
 */
export function defaultModel(
  catalog: CatalogModel[],
  settings: Record<string, string>,
  providers: string[],
  modality: Modality,
): CatalogModel | null {
  const order = [...new Set(providers)];
  const modalities: Modality[] = [
    modality,
    ...(["image", "video"] as const).filter((x) => x !== modality),
  ];
  for (const mod of modalities)
    for (const p of order) {
      const id = settings[defaultModelKey(p, mod)];
      const m = id && catalog.find((x) => x.provider === p && x.model === id && x.modality === mod);
      if (m) return m;
    }
  return null;
}
