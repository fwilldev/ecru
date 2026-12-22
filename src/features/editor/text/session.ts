/**
 * Typing on the canvas. A session shows every change at once but is one undo step: the document in
 * the store is ahead of the history until the session ends. Its own undo works while typing.
 */
import type { Ctx } from "../actions";
import {
  findLayer,
  insertAbove,
  removeLayers,
  updateLayer,
  type Layer,
  type TextLayer,
} from "../document";
import type { CharLook, TextOp } from "../localEdit";
import { aiPrefs, setAiPrefs, textStyle } from "../ai/prefs";
import type { TextEdit } from "../store";
import { DEFAULT_STYLE, applyStyle, pieces, retype, type CharStyle } from "./style";
import { canvasToFrame, editText, hugText, layoutOf, makeText, whenReady } from "./layer";

type Pt = [number, number];
interface Step {
  layer: TextLayer;
  start: number;
  end: number;
}

/** Changes of one kind closer together than this are one step of the text's own undo. */
const JOIN_MS = 700;

const visible = () => {
  const r = document.querySelector(".edp-stage")?.getBoundingClientRect();
  return { w: r?.width ?? 800, h: r?.height ?? 600 };
};

/** Size of a new text in canvas pixels: the chosen one, else about a twentieth of what is visible. */
export function newTextSize(c: Ctx): number {
  const s = c.store.s;
  if (s.textSize) return s.textSize;
  const box = visible();
  const w = Math.min(s.doc.width, box.w / s.view.zoom);
  const h = Math.min(s.doc.height, box.h / s.view.zoom);
  return Math.max(4, Math.round(Math.min(h, w) * 0.06));
}

/** The style a new text starts with (the options bar shows it before the click). */
export function newTextOp(c: Ctx): TextOp {
  const s = c.store.s;
  return {
    op: "text",
    text: "",
    font: DEFAULT_STYLE.font,
    weight: DEFAULT_STYLE.weight,
    align: "left",
    ...aiPrefs().text,
    size_pct: (newTextSize(c) / s.doc.height) * 100,
    color: s.fg,
  };
}

/** Starts an empty text: point text with its baseline at `at`, or a box when `box` is given. */
export function startText(c: Ctx, at: Pt, box?: { x: number; y: number; w: number; h: number }) {
  const { width: W, height: H } = c.store.s.doc;
  const o = newTextOp(c);
  const size = newTextSize(c);
  whenReady(o, () => {
    let l: TextLayer;
    if (box)
      l = makeText(
        {
          ...o,
          // At least one letter wide and one line high.
          box_w_pct: (Math.max(box.w, size) / W) * 100,
          box_h_pct: (Math.max(box.h, size * 1.3) / H) * 100,
          x_pct: ((box.x + box.w / 2) / W) * 100,
          y_pct: ((box.y + box.h / 2) / H) * 100,
        },
        W,
        H,
      );
    else {
      if (o.align === "justify") o.align = "left";
      l = makeText({ ...o, point: true }, W, H, at);
    }
    begin(c, l, true, 0, 0);
  });
}

/** Edits an existing text layer with the caret at canvas point `at`, or with all selected. */
export function openText(c: Ctx, id: string, at?: Pt) {
  const l = findLayer(c.store.s.doc.layers, id);
  if (l?.kind !== "text" || l.locked) return;
  whenReady(l.text, () => {
    if (at) {
      const i = indexAt(l, at);
      begin(c, l, false, i, i);
    } else begin(c, l, false, 0, hugText(l).text.text.length);
  });
}

/** The caret position nearest to a canvas point. */
export function indexAt(l: TextLayer, p: Pt) {
  const tight = hugText(l);
  return layoutOf(tight).indexAt(...canvasToFrame(tight, p));
}

/** Selects the word (or, with `line`, the paragraph) around `i`. */
export function selectAround(c: Ctx, i: number, line: boolean) {
  const text = editing(c)?.l.text.text ?? "";
  const kind = (ch: string | undefined) =>
    ch === undefined || ch === "\n"
      ? 0
      : line
        ? 1
        : /\s/.test(ch)
          ? 2
          : /[\p{L}\p{N}_'’]/u.test(ch)
            ? 3
            : 4;
  const on = kind(text[i]) || kind(text[i - 1]);
  let [a, b] = [i, i];
  while (a > 0 && kind(text[a - 1]) === on) a--;
  while (b < text.length && kind(text[b]) === on) b++;
  setCaret(c, a, b);
}

function begin(c: Ctx, from: TextLayer, fresh: boolean, start: number, end: number) {
  const store = c.store;
  store.text?.end();
  const layer = hugText(from);
  const s = store.s;
  const base = s.doc;
  const before = { picked: s.picked, active: s.active };
  const id = layer.id;
  const undone: Step[] = [];
  const steps: Step[] = [];
  let joined: { kind: string; at: number } | null = null;

  const now = (): Step | null => {
    const l = findLayer(store.s.doc.layers, id);
    const e = store.s.textEdit;
    return l?.kind === "text" && e ? { layer: l, start: e.start, end: e.end } : null;
  };
  const show = (st: Step) =>
    store.set({
      doc: updateLayer(store.s.doc, id, () => st.layer),
      textEdit: { id, start: st.start, end: st.end, back: false, composing: null },
    });
  const travel = (from: Step[], to: Step[]) => {
    const step = from.pop();
    const cur = now();
    if (!step || !cur) return;
    to.push(cur);
    joined = null;
    show(step);
  };

  live = {
    change(next, edit, kind) {
      const cur = now();
      if (!cur) return;
      if (next !== cur.layer) {
        const t = performance.now();
        if (joined?.kind !== kind || t - joined.at > JOIN_MS) steps.push(cur);
        joined = { kind, at: t };
        undone.length = 0;
      } else joined = null;
      store.set({
        ...(next === cur.layer ? {} : { doc: updateLayer(store.s.doc, id, () => next) }),
        textEdit: { ...(store.s.textEdit as TextEdit), ...edit },
      });
    },
  };
  store.set({
    tool: "text",
    crop: null,
    doc: fresh ? insertAbove(base, layer, s.active) : updateLayer(base, from.id, () => layer),
    picked: [id],
    active: id,
    target: "content",
    textEdit: { id, start, end, back: false, composing: null },
  });
  store.text = {
    undo: () => travel(steps, undone),
    redo: () => travel(undone, steps),
    end() {
      store.text = null;
      live = null;
      const cur = store.s.doc;
      const l = findLayer(cur.layers, id);
      const off = { textEdit: null };
      if (l?.kind !== "text" || !l.text.text.trim()) {
        if (fresh) store.set({ doc: base, ...before, ...off });
        else {
          store.set({ doc: base, ...off });
          const doc = removeLayers(base, [id]);
          const top = doc.layers[doc.layers.length - 1]?.id ?? null;
          store.commit(doc, "delete", null, { picked: top ? [top] : [], active: top });
        }
      } else if (!fresh && l === layer) store.set({ doc: base, ...off });
      else store.commit(cur, "text", null, off);
    },
  };
}

/** The running session's way to change its layer (there is one editor at a time). */
let live: {
  change: (l: TextLayer, edit: Partial<TextEdit>, kind: string) => void;
} | null = null;

/** Selection or composition only. */
export function setCaret(c: Ctx, start: number, end = start, back = false) {
  const e = c.store.s.textEdit;
  if (e && (e.start !== start || e.end !== end || e.back !== back))
    c.store.set({ textEdit: { ...e, start, end, back } });
}

const editing = (c: Ctx) => {
  const e = c.store.s.textEdit;
  const l = e && findLayer(c.store.s.doc.layers, e.id);
  return l?.kind === "text" ? { e, l } : null;
};

/** The input field's new content after typing, pasting or composing. */
export function typeText(
  c: Ctx,
  value: string,
  start: number,
  end: number,
  composing: TextEdit["composing"],
) {
  const cur = editing(c);
  if (!cur) return;
  const next = editText(cur.l, (o) => (value === o.text ? o : retype(o, value, end)));
  const kind = composing || value.length > cur.l.text.text.length ? "type" : "erase";
  live?.change(next, { start, end, back: false, composing }, /\s$/.test(value) ? `${kind} ` : kind);
  // Characters outside the loaded part of a font: measure again once they are there.
  whenReady(next.text, () => {
    const l = editing(c)?.l;
    if (l === next) return refresh(c, l);
  });
}

/** Lays the edited text out again with the fonts that are there now. */
function refresh(c: Ctx, l: TextLayer) {
  const again = editText(l, (o) => ({ ...o }));
  if (JSON.stringify(again.block) !== JSON.stringify(l.block))
    c.store.set({ doc: updateLayer(c.store.s.doc, l.id, () => again) });
}

/** The text layer the options bar and the panel work on. */
export function textTarget(c: Ctx): TextLayer | null {
  const s = c.store.s;
  const l: Layer | null = findLayer(s.doc.layers, s.textEdit?.id ?? s.active);
  return l?.kind === "text" ? l : null;
}

/** The selected characters while typing; an empty range means the whole text. */
export function textRange(c: Ctx): [number, number] {
  const e = c.store.s.textEdit;
  return e && e.end > e.start ? [e.start, e.end] : [0, 0];
}

/** Any change of the target layer: live while typing, else an undo step (`key` folds a drag). */
export function patchLayer(c: Ctx, fn: (l: TextLayer) => TextLayer, key: string | null = null) {
  const id = textTarget(c)?.id;
  const run = () => {
    const l = findLayer(c.store.s.doc.layers, id ?? null);
    if (l?.kind !== "text" || l.locked) return;
    const next = fn(l);
    if (next === l) return;
    // The fonts of the new style may still be on their way.
    whenReady(next.text, () => {
      const cur = findLayer(c.store.s.doc.layers, l.id);
      if (cur?.kind !== "text") return;
      const done = cur === l && settledAt(next) ? next : fn(cur);
      if (editing(c)?.l.id === l.id) live?.change(done, {}, key ?? `patch${Math.random()}`);
      else
        c.store.commit(
          updateLayer(c.store.s.doc, l.id, () => done),
          "text",
          key && `${key}:${l.id}`,
        );
    });
  };
  const l = textTarget(c);
  if (l) whenReady(l.text, run);
}
/** The block was measured with the fonts that are there now. */
const settledAt = (l: TextLayer) =>
  !l.block || JSON.stringify(layoutOf(l).block) === JSON.stringify(l.block);

/** Character style of the selection (or the whole text), or of the next new text. */
export function patchChars(
  c: Ctx,
  patch: CharLook | ((s: CharStyle) => CharLook),
  key: string | null = null,
) {
  const l = textTarget(c);
  if (l) {
    const [a, b] = textRange(c);
    patchLayer(c, (x) => editText(x, (o) => applyStyle(o, a, b, patch)), key);
    if (typeof patch !== "function" && patch.size_pct)
      c.store.set({ textSize: (patch.size_pct * l.frame.h) / 100 });
  } else if (typeof patch !== "function") {
    if (patch.size_pct) c.store.set({ textSize: (patch.size_pct * c.store.s.doc.height) / 100 });
    if (patch.color) c.store.set({ fg: patch.color });
  }
  // One word made italic is not the style of the next text.
  const [a, b] = textRange(c);
  if (typeof patch !== "function" && a === b) remember(patch);
}

/** Paragraph and box fields of the whole text. */
export function patchText(c: Ctx, patch: Partial<TextOp>, key: string | null = null) {
  patchLayer(
    c,
    (l) =>
      editText(l, (o) => {
        const next = { ...o, ...patch };
        for (const k of Object.keys(patch) as (keyof TextOp)[])
          if (patch[k] === undefined) Reflect.deleteProperty(next, k);
        return next;
      }),
    key,
  );
  remember(patch);
}

/** Letters, spacing and leading as designed; font size and colour stay. */
export function resetText(c: Ctx) {
  const look: CharLook = { ...DEFAULT_STYLE };
  delete look.size_pct;
  delete look.color;
  if (textTarget(c)) {
    patchLayer(c, (l) =>
      editText(l, (o) => {
        const next = applyStyle(o, 0, 0, look);
        delete next.line_height;
        delete next.paragraph_spacing;
        return next;
      }),
    );
  } else c.store.set({ textSize: null });
  setAiPrefs({ text: {} });
}

/** Tracking of the selection, or kerning before the caret, by `em`. */
export function trackText(c: Ctx, em: number) {
  const e = c.store.s.textEdit;
  const [a, b] = e && e.start === e.end && e.start > 0 ? [e.start - 1, e.start] : textRange(c);
  patchLayer(
    c,
    (l) =>
      editText(l, (o) =>
        applyStyle(o, a, b, (s) => ({
          letter_spacing: Math.round((s.letter_spacing + em) * 1000) / 1000,
        })),
      ),
    "track",
  );
}

/** One step bigger or smaller, every size on its own (at least a pixel). */
export function stepSize(c: Ctx, dir: 1 | -1) {
  const h = textTarget(c)?.frame.h ?? c.store.s.doc.height;
  patchChars(
    c,
    (s) => {
      const px = (s.size_pct * h) / 100;
      return { size_pct: (Math.max(1, Math.round(px + dir * Math.max(1, px * 0.05))) / h) * 100 };
    },
    "size",
  );
}

function remember(patch: object) {
  const next = textStyle(patch);
  if (Object.keys(next).length) setAiPrefs({ text: { ...aiPrefs().text, ...next } });
}

/** Turns a flag on for the selection, or off when all of it has it. */
export function toggleChars(c: Ctx, flag: "bold" | "italic" | "underline" | "strike") {
  const l = textTarget(c);
  const [a, b] = textRange(c);
  const of = (s: CharStyle) => (flag === "bold" ? s.weight >= 600 : s[flag]);
  const o = l?.text ?? newTextOp(c);
  const on = pieces(o)
    .filter((p) => b <= a || (p.start < b && p.end > a))
    .every((p) => of(p.style));
  patchChars(c, flag === "bold" ? { weight: on ? 400 : 700 } : { [flag]: !on });
}
