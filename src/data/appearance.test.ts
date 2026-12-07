import { describe, expect, it } from "vitest";
import { BG_DIM, SETTING_BG, SETTING_BG_DIM, backgroundOf } from "./appearance";

describe("backgroundOf", () => {
  it("defaults to off at 50% dim (fresh profile, today's flat navy)", () => {
    expect(backgroundOf({})).toEqual({ on: false, dim: BG_DIM.default });
  });

  it("reads stored values and clamps the dim to 30–80%", () => {
    expect(backgroundOf({ [SETTING_BG]: "true", [SETTING_BG_DIM]: "65" })).toEqual({
      on: true,
      dim: 65,
    });
    expect(backgroundOf({ [SETTING_BG_DIM]: "5" }).dim).toBe(30);
    expect(backgroundOf({ [SETTING_BG_DIM]: "99" }).dim).toBe(80);
    expect(backgroundOf({ [SETTING_BG_DIM]: "" }).dim).toBe(50);
    expect(backgroundOf({ [SETTING_BG_DIM]: "abc" }).dim).toBe(50);
    expect(backgroundOf({ [SETTING_BG]: "yes" }).on).toBe(false);
  });
});
