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
export const TASKS = [
  "enhance",
  "suggest",
  "describe",
  "shots",
  "character",
  "tags",
  "edit-prompt",
  "chat-title",
] as const;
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
  /** Composer Suggest: the task (`t2i`, `edit`, `i2v`, …) and how many reference slots are filled. */
  task?: string;
  refs?: number;
  /** Composer Suggest: the chosen character's description and the phrase appended to every prompt. */
  character?: string;
  phrase?: string;
  /** Composer Suggest: the character's chosen outfit (`appended`: "wearing …" goes on the prompt), or any clothing. */
  outfit?: { prompt: string; appended: boolean } | "any";
  /** Edit prompt: what the user wants changed in `prompt`. */
  change?: string;
  /** Auto-tag: the library's most used tags, to prefer over new ones. */
  vocabulary?: string[];
  /** LoRA captions: booru-style tags (Pony, Illustrious, NoobAI) or natural sentences. */
  captionStyle?: "natural" | "tags";
}

export type AiAction =
  | "enhance"
  | "describe"
  | "shots"
  | "suggest"
  | "characterExpand"
  | "characterSuggest"
  | "characterField"
  | "characterPhrase"
  | "characterCaption"
  | "tags"
  | "edit-prompt"
  | "chat-title";

/** Which task's provider/model an action uses and which system prompt file. */
export function promptIdOf(
  action: AiAction,
  modality: "image" | "video",
  captionStyle?: "natural" | "tags",
): string {
  switch (action) {
    case "enhance":
      return `enhance.${modality}`;
    case "describe":
      return `describe.${modality}`;
    case "shots":
      return "shots";
    case "suggest":
      return "suggest";
    case "characterExpand":
      return "character.expand";
    case "characterSuggest":
      return "character.suggest";
    case "characterField":
      return "character.field";
    case "characterPhrase":
      return "character.phrase";
    case "characterCaption":
      return captionStyle === "tags" ? "character.caption-tags" : "character.caption";
    case "tags":
      return "tags";
    case "edit-prompt":
      return "edit-prompt";
    case "chat-title":
      return "chat-title";
  }
}

/** Captions need a vision model, so they run on the Describe choice (the adult rule still applies). */
export const taskOf = (action: AiAction): PromptTask =>
  action === "characterExpand" ||
  action === "characterSuggest" ||
  action === "characterField" ||
  action === "characterPhrase"
    ? "character"
    : action === "characterCaption"
      ? "describe"
      : action;

/** What each Composer task means for the prompt, so suggestions fit it (an edit changes, not creates). */
const TASK_HINT: Record<string, string> = {
  t2i: "text to image: a new image from scratch",
  edit: "image edit: the prompt describes changes to the reference image; say what changes and what stays",
  i2v: "image to video: the reference image is the start frame; describe motion, action and camera",
  r2v: "reference to video: keep the referenced subject consistent; describe the scene, motion and camera",
  t2v: "text to video: describe the scene, motion and camera",
  v2v: "video to video: describe how the source video changes",
};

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
  const system = systemPrompt(promptIdOf(action, ctx.modality, ctx.captionStyle), overrides);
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
    case "characterPhrase":
      user = `Name: ${ctx.prompt.trim()}\nCharacter:\n${ctx.note?.trim() || "(no description)"}`;
      break;
    case "tags":
      user = [
        `Prompt: ${ctx.prompt.trim()}`,
        ctx.vocabulary?.length ? `Existing tags: ${ctx.vocabulary.join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      break;
    case "edit-prompt":
      user = `Prompt: ${ctx.prompt.trim()}\nChange: ${ctx.change?.trim() ?? ""}`;
      break;
    case "chat-title":
      user = ctx.prompt.trim().slice(0, 2000);
      break;
    case "suggest": {
      const text = suggestContext(ctx);
      user = ctx.imageAssetId
        ? [
            { type: "text", text: `${text}\nThe first reference image is attached.` },
            { type: "image", assetId: ctx.imageAssetId },
          ]
        : text;
      break;
    }
  }
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

function clothing(o: AiContext["outfit"]): string {
  if (!o) return "";
  if (o === "any") return "Clothing: free; describe whatever clothing fits the idea.";
  const what = o.prompt.trim() || "as in the reference images";
  return o.appended
    ? `Clothing (appended to the prompt automatically; do not repeat it or describe other clothing): ${what}`
    : `Clothing (shown in the reference images; do not describe different clothing): ${what}`;
}

/** The Composer state Suggest writes for: target, task, references, character, the user's rough idea. */
export function suggestContext(ctx: AiContext): string {
  const task = ctx.task ?? (ctx.modality === "video" ? "t2v" : "t2i");
  return [
    target(ctx),
    `Output: ${ctx.modality}`,
    `Task: ${TASK_HINT[task] ?? task}`,
    ctx.refs ? `Reference images: ${ctx.refs}` : "",
    ctx.character?.trim() ? `Character:\n${ctx.character.trim()}` : "",
    ctx.phrase?.trim()
      ? `Character phrase (appended to the prompt automatically; do not repeat it): ${ctx.phrase.trim()}`
      : "",
    clothing(ctx.outfit),
    `Idea: ${ctx.prompt.trim() || "(none; suggest prompts that fit the context above)"}`,
  ]
    .filter(Boolean)
    .join("\n");
}

const unquote = (s: string) =>
  s
    .replace(/\*\*/g, "")
    .trim()
    .replace(/^["“']|["”']$/g, "")
    .trim();

/**
 * Suggest's answer: a JSON array (strings or `{prompt}` objects), else numbered or bulleted lines,
 * else paragraphs. Code fences and chatter around it are ignored.
 */
export function parsePromptSuggestions(text: string, max = 3): string[] {
  const clean = text.replace(/```\w*/g, "");
  const start = clean.indexOf("[");
  const end = clean.lastIndexOf("]");
  if (start >= 0 && end > start) {
    try {
      const arr: unknown = JSON.parse(clean.slice(start, end + 1));
      if (Array.isArray(arr)) {
        const out = arr
          .map((x: unknown) =>
            typeof x === "string"
              ? x
              : x && typeof x === "object" && typeof (x as { prompt?: unknown }).prompt === "string"
                ? (x as { prompt: string }).prompt
                : "",
          )
          .map(unquote)
          .filter(Boolean);
        if (out.length) return out.slice(0, max);
      }
    } catch {
      // Not JSON after all: fall through to the list formats.
    }
  }
  const lines = clean.split("\n").map((l) => l.trim());
  const listed = lines
    .filter((l) => /^(\d+[.)]|[-*•])\s+/.test(l))
    .map((l) => unquote(l.replace(/^(\d+[.)]|[-*•])\s+/, "")))
    .filter((l) => l && !/:$/.test(l));
  if (listed.length) return listed.slice(0, max);
  return clean
    .split(/\n\s*\n/)
    .map((p) => unquote(p.replace(/\s+/g, " ")))
    .filter((p) => p && !/:$/.test(p))
    .slice(0, max);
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

/** Router tag rule: lower case, dashes instead of spaces, no characters outside letters, digits, `-`. */
export function normalizeTag(tag: string): string {
  return tag
    .toLowerCase()
    .trim()
    .replace(/^#/, "")
    .replace(/[\s_]+/g, "-")
    .replace(/[^\p{L}\p{N}-]/gu, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Auto-tag's answer: a JSON array of strings (else comma or line separated), normalized, without
 * duplicates and without `skip` (the character's tag, set anyway); at most 3.
 */
export function parseAutoTags(text: string, skip: string[] = []): string[] {
  const clean = text.replace(/```\w*/g, "");
  const start = clean.indexOf("[");
  const end = clean.lastIndexOf("]");
  let raw: string[] = [];
  if (start >= 0 && end > start) {
    try {
      const arr: unknown = JSON.parse(clean.slice(start, end + 1));
      if (Array.isArray(arr)) raw = arr.filter((x): x is string => typeof x === "string");
    } catch {
      // Not JSON: split below.
    }
  }
  if (!raw.length) raw = clean.split(/[,\n]/);
  const skipped = new Set(skip.map(normalizeTag));
  const out: string[] = [];
  for (const r of raw) {
    const tag = normalizeTag(r.replace(/^\s*(\d+[.)]|[-*•])\s+/, ""));
    if (tag && tag.length <= 32 && !skipped.has(tag) && !out.includes(tag)) out.push(tag);
  }
  return out.slice(0, 3);
}
