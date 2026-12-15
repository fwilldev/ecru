import {
  markKey,
  modelMarks,
  setModelMarks,
  variantKey,
  type MarkKind,
} from "../components/model-marks";
import { baseModel } from "../components/text-variants";
import type { FavoriteKind } from "../core";
import { modelFavoriteSet, modelFavorites } from "../core";
import { inTauri } from "../shell/window-controls";
import notes from "./model-notes.json";

/** Ecru's content-filter level of a model, maintained by hand (`docs/model-notes.md`). */
export type ContentFilter = "strict" | "mixed" | "open";

/**
 * Bundled, versioned notes per model (`docs/model-notes.md`): description, maker, editorial pick,
 * content-filter level. A note may hold only a level.
 */
export interface ModelNote {
  kind: MarkKind;
  name: string;
  maker?: string;
  recommended?: boolean;
  text?: string;
  content?: ContentFilter;
}

const NOTES = new Map((notes.notes as ModelNote[]).map((n) => [markKey(n.kind, n.name), n]));

/** A level for a whole model family by name prefix ("claude" covers every Claude); notes win. */
interface FamilyLevel {
  kind: MarkKind;
  prefix: string;
  content: ContentFilter;
}
const FAMILIES = (notes.families as FamilyLevel[]).map((f) => ({
  ...f,
  key: markKey(f.kind, f.prefix),
}));

/** The family level of a model name or id, if its normalised name starts with a family prefix. */
export function familyContent(kind: MarkKind, name: string): ContentFilter | undefined {
  const key = markKey(kind, name);
  return FAMILIES.find((f) => f.kind === kind && (key === f.key || key.startsWith(`${f.key} `)))
    ?.content;
}

export const noteFor = (kind: MarkKind, name: string) => NOTES.get(markKey(kind, name));

/**
 * The content-filter level of a model or text id: an uncensored, abliterated or heretic text
 * variant is open whatever its base; otherwise the note's level. Unknown stays undefined.
 */
export function contentFor(kind: MarkKind, name: string): ContentFilter | undefined {
  if (kind === "text" && baseModel(name).facets.uncensored) return "open";
  return noteFor(kind, name)?.content ?? familyContent(kind, name);
}

setModelMarks({
  recommended: new Set([...NOTES].filter(([, n]) => n.recommended).map(([key]) => key)),
});

/** Browser preview only: app.db needs the desktop app. */
const LOCAL = "ecru.modelFavorites";

export async function loadFavorites() {
  const list = inTauri
    ? await modelFavorites().catch(() => [])
    : (JSON.parse(localStorage.getItem(LOCAL) ?? "[]") as { kind: string; key: string }[]);
  setModelMarks({ favorites: new Set(list.map((f) => `${f.kind}:${f.key}`)) });
}

export const isFavorite = (kind: MarkKind, name: string) =>
  modelMarks().favorites.has(markKey(kind, name));

/** Stars or unstars a model everywhere (every provider's offer and, for text, every variant). */
export const setFavorite = (kind: MarkKind, name: string, on: boolean) =>
  setMark(markKey(kind, name), on);

/** Stars or unstars exactly one text model id. */
export const setVariantFavorite = (id: string, on: boolean) => setMark(variantKey(id), on);

/** `full` is `<kind>:<key>`; app.db stores kind and key apart. */
async function setMark(full: string, on: boolean) {
  const split = (k: string) => ({
    kind: k.slice(0, k.indexOf(":")),
    key: k.slice(k.indexOf(":") + 1),
  });
  const next = new Set(modelMarks().favorites);
  if (on) next.add(full);
  else next.delete(full);
  setModelMarks({ favorites: next });
  const { kind, key } = split(full);
  if (inTauri) return modelFavoriteSet(kind as FavoriteKind, key, on);
  localStorage.setItem(LOCAL, JSON.stringify([...next].map(split)));
}
