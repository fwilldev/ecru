import type { TFunction } from "i18next";
import { groupOffers } from "../../catalog/merge";
import { cheapestFirst, formatUsd, fromPrice } from "../../catalog/price";
import { modelIntel } from "../../catalog/intel";
import type { CatalogModel, Task } from "../../catalog/types";
import type { ModelOption, ModelRow } from "../../components";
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
    const elo = g.offers.map((m) => modelIntel(m, task).elo).find(Boolean);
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
        title: t("intel.eloTitle", { ...elo, task: t(`tasks.${task}`) }),
      },
      from: from
        ? t("picker.from", { price: t(`price.${from.unit}`, { price: formatUsd(from.usd) }) })
        : undefined,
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
 * One `ModelSelect` row per offer (provider × model), same names, families, Elo and prices as the
 * Composer's picker. `task` names the job the list is for (or per offer); offers without it use their first task.
 * Offers of one model stay together, cheapest first.
 */
export function offerRows(
  offers: CatalogModel[],
  t: TFunction,
  task?: Task | ((m: CatalogModel) => Task | undefined),
  badge?: (m: CatalogModel) => ModelRow["badge"],
): ModelRow[] {
  const byTask = new Map<Task, CatalogModel[]>();
  for (const m of offers) {
    const k = taskOf(m, task);
    byTask.set(k, [...(byTask.get(k) ?? []), m]);
  }
  const rows = new Map<CatalogModel, ModelRow>();
  for (const [k, list] of byTask) {
    for (const o of modelOptions(list, k, t)) {
      const group = list.filter((m) => o.providers.some((p) => p.id === offerKey(m)));
      for (const p of o.providers) {
        const m = group.find((x) => offerKey(x) === p.id);
        if (!m) continue;
        rows.set(m, {
          value: p.id,
          name: o.name,
          family: o.family,
          elo: o.elo,
          price: p.price || undefined,
          // The filter lists providers; two endpoints of one provider differ only in the column.
          providers: [p.provider ?? p.name],
          offer: p.name !== (p.provider ?? p.name) ? p.name : undefined,
          badge: badge?.(m),
        });
      }
    }
  }
  // Catalog order of each model's first offer; its offers follow, cheapest first.
  const order = new Map<string, number>();
  const out: ModelRow[] = [];
  offers.forEach((m) => {
    const r = rows.get(m);
    if (!r) return;
    const key = `${r.family}\u0000${r.name}`;
    if (!order.has(key)) order.set(key, order.size);
  });
  for (const m of cheapestFirst(offers)) {
    const r = rows.get(m);
    if (r) out.push(r);
  }
  const keyOf = (r: ModelRow) => order.get(`${r.family}\u0000${r.name}`) ?? 0;
  return out.sort((a, b) => keyOf(a) - keyOf(b));
}
