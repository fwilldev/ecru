import { describe, expect, it } from "vitest";
import { SAMPLE_CATALOG } from "./catalog";
import {
  SETTING_LAST_MODEL,
  SETTING_PROVIDER_CHOICE,
  defaultModel,
  defaultModelKey,
  preferredOffer,
  restoreLast,
} from "./defaults";

describe("composer defaults", () => {
  it("restores the last offer while it is in the catalog", () => {
    const saved = JSON.stringify({ modality: "video", task: "i2v", offer: "spicyapi:wan-2.5" });
    expect(restoreLast(SAMPLE_CATALOG, saved)).toMatchObject({
      model: { provider: "spicyapi", model: "wan-2.5" },
      task: "i2v",
    });
    const gone = JSON.stringify({ modality: "video", task: "i2v", offer: "spicyapi:gone" });
    expect(restoreLast(SAMPLE_CATALOG, gone)).toBeNull();
    expect(restoreLast(SAMPLE_CATALOG, undefined)).toBeNull();
    expect(restoreLast(SAMPLE_CATALOG, "{broken")).toBeNull();
  });

  it("falls back to the model's first task when the saved one is gone", () => {
    const saved = JSON.stringify({
      task: "i2i",
      offer: "openrouter:black-forest-labs/flux-1.1-pro",
    });
    expect(restoreLast(SAMPLE_CATALOG, saved)?.task).toBe("t2i");
    expect(SETTING_LAST_MODEL).toBe("composer.lastModel");
  });

  it("picks the active provider's default, then the first provider's, then another modality", () => {
    const settings = {
      [defaultModelKey("nanogpt", "image")]: "flux-pro/v1.1",
      [defaultModelKey("spicyapi", "image")]: "seedream-4",
      [defaultModelKey("openrouter", "video")]: "minimax/hailuo-02",
    };
    const pick = (providers: string[], modality: "image" | "video") =>
      defaultModel(SAMPLE_CATALOG, settings, providers, modality)?.model;
    expect(pick(["spicyapi", "nanogpt"], "image")).toBe("seedream-4");
    expect(pick(["openrouter", "nanogpt", "spicyapi"], "image")).toBe("flux-pro/v1.1");
    expect(pick(["spicyapi"], "video")).toBe("seedream-4");
    expect(pick(["openrouter"], "video")).toBe("minimax/hailuo-02");
    expect(defaultModel(SAMPLE_CATALOG, {}, ["spicyapi"], "image")).toBeNull();
    // A default whose model left the catalog does not count.
    expect(
      defaultModel(
        SAMPLE_CATALOG,
        { [defaultModelKey("spicyapi", "image")]: "gone" },
        ["spicyapi"],
        "image",
      ),
    ).toBeNull();
  });

  it("runs a merged model on the picked provider, else a default provider, else the cheapest", () => {
    const seedream = SAMPLE_CATALOG.filter((m) => m.name === "Seedream 4");
    const pick = (settings: Record<string, string>, providers: string[] = []) =>
      preferredOffer(seedream, "image:seedream 4", settings, providers)?.provider;
    expect(pick({})).toBe("spicyapi"); // 0.03 beats 0.032 and 0.035
    const nanoDefault = { [defaultModelKey("nanogpt", "image")]: "anything" };
    expect(pick(nanoDefault, ["spicyapi", "nanogpt"])).toBe("nanogpt");
    // A default for the other modality, or for a provider without the model, does not count.
    expect(pick({ [defaultModelKey("nanogpt", "video")]: "x" }, ["nanogpt"])).toBe("spicyapi");
    expect(pick({ [defaultModelKey("local", "image")]: "x" }, ["local"])).toBe("spicyapi");
    const chosen = JSON.stringify({ "image:seedream 4": "openrouter" });
    expect(pick({ ...nanoDefault, [SETTING_PROVIDER_CHOICE]: chosen }, ["nanogpt"])).toBe(
      "openrouter",
    );
    // A remembered provider that no longer offers the model falls through.
    const gone = JSON.stringify({ "image:seedream 4": "fal" });
    expect(pick({ [SETTING_PROVIDER_CHOICE]: gone })).toBe("spicyapi");
    expect(pick({ [SETTING_PROVIDER_CHOICE]: "{broken" })).toBe("spicyapi");
  });
});
