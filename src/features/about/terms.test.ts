import { describe, expect, it } from "vitest";
import source from "../../../docs/terms.md?raw";
import { parseTerms } from "./Terms";

describe("terms", () => {
  it("renders docs/terms.md without its title and draft note, keeping the liability carve-outs", () => {
    const blocks = parseTerms(source);
    const text = JSON.stringify(blocks);
    expect(text).not.toMatch(/Draft|^# /);
    expect(blocks[0]).toEqual({ kind: "p", text: "Last updated: 7 December 2026" });
    expect(blocks.some((b) => b.kind === "ul" && b.items.length === 3)).toBe(true);
    expect(text).toMatch(/intent or gross negligence, for injury to life, body or health/);
    expect(text).toMatch(/Produkthaftungsgesetz/);
  });
});
