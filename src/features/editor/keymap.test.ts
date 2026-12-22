// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  SHORTCUTS,
  findShortcut,
  shortcutIds,
  type Platform,
  type ShortcutId,
} from "../../shortcuts/registry";
import { newDocument } from "./document";
import { EdStore, initialState, type ToolId } from "./store";
import {
  HELD,
  applyPercent,
  digitOf,
  holdFor,
  letterOf,
  percentOf,
  toolFor,
  toolsOf,
} from "./tools/keys";

const ids = shortcutIds.filter((id) => id.startsWith("editor.") && !HELD.includes(id));
/** What the browser reports: modifiers as a string of c(trl) m(eta) a(lt) s(hift). */
const ev = (key: string, code: string, mods = "") =>
  new KeyboardEvent("keydown", {
    key,
    code,
    ctrlKey: mods.includes("c"),
    metaKey: mods.includes("m"),
    altKey: mods.includes("a"),
    shiftKey: mods.includes("s"),
  });
type Row = [key: string, code: string, mods: string, want: string];
const table = (os: Platform, rows: Row[]) => {
  for (const [key, code, mods, want] of rows)
    expect(findShortcut(ev(key, code, mods), ids, os), `${os}: ${mods} ${key} (${code})`).toBe(
      `editor.${want}`,
    );
};

/** The same on every layout, `M` = the command key. */
const common = (mod: string): Row[] => [
  ["a", "KeyA", mod, "selectAll"],
  ["d", "KeyD", mod, "deselect"],
  ["D", "KeyD", `${mod}s`, "reselect"],
  ["I", "KeyI", `${mod}s`, "invertSelection"],
  ["j", "KeyJ", mod, "layerViaCopy"],
  ["J", "KeyJ", `${mod}s`, "layerViaCut"],
  ["t", "KeyT", mod, "freeTransform"],
  ["e", "KeyE", mod, "mergeDown"],
  ["E", "KeyE", `${mod}s`, "mergeVisible"],
  ["g", "KeyG", mod, "group"],
  ["G", "KeyG", `${mod}s`, "ungroup"],
  ["g", "KeyG", `${mod}a`, "clip"],
  ["N", "KeyN", `${mod}s`, "newLayer"],
  ["l", "KeyL", mod, "levels"],
  ["m", "KeyM", mod, "curves"],
  ["u", "KeyU", mod, "hsl"],
  ["b", "KeyB", mod, "balance"],
  ["i", "KeyI", mod, "invertColors"],
  ["U", "KeyU", `${mod}s`, "desaturate"],
  ["c", "KeyC", mod, "copy"],
  ["C", "KeyC", `${mod}s`, "copyMerged"],
  ["x", "KeyX", mod, "cut"],
  ["v", "KeyV", mod, "paste"],
  ["0", "Digit0", mod, "fit"],
  ["1", "Digit1", mod, "actualSize"],
  ["r", "KeyR", mod, "rulers"],
  ["Backspace", "Backspace", "a", "fillFg"],
  ["Backspace", "Backspace", mod, "fillBg"],
  ["Backspace", "Backspace", "s", "fillDialog"],
  ["Backspace", "Backspace", "", "deleteLayer"],
  ["F6", "F6", "s", "feather"],
  ["Tab", "Tab", "", "panels"],
  ["x", "KeyX", "", "swapColors"],
  ["d", "KeyD", "", "defaultColors"],
];

describe("Photoshop keys on real keyboards", () => {
  it("US layout, macOS and Windows", () => {
    for (const [os, mod] of [
      ["macos", "m"],
      ["windows", "c"],
    ] as const)
      table(os, [
        ...common(mod),
        ["z", "KeyZ", mod, "undo"],
        ["Z", "KeyZ", `${mod}s`, "redo"],
        ["[", "BracketLeft", "", "brushSmaller"],
        ["]", "BracketRight", "", "brushBigger"],
        ["{", "BracketLeft", "s", "brushSofter"],
        ["}", "BracketRight", "s", "brushHarder"],
        ["[", "BracketLeft", mod, "backward"],
        ["]", "BracketRight", mod, "forward"],
        ["{", "BracketLeft", `${mod}s`, "toBack"],
        ["}", "BracketRight", `${mod}s`, "toFront"],
        ["'", "Quote", mod, "grid"],
        [";", "Semicolon", mod, "guides"],
        ["=", "Equal", mod, "zoomIn"],
        ["+", "Equal", `${mod}s`, "zoomIn"],
        ["-", "Minus", mod, "zoomOut"],
      ]);
  });

  it("German layout, macOS and Windows", () => {
    for (const [os, mod] of [
      ["macos", "m"],
      ["windows", "c"],
    ] as const)
      table(os, [
        ...common(mod),
        // Y and Z are swapped: the character counts, not the place.
        ["z", "KeyY", mod, "undo"],
        ["Z", "KeyY", `${mod}s`, "redo"],
        ["ö", "Semicolon", "", "brushSmaller"],
        ["#", "Backslash", "", "brushBigger"],
        ["Ö", "Semicolon", "s", "brushSofter"],
        ["'", "Backslash", "s", "brushHarder"],
        ["ö", "Semicolon", mod, "backward"],
        ["#", "Backslash", mod, "forward"],
        ["+", "BracketRight", mod, "zoomIn"],
        ["-", "Slash", mod, "zoomOut"],
      ]);
  });

  it("brackets however they are typed on German keys", () => {
    table("macos", [
      ["[", "Digit5", "a", "brushSmaller"],
      ["]", "Digit6", "a", "brushBigger"],
      ["[", "Digit5", "ma", "backward"],
      ["]", "Digit6", "ma", "forward"],
    ]);
    // AltGr arrives as Ctrl + Alt.
    table("windows", [
      ["[", "Digit8", "ca", "brushSmaller"],
      ["]", "Digit9", "ca", "brushBigger"],
    ]);
  });
});

describe("tool letters", () => {
  it("cover Photoshop's tools", () => {
    for (const l of "vmlwqcijbsegotuhz") expect(toolsOf(l), l).not.toEqual([]);
    expect(toolsOf("m")).toEqual(["marquee", "ellipse"]);
    expect(toolsOf("w")).toEqual(["object", "wand"]);
    expect(toolsOf("j")).toEqual(["spot", "remove", "heal"]);
  });

  it("the letter takes the last used tool of its group, Shift the next one", () => {
    expect(toolFor("m", false, "brush", [])).toBe("marquee");
    expect(toolFor("m", false, "brush", ["ellipse", "marquee"])).toBe("ellipse");
    expect(toolFor("m", true, "marquee", [])).toBe("ellipse");
    expect(toolFor("m", true, "ellipse", [])).toBe("marquee");
    expect(toolFor("y", false, "move", [])).toBeUndefined();
    expect(letterOf(ev("M", "KeyM", "s"))).toBe("m");
    expect(letterOf(ev("m", "KeyM", "m"))).toBeNull();
  });
});

describe("held keys", () => {
  const at = (tool: ToolId, space = false) => ({ tool, space, mode: "full" as const });
  it("make a temporary tool, on both platforms", () => {
    expect(holdFor(at("brush"), ev("Meta", "MetaLeft", "m"), "macos")).toBe("move");
    expect(holdFor(at("brush"), ev("Control", "ControlLeft", "c"), "windows")).toBe("move");
    expect(holdFor(at("brush"), ev("Alt", "AltLeft", "a"), "macos")).toBe("eyedropper");
    expect(holdFor(at("brush", true), ev(" ", "Space", "m"), "macos")).toBe("zoom");
    expect(holdFor(at("brush", true), ev(" ", "Space", "a"), "macos")).toBe("zoomOut");
    expect(holdFor(at("brush"), ev("a", "KeyA"), "macos")).toBeNull();
  });
  it("leave alone what has its own meaning", () => {
    // Alt sets the source of the clone stamp; Ctrl + Alt resizes the brush on macOS.
    expect(holdFor(at("clone"), ev("Alt", "AltLeft", "a"), "macos")).toBeNull();
    expect(holdFor(at("brush"), ev("Alt", "AltLeft", "ca"), "macos")).toBeNull();
    expect(holdFor(at("move"), ev("Meta", "MetaLeft", "m"), "macos")).toBeNull();
  });
});

describe("digits", () => {
  it("are tens, 0 is 100, two quick ones are exact", () => {
    expect(percentOf(4, false, 10_000)).toBe(40);
    expect(percentOf(5, false, 10_300)).toBe(45);
    expect(percentOf(0, false, 20_000)).toBe(100);
    expect(percentOf(7, false, 30_000)).toBe(70);
    expect(percentOf(7, false, 32_000)).toBe(70);
  });
  it("are read by place, so Shift works on every layout", () => {
    expect(digitOf(ev("!", "Digit1", "s"))).toBe(1);
    expect(digitOf(ev('"', "Digit2", "s"))).toBe(2);
    expect(digitOf(ev("1", "Digit1", "m"))).toBeNull();
  });
  it("set the brush, else the layer", () => {
    const store = new EdStore(initialState("d", newDocument("a", 10, 10), "full"));
    store.set({ tool: "brush" });
    applyPercent(store, 40, false);
    applyPercent(store, 30, true);
    expect(store.s.brush).toMatchObject({ opacity: 40, flow: 30 });
    store.set({ tool: "move" });
    applyPercent(store, 50, false);
    expect(store.activeLayer()?.opacity).toBe(0.5);
    store.undo();
    expect(store.activeLayer()?.opacity).toBe(1);
  });
});

it("no editor key is taken by two commands", () => {
  const seen = new Map<string, ShortcutId>();
  for (const id of ids) {
    if (SHORTCUTS[id].group === "editorTools") continue;
    expect(seen.get(SHORTCUTS[id].keys), id).toBeUndefined();
    seen.set(SHORTCUTS[id].keys, id);
  }
});
