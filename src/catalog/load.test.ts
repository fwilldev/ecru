import { describe, expect, it, vi } from "vitest";
import type { CatalogState, ProviderInfo } from "../core";
import { loadCatalog, modelDetail, quotePrice, visibleModels, type CoreApi } from "./load";
import type { CatalogEntry } from "./schema";

const provider = (id: string, extra: Partial<ProviderInfo> = {}): ProviderInfo => ({
  id,
  name: id,
  origin: "builtin",
  path: `/p/${id}`,
  docs: null,
  terms: null,
  capabilities: ["image"],
  auth: "key",
  keys: [{ name: `${id.toUpperCase()}_API_KEY`, set: false }],
  signup: null,
  routerSpec: { state: "package" },
  catalog: "declarative",
  quote: null,
  balance: false,
  overrides: [],
  content: null,
  llm: null,
  errors: [],
  ...extra,
});
const entry = (id: string, extra: Partial<CatalogEntry> = {}): CatalogEntry => ({
  id,
  name: id,
  modality: "image",
  tasks: ["text-to-image"],
  schema: { properties: { prompt: { type: "string" } } },
  ...extra,
});
const state = (p: string, extra: Partial<CatalogState> = {}): CatalogState => ({
  provider: p,
  kind: "declarative",
  entries: [],
  fetchedAt: 1,
  stale: false,
  error: null,
  ...extra,
});

function api(states: CatalogState[], providers: ProviderInfo[]): CoreApi {
  return {
    providersList: vi.fn(async () => providers),
    catalogList: vi.fn(async () => states),
    catalogStore: vi.fn(async () => null),
    providerFetch: vi.fn(async (_p: string, url: string) => {
      if (url.endsWith("/images/models"))
        return { status: 200, body: JSON.stringify({ data: [{ id: "a/img", name: "Img" }] }) };
      return { status: 503, body: "" };
    }),
  };
}

describe("loadCatalog", () => {
  it("translates YAML catalogs with each package's overrides", async () => {
    const a = api(
      [state("demo", { entries: [entry("demo/one")] })],
      [provider("demo", { overrides: [{ match: "demo/*", content: "explicit", name: "One" }] })],
    );
    const { models } = await loadCatalog(false, a);
    expect(models.map((m) => [m.model, m.name, m.content])).toEqual([
      ["demo/one", "One", "explicit"],
    ]);
  });

  it("rates unlabelled models with the package's content default", async () => {
    const a = api(
      [state("demo", { entries: [entry("demo/one"), entry("demo/two", { content: "filtered" })] })],
      [provider("demo", { content: "permissive" })],
    );
    const { models } = await loadCatalog(false, a);
    expect(models.map((m) => m.content)).toEqual(["permissive", "filtered"]);
  });

  it("runs a stale script catalog and keeps the last state on failure", async () => {
    const or = provider("openrouter", { catalog: "script" });
    const old = [entry("image:old/model")];
    const a = api([state("openrouter", { kind: "script", stale: true, entries: old })], [or]);
    const failed = await loadCatalog(false, a);
    expect(failed.states[0]?.error).toBe("videos/models: HTTP 503");
    expect(failed.models.map((m) => m.model)).toEqual(["image:old/model"]);
    expect(a.catalogStore).not.toHaveBeenCalled();
  });

  it("skips fresh script catalogs unless forced", async () => {
    const a = api([state("openrouter", { kind: "script" })], [provider("openrouter")]);
    await loadCatalog(false, a);
    expect(a.providerFetch).not.toHaveBeenCalled();
    await loadCatalog(true, a);
    expect(a.providerFetch).toHaveBeenCalledWith(
      "openrouter",
      "https://openrouter.ai/api/v1/images/models",
      undefined,
    );
  });
});

describe("hide explicit models", () => {
  it("only filters when the setting is on", async () => {
    const a = api(
      [state("d", { entries: [entry("d/plain"), entry("d/x-spicy")] })],
      [provider("d")],
    );
    const { models } = await loadCatalog(false, a);
    expect(visibleModels(models, false)).toHaveLength(2);
    expect(visibleModels(models, true).map((m) => m.model)).toEqual(["d/plain"]);
  });
});

describe("quotePrice with a list of quotes (NanoGPT catalog.yaml)", () => {
  const specs = [
    {
      match: "video:*",
      strip_prefix: "video:",
      url: "https://api.nano-gpt.com/api/estimate-video-cost",
      body: { model: "{{model}}", settings: "{{input}}" },
      price: "/cost",
    },
    {
      url: "https://api.nano-gpt.com/api/estimate-image-cost",
      body: { $merge: "{{input}}", model: "{{model}}", nImages: 1 },
      price: "/cost",
    },
  ];
  const ok = (cost: number) => vi.fn(async () => ({ status: 200, body: JSON.stringify({ cost }) }));

  it("strips the prefix and nests the input for videos", async () => {
    const fetch = ok(0.3);
    expect(await quotePrice("nanogpt", specs, "video:wan-25", { duration: 5 }, fetch)).toBe(0.3);
    expect(fetch).toHaveBeenCalledWith("nanogpt", specs[0]?.url, {
      method: "POST",
      body: { model: "wan-25", settings: { duration: 5 } },
    });
  });

  it("merges the input into the body for images (input fields win)", async () => {
    const fetch = ok(0.035);
    const input = { prompt: "p", size: "1k", imageDataUrls: ["data:image/png;base64,AA"] };
    expect(await quotePrice("nanogpt", specs, "minimax-h3/image-edit", input, fetch)).toBe(0.035);
    expect(fetch).toHaveBeenCalledWith("nanogpt", specs[1]?.url, {
      method: "POST",
      body: { model: "minimax-h3/image-edit", nImages: 1, ...input },
    });
  });

  it("returns null when no quote matches", async () => {
    const fetch = ok(1);
    expect(await quotePrice("x", specs.slice(0, 1), "hidream", {}, fetch)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("quotePrice", () => {
  const spec = {
    url: "https://api.x.test/quote",
    body: { model: "{{model}}", input: "{{input}}" },
    price: "/data/estimatedCost",
  };

  it("sends model and input and reads the price pointer", async () => {
    const fetch = vi.fn(async () => ({
      status: 200,
      body: JSON.stringify({ data: { estimatedCost: "0.00304" } }),
    }));
    expect(await quotePrice("x", spec, "m/1", { prompt: "p" }, fetch)).toBe(0.00304);
    expect(fetch).toHaveBeenCalledWith("x", spec.url, {
      method: "POST",
      body: { model: "m/1", input: { prompt: "p" } },
    });
  });

  it("returns null on errors so the catalog estimate stands", async () => {
    expect(
      await quotePrice("x", spec, "m", {}, async () => ({ status: 400, body: "{}" })),
    ).toBeNull();
    expect(
      await quotePrice("x", spec, "m", {}, async () => {
        throw new Error("offline");
      }),
    ).toBeNull();
  });
});

describe("modelDetail", () => {
  it("translates the detailed entry once and stays quiet without a pending detail", async () => {
    const pending = entry("acme/pixel", { detail: "https://x.test/models/acme/pixel" });
    const catalog = await loadCatalog(
      false,
      api([state("acme", { entries: [pending, entry("acme/plain")] })], [provider("acme")]),
    );
    const fetchDetail = vi.fn(async () =>
      entry("acme/pixel", {
        schema: { properties: { prompt: { type: "string" }, seed: { type: "integer" } } },
        pricing: [{ unit: "per_image", price: "0.004" }],
      }),
    );
    const [pixel, plain] = catalog.models;
    if (!pixel || !plain) throw new Error("models missing");
    const full = await modelDetail(catalog, pixel, fetchDetail);
    expect(full?.controls.map((c) => c.kind)).toEqual(["seed"]);
    expect(full?.priceHint).toEqual({ unit: "image", usd: 0.004 });
    expect(await modelDetail(catalog, pixel, fetchDetail)).toBe(full);
    expect(await modelDetail(catalog, plain, fetchDetail)).toBeNull();
    expect(fetchDetail).toHaveBeenCalledTimes(1);
  });
});
