/**
 * CPU side of the layer pixels: one 2D canvas per raster layer, per mask and per rasterised text or
 * shape layer, kept in step with the compositor's textures. Painting tools draw on these canvases and
 * report the touched rectangle; `persist` writes changed ones as PNG files of the document.
 */
import { contentKey, fieldKey, lutKey, maskKey, type Compositor } from "./compositor/compositor";
import type { Field } from "./tools/liquify";
import { blurCoverage } from "./selection/selection";
import { parseCube } from "./adjustments";
import { contentSize, walk, type EditorDocument, type Layer, type PixelRef } from "./document";
import {
  drawImageLayer,
  drawShape,
  drawText,
  measurer,
  shapeDraw,
  textDraw,
  type ImageDraw,
} from "./localEdit";
import { ensureFonts } from "./fonts";
import { fullOf } from "../references/common";
import { blobGet, blobPut } from "./storage";
import { loadSource } from "./renderer";
import { DOC_MAX } from "./document";

export const maskId = (layerId: string) => `${layerId}:mask`;
/** Dirty-set key and file of a layer's liquify field. */
export const liqId = (layerId: string) => `${layerId}:liq`;
export const liqFile = (layerId: string) => `${layerId}.liq`;

function newCanvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}

export function ctx2d(c: HTMLCanvasElement) {
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("canvas");
  return ctx;
}

/** Red channel of a grey mask canvas region. */
function redOf(img: ImageData): Uint8Array {
  const out = new Uint8Array(img.width * img.height);
  for (let i = 0; i < out.length; i++) out[i] = img.data[i * 4] ?? 0;
  return out;
}

export class Pixels {
  private canvases = new Map<string, HTMLCanvasElement>();
  private dirty = new Set<string>();
  private sigs = new Map<string, string>();
  private loading = new Map<string, Promise<void>>();
  /** Fonts that could not load (drawn with Archivo). */
  missingFonts = new Set<string>();
  /** Files that could not be read (shown as a notice, layer stays empty). */
  failed = new Set<string>();

  constructor(
    private comp: Compositor,
    public docId: string,
  ) {}

  canvas = (key: string) => this.canvases.get(key) ?? null;

  private fields = new Map<string, Field>();

  field = (layerId: string) => this.fields.get(layerId) ?? null;

  /** A new or replaced liquify field, uploaded and marked changed. */
  putField(layerId: string, f: Field) {
    this.fields.set(layerId, f);
    this.dirty.add(liqId(layerId));
    this.comp.uploadField(fieldKey(layerId), f);
  }

  /** After a liquify dab: re-upload the touched cells. */
  touchedField(layerId: string, r?: { x: number; y: number; w: number; h: number }) {
    const f = this.fields.get(layerId);
    if (!f) return;
    this.dirty.add(liqId(layerId));
    if (r) this.comp.uploadFieldRect(fieldKey(layerId), f, r);
    else this.comp.uploadField(fieldKey(layerId), f);
  }

  copyField(from: string, to: string) {
    const f = this.fields.get(from);
    if (f) this.putField(to, { ...f, data: f.data.slice() });
  }

  /** A new or replaced canvas for `key` (a layer id or `maskId(id)`), uploaded and marked changed. */
  put(key: string, c: HTMLCanvasElement, feather = 0) {
    this.canvases.set(key, c);
    this.dirty.add(key);
    this.upload(key, feather);
  }

  /** A canvas that already matches its stored ref (not written again until painted on). */
  seed(key: string, c: HTMLCanvasElement) {
    this.canvases.set(key, c);
    this.upload(key);
  }

  /** Copies the canvas of `from` to `to` (duplicate layer). */
  copy(from: string, to: string) {
    const c = this.canvases.get(from);
    if (!c) return;
    const n = newCanvas(c.width, c.height);
    ctx2d(n).drawImage(c, 0, 0);
    this.put(to, n);
  }

  /** After painting: re-upload `rect` (or all) of `key`. Masks get their feather at `settle`. */
  touched(key: string, rect?: { x: number; y: number; w: number; h: number }) {
    this.dirty.add(key);
    const c = this.canvases.get(key);
    if (!c) return;
    const isMask = key.endsWith(":mask");
    const r = rect && clipRect(rect, c.width, c.height);
    if (!r) return this.upload(key, 0);
    if (r.w <= 0 || r.h <= 0) return;
    const img = ctx2d(c).getImageData(r.x, r.y, r.w, r.h);
    if (isMask) this.comp.uploadMaskRect(maskKey(key.slice(0, -5)), redOf(img), r.x, r.y, r.w, r.h);
    else this.comp.uploadRect(contentKey(key), img, r.x, r.y);
  }

  /** Full upload of `key` (mask feather applied). */
  upload(key: string, feather = 0) {
    const c = this.canvases.get(key);
    if (!c) return;
    if (key.endsWith(":mask")) {
      const id = key.slice(0, -5);
      const red = redOf(ctx2d(c).getImageData(0, 0, c.width, c.height));
      this.comp.uploadMask(
        maskKey(id),
        feather > 0 ? blurCoverage(red, c.width, c.height, feather) : red,
        c.width,
        c.height,
      );
      this.sigs.set(key, `f${feather}`);
    } else this.comp.upload(contentKey(key), c, c.width, c.height);
  }

  /** Straight-alpha RGBA of a layer canvas. */
  rgba(key: string): ImageData | null {
    const c = this.canvases.get(key);
    return c ? ctx2d(c).getImageData(0, 0, c.width, c.height) : null;
  }

  private async read(ref: PixelRef): Promise<ImageBitmap> {
    const src: string | Blob =
      "asset" in ref
        ? (fullOf(ref.asset) ?? `media://asset/${ref.asset}`)
        : await blobGet(this.docId, ref.file);
    const { bitmap } = await loadSource(src, Math.min(DOC_MAX, this.comp.maxTexture));
    return bitmap;
  }

  /** Loads, rasterises and uploads whatever `doc` needs and is missing or stale. */
  async sync(doc: EditorDocument): Promise<void> {
    const jobs: Promise<void>[] = [];
    walk(doc.layers, (l) => {
      jobs.push(this.syncContent(l));
      if (l.mask) jobs.push(this.syncMask(l));
      if (l.liquify) jobs.push(this.syncField(l, doc));
      if (
        l.kind === "adjustment" &&
        l.adjust.type === "lut" &&
        l.adjust.ref &&
        "file" in l.adjust.ref
      )
        jobs.push(this.syncLut(l.adjust.ref.file));
    });
    await Promise.all(jobs);
  }

  private once(key: string, fn: () => Promise<void>) {
    let p = this.loading.get(key);
    if (!p) {
      p = fn().catch(() => {
        this.failed.add(key);
      });
      this.loading.set(key, p);
    }
    return p;
  }

  private async syncContent(l: Layer) {
    if (l.kind === "raster" || l.kind === "generative") {
      if (this.canvases.has(l.id)) return;
      const ref = l.pixels;
      const lookSig = l.kind === "raster" && l.look ? JSON.stringify(l.look) : "";
      await this.once(`${l.id}|${JSON.stringify(ref)}|${lookSig}`, async () => {
        const bmp = await this.read(ref);
        const c = newCanvas(l.w, l.h);
        const ctx = ctx2d(c);
        if (l.kind === "raster" && l.look) {
          const lk = l.look;
          const d: ImageDraw = {
            kind: "image",
            asset: "",
            x: 0,
            y: 0,
            w: l.w,
            h: l.h,
            opacity: 1,
            img: lk.img,
            r: lk.radius,
            circle: lk.circle,
            border: lk.border,
            shadow: lk.shadow,
          };
          drawImageLayer(ctx, d, bmp);
        } else ctx.drawImage(bmp, 0, 0, l.w, l.h);
        bmp.close();
        if (this.canvases.has(l.id)) return;
        this.canvases.set(l.id, c);
        this.upload(l.id);
      });
      return;
    }
    if (l.kind !== "text" && l.kind !== "shape") return;
    const sig = JSON.stringify(l.kind === "text" ? [l.text, l.frame] : [l.shape, l.frame]);
    if (this.sigs.get(l.id) === sig) return;
    this.sigs.set(l.id, sig);
    const c = await rasterise(l, this.missingFonts);
    if (this.sigs.get(l.id) !== sig) return;
    this.canvases.set(l.id, c);
    this.upload(l.id);
  }

  private async syncMask(l: Layer) {
    const m = l.mask;
    if (!m) return;
    const key = maskId(l.id);
    if (this.canvases.has(key)) {
      if (this.sigs.get(key) !== `f${m.feather}`) this.upload(key, m.feather);
      return;
    }
    await this.once(`${key}|${JSON.stringify(m.ref)}`, async () => {
      const bmp = await this.read(m.ref);
      const c = newCanvas(m.w, m.h);
      ctx2d(c).drawImage(bmp, 0, 0, m.w, m.h);
      bmp.close();
      if (this.canvases.has(key)) return;
      this.canvases.set(key, c);
      this.upload(key, m.feather);
    });
  }

  private async syncField(l: Layer, doc: EditorDocument) {
    const ref = l.liquify;
    if (!ref || this.fields.has(l.id)) return;
    await this.once(`liq|${l.id}|${ref.file}`, async () => {
      const buf = await (await blobGet(this.docId, ref.file)).arrayBuffer();
      const data = new Float32Array(buf);
      if (data.length !== ref.w * ref.h * 2) throw new Error("liquify field size");
      if (this.fields.has(l.id)) return;
      const { w: cw, h: ch } = contentSize(l, doc);
      this.fields.set(l.id, { w: ref.w, h: ref.h, cw, ch, data });
      this.comp.uploadField(fieldKey(l.id), this.fields.get(l.id) as Field);
    });
  }

  private async syncLut(file: string) {
    await this.once(`lut|${file}`, async () => {
      const text = await (await blobGet(this.docId, file)).text();
      const lut = parseCube(text);
      this.comp.uploadLut(lutKey(file), lut.size, lut.data);
    });
  }

  /** Stores a `.cube` file for the document and uploads it; returns its file id. */
  async addLut(text: string): Promise<{ file: string; title: string }> {
    const lut = parseCube(text);
    const file = `lut-${Math.random().toString(36).slice(2, 10)}`;
    await blobPut(this.docId, file, new Blob([text], { type: "text/plain" }));
    this.comp.uploadLut(lutKey(file), lut.size, lut.data);
    this.loading.set(`lut|${file}`, Promise.resolve());
    return { file, title: lut.title };
  }

  /**
   * Writes the changed canvases of layers in `doc` as PNG files and returns the document with its
   * pixel refs pointing at them. Unchanged layers keep their refs (often the source asset).
   */
  async persist(doc: EditorDocument): Promise<EditorDocument> {
    const write = new Map<string, string>();
    for (const key of [...this.dirty]) {
      if (key.endsWith(":liq")) {
        const id = key.slice(0, -4);
        const f = this.fields.get(id);
        if (!f) continue;
        await blobPut(this.docId, liqFile(id), new Blob([f.data.slice().buffer]));
        this.dirty.delete(key);
        write.set(key, liqFile(id));
        continue;
      }
      const c = this.canvases.get(key);
      if (!c) continue;
      const file = key.replace(":", ".");
      const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/png"));
      if (!blob) continue;
      await blobPut(this.docId, file, blob);
      this.dirty.delete(key);
      write.set(key, file);
    }
    const files = new Map<string, string>(this.written);
    for (const [k, f] of write) files.set(k, f);
    this.written = files;
    const fix = (l: Layer): Layer => {
      let out = l;
      const f = files.get(l.id);
      if (f && (out.kind === "raster" || out.kind === "generative")) {
        const c = this.canvases.get(l.id);
        out = { ...out, pixels: { file: f }, ...(c ? { w: c.width, h: c.height } : {}) };
        if (out.kind === "raster") delete out.look;
      }
      const mf = files.get(maskId(l.id));
      if (mf && out.mask) out = { ...out, mask: { ...out.mask, ref: { file: mf } } };
      const lf = files.get(liqId(l.id));
      if (lf && out.liquify) out = { ...out, liquify: { ...out.liquify, file: lf } };
      return out.kind === "group" ? { ...out, children: out.children.map(fix) } : out;
    };
    return { ...doc, layers: doc.layers.map(fix) };
  }

  /** Files written so far (layer or mask key → file id), so later saves keep pointing at them. */
  private written = new Map<string, string>();

  /** True while some canvas has unsaved changes. */
  get changed() {
    return this.dirty.size > 0;
  }
}

function clipRect(r: { x: number; y: number; w: number; h: number }, w: number, h: number) {
  const x = Math.max(0, Math.floor(r.x));
  const y = Math.max(0, Math.floor(r.y));
  return {
    x,
    y,
    w: Math.min(w, Math.ceil(r.x + r.w)) - x,
    h: Math.min(h, Math.ceil(r.y + r.h)) - y,
  };
}

/** A text or shape layer drawn by the local-edit code on a canvas of its frame size. */
export async function rasterise(
  l: Extract<Layer, { kind: "text" | "shape" }>,
  missing?: Set<string>,
): Promise<HTMLCanvasElement> {
  const { w, h } = l.frame;
  const c = newCanvas(w, h);
  const ctx = ctx2d(c);
  ctx.imageSmoothingQuality = "high";
  const d =
    l.kind === "text"
      ? await (async () => {
          const font = l.text.font ?? "archivo";
          for (const f of await ensureFonts([font])) missing?.add(f);
          await document.fonts.load(`32px sans-serif`, l.text.text).catch(() => undefined);
          const draw = textDraw(l.text, w, h, measurer(ctx));
          await document.fonts.load(draw.font, l.text.text).catch(() => undefined);
          return textDraw(l.text, w, h, measurer(ctx));
        })()
      : shapeDraw(l.shape, w, h);
  ctx.save();
  if (d.rotation) {
    const b = d.kind === "text" ? (d.block ?? { x: 0, y: 0, w, h }) : d;
    const [cx, cy] = [b.x + b.w / 2, b.y + b.h / 2];
    ctx.translate(cx, cy);
    ctx.rotate((d.rotation * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }
  if (d.kind === "text") drawText(ctx, d);
  else drawShape(ctx, d);
  ctx.restore();
  return c;
}
