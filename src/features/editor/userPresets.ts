/**
 * The user's own presets: adjustment settings and AI action settings (prompt and options; a model is
 * remembered only as a preference and skipped when it is not available). Stored as one app.db setting
 * (`editor.presets`); the browser preview keeps them in localStorage.
 */
import { useSyncExternalStore } from "react";
import { settingSet, settingsGet } from "../../core";
import { inTauri } from "../../shell/window-controls";
import { parseAdjustment, type Adjustment } from "./adjustments";
import { newId } from "./document";

export const PRESETS_KEY = "editor.presets";

export interface AdjustPreset {
  id: string;
  kind: "adjust";
  name: string;
  adjust: Adjustment;
}

export interface AiPreset {
  id: string;
  kind: "ai";
  name: string;
  action: string;
  prompt: string;
  count: number;
  strength: number;
  /** Preferred offer (`offerKey`); optional, never required. */
  model?: string;
}

export type UserPreset = AdjustPreset | AiPreset;

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Reads the stored list; drops what does not parse (LUTs are never presets: they need a file). */
export function parsePresets(json: string | null | undefined): UserPreset[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: UserPreset[] = [];
  for (const p of raw) {
    if (!isObj(p) || typeof p.name !== "string" || !p.name.trim()) continue;
    const id = typeof p.id === "string" && p.id ? p.id : newId();
    const name = p.name.slice(0, 80);
    if (p.kind === "adjust") {
      const adjust = parseAdjustment(p.adjust);
      if (adjust && adjust.type !== "lut") out.push({ id, kind: "adjust", name, adjust });
    } else if (p.kind === "ai" && typeof p.action === "string") {
      out.push({
        id,
        kind: "ai",
        name,
        action: p.action,
        prompt: typeof p.prompt === "string" ? p.prompt.slice(0, 4000) : "",
        count: Math.min(4, Math.max(1, Math.round(Number(p.count) || 1))),
        strength: Math.min(100, Math.max(0, Number(p.strength) || 30)),
        ...(typeof p.model === "string" && p.model ? { model: p.model } : {}),
      });
    }
  }
  return out;
}

let list: UserPreset[] = [];
let loaded = false;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

async function load() {
  loaded = true;
  const json = inTauri
    ? (await settingsGet().catch(() => ({}) as Record<string, string>))[PRESETS_KEY]
    : globalThis.localStorage?.getItem(PRESETS_KEY);
  list = parsePresets(json);
  emit();
}

async function save(next: UserPreset[]) {
  list = next;
  emit();
  const json = JSON.stringify(next);
  if (inTauri) await settingSet(PRESETS_KEY, json);
  else globalThis.localStorage?.setItem(PRESETS_KEY, json);
}

export function useUserPresets(): UserPreset[] {
  if (!loaded) void load();
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => list,
  );
}

export const addPreset = (p: Omit<AdjustPreset, "id"> | Omit<AiPreset, "id">) =>
  save([...list, { ...p, id: newId() } as UserPreset]);

export const removePreset = (id: string) => save(list.filter((p) => p.id !== id));
