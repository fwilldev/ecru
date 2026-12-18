/**
 * Older edits open as documents: a recipe v1 (classic Adjust) and a chat local-edit op list. Both
 * keep their own save paths; these loaders only build the equivalent layer stack.
 */
import { outToSrc, outputSize, type Affine } from "./geometry";
import { isDefaultAdjust, type Recipe } from "./recipe";
import {
  adjustmentLayer,
  identity,
  DOC_VERSION,
  rasterLayer,
  shapeLayer,
  textLayer,
  type EditorDocument,
  type Layer,
  type Transform,
} from "./document";
import { invert, layerMatrix } from "./compositor/transform";
import { layout, type LocalOp } from "./localEdit";
import { BLACK } from "./colors";

/** Splits a source-pixel → canvas-pixel affine map into a layer transform (no shear assumed). */
export function decompose(m: Affine, w: number, h: number): Transform {
  const det = m.a * m.e - m.b * m.d;
  const flip = det < 0;
  // With flipH the first column is negated: undo it before reading rotation and scale.
  const a = flip ? -m.a : m.a;
  const d = flip ? -m.d : m.d;
  const rotation = (Math.atan2(d, a) * 180) / Math.PI;
  const t: Transform = {
    ...identity(w, h),
    scaleX: Math.hypot(a, d),
    scaleY: Math.hypot(m.b, m.e),
    rotation: Math.abs(rotation) < 1e-9 ? 0 : rotation,
    flipH: flip,
  };
  t.x = m.a * (w / 2) + m.b * (h / 2) + m.c;
  t.y = m.d * (w / 2) + m.e * (h / 2) + m.f;
  return t;
}

/** Source pixel → output pixel of a recipe's geometry. */
function geometryMap(recipe: Recipe, srcW: number, srcH: number): Affine {
  const m = outToSrc(srcW, srcH, recipe.geometry);
  // outToSrc ends in texture units; scale to source pixels before inverting.
  return invert({
    a: m.a * srcW,
    b: m.b * srcW,
    c: m.c * srcW,
    d: m.d * srcH,
    e: m.e * srcH,
    f: m.f * srcH,
  });
}

export function fromRecipe(
  recipe: Recipe,
  source: string,
  srcW: number,
  srcH: number,
): EditorDocument {
  const [W, H] = outputSize(srcW, srcH, recipe.geometry);
  const layers: Layer[] = [
    {
      ...rasterLayer("Background", { asset: source }, srcW, srcH),
      id: "background",
      transform: decompose(geometryMap(recipe, srcW, srcH), srcW, srcH),
    },
  ];
  if (!isDefaultAdjust(recipe.adjust))
    layers.push(adjustmentLayer("Adjustments", { type: "basic", adjust: recipe.adjust }, W, H));
  return { v: DOC_VERSION, width: W, height: H, layers, seed: recipe.seed, source };
}

/**
 * The layer stack of a chat design: the source (geometry, resize, canvas), its adjustments, then
 * shapes, logos and text in op order. A blurred `contain` background becomes a blurred copy of the
 * source under a dark veil, which looks close to (not exactly like) the downscaled blur local edits draw.
 */
export function fromLocalOps(
  ops: LocalOp[],
  source: string,
  srcW: number,
  srcH: number,
  logos: Record<string, { w: number; h: number }>,
  measure: (font: string, s: string) => number,
): EditorDocument {
  const plan = layout(ops, srcW, srcH, logos, measure);
  const { width: W, height: H } = plan;
  const [gw, gh] = outputSize(srcW, srcH, plan.recipe.geometry);
  const g = geometryMap(plan.recipe, srcW, srcH);
  const f = plan.frame ?? { x: 0, y: 0, w: W, h: H, background: "" };
  const place = (box: { x: number; y: number; w: number; h: number }): Affine => {
    const sx = box.w / gw;
    const sy = box.h / gh;
    return {
      a: g.a * sx,
      b: g.b * sx,
      c: g.c * sx + box.x,
      d: g.d * sy,
      e: g.e * sy,
      f: g.f * sy + box.y,
    };
  };
  const layers: Layer[] = [];
  const blurred = plan.frame?.background === "blur";
  if (plan.frame && !blurred) {
    layers.push(
      shapeLayer(
        "Background colour",
        { op: "shape", w_pct: 100, h_pct: 100, x_pct: 0, y_pct: 0, fill: plan.frame.background },
        W,
        H,
      ),
    );
  }
  if (blurred) {
    const k = Math.max(W / gw, H / gh);
    const cover = { x: (W - gw * k) / 2, y: (H - gh * k) / 2, w: gw * k, h: gh * k };
    layers.push({
      ...rasterLayer("Blurred background", { asset: source }, srcW, srcH),
      transform: decompose(place(cover), srcW, srcH),
      filters: [{ enabled: true, type: "blur", radius: Math.max(W, H) / 24 }],
    });
    layers.push({
      ...shapeLayer(
        "Veil",
        { op: "shape", w_pct: 100, h_pct: 100, x_pct: 0, y_pct: 0, fill: BLACK },
        W,
        H,
      ),
      opacity: 0.18,
    });
  }
  layers.push({
    ...rasterLayer("Image", { asset: source }, srcW, srcH),
    id: "background",
    transform: decompose(place(f), srcW, srcH),
  });
  if (!isDefaultAdjust(plan.recipe.adjust))
    layers.push({
      ...adjustmentLayer("Adjustments", { type: "basic", adjust: plan.recipe.adjust }, W, H),
      clip: !blurred,
    });
  const named = (op: LocalOp, i: number) => op.id ?? `${op.op} ${i + 1}`;
  ops.forEach((o, i) => {
    if (o.op === "text") layers.push(textLayer(o.text.slice(0, 40) || named(o, i), o, W, H));
    else if (o.op === "shape") layers.push(shapeLayer(named(o, i), o, W, H));
    else if (o.op === "overlay_image") {
      const d = plan.draws.find(
        (x) => x.kind === "image" && x.asset === o.asset && (!o.id || x.id === o.id),
      );
      const logo = logos[o.asset];
      if (!d || d.kind !== "image" || !logo) return;
      const bw = Math.max(1, Math.round(d.w));
      const bh = Math.max(1, Math.round(d.h));
      const look: NonNullable<Extract<Layer, { kind: "raster" }>["look"]> = {};
      if (d.img) look.img = { x: d.img.x - d.x, y: d.img.y - d.y, w: d.img.w, h: d.img.h };
      if (d.r) look.radius = d.r;
      if (d.circle) look.circle = true;
      if (d.border) look.border = d.border;
      if (d.shadow) look.shadow = true;
      const hasLook = Object.keys(look).length > 0;
      layers.push({
        ...rasterLayer(
          named(o, i),
          { asset: o.asset },
          hasLook ? bw : logo.w,
          hasLook ? bh : logo.h,
        ),
        opacity: d.opacity,
        ...(hasLook ? { look } : {}),
        transform: {
          ...identity(bw, bh),
          x: d.x + d.w / 2,
          y: d.y + d.h / 2,
          scaleX: hasLook ? 1 : d.w / logo.w,
          scaleY: hasLook ? 1 : d.h / logo.h,
          rotation: d.rotation ?? 0,
        },
      });
    }
  });
  return { v: DOC_VERSION, width: W, height: H, layers, seed: plan.recipe.seed, source };
}

/** For tests: canvas position of a source pixel in a layer. */
export const placeOf = (l: Extract<Layer, { kind: "raster" }>, u: number, v: number) => {
  const m = layerMatrix(l.transform, l.w, l.h);
  return [m.a * u + m.b * v + m.c, m.d * u + m.e * v + m.f] as const;
};
