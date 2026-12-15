import { useSyncExternalStore } from "react";
import { baseModel } from "./text-variants";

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

/**
 * "GPT Image 2.6 Sunburst", "OpenAI: GPT-Image 2.6 Sunburst" and "gpt image v2.6 sunburst" →
 * "gpt image 2.6 sunburst". Brackets go (`FLUX.2 [pro]` = `FLUX.2 Pro`), a dot only stays
 * between digits.
 */
export function normModelName(name: string): string {
  return (
    (name.split(" · ")[0] ?? name)
      .replace(/^[^:]{1,40}:\s+/, "")
      // Text model ids: "anthropic/claude-opus-5.5".
      .replace(/^[\w.-]+\/(?=\S)/, "")
      .toLowerCase()
      .replace(/(?<!\d)\.|\.(?!\d)/g, " ")
      .replace(/[^a-z0-9.]+/g, " ")
      .trim()
      .split(" ")
      // "v4" = "4" = "4.0"
      .map((w) => /^v?(\d+(?:\.\d+)*)$/.exec(w)?.[1]?.replace(/(\.0)+$/, "") ?? w)
      .join(" ")
  );
}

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
