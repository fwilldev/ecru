import { parseAutoTags } from "./prompts";
import { runAi } from "./state";

const KEY = "ecru.composer.autoTag";
/** How many of the library's most used tags go along as vocabulary. */
export const VOCABULARY_MAX = 200;

export const autoTagOn = () => globalThis.localStorage?.getItem(KEY) === "1";
export const setAutoTag = (on: boolean) => globalThis.localStorage?.setItem(KEY, on ? "1" : "0");

/** The most used tags first, at most `VOCABULARY_MAX`. */
export function vocabularyOf(tags: string[]): string[] {
  const n = new Map<string, number>();
  for (const t of tags) n.set(t, (n.get(t) ?? 0) + 1);
  return [...n]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, VOCABULARY_MAX)
    .map(([t]) => t);
}

/** Runs the Auto-tag task; `skip`: tags set anyway (the character's). Rejects with the error text. */
export function autoTags(prompt: string, vocabulary: string[], skip: string[]) {
  let cancel: () => void = () => undefined;
  const done = new Promise<string[]>((resolve, reject) => {
    cancel = runAi(
      "tags",
      { prompt, modality: "image", vocabulary },
      {
        onText: () => undefined,
        onDone: (text) => {
          const tags = parseAutoTags(text, skip);
          if (tags.length) resolve(tags);
          else reject(new Error("empty"));
        },
        onError: (m) => reject(new Error(m)),
      },
    );
  });
  return { done, cancel: () => cancel() };
}
