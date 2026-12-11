import type { Character, CharacterImage } from "../core";
import { addImages, characterOutfits, extraView, renameOutfitImages } from "./characters";
import {
  FIELDS,
  OUTFIT_SIDES,
  outfitName,
  outfitView,
  parseCharacter,
  serializeCharacter,
  type FieldKey,
  type OutfitSide,
} from "./fields";

export type CharacterOp =
  | "create"
  | "update"
  | "add_outfit"
  | "update_outfit"
  | "rename_outfit"
  | "remove_outfit"
  | "add_images";

/** A chat `character` step as the core validated it (src-tauri/src/character_step.rs). */
export interface CharacterStepArgs {
  character_op: CharacterOp;
  character: string;
  rename?: string;
  fields?: Partial<Record<FieldKey, string>>;
  phrase?: string;
  outfit?: string;
  outfit_prompt?: string;
  /** View (or outfit side) → asset id; in a proposed plan also `{{step:N}}`. */
  images?: Record<string, string>;
  extras?: string[];
}

export interface CharacterSaveReq {
  id: string | null;
  name: string;
  description: string;
  images: CharacterImage[];
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export const findCharacter = (list: Character[], name: string) =>
  list.find((c) => same(c.name, name));

/** The stored name of an outfit, matched like the core does (case-insensitive, Studio-normalised). */
export function findOutfit(ch: Character | undefined, name: string | undefined) {
  const n = outfitName(name ?? "");
  return ch ? characterOutfits(ch).find((o) => same(o.name, n)) : undefined;
}

/**
 * The character after the step, ready for `characterSave`: the Studio's description serialiser and
 * image helpers, so the Studio shows the result exactly as if made by hand. Images never get deleted:
 * a replaced view and a removed outfit's shots become extras.
 */
export function applyCharacterStep(
  ch: Character | undefined,
  a: CharacterStepArgs,
): CharacterSaveReq {
  const spec = parseCharacter(ch?.description ?? "");
  let images = ch?.images ?? [];
  let name = ch?.name ?? a.character.trim();
  const setFields = () => {
    for (const k of FIELDS) if (a.fields?.[k] !== undefined) spec.fields[k] = a.fields[k] ?? "";
    if (a.phrase !== undefined) spec.phrase = a.phrase;
  };
  const withViews = (entries: [string, string][]) => {
    images = addImages(
      images,
      entries.map(([, id]) => id),
      entries.map(([v]) => v),
    );
  };
  const outfit = findOutfit(ch, a.outfit)?.name;
  const sides = (target: string) =>
    withViews(
      OUTFIT_SIDES.flatMap((s): [string, string][] =>
        a.images?.[s] ? [[outfitView(target, s), a.images[s]]] : [],
      ),
    );
  const setPrompt = (target: string) => {
    if (a.outfit_prompt === undefined) return;
    const o = spec.outfits.find((x) => x.name === target);
    if (o) o.prompt = a.outfit_prompt;
    else spec.outfits.push({ name: target, prompt: a.outfit_prompt });
  };

  switch (a.character_op) {
    case "create":
    case "update":
      setFields();
      if (a.character_op === "update" && a.rename?.trim()) name = a.rename.trim();
      withViews(Object.entries(a.images ?? {}));
      break;
    case "add_outfit": {
      const target = outfitName(a.outfit ?? "");
      spec.outfits.push({ name: target, prompt: a.outfit_prompt ?? "" });
      sides(target);
      break;
    }
    case "update_outfit":
      if (outfit) {
        setPrompt(outfit);
        sides(outfit);
      }
      break;
    case "rename_outfit": {
      const to = outfitName(a.rename ?? "");
      if (outfit && to) {
        const o = spec.outfits.find((x) => x.name === outfit);
        if (o) o.name = to;
        else spec.outfits.push({ name: to, prompt: "" });
        images = renameOutfitImages(images, outfit, to);
      }
      break;
    }
    case "remove_outfit":
      if (outfit) {
        spec.outfits = spec.outfits.filter((o) => o.name !== outfit);
        images = renameOutfitImages(images, outfit, null);
      }
      break;
    case "add_images":
      withViews(Object.entries(a.images ?? {}));
      break;
  }
  if (a.character_op === "create" || a.character_op === "add_images")
    images = addImages(images, a.extras ?? []);
  return { id: ch?.id ?? null, name, description: serializeCharacter(spec), images };
}

export interface CharacterChange {
  /** `name`, `phrase`, a field key, or `outfit` (its prompt). */
  key: "name" | "phrase" | "outfit" | FieldKey;
  from: string;
  to: string;
}

/** What the step changes in text (name, fields, phrase, outfit prompt): old → new, for the plan card. */
export function characterChanges(
  ch: Character | undefined,
  a: CharacterStepArgs,
): CharacterChange[] {
  const before = parseCharacter(ch?.description ?? "");
  const next = applyCharacterStep(ch, a);
  const after = parseCharacter(next.description);
  const out: CharacterChange[] = [];
  if (ch && ch.name !== next.name) out.push({ key: "name", from: ch.name, to: next.name });
  for (const k of FIELDS)
    if (before.fields[k] !== after.fields[k])
      out.push({ key: k, from: before.fields[k], to: after.fields[k] });
  if ((before.phrase ?? "") !== (after.phrase ?? ""))
    out.push({ key: "phrase", from: before.phrase ?? "", to: after.phrase ?? "" });
  if (a.character_op === "update_outfit" && a.outfit_prompt !== undefined) {
    const from = findOutfit(ch, a.outfit)?.prompt ?? "";
    if (from !== a.outfit_prompt) out.push({ key: "outfit", from, to: a.outfit_prompt });
  }
  return out;
}

/** The step's images in display order: outfit sides front/side/back, then views, then extras. */
export function stepImages(a: CharacterStepArgs): { view: string; id: string }[] {
  const imgs = a.images ?? {};
  const order = [...OUTFIT_SIDES, "face", "body", "three_quarter", "profile"] as string[];
  const keys = Object.keys(imgs).sort((x, y) => order.indexOf(x) - order.indexOf(y));
  return [
    ...keys.flatMap((k) => (imgs[k] ? [{ view: k, id: imgs[k] }] : [])),
    ...(a.extras ?? []).map((id) => ({ view: extraView(id), id })),
  ];
}

export const isOutfitSide = (v: string): v is OutfitSide =>
  (OUTFIT_SIDES as readonly string[]).includes(v);
