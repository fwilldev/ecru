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
    const elo = g.offers[0] && modelIntel(g.offers[0], task).elo;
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
