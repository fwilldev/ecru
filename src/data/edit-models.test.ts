import { describe, expect, it } from "vitest";
import { toCatalogModels, type CatalogEntry } from "../catalog/schema";
import { offersFor, slotsOf, tasksFor } from "./store";

const img = { type: "string", format: "uri" };
const price = [{ unit: "per_image", price: "0.02" }];
// Shapes from SpicyAPI's live catalog (2026-12-07): real editors are `image-to-image`, tools `image-edit`.
const entries: CatalogEntry[] = [
  {
    id: "spicyapi/background-remover-v1/edit",
    name: "Background Remover",
    modality: "image",
    tasks: ["image-edit"],
    schema: { properties: { image_url: img }, required: ["image_url"] },
    pricing: price,
  },
  {
    id: "bytedance/seedream-5.5/edit",
    name: "Seedream 5.5 Edit",
    modality: "image",
    tasks: ["image-to-image"],
    schema: {
      properties: {
        prompt: { type: "string" },
        image_urls: { type: "array", items: img, maxItems: 10 },
      },
      required: ["prompt", "image_urls"],
    },
    pricing: price,
  },
  {
    id: "bytedance/seedream-5.5/text-to-image",
    name: "Seedream 5.5",
    modality: "image",
    tasks: ["text-to-image"],
    schema: { properties: { prompt: { type: "string" } }, required: ["prompt"] },
    pricing: price,
  },
];

describe("image edit picker", () => {
  const models = toCatalogModels("spicyapi", entries);

  it("offers image-to-image editors under Edit, before prompt-less tools", () => {
    const offers = offersFor(models, "image", "edit");
    expect(offers.map((m) => m.model)).toEqual([
      "bytedance/seedream-5.5/edit",
      "spicyapi/background-remover-v1/edit",
    ]);
    expect(slotsOf(offers[0], "edit")).toHaveLength(10);
  });

  it("shows one image-input task, not I2I and Edit", () => {
    expect(tasksFor(models, "image").sort()).toEqual(["edit", "t2i"]);
  });
});
