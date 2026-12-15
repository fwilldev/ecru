import { llmCancel, llmChat, type CaptionStyle, type LlmMessage } from "../core";
import { MAX_PORTRAITS, type ShotGroup } from "../characters/dataset";

/** Where an imported image sits in the dataset grid; `other` when the model could not place it. */
export type ImportGroup = ShotGroup | "other";
export const IMPORT_GROUPS: ImportGroup[] = ["face", "upper", "full", "other"];

/** One image of an imported dataset ZIP, as kept in the LoRA draft. */
export interface ImportItem {
  assetId: string;
  /** File name inside the ZIP. */
  name: string;
  group: ImportGroup;
  /** The vision model's caption, or the user's edit. */
  caption: string;
  /** The ZIP's same-name `.txt`, without an old trigger word in front. */
  zipCaption: string | null;
  nude?: boolean;
  /** The vision model has classified it. */
  analyzed: boolean;
}

export interface VisionAnswer {
  group: ImportGroup;
  nude: boolean;
  caption: string;
}

const FRAMINGS: Record<string, ImportGroup> = {
  portrait: "face",
  upper: "upper",
  full: "full",
  other: "other",
};

/**
 * Reads the vision model's strict JSON `{ framing, nude, caption }` defensively (code fences and
 * text around it are fine). `null` when it is not that shape; an empty caption only passes when
 * the caption is not wanted (`classifyOnly`).
 */
export function parseVisionAnswer(text: string, classifyOnly = false): VisionAnswer | null {
  const from = text.indexOf("{");
  const to = text.lastIndexOf("}");
  if (from < 0 || to < from) return null;
  let v: unknown;
  try {
    // Raw line breaks inside strings are invalid JSON but common in model answers.
    v = JSON.parse(text.slice(from, to + 1).replace(/[\r\n]+/g, " "));
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  const group = typeof o.framing === "string" ? FRAMINGS[o.framing.trim().toLowerCase()] : null;
  if (!group || typeof o.nude !== "boolean") return null;
  const caption = typeof o.caption === "string" ? o.caption.replace(/\s+/g, " ").trim() : "";
  if (!caption && !classifyOnly) return null;
  return { group, nude: o.nude, caption };
}

/** The import's system prompt: same caption rules as `shotCaption` and the prompt-AI captioner. */
export function visionPrompt(style: CaptionStyle, classifyOnly: boolean): string {
  const caption = classifyOnly
    ? 'Set "caption" to "".'
    : style === "tags"
      ? 'In "caption", write 8 to 20 lowercase booru-style tags separated by ", " (no sentences).'
      : 'In "caption", write one or two plain natural English sentences, 15 to 40 words; call the character "the person".';
  return [
    "You classify and caption one image of a character LoRA training dataset.",
    'Answer with JSON only, exactly this shape: {"framing": "portrait" | "upper" | "full" | "other", "nude": true | false, "caption": "..."}.',
    'framing: "portrait" = head and shoulders close-up, "upper" = waist up, "full" = whole body in frame, "other" = anything else.',
    "nude: true when the person wears no clothes.",
    caption,
    "Describe only what changes between images: framing, camera angle, pose, expression, clothing, place and lighting.",
    "Never describe the character's fixed identity: no face, hair, eyes, skin, body shape or age.",
    "No trigger word, no quality tags, no artists, brands or real people.",
  ].join("\n");
}

export function visionMessages(
  assetId: string,
  style: CaptionStyle,
  classifyOnly: boolean,
): LlmMessage[] {
  return [
    { role: "system", content: visionPrompt(style, classifyOnly) },
    {
      role: "user",
      content: [
        { type: "text", text: "Classify and caption this dataset image." },
        { type: "image", assetId },
      ],
    },
  ];
}

/**
 * Captions exported by Ecru start with the old trigger word (`maralind_ecru, …`). When every caption
 * starts with the same one-word token containing `_`, it is dropped: the wizard's trigger goes in front.
 */
export function stripOldTrigger(captions: (string | null)[]): (string | null)[] {
  const heads = captions.filter((c): c is string => !!c).map((c) => c.trim().split(",")[0] ?? "");
  const head = heads[0]?.trim();
  if (!head || !/^[\p{L}\p{N}-]*_[\p{L}\p{N}_-]*$/u.test(head)) return captions;
  if (heads.some((h) => h.trim() !== head)) return captions;
  return captions.map((c) =>
    c
      ? c
          .trim()
          .slice(head.length)
          .replace(/^\s*,\s*/, "")
      : c,
  );
}

/** The caption that goes into the dataset (without trigger word). */
export const importCaption = (it: ImportItem, useZip: boolean) =>
  (useZip && it.zipCaption) || it.caption;

/** Images per group, and the portrait recommendation (at most 12; a hint, never enforced). */
export function importSummary(items: ImportItem[]) {
  const count = Object.fromEntries(
    IMPORT_GROUPS.map((g) => [g, items.filter((i) => i.group === g).length]),
  ) as Record<ImportGroup, number>;
  return { count, tooManyPortraits: count.face > MAX_PORTRAITS };
}

/** Rough cost of one image: a 512 px image plus the prompt in, a short JSON answer out. */
export const perImageUsd = (price: [number, number] | null | undefined) =>
  price ? price[0] * 1200 + price[1] * 200 : null;

/** Runs `fn` over `list` with at most `n` at once; stops starting new ones once `signal` aborts. */
export async function pool<T>(
  list: T[],
  n: number,
  fn: (x: T) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < list.length && !signal?.aborted) await fn(list[next++] as T);
  };
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, worker));
}

/** The model answered, but not with the JSON shape; `message` is its (shortened) answer. */
export class InvalidAnswer extends Error {}

/** One vision call for one image; rejects with the provider's message (refusals as they come). */
export function analyzeImage(
  assetId: string,
  choice: { providerId: string; model: string },
  style: CaptionStyle,
  classifyOnly: boolean,
  signal?: AbortSignal,
): Promise<VisionAnswer> {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    let full = "";
    let done = false;
    const abort = () => {
      if (done) return;
      done = true;
      void llmCancel(id).catch(() => undefined);
      reject(new DOMException("cancelled", "AbortError"));
    };
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, { once: true });
    const finish = (f: () => void) => {
      if (done) return;
      done = true;
      signal?.removeEventListener("abort", abort);
      f();
    };
    llmChat(
      {
        id,
        providerId: choice.providerId,
        model: choice.model,
        task: "describe",
        messages: visionMessages(assetId, style, classifyOnly),
        maxTokens: 2000,
      },
      (e) => {
        if (e.type === "delta") full += e.text;
        else if (e.type === "error") finish(() => reject(new Error(e.message)));
        else if (e.type === "done")
          finish(() => {
            const a = parseVisionAnswer(full, classifyOnly);
            if (a) resolve(a);
            else reject(new InvalidAnswer(full.trim().slice(0, 300)));
          });
      },
    ).catch((err: unknown) =>
      finish(() => reject(err instanceof Error ? err : new Error(String(err)))),
    );
  });
}
