/**
 * The editor's AI actions and the catalog capabilities behind them. Pure: which models can run an
 * action, why an action is unavailable, and the job input for a model (mask adapter, expand shape,
 * size, refine strength). The runner (`run.ts`) renders the pixels and sends the job.
 */
import { buildInput, type Values } from "../../../catalog/input";
import { denoiseValue, optionMp, refinerOf, sizeFor } from "../../../catalog/refiner";
import { modelIntel } from "../../../catalog/intel";
import { DEFAULT_RULE, type SizeRule } from "./region";
import type { CatalogModel, ExpandSpec, MaskSpec, Task } from "../../../catalog/types";
import { isLocal } from "../local/catalog";
import type { Purpose } from "../local/models";

/** The action list by use: what the bar, the guide and the chat show, in this order. */
export const ACTION_GROUPS = {
  create: ["fill", "remove", "expand", "bg_replace"],
  edit: ["instruct", "harmonize", "relight"],
  enhance: ["upscale", "detail", "face"],
  select: ["select_subject", "select_text", "select_parts", "bg_remove", "extract", "split"],
} as const;
export type ActionGroup = keyof typeof ACTION_GROUPS;
export const GROUPS = Object.keys(ACTION_GROUPS) as ActionGroup[];
export const ACTIONS = [
  ...ACTION_GROUPS.create,
  ...ACTION_GROUPS.edit,
  ...ACTION_GROUPS.enhance,
  ...ACTION_GROUPS.select,
] as const;
export type ActionId = (typeof ACTIONS)[number];

/** Curated family tag (`config/model-capabilities.yaml`) of models that follow edit instructions. */
export const INSTRUCT_TAG = "instruct-edit";
/** Curated tag of fill / inpaint endpoints: a description, never a command, even in ranked families. */
export const INPAINT_TAG = "inpaint";

/**
 * How an edit model treats the prompt: `instruct` follows commands (on the Arena image edit board or
 * tagged `instruct-edit`), `inpaint` has a mask field and needs a description of the new content,
 * `img2img` repaints from a description without a mask.
 */
export type EditStyle = "instruct" | "inpaint" | "img2img";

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
  /**
   * The user's description turned into a command for instruction models that stand in (`{p}`);
   * `masked` when the model gets a mask, `crop` when it sees only the crop (Ecru masks afterwards).
   */
  command?: { masked: string; crop: string };
  /** The command without a description, and around a prompt that is a command itself (`{p}`). */
  empty?: { masked: string; crop: string };
  told?: { masked: string; crop: string };
  /** Works on the active layer, placed over others. */
  onLayer?: boolean;
  /** Local models of this purpose run it too (free, on this computer). */
  local?: Purpose;
}

export const ACTION_DEFS: Record<ActionId, ActionDef> = {
  fill: {
    id: "fill",
    selection: "need",
    prompt: "optional",
    tasks: [],
    editFallback: true,
    result: "layer",
    autoPrompt: "Seamless natural continuation of the surrounding image.",
    empty: {
      masked:
        "Fill the masked area so that it continues the surroundings naturally. Keep everything else unchanged.",
      crop: "Fill the centre of the image so that it continues the surroundings naturally. Keep everything else unchanged.",
    },
    told: {
      masked: "In the masked area: {p}. Keep everything else unchanged.",
      crop: "In the centre of the image: {p}. Keep everything else unchanged.",
    },
    command: {
      masked: "Fill the masked area with: {p}. Keep everything else unchanged.",
      crop: "In the centre of the image, show: {p}. Keep everything else unchanged.",
    },
  },
  remove: {
    id: "remove",
    selection: "need",
    prompt: "none",
    tasks: ["erase"],
    editFallback: true,
    result: "layer",
    autoPrompt: "Remove the object in the masked area and continue the background naturally.",
    command: {
      masked: "Remove the object in the masked area and continue the background naturally.",
      crop: "Remove the object in the centre of the image and continue the background naturally. Keep everything else unchanged.",
    },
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
    command: {
      masked: "Replace the background with: {p}. Keep the subject unchanged.",
      crop: "Replace the background with: {p}. Keep the subject unchanged.",
    },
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
    command: {
      masked: "Relight the image: {p}. Keep the content unchanged.",
      crop: "Relight the image: {p}. Keep the content unchanged.",
    },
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
  // "Edit selection" with a selection, "Edit image" without: never the whole canvas over a selection.
  instruct: {
    id: "instruct",
    selection: "use",
    prompt: "required",
    tasks: [],
    editFallback: true,
    result: "layer",
  },
  harmonize: {
    id: "harmonize",
    selection: "none",
    prompt: "none",
    tasks: [],
    editFallback: true,
    result: "layer",
    onLayer: true,
    command: {
      masked:
        "Harmonize the object in the masked area with the rest of the image: match lighting, colours, contrast and shadows. Keep its shape, position and details, and everything else, unchanged.",
      crop: "Harmonize the pasted object in the centre of the image with its surroundings: match lighting, colours, contrast and shadows. Keep its shape, position and details, and everything else, unchanged.",
    },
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

/** How an edit model treats the prompt; null for models without the `edit` task. */
export function editStyle(m: CatalogModel): EditStyle | null {
  if (!m.tasks.includes("edit") || isLocal(m)) return null;
  const intel = modelIntel(m, "edit");
  if (!intel.tags.includes(INPAINT_TAG) && (intel.elo || intel.tags.includes(INSTRUCT_TAG)))
    return "instruct";
  return m.media.mask ? "inpaint" : "img2img";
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
  /** The instruction to send as it is, instead of one made from the prompt. */
  command?: string;
  /** LoRAs for models that take them (`{{lora:id}}` refs, resolved by the core). */
  loras?: { ref: string; scale: number }[];
}

const COMMAND =
  /^(please |bitte )?(add|remove|replace|change|make|turn|put|delete|erase|give|insert|swap|convert|move|recolou?r|brighten|darken|entfern|ersetz|änder|aender|mach|lösch|loesch|füg|fueg|setz|verwandl|tausch|stell|gib)(e|en)?\b/i;

/** The prompt tells the model what to do ("remove the plants") instead of what to show. */
export const isCommand = (prompt: string) => COMMAND.test(prompt.trim());

/**
 * The prompt an edit model standing in for `a` gets: instruction models a command built from the
 * user's description (or the action's own command), others the description (or the auto prompt).
 */
export function standInPrompt(a: ActionId, m: CatalogModel, prompt: string): string {
  const def = ACTION_DEFS[a];
  const p = prompt.trim();
  if (editStyle(m) !== "instruct" || !def.command) return p || (def.autoPrompt ?? "");
  const how = maskMode(m) === "composite" ? "crop" : "masked";
  if (def.prompt === "none") return def.command[how];
  if (!p) return def.empty?.[how] ?? "";
  // A function: "$&" in a prompt is no pattern.
  return ((isCommand(p) && def.told) || def.command)[how].replace("{p}", () =>
    p.replace(/\.$/, ""),
  );
}

/** The job input for one model and action. */
export function jobInput(p: JobParts): Record<string, unknown> {
  const { model: m } = p;
  const def = ACTION_DEFS[p.action];
  const own = def.tasks.some((t) => m.tasks.includes(t));
  const prompt = p.command ?? (own ? p.prompt.trim() : standInPrompt(p.action, m, p.prompt));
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
