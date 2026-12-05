// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import en from "../i18n/en.json";
import {
  SHORTCUTS,
  detectPlatform,
  keyParts,
  matches,
  shortcutIds,
  useShortcut,
  type KeyLike,
} from "./registry";

const ev = (key: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("shortcut registry", () => {
  it("detects the platform from the user agent", () => {
    expect(detectPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)")).toBe("macos");
    expect(detectPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("windows");
    expect(detectPlatform("Mozilla/5.0 (X11; Linux x86_64)")).toBe("linux");
  });

  it("formats keys per platform", () => {
    expect(keyParts("mod+k", "macos")).toEqual(["⌘", "K"]);
    expect(keyParts("mod+k", "windows")).toEqual(["Ctrl", "K"]);
    expect(keyParts("mod+shift+enter", "linux")).toEqual(["Ctrl", "Shift", "Enter"]);
    expect(keyParts("?", "macos")).toEqual(["?"]);
  });

  it("maps mod to Cmd on macOS and Ctrl elsewhere", () => {
    expect(matches(ev("k", { metaKey: true }), "mod+k", "macos")).toBe(true);
    expect(matches(ev("k", { ctrlKey: true }), "mod+k", "macos")).toBe(false);
    expect(matches(ev("k", { ctrlKey: true }), "mod+k", "windows")).toBe(true);
    expect(matches(ev("k", { metaKey: true }), "mod+k", "windows")).toBe(false);
  });

  it("requires the exact modifier set", () => {
    expect(matches(ev("k", { metaKey: true, shiftKey: true }), "mod+k", "macos")).toBe(false);
    expect(matches(ev("k"), "mod+k", "macos")).toBe(false);
    expect(matches(ev("K", { metaKey: true }), "mod+k", "macos")).toBe(true);
  });

  it("matches symbol keys regardless of the Shift needed to type them", () => {
    expect(matches(ev("?", { shiftKey: true }), "?", "macos")).toBe(true);
    expect(matches(ev("?", { metaKey: true }), "?", "macos")).toBe(false);
  });

  it("matches digits on the physical key so Shift+1 works on every layout", () => {
    expect(matches(ev("!", { shiftKey: true, code: "Digit1" }), "shift+1", "macos")).toBe(true);
    expect(matches(ev("1", { code: "Digit1" }), "shift+1", "macos")).toBe(false);
  });

  it("has a translated label for every shortcut", () => {
    const labels = en.shortcuts.actions as Record<string, unknown>;
    for (const id of shortcutIds) {
      const label = id
        .split(".")
        .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], labels);
      expect(typeof label, id).toBe("string");
    }
  });

  it("has no duplicate key combos", () => {
    const combos = Object.values(SHORTCUTS).map((s) => s.keys);
    expect(new Set(combos).size).toBe(combos.length);
  });

  it("fires the handler on keydown but not for bare keys while typing", () => {
    const handler = vi.fn();
    renderHook(() => useShortcut("help", handler));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "?", shiftKey: true }));
    expect(handler).toHaveBeenCalledTimes(1);

    const input = document.createElement("input");
    document.body.append(input);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "?", shiftKey: true, bubbles: true }));
    expect(handler).toHaveBeenCalledTimes(1);
    input.remove();
  });
});
