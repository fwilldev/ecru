/** Top bar spend from the core's ledger (`spend` in app.db): sums per local day and month. */
import type { SpendEntry } from "../core";

export interface SpendPart {
  key: string;
  usd: number;
  /** Some of it is an estimate (no final provider price yet, or none will come). */
  estimated: boolean;
}

export interface SpendTotal extends SpendPart {
  byProvider: SpendPart[];
  byCategory: SpendPart[];
}

/** Local midnight of `now`, in unix seconds. */
export const dayStart = (now: Date) =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000;

/** First day of the local month of `now`, in unix seconds. */
export const monthStart = (now: Date) =>
  new Date(now.getFullYear(), now.getMonth(), 1).getTime() / 1000;

function group(entries: SpendEntry[], by: (e: SpendEntry) => string): SpendPart[] {
  const m = new Map<string, SpendPart>();
  for (const e of entries) {
    const k = by(e);
    const p = m.get(k) ?? { key: k, usd: 0, estimated: false };
    m.set(k, { key: k, usd: p.usd + e.usd, estimated: p.estimated || e.estimated });
  }
  return [...m.values()].sort((a, b) => b.usd - a.usd || a.key.localeCompare(b.key));
}

export function total(entries: SpendEntry[], since: number, key = ""): SpendTotal {
  const in_ = entries.filter((e) => e.at >= since);
  return {
    key,
    usd: in_.reduce((s, e) => s + e.usd, 0),
    estimated: in_.some((e) => e.estimated),
    byProvider: group(in_, (e) => e.provider),
    byCategory: group(in_, (e) => e.category),
  };
}

export const spendSummary = (entries: SpendEntry[], now: Date) => ({
  today: total(entries, dayStart(now), "today"),
  month: total(entries, monthStart(now), "month"),
});
