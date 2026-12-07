import { describe, expect, it } from "vitest";
import nanogpt from "../../providers/nanogpt/catalog";
import openrouter from "../../providers/openrouter/catalog";
import { cleanName, displayName, groupOffers, modelKey } from "./merge";
import { toCatalogModels, type CatalogEntry, type Override } from "./schema";
import type { AuthFetch } from "./source";
import type { CatalogModel, Modality, Task } from "./types";

const offer = (
  provider: string,
  name: string,
  task: Task,
  modality: Modality = task.endsWith("v") || task === "extend" ? "video" : "image",
  more: Partial<CatalogModel> = {},
): CatalogModel => ({
  provider,
  model: `${provider}/${name}`,
  name,
  modality,
  tasks: [task],
  controls: [],
  extra: {},
  media: {},
  content: "filtered",
  ...more,
});
const key = (name: string, task: Task, more?: Partial<CatalogModel>) =>
  modelKey(offer("x", name, task, undefined, more), task);

describe("model name normaliser (real catalog names, 2026-12-05/07)", () => {
  const same: [Task, string, string][] = [
    ["t2i", "Seedream 5.5 · Text to Image", "Seedream 5.5"],
    ["t2i", "Seedream 5.5", "ByteDance Seed: Seedream 5.5"],
    ["t2i", "Kling Image 4.0 · Text to Image", "Kling Image V4"],
    ["t2i", "Recraft V4.1 Flash · Recraft V4.1 Flash Text to Image", "Recraft: Recraft V4.1 Flash"],
    ["t2i", "Qwen Image 3.0 · Text to Image", "Qwen Image 3"],
    ["t2i", "Ideogram 4.5 · Text to Image", "Ideogram V4.5"],
    ["t2i", "MiniMax H3-Image HighSpeed · Text to Image", "MiniMax H3 Image Highspeed"],
    ["t2i", "Nano Banana 2 · Text to Image", "Google: Nano Banana 2 (Gemini 3.1 Flash Image)"],
    ["t2i", "FLUX.2 Klein 4B · Text to Image", "FLUX.2 [klein] 4B"],
    ["t2i", "FLUX.3 Image · FLUX.3 Image Text to Image", "Black Forest Labs: FLUX 3 Image"],
    ["t2i", "Riverflow 2 Fast", "Sourceful: Riverflow V2 Fast"],
    ["edit", "FLUX.2 Dev · Image Edit", "FLUX.2 [dev] Edit"],
    ["edit", "Seedream 5.0 Pro · Image Editing", "Seedream 5.0 Pro Edit"],
    ["edit", "P-Image LoRA · Image Editing", "P-Image Edit LoRA"],
    ["edit", "FLUX.2 Klein Base 4B LoRA · Image Edit", "FLUX.2 [klein] Base 4B Edit LoRA"],
    ["edit", "Z-Image Turbo", "Z Image Turbo Image-to-Image"],
    ["t2v", "MiniMax H3 · Text to Video", "MiniMax: H3"],
    ["t2v", "Wan 3.0 · Text to Video", "Wan 3.0 Text-to-Video"],
    ["t2v", "HeyGen Video 1.0 · Text to Video", "HeyGen Video 1"],
    ["i2v", "Wan 3.0 · Image to Video", "Alibaba: Wan 3.0"],
    ["i2v", "LTX 2.5 Pro · LTX 2.5 Pro Image-to-Video", "LTX-2.5 Pro"],
    ["i2v", "TBC Mischief 1", "TBC: mischief 1"],
    ["v2v", "Seedance 2.0 · Video Edit", "Seedance 2.0 Video Edit"],
    ["extend", "Veo 3.1 Fast · Video Extend", "Veo 3.1 Fast Extend"],
  ];
  it.each(same)("%s: %s = %s", (task, a, b) => expect(key(a, task)).toBe(key(b, task)));

  const different: [Task, string, string][] = [
    ["t2i", "Seedream 5.0 Lite", "Seedream 5.0 Pro"],
    ["t2i", "Seedream 5.0 Flash", "Seedream 5.0 Pro"],
    ["t2i", "Recraft V4.1 Flash", "Recraft V4.1 Flash V2"],
    ["t2i", "Kling Image 4.0 Set · Image Set", "Kling Image V4"],
    ["t2i", "Qwen Image 2512", "Qwen Image 2512 LoRA"],
    ["t2i", "Qwen Image 2.0 Pro", "Qwen Image 2.0 Pro (2026-03-03)"],
    ["t2i", "Krea 2 Medium", "Krea 2 Medium Turbo"],
    ["t2i", "Wan 2.7 · Text to Image", "WAN 2.7 Image"],
    ["t2i", "Z-Image · Text to Image", "Z Image Turbo"],
    [
      "t2i",
      "Google: Nano Banana Pro (Gemini 3 Pro Image Preview)",
      "Google: Nano Banana Pro (Gemini 3 Pro Image)",
    ],
    ["edit", "FLUX.2 Klein 9B · Image Edit", "FLUX.2 [klein] Base 9B Edit"],
    ["edit", "Qwen Image Edit 2509 LoRA · Image Editing", "Qwen Image 2509 LoRA"],
    ["t2v", "Kling 3.0 · Text to Video", "Kling 3.0 Pro"],
    ["t2v", "Wan 3.0 · Text to Video", "Wan 3.0 Video Edit"],
    ["t2v", "Seedance 2.5", "Seedance 2.5 Flash"],
    ["i2v", "Seedance 2.5 Spicy · Image to Video", "Seedance 2.5"],
    ["i2v", "Kling V2 Avatar (Pro)", "Kling V2 Avatar (Standard)"],
    ["i2v", "Vidu Q4 Preview · Image to Video", "Vidu Q4"],
    ["i2v", "Wan 3.0 Reference-to-Video", "Wan 3.0"],
  ];
  it.each(different)("%s: %s ≠ %s", (task, a, b) => expect(key(a, task)).not.toBe(key(b, task)));

  it("never merges across modalities", () => {
    expect(modelKey(offer("a", "FLUX.3", "t2i", "image"), "t2i")).not.toBe(
      modelKey(offer("b", "FLUX.3", "t2i", "video"), "t2i"),
    );
  });

  it("uses the package's canonical name when set", () => {
    expect(key("Z-Image · Text to Image", "t2i", { canonical: "Z-Image Turbo" })).toBe(
      key("Z Image Turbo", "t2i"),
    );
  });

  it("cleans display names without losing qualifiers", () => {
    expect(cleanName({ name: "FLUX.2 [klein] 4B" })).toBe("FLUX.2 Klein 4B");
    expect(cleanName({ name: "ByteDance Seed: Seedream 5.5" })).toBe("Seedream 5.5");
    expect(cleanName({ name: "Google: Nano Banana Pro (Gemini 3 Pro Image Preview)" })).toBe(
      "Nano Banana Pro Preview",
    );
    expect(cleanName({ name: "Kling V2 Avatar (Pro)" })).toBe("Kling V2 Avatar (Pro)");
    expect(displayName({ name: "Seedance 2.0 Video Extend" }, "extend")).toBe("Seedance 2.0");
    expect(displayName({ name: "P-Image Edit" }, "edit")).toBe("P-Image");
    expect(displayName({ name: "Hunyuan Image to Video" }, "i2v")).toBe("Hunyuan Image to Video");
    expect(displayName({ name: "Seedance 2.0 Video Extend" }, "t2v")).toBe(
      "Seedance 2.0 Video Extend",
    );
  });
});

describe("groupOffers", () => {
  it("groups one model's offers and names it the way most providers do", () => {
    const groups = groupOffers(
      [
        offer("spicyapi", "Seedream 5.5 · Text to Image", "t2i", "image", {
          family: "bytedance/seedream-5.5",
        }),
        offer("nanogpt", "Seedream 5.5", "t2i", "image", { family: "doubao" }),
        offer("openrouter", "ByteDance Seed: Seedream 5.5", "t2i"),
        offer("nanogpt", "Seedream 5.0 Lite", "t2i", "image", { family: "doubao" }),
      ],
      "t2i",
    );
    expect(groups.map((g) => [g.name, g.family, g.offers.map((o) => o.provider)])).toEqual([
      ["Seedream 5.5", "doubao", ["spicyapi", "nanogpt", "openrouter"]],
      ["Seedream 5.0 Lite", "doubao", ["nanogpt"]],
    ]);
  });

  it("merges the packages' fixture catalogs (SpicyAPI, NanoGPT, OpenRouter)", async () => {
    const raw = import.meta.glob<unknown>("../../providers/*/fixtures/raw/*.json", {
      eager: true,
      import: "default",
    });
    const spicy = import.meta.glob<{ entries: CatalogEntry[]; overrides: Override[] }>(
      "../../providers/spicyapi/fixtures/snapshots/entries.json",
      { eager: true, import: "default" },
    )["../../providers/spicyapi/fixtures/snapshots/entries.json"];
    const fetchFor =
      (id: string): AuthFetch =>
      async (url) => {
        const path = new URL(url).pathname.split("/");
        const at = (n: string) => raw[`../../providers/${id}/fixtures/raw/${n}.json`];
        const body = at(path.slice(-2).join("-")) ?? at(path.at(-1) ?? "");
        return body ? { status: 200, body: JSON.stringify(body) } : { status: 404, body: "" };
      };
    const load = async (id: string, source: typeof nanogpt) =>
      toCatalogModels(id, await source.load({ authFetch: fetchFor(id), keyAvailable: true }));
    const all = [
      ...toCatalogModels("spicyapi", spicy?.entries ?? [], spicy?.overrides ?? []),
      ...(await load("nanogpt", nanogpt)),
      ...(await load("openrouter", openrouter)),
    ];
    const groups = (modality: Modality, task: Task) =>
      groupOffers(
        all.filter((m) => m.modality === modality && m.tasks.includes(task)),
        task,
      );
    const providers = (modality: Modality, task: Task, name: string) =>
      groups(modality, task)
        .find((g) => g.name === name)
        ?.offers.map((o) => o.provider);

    expect(providers("image", "t2i", "GPT Image 2")).toEqual(["spicyapi", "nanogpt", "openrouter"]);
    expect(providers("image", "edit", "FLUX.3 Image")).toEqual(["spicyapi", "openrouter"]);
    expect(providers("image", "edit", "Seedream 5.0 Pro")).toEqual(["nanogpt", "openrouter"]);
    expect(providers("video", "i2v", "PixVerse V6")).toEqual(["spicyapi", "nanogpt"]);
    expect(providers("video", "t2v", "Veo 3.1 Fast")).toEqual(["nanogpt", "openrouter"]);
    for (const [modality, task] of [
      ["image", "t2i"],
      ["image", "edit"],
      ["video", "t2v"],
      ["video", "i2v"],
    ] as const) {
      const list = groups(modality, task);
      // Every offer lands in exactly one group, and a group never mixes modalities.
      expect(list.flatMap((g) => g.offers).length).toBe(
        all.filter((m) => m.modality === modality && m.tasks.includes(task)).length,
      );
      for (const g of list) expect(new Set(g.offers.map((o) => o.modality)).size).toBe(1);
    }
  });
});
