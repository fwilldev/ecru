import { fieldOf } from "./input";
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

/** References in the input's image slots (array items or one value per field). */
export function referenceCount(fields: string[], input: Record<string, unknown>): number {
  return fields.reduce((n, f) => {
    const v = fieldOf(input, f);
    if (Array.isArray(v)) return n + v.filter((x) => x !== "" && x != null).length;
    return n + (v !== undefined && v !== null && v !== "" ? 1 : 0);
  }, 0);
}

/** Per-image price with the package's reference surcharge (`Pricing.references`). */
function withReferences(
  usd: number,
  p: NonNullable<CatalogModel["pricing"]>,
  input: Record<string, unknown>,
) {
  const r = p.references;
  if (!r) return usd;
  const refs = referenceCount(r.fields, input);
  if (!refs) return usd;
  return (r.base ?? usd) + (r.each ?? 0) * Math.max(0, refs - (r.included ?? 0));
}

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
    const value = (k: string) => String(fieldOf(input, k) ?? p.defaults[k] ?? "");
    const tier = p.tiers.find((t) => Object.entries(t.variant).every(([k, v]) => value(k) === v));
    if (!tier) return null;
    const unitUsd = tier.unit === "image" ? withReferences(tier.usd, p, input) : tier.usd;
    const qty = p.quantityField
      ? Number(fieldOf(input, p.quantityField) ?? p.defaults[p.quantityField] ?? 1)
      : 1;
    const units = count * (Number.isFinite(qty) ? qty : 1);
    return {
      units,
      unitUsd,
      totalUsd: round(units * unitUsd),
      unit: tier.unit,
      floor: p.floor,
    };
  }
  const hint = model.priceHint;
  if (!hint) return null;
  const duration = model.controls.find((c) => c.kind === "duration");
  const per =
    hint.unit === "second" ? Number(duration ? (fieldOf(input, duration.field) ?? 0) : 0) : 1;
  const units = count * per;
  return {
    units,
    unitUsd: hint.usd,
    totalUsd: round(units * hint.usd),
    unit: hint.unit,
    floor: false,
  };
}

const usd2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const usd3 = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 3,
  maximumFractionDigits: 4,
});

/** Prices below ten cents keep a third (and a fourth, when set) digit so small prices stay distinguishable. */
export const formatUsd = (v: number) => (v !== 0 && Math.abs(v) < 0.1 ? usd3 : usd2).format(v);

/**
 * Offers by list price, cheapest first (model picker, tools, starter chains). Only the price is an
 * input: partner status never reaches the catalog (tested in onboarding.test.tsx).
 */
export const cheapestFirst = <T extends { priceHint?: { usd: number } | null }>(list: T[]): T[] =>
  [...list].sort((a, b) => (a.priceHint?.usd ?? Infinity) - (b.priceHint?.usd ?? Infinity));

/** Model picker "from" price: the cheapest published price of a model's offers; local templates have none. */
export const fromPrice = (offers: CatalogModel[]) =>
  cheapestFirst(offers.filter((m) => !m.workflow && m.priceHint))[0]?.priceHint ?? null;
