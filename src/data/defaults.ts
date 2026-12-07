import { cheapestFirst } from "../catalog/price";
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

/** Settings key of the provider picked per merged model (JSON `{ [modelKey]: provider }`). */
export const SETTING_PROVIDER_CHOICE = "composer.providerChoice";

export function providerChoices(settings: Record<string, string>): Record<string, string> {
  try {
    const v: unknown = JSON.parse(settings[SETTING_PROVIDER_CHOICE] ?? "{}");
    return v && typeof v === "object" ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/**
 * The offer a merged model (`merge.ts` key) runs on: the provider last picked for it, else the
 * first provider (in `providers` order) with a default model for the modality (Settings ›
 * Providers) that offers it, else the cheapest. Among one provider's offers the cheapest wins.
 */
export function preferredOffer(
  offers: CatalogModel[],
  key: string,
  settings: Record<string, string>,
  providers: string[],
): CatalogModel | undefined {
  const on = (p: string | undefined) =>
    p ? cheapestFirst(offers.filter((o) => o.provider === p))[0] : undefined;
  const modality = offers[0]?.modality;
  const defaults = modality ? providers.filter((p) => settings[defaultModelKey(p, modality)]) : [];
  return (
    on(providerChoices(settings)[key]) ?? defaults.map(on).find(Boolean) ?? cheapestFirst(offers)[0]
  );
}
