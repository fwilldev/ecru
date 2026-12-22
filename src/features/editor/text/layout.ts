/**
 * Layout and drawing of editor text (point text and text boxes). One layout serves the picture, the
 * caret, the selection and the transform box, so what is seen while typing is what is rendered.
 * Coordinates are the layer's frame in pixels. Single-style text lands exactly where the local-edit
 * code (`textDraw`) puts it.
 */
import { DEFAULTS, textDraw, type TextOp } from "../localEdit";
import { fontStack } from "../fonts";
import { baseStyle, isRich, pieces, type CharStyle } from "./style";

export interface Metrics {
  width: (font: string, s: string) => number;
  /** From the top of a line's em box, as canvas `textBaseline = "top"` places it, to its baseline. */
  top: (font: string) => number;
}

export function canvasMetrics(ctx: CanvasRenderingContext2D): Metrics {
  return {
    width: (font, s) => {
      ctx.font = font;
      return ctx.measureText(s).width;
    },
    top: (font) => {
      ctx.font = font;
      ctx.textBaseline = "top";
      const top = ctx.measureText("H").actualBoundingBoxAscent;
      ctx.textBaseline = "alphabetic";
      return ctx.measureText("H").actualBoundingBoxAscent - top;
    },
  };
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Line {
  start: number;
  /** End of what is drawn; spaces up to `stop` hang over the edge. */
  end: number;
  /** Where the next line starts, or the paragraph ends. */
  stop: number;
  x: number;
  y: number;
  w: number;
  h: number;
  baseline: number;
  /** Largest font size on the line. */
  size: number;
  /** Extra width of each space (justified lines). */
  extra: number;
  /** Below the bottom of a fixed box: not drawn. */
  hidden: boolean;
}

interface Glyphs {
  text: string;
  x: number;
  y: number;
  font: string;
  size: number;
  color: string;
  /** Horizontal scale, 1 = as designed. */
  h: number;
}

export interface TextLayout {
  /** The whole text with its background padding: the box the user sees and moves. */
  block: Box;
  /** The area lines are aligned in. */
  inner: Box;
  lines: Line[];
  glyphs: Glyphs[];
  /** Underlines and strikethroughs. */
  rules: (Box & { color: string })[];
  overflow: boolean;
  /** Caret before character `i`. */
  caret: (i: number) => { x: number; y: number; h: number; line: number };
  /** The caret position nearest to a point. */
  indexAt: (x: number, y: number) => number;
}

const fontFor = (s: CharStyle, px: number) =>
  `${s.italic ? "italic " : ""}${s.small_caps ? "small-caps " : ""}${s.weight} ${px}px ${fontStack(s.font)}`;

const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter() : null;
/** Offsets the caret can stand at inside `s`: not within an emoji or a combined letter. */
const stopsOf = (s: string): number[] => {
  const cuts = segmenter
    ? [...segmenter.segment(s)].map((x) => x.index)
    : [...s]
        .reduce<number[]>((a, ch) => [...a, (a[a.length - 1] ?? 0) + ch.length], [0])
        .slice(0, -1);
  return [...cuts, s.length];
};

const spacesIn = (s: string) => s.split(" ").length - 1;

export function layoutText(o: TextOp, W: number, H: number, m: Metrics): TextLayout {
  const text = o.text;
  const px = (pct: number) => (H * pct) / 100;
  const pad = o.background ? px(o.padding_pct ?? 1.2) : 0;
  const segs = pieces(o).map((p) => {
    const size = px(p.style.size_pct);
    return { ...p, size, font: fontFor(p.style, size), h: p.style.h_scale / 100 };
  });
  type Seg = (typeof segs)[number];
  const segAt = (i: number): Seg =>
    segs.find((s) => i >= s.start && i < s.end) ?? (segs[segs.length - 1] as Seg);
  const shown = (s: Seg, a: number, b: number) =>
    s.style.uppercase ? text.slice(a, b).toUpperCase() : text.slice(a, b);
  const widths = new Map<string, number>();
  const measure = (font: string, s: string) => {
    const key = `${font}\n${s}`;
    let w = widths.get(key);
    if (w === undefined) widths.set(key, (w = m.width(font, s)));
    return w;
  };
  /** Advance of [a, b), letter spacing after every character. */
  const advance = (a: number, b: number) => {
    let w = 0;
    for (const s of segs) {
      const [i, j] = [Math.max(a, s.start), Math.min(b, s.end)];
      if (i >= j) continue;
      const str = shown(s, i, j);
      w += (measure(s.font, str) + s.style.letter_spacing * s.size * [...str].length) * s.h;
    }
    return w;
  };
  /** Width of [a, b) without the spacing after its last character. */
  const span = (a: number, b: number) => {
    if (a >= b) return 0;
    const s = segAt(b - 1);
    return advance(a, b) - s.style.letter_spacing * s.size * s.h;
  };

  const maxW =
    o.box_w_pct !== undefined ? Math.max(1, (W * o.box_w_pct) / 100 - 2 * pad) : Infinity;
  const raw: { start: number; end: number; stop: number; last: boolean }[] = [];
  let at = 0;
  for (const para of text.split("\n")) {
    const stop = at + para.length;
    let start = at;
    let end = at;
    if (maxW < Infinity)
      for (const word of para.matchAll(/\S+/g)) {
        const [a, b] = [at + word.index, at + word.index + word[0].length];
        if (span(start, b) <= maxW) {
          end = b;
          continue;
        }
        if (end > start) {
          raw.push({ start, end, stop: a, last: false });
          start = a;
        }
        // A word wider than the box breaks between characters.
        while (span(start, b) > maxW) {
          const cuts = stopsOf(text.slice(start, b)).slice(1, -1);
          if (!cuts.length) break;
          let n = cuts.length - 1;
          while (n > 0 && span(start, start + (cuts[n] as number)) > maxW) n--;
          const next = start + (cuts[n] as number);
          raw.push({ start, end: next, stop: next, last: false });
          start = next;
        }
        end = b;
      }
    raw.push({ start, end: start + text.slice(start, stop).trimEnd().length, stop, last: true });
    at = stop + 1;
  }

  const lead = o.line_height ?? DEFAULTS.lineHeight;
  const gap = (o.paragraph_spacing ?? 0) * px(baseStyle(o).size_pct);
  let y = 0;
  const lines = raw.map((r, i): Line => {
    const on = segs.filter((s) => s.start < r.stop && s.end > r.start);
    const big = (on.length ? on : [segAt(Math.max(0, r.start - 1))]).reduce((a, b) =>
      b.size > a.size ? b : a,
    );
    const h = big.size * lead;
    const line = {
      ...r,
      size: big.size,
      x: 0,
      y,
      w: span(r.start, r.end),
      h,
      baseline: y + (h - big.size) / 2 + m.top(big.font),
      extra: 0,
      hidden: false,
    };
    y += h + (r.last && i < raw.length - 1 ? gap : 0);
    return line;
  });

  const innerW = maxW < Infinity ? maxW : Math.max(...lines.map((l) => l.w));
  const fixedH = o.box_w_pct !== undefined && o.box_h_pct !== undefined;
  const innerH = fixedH ? Math.max(1, px(o.box_h_pct ?? 0) - 2 * pad) : y;
  const block: Box = { x: 0, y: 0, w: innerW + 2 * pad, h: innerH + 2 * pad };
  block.x = (W * (o.x_pct ?? 50)) / 100 - block.w / 2;
  block.y = (H * (o.y_pct ?? 50)) / 100 - block.h / 2;
  const inner: Box = { x: block.x + pad, y: block.y + pad, w: innerW, h: innerH };
  const free = Math.max(0, innerH - y);
  const down = inner.y + (o.valign === "bottom" ? free : o.valign === "middle" ? free / 2 : 0);
  let overflow = false;
  lines.forEach((l, i) => {
    if (fixedH && l.y + (l.h + l.size) / 2 > innerH + 0.5) overflow = l.hidden = true;
    l.y += down;
    l.baseline += down;
    if (o.align === "justify" && !raw[i]?.last) {
      const n = spacesIn(text.slice(l.start, l.end));
      if (n) {
        l.extra = (innerW - l.w) / n;
        l.w = innerW;
      }
    }
    const rest = innerW - l.w;
    l.x = inner.x + (o.align === "right" ? rest : o.align === "center" ? rest / 2 : 0);
  });

  /** x of the caret before `i` on line `l`. */
  const xAt = (l: Line, i: number) =>
    l.x +
    (i >= l.end && i > l.start ? span(l.start, i) : advance(l.start, i)) +
    (l.extra ? l.extra * spacesIn(text.slice(l.start, Math.min(i, l.end))) : 0);

  const glyphs: Glyphs[] = [];
  const rules: TextLayout["rules"] = [];
  for (const l of lines) {
    if (l.hidden) continue;
    for (const s of segs) {
      const [a, b] = [Math.max(l.start, s.start), Math.min(l.end, s.end)];
      if (a >= b) continue;
      const { style, size } = s;
      const base = l.baseline - style.baseline_shift * size;
      const put = (i: number, j: number) => {
        const str = shown(s, i, j);
        if (str.trim())
          glyphs.push({
            text: str,
            x: xAt(l, i),
            y: base,
            font: s.font,
            size,
            color: style.color,
            h: s.h,
          });
      };
      const src = text.slice(a, b);
      if (style.letter_spacing) {
        let i = a;
        for (const ch of src) put(i, (i += ch.length));
      } else if (l.extra)
        for (const w of src.matchAll(/\S+/g)) put(a + w.index, a + w.index + w[0].length);
      else put(a, b);
      const rule = (dy: number) => {
        const x = xAt(l, a);
        const h = Math.max(1, size * 0.06);
        rules.push({ x, y: base + dy * size, w: xAt(l, b) - x, h, color: style.color });
      };
      if (style.underline) rule(0.1);
      if (style.strike) rule(-0.3);
    }
  }

  const lineOf = (i: number) => {
    let n = lines.length - 1;
    while (n > 0 && (lines[n] as Line).start > i) n--;
    return n;
  };
  return {
    block,
    inner,
    lines,
    glyphs,
    rules,
    overflow,
    caret: (i) => {
      const n = lineOf(i);
      const l = lines[n] as Line;
      const s = segAt(Math.max(l.start, i - 1));
      const base = l.baseline - s.style.baseline_shift * s.size;
      return { x: xAt(l, i), y: base - s.size * 0.9, h: s.size * 1.15, line: n };
    },
    indexAt: (x, py) => {
      const l = lines.find((k) => py < k.y + k.h) ?? (lines[lines.length - 1] as Line);
      let best = l.start;
      let dist = Infinity;
      // The place after a soft break belongs to the next line.
      const wraps = lines[lines.indexOf(l) + 1]?.start === l.stop;
      for (const s of stopsOf(text.slice(l.start, l.stop))) {
        if (wraps && l.start + s === l.stop && s > 0) break;
        const d = Math.abs(xAt(l, l.start + s) - x);
        if (d < dist) [dist, best] = [d, l.start + s];
      }
      return best;
    },
  };
}

export function drawLayout(ctx: CanvasRenderingContext2D, o: TextOp, H: number, l: TextLayout) {
  ctx.globalAlpha = o.opacity ?? 1;
  if (o.background) {
    ctx.fillStyle = o.background;
    ctx.beginPath();
    ctx.roundRect(l.block.x, l.block.y, l.block.w, l.block.h, (H * (o.radius_pct ?? 0.8)) / 100);
    ctx.fill();
  }
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  const each = (paint: (g: Glyphs) => void) => {
    for (const g of l.glyphs) {
      ctx.font = g.font;
      ctx.shadowBlur = g.size * 0.18;
      ctx.shadowOffsetY = g.size * 0.05;
      ctx.save();
      ctx.translate(g.x, g.y);
      ctx.scale(g.h, 1);
      paint(g);
      ctx.restore();
    }
  };
  ctx.shadowColor = o.shadow ? "rgba(0, 0, 0, 0.55)" : "transparent";
  const outline = o.outline;
  if (outline) {
    each((g) => {
      ctx.strokeStyle = outline;
      ctx.lineWidth = Math.max(1, g.size * 2 * (o.outline_width ?? 0.04));
      ctx.lineJoin = "round";
      ctx.strokeText(g.text, 0, 0);
    });
    ctx.shadowColor = "transparent";
  }
  each((g) => {
    ctx.fillStyle = g.color;
    ctx.fillText(g.text, 0, 0);
  });
  for (const r of l.rules) {
    ctx.fillStyle = r.color;
    ctx.fillRect(r.x, r.y, r.w, r.h);
  }
}

/** The text block of any text op in its frame, before the op's own rotation. */
export function blockOf(o: TextOp, W: number, H: number, m: Metrics): Box {
  if (isRich(o)) return layoutText(o, W, H, m).block;
  return textDraw(o, W, H, m.width).block ?? { x: 0, y: 0, w: W, h: H };
}

/**
 * A local-edit text as editor text at the same place and with the same line breaks: a point text when
 * nothing wraps, else a box as wide as its maximum width. Limits (`fit`, `max_lines`) are resolved
 * once; its rotation is left to the caller.
 */
export function toRich(o: TextOp, W: number, H: number, m: Metrics): TextOp {
  if (isRich(o)) return o;
  const d = textDraw(o, W, H, m.width);
  const b = d.block ?? { x: 0, y: 0, w: W, h: H };
  const text = o.text
    .split(/\r?\n/)
    .map((p) => p.split(/\s+/).filter(Boolean).join(" "))
    .join("\n");
  const wraps = d.lines.length !== text.split("\n").length;
  const w = wraps ? (W * (o.max_width_pct ?? DEFAULTS.maxWidth)) / 100 : b.w;
  const x = d.align === "left" ? b.x : d.align === "right" ? b.x + b.w - w : b.x + (b.w - w) / 2;
  const next: TextOp = {
    ...o,
    text,
    size_pct: (d.size / H) * 100,
    align: o.align ?? d.align,
    x_pct: ((x + w / 2) / W) * 100,
    y_pct: ((b.y + b.h / 2) / H) * 100,
    ...(wraps ? { box_w_pct: (w / W) * 100 } : { point: true }),
  };
  for (const k of [
    "anchor",
    "offset_x_pct",
    "offset_y_pct",
    "margin_pct",
    "max_width_pct",
    "max_height_pct",
    "min_size_pct",
    "max_lines",
    "fit",
    "rotation",
  ] as const)
    Reflect.deleteProperty(next, k);
  return next;
}
