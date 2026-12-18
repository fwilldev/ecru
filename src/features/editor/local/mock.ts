/**
 * Browser-preview stand-ins for the local models: deterministic, instant, no downloads. Object
 * select floods similar colours from the clicks (the magic wand), the matte is a soft centred
 * ellipse, depth a vertical ramp, erase a diffusion fill. Never used in the app.
 */
import { blurCoverage, wandSel } from "../selection/selection";
import type { Part } from "./infer";

type Img = { w: number; h: number; data: Uint8ClampedArray };

function ellipse(w: number, h: number, cx: number, cy: number, rx: number, ry: number) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
      out[y * w + x] = d <= 1 ? 255 : 0;
    }
  return blurCoverage(out, w, h, Math.max(1, Math.round(Math.min(w, h) / 200)));
}

export const matte = (img: Img) =>
  ellipse(img.w, img.h, img.w / 2, img.h * 0.55, img.w * 0.28, img.h * 0.4);

export function parts(img: Img, part: Part) {
  const { w, h } = img;
  switch (part) {
    case "face":
      return ellipse(w, h, w / 2, h * 0.32, w * 0.1, h * 0.13);
    case "hair":
      return ellipse(w, h, w / 2, h * 0.2, w * 0.13, h * 0.08);
    case "skin":
      return ellipse(w, h, w / 2, h * 0.4, w * 0.12, h * 0.22);
    case "clothes":
      return ellipse(w, h, w / 2, h * 0.75, w * 0.25, h * 0.22);
    case "background":
      return matte(img).map((v) => 255 - v);
  }
}

export function depth(img: Img) {
  const out = new Uint8Array(img.w * img.h);
  for (let y = 0; y < img.h; y++)
    out.fill(Math.round((y / img.h) * 255), y * img.w, (y + 1) * img.w);
  return out;
}

/** Fills the hole (alpha) by repeatedly averaging the known neighbours inward. */
export function inpaint(img: Img): Uint8ClampedArray {
  const { w, h, data } = img;
  const out = new Uint8ClampedArray(data);
  const known = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    known[i] = (data[i * 4 + 3] ?? 0) < 128 ? 1 : 0;
    out[i * 4 + 3] = 255;
  }
  let left = known.reduce((n, k) => n + (k ? 0 : 1), 0);
  while (left > 0) {
    const next: number[] = [];
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (known[i]) continue;
        let r = 0;
        let g = 0;
        let b = 0;
        let n = 0;
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h || !known[ny * w + nx]) continue;
          const j = (ny * w + nx) * 4;
          r += out[j] ?? 0;
          g += out[j + 1] ?? 0;
          b += out[j + 2] ?? 0;
          n++;
        }
        if (!n) continue;
        out[i * 4] = r / n;
        out[i * 4 + 1] = g / n;
        out[i * 4 + 2] = b / n;
        next.push(i);
      }
    if (!next.length) break;
    for (const i of next) known[i] = 1;
    left -= next.length;
  }
  return out;
}

export function sam(
  img: Img,
  p: { points: [number, number, number][]; box: [number, number, number, number] | null },
) {
  const { w, h, data } = img;
  const out = new Uint8Array(w * h);
  const seeds = p.points.length
    ? p.points
    : p.box
      ? [[(p.box[0] + p.box[2]) / 2, (p.box[1] + p.box[3]) / 2, 1] as [number, number, number]]
      : [];
  for (const [x, y, label] of seeds) {
    const s = wandSel(data, w, h, x, y, 48, true);
    for (let i = 0; i < out.length; i++) if (s.data[i]) out[i] = label ? 255 : 0;
  }
  if (p.box) {
    const [x0, y0, x1, y1] = p.box;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) if (x < x0 || x > x1 || y < y0 || y > y1) out[y * w + x] = 0;
  }
  return out;
}
