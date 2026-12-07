import { describe, expect, it } from "vitest";
import { SETTING_BLUR_ALL, actions, blurAllOf, getState } from "./store";

describe("blur all results (B6)", () => {
  it("keeps the choice stored under the old explicit-only key until the new key is set", () => {
    expect(blurAllOf({})).toBe(false);
    expect(blurAllOf({ "library.blurExplicit": "true" })).toBe(true);
    expect(blurAllOf({ "library.blurExplicit": "true", [SETTING_BLUR_ALL]: "false" })).toBe(false);
    expect(blurAllOf({ [SETTING_BLUR_ALL]: "true" })).toBe(true);
  });

  it("reveals per item for the session and blurs everything again after a toggle", async () => {
    await actions.setContentSetting("blurAll", true);
    actions.reveal("a1");
    expect(getState().revealed.has("a1")).toBe(true);
    expect(getState().revealed.has("a2")).toBe(false);
    await actions.setContentSetting("blurAll", false);
    await actions.setContentSetting("blurAll", true);
    expect(getState().revealed.size).toBe(0);
  });
});
