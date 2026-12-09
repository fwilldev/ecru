import { useSyncExternalStore } from "react";

/** App-wide dialogs any part of the UI can open: the shortcut overview and Help (at a FAQ entry). */
interface Overlays {
  shortcuts: boolean;
  help: boolean;
  faq: string | null;
}

let state: Overlays = { shortcuts: false, help: false, faq: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<Overlays>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

export const useOverlays = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );

export const setShortcutsOpen = (shortcuts: boolean) => set({ shortcuts });
export const openHelp = (faq: string | null = null) => set({ help: true, faq });
export const setHelpOpen = (help: boolean) => set({ help });
