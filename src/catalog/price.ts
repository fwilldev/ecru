import type { CatalogModel } from "./types";

export interface Estimate {
  /** Billed units: images, seconds or requests. */
  units: number;
  unitUsd: number;
  totalUsd: number;
  unit: "image" | "second" | "request";
}

/** Cost before starting, from the model's price hint. Null when the provider publishes no price. */
export function estimateCost(
  model: CatalogModel,
  { count, duration }: { count: number; duration?: number },
): Estimate | null {
  const hint = model.priceHint;
  if (!hint) return null;
  const per = hint.unit === "second" ? (duration ?? 0) : 1;
  const units = count * per;
  // Round to a tenth of a cent so 3 × $0.035 shows as $0.105, not 0.10500000000000001.
  const totalUsd = Math.round(units * hint.usd * 1000) / 1000;
  return { units, unitUsd: hint.usd, totalUsd, unit: hint.unit };
}

const usd2 = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });
const usd3 = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 3,
});

/** Prices below ten cents keep a third digit so per-second prices stay distinguishable. */
export const formatUsd = (v: number) => (v !== 0 && Math.abs(v) < 0.1 ? usd3 : usd2).format(v);
