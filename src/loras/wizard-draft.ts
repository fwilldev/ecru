import { useSyncExternalStore } from "react";
import {
  loraDraftDelete,
  loraDraftSave,
  loraDraftsList,
  type CaptionStyle,
  type LoraDraftRow,
} from "../core";
import { IMPORT_GROUPS, type ImportGroup, type ImportItem } from "./dataset-import";
import { parseExtras, type Extra } from "./extras";
import { inTauri } from "../shell/window-controls";

/** A dataset image in a shot slot: the character's own view, a generated one or the user's own. */
export interface DraftItem {
  assetId: string;
  generated: boolean;
  /** Added by the user from the library or this computer; captioned like a made image. */
  own?: boolean;
  /** Set by the prompt AI or by hand; empty: the slot's own caption in the current style. */
  caption: string;
}

/**
 * The LoRA wizard's work in progress for one character, kept across closing the wizard and app
 * restarts. The training choice (step 3) is not kept: it rests on live prices and GPU offers.
 */
export interface LoraDraft {
  /** 1–3; a draft saved on the review step reopens on step 3. */
  step: 1 | 2 | 3;
  seen: 1 | 2 | 3;
  baseId: string | null;
  /** `offerKey` of the dataset model. */
  model: string | null;
  count: number;
  /** slot id → image; `null`: left out. */
  items: Record<string, DraftItem | null>;
  trigger: string;
  style: CaptionStyle | null;
  /** The user's references; `null`: the character's face and body views. */
  refs: string[] | null;
  /** "NSFW enabled": the 4 nude extras on top of `count`. */
  nsfw: boolean;
  /** Step 2's source: the generated shot list or an imported ZIP. */
  source: "generate" | "import";
  /** The imported dataset, in ZIP order. */
  imported: ImportItem[];
  /** The vision model that classifies and captions the import. */
  vision: { providerId: string; model: string } | null;
  /** Use the ZIP's `.txt` captions (the model then only classifies). */
  zipCaptions: boolean;
  /** Images added per group on top of the shot list or the import. */
  extras: Extra[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const step = (v: unknown): 1 | 2 | 3 => (v === 2 || v === 3 ? v : v === 4 ? 3 : 1);
const strOrNull = (v: unknown) => (typeof v === "string" && v ? v : null);

/** Reads a stored draft defensively; null when it is not one. */
export function parseLoraDraft(raw: string | null | undefined): LoraDraft | null {
  let v: unknown;
  try {
    v = JSON.parse(raw ?? "");
  } catch {
    return null;
  }
  if (!isObj(v) || typeof v.trigger !== "string") return null;
  const items: Record<string, DraftItem | null> = {};
  if (isObj(v.items))
    for (const [id, it] of Object.entries(v.items)) {
      if (it === null) items[id] = null;
      else if (isObj(it) && typeof it.assetId === "string")
        items[id] = {
          assetId: it.assetId,
          generated: it.generated === true,
          ...(it.own === true ? { own: true } : {}),
          caption: typeof it.caption === "string" ? it.caption : "",
        };
    }
  const imported: ImportItem[] = Array.isArray(v.imported)
    ? v.imported.flatMap((it): ImportItem[] =>
        isObj(it) && typeof it.assetId === "string"
          ? [
              {
                assetId: it.assetId,
                name: typeof it.name === "string" ? it.name : "",
                group: IMPORT_GROUPS.includes(it.group as ImportGroup)
                  ? (it.group as ImportGroup)
                  : "other",
                caption: typeof it.caption === "string" ? it.caption : "",
                zipCaption: typeof it.zipCaption === "string" ? it.zipCaption : null,
                ...(it.nude === true ? { nude: true } : {}),
                analyzed: it.analyzed === true,
              },
            ]
          : [],
      )
    : [];
  const vision =
    isObj(v.vision) && typeof v.vision.providerId === "string" && typeof v.vision.model === "string"
      ? { providerId: v.vision.providerId, model: v.vision.model }
      : null;
  return {
    step: step(v.step),
    seen: step(v.seen),
    baseId: strOrNull(v.baseId),
    model: strOrNull(v.model),
    count: typeof v.count === "number" && v.count > 0 ? v.count : 0,
    items,
    trigger: v.trigger,
    style: v.style === "natural" || v.style === "tags" ? v.style : null,
    refs: Array.isArray(v.refs) ? v.refs.filter((x): x is string => typeof x === "string") : null,
    nsfw: v.nsfw === true,
    source: v.source === "import" ? "import" : "generate",
    imported,
    vision,
    zipCaptions: v.zipCaptions !== false,
    extras: parseExtras(v.extras),
  };
}

/** A stored draft with its character and when it was last changed. */
export interface SavedLoraDraft {
  characterId: string;
  draft: LoraDraft;
  updatedAt: number;
}

/** Where drafts lived before they moved into the app database; still the browser preview's store. */
const OLD_KEY = "ecru.loraDraft.";
const ls = () => globalThis.localStorage as Storage | undefined;

function fromRows(rows: LoraDraftRow[]): SavedLoraDraft[] {
  return rows.flatMap((r) => {
    const draft = parseLoraDraft(r.data);
    return draft ? [{ characterId: r.characterId, draft, updatedAt: r.updatedAt }] : [];
  });
}

/** Drafts in localStorage: the browser preview's store and what older versions left behind. */
function localRows(): LoraDraftRow[] {
  const store = ls();
  if (!store) return [];
  const out: LoraDraftRow[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (!k?.startsWith(OLD_KEY)) continue;
    const data = store.getItem(k);
    const at = Number(store.getItem(`${k}.at`)) || 0;
    if (data) out.push({ characterId: k.slice(OLD_KEY.length), data, updatedAt: at });
  }
  return out.filter((r) => !r.characterId.endsWith(".at"));
}

let drafts: SavedLoraDraft[] = [];
let loaded: Promise<void> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const put = (list: SavedLoraDraft[]) => {
  drafts = [...list].sort((a, b) => b.updatedAt - a.updatedAt);
  emit();
};

/**
 * Loads the drafts once (again with `force`). In the app, drafts older versions kept in
 * localStorage move into the database first, unless the database already has one for that character.
 */
export function loadLoraDrafts(force = false): Promise<void> {
  if (loaded && !force) return loaded;
  loaded = (async () => {
    if (!inTauri) {
      put(fromRows(localRows()));
      return;
    }
    const old = localRows();
    if (old.length) {
      const have = new Set((await loraDraftsList()).map((r) => r.characterId));
      for (const r of old) {
        // A character deleted since then makes the save fail; its draft is dropped with the key.
        if (!have.has(r.characterId)) await loraDraftSave(r.characterId, r.data).catch(() => {});
        ls()?.removeItem(OLD_KEY + r.characterId);
        ls()?.removeItem(`${OLD_KEY + r.characterId}.at`);
      }
    }
    put(fromRows(await loraDraftsList()));
  })().catch(() => {
    loaded = null;
  });
  return loaded;
}

/** All drafts, newest first; loads them on first use. */
export function useLoraDrafts(): SavedLoraDraft[] {
  void loadLoraDrafts();
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => drafts,
  );
}

export const loraDraftOf = (characterId: string) =>
  drafts.find((d) => d.characterId === characterId)?.draft ?? null;

const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Keeps a draft: the list updates at once, the store write follows after a short pause. */
export function saveLoraDraft(characterId: string, draft: LoraDraft) {
  const updatedAt = Date.now();
  put([...drafts.filter((d) => d.characterId !== characterId), { characterId, draft, updatedAt }]);
  clearTimeout(timers.get(characterId));
  timers.set(
    characterId,
    setTimeout(() => {
      timers.delete(characterId);
      const data = JSON.stringify(draft);
      if (inTauri) void loraDraftSave(characterId, data).catch(() => {});
      else {
        ls()?.setItem(OLD_KEY + characterId, data);
        ls()?.setItem(`${OLD_KEY + characterId}.at`, String(updatedAt));
      }
    }, 400),
  );
}

export function dropLoraDraft(characterId: string) {
  clearTimeout(timers.get(characterId));
  timers.delete(characterId);
  put(drafts.filter((d) => d.characterId !== characterId));
  if (inTauri) void loraDraftDelete(characterId).catch(() => {});
  else {
    ls()?.removeItem(OLD_KEY + characterId);
    ls()?.removeItem(`${OLD_KEY + characterId}.at`);
  }
}
