/**
 * Small preferences of the editor: "Show all compatible models", the last model picked per action
 * (an offer key), the last text style and whether the Editor page's alpha line was dismissed. One
 * app.db setting (`editor.ai`); localStorage in the preview.
 */
import { useSyncExternalStore } from "react";
import { settingSet, settingsGet } from "../../../core";
import { inTauri } from "../../../shell/window-controls";
import type { TextOp } from "../localEdit";
import { cleanText } from "../text/style";

export const AI_PREFS_KEY = "editor.ai";

const TEXT_KEYS = [
  "font",
  "weight",
  "italic",
  "underline",
  "strike",
  "uppercase",
  "small_caps",
  "letter_spacing",
  "h_scale",
  "line_height",
  "align",
] as const satisfies (keyof TextOp)[];
export type TextStyle = Partial<Pick<TextOp, (typeof TEXT_KEYS)[number]>>;

/** The fields of a text worth remembering for the next one. */
export function textStyle(o: object): TextStyle {
  const clean = cleanText({ op: "text", text: "", ...o });
  const align = ["left", "center", "right", "justify"].includes(clean.align ?? "");
  return Object.fromEntries(
    TEXT_KEYS.filter((k) => clean[k] !== undefined && (k !== "align" || align)).map((k) => [
      k,
      clean[k],
    ]),
  );
}

export interface AiPrefs {
  showAll: boolean;
  last: Record<string, string>;
  alphaHidden?: boolean;
  /** Style of the last text, for the next one. */
  text?: TextStyle;
}

export function parseAiPrefs(json: string | null | undefined): AiPrefs {
  try {
    const raw = JSON.parse(json ?? "{}") as Partial<AiPrefs> | null;
    const last = raw?.last && typeof raw.last === "object" ? raw.last : {};
    return {
      showAll: raw?.showAll === true,
      last: Object.fromEntries(Object.entries(last).filter(([, v]) => typeof v === "string")),
      ...(raw?.alphaHidden === true ? { alphaHidden: true } : {}),
      ...(raw?.text && typeof raw.text === "object" ? { text: textStyle(raw.text) } : {}),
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

/** The model picked by hand for an action; "" goes back to Auto. */
export function setLast(action: string, offer: string) {
  const last = { ...prefs.last };
  if (offer) last[action] = offer;
  else Reflect.deleteProperty(last, action);
  setAiPrefs({ last });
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
