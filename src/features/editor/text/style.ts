/**
 * Editor text as data: character styles, style runs and text edits that keep them. Pure. A run holds
 * only what differs from the layer's own style, so a change of the whole text stays one field.
 */
import type { CharLook, TextOp, TextRun } from "../localEdit";

export type CharStyle = Required<Omit<CharLook, "weight">> & { weight: number };
export type CharKey = keyof CharLook;

export const DEFAULT_STYLE: CharStyle = {
  font: "archivo",
  weight: 600,
  italic: false,
  size_pct: 6,
  color: "white",
  underline: false,
  strike: false,
  uppercase: false,
  small_caps: false,
  letter_spacing: 0,
  baseline_shift: 0,
  h_scale: 100,
};
export const CHAR_KEYS = Object.keys(DEFAULT_STYLE) as CharKey[];

/** Ranges of the numbers a text may carry (documents, chat and MCP are not trusted). */
const LIMITS: Partial<Record<keyof TextOp, [number, number]>> = {
  size_pct: [0.01, 1000],
  letter_spacing: [-0.5, 5],
  baseline_shift: [-3, 3],
  h_scale: [10, 1000],
  paragraph_spacing: [0, 10],
  line_height: [0.3, 10],
  outline_width: [0, 2],
  box_w_pct: [0.1, 1000],
  box_h_pct: [0.1, 1000],
};
const FLAGS = ["italic", "underline", "strike", "uppercase", "small_caps", "point"] as const;

export const weightOf = (w: CharLook["weight"]) =>
  w === "bold" ? 700 : w === "normal" ? 400 : typeof w === "number" ? w : DEFAULT_STYLE.weight;

/** The layer's own style, every field filled. */
export function baseStyle(o: TextOp): CharStyle {
  const s: Record<string, unknown> = { ...DEFAULT_STYLE };
  for (const k of CHAR_KEYS) if (o[k] !== undefined) s[k] = o[k];
  return { ...(s as unknown as CharStyle), weight: weightOf(o.weight) };
}

/** Editor text (point or box): laid out by `layout.ts`, not by the local-edit code. */
export const isRich = (o: TextOp) => o.point === true || o.box_w_pct !== undefined;

/** Fields only editor text knows; a chat op with one of them becomes editor text. */
export const RICH_KEYS = [
  "point",
  "box_w_pct",
  "box_h_pct",
  "valign",
  "underline",
  "strike",
  "small_caps",
  "h_scale",
  "baseline_shift",
  "paragraph_spacing",
  "runs",
  "outline_width",
] as const satisfies (keyof TextOp)[];
export const wantsRich = (o: object) =>
  RICH_KEYS.some((k) => k in o) || (o as TextOp).align === "justify";

/** Drops or clamps values of the wrong kind in the fields editor text adds, and repairs runs. */
export function cleanText(o: TextOp): TextOp {
  const fix = <T extends object>(src: T): T => {
    const out = { ...src } as Record<string, unknown>;
    for (const [k, [lo, hi]] of Object.entries(LIMITS)) {
      const v = out[k];
      if (v === undefined) continue;
      if (typeof v !== "number" || !Number.isFinite(v)) Reflect.deleteProperty(out, k);
      else out[k] = Math.min(hi, Math.max(lo, v));
    }
    for (const k of FLAGS)
      if (k in out && typeof out[k] !== "boolean") Reflect.deleteProperty(out, k);
    for (const k of ["font", "color"])
      if (k in out && (typeof out[k] !== "string" || !out[k])) Reflect.deleteProperty(out, k);
    const w = out.weight;
    if ("weight" in out && w !== "bold" && w !== "normal" && !(typeof w === "number" && w > 0))
      delete out.weight;
    return out as T;
  };
  const out = fix(o);
  if ("runs" in out) {
    const raw = Array.isArray(out.runs) ? (out.runs as (TextRun & { match?: unknown })[]) : [];
    const runs = raw.flatMap((r) => {
      if (!r || typeof r !== "object") return [];
      // Chat and MCP name the words instead of counting characters.
      const at = typeof r.match === "string" && r.match ? out.text.indexOf(r.match) : -1;
      const start = at >= 0 ? at : r.start;
      const end = at >= 0 ? at + (r.match as string).length : r.end;
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start)
        return [];
      const look = fix(r) as TextRun;
      return [{ ...pickLook(look), start, end: Math.min(end, out.text.length) }];
    });
    let next: TextOp = { ...out };
    delete next.runs;
    for (const { start, end, ...look } of runs) next = applyStyle(next, start, end, look, true);
    return next;
  }
  return out;
}

export const pickLook = (o: CharLook): CharLook =>
  Object.fromEntries(CHAR_KEYS.filter((k) => o[k] !== undefined).map((k) => [k, o[k]])) as CharLook;

/** The text in pieces of one style each, covering all of it (one empty piece for empty text). */
export function pieces(o: TextOp): { start: number; end: number; style: CharStyle }[] {
  const base = baseStyle(o);
  const out: { start: number; end: number; style: CharStyle }[] = [];
  let at = 0;
  for (const { start, end, ...look } of o.runs ?? []) {
    if (start > at) out.push({ start: at, end: start, style: base });
    const style = { ...base, ...look };
    out.push({ start, end, style: { ...style, weight: weightOf(style.weight) } });
    at = end;
  }
  if (at < o.text.length || !out.length) out.push({ start: at, end: o.text.length, style: base });
  return out;
}

/** The style of character `i` (of the last one at the end of the text). */
export const styleAt = (o: TextOp, i: number): CharStyle => {
  const list = pieces(o);
  return (
    (list.find((p) => i >= p.start && i < p.end) ?? list[list.length - 1])?.style ?? baseStyle(o)
  );
};

/** Runs without overlaps, empty ranges and values equal to the layer's style; equal neighbours join. */
function setRuns(o: TextOp, runs: TextRun[]): TextOp {
  const base = baseStyle(o);
  const out: TextRun[] = [];
  for (const r of runs) {
    if (r.end <= r.start) continue;
    const look = Object.fromEntries(
      Object.entries(pickLook(r)).filter(([k, v]) =>
        k === "weight"
          ? weightOf(v as CharLook["weight"]) !== base.weight
          : v !== base[k as CharKey],
      ),
    ) as CharLook;
    if (!Object.keys(look).length) continue;
    const last = out[out.length - 1];
    if (last && last.end === r.start && JSON.stringify(pickLook(last)) === JSON.stringify(look))
      last.end = r.end;
    else out.push({ start: r.start, end: r.end, ...look });
  }
  const next = { ...o };
  if (out.length) next.runs = out;
  else delete next.runs;
  return next;
}

type Patch = CharLook | ((s: CharStyle) => CharLook);

/**
 * Restyles [a, b); an empty or full range restyles the whole text (its own style, runs lose the
 * changed fields). A function gets each piece's style, e.g. to make every size bigger. `strict`
 * leaves an empty range alone.
 */
export function applyStyle(o: TextOp, a: number, b: number, patch: Patch, strict = false): TextOp {
  const of = (s: CharStyle) => (typeof patch === "function" ? patch(s) : patch);
  const len = o.text.length;
  if (strict && a >= b) return o;
  if (a >= b || (a <= 0 && b >= len)) {
    const own = { ...o, ...of(baseStyle(o)) };
    const runs = (o.runs ?? []).map((r) => {
      const look = of({ ...baseStyle(o), ...r, weight: weightOf(r.weight ?? o.weight) });
      if (typeof patch === "function") return { ...r, ...look };
      const next = { ...r };
      for (const k of Object.keys(look) as CharKey[]) Reflect.deleteProperty(next, k);
      return next;
    });
    return setRuns(own, runs);
  }
  const runs = pieces(o).flatMap(({ start, end, style }) => {
    const [i, j] = [Math.max(start, a), Math.min(end, b)];
    if (i >= j) return [{ start, end, ...style }];
    return [
      { start, end: i, ...style },
      { start: i, end: j, ...style, ...of(style) },
      { start: j, end, ...style },
    ];
  });
  return setRuns(o, runs);
}

/** Replaces [a, b) by `ins`, which takes the style of what it replaces or follows. */
export function splice(o: TextOp, a: number, b: number, ins: string): TextOp {
  const text = o.text.slice(0, a) + ins + o.text.slice(b);
  if (!o.runs) return { ...o, text };
  const from = b > a ? a : Math.max(0, a - 1);
  const grow = ins.length - (b - a);
  const runs = o.runs.map((r) => {
    const heir = from >= r.start && from < r.end;
    const start = r.start < a ? r.start : heir ? a : Math.max(r.start, b) + grow;
    const end = r.end > b ? r.end + grow : heir ? a + ins.length : Math.min(r.end, a);
    return { ...r, start, end };
  });
  return setRuns({ ...o, text }, runs);
}

/** The edit that turns the text into `next`; `caret` is where typing ended (tells "aa|a" apart). */
export function retype(o: TextOp, next: string, caret = next.length): TextOp {
  const old = o.text;
  let tail = 0;
  const maxTail = Math.min(old.length, next.length - Math.min(caret, next.length));
  while (tail < maxTail && old[old.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  let head = 0;
  const maxHead = Math.min(old.length, next.length) - tail;
  while (head < maxHead && old[head] === next[head]) head++;
  return splice(o, head, old.length - tail, next.slice(head, next.length - tail));
}
