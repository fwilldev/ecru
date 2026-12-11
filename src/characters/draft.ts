import { useSyncExternalStore } from "react";
import type { Asset } from "../data/assets";
import { OPTIONAL_VIEWS, type View } from "./characters";
import { FIELDS, emptyFields, type Fields } from "./fields";
import { cleanTraits, type TraitSelection } from "./traits";

export const STEPS = ["describe", "face", "body", "outfit", "save"] as const;
export type StepId = (typeof STEPS)[number];

export interface OutfitDraft {
  key: string;
  name: string;
  prompt: string;
  /** Side and back shots too, not only the front. */
  sides: boolean;
}

/** A generation in flight for one slot; `jobs` lets a restart find its results in the library. */
export interface Pending {
  since: number;
  n: number;
  jobs: string[];
}

/** Character Studio work in progress. Image slots: base views by name, outfits as `o:<key>:<side>`. */
export interface Draft {
  step: StepId;
  fields: Fields;
  /** Influencer builder tiles; their text lives in `fields`. */
  traits: TraitSelection;
  /** Library asset id of an uploaded photo the face is made from (same person). */
  photo?: string;
  outfits: OutfitDraft[];
  activeOutfit: string;
  /** `offerKey` of the chosen models. */
  faceModel?: string;
  editModel?: string;
  count: number;
  underwear: boolean;
  /** Cheapest price tier ("fast preview"), not "save as draft". */
  draft: boolean;
  extras: View[];
  candidates: Record<string, string[]>;
  chosen: Record<string, string>;
  pending: Record<string, Pending>;
  name: string;
  /** The user changed something since the draft was opened fresh. */
  dirty: boolean;
}

const COUNT_KEY = "ecru.characters.count";
const DRAFT_KEY = "ecru.characterDraft.";
const ls = () => globalThis.localStorage as Storage | undefined;

/** Last variant count the user picked; 1 until they pick one. */
export function lastCount(): number {
  const n = Number(ls()?.getItem(COUNT_KEY));
  return n >= 1 && n <= 4 ? n : 1;
}
export const rememberCount = (n: number) => ls()?.setItem(COUNT_KEY, String(n));

export function freshDraft(init: Partial<Draft> = {}): Draft {
  return {
    step: "describe",
    fields: emptyFields(),
    traits: {},
    outfits: [],
    activeOutfit: "",
    count: lastCount(),
    underwear: false,
    draft: true,
    extras: [],
    candidates: {},
    chosen: {},
    pending: {},
    name: "",
    dirty: false,
    ...init,
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const strMap = (v: unknown) =>
  isObj(v)
    ? Object.fromEntries(
        Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string"),
      )
    : {};

/** Reads a stored draft defensively; null when it is not one. Generations without job ids are dropped (nothing to wait for after a restart). */
export function parseDraft(raw: string | null | undefined): Draft | null {
  let v: unknown;
  try {
    v = JSON.parse(raw ?? "");
  } catch {
    return null;
  }
  if (!isObj(v) || !isObj(v.fields)) return null;
  const base = freshDraft();
  const fields = { ...base.fields };
  for (const k of FIELDS) if (typeof v.fields[k] === "string") fields[k] = v.fields[k];
  const outfits = Array.isArray(v.outfits)
    ? v.outfits.filter(isObj).map((o) => ({
        key: String(o.key ?? ""),
        name: String(o.name ?? ""),
        prompt: String(o.prompt ?? ""),
        sides: o.sides === true,
      }))
    : [];
  const candidates = isObj(v.candidates)
    ? Object.fromEntries(
        Object.entries(v.candidates)
          .filter((e): e is [string, unknown[]] => Array.isArray(e[1]))
          .map(([k, l]) => [k, l.filter((x): x is string => typeof x === "string")]),
      )
    : {};
  const pending = isObj(v.pending)
    ? Object.fromEntries(
        Object.entries(v.pending).flatMap(([k, p]) => {
          if (!isObj(p) || !Array.isArray(p.jobs)) return [];
          const jobs = p.jobs.filter((x): x is string => typeof x === "string");
          return jobs.length
            ? [[k, { since: Number(p.since) || Date.now(), n: Number(p.n) || 1, jobs }]]
            : [];
        }),
      )
    : {};
  const step = (STEPS as readonly unknown[]).includes(v.step) ? (v.step as StepId) : base.step;
  const count = Number(v.count);
  return {
    step,
    fields,
    traits: cleanTraits(v.traits),
    photo: typeof v.photo === "string" ? v.photo : undefined,
    outfits,
    activeOutfit: typeof v.activeOutfit === "string" ? v.activeOutfit : "",
    faceModel: typeof v.faceModel === "string" ? v.faceModel : undefined,
    editModel: typeof v.editModel === "string" ? v.editModel : undefined,
    count: count >= 1 && count <= 4 ? count : base.count,
    underwear: v.underwear === true,
    draft: v.draft !== false,
    extras: Array.isArray(v.extras)
      ? OPTIONAL_VIEWS.filter((x) => (v.extras as unknown[]).includes(x))
      : [],
    candidates,
    chosen: strMap(v.chosen),
    pending,
    name: typeof v.name === "string" ? v.name : "",
    dirty: v.dirty === true,
  };
}

/** The face is always picked by hand; for other slots a lone result is the obvious pick. */
export function landResults(d: Draft, slot: string, ids: string[]): Draft {
  const old = d.candidates[slot] ?? [];
  const added = ids.filter((id) => !old.includes(id));
  const pending = Object.fromEntries(Object.entries(d.pending).filter(([k]) => k !== slot));
  const first = ids[0];
  const chosen =
    first && slot !== "face" && !d.chosen[slot] ? { ...d.chosen, [slot]: first } : d.chosen;
  return { ...d, pending, chosen, candidates: { ...d.candidates, [slot]: [...added, ...old] } };
}

type LibAsset = Pick<Asset, "id" | "jobId" | "kind" | "status">;

/**
 * Generations that outlived the session that started them (app restart): once every job of a slot
 * has finished in the library, its images land as candidates. With the library loaded, a job it
 * does not know (failed, cancelled, other project) counts as finished. `skip`: slots this session
 * still awaits itself.
 */
export function resumePending(
  d: Draft,
  assets: LibAsset[],
  libraryReady: boolean,
  skip: (slot: string) => boolean = () => false,
): Draft {
  let next = d;
  for (const [slot, p] of Object.entries(d.pending)) {
    if (!p.jobs.length || skip(slot)) continue;
    const settled = p.jobs.every((job) => {
      const mine = assets.filter((a) => a.jobId === job || a.id === job);
      return mine.length ? mine.every((a) => a.status !== "running") : libraryReady;
    });
    if (!settled) continue;
    const ids = assets
      .filter((a) => p.jobs.includes(a.jobId) && a.kind === "image" && a.status === "done")
      .map((a) => a.id);
    next = landResults(next, slot, ids);
  }
  return next;
}

/* Store: one draft per character id ("new" for a new one), persisted in localStorage. */

// ponytail: localStorage like the other UI state (ids and text only); app.db if drafts grow.
const drafts = new Map<string, Draft | null>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Keys of new-character drafts; newest sort last. Saved characters use their id as key. */
const NEW_PREFIX = "new:";
export const newDraftKey = () =>
  `${NEW_PREFIX}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
export const isNewKey = (key: string) => key.startsWith(NEW_PREFIX);
let version = 0;

export function getDraft(key: string): Draft | null {
  if (!drafts.has(key)) drafts.set(key, parseDraft(ls()?.getItem(DRAFT_KEY + key)));
  return drafts.get(key) ?? null;
}

export function putDraft(key: string, d: Draft | null) {
  drafts.set(key, d);
  try {
    if (d) ls()?.setItem(DRAFT_KEY + key, JSON.stringify(d));
    else ls()?.removeItem(DRAFT_KEY + key);
  } catch {
    // Storage full or unavailable: the draft still lives in memory for this session.
  }
  version++;
  listeners.forEach((l) => l());
}

/** Applies `fn` to the stored draft (no-op without one or without a change). */
export function updateDraft(key: string, fn: (d: Draft) => Draft) {
  const d = getDraft(key);
  const next = d && fn(d);
  if (next && next !== d) putDraft(key, next);
}

export const useDraft = (key: string) => useSyncExternalStore(subscribe, () => getDraft(key));

const LEGACY_KEY = "new";

/** Moves the single draft of older versions to its own keyed draft. */
export function migrateLegacyDraft() {
  const old = getDraft(LEGACY_KEY);
  if (!old) return;
  putDraft(newDraftKey(), old);
  putDraft(LEGACY_KEY, null);
}

/** Drafts worth showing: something changed or generated. New-character drafts first (newest first), then drafts of saved characters. */
export function listDrafts(): { key: string; draft: Draft }[] {
  const keys = new Set([...drafts.keys()]);
  const store = ls();
  for (let i = 0; store && i < store.length; i++) {
    const k = store.key(i);
    if (k?.startsWith(DRAFT_KEY)) keys.add(k.slice(DRAFT_KEY.length));
  }
  return [...keys]
    .sort()
    .reverse()
    .flatMap((key) => {
      const draft = getDraft(key);
      const worth = draft && (draft.dirty || Object.values(draft.candidates).some((l) => l.length));
      return worth ? [{ key, draft }] : [];
    })
    .sort((a, b) => Number(isNewKey(b.key)) - Number(isNewKey(a.key)));
}

let listed: { version: number; list: ReturnType<typeof listDrafts> } | null = null;
const listedSnapshot = () => {
  if (listed?.version !== version) listed = { version, list: listDrafts() };
  return listed.list;
};
export const useDrafts = () => useSyncExternalStore(subscribe, listedSnapshot);
