/**
 * Local inference through the core (`src-tauri/src/local_ai.rs`): images go as raw RGBA bytes,
 * masks come back as one byte per pixel. Inputs are scaled down to what each model uses before they
 * cross the IPC; results are scaled back by the caller. The browser preview runs synthetic stand-ins
 * (`mock.ts`), free and instant.
 */
import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "../../../shell/window-controls";
import { ctx2d } from "../pixels";
import * as mock from "./mock";

export interface Plane {
  w: number;
  h: number;
  data: Uint8Array;
}

/** Longest side sent per kind (the models' own input sizes, or a little above). */
export const SEND = { object: 1024, subject: 1024, parts: 512, depth: 518, erase: 1536 } as const;

/** `src` scaled to fit `long` (never up) as RGBA. */
export function rgbaOf(src: CanvasImageSource & { width: number; height: number }, long: number) {
  const k = Math.min(1, long / Math.max(src.width, src.height));
  const w = Math.max(1, Math.round(src.width * k));
  const h = Math.max(1, Math.round(src.height * k));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const x = ctx2d(c);
  x.imageSmoothingQuality = "high";
  x.drawImage(src, 0, 0, w, h);
  return { w, h, data: x.getImageData(0, 0, w, h).data };
}

type Img = { w: number; h: number; data: Uint8ClampedArray };

async function call(cmd: string, img: Img, headers: Record<string, string> = {}) {
  const buf = await invoke<ArrayBuffer>(cmd, new Uint8Array(img.data.buffer), {
    headers: { "x-w": String(img.w), "x-h": String(img.h), ...headers },
  });
  return new Uint8Array(buf);
}

/** Subject matte (255 = subject). */
export async function matte(model: string, img: Img): Promise<Plane> {
  const data = inTauri ? await call("local_matte", img, { "x-model": model }) : mock.matte(img);
  return { w: img.w, h: img.h, data };
}

/** Person parts of MediaPipe's multiclass model (see `PART_CLASSES`). */
export const PART_CLASSES = {
  face: [3],
  hair: [1],
  skin: [2, 3],
  clothes: [4],
  background: [0],
} as const;
export type Part = keyof typeof PART_CLASSES;

export async function parts(img: Img, part: Part): Promise<Plane> {
  const classes = PART_CLASSES[part].join(",");
  const data = inTauri
    ? await call("local_parts", img, { "x-classes": classes })
    : mock.parts(img, part);
  return { w: img.w, h: img.h, data };
}

/** Relative depth, 255 = nearest. */
export async function depth(img: Img): Promise<Plane> {
  const data = inTauri ? await call("local_depth", img) : mock.depth(img);
  return { w: img.w, h: img.h, data };
}

/** Fills the pixels whose alpha is set (alpha = coverage of the hole); opaque RGBA back. */
export async function inpaint(model: string, img: Img): Promise<Uint8ClampedArray> {
  if (!inTauri) return mock.inpaint(img);
  return new Uint8ClampedArray((await call("local_inpaint", img, { "x-model": model })).buffer);
}

let mockEmbedded: { key: string; img: Img } | null = null;

export async function samHas(key: string): Promise<boolean> {
  if (!inTauri) return mockEmbedded?.key === key;
  return invoke<boolean>("local_sam_has", { key });
}

export async function samEmbed(key: string, img: Img) {
  if (!inTauri) {
    await new Promise((ok) => setTimeout(ok, 150));
    mockEmbedded = { key, img };
    return;
  }
  await call("local_sam_embed", img, { "x-key": key });
}

export interface SamPrompt {
  /** `[x, y, label]` in embedded-image pixels; label 1 adds, 0 removes. */
  points: [number, number, number][];
  box: [number, number, number, number] | null;
}

/** Mask at the embedded image's size. */
export async function samDecode(key: string, size: { w: number; h: number }, p: SamPrompt) {
  if (!inTauri) {
    if (!mockEmbedded || mockEmbedded.key !== key) throw new Error("embedding_missing");
    return { ...size, data: mock.sam(mockEmbedded.img, p) };
  }
  const buf = await invoke<ArrayBuffer>("local_sam_decode", {
    key,
    points: p.points,
    bbox: p.box,
  });
  return { ...size, data: new Uint8Array(buf) };
}
