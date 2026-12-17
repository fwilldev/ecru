import { describe, expect, it } from "vitest";
import openrouter, { videoEntry } from "../../providers/openrouter/catalog";
import { buildInput, defaultValues, type ComposeRequest } from "./input";
import { estimateCost } from "./price";
import {
  contentLevel,
  toCatalogModel,
  toCatalogModels,
  type CatalogEntry,
  type Override,
} from "./schema";
import { scriptSources, type AuthFetch } from "./source";
import type { CatalogModel, ContentLevel } from "./types";

/** Rust's loader output per declarative package (src-tauri/src/catalog.rs snapshot test). */
const extracted = import.meta.glob<{
  content: ContentLevel | null;
  lora?: { upload: boolean } | null;
  entries: CatalogEntry[];
  overrides: Override[];
}>("../../providers/*/fixtures/snapshots/entries.json", { eager: true, import: "default" });
const raw = import.meta.glob<unknown>("../../providers/*/fixtures/raw/*.json", {
  eager: true,
  import: "default",
});
const idOf = (path: string) => path.split("/")[3] ?? path;

const models: Record<string, CatalogModel[]> = Object.fromEntries(
  Object.entries(extracted).map(([path, { content, lora, entries, overrides }]) => [
    idOf(path),
    toCatalogModels(idOf(path), entries, overrides, content ?? undefined, {
      loraUpload: lora?.upload,
    }),
  ]),
);

/** Serves the package's raw fixtures by the last URL path segments (`images/models` → images-models.json). */
const fixtureFetch =
  (id: string): AuthFetch =>
  async (url) => {
    const path = new URL(url).pathname.split("/");
    const at = (name: string) => raw[`../../providers/${id}/fixtures/raw/${name}.json`];
    const body = at(path.slice(-2).join("-")) ?? at(path.at(-1) ?? "");
    return body ? { status: 200, body: JSON.stringify(body) } : { status: 404, body: "" };
  };

const req = (r: Partial<ComposeRequest>): ComposeRequest => ({
  prompt: "",
  values: {},
  snippets: [],
  images: [],
  videos: [],
  loras: [],
  ...r,
});

const find = (list: CatalogModel[] | undefined, id: string) => {
  const m = list?.find((x) => x.model === id);
  if (!m) throw new Error(`${id} missing`);
  return m;
};

describe("schema → CatalogModel snapshots (real fixtures per package)", () => {
  it("covers every declarative package", () => {
    expect(Object.keys(models).sort()).toEqual([
      "ai302",
      "apimart",
      "bfl",
      "byteplus",
      "civitai",
      "cometapi",
      "comfyui-local",
      "deepinfra",
      "fal",
      "gemini",
      "ideogram",
      "kie",
      "kling",
      "ltx",
      "luma",
      "makernice",
      "minimax",
      "mock",
      "mock-live",
      "novita",
      "openai",
      "piapi",
      "pixverse",
      "pollo",
      "recraft",
      "replicate",
      "runware",
      "runway",
      "segmind",
      "spicyapi",
      "together",
      "venice",
      "vercel",
      "vidu",
      "wavespeed",
      "xai",
    ]);
  });

  for (const id of Object.keys(models)) {
    it(id, async () => {
      await expect(JSON.stringify(models[id], null, 2) + "\n").toMatchFileSnapshot(
        `./__snapshots__/${id}.models.json`,
      );
    });
  }

  it("openrouter (catalog.ts)", async () => {
    const entries = await openrouter.load({
      authFetch: fixtureFetch("openrouter"),
      keyAvailable: false,
    });
    models.openrouter = toCatalogModels("openrouter", entries);
    expect(models.openrouter.length).toBe(97);
    await expect(JSON.stringify(models.openrouter, null, 2) + "\n").toMatchFileSnapshot(
      "./__snapshots__/openrouter.models.json",
    );
  });
});

describe("SpicyAPI translation", () => {
  const spicy = models.spicyapi;

  it("drops text models and keeps the schema's order, prompt and media slots", () => {
    expect(spicy?.some((m) => m.model.includes("decision"))).toBe(false);
    const pix = find(spicy, "pixverse/v6/image-to-video");
    expect(pix.tasks).toEqual(["i2v"]);
    expect(pix.promptField).toBe("prompt");
    expect(pix.media.images).toEqual([
      { field: "image_url", max: 1, required: true, roles: ["first"] },
      { field: "last_image_url", max: 1, roles: ["last"] },
    ]);
    expect(pix.controls.map((c) => c.kind)).toEqual(["resolution", "duration", "audio", "seed"]);
    expect(pix.controls.find((c) => c.kind === "duration")).toEqual({
      kind: "duration",
      field: "duration_seconds",
      min: 1,
      max: 15,
      step: 1,
    });
    expect(Object.keys(pix.extra)).toEqual(["shot_type"]);
  });

  it("prices from the variant table and the quantity field", () => {
    const pix = find(spicy, "pixverse/v6/image-to-video");
    expect(pix.priceHint).toEqual({ unit: "second", usd: 0.0222 });
    expect(estimateCost(pix, {})).toMatchObject({ units: 5, unitUsd: 0.04, totalUsd: 0.2 });
    expect(
      estimateCost(pix, { resolution: "1080p", generate_audio: true, duration_seconds: 10 }, 2),
    ).toEqual({ units: 20, unitUsd: 0.1022, totalUsd: 2.044, unit: "second", floor: false });
    const gpt = find(spicy, "openai/gpt-image-2/text-to-image");
    expect(
      estimateCost(gpt, { quality: "low", resolution: "1k", aspect_ratio: "16:9" })?.unitUsd,
    ).toBe(0.00304);
  });

  it("marks estimates as floor when a price-affecting field is outside the table", () => {
    const floors = (spicy ?? []).filter((m) => m.pricing?.floor).map((m) => m.model);
    expect(floors.length).toBeGreaterThan(0);
    for (const id of floors) expect(estimateCost(find(spicy, id), {})?.floor ?? true).toBe(true);
  });

  it("rates content per provider label and spicy markers, unlabelled models permissive", () => {
    const level = (id: string) => find(spicy, id).content;
    expect(level("alibaba/wan-3.0-spicy/image-to-video")).toBe("explicit");
    expect(level("alibaba/qwen-image-spicy-edit/edit")).toBe("explicit");
    expect(level("spicyapi/face-swap-pro-v1/edit")).toBe("permissive"); // unrestricted
    expect(level("openai/gpt-image-2/text-to-image")).toBe("filtered");
    expect(level("meshy/relief/image-to-3d")).toBe("permissive"); // unspecified → package default
    const tierOf = (tier: string) =>
      (
        raw["../../providers/spicyapi/fixtures/raw/catalog.json"] as {
          data: { items: { model: string; policyTier?: string; available?: boolean }[] };
        }
      ).data.items.filter((i) => i.policyTier === tier && spicy?.some((m) => m.model === i.model));
    for (const tier of ["unrestricted", "borderline", "unspecified"])
      for (const i of tierOf(tier))
        if (!/spicy/.test(i.model)) expect(level(i.model)).toBe("permissive");
    for (const i of tierOf("softened")) expect(level(i.model)).toBe("filtered");
    expect(tierOf("borderline").length + tierOf("softened").length).toBeGreaterThan(0);
  });

  it("detects LoRA fields and applies the package override", () => {
    const klein = find(spicy, "black-forest-labs/flux-3-klein-base-lora/edit");
    expect(klein.lora).toMatchObject({ field: "loras", max: 3, baseFamilies: ["flux.3-klein"] });
    const h3 = find(spicy, "minimax/h3-singularity-lora/image-to-video");
    expect(h3.lora).toEqual({
      field: "loras",
      max: 3,
      itemShape: "custom",
      template: { path: "{{url}}", scale: "{{scale}}" },
      // provider.yaml `lora.upload`: local files go through the router's upload.
      source: ["url", "provider_upload"],
      baseFamilies: ["minimax/h3-singularity"],
      scale: { min: 0, max: 4, default: 1 },
    });
    expect(
      buildInput(klein, req({ prompt: "x", loras: [{ ref: "{{lora:abc}}", scale: 0.7 }] })).loras,
    ).toEqual([{ path: "{{lora:abc}}", scale: 0.7 }]);
  });

  it("maps LoRA base families across the real -lora endpoints", () => {
    const base = (id: string) => find(spicy, id).lora?.baseFamilies;
    expect(base("black-forest-labs/flux-1-schnell-lora/text-to-image")).toEqual(["flux.1"]);
    expect(base("black-forest-labs/flux-1-dev-lora/text-to-image")).toEqual(["flux.1"]);
    expect(base("black-forest-labs/flux-2-klein-4b-lora/text-to-image")).toEqual([
      "flux.2-klein-4b",
    ]);
    expect(base("alibaba/z-image-turbo-lora/text-to-image")).toEqual(["z-image"]);
    expect(base("alibaba/qwen-image-2512-lora/edit")).toEqual(["qwen-image"]);
    expect(base("alibaba/qwen-image-2.1-lora/text-to-image")).toEqual(["qwen-image-2"]);
    expect(base("alibaba/wan-2.2-lora/image-to-video")).toEqual(["wan2.2"]);
    expect(base("alibaba/wan-2.2-5b-lora/text-to-video")).toEqual(["wan2.2-5b"]);
    expect(base("lightricks/ltx-2.3-lora/text-to-video")).toEqual(["ltx-2"]);
    expect(base("prefect/pony-xl-lora/text-to-image")).toEqual(["sdxl"]);
    expect(base("pruna-ai/p-image-lora/text-to-image")).toEqual(["p-image", "z-image"]);
    expect(base("krea/2-turbo-lora/text-to-image")).toEqual(["krea-2"]);
    // P-Image takes one LoRA with strength -1…3; Wan 2.2 keeps its expert-specific lists in Advanced.
    expect(find(spicy, "pruna-ai/p-image-lora/text-to-image").lora).toMatchObject({
      max: 1,
      scale: { min: -1, max: 3, default: 1 },
    });
    const wan = find(spicy, "alibaba/wan-2.2-lora/image-to-video");
    expect(wan.lora?.field).toBe("loras");
    expect(Object.keys(wan.extra)).toEqual(
      expect.arrayContaining(["high_noise_loras", "low_noise_loras"]),
    );
    // Every -lora endpoint of the fixture is detected; nothing else gets LoRA support.
    const withLora = (spicy ?? []).filter((m) => m.lora).map((m) => m.model);
    expect(withLora.every((id) => id.includes("-lora/"))).toBe(true);
    expect(withLora.length).toBe((spicy ?? []).filter((m) => m.model.includes("-lora/")).length);
  });

  it("passes conditional keywords through", () => {
    const withRules = (spicy ?? []).filter((m) => m.conditions);
    expect(withRules.length).toBeGreaterThan(0);
  });
});

describe("fal static catalog (public OpenAPI)", () => {
  const fal = models.fal ?? [];
  const openapi = import.meta.glob<{
    components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
  }>("../../providers/fal/fixtures/raw/openapi/*.json", { eager: true, import: "default" });
  const inputOf = (id: string) => {
    const doc = openapi[`../../providers/fal/fixtures/raw/openapi/${id.replace(/\//g, "__")}.json`];
    const schemas = doc?.components.schemas ?? {};
    const name = Object.keys(schemas).find((k) => k.endsWith("Input") && k !== "LoRAInput");
    return Object.keys((name && schemas[name]?.properties) ?? {});
  };
  const entries = (extracted["../../providers/fal/fixtures/snapshots/entries.json"]?.entries ??
    []) as CatalogEntry[];

  it("uses only fields of the endpoint's OpenAPI input", () => {
    expect(entries.length).toBe(18);
    for (const e of entries) {
      const fields = inputOf(e.id);
      expect(fields.length, e.id).toBeGreaterThan(0);
      expect(
        Object.keys(e.schema?.properties ?? {}).every((k) => fields.includes(k)),
        e.id,
      ).toBe(true);
      const dropped = fields.filter((k) => !(k in (e.schema?.properties ?? {})));
      expect(
        dropped.every((k) => k === "sync_mode"),
        e.id,
      ).toBe(true);
    }
  });

  it("detects the LoRA endpoints with base families, limits and link-only source", () => {
    const lora = (id: string) => find(fal, id).lora;
    expect(lora("fal-ai/flux-lora")).toMatchObject({
      field: "loras",
      max: 3,
      baseFamilies: ["flux.1"],
      source: ["url"],
      scale: { min: 0, max: 4, default: 1 },
    });
    expect(lora("fal-ai/flux-2/lora")?.baseFamilies).toEqual(["flux.2"]);
    expect(lora("fal-ai/z-image/turbo/lora")?.baseFamilies).toEqual(["z-image"]);
    expect(lora("fal-ai/qwen-image-2512/lora")?.baseFamilies).toEqual(["qwen-image"]);
    const wan = find(fal, "fal-ai/wan/v2.2-a14b/text-to-video/lora");
    expect(wan.lora).toMatchObject({ baseFamilies: ["wan2.2"], max: 3 });
    expect(
      buildInput(wan, req({ prompt: "x", loras: [{ ref: "https://h/x.safetensors", scale: 0.6 }] }))
        .loras,
    ).toEqual([{ path: "https://h/x.safetensors", scale: 0.6, transformer: "both" }]);
    expect(find(fal, "fal-ai/flux/schnell").lora).toBeUndefined();
  });

  it("prices per image size from the per-megapixel price", () => {
    const flux = find(fal, "fal-ai/flux-lora");
    expect(estimateCost(flux, buildInput(flux, req({ prompt: "x" })))).toMatchObject({
      totalUsd: 0.035,
      floor: true,
    });
    const big = { ...defaultValues(flux), image_size: "square_hd" };
    expect(estimateCost(flux, buildInput(flux, req({ prompt: "x", values: big })))?.totalUsd).toBe(
      0.07,
    );
    const schnell = find(fal, "fal-ai/flux/schnell");
    expect(estimateCost(schnell, buildInput(schnell, req({ prompt: "x" })))?.totalUsd).toBe(0.0024);
    expect(find(fal, "fal-ai/flux-lora").content).toBe("filtered");
  });
});

describe("OpenRouter catalog.ts", () => {
  it("is discovered by folder, not by a list", () => {
    expect(Object.keys(scriptSources)).toEqual(["nanogpt", "openrouter"]);
  });

  it("prefixes ids so the router's built-in routes pick the endpoint", () => {
    const or = models.openrouter ?? [];
    expect(or.every((m) => m.model.startsWith(`${m.modality}:`))).toBe(true);
  });

  it("wraps references and frames the way the API expects", () => {
    const veo = find(models.openrouter, "video:google/veo-3.1");
    const input = buildInput(
      veo,
      req({
        prompt: "fox",
        images: [
          { assetId: "a1", role: "first" },
          { assetId: "a2", role: "last" },
        ],
      }),
    );
    expect(input.frame_images).toEqual([
      { type: "image_url", image_url: { url: "{{asset:a1}}" }, frame_type: "first_frame" },
      { type: "image_url", image_url: { url: "{{asset:a2}}" }, frame_type: "last_frame" },
    ]);
    const gpt = find(models.openrouter, "image:openai/gpt-image-2");
    expect(gpt.tasks).toEqual(["t2i", "edit"]);
    expect(
      buildInput(gpt, req({ prompt: "x", images: [{ assetId: "a1", role: "reference" }] }))
        .input_references,
    ).toEqual([{ type: "image_url", image_url: { url: "{{asset:a1}}" } }]);
  });

  it("prices per-second SKUs, specific ones first, as a floor", () => {
    const entry = videoEntry({
      id: "google/veo-3.1",
      name: "Veo",
      supported_resolutions: ["720p", "4K"],
      supported_durations: [4, 8],
      generate_audio: true,
      pricing_skus: {
        duration_seconds_with_audio: "0.40",
        duration_seconds_with_audio_4k: "0.60",
        duration_seconds_without_audio: "0.20",
      },
    });
    const veo = toCatalogModel("openrouter", entry);
    if (!veo) throw new Error("no model");
    const cost = (input: Record<string, unknown>) => estimateCost(veo, input)?.totalUsd;
    expect(cost({ resolution: "4K", generate_audio: true, duration: 8 })).toBe(4.8);
    expect(cost({ resolution: "720p", generate_audio: true, duration: 8 })).toBe(3.2);
    expect(cost({ resolution: "720p", generate_audio: false, duration: 4 })).toBe(0.8);
    expect(estimateCost(veo, { duration: 4 })).toBeNull(); // generate_audio unknown and no default
    expect(veo.pricing?.floor).toBe(true);
  });
});

describe("mock provider", () => {
  it("builds exactly the input the Rust end-to-end test submits", () => {
    const still = find(models.mock, "mock/still-fast");
    const input = buildInput(
      still,
      req({ prompt: "a red paper lantern", values: defaultValues(still) }),
    );
    expect(input).toEqual(raw["../../providers/mock/fixtures/raw/e2e-input.json"]);
  });

  it("rates the uncensored mock model explicit by its id", () => {
    expect(find(models.mock, "mock/still-uncensored").content).toBe("explicit");
  });
});

describe("content level priority", () => {
  const entry: CatalogEntry = { id: "a/b", name: "B", modality: "image", tasks: [] };
  it("override > provider marking > provider label > filtered", () => {
    expect(contentLevel(entry)).toBe("filtered");
    expect(contentLevel({ ...entry, content: "permissive" })).toBe("permissive");
    expect(contentLevel({ ...entry, content: "permissive", tags: ["NSFW"] })).toBe("explicit");
    expect(contentLevel({ ...entry, name: "B Uncensored" })).toBe("explicit");
    expect(contentLevel({ ...entry, explicit: true }, "filtered")).toBe("filtered");
    expect(contentLevel(entry, undefined, "permissive")).toBe("permissive");
    expect(contentLevel({ ...entry, content: "filtered" }, undefined, "permissive")).toBe(
      "filtered",
    );
  });

  it("a safety switch beats the package default but not a provider marking", () => {
    const schema = {
      properties: { prompt: { type: "string" }, safe_mode: { type: "boolean" } },
    };
    expect(toCatalogModel("x", { ...entry, schema }, [], "permissive")?.content).toBe("filtered");
    expect(
      toCatalogModel("x", { ...entry, schema, explicit: true }, [], "permissive")?.content,
    ).toBe("explicit");
  });

  it("records a safety switch for request-level ratings", () => {
    const m = toCatalogModel("x", {
      ...entry,
      schema: {
        properties: { prompt: { type: "string" }, enable_safety_checker: { type: "boolean" } },
      },
    });
    expect(m?.safetyField).toBe("enable_safety_checker");
    expect(m?.content).toBe("filtered");
  });
});

describe("overrides", () => {
  const entry: CatalogEntry = {
    id: "fam/model-a",
    name: "A",
    modality: "video",
    tasks: ["image-to-video"],
    schema: {
      properties: {
        prompt: { type: "string" },
        cam: { type: "string", enum: ["orbit", "dolly"] },
        steps: { type: "integer" },
        duration: { type: "integer", minimum: 2, maximum: 8 },
      },
    },
  };

  it("maps unknown fields onto controls, hides fields and replaces controls of the same kind", () => {
    const m = toCatalogModel("x", entry, [
      { match: "other/*", name: "never" },
      {
        match: ["fam/*"],
        controls: [
          { kind: "camera", field: "cam", presets: ["orbit"] },
          { kind: "duration", field: "duration", min: 2, max: 8, options: [4, 8] },
        ],
        hide: ["steps"],
        content: "permissive",
      },
    ]);
    expect(m?.name).toBe("A");
    expect(m?.extra).toEqual({});
    expect(m?.controls).toEqual([
      { kind: "camera", field: "cam", presets: ["orbit"] },
      { kind: "duration", field: "duration", min: 2, max: 8, options: [4, 8] },
    ]);
    expect(m?.content).toBe("permissive");
  });

  it("removes a detected LoRA with `lora: null`", () => {
    const withLora: CatalogEntry = {
      ...entry,
      schema: {
        properties: {
          loras: {
            type: "array",
            items: { properties: { url: { type: "string" }, scale: { type: "number" } } },
          },
        },
      },
    };
    expect(toCatalogModel("x", withLora)?.lora?.itemShape).toBe("url_scale");
    expect(toCatalogModel("x", withLora, [{ match: "*", lora: null }])?.lora).toBeUndefined();
  });
});

describe("lazy model prices (catalog.ts price hook)", () => {
  const endpoints = (name: string) =>
    raw[`../../providers/openrouter/fixtures/raw/image-endpoints-${name}.json`];
  const fetchFor =
    (name: string): AuthFetch =>
    async (url) => {
      expect(url).toMatch(/\/images\/models\/.+\/endpoints$/);
      return { status: 200, body: JSON.stringify(endpoints(name)) };
    };

  it("maps OpenRouter variants like low_1k onto the model's enum values", async () => {
    const entries = await openrouter.load({
      authFetch: fixtureFetch("openrouter"),
      keyAvailable: false,
    });
    const entry = entries.find((e) => e.id === "image:black-forest-labs/flux-3-1-image");
    if (!entry) throw new Error("flux-3-1-image missing");
    const priced = await openrouter.price?.(entry, { authFetch: fetchFor("flux-3-1-image") });
    const m = priced && toCatalogModel("openrouter", priced);
    if (!m) throw new Error("no price");
    expect(m.pricing?.variantFields.sort()).toEqual(["quality", "resolution"]);
    expect(estimateCost(m, { quality: "low", resolution: "1K" })?.totalUsd).toBe(0.0075);
    expect(estimateCost(m, { quality: "high", resolution: "2K" })?.totalUsd).toBe(0.03);
    expect(m.priceHint).toEqual({ unit: "image", usd: 0.0075 });
  });

  it("takes a flat price without variants", async () => {
    const entries = await openrouter.load({
      authFetch: fixtureFetch("openrouter"),
      keyAvailable: false,
    });
    const entry = entries.find((e) => e.id === "image:recraft/recraft-v4.1-flash");
    if (!entry) throw new Error("recraft missing");
    const priced = await openrouter.price?.(entry, { authFetch: fetchFor("recraft-v4.1-flash") });
    const m = priced && toCatalogModel("openrouter", priced);
    expect(m && estimateCost(m, { prompt: "x" }, 3)?.totalUsd).toBe(0.021);
  });

  it("adds per-image reference prices (input_image / input_reference) as a surcharge", async () => {
    const entries = await openrouter.load({
      authFetch: fixtureFetch("openrouter"),
      keyAvailable: false,
    });
    const entry = entries.find((e) => e.id === "image:black-forest-labs/flux-3-1-image");
    if (!entry) throw new Error("flux-3-1-image missing");
    const base = endpoints("flux-3-1-image") as { endpoints: { pricing: unknown[] }[] };
    const ep = base.endpoints[0];
    if (!ep) throw new Error("no endpoint");
    const withRefs = {
      ...base,
      endpoints: [
        {
          ...ep,
          pricing: [
            ...ep.pricing,
            { billable: "input_reference", unit: "image", cost_usd: 0.003 },
            { billable: "input_image", unit: "image", cost_usd: 0 },
          ],
        },
      ],
    };
    const priced = await openrouter.price?.(entry, {
      authFetch: async () => ({ status: 200, body: JSON.stringify(withRefs) }),
    });
    const m = priced && toCatalogModel("openrouter", priced);
    if (!m) throw new Error("no price");
    const refs = {
      quality: "low",
      resolution: "1K",
      input_references: ["{{asset:a}}", "{{asset:b}}"],
    };
    expect(estimateCost(m, refs)?.totalUsd).toBe(0.0135);
    expect(estimateCost(m, { quality: "low", resolution: "1K" })?.totalUsd).toBe(0.0075);
  });

  it("skips models that already have prices and video models", async () => {
    const video = videoEntry({ id: "x/v", name: "V", pricing_skus: { duration_seconds: "0.1" } });
    expect(
      await openrouter.price?.(video, { authFetch: fetchFor("recraft-v4.1-flash") }),
    ).toBeNull();
  });
});

describe("real-run input (src-tauri/src/e2e.rs, ignored test)", () => {
  it("is what the Composer builds for the cheapest OpenRouter image model", async () => {
    const entries = await openrouter.load({
      authFetch: fixtureFetch("openrouter"),
      keyAvailable: false,
    });
    const m = find(toCatalogModels("openrouter", entries), "image:recraft/recraft-v4.1-flash");
    const input = buildInput(
      m,
      req({
        prompt: "a red paper lantern on a dark wooden table, soft window light",
        values: { aspect_ratio: "1:1" },
      }),
    );
    expect(input).toEqual(raw["../../providers/openrouter/fixtures/raw/e2e-composer-input.json"]);
  });

  it("is what the Composer builds for image-to-video with a start frame", async () => {
    const entries = await openrouter.load({
      authFetch: fixtureFetch("openrouter"),
      keyAvailable: false,
    });
    const m = find(toCatalogModels("openrouter", entries), "video:tbc/mischief-1");
    const input = buildInput(
      m,
      req({
        prompt: "slow push-in, neon signs flicker, light rain",
        values: { duration: 3, resolution: "480p", aspect_ratio: "16:9" },
        images: [{ assetId: "START", role: "first", field: "frame_images" }],
      }),
    );
    expect(input).toEqual(
      raw["../../providers/openrouter/fixtures/raw/e2e-composer-i2v-input.json"],
    );
    expect(estimateCost(m, input)?.totalUsd).toBe(0.015);
  });
});

describe("affiliate-priority packages built from public docs (untested with a real key)", () => {
  const entriesOf = (id: string) =>
    (extracted[`../../providers/${id}/fixtures/snapshots/entries.json`]?.entries ??
      []) as CatalogEntry[];
  const openapi = import.meta.glob<{
    paths: Record<
      string,
      { post: { requestBody: { content: Record<string, { schema: unknown }> } } }
    >;
    components?: { schemas?: Record<string, { properties?: Record<string, unknown> }> };
  }>("../../providers/cometapi/fixtures/raw/openapi/*.json", { eager: true, import: "default" });
  const docs = import.meta.glob<string>("../../providers/wavespeed/fixtures/raw/*.llms.md", {
    eager: true,
    query: "?raw",
    import: "default",
  });

  it("CometAPI: ids from the public model list or OpenAPI model ids, fields from the OpenAPI", () => {
    const listed = (
      raw["../../providers/cometapi/fixtures/raw/models-public.json"] as { data: { id: string }[] }
    ).data.map((m) => m.id);
    const fields = new Set(
      Object.values(openapi).flatMap((doc) => {
        const props = Object.values(doc.paths).flatMap((p) =>
          Object.values(p.post.requestBody.content).map((c) => c.schema as Record<string, unknown>),
        );
        const refs = Object.values(doc.components?.schemas ?? {});
        return [...props, ...refs].flatMap((s) =>
          Object.keys((s as { properties?: object }).properties ?? {}),
        );
      }),
    );
    const schemas = Object.values(openapi).flatMap((doc) => [
      ...Object.values(doc.paths).flatMap((p) =>
        Object.values(p.post.requestBody.content).map((c) => c.schema),
      ),
      ...Object.values(doc.components?.schemas ?? {}),
    ]) as { properties?: { model?: { enum?: string[]; default?: string } } }[];
    listed.push(
      ...schemas.flatMap((s) => [
        ...(s.properties?.model?.enum ?? []),
        ...(s.properties?.model?.default ? [s.properties.model.default] : []),
      ]),
    );
    const entries = entriesOf("cometapi");
    expect(entries.length).toBe(29);
    for (const e of entries) {
      // The router's built-in spec strips `image:` and sends the rest to /v1/images/generations.
      expect(listed, e.id).toContain(e.id.replace(/^image:/, ""));
      for (const k of Object.keys(e.schema?.properties ?? {}))
        expect(fields, `${e.id}.${k}`).toContain(k);
    }
  });

  it("WaveSpeed: every model and field appears in its public model doc", () => {
    const entries = entriesOf("wavespeed");
    expect(entries.length).toBe(3);
    for (const e of entries) {
      const doc = Object.values(docs).find((d) => d.startsWith(`# ${e.id}\n`));
      expect(doc, e.id).toBeDefined();
      for (const k of Object.keys(e.schema?.properties ?? {}))
        expect(doc, `${e.id}.${k}`).toContain(`**\`${k}\`**`);
    }
  });

  it("prices and slots come out as documented", () => {
    const comet = models.cometapi ?? [];
    const veo = find(comet, "veo3.1-fast");
    expect(estimateCost(veo, { prompt: "x", seconds: 8, size: "1920x1080" }, 1)?.totalUsd).toBe(
      0.768,
    );
    expect(find(comet, "doubao-seedream-5-0-260128").priceHint).toEqual({
      unit: "image",
      usd: 0.028,
    });
    const ws = models.wavespeed ?? [];
    const kling = find(ws, "kwaivgi/kling-v2.1-i2v-pro");
    expect(kling.media.images?.map((s) => s.field)).toEqual(["image"]);
    expect(estimateCost(kling, { prompt: "x", duration: 10 }, 1)?.totalUsd).toBe(0.9);
    const seedance = find(ws, "bytedance/seedance-2.5/image-to-video");
    expect(
      estimateCost(seedance, { prompt: "x", resolution: "480p", duration: 5 }, 1)?.totalUsd,
    ).toBe(0.81);
    expect([...comet, ...ws].every((m) => m.content === "filtered")).toBe(true);
  });
});

describe("Novita (public docs and price API, untested with a real key)", () => {
  const novita = models.novita ?? [];
  const entries = (extracted["../../providers/novita/fixtures/snapshots/entries.json"]?.entries ??
    []) as CatalogEntry[];
  const docs = import.meta.glob<string>("../../providers/novita/fixtures/raw/*.md", {
    eager: true,
    query: "?raw",
    import: "default",
  });
  const prices = (
    raw["../../providers/novita/fixtures/raw/prices.json"] as {
      products: { productId: string; basePrice0: string; pricePrecision: string }[];
    }
  ).products;
  const fixture = import.meta.glob<{ input: unknown }>(
    "../../providers/novita/fixtures/i2v-frames-succeeded.json",
    { eager: true, import: "default" },
  )["../../providers/novita/fixtures/i2v-frames-succeeded.json"] ?? { input: null };
  const usd = (sku: string) => {
    const p = prices.find((x) => x.productId === sku);
    return p ? Number(p.basePrice0) / Number(p.pricePrecision) / 1e4 : NaN;
  };

  it("sends only fields its docs name", () => {
    expect(entries.map((e) => e.id)).toEqual([
      "ming-image-0.1-design",
      "MiniMax-H3",
      "MiniMax-H3-Max",
    ]);
    const text = Object.values(docs).join("\n");
    for (const e of entries) {
      expect(text, e.id).toContain(`\`${e.id}\``);
      for (const [k, p] of Object.entries(e.schema?.properties ?? {})) {
        const field = (p["x-ecru"] as { field?: string } | undefined)?.field ?? k;
        expect(text, `${e.id}.${field}`).toMatch(new RegExp(`(\\*\\*|\`)${field}\\b`));
      }
    }
  });

  it("prices video by output seconds and resolution as the price API lists them", () => {
    const h3 = find(novita, "MiniMax-H3");
    const max = find(novita, "MiniMax-H3-Max");
    const cost = (m: CatalogModel, resolution: string, duration: number) =>
      estimateCost(m, { resolution, duration }, 1)?.totalUsd;
    expect(cost(h3, "768P", 4)).toBeCloseTo(4 * usd("MINIMAX_H3_VIDEO_768P_OUTPUT_EN"));
    expect(cost(h3, "2K", 10)).toBeCloseTo(10 * usd("MINIMAX_H3_VIDEO_2K_OUTPUT_EN"));
    expect(cost(max, "480P", 5)).toBeCloseTo(5 * usd("MINIMAX_H3_MAX_VIDEO_480P_OUTPUT_EN"));
    expect(cost(max, "768P", 15)).toBeCloseTo(15 * usd("MINIMAX_H3_MAX_VIDEO_768P_OUTPUT_EN"));
    expect(find(novita, "ming-image-0.1-design").priceHint).toEqual({ unit: "image", usd: 0.0328 });
    expect(novita.every((m) => m.content === "filtered")).toBe(true);
  });

  it("builds MiniMax H3's content array: the router fixture's input from the Composer", () => {
    const h3 = find(novita, "MiniMax-H3");
    expect(h3.controls.map((c) => c.kind).sort()).toEqual([
      "aspect_ratio",
      "duration",
      "resolution",
    ]);
    expect(h3.media.images).toEqual([
      expect.objectContaining({ field: "content", max: 2, roles: ["first", "last"] }),
    ]);
    const input = buildInput(
      h3,
      req({
        prompt: "the lantern swings gently",
        values: defaultValues(h3),
        images: [
          { assetId: "A", role: "first" },
          { assetId: "A", role: "last" },
        ],
      }),
    );
    // The router replay fixture holds the same input with the frames inlined as data URIs.
    const replay = JSON.stringify(fixture.input).replace(
      /data:image\/png;base64,[^"]+/g,
      "{{asset:A}}",
    );
    expect(input).toEqual(JSON.parse(replay));
    // Text-to-video: the prompt alone.
    expect(buildInput(h3, req({ prompt: "x" })).content).toEqual([{ type: "text", text: "x" }]);
  });
});
