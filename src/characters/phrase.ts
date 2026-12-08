import { FIELDS, parseCharacter } from "./fields";

const firstSentence = (s: string) =>
  (s.split(/(?<=[.!?;])\s|\n/)[0] ?? "").trim().replace(/[.;,]+$/, "");

/** Phrase without the AI: the name plus the first sentence of the first filled field. */
export function defaultPhrase(name: string, description: string): string {
  const { fields } = parseCharacter(description);
  const key = FIELDS.find((k) => fields[k].trim());
  return [name.trim(), key ? firstSentence(fields[key]) : ""].filter(Boolean).join(", ");
}

/** The phrase in effect: the saved one, else the default. */
export function phraseOf(c: { name: string; description: string }): string {
  return parseCharacter(c.description).phrase?.trim() || defaultPhrase(c.name, c.description);
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.,;!?]+$/, "")
    .trim();

/** The prompt as sent: the phrase appended as its own sentence, unless the prompt already holds it. */
export function withPhrase(prompt: string, phrase: string): string {
  const p = phrase.trim();
  const base = prompt.trim();
  if (!p || (base && norm(base).includes(norm(p)))) return prompt;
  if (!base) return p;
  return `${base}${/[.!?]$/.test(base) ? " " : ". "}${p}`;
}

/**
 * The prompt as sent with a character: its phrase and, for an outfit, "wearing <clothing>" appended
 * as one sentence. Each part is skipped when empty or already in the prompt.
 */
export function withCharacter(prompt: string, phrase: string, wear: string): string {
  const has = (s: string) => norm(prompt).includes(norm(s));
  const p = phrase.trim() && !has(phrase) ? phrase.trim() : "";
  const w = wear.trim() && !has(wear) ? wear.trim().replace(/[.;,]+$/, "") : "";
  if (!w) return withPhrase(prompt, p);
  return withPhrase(prompt, p ? `${p.replace(/[.;,]+$/, "")}, wearing ${w}` : `Wearing ${w}`);
}
