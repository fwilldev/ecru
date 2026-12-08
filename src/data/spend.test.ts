import { describe, expect, it } from "vitest";
import type { SpendEntry } from "../core";
import { spendSummary } from "./spend";

const at = (d: Date) => d.getTime() / 1000;
const entry = (
  key: string,
  when: Date,
  usd: number,
  more: Partial<SpendEntry> = {},
): SpendEntry => ({
  key,
  at: at(when),
  provider: "spicyapi",
  model: "m",
  category: "image",
  usd,
  estimated: false,
  ...more,
});

describe("spendSummary", () => {
  // Local dates: the day boundary is local midnight in whatever zone the tests run.
  const now = new Date(2026, 11, 8, 14, 0);

  it("counts from local midnight for today and from the 1st for the month", () => {
    const s = spendSummary(
      [
        entry("a", new Date(2026, 11, 7, 23, 59, 59), 1),
        entry("b", new Date(2026, 11, 8, 0, 0, 0), 0.25),
        entry("c", new Date(2026, 11, 8, 13, 0), 0.5, { provider: "openrouter", category: "text" }),
        entry("d", new Date(2026, 10, 30, 23, 59), 9),
      ],
      now,
    );
    expect(s.today.usd).toBeCloseTo(0.75);
    expect(s.month.usd).toBeCloseTo(1.75);
    expect(s.today.byProvider.map((p) => [p.key, p.usd])).toEqual([
      ["openrouter", 0.5],
      ["spicyapi", 0.25],
    ]);
    expect(s.today.byCategory.map((p) => p.key)).toEqual(["text", "image"]);
  });

  it("marks totals and groups holding an estimate", () => {
    const s = spendSummary(
      [
        entry("a", now, 0.1),
        entry("b", now, 0.2, { provider: "fal", category: "training", estimated: true }),
      ],
      now,
    );
    expect(s.today.estimated).toBe(true);
    expect(s.today.byProvider.find((p) => p.key === "spicyapi")?.estimated).toBe(false);
    expect(s.today.byCategory.find((p) => p.key === "training")?.estimated).toBe(true);
  });
});
