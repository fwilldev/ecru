/**
 * Small preferences of the editor: "Show all compatible models", the last model picked per action
 * (an offer key) and whether the Editor page's alpha line was dismissed. One app.db setting
 * (`editor.ai`); localStorage in the preview.
 */
import { useSyncExternalStore } from "react";
import { settingSet, settingsGet } from "../../../core";
import { inTauri } from "../../../shell/window-controls";

export const AI_PREFS_KEY = "editor.ai";

export interface AiPrefs {
  showAll: boolean;
  last: Record<string, string>;
  alphaHidden?: boolean;
}

export function parseAiPrefs(json: string | null | undefined): AiPrefs {
  try {
    const raw = JSON.parse(json ?? "{}") as Partial<AiPrefs> | null;
    const last = raw?.last && typeof raw.last === "object" ? raw.last : {};
    return {
      showAll: raw?.showAll === true,
      last: Object.fromEntries(Object.entries(last).filter(([, v]) => typeof v === "string")),
      ...(raw?.alphaHidden === true ? { alphaHidden: true } : {}),
    };
  } catch {
    return { showAll: false, last: {} };
  }
}

let prefs: AiPrefs = { showAll: false, last: {} };
let loaded = false;
const listeners = new Set<() => void>();

async function load() {
  loaded = true;
  const json = inTauri
    ? (await settingsGet().catch(() => ({}) as Record<string, string>))[AI_PREFS_KEY]
    : globalThis.localStorage?.getItem(AI_PREFS_KEY);
  prefs = { ...parseAiPrefs(json), ...changed };
  for (const l of listeners) l();
}

/** Set before the stored value arrived: wins over it. */
let changed: Partial<AiPrefs> = {};

export function setAiPrefs(patch: Partial<AiPrefs>) {
  prefs = { ...prefs, ...patch };
  changed = { ...changed, ...patch };
  for (const l of listeners) l();
  const json = JSON.stringify(prefs);
  if (inTauri) void settingSet(AI_PREFS_KEY, json).catch(() => undefined);
  else globalThis.localStorage?.setItem(AI_PREFS_KEY, json);
}

export const aiPrefs = () => prefs;

export function useAiPrefs(): AiPrefs {
  if (!loaded) void load();
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => prefs,
  );
}
