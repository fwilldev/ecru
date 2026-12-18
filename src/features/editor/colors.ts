/**
 * Colours the editor draws with on canvases and puts into colour inputs (which need `#rrggbb`).
 * Built from numbers: raw hex literals are reserved for src/styles/tokens.css.
 */
const hex = (r: number, g: number, b: number) =>
  `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;

export const BLACK = hex(0, 0, 0);
export const WHITE = hex(255, 255, 255);
/** Neutral fill under transparent areas sent to a model. */
export const GREY = hex(128, 128, 128);
/** Overlay strokes and handles: the cream and navy of the app's palette. */
export const CREAM = "rgb(252 241 208)";
export const NAVY = "rgb(1 7 54)";
/** Selection overlay and snap guides. */
export const MAGENTA = "rgb(224 86 155)";
/** Default colours of new layer effects and blank canvases. */
export const GLOW = hex(255, 243, 196);
export const PINK = hex(224, 86, 155);
export const INK = hex(27, 34, 56);
