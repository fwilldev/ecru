/**
 * PNG files of layer canvases for the autosave. WebKit's `toBlob` compresses on the main thread
 * (400 ms and more for a photo), so the pixels go to a worker in strips, with a pause between them.
 */
import { ctx2d } from "./pixels";
import type { EncodeMessage } from "./encode.worker";

const STRIP_PIXELS = 1024 * 1024;

let worker: Worker | null = null;
/** Set when the worker cannot run here; `toBlob` does the work then. */
let broken = typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined";
let nextId = 1;
const waiting = new Map<number, (b: Blob | null) => void>();

function fail() {
  broken = true;
  for (const done of waiting.values()) done(null);
  waiting.clear();
}

function encoder(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL("./encode.worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (e: MessageEvent<{ id: number; blob: Blob | null }>) => {
    if (!e.data.blob) broken = true;
    waiting.get(e.data.id)?.(e.data.blob);
    waiting.delete(e.data.id);
  };
  worker.onerror = fail;
  return worker;
}

/**
 * `c` as a PNG, or "stale" when `stale()` turned true while it was read. `pause` runs before every
 * strip and resolves when the main thread is free (never during a brush stroke).
 */
export async function encodePng(
  c: HTMLCanvasElement,
  pause: () => Promise<void>,
  stale: () => boolean,
): Promise<Blob | "stale" | null> {
  if (!broken) {
    const id = nextId++;
    try {
      const w = encoder();
      const send = (m: EncodeMessage, move: Transferable[] = []) => w.postMessage(m, move);
      const done = new Promise<Blob | null>((ok) => waiting.set(id, ok));
      send({ id, w: c.width, h: c.height });
      const rows = Math.max(1, Math.floor(STRIP_PIXELS / c.width));
      for (let y = 0; y < c.height && !broken; y += rows) {
        await pause();
        if (stale()) {
          waiting.delete(id);
          send({ id, cancel: true });
          return "stale";
        }
        const img = ctx2d(c).getImageData(0, y, c.width, Math.min(rows, c.height - y));
        send({ id, y, img }, [img.data.buffer]);
      }
      if (!broken) {
        send({ id, end: true });
        const blob = await done;
        if (blob) return blob;
      }
    } catch {
      waiting.delete(id);
      broken = true;
    }
  }
  await pause();
  return new Promise<Blob | null>((ok) => c.toBlob(ok, "image/png"));
}
