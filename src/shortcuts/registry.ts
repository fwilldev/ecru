import { useEffect, useRef } from "react";

export type Platform = "macos" | "windows" | "linux";

export function detectPlatform(ua: string): Platform {
  if (/Mac|iPhone|iPad/.test(ua)) return "macos";
  if (/Windows/.test(ua)) return "windows";
  return "linux";
}

function currentPlatform(): Platform {
  if (typeof navigator === "undefined") return "linux";
  // Dev-only override so browser screenshots can show each platform's window chrome.
  const forced = import.meta.env.DEV
    ? new URLSearchParams(globalThis.location?.search).get("platform")
    : null;
  if (forced === "macos" || forced === "windows" || forced === "linux") return forced;
  return detectPlatform(navigator.userAgent);
}

export const platform: Platform = currentPlatform();

export type ShortcutGroup =
  "general" | "navigation" | "studio" | "timeline" | "editor" | "editorText";

/** Every shortcut lives here so the palette, tooltips, menus and the `?` overview agree. */
export const SHORTCUTS = {
  palette: { keys: "mod+k", group: "general" },
  help: { keys: "?", group: "general" },
  // Capture phase: a focused component that stops the key (image editor, menus) must not swallow it.
  settings: { keys: "mod+,", group: "general", capture: true },
  // Not while typing: text fields keep their own undo.
  undoDelete: { keys: "mod+z", group: "general", fields: false },
  "providers.search": { keys: "/", alt: "mod+f", group: "general" },
  "nav.studio": { keys: "mod+1", group: "navigation" },
  "nav.library": { keys: "mod+2", group: "navigation" },
  "nav.tools": { keys: "mod+3", group: "navigation" },
  "nav.references": { keys: "mod+4", group: "navigation" },
  "nav.loras": { keys: "mod+5", group: "navigation" },
  "nav.chat": { keys: "mod+6", group: "navigation" },
  "nav.templates": { keys: "mod+7", group: "navigation" },
  "nav.models": { keys: "mod+8", group: "navigation" },
  "nav.editor": { keys: "mod+9", group: "navigation" },
  generate: { keys: "mod+enter", group: "studio" },
  "composer.toggle": { keys: "[", group: "studio" },
  "asset.inspect": { keys: "i", group: "studio" },
  "asset.useAsRef": { keys: "r", group: "studio" },
  "asset.adjust": { keys: "e", group: "studio" },
  "asset.close": { keys: "escape", group: "studio" },
  "asset.openInStudio": { keys: "o", group: "studio" },
  "timeline.prev": { keys: "arrowleft", group: "timeline" },
  "timeline.next": { keys: "arrowright", group: "timeline" },
  "timeline.up": { keys: "arrowup", group: "timeline" },
  "timeline.down": { keys: "arrowdown", group: "timeline" },
  // "+" is its own key on many layouts, "=" is the unshifted one on US layouts.
  "timeline.zoomIn": { keys: "=", alt: "+", group: "timeline" },
  "timeline.zoomOut": { keys: "-", group: "timeline" },
  "timeline.fit": { keys: "shift+1", group: "timeline" },
  "timeline.zoomSelection": { keys: "shift+2", group: "timeline" },
  "timeline.legend": { keys: "l", group: "timeline" },
  // "," and "." are unshifted on both US and German layouts.
  "timeline.timeIn": { keys: ".", group: "timeline" },
  "timeline.timeOut": { keys: ",", group: "timeline" },
  // Image editor (handled by the editor itself while it is open). Photoshop's keys where they do not
  // collide with the ones above: eraser, eyedropper, lasso and brush size move to a modified key.
  "editor.move": { keys: "v", group: "editor" },
  "editor.marquee": { keys: "m", group: "editor" },
  "editor.ellipse": { keys: "shift+m", group: "editor" },
  "editor.lasso": { keys: "shift+l", group: "editor" },
  "editor.polygon": { keys: "alt+l", group: "editor" },
  "editor.wand": { keys: "w", group: "editor" },
  "editor.object": { keys: "shift+w", group: "editor" },
  "editor.selbrush": { keys: "q", group: "editor" },
  "editor.crop": { keys: "c", group: "editor" },
  "editor.eyedropper": { keys: "shift+i", group: "editor" },
  "editor.brush": { keys: "b", group: "editor" },
  "editor.eraser": { keys: "shift+e", group: "editor" },
  "editor.fill": { keys: "g", group: "editor" },
  "editor.gradient": { keys: "shift+g", group: "editor" },
  "editor.text": { keys: "t", group: "editor" },
  "editor.shape": { keys: "u", group: "editor" },
  "editor.hand": { keys: "h", group: "editor" },
  "editor.zoom": { keys: "z", group: "editor" },
  "editor.brushSmaller": { keys: "alt+[", group: "editor" },
  "editor.brushBigger": { keys: "alt+]", group: "editor" },
  "editor.swapColors": { keys: "x", group: "editor" },
  "editor.defaultColors": { keys: "d", group: "editor" },
  "editor.redo": { keys: "mod+shift+z", group: "editor" },
  "editor.selectAll": { keys: "mod+a", group: "editor" },
  "editor.deselect": { keys: "mod+d", group: "editor" },
  "editor.invertSelection": { keys: "mod+shift+i", group: "editor" },
  "editor.newLayer": { keys: "mod+shift+n", group: "editor" },
  "editor.duplicate": { keys: "mod+j", group: "editor" },
  "editor.mergeDown": { keys: "mod+e", group: "editor" },
  "editor.group": { keys: "mod+g", group: "editor" },
  "editor.ungroup": { keys: "mod+shift+g", group: "editor" },
  "editor.deleteLayer": { keys: "backspace", alt: "delete", group: "editor" },
  "editor.zoomIn": { keys: "mod+=", alt: "mod++", group: "editor" },
  "editor.zoomOut": { keys: "mod+-", group: "editor" },
  "editor.fit": { keys: "mod+0", group: "editor" },
  "editor.actualSize": { keys: "mod+alt+0", group: "editor" },
  "editor.compare": { keys: "\\", group: "editor" },
  "editor.save": { keys: "mod+s", group: "editor" },
  "editor.clone": { keys: "s", group: "editor" },
  "editor.heal": { keys: "j", group: "editor" },
  "editor.dodge": { keys: "shift+o", group: "editor" },
  "editor.blur": { keys: "shift+r", group: "editor" },
  "editor.liquify": { keys: "mod+shift+x", group: "editor" },
  "editor.rulers": { keys: "mod+r", group: "editor" },
  "editor.grid": { keys: "mod+'", group: "editor" },
  "editor.guides": { keys: "mod+;", group: "editor" },
  "editor.snap": { keys: "mod+alt+;", group: "editor" },
  "editor.export": { keys: "mod+alt+shift+w", group: "editor" },
  // While typing on the canvas (`features/editor/text/TextInput.tsx`).
  "editorText.commit": { keys: "mod+enter", alt: "escape", group: "editorText" },
  "editorText.bold": { keys: "mod+b", group: "editorText" },
  "editorText.italic": { keys: "mod+i", group: "editorText" },
  "editorText.underline": { keys: "mod+u", group: "editorText" },
  "editorText.smaller": { keys: "mod+shift+<", group: "editorText" },
  "editorText.bigger": { keys: "mod+shift+>", group: "editorText" },
  "editorText.tighter": { keys: "alt+arrowleft", group: "editorText" },
  "editorText.looser": { keys: "alt+arrowright", group: "editorText" },
  "editorText.alignLeft": { keys: "mod+shift+l", group: "editorText" },
  "editorText.alignCenter": { keys: "mod+shift+c", group: "editorText" },
  "editorText.alignRight": { keys: "mod+shift+r", group: "editorText" },
} as const satisfies Record<
  string,
  { keys: string; alt?: string; group: ShortcutGroup; capture?: boolean; fields?: boolean }
>;

export type ShortcutId = keyof typeof SHORTCUTS;

export const shortcutIds = Object.keys(SHORTCUTS) as ShortcutId[];

const MAC_SYMBOLS: Record<string, string> = {
  mod: "⌘",
  shift: "⇧",
  alt: "⌥",
  ctrl: "⌃",
  enter: "↵",
  escape: "Esc",
  backspace: "⌫",
  arrowleft: "←",
  arrowright: "→",
  arrowup: "↑",
  arrowdown: "↓",
};

const PC_NAMES: Record<string, string> = {
  mod: "Ctrl",
  shift: "Shift",
  alt: "Alt",
  ctrl: "Ctrl",
  enter: "Enter",
  escape: "Esc",
  backspace: "Backspace",
  arrowleft: "←",
  arrowright: "→",
  arrowup: "↑",
  arrowdown: "↓",
};

/** Splits a key combo into display parts, e.g. "mod+k" → ["⌘", "K"] on macOS, ["Ctrl", "K"] elsewhere. */
export function keyParts(keys: string, os: Platform = platform): string[] {
  const names = os === "macos" ? MAC_SYMBOLS : PC_NAMES;
  return keys.split("+").map((p) => names[p] ?? (p.length === 1 ? p.toUpperCase() : p));
}

export interface KeyLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  /** Physical key; digits match on it because Shift turns "1" into "!" on most layouts. */
  code?: string;
}

export function matches(e: KeyLike, keys: string, os: Platform = platform): boolean {
  const parts = keys.split("+");
  const key = parts.pop() ?? "";
  const want = new Set(parts);
  const mod = want.has("mod");
  const meta = os === "macos" ? mod : false;
  const ctrl = os === "macos" ? want.has("ctrl") : mod || want.has("ctrl");
  if (e.metaKey !== meta || e.ctrlKey !== ctrl || e.altKey !== want.has("alt")) return false;
  // Symbols like "?" already imply Shift on most layouts, so Shift only counts for letters, digits and named keys.
  const symbol = key.length === 1 && !/[a-z0-9]/i.test(key);
  if (!symbol && e.shiftKey !== want.has("shift")) return false;
  if (/^[0-9]$/.test(key) && e.code) return e.code === `Digit${key}`;
  // Option on macOS turns letters into symbols ("¬" for alt+l): match those by the physical key.
  const altLetter = want.has("alt") && /^[a-z]$/.test(key) && e.code === `Key${key.toUpperCase()}`;
  return (
    e.key.toLowerCase() === key.toLowerCase() || (!!e.code && e.code === PHYSICAL[key]) || altLetter
  );
}

/**
 * Physical key of punctuation, so a combo still fires when a layout or a held modifier reports
 * another character for it (e.g. Cmd+, reported as ";" or "<" on some layouts).
 */
const PHYSICAL: Record<string, string> = {
  ",": "Comma",
  ".": "Period",
  "[": "BracketLeft",
  "]": "BracketRight",
  "0": "Digit0",
  "'": "Quote",
  ";": "Semicolon",
};

/** Text on the canvas has its own keys, some on the keys of app-wide combos (⌘⇧< is ⌘⇧,). */
const ownsKeys = (e: KeyboardEvent) =>
  e.shiftKey && e.target instanceof HTMLElement && e.target.dataset.canvasText !== undefined;

export function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}

/**
 * Runs `handler` when the shortcut fires. Modifier-less shortcuts (and those with `fields: false`)
 * never fire while typing.
 */
export function useShortcut(id: ShortcutId, handler: () => void, enabled = true) {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    if (!enabled) return;
    const entry: { keys: string; alt?: string; capture?: boolean; fields?: boolean } =
      SHORTCUTS[id];
    const { keys, alt, capture = false } = entry;
    const typing = keys.includes("+") && entry.fields !== false;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(matches(e, keys) || (alt && matches(e, alt)))) return;
      if (!typing && isEditable(e.target)) return;
      if (ownsKeys(e)) return;
      e.preventDefault();
      ref.current();
    };
    window.addEventListener("keydown", onKey, capture);
    return () => window.removeEventListener("keydown", onKey, capture);
  }, [id, enabled]);
}
