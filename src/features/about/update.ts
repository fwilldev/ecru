import { useSyncExternalStore } from "react";
import { updateCheck, updateInstall, type UpdateInfo } from "../../core";

export type UpdatePhase =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "upToDate" }
  | { kind: "available"; update: UpdateInfo }
  | { kind: "installing" }
  | { kind: "unreachable" }
  | { kind: "failed"; error: string };

// Shared so the startup check feeds both the top bar notice and the Settings section.
let phase: UpdatePhase = { kind: "idle" };
const listeners = new Set<() => void>();
const set = (p: UpdatePhase) => {
  phase = p;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const useUpdatePhase = () => useSyncExternalStore(subscribe, () => phase);

/** Silent mode never shows progress or errors: an unreachable server must not block or nag. */
export function checkForUpdate({ silent = false } = {}) {
  if (!silent) set({ kind: "checking" });
  return updateCheck().then(
    (update) => {
      if (update) set({ kind: "available", update });
      else if (!silent) set({ kind: "upToDate" });
    },
    () => {
      if (!silent) set({ kind: "unreachable" });
    },
  );
}

export function installUpdate() {
  set({ kind: "installing" });
  return updateInstall().catch((err: unknown) => set({ kind: "failed", error: String(err) }));
}
