import type { CatalogModel, PriceUnit } from "./types";

export interface Estimate {
  /** Billed units: images, seconds or requests. */
  units: number;
  unitUsd: number;
  totalUsd: number;
  unit: PriceUnit;
  /** Extra charges the price table does not show may apply: the real price can be higher. */
  floor: boolean;
}

/** Round to 0.0001 USD so 3 × $0.035 is 0.105 (not 0.10500000000000001) and 0.0075 stays 0.0075. */
export const round = (v: number) => Math.round(v * 10_000) / 10_000;

/**
 * Cost before starting, for `estimated_cost_usd` on `POST /v1/jobs` (the router does not know
 * provider quotes). Picks the price tier matching `input` (variant fields, schema defaults for the
 * ones it omits) and multiplies by the quantity field; without a price table the price hint is
 * used, per second with the duration control. Null when nothing is published or no tier matches.
 */
export function estimateCost(
  model: CatalogModel,
  input: Record<string, unknown>,
  count = 1,
): Estimate | null {
  const p = model.pricing;
  if (p) {
    const value = (k: string) => String(input[k] ?? p.defaults[k] ?? "");
    const tier = p.tiers.find((t) => Object.entries(t.variant).every(([k, v]) => value(k) === v));
    if (!tier) return null;
    const qty = p.quantityField
      ? Number(input[p.quantityField] ?? p.defaults[p.quantityField] ?? 1)
      : 1;
    const units = count * (Number.isFinite(qty) ? qty : 1);
    return {
      units,
      unitUsd: tier.usd,
      totalUsd: round(units * tier.usd),
      unit: tier.unit,
      floor: p.floor,
    };
  }
  const hint = model.priceHint;
  if (!hint) return null;
  const duration = model.controls.find((c) => c.kind === "duration");
  const per = hint.unit === "second" ? Number(duration ? (input[duration.field] ?? 0) : 0) : 1;
  const units = count * per;
  return {
    units,
    unitUsd: hint.usd,
    totalUsd: round(units * hint.usd),
    unit: hint.unit,
    floor: false,
  };
}

const usd2 = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });
const usd3 = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 3,
  maximumFractionDigits: 4,
});

/** Prices below ten cents keep a third (and a fourth, when set) digit so small prices stay distinguishable. */
export const formatUsd = (v: number) => (v !== 0 && Math.abs(v) < 0.1 ? usd3 : usd2).format(v);
