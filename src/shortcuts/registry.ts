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
  | "general"
  | "navigation"
  | "studio"
  | "timeline"
  | "editor"
  | "editorTools"
  | "editorSelection"
  | "editorLayers"
  | "editorView"
  | "editorPainting"
  | "editorText";

export interface Shortcut {
  /** The combo shown everywhere; the first that is tried. */
  keys: string;
  /** Other combos that do the same (other layouts). */
  alt?: string | readonly string[];
  group: ShortcutGroup;
  capture?: boolean;
  fields?: boolean;
}

/** Every shortcut lives here so the palette, tooltips, menus and the `?` overview agree. */
export const SHORTCUTS = {
  palette: { keys: "mod+k", group: "general" },
  // Capture: the image editor stops its keys, the overview opens over it all the same.
  help: { keys: "?", group: "general", capture: true },
  // Capture phase: a focused component that stops the key (image editor, menus) must not swallow it.
  settings: { keys: "mod+,", group: "general", capture: true },
  // Not while typing: text fields keep their own undo.
  undoDelete: { keys: "mod+z", group: "general", fields: false },
  "providers.search": { keys: "/", alt: "mod+f", group: "general" },
  "nav.studio": { keys: "mod+1", group: "navigation" },
  "nav.chat": { keys: "mod+2", group: "navigation" },
  "nav.editor": { keys: "mod+3", group: "navigation" },
  "nav.library": { keys: "mod+4", group: "navigation" },
  "nav.tools": { keys: "mod+5", group: "navigation" },
  "nav.references": { keys: "mod+6", group: "navigation" },
  "nav.templates": { keys: "mod+7", group: "navigation" },
  "nav.loras": { keys: "mod+8", group: "navigation" },
  "nav.models": { keys: "mod+9", group: "navigation" },
  // Also while typing: the message box usually has the focus there.
  "chat.list": { keys: "mod+b", group: "navigation" },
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
  // Image editor: Photoshop's default keys (docs/editor.md, "Keys"). The editor is modal and handles
  // them itself, so they may repeat the app's keys above. Tools that share a letter are a group:
  // the letter picks the one last used, Shift + letter the next one (in this order).
  "editor.move": { keys: "v", group: "editorTools" },
  "editor.marquee": { keys: "m", group: "editorTools" },
  "editor.ellipse": { keys: "m", group: "editorTools" },
  "editor.lasso": { keys: "l", group: "editorTools" },
  "editor.polygon": { keys: "l", group: "editorTools" },
  "editor.object": { keys: "w", group: "editorTools" },
  "editor.wand": { keys: "w", group: "editorTools" },
  // Quick Mask in Photoshop; painting a selection is what it is used for.
  "editor.selbrush": { keys: "q", group: "editorTools" },
  "editor.crop": { keys: "c", group: "editorTools" },
  "editor.eyedropper": { keys: "i", group: "editorTools" },
  "editor.spot": { keys: "j", group: "editorTools" },
  "editor.remove": { keys: "j", group: "editorTools" },
  "editor.heal": { keys: "j", group: "editorTools" },
  "editor.brush": { keys: "b", group: "editorTools" },
  "editor.clone": { keys: "s", group: "editorTools" },
  "editor.eraser": { keys: "e", group: "editorTools" },
  "editor.gradient": { keys: "g", group: "editorTools" },
  "editor.fill": { keys: "g", group: "editorTools" },
  "editor.dodge": { keys: "o", group: "editorTools" },
  "editor.burn": { keys: "o", group: "editorTools" },
  "editor.sponge": { keys: "o", group: "editorTools" },
  "editor.text": { keys: "t", group: "editorTools" },
  "editor.shape": { keys: "u", group: "editorTools" },
  "editor.hand": { keys: "h", group: "editorTools" },
  "editor.zoom": { keys: "z", group: "editorTools" },
  "editor.liquify": { keys: "mod+shift+x", group: "editorTools" },
  "editor.cycleTools": { keys: "shift+a–z", group: "editorTools" },
  "editor.holdMove": { keys: "mod", group: "editorTools" },

  "editor.selectAll": { keys: "mod+a", group: "editorSelection" },
  "editor.deselect": { keys: "mod+d", group: "editorSelection" },
  "editor.reselect": { keys: "mod+shift+d", group: "editorSelection" },
  "editor.invertSelection": { keys: "mod+shift+i", group: "editorSelection" },
  "editor.feather": { keys: "shift+f6", group: "editorSelection" },
  "editor.copy": { keys: "mod+c", group: "editorSelection" },
  "editor.copyMerged": { keys: "mod+shift+c", group: "editorSelection" },
  "editor.cut": { keys: "mod+x", group: "editorSelection" },
  "editor.paste": { keys: "mod+v", group: "editorSelection" },

  "editor.newLayer": { keys: "mod+shift+n", group: "editorLayers" },
  "editor.layerViaCopy": { keys: "mod+j", group: "editorLayers" },
  "editor.layerViaCut": { keys: "mod+shift+j", group: "editorLayers" },
  "editor.freeTransform": { keys: "mod+t", group: "editorLayers" },
  "editor.mergeDown": { keys: "mod+e", group: "editorLayers" },
  "editor.mergeVisible": { keys: "mod+shift+e", group: "editorLayers" },
  "editor.group": { keys: "mod+g", group: "editorLayers" },
  "editor.ungroup": { keys: "mod+shift+g", group: "editorLayers" },
  "editor.clip": { keys: "mod+alt+g", group: "editorLayers" },
  "editor.forward": { keys: "mod+]", alt: "mod+#", group: "editorLayers" },
  "editor.backward": { keys: "mod+[", alt: "mod+ö", group: "editorLayers" },
  "editor.toFront": { keys: "mod+shift+]", alt: "mod+shift+'", group: "editorLayers" },
  "editor.toBack": { keys: "mod+shift+[", alt: "mod+shift+ö", group: "editorLayers" },
  "editor.deleteLayer": { keys: "backspace", alt: "delete", group: "editorLayers" },
  "editor.levels": { keys: "mod+l", group: "editorLayers" },
  "editor.curves": { keys: "mod+m", group: "editorLayers" },
  "editor.hsl": { keys: "mod+u", group: "editorLayers" },
  "editor.balance": { keys: "mod+b", group: "editorLayers" },
  "editor.invertColors": { keys: "mod+i", group: "editorLayers" },
  "editor.desaturate": { keys: "mod+shift+u", group: "editorLayers" },

  "editor.holdHand": { keys: "space", group: "editorView" },
  "editor.holdZoomIn": { keys: "mod+space", group: "editorView" },
  "editor.holdZoomOut": { keys: "alt+space", group: "editorView" },
  "editor.zoomIn": { keys: "mod+=", alt: "mod++", group: "editorView" },
  "editor.zoomOut": { keys: "mod+-", group: "editorView" },
  "editor.fit": { keys: "mod+0", group: "editorView" },
  "editor.actualSize": { keys: "mod+1", alt: "mod+alt+0", group: "editorView" },
  "editor.rulers": { keys: "mod+r", group: "editorView" },
  "editor.grid": { keys: "mod+'", group: "editorView" },
  "editor.guides": { keys: "mod+;", group: "editorView" },
  "editor.snap": { keys: "mod+alt+;", group: "editorView" },
  "editor.panels": { keys: "tab", group: "editorView" },
  "editor.toControls": { keys: "shift+tab", group: "editorView" },
  "editor.compare": { keys: "\\", group: "editorView" },

  // However the brackets are typed (⌥5 / AltGr+8 on German keys), and Ö / # next to Enter there.
  "editor.brushSmaller": { keys: "[", alt: "ö", group: "editorPainting" },
  "editor.brushBigger": { keys: "]", alt: "#", group: "editorPainting" },
  "editor.brushSofter": { keys: "shift+[", alt: "shift+ö", group: "editorPainting" },
  "editor.brushHarder": { keys: "shift+]", alt: "shift+'", group: "editorPainting" },
  "editor.opacity": { keys: "0–9", group: "editorPainting" },
  "editor.flow": { keys: "shift+0–9", group: "editorPainting" },
  "editor.holdEyedropper": { keys: "alt", group: "editorPainting" },
  "editor.swapColors": { keys: "x", group: "editorPainting" },
  "editor.defaultColors": { keys: "d", group: "editorPainting" },
  "editor.fillFg": { keys: "alt+backspace", alt: "alt+delete", group: "editorPainting" },
  "editor.fillBg": { keys: "mod+backspace", alt: "mod+delete", group: "editorPainting" },
  "editor.fillDialog": {
    keys: "shift+backspace",
    alt: ["shift+delete", "shift+f5"],
    group: "editorPainting",
  },

  "editor.undo": { keys: "mod+z", group: "editor" },
  "editor.redo": { keys: "mod+shift+z", alt: "mod+y", group: "editor" },
  "editor.save": { keys: "mod+s", group: "editor" },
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
} as const satisfies Record<string, Shortcut>;

export type ShortcutId = keyof typeof SHORTCUTS;

export const shortcutIds = Object.keys(SHORTCUTS) as ShortcutId[];

/** Every combo of a shortcut, the shown one first. */
export function combos(id: ShortcutId): string[] {
  const { keys, alt }: Shortcut = SHORTCUTS[id];
  return [keys, ...(alt === undefined ? [] : typeof alt === "string" ? [alt] : alt)];
}

const MAC_SYMBOLS: Record<string, string> = {
  mod: "⌘",
  shift: "⇧",
  alt: "⌥",
  ctrl: "⌃",
  enter: "↵",
  escape: "Esc",
  backspace: "⌫",
  delete: "⌦",
  tab: "⇥",
  space: "Space",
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
  delete: "Del",
  tab: "Tab",
  space: "Space",
  arrowleft: "←",
  arrowright: "→",
  arrowup: "↑",
  arrowdown: "↓",
};

/** "mod+shift+z" → its parts; a trailing "+" is the plus key itself. */
const splitKeys = (keys: string) =>
  keys.endsWith("++")
    ? [...keys.slice(0, -2).split("+"), "+"]
    : keys === "+"
      ? ["+"]
      : keys.split("+");

/** Splits a key combo into display parts, e.g. "mod+k" → ["⌘", "K"] on macOS, ["Ctrl", "K"] elsewhere. */
export function keyParts(keys: string, os: Platform = platform): string[] {
  const names = os === "macos" ? MAC_SYMBOLS : PC_NAMES;
  return splitKeys(keys).map(
    (p) => names[p] ?? (p.length === 1 || /^f\d/.test(p) ? p.toUpperCase() : p),
  );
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

const isSymbol = (key: string) => key.length === 1 && !/[a-z0-9]/i.test(key);

/**
 * Whether the event is this combo. A symbol matches as the character the layout reports, however it
 * is typed (⌥5 is "[" on German Mac keys, AltGr+8 on German Windows keys), or by its place on a US
 * keyboard; `exact` leaves the second out.
 */
export function matches(e: KeyLike, keys: string, os: Platform = platform, exact = false): boolean {
  const parts = splitKeys(keys);
  const key = parts.pop() ?? "";
  const want = new Set(parts);
  const mod = want.has("mod");
  const symbol = isSymbol(key);
  const typed = e.key.toLowerCase() === key.toLowerCase();
  // AltGr arrives as Ctrl+Alt on Windows.
  if (symbol && typed && !want.has("alt") && !want.has("shift") && e.altKey) {
    if (os !== "macos" && !mod && e.ctrlKey && !e.metaKey) return true;
    if (os === "macos" && e.metaKey === mod && !e.ctrlKey) return true;
  }
  const meta = os === "macos" ? mod : false;
  const ctrl = os === "macos" ? want.has("ctrl") : mod || want.has("ctrl");
  if (e.metaKey !== meta || e.ctrlKey !== ctrl || e.altKey !== want.has("alt")) return false;
  // Symbols like "?" already imply Shift on most layouts, so for them only a wanted Shift counts.
  if (symbol ? want.has("shift") && !e.shiftKey : e.shiftKey !== want.has("shift")) return false;
  if (/^[0-9]$/.test(key) && e.code) return e.code === `Digit${key}` || e.code === `Numpad${key}`;
  if (typed) return true;
  if (exact) return false;
  // Option on macOS turns letters into symbols ("¬" for alt+l): match those by the physical key.
  if (want.has("alt") && /^[a-z]$/.test(key) && e.code === `Key${key.toUpperCase()}`) return true;
  // Shift + ' stands for the German ⇧#; on other layouts that place is not meant.
  return !!e.code && e.code === PHYSICAL[key] && !(key === "'" && want.has("shift"));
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
  "'": "Quote",
  ";": "Semicolon",
};

/**
 * The shortcut of `ids` an event means. The typed character wins over the place on a US keyboard
 * (⌘+ on German keys sits where US keys have "]"), more modifiers win over fewer (⇧[ over [).
 */
export function findShortcut(
  e: KeyLike,
  ids: readonly ShortcutId[],
  os: Platform = platform,
): ShortcutId | undefined {
  for (const exact of [true, false]) {
    let best: ShortcutId | undefined;
    let most = -1;
    for (const id of ids)
      for (const k of combos(id)) {
        const n = splitKeys(k).length;
        if (n > most && matches(e, k, os, exact)) [best, most] = [id, n];
      }
    if (best) return best;
  }
  return undefined;
}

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
    const entry: Shortcut = SHORTCUTS[id];
    const { keys, capture = false } = entry;
    const typing = keys.includes("+") && entry.fields !== false;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !combos(id).some((k) => matches(e, k))) return;
      if (!typing && isEditable(e.target)) return;
      if (ownsKeys(e)) return;
      e.preventDefault();
      ref.current();
    };
    window.addEventListener("keydown", onKey, capture);
    return () => window.removeEventListener("keydown", onKey, capture);
  }, [id, enabled]);
}
