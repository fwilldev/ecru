import type { CaptionStyle } from "../core";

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
}

const KEY = "ecru.loraDraft.";
const ls = () => globalThis.localStorage as Storage | undefined;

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
  };
}

export const loadLoraDraft = (characterId: string) =>
  parseLoraDraft(ls()?.getItem(KEY + characterId));

export const saveLoraDraft = (characterId: string, d: LoraDraft) =>
  ls()?.setItem(KEY + characterId, JSON.stringify(d));

export const dropLoraDraft = (characterId: string) => ls()?.removeItem(KEY + characterId);
