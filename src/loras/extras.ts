import type { CaptionStyle } from "../core";
import { ADULT_PROMPT } from "../characters/characters";
import { FRAMING } from "../characters/shots";
import { withTrigger } from "../characters/dataset";
import { IMPORT_GROUPS, type ImportGroup } from "./dataset-import";

/**
 * An image the user adds to a dataset group on top of the shot list or the import ("+ Add"): from
 * the library, this computer or made from their own prompt.
 */
export interface Extra {
  /** `extra:<uuid>`. */
  id: string;
  group: ImportGroup;
  /** Missing while a prompt extra is being made, or when making it failed. */
  assetId?: string;
  /** The user's description; empty: the group's framing caption. */
  caption: string;
  source: "library" | "file" | "prompt";
  /** The user's "what changes" text of a prompt extra. */
  prompt?: string;
  own?: boolean;
  generated?: boolean;
}

export const newExtra = (group: ImportGroup, fields: Omit<Extra, "id" | "group">): Extra => ({
  id: `extra:${crypto.randomUUID()}`,
  group,
  ...fields,
});

const SOURCES: Extra["source"][] = ["library", "file", "prompt"];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** Reads the draft's `extras` defensively; anything else (old drafts) gives `[]`. */
export function parseExtras(v: unknown): Extra[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((e): Extra[] =>
    isObj(e) &&
    typeof e.id === "string" &&
    e.id.startsWith("extra:") &&
    IMPORT_GROUPS.includes(e.group as ImportGroup) &&
    SOURCES.includes(e.source as Extra["source"])
      ? [
          {
            id: e.id,
            group: e.group as ImportGroup,
            ...(typeof e.assetId === "string" ? { assetId: e.assetId } : {}),
            caption: typeof e.caption === "string" ? e.caption : "",
            source: e.source as Extra["source"],
            ...(typeof e.prompt === "string" ? { prompt: e.prompt } : {}),
            ...(e.own === true ? { own: true } : {}),
            ...(e.generated === true ? { generated: true } : {}),
          },
        ]
      : [],
  );
}

const sentence = (s: string) => (s ? `${s.charAt(0).toUpperCase()}${s.slice(1)}.` : "");
const clean = (s: string) => s.replace(/\s+/g, " ").trim().replace(/\.$/, "");

/**
 * Edit prompt of a prompt extra, built like `shotPrompt`: identity from the references, the group's
 * framing, the user's text; fully clothed unless NSFW is on (then the text decides); always adult.
 */
export function extraPrompt(group: ImportGroup, text: string, who: string, nsfw: boolean): string {
  const person = clean(who);
  const scene = [group === "other" ? "" : FRAMING[group].prompt, clean(text)].filter(Boolean);
  return [
    `Photo of the same person as in the reference images (identical face, hair, skin tone and build)${person ? `: ${person}` : ""}.`,
    scene.length ? `${scene.join(", ")}.` : "",
    nsfw
      ? "Photorealistic, sharp focus, natural colors."
      : "Fully clothed, photorealistic, sharp focus, natural colors.",
    ADULT_PROMPT,
  ]
    .filter(Boolean)
    .join(" ");
}

/** The group's framing caption in the base's style (`other`: none). */
export const framingCaption = (group: ImportGroup, style: CaptionStyle): string =>
  group === "other"
    ? ""
    : style === "tags"
      ? FRAMING[group].tags
      : sentence(FRAMING[group].natural);

/**
 * Default caption of a prompt extra: the framing caption plus the user's text in the base's style
 * (tags: the text split at commas; natural: one sentence). No trigger word.
 */
export function extraCaption(group: ImportGroup, text: string, style: CaptionStyle): string {
  const head = group === "other" ? null : FRAMING[group];
  if (style === "tags") {
    const tags = clean(text)
      .split(",")
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean);
    return [...(head ? [head.tags] : []), ...tags].join(", ");
  }
  return sentence([head?.natural ?? "", clean(text)].filter(Boolean).join(", "));
}

/** The caption that goes into the dataset (without trigger word). */
export const extraCaptionOf = (e: Extra, style: CaptionStyle) =>
  e.caption.trim() || framingCaption(e.group, style);

/** Extras that are images already (a prompt extra still being made is not). */
export const readyExtras = (extras: Extra[]) =>
  extras.filter((e): e is Extra & { assetId: string } => !!e.assetId);

/** Images without their own description (they fall back to the framing caption): a review warning. */
export const undescribed = (extras: Extra[]) =>
  readyExtras(extras).filter((e) => !e.caption.trim()).length;

/** "50", "50 + 4", "50 + 3" or "50 + 4 + 3": base images, NSFW extras, added images. */
export const countLabel = (base: number, nsfw: number, extras: number) =>
  [base, nsfw, extras].filter((n, i) => i === 0 || n > 0).join(" + ");

/** The extras' part of the export ZIP and training dataset. */
export const extrasDataset = (extras: Extra[], style: CaptionStyle, trigger: string) =>
  readyExtras(extras).map((e) => ({
    assetId: e.assetId,
    caption: withTrigger(extraCaptionOf(e, style), trigger),
  }));
