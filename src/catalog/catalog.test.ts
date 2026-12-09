import { describe, expect, it } from "vitest";
import { SAMPLE_CATALOG, findOffer } from "../data/catalog";
import { buildInput, carryValues, defaultValues, type ComposeRequest } from "./input";
import { estimateCost, formatUsd, fromPrice } from "./price";
import { toCatalogModel } from "./schema";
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
      buildInput(wan, req({ prompt: "Go", camera: "camera_orbit", snippets: ["style_neo_noir"] }))
        .prompt,
    ).toBe("Go {{snippet:camera_orbit}} {{snippet:style_neo_noir}}");
    const kling = offer("spicyapi:kling-2.5-turbo-pro");
    const input = buildInput(kling, req({ prompt: "Go", camera: "camera_orbit" }));
    expect(input.prompt).toBe("Go");
    expect(input.camera_control).toBe("orbit");
    // A preset the model's camera field does not know stays a snippet; the field is not set.
    const own = buildInput(kling, req({ prompt: "Go", camera: "camera_tracking" }));
    expect(own.prompt).toBe("Go {{snippet:camera_tracking}}");
    expect(own.camera_control).toBeUndefined();
    // Models without any camera control still get the preset as text.
    const seedream = offer("spicyapi:seedream-4");
    expect(buildInput(seedream, req({ prompt: "Go", camera: "camera_orbit" })).prompt).toBe(
      "Go {{snippet:camera_orbit}}",
    );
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

describe("nested bodies", () => {
  it("expands dotted fields, sends const fields and prices by dotted variant fields", () => {
    const m = toCatalogModel("p", {
      id: "image_to_video#gen4",
      name: "Gen-4",
      modality: "video",
      tasks: ["image-to-video"],
      quantityField: "parameters.duration",
      pricing: [
        { variant: "parameters.resolution=720P", unit: "per_second", price: 0.1 },
        { variant: "parameters.resolution=1080P", unit: "per_second", price: 0.2 },
      ],
      schema: {
        type: "object",
        "x-pricing": { variantFields: ["parameters.resolution"] },
        properties: {
          model: { const: "gen4" },
          "input.prompt": { type: "string" },
          "input.img_url": { type: "string", format: "uri", contentMediaType: "image/*" },
          "parameters.resolution": { type: "string", enum: ["720P", "1080P"], default: "720P" },
          "parameters.duration": { type: "integer", minimum: 2, maximum: 10 },
          "instances.0.seed": { type: "integer" },
          quality: { type: "string", enum: ["540p", "720p"], default: "720p" },
          style: { type: "string", default: "anime" },
        },
        required: ["quality"],
      },
    }) as CatalogModel;
    expect(m.controls.map((c) => [c.kind, c.field])).toEqual([
      ["resolution", "parameters.resolution"],
      ["duration", "parameters.duration"],
      ["seed", "instances.0.seed"],
    ]);
    const input = buildInput(
      m,
      req({
        prompt: "Go",
        values: {
          "parameters.resolution": "1080P",
          "parameters.duration": 5,
          "instances.0.seed": 7,
        },
        images: [{ assetId: "a1", role: "first" }],
      }),
    );
    expect(input).toEqual({
      model: "gen4",
      input: { prompt: "Go", img_url: "{{asset:a1}}" },
      parameters: { resolution: "1080P", duration: 5 },
      instances: [{ seed: 7 }],
      quality: "720p",
    });
    expect(estimateCost(m, input)?.totalUsd).toBe(1);
  });
});

describe("cost estimate", () => {
  it("multiplies per-second prices by duration and count", () => {
    const e = estimateCost(offer("spicyapi:wan-2.5"), { duration: 5 }, 2);
    expect(e).toEqual({ units: 10, unitUsd: 0.05, totalUsd: 0.5, unit: "second", floor: false });
  });

  it("prices images per image and avoids float noise", () => {
    expect(estimateCost(offer("spicyapi:seedream-4"), {}, 3)?.totalUsd).toBe(0.09);
    expect(estimateCost(offer("nanogpt:flux-kontext/pro"), {}, 3)?.totalUsd).toBe(0.135);
  });

  it("rounds to 0.0001 USD and shows small prices with up to four digits", () => {
    const m = {
      ...offer("spicyapi:seedream-4"),
      priceHint: { unit: "image" as const, usd: 0.0075 },
    };
    expect(estimateCost(m, {}, 1)?.totalUsd).toBe(0.0075);
    expect(estimateCost(m, {}, 3)?.totalUsd).toBe(0.0225);
    expect(
      estimateCost({ ...m, priceHint: { unit: "image", usd: 0.00012345 } }, {})?.totalUsd,
    ).toBe(0.0001);
    expect(formatUsd(0.0075)).toBe("$0.0075");
    expect(formatUsd(0.007)).toBe("$0.007");
    expect(formatUsd(1.5)).toBe("$1.50");
  });

  it("returns null without a price hint", () => {
    const rest = { ...offer("spicyapi:seedream-4"), priceHint: undefined };
    expect(estimateCost(rest, {})).toBeNull();
  });
});

describe("model picker from price", () => {
  it("takes the cheapest offer's price and skips unpriced and local offers", () => {
    const seedream = SAMPLE_CATALOG.filter((m) => m.name === "Seedream 4");
    expect(fromPrice(seedream)).toEqual({ unit: "image", usd: 0.03 });
    const [first] = seedream;
    if (!first) throw new Error("sample missing");
    const unpriced = { ...first, priceHint: undefined };
    const local = {
      ...first,
      priceHint: { unit: "image" as const, usd: 0 },
      workflow: {} as CatalogModel["workflow"],
    };
    expect(fromPrice([unpriced, local])).toBeNull();
    expect(fromPrice([unpriced, ...seedream.slice(1)])).toEqual({ unit: "image", usd: 0.032 });
  });
});

describe("carryValues (provider switch of one model)", () => {
  it("moves common controls to the new provider's fields when it accepts the value", () => {
    const from = offer("spicyapi:wan-2.5");
    const to: CatalogModel = {
      ...from,
      provider: "other",
      controls: [
        { kind: "aspect_ratio", field: "ratio", options: ["16:9", "9:16"] },
        { kind: "resolution", field: "size", options: ["720p"], default: "720p" },
        { kind: "duration", field: "seconds", min: 5, max: 10, options: [5, 10] },
      ],
      extra: { shift: { type: "number" } },
    };
    const values = { aspect_ratio: "9:16", resolution: "1080p", duration: 7, shift: 3, seed: 42 };
    expect(carryValues(values, from, to)).toEqual({
      ratio: "9:16",
      size: "720p", // 1080p is not offered: the default
      seconds: 5, // 7 is not an option: the default
      shift: 3,
    });
  });
});
