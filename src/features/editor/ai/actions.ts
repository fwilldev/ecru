/**
 * The editor's AI actions and the catalog capabilities behind them. Pure: which models can run an
 * action, why an action is unavailable, and the job input for a model (mask adapter, expand shape,
 * size, refine strength). The runner (`run.ts`) renders the pixels and sends the job.
 */
import { buildInput, type Values } from "../../../catalog/input";
import { denoiseValue, optionMp, refinerOf, sizeFor } from "../../../catalog/refiner";
import { DEFAULT_RULE, type SizeRule } from "./region";
import type { CatalogModel, ExpandSpec, MaskSpec, Task } from "../../../catalog/types";
import { isLocal } from "../local/catalog";
import type { Purpose } from "../local/models";

export const ACTIONS = [
  "fill",
  "remove",
  "expand",
  "bg_replace",
  "bg_remove",
  "relight",
  "detail",
  "face",
  "upscale",
  "instruct",
  "select_text",
  "select_subject",
  "select_parts",
  "extract",
  "split",
] as const;
export type ActionId = (typeof ACTIONS)[number];

export interface ActionDef {
  id: ActionId;
  /** `need`: only with a selection; `use`: restricted to it when there is one; `none`: ignores it. */
  selection: "need" | "use" | "none";
  prompt: "required" | "optional" | "none";
  /** Catalog tasks whose models run it; `edit` models may stand in (`editFallback`). */
  tasks: Task[];
  /** Instruction / inpaint edit models also run it (mask applied by Ecru when they take none). */
  editFallback: boolean;
  /** What the result becomes. */
  result: "layer" | "selection" | "layers" | "masked_copy" | "local";
  /** Prompt sent to edit models that stand in, when the user gives none. */
  autoPrompt?: string;
  /** Local models of this purpose run it too (free, on this computer). */
  local?: Purpose;
}

export const ACTION_DEFS: Record<ActionId, ActionDef> = {
  fill: {
    id: "fill",
    selection: "need",
    prompt: "required",
    tasks: [],
    editFallback: true,
    result: "layer",
  },
  remove: {
    id: "remove",
    selection: "need",
    prompt: "none",
    tasks: ["erase"],
    editFallback: true,
    result: "layer",
    autoPrompt: "Remove the object in the marked area and continue the background naturally.",
    local: "erase",
  },
  expand: {
    id: "expand",
    selection: "none",
    prompt: "optional",
    tasks: ["outpaint"],
    editFallback: true,
    result: "layer",
    autoPrompt: "Extend the image naturally into the empty border.",
  },
  bg_replace: {
    id: "bg_replace",
    selection: "use",
    prompt: "required",
    tasks: ["bg_replace"],
    editFallback: true,
    result: "layer",
  },
  bg_remove: {
    id: "bg_remove",
    selection: "none",
    prompt: "none",
    tasks: ["bg_remove"],
    editFallback: false,
    result: "masked_copy",
    local: "subject",
  },
  relight: {
    id: "relight",
    selection: "use",
    prompt: "required",
    tasks: ["relight"],
    editFallback: true,
    result: "layer",
  },
  detail: {
    id: "detail",
    selection: "use",
    prompt: "optional",
    tasks: [],
    editFallback: false,
    result: "layer",
  },
  face: {
    id: "face",
    selection: "use",
    prompt: "none",
    tasks: ["face_restore"],
    editFallback: false,
    result: "layer",
  },
  upscale: {
    id: "upscale",
    selection: "use",
    prompt: "none",
    tasks: ["upscale"],
    editFallback: false,
    result: "layer",
  },
  instruct: {
    id: "instruct",
    selection: "none",
    prompt: "required",
    tasks: [],
    editFallback: true,
    result: "layer",
  },
  select_text: {
    id: "select_text",
    selection: "none",
    prompt: "required",
    tasks: ["segment"],
    editFallback: false,
    result: "selection",
  },
  select_subject: {
    id: "select_subject",
    selection: "none",
    prompt: "none",
    tasks: ["bg_remove"],
    editFallback: false,
    result: "selection",
    local: "subject",
  },
  select_parts: {
    id: "select_parts",
    selection: "none",
    prompt: "none",
    tasks: [],
    editFallback: false,
    result: "selection",
    local: "parts",
  },
  extract: {
    id: "extract",
    selection: "need",
    prompt: "none",
    tasks: [],
    editFallback: false,
    result: "local",
  },
  split: {
    id: "split",
    selection: "none",
    prompt: "optional",
    tasks: ["layer_decompose"],
    editFallback: false,
    result: "layers",
  },
};

/** Image refiners for "Improve detail": a strength field on an image input (`catalog/refiner.ts`). */
const refines = (m: CatalogModel) => !m.tasks.includes("upscale") && !!refinerOf(m);

/**
 * Models that can run `a`, models with a mask field first among the edit stand-ins. Local models of
 * the action's purpose lead when installed (free, offline) and close the list when not.
 */
export function modelsFor(a: ActionId, catalog: CatalogModel[]): CatalogModel[] {
  const def = ACTION_DEFS[a];
  const local = catalog.filter(isLocal).filter((m) => m.purpose === def.local);
  const ready = local.filter((m) => m.installed);
  const later = local.filter((m) => !m.installed);
  const images = catalog.filter((m) => m.modality === "image" && !isLocal(m));
  if (a === "detail") return images.filter(refines);
  const own = images.filter((m) => def.tasks.some((t) => m.tasks.includes(t)));
  if (!def.editFallback) return [...ready, ...own, ...later];
  // Instruction edits have no selection: inpaint-only models (a required mask) cannot run them.
  const edit = images.filter(
    (m) =>
      m.tasks.includes("edit") &&
      !own.includes(m) &&
      !!m.media.images?.length &&
      !(def.selection === "none" && a !== "expand" && m.media.mask?.required),
  );
  // Without a mask field an edit model cannot keep the unmasked area itself; Ecru composites it.
  const masked = edit.filter((m) => m.media.mask);
  return [...ready, ...own, ...masked, ...edit.filter((m) => !m.media.mask), ...later];
}

export type Unavailable =
  { reason: "local" } | { reason: "selection" } | { reason: "noModel"; tasks: string[] };

/** Why `a` cannot run now, or null. `extract` is local and only needs a selection. */
export function unavailable(
  a: ActionId,
  catalog: CatalogModel[],
  hasSelection: boolean,
): Unavailable | null {
  const def = ACTION_DEFS[a];
  if (def.selection === "need" && !hasSelection) return { reason: "selection" };
  if (def.result === "local") return null;
  if (modelsFor(a, catalog).length) return null;
  const tasks: string[] = [...def.tasks];
  if (def.editFallback) tasks.push("edit");
  if (a === "detail") tasks.push("hires");
  return { reason: "noModel", tasks };
}

/** How a model gets the region: with its own mask field, or as a crop that Ecru masks afterwards. */
export function maskMode(m: CatalogModel): "field" | "in_image" | "composite" {
  const spec = m.media.mask;
  if (!spec) return "composite";
  return spec.format === "alpha_in_image" ? "in_image" : "field";
}

export const maskSpec = (m: CatalogModel): Omit<MaskSpec, "field"> => ({
  polarity: m.media.mask?.polarity ?? "white_edits",
  format: m.media.mask?.format ?? "bw",
});

export interface Sides {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Nearest option to a ratio `w/h` among `"16:9"`-style options (others ignored). */
export function nearestRatio(options: string[], ratio: number): string | undefined {
  const parse = (o: string) => {
    const r = /^(\d+(?:\.\d+)?)[:/x](\d+(?:\.\d+)?)$/.exec(o);
    return r ? Math.log(Number(r[1]) / Number(r[2])) : NaN;
  };
  const want = Math.log(ratio);
  return options
    .filter((o) => Number.isFinite(parse(o)))
    .sort((a, b) => Math.abs(parse(a) - want) - Math.abs(parse(b) - want))[0];
}

/**
 * Fields of an `outpaint` endpoint for growing an image of `w`×`h` (as sent) by `sides` (in the
 * same scale), by the endpoint's `ExpandSpec` shape.
 */
export function expandFields(spec: ExpandSpec, w: number, h: number, sides: Sides): Values {
  const W = w + sides.left + sides.right;
  const H = h + sides.top + sides.bottom;
  switch (spec.shape) {
    case "pixels_per_side":
      return {
        [spec.left]: Math.round(sides.left),
        [spec.right]: Math.round(sides.right),
        [spec.top]: Math.round(sides.top),
        [spec.bottom]: Math.round(sides.bottom),
      };
    case "ratio_per_side": {
      const r = (v: number, of: number) => Math.round((v / of) * 100) / 100;
      return {
        [spec.left]: r(sides.left, w),
        [spec.right]: r(sides.right, w),
        [spec.top]: r(sides.top, h),
        [spec.bottom]: r(sides.bottom, h),
      };
    }
    case "canvas_and_position":
      return {
        [spec.size]: JSON.stringify([Math.round(W), Math.round(H)]),
        [spec.position]: JSON.stringify([Math.round(sides.left), Math.round(sides.top)]),
      };
    case "aspect_ratio": {
      const v = spec.options
        ? nearestRatio(spec.options, W / H)
        : `${Math.round(W)}:${Math.round(H)}`;
      return v ? { [spec.field]: v } : {};
    }
    case "target_size": {
      const v = spec.options
        ? spec.options
            .map((o) => [o, /^(\d+)\s*x\s*(\d+)$/i.exec(o)] as const)
            .filter(([, m]) => m)
            .sort(
              ([, a], [, b]) =>
                Math.abs(Math.log(Number(a?.[1]) / Number(a?.[2]) / (W / H))) -
                Math.abs(Math.log(Number(b?.[1]) / Number(b?.[2]) / (W / H))),
            )[0]?.[0]
        : `${Math.round(W)}x${Math.round(H)}`;
      return v ? { [spec.field]: v } : {};
    }
  }
}

/**
 * The size rule of a model from its catalog entry: the largest resolution option bounds area and
 * side; width / height inputs give their own limits; ComfyUI templates take multiples of 8.
 */
export function sizeRule(m: CatalogModel): SizeRule {
  const r: SizeRule = { ...DEFAULT_RULE };
  if (isLocal(m)) return r;
  if (m.workflow) r.multiple = 8;
  const res = m.controls.find((c) => c.kind === "resolution");
  const opts = (res?.options ?? []).flatMap((o) => optionMp(o) ?? []);
  if (opts.length) {
    r.maxMp = Math.max(...opts.map((o) => o.mp));
    r.maxSide = Math.max(...opts.map((o) => o.side));
  }
  for (const k of ["width", "height", "image_width", "image_height"]) {
    const spec = m.extra[k];
    if (spec?.maximum) r.maxSide = Math.min(r.maxSide, spec.maximum);
    if (spec?.minimum) r.minSide = Math.min(r.maxSide, Math.max(r.minSide, spec.minimum));
  }
  r.minSide = Math.min(r.minSide, r.maxSide);
  return r;
}

export interface JobParts {
  action: ActionId;
  model: CatalogModel;
  prompt: string;
  /** Asset ids (or data refs in the preview) of the crop and its mask. */
  image: string;
  mask?: string;
  /** Extra reference images for models with more image slots. */
  references?: string[];
  /** Size of the image as sent. */
  size: [number, number];
  /** Expand: pixels added per side at the sent scale (outpaint endpoints get the unexpanded image). */
  sides?: Sides;
  /** Improve detail: 0…1. */
  strength?: number;
  values?: Values;
  /** LoRAs for models that take them (`{{lora:id}}` refs, resolved by the core). */
  loras?: { ref: string; scale: number }[];
}

/** The job input for one model and action. */
export function jobInput(p: JobParts): Record<string, unknown> {
  const { model: m } = p;
  const def = ACTION_DEFS[p.action];
  const own = def.tasks.some((t) => m.tasks.includes(t));
  const prompt = p.prompt.trim() || (own ? "" : (def.autoPrompt ?? ""));
  const values: Values = { ...p.values };
  const refiner = p.action === "detail" ? refinerOf(m) : null;
  if (refiner) values[refiner.field] = denoiseValue(refiner, p.strength ?? 0.3);
  if (p.action === "expand" && m.expand && p.sides)
    Object.assign(values, expandFields(m.expand, p.size[0], p.size[1], p.sides));
  const slots = m.media.images ?? [];
  const images = [
    { assetId: p.image, role: "reference" as const, field: slots[0]?.field },
    ...(p.references ?? []).map((id) => ({ assetId: id, role: "reference" as const })),
  ];
  const input = buildInput(m, {
    prompt,
    values,
    snippets: [],
    images,
    videos: [],
    ...(p.mask && maskMode(m) === "field" ? { mask: p.mask } : {}),
    loras: m.lora ? (p.loras ?? []) : [],
  });
  const outpaint = p.action === "expand" && !!m.expand;
  // An output size near the crop: the size option reaching it, or the model's own choice.
  const fit = sizeFor(m, p.size[0], p.size[1]);
  if (fit && !outpaint) input[fit[0]] = fit[1];
  const drop = new Set<string>();
  for (const c of m.controls)
    if (c.kind === "aspect_ratio" && c.field && !p.values?.[c.field]) {
      // An outpaint endpoint's own ratio field would override the expand fields (Bria expand).
      if (outpaint && m.expand?.shape !== "aspect_ratio") drop.add(c.field);
      else if (!outpaint) {
        const near = c.options.includes("auto")
          ? "auto"
          : nearestRatio(c.options, p.size[0] / p.size[1]);
        if (near) input[c.field] = near;
      }
    }
  // Canvas-and-position values are JSON arrays.
  if (p.action === "expand" && m.expand?.shape === "canvas_and_position")
    for (const k of [m.expand.size, m.expand.position])
      if (typeof input[k] === "string") input[k] = JSON.parse(input[k]);
  return drop.size
    ? Object.fromEntries(Object.entries(input).filter(([k]) => !drop.has(k)))
    : input;
}
