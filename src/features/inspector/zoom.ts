/** Pure zoom math of `ZoomImage`: the image is centred in the stage and moved by `pan`. */

export interface Pan {
  x: number;
  y: number;
}

export const MAX_ZOOM = 8;

/**
 * Zoom factor for one wheel event: proportional to the scroll distance, so a mouse notch and a
 * trackpad (many small events, pinch arrives as ctrl+wheel) feel alike. Lines and pages are
 * converted to pixels first.
 */
export function wheelFactor(deltaY: number, deltaMode = 0, pinch = false): number {
  const px = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? 800 : 1);
  const clamped = Math.max(-120, Math.min(120, px));
  return Math.exp(-clamped * (pinch ? 0.01 : 0.0025));
}

/**
 * New pan so the image point under the cursor stays under the cursor when the scale changes from
 * `scale` to `next`. `at` is the cursor relative to the stage centre.
 */
export function panAt(pan: Pan, scale: number, next: number, at: Pan): Pan {
  const r = next / scale;
  return { x: at.x - (at.x - pan.x) * r, y: at.y - (at.y - pan.y) * r };
}

/**
 * Keeps the image covering the stage where it is larger than it (no empty band beside a zoomed
 * image) and centred where it is smaller.
 */
export function clampPan(
  pan: Pan,
  image: { w: number; h: number },
  stage: { w: number; h: number },
): Pan {
  const limit = (v: number, img: number, box: number) => {
    const m = Math.max(0, (img - box) / 2);
    return Math.max(-m, Math.min(m, v));
  };
  return { x: limit(pan.x, image.w, stage.w), y: limit(pan.y, image.h, stage.h) };
}
