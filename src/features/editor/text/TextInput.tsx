/**
 * The input behind text on the canvas: an invisible field at the caret takes keys, input methods,
 * dead keys and the clipboard; the layer itself shows the text (decision D12).
 */
import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { Ctx } from "../actions";
import { findLayer } from "../document";
import { project } from "../compositor/perspective";
import { SHORTCUTS, combos, matches, shortcutIds } from "../../../shortcuts/registry";
import { useEd, type TextEdit } from "../store";
import { frameToCanvas, layoutOf } from "./layer";
import { patchText, setCaret, stepSize, toggleChars, trackText, typeText } from "./session";

const caretOf = (e: TextEdit) => (e.back ? e.start : e.end);

export function TextInput({
  c,
  edit,
  toCss,
}: {
  c: Ctx;
  edit: TextEdit;
  /** Canvas pixels → pixels of the stage. */
  toCss: (x: number, y: number) => [number, number];
}) {
  const { t } = useTranslation();
  const field = useRef<HTMLTextAreaElement>(null);
  const from = useRef<number | null>(null);
  /** Column the caret keeps while it moves over shorter lines. */
  const column = useRef<number | null>(null);
  const l = useEd(c.store, (s) => findLayer(s.doc.layers, edit.id));

  useLayoutEffect(() => {
    const el = field.current;
    el?.focus({ preventScroll: true });
    // The editor's keys work again right after typing ends.
    return () => {
      if (document.activeElement === el) el?.closest<HTMLElement>(".edp")?.focus();
    };
  }, []);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el || l?.kind !== "text" || from.current !== null) return;
    if (el.value !== l.text.text) el.value = l.text.text;
    if (el.selectionStart !== edit.start || el.selectionEnd !== edit.end)
      el.setSelectionRange(edit.start, edit.end, edit.back ? "backward" : "forward");
  });
  if (l?.kind !== "text") return null;

  const lay = layoutOf(l);
  const at = lay.caret(caretOf(edit));
  const [x, y] = toCss(...project(frameToCanvas(l), at.x, at.y));

  /** Moves the caret to `i`; with Shift the other end of the selection stays. */
  const go = (i: number, extend: boolean) => {
    const fixed = edit.back ? edit.end : edit.start;
    if (!extend) setCaret(c, i);
    else setCaret(c, Math.min(i, fixed), Math.max(i, fixed), i < fixed);
  };

  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && (e.key.toLowerCase() === "z" || e.key.toLowerCase() === "y")) {
      e.preventDefault();
      if (e.shiftKey || e.key.toLowerCase() === "y") c.store.redo();
      else c.store.undo();
      return;
    }
    const id = shortcutIds.find(
      (k) => SHORTCUTS[k].group === "editorText" && combos(k).some((x) => matches(e, x)),
    );
    // Layouts without a "<" on Shift+comma still have the two keys next to each other.
    const step = mod && e.shiftKey && !e.altKey && { Comma: -1, Period: 1 }[e.code];
    if (id || step) {
      e.preventDefault();
      if (step) return stepSize(c, step as 1 | -1);
      switch (id) {
        case "editorText.commit":
          return c.store.text?.end();
        case "editorText.bold":
        case "editorText.italic":
        case "editorText.underline":
          return toggleChars(c, id.slice(11) as "bold");
        case "editorText.smaller":
          return stepSize(c, -1);
        case "editorText.bigger":
          return stepSize(c, 1);
        case "editorText.tighter":
          return trackText(c, -0.02);
        case "editorText.looser":
          return trackText(c, 0.02);
        case "editorText.alignLeft":
          return patchText(c, { align: "left" });
        case "editorText.alignCenter":
          return patchText(c, { align: "center" });
        case "editorText.alignRight":
          return patchText(c, { align: "right" });
      }
      return;
    }
    if (e.key === "Tab") return e.preventDefault();
    // The field does not know the lines of the layout: vertical moves and line ends are done here.
    const vertical = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    const line = lay.lines[at.line];
    if (vertical && !mod && !e.altKey) {
      e.preventDefault();
      const next = lay.lines[at.line + vertical];
      column.current ??= at.x;
      if (!next) go(vertical < 0 ? 0 : l.text.text.length, e.shiftKey);
      else go(lay.indexAt(column.current, next.y + next.h / 2), e.shiftKey);
      return;
    }
    if (e.key !== "Shift") column.current = null;
    const left = e.key === "Home" || (e.metaKey && e.key === "ArrowLeft");
    const right = e.key === "End" || (e.metaKey && e.key === "ArrowRight");
    if ((left || right) && !(e.ctrlKey && !e.metaKey) && line) {
      e.preventDefault();
      go(left ? line.start : line.end, e.shiftKey);
    }
  };

  const read = (composing: [number, number] | null) => {
    const el = field.current;
    if (el) typeText(c, el.value, el.selectionStart, el.selectionEnd, composing);
  };

  return (
    <textarea
      ref={field}
      className="edp-text-input"
      data-canvas-text=""
      aria-label={t("editorText.canvas")}
      wrap="off"
      spellCheck={false}
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="off"
      style={{ left: `clamp(0px, ${x}px, 100% - 4px)`, top: `clamp(0px, ${y}px, 100% - 24px)` }}
      onKeyDown={keys}
      onBeforeInput={(e) => {
        // The Edit menu's undo would rewind the field, not the text.
        const type = (e.nativeEvent as InputEvent).inputType;
        if (type === "historyUndo" || type === "historyRedo") e.preventDefault();
      }}
      onInput={() => {
        const el = field.current;
        column.current = null;
        read(from.current !== null && el ? [from.current, el.selectionEnd] : null);
      }}
      onCompositionStart={() => (from.current = field.current?.selectionStart ?? 0)}
      onCompositionEnd={() => {
        from.current = null;
        read(null);
      }}
      onFocus={(e) =>
        e.target.setSelectionRange(edit.start, edit.end, edit.back ? "backward" : "forward")
      }
      onSelect={(e) => {
        // WebKit moves the field's selection on a right click anywhere: the text keeps its own.
        if (e.nativeEvent.type === "contextmenu") return;
        const el = field.current;
        if (el && from.current === null && el.value === l.text.text)
          setCaret(c, el.selectionStart, el.selectionEnd, el.selectionDirection === "backward");
      }}
      onPaste={(e) => e.stopPropagation()}
    />
  );
}
