/** Pure helpers of the SVG studio: prompts, edit mode, estimates, vector models. */
import type { CatalogModel } from "../../catalog/types";
import type { LlmMessage, LlmModel } from "../../core";
import { systemPrompt } from "../../prompt-ai/prompts";
import type { SvgDoc } from "./api";

export const STYLES = ["none", "icon", "logo", "lineart", "illustration"] as const;
export type Style = (typeof STYLES)[number];

const STYLE_HINT: Record<Style, string> = {
  none: "",
  icon: "Style: flat icon, few solid shapes, no gradients, readable at 24 px.",
  logo: "Style: logo, simple geometric marks, at most three colours, any wording as real <text>.",
  lineart: "Style: line art, strokes only (fill none), one stroke colour, round caps and joins.",
  illustration: "Style: flat illustration with a small harmonious palette and layered shapes.",
};

/** Whole file in, whole file out below this; above it the LLM gets an outline and answers with ops. */
export const SMALL_BYTES = 30_000;
export const SMALL_ELEMENTS = 300;
export const isLarge = (d: Pick<SvgDoc, "info">) =>
  d.info.bytes >= SMALL_BYTES || d.info.elements >= SMALL_ELEMENTS;

/** Output budgets: a whole SVG needs room; reasoning models spend part of it before answering. */
export const CREATE_TOKENS = 8000;
export const EDIT_TOKENS = 12_000;
export const OPS_TOKENS = 4000;

export function createMessages(
  idea: string,
  style: Style,
  overrides: Record<string, string> = {},
): LlmMessage[] {
  const hint = STYLE_HINT[style];
  return [
    { role: "system", content: systemPrompt("svg.create", overrides) },
    { role: "user", content: hint ? `${idea.trim()}\n\n${hint}` : idea.trim() },
  ];
}

export function editMessages(
  instruction: string,
  code: string,
  overrides: Record<string, string> = {},
): LlmMessage[] {
  return [
    { role: "system", content: systemPrompt("svg.edit", overrides) },
    { role: "user", content: `Instruction: ${instruction.trim()}\n\nSVG:\n${code}` },
  ];
}

export function opsMessages(
  instruction: string,
  outline: string,
  overrides: Record<string, string> = {},
): LlmMessage[] {
  return [
    { role: "system", content: systemPrompt("svg.ops", overrides) },
    { role: "user", content: `Instruction: ${instruction.trim()}\n\nOutline:\n${outline}` },
  ];
}

/** Rough token count (≈ 4 characters per token for English and markup). */
export const tokens = (messages: LlmMessage[]) =>
  Math.ceil(
    messages.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : 0), 0) / 4,
  );

/** Upper bound in USD when the provider lists prices: all input plus the full output budget. */
export function costBound(model: LlmModel | undefined, input: number, output: number) {
  if (!model?.price) return null;
  const [p, c] = model.price;
  return input * p + output * c;
}

/** Image models that return SVG: Recraft vector variants, Ideogram Vector, Recraft 20B SVG. */
export function vectorModels(catalog: CatalogModel[]) {
  return catalog.filter(
    (m) => m.tasks.includes("t2i") && /vector|\bsvg\b/i.test(`${m.model} ${m.name}`),
  );
}

/** Before/after numbers for the diff summary of a whole-file edit. */
export function diffSummary(before: SvgDoc, after: SvgDoc) {
  return {
    elements: [before.info.elements, after.info.elements] as const,
    colors: [before.palette.length, after.palette.length] as const,
    kb: [before.info.bytes / 1024, after.info.bytes / 1024] as const,
  };
}
