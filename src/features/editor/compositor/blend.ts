/**
 * Layer blend modes after W3C Compositing and Blending Level 1. The TypeScript functions are the
 * reference the GLSL below must match; `check.ts` (run by scripts/smoke-editor-p1.mjs) checks the GPU
 * against them.
 * Colours are display-encoded (sRGB) values in 0..1: like Photoshop and Affinity, Ecru blends in
 * display space so the modes look the way users know them.
 */

export const BLEND_MODES = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "soft_light",
  "hard_light",
  "darken",
  "lighten",
  "color_dodge",
  "color_burn",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
] as const;
export type BlendMode = (typeof BLEND_MODES)[number];

export type Rgb = [number, number, number];
export type Rgba = [number, number, number, number];

function channel(mode: BlendMode, b: number, s: number): number {
  switch (mode) {
    case "multiply":
      return b * s;
    case "screen":
      return b + s - b * s;
    case "overlay":
      return channel("hard_light", s, b);
    case "hard_light":
      return s <= 0.5 ? b * 2 * s : channel("screen", b, 2 * s - 1);
    case "soft_light": {
      if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
      const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
      return b + (2 * s - 1) * (d - b);
    }
    case "darken":
      return Math.min(b, s);
    case "lighten":
      return Math.max(b, s);
    case "color_dodge":
      if (b === 0) return 0;
      return s >= 1 ? 1 : Math.min(1, b / (1 - s));
    case "color_burn":
      if (b >= 1) return 1;
      return s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s);
    case "difference":
      return Math.abs(b - s);
    case "exclusion":
      return b + s - 2 * b * s;
    default:
      return s;
  }
}

const lum = (c: Rgb) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
const sat = (c: Rgb) => Math.max(...c) - Math.min(...c);

function clipColor(c: Rgb): Rgb {
  const l = lum(c);
  const n = Math.min(...c);
  const x = Math.max(...c);
  let out = c;
  if (n < 0) out = out.map((v) => l + ((v - l) * l) / (l - n)) as Rgb;
  if (x > 1) out = out.map((v) => l + ((v - l) * (1 - l)) / (x - l)) as Rgb;
  return out;
}

const setLum = (c: Rgb, l: number) => {
  const d = l - lum(c);
  return clipColor([c[0] + d, c[1] + d, c[2] + d]);
};

function setSat(c: Rgb, s: number): Rgb {
  const n = Math.min(...c);
  const x = Math.max(...c);
  if (x <= n) return [0, 0, 0];
  return c.map((v) => ((v - n) * s) / (x - n)) as Rgb;
}

/** The blend function B(backdrop, source) for opaque colours. */
export function blendRgb(mode: BlendMode, b: Rgb, s: Rgb): Rgb {
  switch (mode) {
    case "hue":
      return setLum(setSat(s, sat(b)), lum(b));
    case "saturation":
      return setLum(setSat(b, sat(s)), lum(b));
    case "color":
      return setLum(s, lum(b));
    case "luminosity":
      return setLum(b, lum(s));
    default:
      return [channel(mode, b[0], s[0]), channel(mode, b[1], s[1]), channel(mode, b[2], s[2])];
  }
}

/**
 * Source-over with blending, straight alpha in and out. `alpha` already includes layer opacity
 * and mask. Where the backdrop is transparent the source shows unblended (W3C 5.8).
 */
export function compositeOver(mode: BlendMode, back: Rgba, src: Rgba): Rgba {
  const ab = back[3];
  const as = src[3];
  const mixed = blendRgb(mode, [back[0], back[1], back[2]], [src[0], src[1], src[2]]);
  const ao = as + ab * (1 - as);
  if (ao <= 0) return [0, 0, 0, 0];
  const c = [0, 1, 2].map((i) => {
    const cs = (1 - ab) * (src[i] ?? 0) + ab * (mixed[i] ?? 0);
    return (cs * as + (back[i] ?? 0) * ab * (1 - as)) / ao;
  });
  return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, ao];
}

/** GLSL for the same maths: `vec3 blend(int mode, vec3 b, vec3 s)`; mode = index in BLEND_MODES. */
export const BLEND_GLSL = `
float bChan(int m, float b, float s) {
  if (m == 1) return b * s;
  if (m == 2) return b + s - b * s;
  if (m == 3) return b <= 0.5 ? s * 2.0 * b : s + (2.0 * b - 1.0) - s * (2.0 * b - 1.0);
  if (m == 4) {
    if (s <= 0.5) return b - (1.0 - 2.0 * s) * b * (1.0 - b);
    float d = b <= 0.25 ? ((16.0 * b - 12.0) * b + 4.0) * b : sqrt(b);
    return b + (2.0 * s - 1.0) * (d - b);
  }
  if (m == 5) return s <= 0.5 ? b * 2.0 * s : b + (2.0 * s - 1.0) - b * (2.0 * s - 1.0);
  if (m == 6) return min(b, s);
  if (m == 7) return max(b, s);
  if (m == 8) return b <= 0.0 ? 0.0 : (s >= 1.0 ? 1.0 : min(1.0, b / (1.0 - s)));
  if (m == 9) return b >= 1.0 ? 1.0 : (s <= 0.0 ? 0.0 : 1.0 - min(1.0, (1.0 - b) / s));
  if (m == 10) return abs(b - s);
  if (m == 11) return b + s - 2.0 * b * s;
  return s;
}
float bLum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
float bSat(vec3 c) { return max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b); }
vec3 bClip(vec3 c) {
  float l = bLum(c);
  float n = min(min(c.r, c.g), c.b);
  float x = max(max(c.r, c.g), c.b);
  if (n < 0.0) c = l + (c - l) * l / (l - n);
  if (x > 1.0) c = l + (c - l) * (1.0 - l) / (x - l);
  return c;
}
vec3 bSetLum(vec3 c, float l) { return bClip(c + (l - bLum(c))); }
vec3 bSetSat(vec3 c, float s) {
  float n = min(min(c.r, c.g), c.b);
  float x = max(max(c.r, c.g), c.b);
  return x > n ? (c - n) * s / (x - n) : vec3(0.0);
}
vec3 blend(int m, vec3 b, vec3 s) {
  if (m == 12) return bSetLum(bSetSat(s, bSat(b)), bLum(b));
  if (m == 13) return bSetLum(bSetSat(b, bSat(s)), bLum(b));
  if (m == 14) return bSetLum(s, bLum(b));
  if (m == 15) return bSetLum(b, bLum(s));
  return vec3(bChan(m, b.r, s.r), bChan(m, b.g, s.g), bChan(m, b.b, s.b));
}
`;
