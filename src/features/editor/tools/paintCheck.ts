/**
 * Dev check (smoke test only): brush strokes painted on tiles against the plain algorithm on
 * document-sized canvases, and rectangle updates of a texture's mip chain and of a feathered mask
 * against a full upload. Returns per case the largest difference and the mean signed one, in 0…255
 * steps. CoreGraphics dithers gradients depending on the clip, so dabs that cross a tile border
 * differ by noise: a few steps at most, with a mean of zero.
 */
import type { Affine } from "../geometry";
import type { BrushOpts } from "../store";
import { ctx2d, Pixels, maskId } from "../pixels";
import { Compositor } from "../compositor/compositor";
import { rasterLayer, type EditorDocument } from "../document";
import { ellipseSel, featherSel, type Sel } from "../selection/selection";
import { dabsAlong, selectionCanvas, smooth, Stroke, type Pt } from "./paint";
import { canvasOf, canvasSurface } from "./tiles";

const [W, H] = [1300, 1100];
const SAME: Affine = { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 };

function picture(alpha: boolean) {
  const c = canvasOf(W, H);
  const img = new ImageData(W, H);
  let seed = 7;
  for (let i = 0; i < img.data.length; i++) {
    seed = (seed * 16807) % 2147483647;
    img.data[i] = i % 4 === 3 && !alpha ? 255 : seed & 255;
  }
  ctx2d(c).putImageData(img, 0, 0);
  return c;
}

const path = (n: number): Pt[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 3;
    return [650 + Math.cos(a) * 480.3, 550 + Math.sin(a) * 420.7 * (1 - i / n)];
  });

/** The stroke as it was defined before tiles: whole canvases, one gradient per dab. */
function plain(
  target: HTMLCanvasElement,
  o: BrushOpts,
  erase: boolean,
  rgb: string,
  sel: Sel | null,
  m: Affine,
  scale: number,
  pts: Pt[],
) {
  const stroke = canvasOf(W, H);
  const g = ctx2d(stroke);
  const r = Math.max(0.5, (o.size / 2) * scale);
  const dab = ([x, y]: Pt) => {
    const f = g.createRadialGradient(x, y, 0, x, y, r);
    f.addColorStop(0, `rgba(${rgb},${o.flow / 100})`);
    f.addColorStop(Math.min(0.99, o.hardness / 100), `rgba(${rgb},${o.flow / 100})`);
    f.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = f;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  };
  let pos = pts[0] as Pt;
  let last = pos;
  let carry = 0;
  dab(pos);
  for (const p of pts.slice(1)) {
    pos = smooth(pos, p, (o.smoothing / 100) * o.size * scale * 0.75);
    const step = dabsAlong(last, pos, Math.max(0.5, o.size * scale * 0.12), carry);
    carry = step.carry;
    step.dabs.forEach(dab);
    if (step.dabs.length) last = pos;
  }
  if (sel) {
    g.globalCompositeOperation = "destination-in";
    g.drawImage(selectionCanvas(sel, m, W, H), 0, 0);
  }
  const t = ctx2d(target);
  t.save();
  t.globalCompositeOperation = erase ? "destination-out" : "source-over";
  t.globalAlpha = o.opacity / 100;
  t.drawImage(stroke, 0, 0);
  t.restore();
}

export interface Diff {
  max: number;
  mean: number;
}

/** Premultiplied channel differences (what is seen, whatever a transparent pixel stores). */
function diff(a: Uint8ClampedArray, b: Uint8ClampedArray): Diff {
  let max = 0;
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) {
    const [x, y] = [a[i + 3] as number, b[i + 3] as number];
    max = Math.max(max, Math.abs(x - y));
    for (let k = i; k < i + 3; k++) {
      const d = ((a[k] as number) * x - (b[k] as number) * y) / 255;
      max = Math.max(max, Math.abs(d));
      sum += d;
    }
  }
  return { max, mean: sum / (a.length * 0.75) };
}
const all = (c: HTMLCanvasElement) => ctx2d(c).getImageData(0, 0, c.width, c.height).data;

export function checkPaint(): Record<string, Diff> {
  const out: Record<string, Diff> = {};
  const base: BrushOpts = {
    size: 90,
    hardness: 80,
    opacity: 100,
    flow: 100,
    smoothing: 20,
    pressure: false,
  };
  const sel = featherSel(ellipseSel(W, H, { x: 200, y: 150, w: 800, h: 700 }), 12);
  const turned: Affine = { a: 1.4, b: 0.3, c: -120, d: -0.3, e: 1.4, f: 90 };
  const cases: Record<
    string,
    { o?: Partial<BrushOpts>; erase?: boolean; grey?: boolean; sel?: Sel; m?: Affine; k?: number }
  > = {
    soft: { o: { hardness: 0 } },
    hard: { o: { hardness: 100 } },
    flow: { o: { flow: 30 } },
    opacity: { o: { opacity: 45, flow: 60 } },
    selection: { sel },
    "selection on a turned layer": { sel, m: turned, k: 1.43 },
    mask: { grey: true, o: { opacity: 70 } },
    erase: { erase: true, o: { opacity: 60, hardness: 20 } },
    large: { o: { size: 700, hardness: 10 } },
  };
  for (const [name, x] of Object.entries(cases)) {
    const o = { ...base, ...x.o };
    const m = x.m ?? SAME;
    const rgb = x.grey ? [96, 96, 96] : [200, 40, 90];
    const want = picture(!x.grey);
    plain(want, o, !!x.erase, rgb.join(), x.sel ?? null, m, x.k ?? 1, path(60));
    const got = picture(!x.grey);
    const old = all(got);
    const hex = `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
    const how = x.erase ? "erase" : "paint";
    const s = new Stroke(canvasSurface(got), o, how, hex, x.sel ?? null, m, x.k ?? 1);
    path(60).forEach((p, i) => {
      s.to(p);
      if (i % 4 === 0) s.flush();
    });
    s.flush();
    out[name] = diff(all(got), all(want));
    for (const p of s.finish("x")) ctx2d(got).putImageData(p.before, p.x, p.y);
    out[`${name}, undone`] = diff(all(got), old);
  }

  const comp = new Compositor(document.createElement("canvas"));
  try {
    const layer = { ...rasterLayer("l", { file: "l" }, W, H), id: "l" };
    const mask = { ref: { file: "m" }, x: 0, y: 0, w: W, h: H };
    const flags = { enabled: true, linked: true, invert: false, density: 1, feather: 20 };
    const doc = (masked: boolean): EditorDocument => ({
      v: 2,
      width: W,
      height: H,
      seed: 1,
      layers: [masked ? { ...layer, mask: { ...mask, ...flags } } : layer],
    });
    const view = (d: EditorDocument) => all(comp.thumbnail(d, 170));
    const px = new Pixels(comp, "check");
    const c = picture(false);
    px.put("l", c);
    const r = { x: 301, y: 207, w: 333, h: 451 };
    const g = ctx2d(c);
    g.fillStyle = "rgb(255,255,255)";
    g.fillRect(r.x, r.y, r.w, r.h);
    px.touched("l", [r]);
    const part = view(doc(false));
    px.upload("l");
    out["texture update, zoomed out"] = diff(part, view(doc(false)));
    const mc = canvasOf(W, H);
    const mg = ctx2d(mc);
    mg.fillStyle = "rgb(0,0,0)";
    mg.fillRect(0, 0, W, H);
    px.put(maskId("l"), mc, 20);
    mg.fillStyle = "rgb(255,255,255)";
    mg.fillRect(r.x, r.y, r.w, r.h);
    px.touched(maskId("l"), [r]);
    px.settle(maskId("l"), [r], 20);
    const soft = view(doc(true));
    px.upload(maskId("l"), 20);
    out["feathered mask update"] = diff(soft, view(doc(true)));
  } finally {
    comp.dispose();
  }
  return out;
}
