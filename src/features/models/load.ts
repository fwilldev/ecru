import { refreshArenaPicks } from "../../catalog/intel";
import { loadCatalog, visibleModels } from "../../catalog/load";
import { toCatalogModels, type CatalogEntry, type Override } from "../../catalog/schema";
import type { CatalogModel, ContentLevel } from "../../catalog/types";
import type { ProviderInfo } from "../../core";
import { getState } from "../../data/store";
import { inTauri } from "../../shell/window-controls";
import type { ModelsDev, TextProviderLite } from "./data";

export interface MediaSource {
  models: CatalogModel[];
  providerNames: Record<string, string>;
  setUp: Set<string>;
}

/** A media package the user can run now: valid, and a key stored unless it needs none. */
export const mediaReady = (p: ProviderInfo) =>
  !p.errors.length &&
  p.capabilities.some((c) => c === "image" || c === "video") &&
  (p.auth === "none" || p.keys.some((k) => k.set && !k.optional));

/** Every package's catalog, set up or not, as Settings › Providers loads it. */
export async function loadMedia(): Promise<MediaSource> {
  if (!inTauri) return previewMedia();
  const catalog = await loadCatalog(false);
  await refreshArenaPicks(catalog.models);
  return {
    models: visibleModels(catalog.models, getState().hideExplicit),
    providerNames: Object.fromEntries(catalog.providers.map((p) => [p.id, p.name])),
    setUp: new Set(catalog.providers.filter(mediaReady).map((p) => p.id)),
  };
}

export const loadModelsDev = () =>
  import("../../../config/models-dev.json").then((m) => m.default as unknown as ModelsDev);

/** Browser preview (dev only): the packages' snapshot catalogs; these count as set up. */
export const PREVIEW_SET_UP = ["nanogpt", "openrouter", "venice", "replicate"];

async function previewMedia(): Promise<MediaSource> {
  if (!import.meta.env.DEV) return { models: [], providerNames: {}, setUp: new Set() };
  const snapshots = import.meta.glob<{
    content: ContentLevel | null;
    entries: CatalogEntry[];
    overrides: Override[];
  }>("../../../providers/*/fixtures/snapshots/entries.json", { import: "default" });
  const manifests = import.meta.glob<string>("../../../providers/*/provider.yaml", {
    query: "?raw",
    import: "default",
  });
  const idOf = (path: string) => path.split("/").at(-4) ?? path;
  const providerNames: Record<string, string> = {};
  await Promise.all(
    Object.entries(manifests).map(async ([path, load]) => {
      const name = /^name:\s*(.+)$/m.exec(await load())?.[1]?.trim();
      if (name) providerNames[path.split("/").at(-2) ?? path] = name;
    }),
  );
  const lists = await Promise.all(
    Object.entries(snapshots).map(async ([path, load]) => {
      const { content, entries, overrides } = await load();
      return toCatalogModels(idOf(path), entries, overrides, content ?? undefined);
    }),
  );
  const models = lists.flat();
  await refreshArenaPicks(models);
  return { models, providerNames, setUp: new Set(PREVIEW_SET_UP) };
}

/** Browser preview text providers: every mapped package, the same two set up. */
export const previewTextProviders = (
  md: ModelsDev,
  names: Record<string, string>,
): TextProviderLite[] =>
  Object.keys(md.provider_map).map((id) => ({
    id,
    name: names[id] ?? id,
    keySet: PREVIEW_SET_UP.includes(id),
  }));
