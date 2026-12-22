/**
 * Keys that are more than one combo → one command: tools that share a letter, held keys with their
 * temporary tool, and digits for opacity and flow. Pure parts are tested in `keymap.test.ts`.
 */
import {
  SHORTCUTS,
  platform,
  shortcutIds,
  type KeyLike,
  type Platform,
  type ShortcutId,
} from "../../../shortcuts/registry";
import { updateLayer } from "../document";
import type { EdState, EdStore, ToolId } from "../store";

const NOT_TOOLS = ["editor.cycleTools", "editor.holdMove", "editor.liquify"];

/** Tools of a letter key in Photoshop's order, from the registry. */
export const toolsOf = (letter: string): ToolId[] =>
  shortcutIds
    .filter(
      (id) =>
        SHORTCUTS[id].group === "editorTools" &&
        !NOT_TOOLS.includes(id) &&
        SHORTCUTS[id].keys === letter,
    )
    .map((id) => id.slice(7) as ToolId);

/** The tool a letter picks: the group's last used one; with Shift the next one of the group. */
export function toolFor(
  letter: string,
  shift: boolean,
  now: ToolId,
  used: ToolId[],
  allowed: (t: ToolId) => boolean = () => true,
): ToolId | undefined {
  const group = toolsOf(letter).filter(allowed);
  if (shift && group.includes(now)) return group[(group.indexOf(now) + 1) % group.length];
  return used.find((t) => group.includes(t)) ?? group[0];
}

/** The letter of a bare or shifted letter key, whatever Caps Lock says. */
export const letterOf = (e: KeyLike) =>
  !e.metaKey && !e.ctrlKey && !e.altKey && /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : null;

/** Tools whose Alt is a temporary eyedropper (the others use Alt for something else). */
const PICKS = new Set<ToolId>(["brush", "fill", "gradient"]);
/** Tools that keep their own meaning of the command key. */
const NO_MOVE = new Set<ToolId>(["move", "hand", "zoom", "crop"]);

/** What the held keys make of the current tool. */
export function holdFor(
  s: Pick<EdState, "tool" | "space" | "mode">,
  e: Pick<KeyLike, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  os: Platform = platform,
): EdState["hold"] {
  const mod = os === "macos" ? e.metaKey : e.ctrlKey;
  const other = os === "macos" ? e.ctrlKey : e.metaKey;
  if (other) return null;
  if (s.space) return e.altKey ? "zoomOut" : mod ? "zoom" : null;
  if (s.mode !== "full" || e.shiftKey) return null;
  if (mod && !e.altKey) return NO_MOVE.has(s.tool) ? null : "move";
  if (e.altKey && !mod) return PICKS.has(s.tool) ? "eyedropper" : null;
  return null;
}

/** Two digits within this time are one exact value. */
const PAIR_MS = 900;
let last = { n: -1, at: 0, shift: false };

/** Percent of a digit key: 1 = 10 … 0 = 100; a second digit soon after makes it exact (4, 5 = 45). */
export function percentOf(n: number, shift: boolean, at: number): number {
  const pair = last.n >= 0 && last.shift === shift && at - last.at < PAIR_MS;
  const value = pair ? last.n * 10 + n : n === 0 ? 100 : n * 10;
  last = { n: pair ? -1 : n, at, shift };
  return value;
}

/** The digit of a plain or shifted digit key (its place, as Shift turns it into a symbol). */
export function digitOf(e: KeyLike): number | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  const m = /^(?:Digit|Numpad)([0-9])$/.exec(e.code ?? "");
  return m ? Number(m[1]) : !e.code && /^[0-9]$/.test(e.key) ? Number(e.key) : null;
}

/** Digits: opacity (or strength) of the painting tool, else of the layer; Shift + digits: flow. */
export function applyPercent(store: EdStore, pct: number, flow: boolean) {
  const s = store.s;
  const v = Math.max(1, pct);
  if (s.tool === "brush" || s.tool === "eraser")
    return store.set({ [s.tool]: { ...s[s.tool], [flow ? "flow" : "opacity"]: v } });
  if (flow) return;
  if (s.tool === "clone" || s.tool === "heal")
    return store.set({ retouch: { ...s.retouch, opacity: v } });
  if (["dodge", "burn", "sponge", "blur", "sharpen", "smudge"].includes(s.tool))
    return store.set({ retouch: { ...s.retouch, strength: v } });
  if (s.tool === "liquify") return store.set({ liquify: { ...s.liquify, strength: v } });
  const l = store.activeLayer();
  if (l && s.mode === "full")
    store.commit(
      updateLayer(s.doc, l.id, (x) => ({ ...x, opacity: pct / 100 })),
      "opacity",
      `opacity:${l.id}`,
    );
}

/** The state slice the size and hardness keys change for the current tool; null without a brush. */
export function brushKey(tool: ToolId) {
  if (tool === "brush" || tool === "eraser" || tool === "selbrush" || tool === "liquify")
    return tool;
  if (tool === "spot" || tool === "remove") return "spot" as const;
  return ["clone", "heal", "dodge", "burn", "sponge", "blur", "sharpen", "smudge"].includes(tool)
    ? ("retouch" as const)
    : null;
}

/** Size by about 15 %, hardness by 25 points as in Photoshop. */
export function stepBrush(store: EdStore, what: "size" | "hardness", dir: 1 | -1) {
  const key = brushKey(store.s.tool);
  if (!key) return;
  const b = store.s[key];
  if (what === "size") {
    const next = Math.round(dir > 0 ? b.size * 1.15 + 1 : b.size / 1.15);
    store.set({ [key]: { ...b, size: Math.max(1, Math.min(1000, next)) } });
  } else if ("hardness" in b)
    store.set({
      [key]: { ...b, hardness: Math.max(0, Math.min(100, b.hardness + dir * 25)) },
    });
}

/** Ids handled here or by the stage, not by the command table; the overview lists them. */
export const HELD: readonly ShortcutId[] = [
  "editor.cycleTools",
  "editor.holdMove",
  "editor.holdHand",
  "editor.holdZoomIn",
  "editor.holdZoomOut",
  "editor.holdEyedropper",
  "editor.opacity",
  "editor.flow",
];
