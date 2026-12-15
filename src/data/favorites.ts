import {
  markKey,
  modelMarks,
  setModelMarks,
  variantKey,
  type MarkKind,
} from "../components/model-marks";
import type { FavoriteKind } from "../core";
import { modelFavoriteSet, modelFavorites } from "../core";
import { inTauri } from "../shell/window-controls";
import notes from "./model-notes.json";

/** Bundled, versioned notes per model (`docs/model-notes.md`): description, maker, editorial pick. */
export interface ModelNote {
  kind: MarkKind;
  name: string;
  maker?: string;
  recommended?: boolean;
  text: string;
}

const NOTES = new Map((notes.notes as ModelNote[]).map((n) => [markKey(n.kind, n.name), n]));

export const noteFor = (kind: MarkKind, name: string) => NOTES.get(markKey(kind, name));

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
