import type { CatalogModel } from "../catalog/types";
import type { LlmMessage, LlmPart } from "../core";

/** Bundled system prompts, one file per task and modality (`prompts/<id>.md`). */
const FILES = import.meta.glob<string>("./prompts/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});

export const DEFAULT_PROMPTS: Record<string, string> = Object.fromEntries(
  Object.entries(FILES).map(([path, text]) => [path.replace(/^.*\/(.+)\.md$/, "$1"), text.trim()]),
);

export const PROMPT_IDS = Object.keys(DEFAULT_PROMPTS).sort();

/** Tasks with their own provider/model choice in Settings › Prompt AI. */
export const TASKS = ["enhance", "describe", "shots", "character"] as const;
/** `svg`: the SVG studio's own choice, set there rather than in Settings. */
export type PromptTask = (typeof TASKS)[number] | "svg";

/**
 * Same rule as `ADULT_RULE` in src-tauri/src/llm.rs. Appended to every character system prompt here and
 * prepended again by the core, so an edited prompt can never drop it.
 */
export const ADULT_RULE =
  "Hard rule: every character is an adult, at least 21 years old, and must be described and shown as clearly adult. Never describe, suggest or depict a minor or a childlike body, face or age. If the request asks for anything else, make the character an adult anyway.";

/** The system prompt in effect: the user's override or the bundled default, plus the adult rule for characters. */
export function systemPrompt(id: string, overrides: Record<string, string>): string {
  const text = overrides[id]?.trim() || DEFAULT_PROMPTS[id] || "";
  return id.startsWith("character.") ? `${text}\n\n${ADULT_RULE}` : text;
}

export interface AiContext {
  prompt: string;
  modality: "image" | "video";
  model?: Pick<CatalogModel, "name" | "family"> | null;
  /** Library asset to describe (Describe image). */
  imageAssetId?: string;
  /** Character Studio: the user's idea or the character's fields. */
  note?: string;
  /** Character Studio: the field to suggest values for (`Hair`, `Outfit`, …). */
  field?: string;
}

export type AiAction =
  | "enhance"
  | "describe"
  | "shots"
  | "characterExpand"
  | "characterSuggest"
  | "characterField"
  | "characterCaption";

/** Which task's provider/model an action uses and which system prompt file. */
export function promptIdOf(action: AiAction, modality: "image" | "video"): string {
  switch (action) {
    case "enhance":
      return `enhance.${modality}`;
    case "describe":
      return `describe.${modality}`;
    case "shots":
      return "shots";
    case "characterExpand":
      return "character.expand";
    case "characterSuggest":
      return "character.suggest";
    case "characterField":
      return "character.field";
    case "characterCaption":
      return "character.caption";
  }
}

/** Captions need a vision model, so they run on the Describe choice (the adult rule still applies). */
export const taskOf = (action: AiAction): PromptTask =>
  action === "characterExpand" || action === "characterSuggest" || action === "characterField"
    ? "character"
    : action === "characterCaption"
      ? "describe"
      : action;

const target = (ctx: AiContext) =>
  ctx.model
    ? `Target model: ${ctx.model.name}${ctx.model.family ? ` (${ctx.model.family})` : ""}.`
    : "";

/** Chat messages for one action; the image travels as an asset id and becomes a data URL in the core. */
export function buildMessages(
  action: AiAction,
  ctx: AiContext,
  overrides: Record<string, string>,
): LlmMessage[] {
  const system = systemPrompt(promptIdOf(action, ctx.modality), overrides);
  let user: string | LlmPart[];
  switch (action) {
    case "enhance":
      user = [target(ctx), `Prompt: ${ctx.prompt.trim()}`].filter(Boolean).join("\n");
      break;
    case "shots":
      user = [target(ctx), `Idea: ${ctx.prompt.trim()}`].filter(Boolean).join("\n");
      break;
    case "characterCaption":
    case "describe":
      user = [
        {
          type: "text",
          text:
            [target(ctx), ctx.note ? `Note: ${ctx.note}` : ""].filter(Boolean).join("\n") ||
            "Describe this image.",
        },
        { type: "image", assetId: ctx.imageAssetId ?? "" },
      ];
      break;
    case "characterExpand":
      user = `Character fields:\n${ctx.note?.trim() || ctx.prompt.trim()}`;
      break;
    case "characterField":
      user = `Field: ${ctx.field ?? "General"}\nCharacter so far:\n${ctx.note?.trim() || "(nothing yet)"}`;
      break;
    case "characterSuggest":
      user = `Idea: ${ctx.note?.trim() || "anything"}`;
      break;
  }
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

/** Shot list lines (`1. …`) as separate prompts. */
export function parseShots(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^\d+[.)]\s+/.test(l))
    .map((l) => l.replace(/^\d+[.)]\s+/, ""));
}

/** Character suggestions (`Name: description`). */
export function parseSuggestions(text: string): { name: string; description: string }[] {
  return text
    .split("\n")
    .map((l) => l.trim().replace(/^[-*\d.)\s]+/, ""))
    .map((l) => {
      const i = l.indexOf(":");
      return i > 0 && i < 40
        ? { name: l.slice(0, i).trim().replace(/\*/g, ""), description: l.slice(i + 1).trim() }
        : null;
    })
    .filter((x): x is { name: string; description: string } => !!x && !!x.description);
}
