import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ctx } from "../actions";
import { aiPrefs, parseAiPrefs, setAiPrefs } from "../ai/prefs";
import { newDocument, type TextLayer } from "../document";
import { EdStore, initialState } from "../store";
import { makeText, setMetrics } from "./layer";
import { openText, patchChars, selectAround, setCaret, startText, typeText } from "./session";

let store: EdStore;
let c: Ctx;
const texts = () => store.s.doc.layers.filter((l): l is TextLayer => l.kind === "text");
const type = (s: string) => typeText(c, s, s.length, s.length, null);

beforeAll(() => {
  setMetrics({ width: (_, s) => s.length * 10, top: () => 8 });
  vi.stubGlobal("document", { querySelector: () => null });
});
afterAll(() => {
  setMetrics(null);
  vi.unstubAllGlobals();
});
beforeEach(() => {
  const doc = newDocument("a", 1000, 1000);
  store = new EdStore(
    initialState(
      "d",
      {
        ...doc,
        layers: [
          ...doc.layers,
          makeText({ op: "text", text: "Hi there", point: true, size_pct: 10 }, 1000, 1000),
        ],
      },
      "full",
    ),
  );
  c = { store } as Ctx;
});

describe("text session", () => {
  it("is one undo step however much was typed", () => {
    startText(c, [100, 100]);
    for (const s of ["a", "ab", "abc"]) type(s);
    expect(store.s.history).toHaveLength(1);
    store.set({ tool: "move" });
    expect(store.s.textEdit).toBeNull();
    expect(store.s.history).toHaveLength(2);
    store.undo();
    expect(texts()).toHaveLength(1);
  });

  it("leaves nothing behind when nothing was typed", () => {
    const before = store.s.doc;
    startText(c, [100, 100]);
    expect(texts()).toHaveLength(2);
    store.text?.end();
    expect(store.s.doc).toBe(before);
    expect(store.s.history).toHaveLength(1);
  });

  it("undo steps back inside the text first", () => {
    startText(c, [100, 100]);
    type("abc");
    store.undo();
    expect(store.s.textEdit).not.toBeNull();
    expect(texts()[1]?.text.text ?? texts()[0]?.text.text).toBe("");
    store.redo();
    store.text?.end();
    expect(texts().some((l) => l.text.text === "abc")).toBe(true);
  });

  it("an emptied text is deleted as one step, and comes back with undo", () => {
    const id = texts()[0]?.id ?? "";
    openText(c, id);
    type("");
    store.text?.end();
    expect(texts()).toHaveLength(0);
    expect(store.s.history).toHaveLength(2);
    store.undo();
    expect(texts()[0]?.text.text).toBe("Hi there");
  });

  it("another step ends the session first and keeps both", () => {
    startText(c, [100, 100]);
    type("abc");
    store.commit({ ...store.s.doc, seed: 9 }, "x");
    expect(store.s.textEdit).toBeNull();
    expect(store.s.history).toHaveLength(3);
    expect(texts()).toHaveLength(2);
  });

  it("remembers the style of whole texts, not of one word", () => {
    setAiPrefs({ text: {} });
    openText(c, texts()[0]?.id ?? "");
    selectAround(c, 1, false);
    expect(store.s.textEdit).toMatchObject({ start: 0, end: 2 });
    patchChars(c, { italic: true });
    expect(texts()[0]?.text.runs).toEqual([{ start: 0, end: 2, italic: true }]);
    expect(aiPrefs().text).toEqual({});
    setCaret(c, 3);
    patchChars(c, { weight: 300 });
    expect(aiPrefs().text).toEqual({ weight: 300 });
    store.text?.end();
  });

  it("stored preferences drop what is not a text style", () => {
    const json = JSON.stringify({ text: { font: "lora", align: "up", color: "red", weight: -1 } });
    expect(parseAiPrefs(json).text).toEqual({ font: "lora" });
  });
});
