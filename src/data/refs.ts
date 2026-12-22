/**
 * Reference images in the prompt. The Composer writes "Image 2" for the second reference slot whatever
 * the model; on submit the mention becomes the model's own token (`MediaSlot.token`, e.g. `@Image2`,
 * `<Picture 2>`) with the position the provider sees (empty slots do not count). A line in front of the
 * prompt names what each image is for, so nobody has to type the numbers.
 */
import type { CatalogModel } from "../catalog/types";
import type { Slot } from "./store";

export const REF_USES = ["person", "outfit", "pose", "object", "background", "style"] as const;
export type RefUse = (typeof REF_USES)[number];

/** Prompt words, not UI text: they go to the model. */
const USE_TEXT: Record<RefUse, string> = {
  person: "the person",
  outfit: "the outfit to wear",
  pose: "the pose",
  object: "the object to include",
  background: "the background",
  style: "the visual style",
};

const DEFAULT_TOKEN = "Image {index}";
/** Plain "Image 2" / "@image2"; a provider's bracketed syntax typed by hand stays as it is. */
const MENTION = /(^|[^\w@<[{])@?image[ _]?(\d{1,2})(?![\w\]>}])/gi;
const LINE = /^Reference images: ([^.]*)\.\s*/;
/** What a mention becomes when its image is gone and the numbers move up. */
export const LOST_MENTION = "Image ?";

export const mention = (n: number) => `Image ${n}`;

/**
 * Slot indexes that carry a number, in order: the image list field that holds references. Empty for
 * models with a single reference, where "the image" needs no number.
 */
export function numberedSlots(slots: Slot[]): number[] {
  const field = slots.find((s) => s.role === "reference")?.field;
  const list = slots.flatMap((s, i) => (s.field === field && s.role !== "mask" ? [i] : []));
  return field !== undefined && list.length > 1 ? list : [];
}

/** Slots that may trade places: same field, but a start or end frame keeps its slot. */
const groupKey = (s: Slot) => `${s.field}|${s.role === "first" || s.role === "last" ? s.role : ""}`;

/** Closes the gaps between filled slots, keeping the order. */
export function compactSlots(slots: Slot[], filled: (string | null)[]): (string | null)[] {
  const queues = new Map<string, string[]>();
  slots.forEach((s, i) => {
    const id = filled[i];
    if (id) queues.set(groupKey(s), [...(queues.get(groupKey(s)) ?? []), id]);
  });
  return slots.map((s) => queues.get(groupKey(s))?.shift() ?? null);
}

export const hasGaps = (slots: Slot[], filled: (string | null)[]) =>
  compactSlots(slots, filled).some((id, i) => id !== (filled[i] ?? null));

const replaceMentions = (prompt: string, to: (n: number) => string | null) =>
  prompt.replace(MENTION, (all, before: string, n: string) => {
    const next = to(Number(n));
    return next === null ? all : `${before}${next}`;
  });

const mentioned = (prompt: string) =>
  new Set([...prompt.matchAll(MENTION)].map((m) => Number(m[2])));

/** The prompt after `compactSlots`: every mention keeps pointing at its image. */
export function sortMentions(prompt: string, slots: Slot[], before: (string | null)[]): string {
  const at = numberedSlots(slots);
  const after = compactSlots(slots, before);
  // The n-th filled slot of a group stays the n-th, so positions (not ids) match up duplicates.
  const target = new Map<number, number>();
  const taken = new Set<number>();
  for (const i of at) {
    if (!before[i]) continue;
    const j = at.find((k) => after[k] === before[i] && !taken.has(k));
    if (j === undefined) continue;
    taken.add(j);
    target.set(at.indexOf(i) + 1, at.indexOf(j) + 1);
  }
  return replaceMentions(prompt, (n) => {
    if (n < 1 || n > at.length) return null;
    const to = target.get(n);
    return to === undefined ? LOST_MENTION : mention(to);
  });
}

/** Mentions of empty slots (and images lost in a sort), for the warning under the prompt. */
export function lostMentions(prompt: string, slots: Slot[], filled: (string | null)[]): string[] {
  const at = numberedSlots(slots);
  if (!at.length) return [];
  const empty = [...mentioned(prompt)]
    .filter((n) => n >= 1 && n <= at.length && !filled[at[n - 1] ?? -1])
    .sort((a, b) => a - b)
    .map(mention);
  return prompt.includes(LOST_MENTION) ? [...empty, LOST_MENTION] : empty;
}

export interface RefPrompt {
  slots: Slot[];
  filled: (string | null)[];
  /** What an image is for, by asset id. */
  uses: Record<string, RefUse | undefined>;
  /** Put the "Reference images" line in front. */
  auto: boolean;
  token?: string;
}

/** The line in front of the prompt, or "" when the prompt already says it all. */
export function refLine(prompt: string, r: RefPrompt): string {
  const at = numberedSlots(r.slots);
  const said = mentioned(prompt);
  const items = at.flatMap((i, k) => {
    const id = r.filled[i];
    return id ? [{ n: k + 1, use: r.uses[id] }] : [];
  });
  // One image without a purpose needs no introduction.
  if (!r.auto || !prompt.trim() || (items.length < 2 && !items.some((x) => x.use))) return "";
  const parts = items
    .filter((x) => x.use || !said.has(x.n))
    .map((x) => (x.use ? `${mention(x.n)} = ${USE_TEXT[x.use]}` : mention(x.n)));
  return parts.length ? `Reference images: ${parts.join(", ")}.` : "";
}

/** The prompt as the provider gets it: line in front, mentions as the model's tokens. */
export function withReferences(prompt: string, r: RefPrompt): string {
  const at = numberedSlots(r.slots);
  if (!at.length) return prompt;
  const token = r.token ?? DEFAULT_TOKEN;
  const rank = (n: number) => at.slice(0, n).filter((i) => r.filled[i]).length;
  const text = [refLine(prompt, r), prompt].filter(Boolean).join(" ");
  return replaceMentions(text, (n) =>
    r.filled[at[n - 1] ?? -1] ? token.replace("{index}", String(rank(n))) : null,
  );
}

/** A sent prompt without the line Ecru put in front (library, search, Recreate). */
export const withoutRefLine = (prompt: string) => prompt.replace(LINE, "");

/** Undoes `withReferences` for Recreate: plain mentions and the purpose per image position. */
export function readReferences(
  sent: string,
  token = DEFAULT_TOKEN,
): { prompt: string; uses: (RefUse | undefined)[] } {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace("\\{index\\}", "(\\d{1,2})");
  const plain = (s: string) =>
    s.replace(new RegExp(`${escaped}(?!\\d)`, "g"), (_, n: string) => mention(Number(n)));
  const uses: (RefUse | undefined)[] = [];
  for (const part of plain(LINE.exec(sent)?.[1] ?? "").split(", ")) {
    const m = /^Image (\d+) = (.+)$/.exec(part);
    if (m) uses[Number(m[1]) - 1] = REF_USES.find((u) => USE_TEXT[u] === m[2]);
  }
  return { prompt: plain(withoutRefLine(sent)), uses };
}

/** How the model wants the numbered images addressed. */
export const tokenOf = (m: CatalogModel | undefined, slots: Slot[]) =>
  m?.media.images?.find((s) => s.field === slots[numberedSlots(slots)[0] ?? -1]?.field)?.token;

const AUTO = "ecru.composer.autoRefs";
export const autoRefsOn = () => globalThis.localStorage?.getItem(AUTO) !== "0";
export const setAutoRefs = (on: boolean) => globalThis.localStorage?.setItem(AUTO, on ? "1" : "0");
