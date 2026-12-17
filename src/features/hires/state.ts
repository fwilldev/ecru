/** Hires UI state: the last values (app.db), the Composer toggle and the dialog's source asset. */
import { useSyncExternalStore } from "react";
import { localUpscaleAvailable, settingSet, settingsGet } from "../../core";
import { inTauri } from "../../shell/window-controls";
import {
  DEFAULT_HIRES,
  SETTING_HIRES,
  SETTING_HIRES_COMPOSER,
  readSettings,
  type HiresSettings,
} from "./hires";

interface HiresState {
  settings: HiresSettings;
  /** Composer: hires after every generation. */
  composer: boolean;
  /** Asset the Hires dialog works on. */
  dialog: string | null;
  /** The bundled Real-ESRGAN runs here (the browser preview pretends it does). */
  localUpscale: boolean;
  loaded: boolean;
}

let state: HiresState = {
  settings: DEFAULT_HIRES,
  composer: false,
  dialog: null,
  localUpscale: !inTauri,
  loaded: false,
};
const listeners = new Set<() => void>();
const set = (patch: Partial<HiresState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const useHires = <T>(sel: (s: HiresState) => T): T =>
  useSyncExternalStore(subscribe, () => sel(state));
export const hiresState = () => state;

export async function loadHires() {
  if (state.loaded || !inTauri) return;
  const [s, local] = await Promise.all([
    settingsGet().catch(() => ({}) as Record<string, string>),
    localUpscaleAvailable().catch(() => false),
  ]);
  set({
    settings: readSettings(s[SETTING_HIRES]),
    composer: s[SETTING_HIRES_COMPOSER] === "true",
    localUpscale: local,
    loaded: true,
  });
}

export function setHiresSettings(patch: Partial<HiresSettings>) {
  set({ settings: { ...state.settings, ...patch } });
  if (inTauri)
    void settingSet(SETTING_HIRES, JSON.stringify(state.settings)).catch(() => undefined);
}

export function setHiresComposer(on: boolean) {
  set({ composer: on });
  if (inTauri) void settingSet(SETTING_HIRES_COMPOSER, String(on)).catch(() => undefined);
}

export const openHires = (assetId: string) => set({ dialog: assetId });
export const closeHires = () => set({ dialog: null });
