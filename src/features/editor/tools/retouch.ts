/**
 * Pixel maths of the retouch brushes on straight-alpha RGBA (pure, tested): one dab of dodge, burn,
 * sponge, blur, sharpen or smudge, and the healing blend. Healing is frequency separation (decisions
 * D8): the cloned source keeps its texture (high frequencies) and takes the destination's colour and
 * light (a box-blurred low-pass of both, three passes ≈ Gaussian), so a patch blends in without a
 * Poisson solve.
 */

export interface Img {
  data: Uint8ClampedArray;
  w: number;
  h: number;
}

export type ToneRange = "shadows" | "midtones" | "highlights";
export type DabMode = "dodge" | "burn" | "sponge" | "blur" | "sharpen" | "smudge";

export interface DabOpts {
  mode: DabMode;
  /** 0…1 per dab. */
  strength: number;
  /** 0…1: solid core of the brush. */
  hardness: number;
  range: ToneRange;
  /** Sponge: saturate (true) or desaturate. */
  saturate: boolean;
}

/** Brush weight at distance `d` from the centre of a dab with radius `r`. */
export function dabWeight(d: number, r: number, hardness: number) {
  if (d >= r) return 0;
  const core = r * Math.min(0.99, hardness);
  if (d <= core) return 1;
  const t = (d - core) / (r - core);
  return 1 - t * t * (3 - 2 * t);
}

const luma = (r: number, g: number, b: number) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function rangeWeight(l: number, range: ToneRange) {
  if (range === "shadows") return 1 - smooth(0, 0.6, l);
  if (range === "highlights") return smooth(0.4, 1, l);
  return 1 - Math.abs(2 * l - 1);
}

/** Dodge, burn or sponge of one pixel (0…255 channels) with weight `k`. */
export function tonePixel(
  rgb: [number, number, number],
  mode: "dodge" | "burn" | "sponge",
  k: number,
  range: ToneRange,
  saturate: boolean,
): [number, number, number] {
  const [r, g, b] = rgb;
  const l = luma(r, g, b);
  if (mode === "sponge") {
    const y = l * 255;
    const f = 1 + (saturate ? 1 : -1) * k;
    return [y + (r - y) * f, y + (g - y) * f, y + (b - y) * f];
  }
  const e = k * rangeWeight(l, range);
  if (mode === "dodge") return [r + (255 - r) * e, g + (255 - g) * e, b + (255 - b) * e];
  return [r * (1 - e), g * (1 - e), b * (1 - e)];
}

/**
 * One dab at (cx, cy) with radius `r` (pixels of `img`), changed in place. `sel` (alpha 0…255 per
 * pixel of `img`) limits it to the selection; `finger` is the smudge colour buffer (radius-sized
 * square, RGBA) carried along the stroke. Returns the touched rectangle.
 */
export function applyDab(
  img: Img,
  cx: number,
  cy: number,
  r: number,
  o: DabOpts,
  sel: Uint8ClampedArray | null = null,
  finger: Float32Array | null = null,
): { x: number; y: number; w: number; h: number } | null {
  const x0 = Math.max(0, Math.floor(cx - r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const x1 = Math.min(img.w - 1, Math.ceil(cx + r));
  const y1 = Math.min(img.h - 1, Math.ceil(cy + r));
  if (x1 < x0 || y1 < y0) return null;
  const { data, w } = img;
  const neighbours = o.mode === "blur" || o.mode === "sharpen";
  // Blur and sharpen read their neighbours as they were: a copy of the rows around the dab.
  const top = neighbours ? Math.max(0, y0 - 1) : 0;
  const src = neighbours ? data.slice(top * w * 4, (y1 + 2) * w * 4) : data;
  const size = Math.ceil(r) * 2 + 1;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      let k = dabWeight(Math.hypot(x + 0.5 - cx, y + 0.5 - cy), r, o.hardness) * o.strength;
      if (sel) k *= (sel[y * w + x] ?? 0) / 255;
      if (k <= 0) continue;
      const i = (y * w + x) * 4;
      if (o.mode === "smudge" && finger) {
        const fx = x - Math.round(cx) + Math.ceil(r);
        const fy = y - Math.round(cy) + Math.ceil(r);
        if (fx < 0 || fy < 0 || fx >= size || fy >= size) continue;
        const j = (fy * size + fx) * 4;
        for (let c = 0; c < 4; c++) {
          const cur = data[i + c] as number;
          const carried = finger[j + c] as number;
          const mixed = cur + (carried - cur) * k;
          data[i + c] = mixed;
          // The finger picks up what it passes over; at full strength it keeps its first colour.
          finger[j + c] = carried + (mixed - carried) * (1 - o.strength);
        }
        continue;
      }
      if ((data[i + 3] ?? 0) === 0) continue;
      if (neighbours) {
        for (let c = 0; c < 3; c++) {
          let sum = 0;
          let n = 0;
          for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
              const xx = Math.min(img.w - 1, Math.max(0, x + dx));
              const yy = Math.min(img.h - 1, Math.max(0, y + dy));
              sum += src[((yy - top) * w + xx) * 4 + c] as number;
              n++;
            }
          const cur = src[i - top * w * 4 + c] as number;
          const avg = sum / n;
          data[i + c] = o.mode === "blur" ? cur + (avg - cur) * k : cur + (cur - avg) * k * 0.4;
        }
        continue;
      }
      const out = tonePixel(
        [data[i] as number, data[i + 1] as number, data[i + 2] as number],
        o.mode as "dodge" | "burn" | "sponge",
        // Dabs overlap about eight times along a stroke: one stroke at 50 % moves about a third.
        k * 0.09,
        o.range,
        o.saturate,
      );
      data[i] = out[0];
      data[i + 1] = out[1];
      data[i + 2] = out[2];
    }
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** A smudge finger loaded with the pixels around (cx, cy). */
export function loadFinger(img: Img, cx: number, cy: number, r: number): Float32Array {
  const size = Math.ceil(r) * 2 + 1;
  const f = new Float32Array(size * size * 4);
  for (let fy = 0; fy < size; fy++)
    for (let fx = 0; fx < size; fx++) {
      const x = Math.min(img.w - 1, Math.max(0, Math.round(cx) - Math.ceil(r) + fx));
      const y = Math.min(img.h - 1, Math.max(0, Math.round(cy) - Math.ceil(r) + fy));
      for (let c = 0; c < 4; c++)
        f[(fy * size + fx) * 4 + c] = img.data[(y * img.w + x) * 4 + c] ?? 0;
    }
  return f;
}

/** Three box blurs of radius `r` per channel (≈ Gaussian), RGB of a straight-alpha image. */
export function lowPass(px: Uint8ClampedArray, w: number, h: number, r: number): Float32Array {
  let a = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++)
    for (let c = 0; c < 3; c++) a[i * 3 + c] = px[i * 4 + c] as number;
  const rad = Math.max(1, Math.round(r));
  const pass = (src: Float32Array, horizontal: boolean) => {
    const out = new Float32Array(src.length);
    const [n, m] = horizontal ? [w, h] : [h, w];
    for (let line = 0; line < m; line++)
      for (let c = 0; c < 3; c++) {
        const at = (k: number) => {
          const kk = Math.min(n - 1, Math.max(0, k));
          const i = horizontal ? line * w + kk : kk * w + line;
          return src[i * 3 + c] as number;
        };
        let sum = 0;
        for (let k = -rad; k <= rad; k++) sum += at(k);
        for (let k = 0; k < n; k++) {
          const i = horizontal ? line * w + k : k * w + line;
          out[i * 3 + c] = sum / (2 * rad + 1);
          sum += at(k + rad + 1) - at(k - rad);
        }
      }
    return out;
  };
  for (let k = 0; k < 3; k++) a = pass(pass(a, true), false);
  return a;
}

/**
 * Healing: `src` (the cloned pixels) with its low frequencies replaced by those of `dst` (the pixels
 * it lands on), mixed in by `cover` (0…255 per pixel). All three are the same `w`×`h` rectangle.
 */
export function heal(
  src: Uint8ClampedArray,
  dst: Uint8ClampedArray,
  cover: Uint8ClampedArray,
  w: number,
  h: number,
  radius: number,
): Uint8ClampedArray {
  const ls = lowPass(src, w, h, radius / 3);
  const ld = lowPass(dst, w, h, radius / 3);
  const out = new Uint8ClampedArray(dst);
  for (let i = 0; i < w * h; i++) {
    const k = (cover[i] ?? 0) / 255;
    if (k <= 0) continue;
    for (let c = 0; c < 3; c++) {
      const v = (src[i * 4 + c] as number) - (ls[i * 3 + c] as number) + (ld[i * 3 + c] as number);
      out[i * 4 + c] = (dst[i * 4 + c] as number) * (1 - k) + v * k;
    }
    out[i * 4 + 3] = (dst[i * 4 + 3] as number) * (1 - k) + (src[i * 4 + 3] as number) * k;
  }
  return out;
}
