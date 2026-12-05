import { describe, expect, it } from "vitest";
import { findOffer } from "../data/catalog";
import { buildInput, defaultValues, type ComposeRequest } from "./input";
import { estimateCost } from "./price";
import type { CatalogModel } from "./types";

const offer = (key: string) => findOffer(key) as CatalogModel;
const req = (r: Partial<ComposeRequest>): ComposeRequest => ({
  prompt: "",
  values: {},
  snippets: [],
  images: [],
  videos: [],
  loras: [],
  ...r,
});

describe("controls to input", () => {
  it("maps every control onto the model's own field names, with defaults", () => {
    const wan = offer("spicyapi:wan-2.5");
    const input = buildInput(
      wan,
      req({ prompt: " Rainy street ", values: { duration: 8, seed: "42" } }),
    );
    expect(input).toEqual({
      prompt: "Rainy street",
      aspect_ratio: "16:9",
      resolution: "1080p",
      duration: 8,
      generate_audio: true,
      seed: 42,
    });
  });

  it("puts a field-less camera preset and snippets into the prompt, a mapped one into its field", () => {
    const wan = offer("spicyapi:wan-2.5");
    expect(
      buildInput(wan, req({ prompt: "Go", camera: "orbit", snippets: ["neo_noir"] })).prompt,
    ).toBe("Go {{snippet:orbit}} {{snippet:neo_noir}}");
    const kling = offer("spicyapi:kling-2.5-turbo-pro");
    const input = buildInput(kling, req({ prompt: "Go", camera: "orbit" }));
    expect(input.prompt).toBe("Go");
    expect(input.camera_control).toBe("orbit");
  });

  it("writes media as asset placeholders, single value when the slot takes one", () => {
    const kling = offer("spicyapi:kling-2.5-turbo-pro");
    const one = buildInput(kling, req({ images: [{ assetId: "ast_1", role: "first" }] }));
    expect(one.start_image).toBe("{{asset:ast_1}}");
    const wan = offer("spicyapi:wan-2.5");
    const two = buildInput(
      wan,
      req({
        images: [
          { assetId: "ast_1", role: "first" },
          { assetId: "ast_2", role: "last" },
        ],
        videos: ["ast_3"],
      }),
    );
    expect(two.images).toEqual(["{{asset:ast_1}}", "{{asset:ast_2}}"]);
    expect(two.video_url).toBe("{{asset:ast_3}}");
  });

  it("keeps Advanced values typed and skips empty ones", () => {
    const flux = offer("openrouter:black-forest-labs/flux-1.1-pro");
    const input = buildInput(
      flux,
      req({
        values: { safety_tolerance: "4", output_format: "png", prompt_upsampling: false, seed: "" },
      }),
    );
    expect(input.safety_tolerance).toBe(4);
    expect(input.output_format).toBe("png");
    expect(input.prompt_upsampling).toBe(false);
    expect("seed" in input).toBe(false);
  });

  it("shapes LoRA items per provider", () => {
    const z = offer("spicyapi:z-image-turbo-spicy");
    expect(
      buildInput(z, req({ loras: [{ ref: "https://x/l.safetensors", scale: 0.7 }] })).loras,
    ).toEqual([{ url: "https://x/l.safetensors", scale: 0.7 }]);
    const wan = offer("spicyapi:wan-2.5");
    expect(buildInput(wan, req({ loras: [{ ref: "halation-v2", scale: 0.8 }] })).loras).toEqual([
      { path: "halation-v2", scale: 0.8 },
    ]);
    // Same model without LoRA support at another provider: nothing is sent.
    expect(
      "loras" in buildInput(offer("nanogpt:wan-2.5"), req({ loras: [{ ref: "a", scale: 1 }] })),
    ).toBe(false);
  });

  it("derives defaults from the controls", () => {
    expect(defaultValues(offer("nanogpt:seedance-1-pro"))).toEqual({
      aspect_ratio: "16:9",
      resolution: "720p",
      duration: 5,
      seed: undefined,
    });
  });
});

describe("cost estimate", () => {
  it("multiplies per-second prices by duration and count", () => {
    const e = estimateCost(offer("spicyapi:wan-2.5"), { count: 2, duration: 5 });
    expect(e).toEqual({ units: 10, unitUsd: 0.05, totalUsd: 0.5, unit: "second" });
  });

  it("prices images per image and avoids float noise", () => {
    expect(estimateCost(offer("spicyapi:seedream-4"), { count: 3 })?.totalUsd).toBe(0.09);
    expect(estimateCost(offer("nanogpt:flux-kontext/pro"), { count: 3 })?.totalUsd).toBe(0.135);
  });

  it("returns null without a price hint", () => {
    const rest = { ...offer("spicyapi:seedream-4"), priceHint: undefined };
    expect(estimateCost(rest, { count: 1 })).toBeNull();
  });
});
