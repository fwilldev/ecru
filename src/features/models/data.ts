/**
 * Rows of the Models page: one per real model across providers, with every provider's offer and
 * whether the user has set that provider up. Media rows come from the provider catalogs (the same
 * grouping as the Composer picker), text rows from the bundled models.dev subset plus the live
 * lists of set-up text providers.
 */
import {
  baseModel,
  markKey,
  makerName,
  makerOf,
  modelMarks,
  variantKey,
  type MarkKind,
  type VariantFacets,
} from "../../components";
import { modelIntel, type Elo } from "../../catalog/intel";
import { displayName, modelKey } from "../../catalog/merge";
import { fromPrice } from "../../catalog/price";
import type { CatalogModel, PriceHint, Task } from "../../catalog/types";
import { contentFor, familyContent, noteFor, type ContentFilter } from "../../data/favorites";

export type ModelTab = "image" | "video" | "text";

export interface Offer {
  provider: string;
  providerName: string;
  /** The id the provider takes. */
  model: string;
  setUp: boolean;
  /** Media: per image or second; text: USD per prompt and completion token. */
  price?: PriceHint;
  tokenPrice?: [number, number] | null;
  /** Media offers: the Composer's offer key, for "Use in Composer". */
  catalog?: CatalogModel;
  /** Text: the provider's own name for this id, and what makes it a variant of the row's model. */
  name?: string;
  facets?: VariantFacets;
  variant?: boolean;
  /** Text variants: their own content-filter level ("abliterated" → open). */
  content?: ContentFilter;
  /** Media: the provider filters this model on top (its catalog level is `filtered`). */
  providerFilter?: boolean;
}

export interface ModelEntry {
  /** `markKey(kind, name)`: favorites, editorial picks and notes use it. */
  key: string;
  kind: MarkKind;
  tab: ModelTab;
  name: string;
  maker: string;
  description?: string;
  /** The description is Ecru's note (else models.dev's for text, the provider catalog's for media). */
  noted: boolean;
  /** Text: the description comes from models.dev. */
  fromModelsDev?: boolean;
  /** Ecru's content-filter level; unknown stays undefined (no badge). */
  content?: ContentFilter;
  recommended: boolean;
  tasks: Task[];
  elo?: Elo;
  from?: PriceHint;
  offers: Offer[];
  available: boolean;
  /** Text models. */
  context?: number | null;
  vision?: boolean | null;
  tools?: boolean | null;
  reasoning?: boolean | null;
  explicitOnly?: boolean;
}

/** A catalog description cut at a sentence or word to about `max` characters. */
export function shorten(text: string, max = 240): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sentence = cut.lastIndexOf(". ");
  if (sentence > max * 0.5) return cut.slice(0, sentence + 1);
  return `${cut.slice(0, cut.lastIndexOf(" ")).replace(/[,;:]$/, "")}…`;
}

/** Makers recognised in media model names; the catalog family otherwise. */
const MEDIA_MAKERS: [RegExp, string][] = [
  [/seedream|seedance|bytedance|dreamina/, "ByteDance"],
  [/nano banana|imagen|veo|gemini/, "Google"],
  [/gpt.?image|dall|sora/, "OpenAI"],
  [/flux|kontext/, "Black Forest Labs"],
  [/\bwan\b|qwen|z.image|tongyi/, "Alibaba"],
  [/kling/, "Kling"],
  [/hailuo|minimax/, "MiniMax"],
  [/grok/, "xAI"],
  [/recraft/, "Recraft"],
  [/ideogram/, "Ideogram"],
  [/\bray\b|luma/, "Luma"],
  [/runway|\bgen.?4/, "Runway"],
  [/vidu/, "Vidu"],
  [/pixverse/, "PixVerse"],
  [/\bltx/, "Lightricks"],
  [/krea/, "Krea"],
  [/hunyuan/, "Tencent"],
];

export function mediaMaker(name: string, family?: string): string {
  const n = name.toLowerCase();
  const hit = MEDIA_MAKERS.find(([re]) => re.test(n))?.[1];
  if (hit) return hit;
  const f = family?.split("/")[0] ?? /^([^:]{1,40}):\s/.exec(name)?.[1];
  return f ? makerName(f) : "";
}

/** One identity per offer across its tasks: the shortest per-task key ("Seedream 5.5 Edit" = "Seedream 5.5"). */
function groupKey(m: CatalogModel): { key: string; task: Task } {
  const tasks = m.tasks.length ? m.tasks : (["t2i"] as Task[]);
  return tasks
    .map((task) => ({ key: modelKey(m, task), task }))
    .reduce((a, b) => (b.key.length < a.key.length ? b : a));
}

export function mediaEntries(
  models: CatalogModel[],
  providerNames: Record<string, string>,
  setUp: ReadonlySet<string>,
): ModelEntry[] {
  const groups = new Map<string, { task: Task; offers: CatalogModel[] }>();
  for (const m of models) {
    if (m.workflow || (m.modality !== "image" && m.modality !== "video")) continue;
    const g = groupKey(m);
    const hit = groups.get(g.key);
    if (hit) hit.offers.push(m);
    else groups.set(g.key, { task: g.task, offers: [m] });
  }
  const { recommended } = modelMarks();
  return [...groups.values()].map(({ task, offers }) => {
    const first = offers[0] as CatalogModel;
    const name = displayName(first, task);
    const key = markKey("media", name);
    const note = noteFor("media", name);
    const tasks = [...new Set(offers.flatMap((m) => m.tasks))];
    const elos = offers
      .flatMap((m) => m.tasks.map((t) => modelIntel(m, t).elo))
      .filter((e): e is Elo => !!e);
    const description = offers
      .map((m) => m.description ?? "")
      .reduce((a, b) => (b.length > a.length ? b : a), "");
    const list: Offer[] = offers
      .map((m) => ({
        provider: m.provider,
        providerName: providerNames[m.provider] ?? m.provider,
        model: m.model,
        setUp: setUp.has(m.provider),
        price: m.priceHint,
        catalog: m,
        providerFilter: m.content === "filtered",
      }))
      .sort(
        (a, b) =>
          Number(b.setUp) - Number(a.setUp) ||
          (a.price?.usd ?? Infinity) - (b.price?.usd ?? Infinity),
      );
    return {
      key,
      kind: "media",
      tab: first.modality === "video" ? "video" : "image",
      name,
      maker: note?.maker ?? mediaMaker(name, first.family),
      description: note?.text ?? (description ? shorten(description) : undefined),
      noted: !!note?.text,
      content: contentFor("media", name),
      recommended: recommended.has(key),
      tasks,
      // A ranked board beats an "up to" match; the best board otherwise.
      elo: elos.find((e) => !e.upTo && e.board === task) ?? elos.find((e) => !e.upTo) ?? elos[0],
      from: fromPrice(offers) ?? undefined,
      offers: list,
      available: list.some((o) => o.setUp),
      explicitOnly: offers.every((m) => m.content === "explicit"),
    };
  });
}

/** `config/models-dev.json`: the bundled models.dev subset (MIT). */
export interface ModelsDev {
  provider_map: Record<string, string>;
  providers: Record<string, string[]>;
  models: Record<string, ModelsDevModel>;
  /** Per base model (`baseModel(id).key`), cut to about 240 characters. */
  descriptions?: Record<string, string>;
}

interface ModelsDevModel {
  name: string;
  attachment?: boolean;
  reasoning?: boolean;
  tool_call?: boolean;
  modalities?: { input?: string[] };
  limit?: { context?: number };
}

/** What a text provider's live list says about a model (`LlmModel`). */
export interface LiveTextModel {
  id: string;
  name: string;
  vision?: boolean | null;
  tools?: boolean | null;
  reasoning?: boolean | null;
  context?: number | null;
  price?: [number, number] | null;
}

export interface TextProviderLite {
  id: string;
  name: string;
  /** A key is stored, a sign-in exists, or none is needed. */
  keySet: boolean;
}

/**
 * An id that only abbreviates its name ("deepseek-flash@302ai" = "DeepSeek V4.1 Flash"): every id
 * word is in the name and the name adds a version. Grouped by the name then.
 */
export function aliasOf(idKey: string, nameKey: string): boolean {
  const id = idKey.split(" ");
  const name = nameKey.split(" ");
  return (
    idKey !== nameKey &&
    id.every((w) => name.includes(w)) &&
    name.some((w) => /\d/.test(w) && !id.includes(w))
  );
}

/**
 * One row per base model (`baseModel` of the id): every provider id, variants included, becomes an
 * offer. Name, abilities and context come from the plain variant when there is one.
 */
export function textEntries(
  md: ModelsDev,
  providers: TextProviderLite[],
  live: Record<string, LiveTextModel[] | undefined>,
): ModelEntry[] {
  const groups = new Map<string, ModelEntry & { fromPlain: boolean }>();
  const add = (p: TextProviderLite, raw: LiveTextModel) => {
    const m = { ...raw, name: raw.name || raw.id };
    const fromId = baseModel(m.id);
    const fromName = baseModel(m.name);
    const facets: VariantFacets = {
      ...fromId.facets,
      // The name's spelling of the publisher ("Lyber" for "lyber/…").
      ...(fromId.facets.publisher && fromName.facets.publisher
        ? { publisher: fromName.facets.publisher }
        : {}),
    };
    const key = `text:${aliasOf(fromId.key, fromName.key) ? fromName.key : fromId.key}`;
    const hit = groups.get(key);
    if (hit?.offers.some((o) => o.provider === p.id && o.model === m.id)) return;
    const offer: Offer = {
      provider: p.id,
      providerName: p.name,
      model: m.id,
      name: m.name,
      facets,
      variant: fromId.variant,
      setUp: p.keySet,
      tokenPrice: m.price,
      ...(fromId.variant ? { content: contentFor("text", m.id) } : {}),
    };
    const plain = !fromId.variant;
    const caps = {
      vision: m.vision,
      tools: m.tools,
      reasoning: m.reasoning,
      context: m.context,
    };
    if (hit) {
      hit.offers.push(offer);
      hit.available ||= p.keySet;
      if (plain && !hit.fromPlain)
        Object.assign(hit, caps, { name: fromName.name || m.name, fromPlain: true });
      else {
        hit.vision ??= m.vision;
        hit.tools ??= m.tools;
        hit.reasoning ??= m.reasoning;
        hit.context ??= m.context;
      }
      return;
    }
    const name = fromName.name || m.name;
    const note = noteFor("text", m.id);
    groups.set(key, {
      key,
      kind: "text",
      tab: "text",
      name,
      maker: note?.maker ?? makerOf(fromId.facets.publisher ? fromId.name : m.id, name),
      description: note?.text,
      noted: !!note?.text,
      content: note?.content ?? familyContent("text", m.id),
      recommended: modelMarks().recommended.has(key),
      tasks: [],
      offers: [offer],
      available: p.keySet,
      ...caps,
      fromPlain: plain,
    });
  };
  for (const p of providers) {
    for (const m of live[p.id] ?? []) add(p, m);
    for (const id of md.providers[md.provider_map[p.id] ?? ""] ?? []) {
      const info = md.models[id];
      if (!info?.name) continue;
      const input = info.modalities?.input;
      add(p, {
        id,
        name: info.name,
        vision: input ? input.includes("image") : (info.attachment ?? null),
        tools: info.tool_call ?? null,
        reasoning: info.reasoning ?? null,
        context: info.limit?.context ?? null,
      });
    }
  }
  return [...groups.values()].map((g) => {
    const e: ModelEntry = { ...g };
    delete (e as Partial<typeof g>).fromPlain;
    // Ecru's note › models.dev (the base model's, by the row key or a plain offer's id) › nothing.
    const fromMd =
      !e.description &&
      [
        e.key.slice("text:".length),
        ...e.offers.filter((o) => !o.variant).map((o) => baseModel(o.model).key),
      ]
        .map((k) => md.descriptions?.[k])
        .find(Boolean);
    if (fromMd) Object.assign(e, { description: fromMd, fromModelsDev: true });
    e.offers.sort(
      (a, b) =>
        Number(!!a.variant) - Number(!!b.variant) ||
        Number(b.setUp) - Number(a.setUp) ||
        a.providerName.localeCompare(b.providerName) ||
        a.model.localeCompare(b.model),
    );
    return e;
  });
}

export const variantCount = (e: ModelEntry) => e.offers.filter((o) => o.variant).length;
export const hasUncensored = (e: ModelEntry) => e.offers.some((o) => o.facets?.uncensored);

/** Starred as a whole, or one of its variants is. */
export const isFavoriteEntry = (e: ModelEntry, favorites: ReadonlySet<string>) =>
  favorites.has(e.key) ||
  (e.kind === "text" && e.offers.some((o) => favorites.has(variantKey(o.model))));

export type SortKey = "default" | "name" | "elo" | "price";

const priceOf = (e: ModelEntry) =>
  e.from?.usd ??
  Math.min(...e.offers.map((o) => (o.tokenPrice ? o.tokenPrice[0] + o.tokenPrice[1] : Infinity)));

/**
 * Favorites lead in every order. Default order: editorial picks, then models the user can run, then
 * by name.
 */
export function sortEntries(
  list: ModelEntry[],
  sort: SortKey,
  favorites: ReadonlySet<string> = new Set(),
): ModelEntry[] {
  const starred = new Set(favorites.size ? list.filter((e) => isFavoriteEntry(e, favorites)) : []);
  const byName = (a: ModelEntry, b: ModelEntry) =>
    a.name.localeCompare(b.name, "en", { numeric: true });
  return [...list].sort((a, b) => {
    const fav = Number(starred.has(b)) - Number(starred.has(a));
    if (fav) return fav;
    if (sort === "elo") return (b.elo?.value ?? -1) - (a.elo?.value ?? -1) || byName(a, b);
    if (sort === "price") return priceOf(a) - priceOf(b) || byName(a, b);
    if (sort === "name") return byName(a, b);
    return (
      Number(b.recommended) - Number(a.recommended) ||
      Number(b.available) - Number(a.available) ||
      Number(b.noted) - Number(a.noted) ||
      byName(a, b)
    );
  });
}

export interface Filter {
  query: string;
  onlyAvailable: boolean;
  onlyRecommended: boolean;
  onlyFavorites: boolean;
  onlyUncensored?: boolean;
  /** Rows whose model or one of its variants has this level. */
  content?: ContentFilter | null;
  favorites: ReadonlySet<string>;
}

export function filterEntries(list: ModelEntry[], f: Filter): ModelEntry[] {
  const q = f.query.trim().toLowerCase();
  return list.filter(
    (e) =>
      (!f.onlyAvailable || e.available) &&
      (!f.onlyRecommended || e.recommended) &&
      (!f.onlyFavorites || isFavoriteEntry(e, f.favorites)) &&
      (!f.onlyUncensored || hasUncensored(e)) &&
      (!f.content || e.content === f.content || e.offers.some((o) => o.content === f.content)) &&
      (!q ||
        [e.name, e.maker, ...e.offers.flatMap((o) => [o.providerName, o.model, o.name ?? ""])].some(
          (s) => s.toLowerCase().includes(q),
        )),
  );
}
