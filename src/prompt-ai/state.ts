import { useSyncExternalStore } from "react";
import {
  llmCancel,
  llmChat,
  llmModels,
  llmProviders,
  llmTaskSet,
  llmTasksGet,
  promptOverrideSet,
  promptOverridesGet,
  type LlmModel,
  type LlmProvider,
  type LlmTaskChoice,
} from "../core";
import { inTauri } from "../shell/window-controls";
import { buildMessages, taskOf, type AiAction, type AiContext, type PromptTask } from "./prompts";

interface AiState {
  providers: LlmProvider[];
  choices: LlmTaskChoice[];
  overrides: Record<string, string>;
  models: Record<string, LlmModel[]>;
  loaded: boolean;
}

let state: AiState = { providers: [], choices: [], overrides: {}, models: {}, loaded: false };
const listeners = new Set<() => void>();
const set = (patch: Partial<AiState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const useAi = <T>(sel: (s: AiState) => T): T =>
  useSyncExternalStore(subscribe, () => sel(state));
export const aiState = () => state;

export async function loadAi() {
  if (!inTauri) return;
  const [providers, choices, overrides] = await Promise.all([
    llmProviders(),
    llmTasksGet(),
    promptOverridesGet(),
  ]);
  set({
    providers: providers ?? [],
    choices: choices ?? [],
    overrides: overrides ?? {},
    loaded: true,
  });
  // Local servers: their installed models decide the default (the package's suggestion may not be
  // pulled). Offline servers stay quiet here; the error shows when the user runs an action.
  for (const p of state.providers)
    if (p.local && p.keySet && !state.models[p.id]) void loadModels(p.id).catch(() => undefined);
}

export async function loadModels(providerId: string, force = false): Promise<LlmModel[]> {
  const models = (await llmModels(providerId, force)) ?? [];
  set({ models: { ...state.models, [providerId]: models } });
  return models;
}

/**
 * Provider and model for a task: the saved choice, else the first remote provider with a key and a
 * suggested model (remote first: a local server may not be running), else the first local one. For
 * a local server whose model list is loaded, an installed model replaces a suggestion that is not
 * pulled (a vision model for Describe).
 */
export function choiceFor(
  task: PromptTask,
  s: Pick<AiState, "choices" | "providers"> & Partial<Pick<AiState, "models">> = state,
): { providerId: string; model: string } | null {
  const saved = s.choices.find((c) => c.task === task);
  if (saved && s.providers.some((p) => p.id === saved.providerId)) return saved;
  const ready = s.providers.filter((p) => p.keySet && p.defaultModel);
  const pick = ready.find((p) => !p.local) ?? ready[0];
  if (!pick) return null;
  const listed = pick.local ? s.models?.[pick.id] : undefined;
  if (!listed?.length || listed.some((m) => m.id === pick.defaultModel))
    return { providerId: pick.id, model: pick.defaultModel ?? "" };
  const installed = (task === "describe" && listed.find((m) => m.vision)) || listed[0];
  return { providerId: pick.id, model: installed?.id ?? pick.defaultModel ?? "" };
}

export async function setChoice(task: PromptTask, providerId: string, model: string) {
  await llmTaskSet(task, providerId, model);
  set({
    choices: [...state.choices.filter((c) => c.task !== task), { task, providerId, model }],
  });
}

export async function setOverride(id: string, text: string | null) {
  await promptOverrideSet(id, text);
  const rest = Object.fromEntries(Object.entries(state.overrides).filter(([k]) => k !== id));
  set({ overrides: text === null ? rest : { ...rest, [id]: text } });
}

export interface RunHandlers {
  onText: (full: string) => void;
  onDone: (full: string) => void;
  onError: (message: string) => void;
}

/** Streams one prompt-AI action; returns a cancel function. */
export function runAi(action: AiAction, ctx: AiContext, h: RunHandlers): () => void {
  const task = taskOf(action);
  const choice = choiceFor(task);
  if (!choice) {
    h.onError("noProvider");
    return () => undefined;
  }
  const id = crypto.randomUUID();
  let full = "";
  let finished = false;
  const finish = () => {
    finished = true;
  };
  llmChat(
    {
      id,
      providerId: choice.providerId,
      model: choice.model,
      task,
      messages: buildMessages(action, ctx, state.overrides),
      // Room for reasoning models, which spend part of the budget before the answer.
      maxTokens: action === "shots" || action === "characterSuggest" ? 3000 : 2000,
    },
    (e) => {
      if (finished) return;
      if (e.type === "delta") {
        full += e.text;
        h.onText(full);
      } else if (e.type === "done") {
        finish();
        h.onDone(full.trim());
      } else {
        finish();
        h.onError(e.message);
      }
    },
  ).catch((err: unknown) => {
    if (!finished) {
      finish();
      h.onError(String(err));
    }
  });
  return () => {
    if (!finished) void llmCancel(id);
  };
}
