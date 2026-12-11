/** Pure state of the CHAT tab: event reducer, plan edits, model preferences, @ mentions. */
import type { Task } from "../../catalog/types";
import type { LlmProvider } from "../../core";
import type {
  ChatEvent,
  ChatLlm,
  ChatMessage,
  ChatPlan,
  ChatToolLog,
  PlanProgress,
  PlanStepArgs,
  PlanTask,
} from "./api";

/** A tool row while it runs: `id` pairs `tool_call` with its `tool_result`. */
export type UiToolLog = ChatToolLog & { id?: string; running?: boolean };

export interface UiMessage extends ChatMessage {
  content: Omit<ChatMessage["content"], "toolCalls"> & { toolCalls: UiToolLog[] };
  /** The latest plan run report (chain step states, error); not stored by the core. */
  progress?: PlanProgress;
  /** Text still streaming. */
  streaming?: boolean;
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

/** Applies one `chat_send` event to the thread (`title` is the chat's, not the thread's). */
export function applyEvent(list: UiMessage[], e: ChatEvent): UiMessage[] {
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
      return patchLast(list, (m) => withContent(m, { text: m.content.text + e.text }));
    case "tool_call":
      return patchLast(list, (m) =>
        withContent(m, {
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
            c.id === e.id ? { ...c, ok: e.ok, summary: e.summary, running: false } : c,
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
        ...withContent(m, { cancelled: e.cancelled }),
        costUsd: e.costUsd,
        streaming: false,
      }));
    case "error":
      return patchLast(list, (m) => ({
        ...withContent(m, { error: e.message }),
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
