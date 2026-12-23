import { useSyncExternalStore } from "react";
import { normModelName } from "./model-name";
import { baseModel } from "./text-variants";

export { normModelName };

/**
 * Marks every model list shows: the user's favorites (Models page, app.db) and Ecru's editorial
 * picks ("Recommended"). Keyed by the normalised model name, so every provider's offer of a model
 * counts. The data layer fills the store (`src/data/favorites.ts`); lists only read it.
 */
export type MarkKind = "media" | "text";

interface Marks {
  favorites: ReadonlySet<string>;
  recommended: ReadonlySet<string>;
}

let marks: Marks = { favorites: new Set(), recommended: new Set() };
const listeners = new Set<() => void>();

export function setModelMarks(patch: Partial<Marks>) {
  marks = { ...marks, ...patch };
  listeners.forEach((l) => l());
}

export const modelMarks = () => marks;

export const useModelMarks = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => marks,
  );

type FavoriteToggle = (
  kind: MarkKind,
  row: { value: string; name: string },
  on: boolean,
) => Promise<unknown>;
let toggle: FavoriteToggle = () => Promise.resolve();

/** The data layer's save function for the star in the model lists. */
export const setFavoriteToggle = (fn: FavoriteToggle) => void (toggle = fn);
export const toggleFavoriteRow: FavoriteToggle = (kind, row, on) => toggle(kind, row, on);

/** Media: the normalised name. Text: the base model (`baseModel`), so a star covers every variant. */
export const markKey = (kind: MarkKind, name: string) =>
  `${kind}:${kind === "text" ? baseModel(name).key : normModelName(name)}`;

/** A favorite on exactly one text model id (one variant), not on its base model. */
export const variantKey = (id: string) => `text-variant:${id}`;

/** Media rows match by name; text rows by id: the base model or that exact variant. */
export const isFavoriteRow = (
  favorites: ReadonlySet<string>,
  kind: MarkKind,
  row: { value: string; name: string },
) =>
  kind === "text"
    ? favorites.has(markKey("text", row.value)) || favorites.has(variantKey(row.value))
    : favorites.has(markKey(kind, row.name));

/**
 * Media rows match by name; text rows by id (its base model, so snapshots and thinking variants
 * count). Uncensored or abliterated re-uploads by others are never Ecru's pick.
 */
export const isRecommendedRow = (
  recommended: ReadonlySet<string>,
  kind: MarkKind,
  row: { value: string; name: string },
) =>
  kind === "text"
    ? !baseModel(row.value).facets.uncensored && recommended.has(markKey("text", row.value))
    : recommended.has(markKey(kind, row.name));
