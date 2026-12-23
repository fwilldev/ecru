/** Pure state of the CHAT tab: event reducer, plan edits, model preferences, @ mentions. */
import type { Task } from "../../catalog/types";
import type { LlmModel, LlmProvider } from "../../core";
import type {
  ChatEvent,
  ChatLlm,
  ChatThinking,
  ChatMessage,
  ChatPlan,
  ChatToolLog,
  PlanProgress,
  PlanStepArgs,
  PlanTask,
} from "./api";

/** A tool row while it runs: `id` pairs `tool_call` with its `tool_result`. */
export type UiToolLog = ChatToolLog & { id?: string; running?: boolean; image?: string };

export interface UiMessage extends ChatMessage {
  content: Omit<ChatMessage["content"], "toolCalls"> & { toolCalls: UiToolLog[] };
  /** The latest plan run report (chain step states, error); not stored by the core. */
  progress?: PlanProgress;
  /** Text still streaming. */
  streaming?: boolean;
  /** When the current thinking block started (unix ms); cleared when the answer text starts. */
  thinkingSince?: number;
  /** The API rejected the thinking setting for this answer. */
  thinkingIgnored?: boolean;
}

export const PENDING = "pending";

const emptyContent = (text = "", attachments: string[] = []) => ({
  text,
  attachments,
  toolCalls: [],
  ask: null,
  error: null,
  cancelled: false,
});

/** The optimistic pair `chat_send` will confirm with `started`: the user's turn and an empty answer. */
export function pendingPair(
  chatId: string,
  text: string,
  attachments: string[],
  now: number,
): UiMessage[] {
  const base = {
    chatId,
    plan: null,
    planStatus: null,
    jobIds: [],
    assetIds: [],
    costUsd: null,
    createdAt: now,
  };
  return [
    { ...base, id: `${PENDING}-user`, role: "user", content: emptyContent(text, attachments) },
    { ...base, id: PENDING, role: "assistant", content: emptyContent(), streaming: true },
  ];
}

const patchLast = (list: UiMessage[], f: (m: UiMessage) => UiMessage) => {
  const i = list.map((m) => m.role).lastIndexOf("assistant");
  return i < 0 ? list : list.map((m, j) => (j === i ? f(m) : m));
};

const withContent = (m: UiMessage, c: Partial<UiMessage["content"]>): UiMessage => ({
  ...m,
  content: { ...m.content, ...c },
});

/** Ends a running thinking block: its time is added to `thinkingMs`. */
const stopThinking = (m: UiMessage, now: number): UiMessage =>
  m.thinkingSince == null
    ? m
    : {
        ...withContent(m, {
          thinkingMs: (m.content.thinkingMs ?? 0) + Math.max(0, now - m.thinkingSince),
        }),
        thinkingSince: undefined,
      };

/** Applies one `chat_send` event to the thread (`title` is the chat's, not the thread's). */
export function applyEvent(list: UiMessage[], e: ChatEvent, now = Date.now()): UiMessage[] {
  switch (e.type) {
    case "started":
      return list.map((m) =>
        m.id === PENDING
          ? { ...m, id: e.messageId }
          : m.id === `${PENDING}-user`
            ? { ...m, id: e.userMessageId }
            : m,
      );
    case "title":
      return list;
    case "text_delta":
      return patchLast(list, (m) =>
        withContent(stopThinking(m, now), { text: m.content.text + e.text }),
      );
    case "thinking_delta":
      return patchLast(list, (m) => ({
        ...withContent(m, { thinking: (m.content.thinking ?? "") + e.text }),
        thinkingSince: m.thinkingSince ?? now,
      }));
    case "thinking_ignored":
      return patchLast(list, (m) => ({ ...m, thinkingIgnored: true }));
    case "tool_call":
      return patchLast(list, (m) =>
        withContent(stopThinking(m, now), {
          toolCalls: [
            ...m.content.toolCalls,
            {
              id: e.id,
              name: e.name,
              arguments: e.arguments,
              ok: true,
              summary: "",
              running: true,
            },
          ],
        }),
      );
    case "tool_result":
      return patchLast(list, (m) =>
        withContent(m, {
          toolCalls: m.content.toolCalls.map((c) =>
            c.id === e.id
              ? { ...c, ok: e.ok, summary: e.summary, running: false, image: e.image }
              : c,
          ),
        }),
      );
    case "plan":
      return patchLast(list, (m) => ({ ...m, plan: e.plan, planStatus: "proposed" }));
    case "ask_user":
      return patchLast(list, (m) =>
        withContent(m, { ask: { question: e.question, choices: e.choices } }),
      );
    case "done":
      return patchLast(list, (m) => ({
        ...withContent(stopThinking(m, now), { cancelled: e.cancelled }),
        costUsd: e.costUsd,
        streaming: false,
      }));
    case "error":
      return patchLast(list, (m) => ({
        ...withContent(stopThinking(m, now), { error: e.message }),
        streaming: false,
      }));
  }
}

/** Applies a plan run report to the message that owns the plan. */
export function applyProgress(list: UiMessage[], p: PlanProgress): UiMessage[] {
  return list.map((m) =>
    m.id === p.messageId
      ? {
          ...m,
          planStatus: p.status,
          jobIds: p.jobIds.length ? p.jobIds : m.jobIds,
          assetIds: p.assetIds.length ? p.assetIds : m.assetIds,
          plan: m.plan && p.runId ? { ...m.plan, runId: p.runId } : m.plan,
          progress: p,
        }
      : m,
  );
}

/* Plans */

/** The step with `patch` applied; `undefined` values remove a field. */
export function editStep(plan: ChatPlan, i: number, patch: Partial<PlanStepArgs>): ChatPlan {
  return {
    ...plan,
    steps: plan.steps.map((s, j) => {
      if (j !== i) return s;
      const args = Object.fromEntries(
        Object.entries({ ...s.args, ...patch }).filter(([, v]) => v !== undefined),
      ) as unknown as PlanStepArgs;
      return { ...s, args };
    }),
  };
}

/** Whether the user changed any step argument. */
export const isEdited = (orig: ChatPlan, draft: ChatPlan) =>
  JSON.stringify(orig.steps.map((s) => s.args)) !== JSON.stringify(draft.steps.map((s) => s.args));

export const stepTask = (a: PlanStepArgs): PlanTask => a.task ?? "text-to-image";

const CATALOG_TASK: Record<PlanTask, Task> = {
  "text-to-image": "t2i",
  "image-to-image": "edit",
  "text-to-video": "t2v",
  "image-to-video": "i2v",
  upscale: "upscale",
  hires: "hires",
  "remove-background": "bg_remove",
};
export const catalogTask = (t: PlanTask) => CATALOG_TASK[t];
export const taskModality = (t: PlanTask) => (t.includes("video") ? "video" : "image");

/** A step reference (`{{step:2}}`, `{{step:2:last_frame}}`) as `[2, lastFrame]`, else null. */
export function stepRef(s: string): [number, boolean] | null {
  const m = /^\{\{step:(\d+)(:last_frame)?\}\}$/.exec(s);
  return m ? [Number(m[1]), !!m[2]] : null;
}

/* Model preferences (C4): a swap in the plan card is remembered per task. */

export const PREF_PREFIX = "chat.pref.";
export const LAST_LLM = "chat.llm.last";

export interface ModelPref {
  model: string;
  over: string;
}

export function prefsOf(settings: Record<string, string>): Record<string, ModelPref> {
  const out: Record<string, ModelPref> = {};
  for (const [k, v] of Object.entries(settings)) {
    if (!k.startsWith(PREF_PREFIX) || !v) continue;
    try {
      const p = JSON.parse(v) as ModelPref;
      if (p.model && p.over) out[k.slice(PREF_PREFIX.length)] = p;
    } catch {
      // A broken value counts as no preference.
    }
  }
  return out;
}

/** The soft preferences as the core's context lines. */
export const prefLines = (prefs: Record<string, ModelPref>) =>
  Object.entries(prefs).map(([task, p]) => `user preferred ${p.model} over ${p.over} for ${task}`);

/* Chat LLM */

export const chatModelKey = (provider: string) => `chat.model.${provider}`;

/** The chat LLM a new chat starts with: the last one used, else the first ready provider's default text model. */
export function defaultLlm(
  settings: Record<string, string>,
  providers: Pick<LlmProvider, "id" | "keySet" | "chatDefaultModel" | "defaultModel">[],
): ChatLlm | null {
  const ready = providers.filter((p) => p.keySet);
  try {
    const last = JSON.parse(settings[LAST_LLM] ?? "null") as ChatLlm | null;
    if (last && ready.some((p) => p.id === last.providerId)) return last;
  } catch {
    // Fall through to the provider default.
  }
  const p = ready[0];
  return p ? { providerId: p.id, model: providerModel(settings, p) } : null;
}

/** A provider's default text model: Settings › Providers, else the package suggestion. */
export const providerModel = (
  settings: Record<string, string>,
  p: Pick<LlmProvider, "id" | "chatDefaultModel" | "defaultModel">,
) => settings[chatModelKey(p.id)] || p.chatDefaultModel || p.defaultModel || "";

/* Thinking */

export const LAST_THINKING = "chat.thinking.last";
const LEVELS: ChatThinking[] = ["off", "low", "medium", "high", "max"];

/** The levels the toolbar offers: `max` only for Claude Code. */
export const thinkingLevels = (api: LlmProvider["api"] | undefined) =>
  api === "claude-code" ? LEVELS : LEVELS.filter((l) => l !== "max");

/**
 * The chat's thinking level and whether the control is off: the chat's own choice, else the last one
 * used, else low for reasoning models and off for the rest. A model that clearly has no reasoning
 * gets off (disabled); `max` falls back to high outside Claude Code.
 */
export function thinkingOf(
  chosen: ChatThinking | null | undefined,
  last: string | undefined,
  model: Pick<LlmModel, "reasoning"> | undefined,
  api: LlmProvider["api"] | undefined,
): { value: ChatThinking; disabled: boolean } {
  if (model?.reasoning === false) return { value: "off", disabled: true };
  const remembered = LEVELS.find((l) => l === last);
  const v = chosen ?? remembered ?? (model?.reasoning ? "low" : "off");
  return { value: v === "max" && api !== "claude-code" ? "high" : v, disabled: false };
}

/** "Thought for N s": whole seconds, at least 1. */
export const thoughtSecs = (ms: number | undefined) => Math.max(1, Math.round((ms ?? 0) / 1000));

/** The last non-empty line of the thinking so far, for the working row's live preview. */
export const lastLine = (text: string | undefined) =>
  (text ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .pop() ?? "";

/* @ mentions */

/** The text after an `@` that starts a word, up to the caret, while it is still being typed. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0 || (at > 0 && !/\s/.test(before[at - 1] ?? ""))) return null;
  const query = before.slice(at + 1);
  if (query.length > 40 || /\n/.test(query) || /\s\s/.test(query)) return null;
  return { start: at, query };
}

/** `text` with the mention at `start..caret` replaced by `@label `. */
export function insertMention(text: string, start: number, caret: number, label: string) {
  const rest = text.slice(caret);
  const gap = /^\s/.test(rest) ? "" : " ";
  return { text: `${text.slice(0, start)}@${label}${gap}${rest}`, caret: start + label.length + 2 };
}

/* Chat list */

export const byActivity = <T extends { updatedAt: number }>(list: T[]) =>
  [...list].sort((a, b) => b.updatedAt - a.updatedAt);

/** The words of a chat search, lower case. */
export const searchWords = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);

export const hasWords = (text: string, words: string[]) => {
  const s = text.toLowerCase();
  return words.every((w) => s.includes(w));
};

/** `text` cut at every match of a word; odd parts are the matches (for `<mark>`). */
export function markParts(text: string, words: string[]): string[] {
  if (!words.length) return [text];
  const any = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return text.split(new RegExp(`(${any})`, "giu"));
}

/** The ids from `from` to `to` in list order (Shift-click); only `to` when `from` is not listed. */
export function idRange(ids: string[], from: string | null, to: string): string[] {
  const a = from === null ? -1 : ids.indexOf(from);
  const b = ids.indexOf(to);
  return a < 0 ? [to] : ids.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** Draft slot of the composer: a chat's id, or the not yet created chat. */
export const NEW_CHAT = "new";
const DRAFT_PREFIX = "ecru.chat.draft.";

export interface ChatDraft {
  text: string;
  attachments: string[];
}

/** Unsent text and attachments of a chat, kept across chat and page switches and restarts. */
export function readDraft(chatId: string): ChatDraft {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(DRAFT_PREFIX + chatId) ?? "null");
    if (raw && typeof raw === "object") {
      const d = raw as Partial<ChatDraft>;
      return {
        text: typeof d.text === "string" ? d.text : "",
        attachments: Array.isArray(d.attachments)
          ? d.attachments.filter((x): x is string => typeof x === "string")
          : [],
      };
    }
  } catch {
    // Unreadable entry: start empty.
  }
  return { text: "", attachments: [] };
}

export function writeDraft(chatId: string, d: ChatDraft) {
  try {
    if (!d.text && !d.attachments.length) localStorage.removeItem(DRAFT_PREFIX + chatId);
    else localStorage.setItem(DRAFT_PREFIX + chatId, JSON.stringify(d));
  } catch {
    // Storage full or blocked: the draft only lives in memory.
  }
}

export const clearDraft = (chatId: string) => writeDraft(chatId, { text: "", attachments: [] });

/**
 * Assets dropped on the Chat tab while another page is open: the composer takes them when it
 * mounts (or at once, if it is already open).
 */
let queued: string[] = [];
const queueListeners = new Set<() => void>();

export function queueAttachments(ids: string[]) {
  queued = [...queued, ...ids.filter((id) => !queued.includes(id))];
  queueListeners.forEach((l) => l());
}

export function takeQueued(): string[] {
  const ids = queued;
  queued = [];
  return ids;
}

export function onQueued(l: () => void) {
  queueListeners.add(l);
  return () => void queueListeners.delete(l);
}
