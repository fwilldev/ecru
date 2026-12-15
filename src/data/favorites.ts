import { markKey, modelMarks, setModelMarks, type MarkKind } from "../components/model-marks";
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
    : (JSON.parse(localStorage.getItem(LOCAL) ?? "[]") as { kind: MarkKind; key: string }[]);
  setModelMarks({ favorites: new Set(list.map((f) => `${f.kind}:${f.key}`)) });
}

export const isFavorite = (kind: MarkKind, name: string) =>
  modelMarks().favorites.has(markKey(kind, name));

/** Stars or unstars a model everywhere (every provider's offer, every picker). */
export async function setFavorite(kind: MarkKind, name: string, on: boolean) {
  const full = markKey(kind, name);
  const key = full.slice(kind.length + 1);
  const next = new Set(modelMarks().favorites);
  if (on) next.add(full);
  else next.delete(full);
  setModelMarks({ favorites: next });
  if (inTauri) return modelFavoriteSet(kind, key, on);
  localStorage.setItem(
    LOCAL,
    JSON.stringify(
      [...next].map((k) => ({ kind: k.split(":")[0], key: k.slice(k.indexOf(":") + 1) })),
    ),
  );
}
