import { describe, expect, it } from "vitest";
import { BUILTIN, FILES, fontStack } from "./fonts";

describe("font registry", () => {
  it("has a file for every bundled font and keeps the old ids", () => {
    const bundled = BUILTIN.filter((f) => f.kind === "bundled").map((f) => f.id);
    expect(Object.keys(FILES).sort()).toEqual([...bundled].sort());
    expect(bundled).toHaveLength(12);
    for (const id of ["archivo", "jetbrains-mono", "helvetica", "georgia", "times", "impact"])
      expect(BUILTIN.some((f) => f.id === id)).toBe(true);
  });

  it("falls back to Archivo for unknown fonts", () => {
    expect(fontStack("fraunces")).toBe('"Fraunces Variable", Georgia, serif');
    expect(fontStack("user-gone")).toContain("Archivo Variable");
    expect(fontStack(undefined)).toContain("Archivo Variable");
  });
});
