/**
 * Templates and brand kits for every view (Templates tab, chat mentions, plan cards): loaded once,
 * reloaded after a change here or a chat step (`templates-changed` from the core).
 */
import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { reloadFonts } from "../editor/fonts";
import { brandsList, templatesList, type Brand, type Template } from "./api";

interface State {
  templates: Template[];
  brands: Brand[];
  loaded: boolean;
}

let state: State = { templates: [], brands: [], loaded: false };
const listeners = new Set<() => void>();
let started = false;

/** Loads both lists again from the core. */
export async function reloadTemplates(): Promise<void> {
  const [templates, brands] = await Promise.all([templatesList(), brandsList()]);
  state = { templates, brands, loaded: true };
  listeners.forEach((l) => l());
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  void reloadTemplates().catch(() => undefined);
  if ("__TAURI_INTERNALS__" in window) {
    void listen("templates-changed", () => void reloadTemplates().catch(() => undefined));
    // A plan installed a font from the online catalog.
    void listen("fonts-changed", () => void reloadFonts().catch(() => undefined));
  }
}

export function useTemplateStore(): State {
  start();
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
}

/** For tests and the dev build without the core. */
export function setTemplateStore(next: Partial<State>) {
  state = { ...state, ...next, loaded: true };
  listeners.forEach((l) => l());
}
