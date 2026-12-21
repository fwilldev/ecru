/**
 * Stand-in results for the browser preview and the sample scenarios: plainly synthetic pictures (a
 * tinted pattern inside the mask, an ellipse as a segmentation) so every editor state can be walked
 * without a provider. Never used in the live scenario.
 */
import type { ActionId } from "./actions";
import { BLACK, WHITE } from "../colors";

const canvasOf = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
};

const hue = (s: string, k: number) => {
  let h = 7 + k * 97;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
};

/** An ellipse covering the middle of the frame (a "subject"). */
function ellipse(w: number, h: number, fill: string) {
  const c = canvasOf(w, h);
  const x = c.getContext("2d");
  if (!x) return c;
  x.fillStyle = fill;
  x.beginPath();
  x.ellipse(w / 2, h / 2, w * 0.3, h * 0.38, 0, 0, Math.PI * 2);
  x.fill();
  return c;
}

/** Dev check (`preserve.ts`): stand-ins invert the crop, so every pixel of the result differs. */
export const standIn = { invert: false };

function inverted(crop: HTMLCanvasElement, k: number) {
  const c = canvasOf(crop.width * k, crop.height * k);
  const x = c.getContext("2d");
  if (!x) return c;
  x.drawImage(crop, 0, 0, c.width, c.height);
  x.globalCompositeOperation = "difference";
  x.fillStyle = WHITE;
  x.fillRect(0, 0, c.width, c.height);
  return c;
}

/**
 * Results for `action` from the crop that would be sent. `k` numbers the variant (each looks
 * different). Upscale returns the crop at twice the size; split returns two halves.
 */
export function mockResults(
  action: ActionId,
  crop: HTMLCanvasElement,
  prompt: string,
  count: number,
): HTMLCanvasElement[] {
  const { width: w, height: h } = crop;
  if (standIn.invert) return [inverted(crop, action === "upscale" ? 2 : 1)];
  if (action === "select_text") return [ellipse(w, h, WHITE)];
  if (action === "split") {
    return [0, 1].map((i) => {
      const c = canvasOf(w, h);
      c.getContext("2d")?.drawImage(crop, i * (w / 2), 0, w / 2, h, i * (w / 2), 0, w / 2, h);
      return c;
    });
  }
  return Array.from({ length: Math.max(1, count) }, (_, k) => {
    if (action === "upscale") {
      const c = canvasOf(w * 2, h * 2);
      const x = c.getContext("2d");
      if (x) {
        x.imageSmoothingQuality = "high";
        x.drawImage(crop, 0, 0, w * 2, h * 2);
      }
      return c;
    }
    if (action === "bg_remove") {
      const c = ellipse(w, h, BLACK);
      const x = c.getContext("2d");
      if (x) {
        x.globalCompositeOperation = "source-in";
        x.drawImage(crop, 0, 0);
      }
      return c;
    }
    const c = canvasOf(w, h);
    const x = c.getContext("2d");
    if (!x) return c;
    if (action === "remove") {
      // The crop averaged down and stretched: the surroundings' colours, no object.
      x.drawImage(crop, 0, 0, 8, 8);
      x.drawImage(c, 0, 0, 8, 8, 0, 0, w, h);
      return c;
    }
    if (action === "detail" || action === "face") {
      x.drawImage(crop, 0, 0);
      x.globalCompositeOperation = "overlay";
      x.globalAlpha = 0.35;
      x.drawImage(crop, 0, 0);
      return c;
    }
    x.drawImage(crop, 0, 0);
    const hh = hue(prompt, k);
    const g = x.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, `hsla(${hh}, 70%, 55%, 0.85)`);
    g.addColorStop(1, `hsla(${(hh + 60) % 360}, 70%, 40%, 0.85)`);
    x.fillStyle = g;
    for (let i = 0; i < 40; i++) {
      x.globalAlpha = 0.5;
      const r = (Math.min(w, h) / 10) * (1 + ((i * 37 + k * 11) % 5));
      x.beginPath();
      x.arc(((i * 73 + k * 29) % 100) * (w / 100), ((i * 41 + k * 53) % 100) * (h / 100), r, 0, 7);
      x.fill();
    }
    x.globalAlpha = 1;
    return c;
  });
}
