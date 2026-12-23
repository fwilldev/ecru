import {
  markKey,
  modelMarks,
  setFavoriteToggle,
  setModelMarks,
  variantKey,
  type MarkKind,
} from "../components/model-marks";
import { baseModel } from "../components/text-variants";
import { useSyncExternalStore } from "react";
import type { FavoriteKind, ModelNotesState } from "../core";
import { modelFavoriteSet, modelFavorites, modelNotesGet, onModelNotes } from "../core";
import { inTauri } from "../shell/window-controls";
import bundled from "./model-notes.json";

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

/** A level for a whole model family by name prefix ("claude" covers every Claude); notes win. */
interface FamilyLevel {
  kind: MarkKind;
  prefix: string;
  content: ContentFilter;
}

/** `model-notes.json`: bundled, or a newer signed copy from the `ecru-meta` repo (`model_notes.rs`). */
export interface ModelNotesFile {
  version: number;
  updated: string;
  families?: FamilyLevel[];
  notes: ModelNote[];
}

let NOTES = new Map<string, ModelNote>();
let FAMILIES: (FamilyLevel & { key: string })[] = [];
/** Media models in an Arena top 10 (`arenaTopKeys`); recommended next to the notes' picks. */
let ARENA = new Set<string>();

const publishRecommended = () =>
  setModelMarks({
    recommended: new Set([
      ...[...NOTES].filter(([, n]) => n.recommended).map(([key]) => key),
      ...ARENA,
    ]),
  });

/** Swaps the notes, families and picks at runtime; lists re-render via the `recommended` mark. */
export function applyModelNotes(file: ModelNotesFile) {
  NOTES = new Map(file.notes.map((n) => [markKey(n.kind, n.name), n]));
  FAMILIES = (file.families ?? []).map((f) => ({ ...f, key: markKey(f.kind, f.prefix) }));
  publishRecommended();
}

/** Takes the media models currently in an Arena top 10 (mark keys) as recommended too. */
export function setArenaPicks(keys: Iterable<string>) {
  ARENA = new Set(keys);
  publishRecommended();
}
applyModelNotes(bundled as ModelNotesFile);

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

/**
 * The star of a model list row. A text row that is a variant (snapshot, thinking, re-upload) stars
 * only itself, a plain one its base model; unstarring removes whichever of the two is set.
 */
export function setRowFavorite(kind: MarkKind, row: { value: string; name: string }, on: boolean) {
  if (kind !== "text") return setFavorite(kind, row.name, on);
  if (!on) return clearFavorites([markKey("text", row.value), variantKey(row.value)]);
  return baseModel(row.value).variant
    ? setVariantFavorite(row.value, true)
    : setFavorite("text", row.value, true);
}
setFavoriteToggle(setRowFavorite);

/** Removes those of the given full keys (`markKey`, `variantKey`) that are starred. */
export async function clearFavorites(keys: string[]) {
  for (const k of new Set(keys)) if (modelMarks().favorites.has(k)) await setMark(k, false);
}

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

let notesState: ModelNotesState | null = null;
const notesListeners = new Set<() => void>();

/** Takes a state from the core: its notes replace the current ones. */
export function setModelNotesState(s: ModelNotesState) {
  notesState = s;
  applyModelNotes(s.notes);
  notesListeners.forEach((l) => l());
}

export const useModelNotesState = () =>
  useSyncExternalStore(
    (l) => {
      notesListeners.add(l);
      return () => notesListeners.delete(l);
    },
    () => notesState,
  );

/** Loads the notes in use (starts the core's checks) and follows updates; returns the unsubscribe. */
export function loadModelNotes() {
  void modelNotesGet().then(setModelNotesState, () => undefined);
  if (!inTauri) return () => undefined;
  const off = onModelNotes(setModelNotesState);
  return () => void off.then((u) => u());
}
