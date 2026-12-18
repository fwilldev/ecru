/**
 * Dev check (smoke test only): every blend mode through the real compositor vs the TypeScript
 * reference in `blend.ts`, on 1×1 layers read back as 8-bit. Returns the largest error per mode in
 * 0…255 steps (the output is dithered by ±1).
 */
import { BLEND_MODES, compositeOver, type Rgba } from "./blend";
import { Compositor, contentKey } from "./compositor";
import { rasterLayer, type EditorDocument } from "../document";

export function checkBlend(): Record<string, number> {
  const comp = new Compositor(document.createElement("canvas"));
  const pairs: [Rgba, Rgba][] = [
    [
      [0.2, 0.5, 0.8, 1],
      [0.6, 0.3, 0.1, 0.7],
    ],
    [
      [0.9, 0.1, 0.4, 1],
      [0.25, 0.75, 0.5, 1],
    ],
  ];
  const px = (c: Rgba) =>
    new ImageData(new Uint8ClampedArray(c.map((v) => Math.round(v * 255))), 1, 1);
  const out: Record<string, number> = {};
  try {
    for (const mode of BLEND_MODES) {
      let err = 0;
      for (const [b, s] of pairs) {
        comp.upload(contentKey("b"), px(b), 1, 1);
        comp.upload(contentKey("s"), px(s), 1, 1);
        const doc: EditorDocument = {
          v: 2,
          width: 1,
          height: 1,
          seed: 1,
          layers: [
            { ...rasterLayer("b", { file: "b" }, 1, 1), id: "b" },
            { ...rasterLayer("s", { file: "s" }, 1, 1), id: "s", blend: mode },
          ],
        };
        const got = comp.exportCanvas(doc).getContext("2d")?.getImageData(0, 0, 1, 1).data;
        const q = (v: number) => Math.round(v * 255) / 255;
        const want = compositeOver(mode, b.map(q) as Rgba, s.map(q) as Rgba);
        for (let i = 0; i < 4; i++)
          err = Math.max(err, Math.abs((got?.[i] ?? 0) - (want[i] ?? 0) * 255));
      }
      out[mode] = err;
    }
  } finally {
    comp.dispose();
  }
  return out;
}
