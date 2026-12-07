import { describe, expect, it } from "vitest";
import type { CatalogModel } from "../../catalog/types";
import { DEFAULT_PROMPTS } from "../../prompt-ai/prompts";
import type { SvgDoc } from "./api";
import { costBound, createMessages, isLarge, opsMessages, tokens, vectorModels } from "./svg";

const doc = (bytes: number, elements: number) =>
  ({ info: { bytes, elements, width: 1, height: 1, viewBox: null } }) as Pick<SvgDoc, "info">;

describe("svg studio helpers", () => {
  it("switches to JSON operations for large files", () => {
    expect(isLarge(doc(2_000, 40))).toBe(false);
    expect(isLarge(doc(30_000, 40))).toBe(true);
    expect(isLarge(doc(2_000, 300))).toBe(true);
  });

  it("builds prompts from the bundled files and overrides", () => {
    for (const id of ["svg.create", "svg.edit", "svg.ops"])
      expect(DEFAULT_PROMPTS[id]).toBeTruthy();
    const m = createMessages(" a boat ", "logo");
    expect(m[0]?.content).toBe(DEFAULT_PROMPTS["svg.create"]);
    expect(m[1]?.content).toMatch(/^a boat\n\nStyle: logo/);
    expect(createMessages("x", "none", { "svg.create": "mine" })[0]?.content).toBe("mine");
    expect(String(opsMessages("recolor", '<svg key="@0">')[1]?.content)).toContain("Outline:");
    expect(tokens([{ role: "user", content: "x".repeat(400) }])).toBe(100);
  });

  it("bounds the cost only with prices", () => {
    expect(costBound(undefined, 1000, 1000)).toBeNull();
    const m = { id: "a", name: "a", vision: false, price: [1e-6, 4e-6] as [number, number] };
    expect(costBound(m, 1000, 2000)).toBeCloseTo(0.009);
  });

  it("finds vector models by name", () => {
    const m = (model: string, name: string, tasks: string[] = ["t2i"]) =>
      ({ provider: "p", model, name, tasks }) as unknown as CatalogModel;
    const found = vectorModels([
      m("image:recraft/recraft-v4-vector", "Recraft: Recraft V4 Vector"),
      m("recraft/20b-svg/text-to-image", "Recraft 20B SVG"),
      m("image:recraft/recraft-v4", "Recraft: Recraft V4"),
      m("image:recraft/recraft-v4-styles-vector", "Styles Vector", ["edit"]),
    ]);
    expect(found.map((x) => x.model)).toEqual([
      "image:recraft/recraft-v4-vector",
      "recraft/20b-svg/text-to-image",
    ]);
  });
});
