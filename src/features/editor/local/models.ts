/**
 * Local editor models (`config/local-models.json`, `src-tauri/src/local_models.rs`): the list with
 * install state, downloads with progress, delete. One shared store so Settings, the prompt bar and
 * the object-select tool show the same state. The browser preview keeps the install state in memory
 * and fakes the download.
 */
import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { inTauri } from "../../../shell/window-controls";
import LIST from "../../../../config/local-models.json";

export type Purpose = "object" | "subject" | "parts" | "depth" | "erase";

export interface LocalModel {
  id: string;
  name: string;
  purpose: Purpose;
  default: boolean;
  source: string;
  licence: string;
  notice: string;
  files: { name: string; url: string; bytes: number; sha256: string }[];
  /** Download size of every file. */
  bytes: number;
  installed: boolean;
}

interface ModelsState {
  list: LocalModel[];
  /** Model id → downloaded bytes while a download runs. */
  progress: Record<string, number>;
  /** Model id → last download error. */
  errors: Record<string, string>;
  dir: string;
}

const bundled = (): LocalModel[] =>
  (LIST.models as Omit<LocalModel, "bytes" | "installed">[]).map((m) => ({
    ...m,
    bytes: m.files.reduce((n, f) => n + f.bytes, 0),
    installed: false,
  }));

let state: ModelsState = { list: bundled(), progress: {}, errors: {}, dir: "" };
const listeners = new Set<() => void>();
const set = (patch: Partial<ModelsState>) => {
  state = { ...state, ...patch };
  for (const l of listeners) l();
};

/** Preview: models "installed" in this session. */
const mockInstalled = new Set<string>();

let loaded: Promise<void> | null = null;
export function loadModels(force = false): Promise<void> {
  if (loaded && !force) return loaded;
  loaded = (async () => {
    if (!inTauri) {
      set({ list: bundled().map((m) => ({ ...m, installed: mockInstalled.has(m.id) })) });
      return;
    }
    const [list, dir] = await Promise.all([
      invoke<LocalModel[]>("local_models_list"),
      invoke<string>("local_models_dir"),
    ]);
    set({ list, dir });
  })();
  return loaded;
}

if (inTauri)
  void listen<{ id: string; done: number; total: number }>("local-model-progress", (e) =>
    set({ progress: { ...state.progress, [e.payload.id]: e.payload.done } }),
  );

export function useLocalModels<T>(pick: (s: ModelsState) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      void loadModels();
      return () => listeners.delete(l);
    },
    () => pick(state),
  );
}

export const modelsState = () => state;
export const localModel = (id: string) => state.list.find((m) => m.id === id);
export const defaultModel = (p: Purpose) =>
  state.list.find((m) => m.purpose === p && m.default) as LocalModel;
export const isInstalled = (id: string) => !!localModel(id)?.installed;

const cancelled = new Set<string>();

/** Downloads `id`; resolves true when installed (false when cancelled or failed). */
export async function downloadModel(id: string): Promise<boolean> {
  if (id in state.progress) return false;
  const without = <T,>(o: Record<string, T>) =>
    Object.fromEntries(Object.entries(o).filter(([k]) => k !== id));
  set({ progress: { ...state.progress, [id]: 0 }, errors: without(state.errors) });
  const done = (error?: string) =>
    set({
      progress: without(state.progress),
      errors: error ? { ...state.errors, [id]: error } : state.errors,
    });
  try {
    if (inTauri) await invoke("local_model_download", { id });
    else await mockDownload(id);
    done();
    await loadModels(true);
    return true;
  } catch (e) {
    const msg = String(e);
    done(msg === "cancelled" ? undefined : msg);
    return false;
  }
}

export async function cancelDownload(id: string) {
  if (inTauri) await invoke("local_model_cancel", { id });
  else cancelled.add(id);
}

export async function deleteModel(id: string) {
  if (inTauri) await invoke("local_model_delete", { id });
  else mockInstalled.delete(id);
  await loadModels(true);
}

async function mockDownload(id: string) {
  const m = localModel(id);
  if (!m) throw new Error("unknown model");
  cancelled.delete(id);
  for (let i = 1; i <= 10; i++) {
    await new Promise((ok) => setTimeout(ok, 60));
    if (cancelled.has(id)) throw new Error("cancelled");
    set({ progress: { ...state.progress, [id]: Math.round((m.bytes * i) / 10) } });
  }
  mockInstalled.add(id);
}

/** `model_missing:<id>` errors from the core name the model to download. */
export function missingModel(e: unknown): string | null {
  const m = /model_missing:([\w.-]+)/.exec(String(e));
  return m?.[1] ?? null;
}
