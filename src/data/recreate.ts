import type { Values } from "../catalog/input";
import type { CatalogModel } from "../catalog/types";

const strip = (s: string) => s.trim().replace(/[.;,]+$/, "");

/**
 * Undoes `withCharacter`: cuts the appended phrase and "wearing …" off a sent prompt. Reports whether
 * the phrase was there and which outfit's clothing was (outfits without a prompt cannot be told apart).
 */
export function splitSent(
  sent: string,
  phrase: string,
  outfits: { name: string; prompt: string }[],
): { prompt: string; phraseOn: boolean; outfit?: string } {
  const p = strip(phrase);
  const tails = outfits.flatMap((o): { text: string; outfit?: string; phrase: boolean }[] => {
    const w = strip(o.prompt);
    if (!w) return [];
    return [
      ...(p ? [{ text: `${p}, wearing ${w}`, outfit: o.name, phrase: true }] : []),
      { text: `Wearing ${w}`, outfit: o.name, phrase: false },
    ];
  });
  if (p) tails.push({ text: phrase.trim(), phrase: true });
  const base = sent.trim();
  for (const tail of tails) {
    if (tail.text && base.toLowerCase().endsWith(tail.text.toLowerCase()))
      return {
        prompt: base.slice(0, base.length - tail.text.length).trimEnd(),
        phraseOn: tail.phrase,
        outfit: tail.outfit,
      };
  }
  return { prompt: base, phraseOn: false };
}

/** The saved offer of the asset's model, else the same model (id or name) from another provider. */
export function findModel(
  catalog: CatalogModel[],
  offers: CatalogModel[],
  a: { provider: string; model: string; modelName: string },
): { model?: CatalogModel; exact: boolean } {
  const exact = catalog.find((m) => m.provider === a.provider && m.model === a.model);
  if (exact) return { model: exact, exact: true };
  const name = a.modelName.trim().toLowerCase();
  return {
    model: offers.find((m) => m.model === a.model || m.name.trim().toLowerCase() === name),
    exact: false,
  };
}

/** Composer values of a job input: only fields the model has, plus the seed when it is known. */
export function recreateValues(
  m: CatalogModel,
  input: Record<string, unknown>,
  seed?: number,
): Values {
  const fields = new Set([
    ...m.controls.flatMap((c) => (c.field && c.kind !== "camera" ? [c.field] : [])),
    ...Object.keys(m.extra),
  ]);
  const values: Values = {};
  for (const [k, v] of Object.entries(input))
    if (fields.has(k) && (typeof v === "string" || typeof v === "number" || typeof v === "boolean"))
      values[k] = v;
  const seedField = m.controls.find((c) => c.kind === "seed")?.field;
  if (seedField && values[seedField] === undefined && seed) values[seedField] = seed;
  return values;
}

/** Only finished, generated assets have settings to recreate. */
export const isRecreatable = <A extends { status: string; task: string }>(
  a: A,
): a is A & { task: Exclude<A["task"], "import" | "extract"> } =>
  a.status === "done" && a.task !== "import" && a.task !== "extract";

export interface DiffPart {
  /** Words with a trailing space, so parts render back to back. */
  text: string;
  kind: "same" | "add" | "del";
}

/** Word diff (longest common subsequence) of two prompts; prompts are short, so O(n·m) is fine. */
export function diffWords(before: string, after: string): DiffPart[] {
  const a = before.split(/\s+/).filter(Boolean);
  const b = after.split(/\s+/).filter(Boolean);
  // lcs[i][j]: common length of a[i..] and b[j..]; the padding row and column are zeros.
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  const at = (i: number, j: number) => lcs[i]?.[j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      (lcs[i] as number[])[j] =
        a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const parts: DiffPart[] = [];
  const push = (word: string, kind: DiffPart["kind"]) => {
    const last = parts[parts.length - 1];
    if (last?.kind === kind) last.text += `${word} `;
    else parts.push({ text: `${word} `, kind });
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const x = a[i];
    const y = b[j];
    if (x !== undefined && x === y) {
      push(x, "same");
      i++;
      j++;
    } else if (y !== undefined && (x === undefined || at(i, j + 1) >= at(i + 1, j))) {
      push(y, "add");
      j++;
    } else if (x !== undefined) {
      push(x, "del");
      i++;
    }
  }
  return parts;
}
