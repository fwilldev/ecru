/**
 * Mask adapters between the editor's selection and what an endpoint takes (`MaskSpec`).
 * Coverage = one byte per pixel, 255 = fully selected (= area to change), the selection model of
 * docs/editor-pro/README.md. RGBA buffers are straight-alpha, row-major, as in `ImageData`.
 */
import type { MaskSpec } from "../../../catalog/types";

export type Coverage = Uint8Array;
export type Rgba = Uint8ClampedArray;

const carrier = (spec: Pick<MaskSpec, "polarity">, v: number) =>
  spec.polarity === "black_edits" ? 255 - v : v;

/** Flips which value marks the edit area (white ↔ black edits). */
export function invertCoverage(c: Coverage): Coverage {
  return c.map((v) => 255 - v);
}

/**
 * The mask image for `spec`: an opaque grey image (`bw`) or a mask whose alpha carries the area
 * (`alpha`). For `alpha_in_image` pass the input `image`: its colours are kept and the area goes
 * into its alpha, which multiplies with alpha the image already has.
 */
export function encodeMask(c: Coverage, spec: Omit<MaskSpec, "field">, image?: Rgba): Rgba {
  const out = new Uint8ClampedArray(c.length * 4);
  const format = spec.format ?? "bw";
  if (format === "alpha_in_image" && image?.length !== out.length)
    throw new Error("alpha_in_image needs the input image at mask size");
  const img = image ?? out;
  for (let i = 0; i < c.length; i++) {
    const v = carrier(spec, c[i] ?? 0);
    const o = i * 4;
    if (format === "bw") {
      out[o] = out[o + 1] = out[o + 2] = v;
      out[o + 3] = 255;
    } else if (format === "alpha") {
      out[o + 3] = v;
    } else {
      out[o] = img[o] ?? 0;
      out[o + 1] = img[o + 1] ?? 0;
      out[o + 2] = img[o + 2] ?? 0;
      out[o + 3] = Math.round(((img[o + 3] ?? 0) * v) / 255);
    }
  }
  return out;
}

/**
 * The inverse: coverage from a mask image in `spec`'s format, e.g. a provider's segmentation
 * result. `bw` reads the luma (an alpha below 255 counts as black), the alpha formats read alpha.
 */
export function decodeMask(rgba: Rgba, spec: Omit<MaskSpec, "field">): Coverage {
  const out = new Uint8Array(rgba.length / 4);
  const bw = (spec.format ?? "bw") === "bw";
  for (let i = 0; i < out.length; i++) {
    const o = i * 4;
    const a = rgba[o + 3] ?? 0;
    const v = bw
      ? Math.round(
          ((0.2126 * (rgba[o] ?? 0) + 0.7152 * (rgba[o + 1] ?? 0) + 0.0722 * (rgba[o + 2] ?? 0)) *
            a) /
            255,
        )
      : a;
    out[i] = carrier(spec, v);
  }
  return out;
}
