/**
 * The CHAT tab's calls into the core (src-tauri/src/chat.rs). The core runs the LLM's tool loop and
 * stores chats; this file only types the commands and events. Nothing paid starts without
 * `chatPlanRun`, which the UI calls only after the user confirmed the plan card.
 */
import { Channel, invoke } from "@tauri-apps/api/core";
import type { ChainStepState } from "../../core";
import type { LocalOp } from "../editor/localEdit";
import type { CharacterStepArgs } from "../../characters/step";
import type { TemplateUse } from "../templates/api";

export type ChatQuality = "quality" | "balanced" | "cheap";

/** How much the chat LLM thinks before it answers; `max` only for Claude Code. */
export type ChatThinking = "off" | "low" | "medium" | "high" | "max";

/** The chat LLM the user picked: a prompt-AI provider id and a model id (Claude Code: alias like `sonnet`). */
export interface ChatLlm {
  providerId: string;
  model: string;
}

export interface ChatInfo {
  id: string;
  title: string;
  llm: ChatLlm | null;
  quality: ChatQuality;
  /** Task (`text-to-image`, …) or modality (`image`, `video`) → model id (`provider:model`). */
  pinned: Record<string, string>;
  /** Unix milliseconds. */
  createdAt: number;
  updatedAt: number;
  /** Null until the user picks one (the UI then uses its default). */
  thinking?: ChatThinking | null;
}

export interface ChatToolLog {
  name: string;
  arguments: unknown;
  ok: boolean;
  summary: string;
}

export interface ChatAsk {
  question: string;
  choices: string[];
}

export interface ChatContent {
  text: string;
  attachments: string[];
  toolCalls: ChatToolLog[];
  ask: ChatAsk | null;
  /** The LLM's or provider's error (refusals included), as it came. */
  error: string | null;
  cancelled: boolean;
  /** The model's thinking, apart from the answer. */
  thinking?: string;
  thinkingMs?: number;
}

export type PlanTask =
  | "text-to-image"
  | "image-to-image"
  | "text-to-video"
  | "image-to-video"
  | "upscale"
  | "hires"
  | "remove-background";

export type MediaOp = "extract_frame" | "reframe" | "trim" | "concat" | "overlay" | "mux_audio";

/**
 * One step as `propose_plan` takes it; the plan card edits these fields (model, count,
 * aspect_ratio, prompt, …) and sends the plan back to `chatPlanEstimate` / `chatPlanRun`.
 * `references`, `params` and `source` may hold `{{step:N}}` or `{{step:N:last_frame}}`.
 */
export interface PlanStepArgs {
  action:
    | "generate"
    | "edit"
    | "local_edit"
    | "editor"
    | "vectorize"
    | "svg"
    | "character"
    | "template"
    | "brand";
  label?: string;
  reason?: string;
  model?: string;
  task?: PlanTask;
  prompt?: string;
  aspect_ratio?: string;
  /** Template steps: the format's ratio, matched to the model's nearest ratio. */
  aspect_hint?: string;
  /** Template steps: the template step they came from (model choice per step). */
  template_step?: number;
  resolution?: string;
  duration?: number;
  negative_prompt?: string;
  seed?: number;
  count?: number;
  references?: string[];
  character?: string;
  outfit?: string;
  op?: MediaOp;
  params?: Record<string, unknown>;
  source?: string;
  /** `local_edit` steps: edits applied in one pass to `source` (free, no model). */
  ops?: LocalOp[];
  /** `local_edit` steps: the design (asset id) this one is a new version of. */
  revision_of?: string;
  preset?: "logo" | "illustration" | "lineart";
  /** `svg` steps: markup the LLM wrote (free, single-step plans only). */
  code?: string;
  /** `character` steps (free): `character` and `outfit` name the target; see `CharacterStepArgs`. */
  character_op?: CharacterStepArgs["character_op"];
  rename?: string;
  fields?: CharacterStepArgs["fields"];
  phrase?: string;
  outfit_prompt?: string;
  images?: Record<string, string>;
  extras?: string[];
  /** `template` steps (free): create, update, rename or duplicate a template. */
  template_op?: "create" | "update" | "rename" | "duplicate";
  template?: string;
  definition?: Record<string, unknown>;
  /** `brand` steps (free): create or change a brand kit. */
  brand_op?: "create" | "update" | "add_logo" | "set_fonts" | "set_colors" | "set_text_style";
  brand?: string;
  handle?: string;
  logos?: Record<string, string>;
  colors?: Record<string, string>;
  fonts?: string[];
  text_style?: Record<string, unknown>;
  style_phrase?: string;
  style_refs?: string[];
  logo_placement?: Record<string, unknown>;
}

export interface PlanQuote {
  modelName: string | null;
  content: string | null;
  count: number;
  perJobUsd: number | null;
  lowerBound: boolean;
  priceSource: string | null;
}

export interface PlanStep {
  args: PlanStepArgs;
  quote: PlanQuote;
}

export interface PlanEstimate {
  totalUsd: number;
  /** A step has no price (maybe paid). */
  unknown: boolean;
  lowerBound: boolean;
  /** `null` when the budgets could not be read. */
  allowed: boolean | null;
  problem: string | null;
}

export interface ChatPlan {
  id: string;
  title: string;
  summary: string | null;
  steps: PlanStep[];
  estimate: PlanEstimate;
  project: string | null;
  runId: string | null;
  /** The template (slot values, brand kit, overrides) the steps were expanded from. */
  template?: TemplateUse | null;
  /** Fonts from the online catalog the plan uses; downloaded when it runs (free). */
  installs?: { font: string; name: string }[];
}

export type PlanStatus = "proposed" | "running" | "done" | "failed" | "cancelled";

export interface ChatMessage {
  id: string;
  chatId: string;
  role: "user" | "assistant";
  content: ChatContent;
  plan: ChatPlan | null;
  planStatus: PlanStatus | null;
  jobIds: string[];
  /** Results of the plan, linked for "from chat" in the Library and Inspector. */
  assetIds: string[];
  costUsd: number | null;
  createdAt: number;
}

export interface ChatFull {
  chat: ChatInfo;
  messages: ChatMessage[];
  /** An answer is streaming right now. */
  running: boolean;
}

/** Events of one answer; it always ends with one `done` or `error`. */
export type ChatEvent =
  | { type: "started"; userMessageId: string; messageId: string }
  | { type: "title"; title: string }
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; text: string }
  /** The API rejected the thinking field; the answer came without it. */
  | { type: "thinking_ignored" }
  | { type: "tool_call"; id: string; name: string; arguments: unknown }
  | {
      type: "tool_result";
      id: string;
      name: string;
      ok: boolean;
      summary: string;
      /** `preview_design`: the draft as a small data URL. */
      image?: string;
    }
  | { type: "plan"; plan: ChatPlan }
  | { type: "ask_user"; question: string; choices: string[] }
  | { type: "done"; messageId: string; costUsd: number | null; cancelled: boolean }
  | { type: "error"; messageId: string; message: string };

export interface ChatSend {
  chatId: string;
  text: string;
  /** Library asset ids. */
  attachments?: string[];
  /** Saved on the chat when given. */
  llm?: ChatLlm;
  quality?: ChatQuality;
  thinking?: ChatThinking;
  /** Assets selected in Ecru right now. */
  selected?: string[];
  /** Soft model preferences ("user preferred X over Y for text-to-image"). */
  preferences?: string[];
}

export interface PlanProgress {
  messageId: string;
  planId: string;
  status: PlanStatus;
  jobIds: string[];
  assetIds: string[];
  runId: string | null;
  /** Multi-step plans: the chain's step states. */
  steps: ChainStepState[] | null;
  error: string | null;
}

export const chatsList = () => invoke<ChatInfo[]>("chats_list");
/** A chat's newest message holding every word of the search, with the text around it. */
export interface ChatHit {
  chatId: string;
  messageId: string;
  snippet: string;
}
/** Searches message texts, questions, plan titles and prompts; chat titles are matched in the UI. */
export const chatSearch = (query: string) => invoke<ChatHit[]>("chat_search", { query });
export const chatGet = (id: string) => invoke<ChatFull>("chat_get", { id });
export const chatCreate = (title?: string, llm?: ChatLlm) =>
  invoke<ChatInfo>("chat_create", { title: title ?? null, llm: llm ?? null });
export const chatRename = (id: string, title: string) => invoke<null>("chat_rename", { id, title });
/** Applies the prompt AI's title answer while the title is still `expected`; returns the new title. */
export const chatTitleApply = (id: string, expected: string, answer: string) =>
  invoke<string | null>("chat_title_apply", { id, expected, answer });
/** The chat's assets stay in the library. */
export const chatDelete = (id: string) => invoke<null>("chat_delete", { id });
/** Only the given fields change. */
export const chatSetLlm = (
  id: string,
  patch: {
    llm?: ChatLlm;
    quality?: ChatQuality;
    thinking?: ChatThinking;
    pinned?: Record<string, string>;
  },
) =>
  invoke<ChatInfo>("chat_set_llm", {
    id,
    llm: patch.llm ?? null,
    quality: patch.quality ?? null,
    thinking: patch.thinking ?? null,
    pinned: patch.pinned ?? null,
  });

/** Resolves when the answer is finished (after its `done` or `error` event). */
export function chatSend(req: ChatSend, onEvent: (e: ChatEvent) => void) {
  const channel = new Channel<ChatEvent>();
  channel.onmessage = onEvent;
  return invoke<null>("chat_send", {
    req: {
      chatId: req.chatId,
      text: req.text,
      attachments: req.attachments ?? [],
      llm: req.llm ?? null,
      quality: req.quality ?? null,
      thinking: req.thinking ?? null,
      selected: req.selected ?? [],
      preferences: req.preferences ?? [],
    },
    onEvent: channel,
  });
}
export const chatCancel = (chatId: string) => invoke<null>("chat_cancel", { chatId });

/** Validates and prices an edited plan; nothing is stored or started. */
export const chatPlanEstimate = (
  chatId: string,
  plan: Pick<ChatPlan, "title" | "steps"> & {
    id?: string;
    summary?: string | null;
    template?: TemplateUse | null;
  },
) => invoke<ChatPlan>("chat_plan_estimate", { chatId, plan });

/** Starts a confirmed plan (optionally as edited); progress arrives until it finishes. */
export function chatPlanRun(
  planId: string,
  editedPlan: ChatPlan | null,
  onProgress: (p: PlanProgress) => void,
) {
  const channel = new Channel<PlanProgress>();
  channel.onmessage = onProgress;
  return invoke<PlanProgress>("chat_plan_run", { planId, editedPlan, onEvent: channel });
}
export const chatPlanCancel = (planId: string) => invoke<null>("chat_plan_cancel", { planId });
/** The design behind a layout result: original source and the ops as they ran (null: none). */
export interface Design {
  asset: string;
  source: string;
  ops: LocalOp[];
  folded?: string[];
  revision_of?: string;
}
export const designGet = (assetId: string) => invoke<Design | null>("design_get", { assetId });
/** Links results made outside a plan run (Edit design) to a chat message. */
export const chatLinkAssets = (messageId: string, assetIds: string[]) =>
  invoke<null>("chat_link_assets", { messageId, assetIds });
/** `[chatId, messageId]` of the chat message an asset came from. */
export const chatAssetOrigin = (assetId: string) =>
  invoke<[string, string] | null>("chat_asset_origin", { assetId });
