/** Encodes a layer canvas as PNG off the main thread; it arrives in strips (see `encode.ts`). */
export type EncodeMessage =
  | { id: number; w: number; h: number }
  | { id: number; y: number; img: ImageData }
  | { id: number; end: true }
  | { id: number; cancel: true };

const jobs = new Map<number, OffscreenCanvas>();

const ctxOf = (c: OffscreenCanvas) => {
  const g = c.getContext("2d", { willReadFrequently: true });
  if (!g) throw new Error("canvas");
  return g;
};

self.onmessage = async (e: MessageEvent<EncodeMessage>) => {
  const m = e.data;
  try {
    if ("w" in m) jobs.set(m.id, new OffscreenCanvas(m.w, m.h));
    else if ("cancel" in m) jobs.delete(m.id);
    else {
      const c = jobs.get(m.id);
      if (!c) return;
      if ("img" in m) ctxOf(c).putImageData(m.img, 0, m.y);
      else {
        jobs.delete(m.id);
        self.postMessage({ id: m.id, blob: await c.convertToBlob({ type: "image/png" }) });
      }
    }
  } catch {
    jobs.delete(m.id);
    self.postMessage({ id: m.id, blob: null });
  }
};
