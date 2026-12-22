// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "vitest";
import en from "../../i18n/en.json";
import { SHORTCUTS, shortcutIds } from "../../shortcuts/registry";
import type { Ctx } from "./actions";
import { COMMANDS, canRun, commandLabel, runCommand, type CommandId } from "./commands";
import { groupLayer, newDocument, type Layer } from "./document";
import { MENUS, shownEntries, stageMenu, type Entry } from "./menus";
import { EdStore, initialState, type EdState } from "./store";
import { rectSel } from "./selection/selection";
import { makeText, setMetrics } from "./text/layer";
import { HELD, toolsOf } from "./tools/keys";

const toasts = vi.hoisted(() => [] as { tone: string; description?: string }[]);
vi.mock("../../components", async (load) => ({
  ...(await load<object>()),
  toast: (t: { tone: string }) => toasts.push(t),
}));

const ids = Object.keys(COMMANDS) as CommandId[];
const text = (key: string) =>
  key.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], en);

const W = 40;
const H = 30;

/** jsdom has no canvas: a 2D context whose drawing does nothing and whose pixels are opaque grey. */
beforeAll(() => {
  setMetrics({ width: (_, s) => s.length * 10, top: () => 8 });
  const pixels = (w: number, h: number) => ({
    width: w,
    height: h,
    data: new Uint8ClampedArray(Math.max(1, w * h) * 4).fill(200),
  });
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    return new Proxy(
      {
        canvas: this,
        getImageData: (_x: number, _y: number, w: number, h: number) => pixels(w, h),
        createImageData: pixels,
        measureText: (s: string) => ({ width: s.length * 10 }),
      } as Record<string, unknown>,
      { get: (o, k) => o[k as string] ?? (() => undefined), set: () => true },
    );
  } as never;
  HTMLCanvasElement.prototype.toBlob = (cb) => cb(new Blob(["x"], { type: "image/png" }));
  vi.stubGlobal(
    "ImageData",
    class {
      data: Uint8ClampedArray;
      width: number;
      constructor(a: Uint8ClampedArray | number, w: number) {
        this.data = typeof a === "number" ? new Uint8ClampedArray(a * w * 4) : a;
        this.width = typeof a === "number" ? a : w;
      }
    },
  );
  vi.stubGlobal("navigator", {
    ...navigator,
    clipboard: { writeText: async () => {}, readText: async () => "x", write: async () => {} },
  });
});

function ctx(patch: Partial<EdState> = {}, layers: Layer[] = []): Ctx {
  const doc = newDocument("a", W, H);
  const canvas = () => Object.assign(document.createElement("canvas"), { width: W, height: H });
  const store = new EdStore({
    ...initialState("d", { ...doc, layers: [...doc.layers, ...layers] }, "full"),
    ...patch,
  });
  const px = new Map<string, HTMLCanvasElement>();
  const pixels = new Proxy(
    {
      canvas: canvas,
      get: (k: string) => px.get(k) ?? canvas(),
      rgba: () => ({ width: W, height: H, data: new Uint8ClampedArray(W * H * 4).fill(200) }),
      sync: async () => {},
    } as Record<string, unknown>,
    { get: (o, k) => o[k as string] ?? (() => undefined) },
  );
  return {
    store,
    pixels: pixels as never,
    comp: { exportCanvas: canvas, thumbnail: canvas } as never,
    name: (k) => k,
  };
}

describe("command table", () => {
  it("every id has a label", () => {
    for (const id of ids) expect(typeof text(commandLabel(id)), id).toBe("string");
  });

  it("every menu shows known commands and labels", () => {
    const walk = (list: Entry[]) => {
      for (const e of list) {
        if (e === "-") continue;
        if (typeof e === "string") expect(COMMANDS[e], e).toBeDefined();
        else if ("label" in e) expect(typeof text(e.label), e.label).toBe("string");
        else if ("sub" in e) {
          expect(typeof text(e.sub), e.sub).toBe("string");
          walk(e.items);
        }
      }
    };
    Object.values(MENUS).forEach(walk);
  });

  it("every editor key is a tool, a held key or a command: no dead keys", () => {
    for (const id of shortcutIds.filter((k) => k.startsWith("editor."))) {
      const name = id.slice(7);
      const ok =
        HELD.includes(id) ||
        name === "liquify" ||
        (toolsOf(SHORTCUTS[id].keys) as string[]).includes(name) ||
        name in COMMANDS;
      expect(ok, id).toBe(true);
    }
  });

  it("every command runs in some state without an error, and says so when it cannot", async () => {
    const sel = rectSel(W, H, { x: 5, y: 5, w: 10, h: 10 });
    const words = makeText({ op: "text", text: "Hi", point: true, size_pct: 10 }, W, H);
    const states: (() => Ctx)[] = [
      () => ctx(),
      () => ctx({ sel }),
      () => ctx({ lastSel: sel }),
      () => ctx({ tool: "crop", crop: { x: 2, y: 2, w: 10, h: 10 } as never }),
      () => ctx({ tool: "brush" }),
      () => ctx({ active: words.id }, [words]),
      // The background is active: it can go up.
      () => {
        const c = ctx({}, [words]);
        c.store.set({ active: c.store.s.doc.layers[0]?.id ?? null });
        return c;
      },
      () => {
        const g = groupLayer("g", [], W, H);
        return ctx({ active: g.id }, [g]);
      },
    ];
    const ran = new Set<CommandId>();
    const never = new Set<CommandId>();
    for (const id of ids) {
      for (const make of states) {
        const c = make();
        if (!canRun(id, c)) continue;
        toasts.length = 0;
        await runCommand(id, c);
        const err = toasts.find((t) => t.tone === "err");
        expect(err?.description, id).toBeUndefined();
        ran.add(id);
      }
      if (!ran.has(id)) never.add(id);
    }
    // These need a mask, a text being typed or a guide; the smoke runs them on a real document.
    expect([...never].sort()).toEqual(
      [
        "applyMask",
        "clearGuides",
        "deleteMask",
        "invertMask",
        "maskEnabled",
        "redo",
        "selectionFromMask",
        "textCopy",
        "textCut",
        "textPaste",
        "textSelectAll",
        "undo",
      ].sort(),
    );
  });
});

describe("context menus", () => {
  it("follow the tool, the layer and the selection", () => {
    const sel = rectSel(W, H, { x: 0, y: 0, w: 5, h: 5 });
    const list = (p: Partial<EdState>) => stageMenu(ctx(p));
    expect(list({ tool: "marquee", sel })).toBe(MENUS.SELECTION_MENU);
    expect(list({ tool: "marquee" })).toBe(MENUS.CANVAS_MENU);
    expect(list({ tool: "crop" })).toBe(MENUS.CROP_MENU);
    expect(list({ tool: "brush" })).toBe("brush");
    expect(list({ tool: "remove" })).toBe("brush");
    expect(list({ tool: "selbrush", sel })).toBe(MENUS.SELECTION_MENU);
    expect(list({ tool: "move" })).toEqual(MENUS.MOVE_MENU);
    expect((list({ tool: "move", sel }) as Entry[])[0]).toBe("deselect");
  });

  it("drop what the mask mode does not have and separators around nothing", () => {
    expect(shownEntries(["-", "selectAll", "-", "newLayer", "-"], "mask", 0)).toEqual([
      "selectAll",
    ]);
    expect(shownEntries(["fit", "-", { layers: true }, "-", "zoomIn"], "full", 0)).toEqual([
      "fit",
      "-",
      "zoomIn",
    ]);
  });
});
