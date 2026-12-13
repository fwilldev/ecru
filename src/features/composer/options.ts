import type { TFunction } from "i18next";
import { groupOffers } from "../../catalog/merge";
import { cheapestFirst, formatUsd, fromPrice } from "../../catalog/price";
import { modelIntel } from "../../catalog/intel";
import type { CatalogModel, Task } from "../../catalog/types";
import type { ModelOption } from "../../components";
import { PROVIDERS, offerKey } from "../../data/catalog";

/** The model picker's rows for `offers` of one task: grouped by model, cheapest offer first. */
export function modelOptions(offers: CatalogModel[], task: Task, t: TFunction): ModelOption[] {
  return groupOffers(offers, task).map((g) => {
    const sorted = cheapestFirst(g.offers);
    const from = fromPrice(g.offers);
    // ComfyUI templates are grouped together; their own family (sd1.5, flux.1, …) filters LoRAs.
    const family = g.offers[0]?.workflow ? t("composer.localGroup") : g.family;
    const twice = (m: CatalogModel) => sorted.filter((x) => x.provider === m.provider).length > 1;
    // Any offer's spelling may be the one the rankings know.
    const elos = g.offers.map((m) => modelIntel(m, task).elo).filter((e) => !!e);
    // An offer that names its variant beats an "up to" one.
    const elo = elos.find((e) => !e.upTo) ?? elos[0];
    return {
      id: g.key,
      name: g.name,
      family,
      mark: family
        .replace(/[^a-z]/gi, "")
        .slice(0, 3)
        .toUpperCase(),
      sub: t("composer.modelSub", {
        family,
        tasks: [...new Set(g.offers.flatMap((m) => m.tasks))]
          .map((k) => t(`tasks.${k}`))
          .join(" / "),
      }),
      elo: elo && {
        value: elo.value,
        title: t(elo.upTo ? "intel.eloTitleUpTo" : "intel.eloTitle", {
          ...elo,
          task: t(`tasks.${task}`),
        }),
        upTo: !!elo.upTo,
      },
      from: from ? t(`price.${from.unit}`, { price: formatUsd(from.usd) }) : undefined,
      fromUsd: from?.usd,
      providers: sorted.map((m, i) => {
        const provider = PROVIDERS[m.provider] ?? m.provider;
        return {
          id: offerKey(m),
          provider,
          // One provider with two endpoints of the model (NanoGPT): the id tells them apart.
          name: twice(m) ? t("picker.providerOffer", { provider, model: m.model }) : provider,
          price: m.workflow
            ? t("composer.localPrice")
            : m.priceHint
              ? t(`price.${m.priceHint.unit}`, { price: formatUsd(m.priceHint.usd) })
              : "",
          content: m.content,
          cheapest: i === 0 && sorted.length > 1,
        };
      }),
    };
  });
}

/** The task an offer is listed under in a mixed list: the given one if it has it, else its first. */
const taskOf = (m: CatalogModel, task?: Task | ((m: CatalogModel) => Task | undefined)): Task => {
  const want = typeof task === "function" ? task(m) : task;
  return want && m.tasks.includes(want) ? want : (m.tasks[0] ?? "t2i");
};

/**
 * `ModelSelect` models for a mixed list: the Composer's grouping per task (`task` for the list or
 * per offer; offers without it use their first task), in catalog order. `badge` marks a model when
 * it marks any of its offers.
 */
export function modelChoices(
  offers: CatalogModel[],
  t: TFunction,
  task?: Task | ((m: CatalogModel) => Task | undefined),
  badge?: (m: CatalogModel) => ModelOption["badge"],
): ModelOption[] {
  const byTask = new Map<Task, CatalogModel[]>();
  for (const m of offers) {
    const k = taskOf(m, task);
    byTask.set(k, [...(byTask.get(k) ?? []), m]);
  }
  const first = (o: ModelOption) =>
    Math.min(...o.providers.map((p) => offers.findIndex((m) => offerKey(m) === p.id)));
  return [...byTask]
    .flatMap(([k, list]) =>
      modelOptions(list, k, t).map((o) => {
        const marked = list.find(
          (m) => o.providers.some((p) => p.id === offerKey(m)) && badge?.(m),
        );
        // Unique across tasks: the same name may group differently under another task.
        return { ...o, id: `${k}|${o.id}`, badge: marked && badge?.(marked) };
      }),
    )
    .sort((a, b) => first(a) - first(b));
}
