import type { CatalogEntry } from "./schema";

export interface FetchResult {
  status: number;
  body: string;
}

/** The Tauri command `provider_fetch`: the Rust core checks the host allowlist and attaches the key. */
export type AuthFetch = (
  url: string,
  init?: { method?: "GET" | "POST"; body?: unknown },
) => Promise<FetchResult>;

/**
 * Way 3 of a provider package: a bundled `providers/<id>/catalog.ts` whose default export
 * implements this, for model lists that `catalog.yaml` cannot describe. It returns raw entries
 * (JSON Schema per model) so the same translation, overrides and cache apply as for YAML catalogs.
 */
export interface CatalogSource {
  load(ctx: { authFetch: AuthFetch; keyAvailable: boolean }): Promise<CatalogEntry[]>;
  /**
   * Optional: prices of one model, fetched when it is selected instead of with the whole catalog
   * (one request per model). Returns the entry with `pricing` (and `x-pricing`) filled, or null.
   */
  price?(entry: CatalogEntry, ctx: { authFetch: AuthFetch }): Promise<CatalogEntry | null>;
}

/** Bundled loaders by package folder. Only shipped code; user packages are YAML only. */
const modules = import.meta.glob<{ default: CatalogSource }>("../../providers/*/catalog.ts");

export const scriptSources: Record<string, () => Promise<CatalogSource>> = Object.fromEntries(
  Object.entries(modules).map(([path, load]) => [
    path.split("/").at(-2) ?? path,
    () => load().then((m) => m.default),
  ]),
);

export async function json(res: FetchResult, what: string): Promise<unknown> {
  if (res.status !== 200) throw new Error(`${what}: HTTP ${res.status}`);
  return JSON.parse(res.body);
}
