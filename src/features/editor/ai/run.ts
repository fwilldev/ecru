/**
 * Runs an AI action on the open document (docs/editor-pro/README.md, "AI actions"): region and masks
 * from the selection, crop render, mask adapter, upload, job through the normal path (preflight,
 * budget, activity log), results resized back and composited through the blend mask into a
 * generative layer (or a selection, a masked copy, several layers). The preview and the sample
 * scenarios use `mock.ts` instead of uploads and jobs.
 */
import type { CatalogModel } from "../../../catalog/types";
import { estimateCost } from "../../../catalog/price";
import { actions, awaitJob, getState, live } from "../../../data/store";
import { EDITOR_INPUT_TAG } from "../../../data/assets";
import { fullOf } from "../../references/common";
import type { Ctx } from "../actions";
import { addLayer } from "../actions";
import {
  cropDocument,
  findLayer,
  locate,
  newId,
  rasterLayer,
  updateLayer,
  type EditorDocument,
  type GenerativeLayer,
  type Generation,
  type Layer,
  type PixelRef,
} from "../document";
import { ctx2d } from "../pixels";
import { GREY } from "../colors";
import { loadSource } from "../renderer";
import { combine, isEmpty, selBounds, type Sel } from "../selection/selection";
import { blobGet, blobPut } from "../storage";
import {
  ACTION_DEFS,
  jobInput,
  maskMode,
  maskSpec,
  sizeRule,
  type ActionId,
  type Sides,
} from "./actions";
import { layerBox } from "../actions";
import { decodeMask, encodeMask } from "./mask";
import { mockResults } from "./mock";
import { isLocal, type LocalOffer } from "../local/catalog";
import * as local from "../local/infer";
import {
  blendLayer,
  contextRegion,
  cropCoverage,
  deriveMasks,
  expandCoverage,
  growFor,
  snapSize,
  type Rect,
} from "./region";

export type Phase = "prepare" | "upload" | "queue" | "local" | "composite";

/** Thrown when the user cancels a local run. */
export class Cancelled extends Error {}

// ponytail: cancelling stops waiting and drops the result; the core finishes the inference in the
// background (ONNX Runtime has no mid-run abort through our IPC). Add RunOptions::terminate if the
// held model lock ever matters.
let cancelLocal: (() => void) | null = null;
/** Cancels the local run in progress, if any. */
export const cancelLocalRun = () => cancelLocal?.();

export interface RunSpec {
  action: ActionId;
  model: CatalogModel;
  prompt: string;
  count: number;
  references: string[];
  /** Improve detail: 0…1. */
  strength: number;
  /** Expand: canvas pixels added per side. */
  sides?: Sides;
  /** Regenerate into this generative layer (its region and mask). */
  layerId?: string;
  /** Remove the selected pixels' hole after Extract to layer. */
  fillHole?: boolean;
  /** Layer name when there is no prompt. */
  name?: string;
  /** Select person parts: which part. */
  part?: local.Part;
  /** Selection results: select the rest instead (Select subject → background). */
  invert?: boolean;
  /** Instruct / Upscale: this layer alone instead of the whole image. */
  target?: string;
  /** More variants like the chosen one of the layer `layerId`, made from it by an instruction model. */
  similar?: boolean;
  /** LoRAs for models that take them. */
  loras?: { ref: string; scale: number }[];
}

export interface RunResult {
  layerId?: string;
  count: number;
}

const canvasOf = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
};

const imageData = (px: Uint8ClampedArray, w: number, h: number) =>
  new ImageData(new Uint8ClampedArray(px), w, h);

const isLive = () => getState().scenario === "live";

/** `src` drawn into a new canvas of `w`×`h` (high-quality resampling). */
function resized(src: CanvasImageSource, w: number, h: number) {
  const c = canvasOf(w, h);
  const x = ctx2d(c);
  x.imageSmoothingQuality = "high";
  x.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

/** Coverage → a grey canvas (for resampling and storage). */
function coverageCanvas(cov: Uint8Array, w: number, h: number) {
  const c = canvasOf(w, h);
  const rgba = encodeMask(cov, { polarity: "white_edits", format: "bw" });
  ctx2d(c).putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
  return c;
}

/** Resamples coverage to `w`×`h` (bilinear through a canvas, read back from red). */
export function resizeCoverage(cov: Uint8Array, w: number, h: number, W: number, H: number) {
  if (w === W && h === H) return cov;
  const img = ctx2d(resized(coverageCanvas(cov, w, h), W, H)).getImageData(0, 0, W, H);
  const out = new Uint8Array(W * H);
  for (let i = 0; i < out.length; i++) out[i] = img.data[i * 4] ?? 0;
  return out;
}

const toBlob = (c: HTMLCanvasElement) =>
  new Promise<Blob>((ok, fail) =>
    c.toBlob((b) => (b ? ok(b) : fail(new Error("encode"))), "image/png"),
  );

async function loadRef(docId: string, ref: PixelRef): Promise<ImageBitmap> {
  const src =
    "asset" in ref
      ? (fullOf(ref.asset) ?? `media://asset/${ref.asset}`)
      : await blobGet(docId, ref.file);
  return (await loadSource(src, 8192)).bitmap;
}

/** Like the chosen variant, but not the same: the crop shows the variant in place. */
const similarCommand = (m: CatalogModel, prompt: string) => {
  const where = maskMode(m) === "composite" ? "the centre of the image" : "the masked area";
  const what = prompt.trim() ? ` (${prompt.trim()})` : "";
  return `Create a similar variation of the content in ${where}${what}: same subject, style and lighting, different details. Keep everything else unchanged.`;
};

/** The document up to and including the top-level layer that holds `id`. */
function docUpTo(doc: EditorDocument, id: string): EditorDocument {
  const holds = (l: Layer): boolean =>
    l.id === id || (l.kind === "group" && l.children.some(holds));
  const i = doc.layers.findIndex(holds);
  return i < 0 ? doc : { ...doc, layers: doc.layers.slice(0, i + 1) };
}

/** The document as a model should see it under `layerId`: layers from that one up are left out. */
function docBelow(doc: EditorDocument, layerId?: string): EditorDocument {
  if (!layerId) return doc;
  const at = locate(doc.layers, layerId);
  if (at && !at.parent) return { ...doc, layers: doc.layers.slice(0, at.index) };
  return updateLayer(doc, layerId, (l) => ({ ...l, visible: false }));
}

/** The job input a run would send, with placeholders for the uploads (price and quote). */
export function priceInput(spec: Omit<RunSpec, "layerId">, size: [number, number]) {
  return jobInput({
    action: spec.action,
    model: spec.model,
    prompt: spec.prompt,
    image: "estimate",
    mask: spec.model.media.mask ? "estimate" : undefined,
    size: snapSize(size[0], size[1], sizeRule(spec.model)),
    sides: spec.sides,
    strength: spec.strength,
    loras: spec.loras,
  });
}

/** Price of a run: the catalog estimate for one job times the count; null when unknown. */
export function estimate(spec: Omit<RunSpec, "layerId">, size: [number, number]): number | null {
  return estimateCost(spec.model, priceInput(spec, size), spec.count)?.totalUsd ?? null;
}

interface Plan {
  /** Canvas-space region the result covers. */
  region: Rect;
  /** Coverage of the area to change at region size. */
  cov: Uint8Array;
  /** Document rendered as the model input (canvas size). */
  source: EditorDocument;
  /** Outpaint endpoints: the area of the old image inside `region` (they get only that). */
  inner?: Rect;
}

/** Region, coverage and source of a run; grows the canvas first for Expand. */
async function plan(c: Ctx, spec: RunSpec): Promise<Plan> {
  const s = c.store.s;
  const def = ACTION_DEFS[spec.action];
  if (spec.layerId) {
    const l = findLayer(s.doc.layers, spec.layerId) as GenerativeLayer | null;
    if (!l || l.kind !== "generative") throw new Error("layer");
    const r = l.gen.region;
    let cov = new Uint8Array(r.w * r.h).fill(255);
    if (l.gen.mask) {
      const bmp = await loadRef(s.docId, l.gen.mask);
      const img = ctx2d(resized(bmp, r.w, r.h)).getImageData(0, 0, r.w, r.h);
      bmp.close();
      cov = cov.map((_, i) => img.data[i * 4] ?? 0);
    }
    return { region: r, cov, source: (spec.similar ? docUpTo : docBelow)(s.doc, l.id) };
  }
  if (spec.action === "harmonize") {
    // The layer's own shape is the area to change; the model sees it over what lies below.
    const l = spec.target ? findLayer(s.doc.layers, spec.target) : null;
    if (!l) throw new Error("layer");
    const { width: W, height: H } = s.doc;
    const px = ctx2d(
      c.comp.exportCanvas({
        ...s.doc,
        layers: [{ ...l, opacity: 1, blend: "normal", clip: false, visible: true }],
      }),
    ).getImageData(0, 0, W, H).data;
    const shape: Sel = {
      w: W,
      h: H,
      data: new Uint8Array(W * H).map((_, i) => px[i * 4 + 3] ?? 0),
    };
    const b = selBounds(shape);
    if (!b) throw new Error("layer");
    const region = regionFor(spec.action, b, W, H);
    return { region, cov: cropCoverage(shape, region), source: docUpTo(s.doc, l.id) };
  }
  if (spec.action === "expand" && spec.sides) {
    const { left, right, top, bottom } = spec.sides;
    const { width: W, height: H } = s.doc;
    const before = { x: left, y: top, w: W, h: H };
    const grown = { x: -left, y: -top, w: W + left + right, h: H + top + bottom };
    c.store.commit(cropDocument(s.doc, grown), "expandCanvas", null, {
      sel: null,
      view: { ...s.view, fit: true },
    });
    const doc = c.store.s.doc;
    const region = { x: 0, y: 0, w: doc.width, h: doc.height };
    const overlap = growFor(region);
    return {
      region,
      cov: expandCoverage(doc.width, doc.height, before, overlap),
      source: doc,
      inner: before,
    };
  }
  const { width: W, height: H } = s.doc;
  const whole = { x: 0, y: 0, w: W, h: H };
  const target = spec.target ? findLayer(s.doc.layers, spec.target) : null;
  if (target) {
    // The layer alone, over its own box (clipped to the canvas).
    const b = layerBox(target, s.doc);
    const x = Math.max(0, Math.floor(b?.x ?? 0));
    const y = Math.max(0, Math.floor(b?.y ?? 0));
    const region = {
      x,
      y,
      w: Math.max(1, Math.min(W, Math.ceil((b?.x ?? 0) + (b?.w ?? W))) - x),
      h: Math.max(1, Math.min(H, Math.ceil((b?.y ?? 0) + (b?.h ?? H))) - y),
    };
    return {
      region,
      cov: new Uint8Array(region.w * region.h).fill(255),
      source: { ...s.doc, layers: [{ ...target, visible: true, opacity: 1 }] },
    };
  }
  const sel = s.sel && !isEmpty(s.sel) ? s.sel : null;
  if (sel && spec.action === "bg_replace") {
    // The selection is the subject: the background around it changes.
    return { region: whole, cov: cropCoverage(sel, whole).map((v) => 255 - v), source: s.doc };
  }
  if (sel && def.selection !== "none") {
    const b = selBounds(sel);
    if (b) {
      const region = regionFor(spec.action, b, W, H);
      return { region, cov: cropCoverage(sel, region), source: s.doc };
    }
  }
  return { region: whole, cov: new Uint8Array(W * H).fill(255), source: s.doc };
}

/** The region a run on a selection with bounds `b` sends: tight for Upscale / Restore face. */
export const regionFor = (a: ActionId, b: Rect, W: number, H: number): Rect =>
  a === "upscale" || a === "face" ? b : contextRegion(b, W, H);

/** Crop of `doc` at `r`, flattened onto grey where transparent when `flatten`. */
export function renderCrop(c: Ctx, doc: EditorDocument, r: Rect, flatten: boolean) {
  const full = c.comp.exportCanvas(doc);
  const out = canvasOf(r.w, r.h);
  const x = ctx2d(out);
  if (flatten) {
    x.fillStyle = GREY;
    x.fillRect(0, 0, r.w, r.h);
  }
  x.drawImage(full, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  full.width = full.height = 0;
  return out;
}

/** Sends the crop (and mask) and waits for the results, or makes stand-ins in the preview. */
async function generate(
  c: Ctx,
  spec: RunSpec,
  p: Plan,
  onPhase: (ph: Phase) => void,
): Promise<{ canvases: HTMLCanvasElement[]; refs: PixelRef[]; jobIds: string[] }> {
  const m = spec.model;
  const outpaint = spec.action === "expand" && !!m.expand && !!p.inner;
  const area = outpaint && p.inner ? p.inner : p.region;
  const [sw, sh] = snapSize(area.w, area.h, sizeRule(m));
  const k = sw / area.w;
  const mode = maskMode(m);
  const crop = resized(
    renderCrop(c, p.source, area, spec.action === "expand" && !outpaint),
    sw,
    sh,
  );
  const grow = growFor(p.region);
  const masks = deriveMasks(p.cov, p.region.w, p.region.h, grow);
  const modelMask = resizeCoverage(masks.model, p.region.w, p.region.h, sw, sh);
  if (mode === "in_image" && !outpaint) {
    const x = ctx2d(crop);
    const img = x.getImageData(0, 0, sw, sh);
    x.putImageData(imageData(encodeMask(modelMask, maskSpec(m), img.data), sw, sh), 0, 0);
  }
  const sides =
    outpaint && spec.sides
      ? {
          left: spec.sides.left * k,
          right: spec.sides.right * k,
          top: spec.sides.top * k,
          bottom: spec.sides.bottom * k,
        }
      : undefined;
  if (isLocal(m)) {
    onPhase("local");
    const canvases = [
      await Promise.race([
        localResult(m, spec, crop, modelMask),
        new Promise<never>((_, fail) => {
          cancelLocal = () => fail(new Cancelled("cancelled"));
        }),
      ]).finally(() => {
        cancelLocal = null;
      }),
    ];
    const refs: PixelRef[] = [];
    for (const cv of canvases) {
      const file = `gen-${newId()}`;
      await blobPut(c.store.s.docId, file, await toBlob(cv));
      refs.push({ file });
    }
    return { canvases, refs, jobIds: [] };
  }
  if (!isLive()) {
    onPhase("queue");
    await new Promise((ok) => setTimeout(ok, 400));
    const canvases = mockResults(spec.action, crop, spec.prompt, spec.count);
    const refs: PixelRef[] = [];
    for (const cv of canvases) {
      const file = `gen-${newId()}`;
      await blobPut(c.store.s.docId, file, await toBlob(cv));
      refs.push({ file });
    }
    return { canvases, refs, jobIds: [] };
  }
  onPhase("upload");
  const stamp = Date.now().toString(36);
  const imageId = await actions.importAsset(
    new File([await toBlob(crop)], `editor-${spec.action}-${stamp}.png`, { type: "image/png" }),
    "editor",
    [EDITOR_INPUT_TAG],
  );
  if (!imageId) throw new Error("upload");
  let maskId: string | undefined;
  if (m.media.mask && mode === "field" && !outpaint && spec.action !== "select_text") {
    const mc = canvasOf(sw, sh);
    ctx2d(mc).putImageData(imageData(encodeMask(modelMask, maskSpec(m)), sw, sh), 0, 0);
    maskId =
      (await actions.importAsset(
        new File([await toBlob(mc)], `editor-mask-${stamp}.png`, { type: "image/png" }),
        "editor",
        [EDITOR_INPUT_TAG],
      )) ?? undefined;
  }
  const input = jobInput({
    action: spec.action,
    model: m,
    prompt: spec.prompt,
    image: imageId,
    mask: maskId,
    references: spec.references,
    size: [sw, sh],
    sides,
    strength: spec.strength,
    loras: spec.loras,
    ...(spec.similar ? { command: similarCommand(m, spec.prompt) } : {}),
  });
  onPhase("queue");
  const ids = await live.run(
    {
      provider: m.provider,
      model: m.model,
      input,
      estimatedCostUsd: estimateCost(m, input, 1)?.totalUsd ?? null,
      project: getState().project,
      threads: [
        {
          sourceAssetId: imageId,
          role: "reference",
          slotField: m.media.images?.[0]?.field ?? null,
        },
      ],
    },
    Math.max(1, spec.count),
    undefined,
    undefined,
    "editor",
  );
  const settled = await Promise.allSettled(ids.map(awaitJob));
  const made = settled.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  if (!made.length) {
    // The provider's own message (refusals included), as it came.
    const failed = settled.find((r) => r.status === "rejected");
    throw failed?.status === "rejected" ? failed.reason : new Error("no result");
  }
  // The model's raw results are crops of the image: intermediates like the uploaded crop and mask.
  // They stay reachable as variants, in lineage and in the activity log, not in the library grid.
  await actions.tagMany(
    made.map((a) => a.id),
    [EDITOR_INPUT_TAG],
    [],
    true,
  );
  onPhase("composite");
  const canvases: HTMLCanvasElement[] = [];
  for (const a of made) {
    const bmp = await loadRef(c.store.s.docId, { asset: a.id });
    const cv = canvasOf(bmp.width, bmp.height);
    ctx2d(cv).drawImage(bmp, 0, 0);
    bmp.close();
    canvases.push(cv);
  }
  return { canvases, refs: made.map((a) => ({ asset: a.id })), jobIds: ids };
}

/**
 * A local model's result for the crop: the filled crop (erase), or the crop with the matte or the
 * person part as its alpha (cut-outs and selections read the alpha).
 */
async function localResult(
  m: LocalOffer,
  spec: RunSpec,
  crop: HTMLCanvasElement,
  mask: Uint8Array,
): Promise<HTMLCanvasElement> {
  const { width: w, height: h } = crop;
  if (m.purpose === "erase") {
    const send = local.rgbaOf(crop, local.SEND.erase);
    const hole = resizeCoverage(mask, w, h, send.w, send.h);
    for (let i = 0; i < hole.length; i++) send.data[i * 4 + 3] = hole[i] ?? 0;
    const out = await local.inpaint(m.model, send);
    return resized(imageCanvas(out, send.w, send.h), w, h);
  }
  const kind = m.purpose === "parts" ? "parts" : "subject";
  const send = local.rgbaOf(crop, local.SEND[kind]);
  const plane =
    m.purpose === "parts"
      ? await local.parts(send, spec.part ?? "face")
      : await local.matte(m.model, send);
  const alpha = resizeCoverage(plane.data, plane.w, plane.h, w, h);
  const x = ctx2d(crop);
  const img = x.getImageData(0, 0, w, h);
  for (let i = 0; i < alpha.length; i++) img.data[i * 4 + 3] = alpha[i] ?? 0;
  x.putImageData(img, 0, 0);
  return crop;
}

function imageCanvas(rgba: Uint8ClampedArray, w: number, h: number) {
  const c = canvasOf(w, h);
  ctx2d(c).putImageData(imageData(rgba, w, h), 0, 0);
  return c;
}

/** A result as layer pixels over `region`: resized (upscale keeps its resolution) and blended. */
function blendResult(result: HTMLCanvasElement, region: Rect, blend: Uint8Array, upscale: boolean) {
  const k = upscale ? Math.max(1, Math.min(4, result.width / region.w)) : 1;
  const w = Math.round(region.w * k);
  const h = Math.round(region.h * k);
  const sized = resized(result, w, h);
  const x = ctx2d(sized);
  const img = x.getImageData(0, 0, w, h);
  x.putImageData(
    imageData(blendLayer(img.data, resizeCoverage(blend, region.w, region.h, w, h)), w, h),
    0,
    0,
  );
  return sized;
}

/** Runs `spec`; resolves when its result is in the document. */
export async function runAction(
  c: Ctx,
  spec: RunSpec,
  onPhase: (p: Phase) => void = () => undefined,
): Promise<RunResult> {
  onPhase("prepare");
  if (spec.action === "extract") return extract(c);
  const p = await plan(c, spec);
  const out = await generate(c, spec, p, onPhase);
  onPhase("composite");
  const def = ACTION_DEFS[spec.action];
  const { region } = p;
  const docId = c.store.s.docId;

  if (def.result === "selection") {
    const res = out.canvases[0];
    if (!res) throw new Error("no result");
    const sized = resized(res, region.w, region.h);
    const px = ctx2d(sized).getImageData(0, 0, region.w, region.h).data;
    // Segmentation endpoints answer with a b/w mask; cut-outs and local mattes carry it as alpha.
    let cov = decodeMask(px, spec.action === "select_text" ? {} : { format: "alpha" });
    if (spec.invert) cov = cov.map((v) => 255 - v);
    const { width: W, height: H } = c.store.s.doc;
    const sel: Sel = { w: W, h: H, data: new Uint8Array(W * H) };
    for (let y = 0; y < region.h; y++)
      sel.data.set(cov.subarray(y * region.w, (y + 1) * region.w), (region.y + y) * W + region.x);
    const label = { select_subject: "selectSubject", select_parts: "selectParts" }[
      spec.action as string
    ];
    c.store.commitSel(combine(c.store.s.sel, sel, c.store.s.selectMode), label ?? "selectByText");
    return { count: 1 };
  }

  if (def.result === "layers") {
    for (const [i, res] of out.canvases.entries()) {
      const id = newId();
      c.pixels.put(id, resized(res, region.w, region.h));
      const l = rasterLayer(`${spec.model.name} ${i + 1}`, { file: id }, region.w, region.h, {
        x: region.x + region.w / 2,
        y: region.y + region.h / 2,
      });
      addLayer(c, { ...l, id }, "splitLayers");
    }
    return { count: out.canvases.length };
  }

  if (def.result === "masked_copy") {
    const res = out.canvases[0];
    if (!res) throw new Error("no result");
    const alpha = ctx2d(resized(res, region.w, region.h)).getImageData(0, 0, region.w, region.h);
    const cov = new Uint8Array(region.w * region.h).map((_, i) => alpha.data[i * 4 + 3] ?? 0);
    const id = addMaskedLayer(
      c,
      renderCrop(c, p.source, region, false),
      cov,
      region,
      spec.model.name,
      "removeBackground",
    );
    return { layerId: id, count: 1 };
  }

  // A generative layer (new, or more variants on the one being regenerated).
  const grow = growFor(region);
  const blend = deriveMasks(p.cov, region.w, region.h, grow).blend;
  const upscale = spec.action === "upscale";
  const first = out.canvases[0];
  if (!first) throw new Error("no result");
  const pixels = blendResult(first, region, blend, upscale);
  const existing = spec.layerId
    ? (findLayer(c.store.s.doc.layers, spec.layerId) as GenerativeLayer | null)
    : null;
  if (existing) {
    const before = c.pixels.rgba(existing.id);
    c.pixels.put(existing.id, pixels);
    const after = c.pixels.rgba(existing.id);
    const gen: Generation = {
      ...existing.gen,
      // "Similar" may run another model; Regenerate keeps the layer's own.
      ...(spec.similar
        ? {}
        : { prompt: spec.prompt, provider: spec.model.provider, model: spec.model.model }),
      variants: [...existing.gen.variants, ...out.refs],
      chosen: existing.gen.variants.length,
      jobIds: [...existing.gen.jobIds, ...out.jobIds],
    };
    const doc = updateLayer(c.store.s.doc, existing.id, (l) => ({
      ...(l as GenerativeLayer),
      gen,
      w: pixels.width,
      h: pixels.height,
    }));
    if (before && after && before.width === after.width && before.height === after.height)
      c.store.commitPixels("regenerate", [{ key: existing.id, x: 0, y: 0, before, after }], doc);
    else c.store.commit(doc, "regenerate");
    return { layerId: existing.id, count: out.canvases.length };
  }
  const id = newId();
  const maskFile = `${id}-gmask`;
  await blobPut(docId, maskFile, await toBlob(coverageCanvas(p.cov, region.w, region.h)));
  c.pixels.put(id, pixels);
  const layer: GenerativeLayer = {
    ...rasterLayer(
      spec.prompt.trim() || spec.name || spec.model.name,
      { file: id },
      pixels.width,
      pixels.height,
      {
        x: region.x + region.w / 2,
        y: region.y + region.h / 2,
        scaleX: region.w / pixels.width,
        scaleY: region.h / pixels.height,
      },
    ),
    id,
    kind: "generative",
    gen: {
      action: spec.action,
      prompt: spec.prompt,
      provider: spec.model.provider,
      model: spec.model.model,
      seed: null,
      params: { grow, references: spec.references, strength: spec.strength },
      region,
      variants: out.refs,
      chosen: 0,
      jobIds: out.jobIds,
      mask: { file: maskFile },
    },
  };
  const top = c.store.s.doc.layers[c.store.s.doc.layers.length - 1]?.id ?? null;
  const target = spec.target && findLayer(c.store.s.doc.layers, spec.target) ? spec.target : null;
  c.store.set({ active: target ?? top });
  addLayer(c, layer, `ai-${spec.action}`);
  // The result stands in for the layer it was made from; the original stays, hidden.
  if (target && spec.action !== "harmonize")
    c.store.commit(
      updateLayer(c.store.s.doc, target, (l) => ({ ...l, visible: false })),
      `ai-${spec.action}`,
    );
  return { layerId: id, count: out.canvases.length };
}

/** A new raster layer holding `copy` over `region`, with `cov` as its mask (non-destructive cut-out). */
export function addMaskedLayer(
  c: Ctx,
  copy: HTMLCanvasElement,
  cov: Uint8Array,
  region: Rect,
  name: string,
  label: string,
) {
  const id = newId();
  c.pixels.put(id, copy);
  c.pixels.put(`${id}:mask`, coverageCanvas(cov, region.w, region.h));
  const l = rasterLayer(name, { file: id }, region.w, region.h, {
    x: region.x + region.w / 2,
    y: region.y + region.h / 2,
  });
  addLayer(
    c,
    {
      ...l,
      id,
      mask: {
        ref: { file: `${id}.mask` },
        ...region,
        enabled: true,
        invert: false,
        feather: 0,
        density: 1,
        linked: true,
      },
    },
    label,
  );
  return id;
}

/** Shows variant `i` of a generative layer (re-blended from the raw result), one undo step. */
export async function chooseVariant(c: Ctx, layerId: string, i: number) {
  const l = findLayer(c.store.s.doc.layers, layerId);
  if (!l || l.kind !== "generative") return;
  const ref = l.gen.variants[i];
  if (!ref || i === l.gen.chosen) return;
  const r = l.gen.region;
  let cov = new Uint8Array(r.w * r.h).fill(255);
  if (l.gen.mask) {
    const mb = await loadRef(c.store.s.docId, l.gen.mask);
    const img = ctx2d(resized(mb, r.w, r.h)).getImageData(0, 0, r.w, r.h);
    mb.close();
    cov = cov.map((_, k) => img.data[k * 4] ?? 0);
  }
  const grow = typeof l.gen.params.grow === "number" ? l.gen.params.grow : growFor(r);
  const blend = deriveMasks(cov, r.w, r.h, grow).blend;
  const bmp = await loadRef(c.store.s.docId, ref);
  const src = canvasOf(bmp.width, bmp.height);
  ctx2d(src).drawImage(bmp, 0, 0);
  bmp.close();
  const pixels = blendResult(src, r, blend, l.gen.action === "upscale");
  const before = c.pixels.rgba(l.id);
  c.pixels.put(l.id, resized(pixels, l.w, l.h));
  const after = c.pixels.rgba(l.id);
  const doc = updateLayer(c.store.s.doc, l.id, (x) =>
    x.kind === "generative" ? { ...x, gen: { ...x.gen, chosen: i } } : x,
  );
  if (before && after)
    c.store.commitPixels("variant", [{ key: l.id, x: 0, y: 0, before, after }], doc);
  else c.store.commit(doc, "variant");
}

/** Extract to layer: the selected pixels of the active layer's look (the composite) as a new layer. */
function extract(c: Ctx): RunResult {
  const s = c.store.s;
  const sel = s.sel;
  const b = sel && selBounds(sel);
  if (!sel || !b) throw new Error("selection");
  const crop = renderCrop(c, s.doc, b, false);
  const x = ctx2d(crop);
  const img = x.getImageData(0, 0, b.w, b.h);
  const cov = cropCoverage(sel, b);
  for (let i = 0; i < cov.length; i++)
    img.data[i * 4 + 3] = Math.round(((img.data[i * 4 + 3] ?? 0) * (cov[i] ?? 0)) / 255);
  x.putImageData(img, 0, 0);
  const id = newId();
  c.pixels.put(id, crop);
  const l = rasterLayer("", { file: id }, b.w, b.h, { x: b.x + b.w / 2, y: b.y + b.h / 2 });
  const top = s.doc.layers[s.doc.layers.length - 1]?.id ?? null;
  c.store.set({ active: top });
  addLayer(c, { ...l, id, name: c.name("layer") }, "extract");
  return { layerId: id, count: 1 };
}
