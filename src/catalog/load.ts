import {
  catalogDetail,
  catalogList,
  catalogStore,
  providerFetch,
  providersList,
  type CatalogState,
  type ProviderInfo,
  type QuoteSpec,
} from "../core";
import { overrideMatches, toCatalogModels, type CatalogEntry, type Override } from "./schema";
import { scriptSources } from "./source";
import type { CatalogModel } from "./types";

export interface Catalog {
  providers: ProviderInfo[];
  states: CatalogState[];
  models: CatalogModel[];
}

const core = { providersList, catalogList, catalogStore, providerFetch };
export type CoreApi = typeof core;

/**
 * All packages' catalogs as `CatalogModel`s. YAML catalogs come from the Rust core (cache, 24 h);
 * bundled `catalog.ts` loaders run here when their cache is stale or `force` is set, and store
 * their result in the same cache. A failed refresh keeps the last good entries with its error.
 */
export async function loadCatalog(force = false, api: CoreApi = core): Promise<Catalog> {
  const [providers, listed] = await Promise.all([api.providersList(), api.catalogList(force)]);
  const states = await Promise.all(
    listed.map(async (s): Promise<CatalogState> => {
      if (s.kind !== "script" || !(force || s.stale)) return s;
      const source = scriptSources[s.provider];
      const info = providers.find((p) => p.id === s.provider);
      if (!source) return { ...s, error: "catalog.ts is not bundled with this build" };
      try {
        const entries = await (
          await source()
        ).load({
          authFetch: (url, init) => api.providerFetch(s.provider, url, init),
          keyAvailable: !!info?.keys.some((k) => k.set),
        });
        await api.catalogStore(s.provider, entries);
        return {
          ...s,
          entries,
          fetchedAt: Math.floor(Date.now() / 1000),
          stale: false,
          error: null,
        };
      } catch (e) {
        return { ...s, error: e instanceof Error ? e.message : String(e) };
      }
    }),
  );
  const byId = new Map(providers.map((p) => [p.id, p]));
  const models = states.flatMap((s) => {
    const p = byId.get(s.provider);
    return toCatalogModels(s.provider, s.entries, p?.overrides ?? [], p?.content ?? undefined, {
      loraUpload: p?.lora?.upload,
    });
  });
  return { providers, states, models };
}

/** The "Hide explicit models" setting; labels stay visible either way, nothing is gated. */
export const visibleModels = (models: CatalogModel[], hideExplicit: boolean) =>
  hideExplicit ? models.filter((m) => m.content !== "explicit") : models;

/** The quote of `spec` that prices `model` (first `match` wins; no `match` = every model). */
export function quoteFor(
  spec: QuoteSpec | QuoteSpec[] | null | undefined,
  model: string,
): QuoteSpec | null {
  if (!spec) return null;
  const list = Array.isArray(spec) ? spec : [spec];
  return (
    list.find((q) => !q.match || overrideMatches({ match: q.match } as Override, model)) ?? null
  );
}

/**
 * Exact price of one input from the provider's free quote (catalog.yaml `quote`), through
 * `provider_fetch`. `{{model}}`/`{{input}}` fill whole values, `"$merge": "{{input}}"` merges the
 * input's fields into the body. Null when the provider has no quote for the model or it fails;
 * the catalog estimate then stands. Local references must already be resolved (`quoteInput`).
 */
export async function quotePrice(
  provider: string,
  spec: QuoteSpec | QuoteSpec[],
  model: string,
  input: Record<string, unknown>,
  fetch: CoreApi["providerFetch"] = providerFetch,
): Promise<number | null> {
  const q = quoteFor(spec, model);
  if (!q) return null;
  const id =
    q.strip_prefix && model.startsWith(q.strip_prefix) ? model.slice(q.strip_prefix.length) : model;
  const fill = (v: unknown): unknown => {
    if (v === "{{model}}") return id;
    if (v === "{{input}}") return input;
    if (!v || typeof v !== "object" || Array.isArray(v)) return v;
    const { $merge, ...rest } = v as Record<string, unknown>;
    const out = Object.fromEntries(Object.entries(rest).map(([k, x]) => [k, fill(x)]));
    return $merge === "{{input}}" ? { ...out, ...input } : out;
  };
  try {
    const res = await fetch(provider, q.url, { method: "POST", body: fill(q.body) });
    if (res.status !== 200) return null;
    let v: unknown = JSON.parse(res.body);
    for (const part of q.price.split("/").slice(1))
      v = (v as Record<string, unknown> | null)?.[part.replace(/~1/g, "/").replace(/~0/g, "~")];
    const usd = Number(v);
    return v === undefined || v === null || !Number.isFinite(usd) ? null : usd;
  } catch {
    return null;
  }
}

const priced = new Map<string, Promise<CatalogModel | null>>();
const detailed = new Map<string, Promise<CatalogModel | null>>();

const entryOf = (catalog: Catalog, model: CatalogModel) =>
  catalog.states
    .find((s) => s.provider === model.provider)
    ?.entries.find((e) => e.id === model.model);

/** One raw entry with its package's overrides and hints, as `loadCatalog` translates it. */
function translate(catalog: Catalog, provider: string, entry: CatalogEntry): CatalogModel | null {
  const info = catalog.providers.find((x) => x.id === provider);
  return (
    toCatalogModels(provider, [entry], info?.overrides ?? [], info?.content ?? undefined, {
      loraUpload: info?.lora?.upload,
    })[0] ?? null
  );
}

/**
 * Lazy price of one model through its package's `catalog.ts` `price` hook (OpenRouter images: one
 * endpoints request per model). Cached per session; null when there is no hook or no flat price.
 */
export function modelPrice(
  catalog: Catalog,
  model: CatalogModel,
  api: Pick<CoreApi, "providerFetch"> = core,
): Promise<CatalogModel | null> {
  const key = `${model.provider}:${model.model}`;
  const hit = priced.get(key);
  if (hit) return hit;
  const entry = entryOf(catalog, model);
  const source = scriptSources[model.provider];
  if (!entry || !source || model.pricing) return Promise.resolve(null);
  const p = source()
    .then((s) =>
      s.price?.(entry, { authFetch: (url, init) => api.providerFetch(model.provider, url, init) }),
    )
    .then((filled) => (filled ? translate(catalog, model.provider, filled) : null))
    .catch(() => {
      priced.delete(key);
      return null;
    });
  priced.set(key, p);
  return p;
}

/**
 * Lazy details of one model (catalog.yaml source `detail`: schema, prices, description), fetched
 * by the core when the model is opened and cached with the catalog. Asked once per session; null
 * when none are pending or the request fails (the entry's own schema then stands).
 */
export function modelDetail(
  catalog: Catalog,
  model: CatalogModel,
  fetchDetail: typeof catalogDetail = catalogDetail,
): Promise<CatalogModel | null> {
  const key = `${model.provider}:${model.model}`;
  const hit = detailed.get(key);
  if (hit) return hit;
  if (!entryOf(catalog, model)?.detail) return Promise.resolve(null);
  const p = fetchDetail(model.provider, model.model)
    .then((e) => (e ? translate(catalog, model.provider, e) : null))
    .catch(() => null);
  detailed.set(key, p);
  return p;
}
