/** Unified catalog model (handover sections B and E). The UI builds controls from it and derives the job `input`. */
import type { Workflow } from "./workflow";

export type Task =
  | "t2i"
  | "edit"
  | "t2v"
  | "i2v"
  | "r2v"
  | "v2v"
  | "extend"
  | "lipsync"
  | "upscale"
  | "bg_remove"
  /** Upscale plus a low-denoise refine pass (ComfyUI hires templates); see `src/features/hires`. */
  | "hires"
  // Editor Pro capabilities (docs/editor-pro/README.md). Inpaint stays `edit` + `media.mask`; prompt
  // edits of a video stay `v2v`.
  /** Remove the masked area without a prompt. */
  | "erase"
  /** Grow the canvas and fill the new area; `expand` names how the endpoint takes the new size. */
  | "outpaint"
  /** Promptable segmentation (text, points, boxes) returning masks. */
  | "segment"
  | "relight"
  | "bg_replace"
  | "face_restore"
  /** Frame interpolation (higher frame rate). */
  | "interpolate"
  /** Split an image into layers. */
  | "layer_decompose"
  /** Video erase with a mask video (`media.mask_video`). */
  | "v_erase"
  | "v_segment"
  | "v_bg_remove";

export type Modality = "image" | "video" | "audio";

/** Orientation only, never a gate. Rated per provider and model, not per family. */
export type ContentLevel = "filtered" | "permissive" | "explicit";

export type ImageRole = "first" | "last" | "reference" | "style";

/** One input field that takes media. Models often have several (start frame, end frame, references). */
export interface MediaSlot {
  field: string;
  max: number;
  /** Role per position (images only); missing positions are references. */
  roles?: ImageRole[];
  /** The field is an array even when `max` is 1. */
  list?: boolean;
  required?: boolean;
  /** Shape of one item when the provider wraps the URL, with `{{url}}` and `{{role}}` placeholders. */
  item?: unknown;
  /** How the model wants item N addressed in the prompt, e.g. `@Image{index}` (`x-ui.reference_tokens`). */
  token?: string;
  /** Provider value for `{{role}}`, e.g. `{ first: "first_frame" }`. */
  roleValues?: Partial<Record<ImageRole, string>>;
}

export interface MediaSlots {
  images?: MediaSlot[];
  videos?: MediaSlot[];
  audio?: MediaSlot[];
  /** The mask painted in the Composer or selected in the editor over the image. */
  mask?: MaskSpec;
  /** A mask video for video erase / inpaint, rendered by the core from per-frame masks. */
  mask_video?: MaskSpec;
}

/**
 * How an endpoint takes its mask. `polarity` names which carrier value marks the area to change:
 * `white_edits` = high values (255) edit, `black_edits` = low values (0) edit. The carrier is the
 * grey value for `bw`, the alpha of a separate mask image for `alpha`, and the alpha of the input
 * image itself for `alpha_in_image` (no separate field is sent then). Missing = `white_edits`, `bw`.
 * Adapters: `src/features/editor/ai/mask.ts`.
 */
export interface MaskSpec {
  field: string;
  required?: boolean;
  polarity?: "white_edits" | "black_edits";
  format?: "bw" | "alpha" | "alpha_in_image";
}

/** The five ways outpaint endpoints take the new canvas (research file, section "Outpaint"). */
export type ExpandSpec =
  /** Pixels added per side, e.g. fal flux-2-pro/outpaint `expand_left`…`expand_bottom`. */
  | { shape: "pixels_per_side"; left: string; right: string; top: string; bottom: string }
  /** New canvas size plus where the original sits, e.g. Bria expand `canvas_size` + `original_image_location`. */
  | { shape: "canvas_and_position"; size: string; position: string }
  /** Target aspect ratio only, e.g. DeepInfra Bria/expand, Luma reframe. */
  | { shape: "aspect_ratio"; field: string; options?: string[] }
  /** Multiples of the original size per side, e.g. Kling outpainting. */
  | { shape: "ratio_per_side"; left: string; right: string; top: string; bottom: string }
  /** Target resolution, e.g. Ideogram reframe. */
  | { shape: "target_size"; field: string; options?: string[] };

/** Common controls mapped onto the model's own field names. */
export type Control =
  | { kind: "aspect_ratio"; field: string; options: string[]; default?: string }
  | { kind: "resolution"; field: string; options: string[]; default?: string }
  | { kind: "duration"; field: string; min: number; max: number; step?: number; options?: number[] }
  | { kind: "audio"; field: string; default?: boolean }
  | { kind: "seed"; field: string }
  | { kind: "negative"; field: string }
  // Without `field` the camera preset goes into the prompt as text.
  | { kind: "camera"; field?: string; presets?: string[] };

export type ControlKind = Control["kind"];

/** Any schema field the heuristics could not map; rendered under "Advanced". */
export interface InputSpec {
  /** `json`: arrays and objects, edited as JSON text. */
  type: "string" | "number" | "integer" | "boolean" | "json";
  title?: string;
  description?: string;
  default?: string | number | boolean;
  enum?: string[];
  minimum?: number;
  maximum?: number;
}

export interface LoraSupport {
  field: string;
  max: number;
  itemShape: "url_scale" | "id_scale" | "custom";
  /** For "custom": e.g. { path: "{{url}}", scale: "{{scale}}" }. */
  template?: Record<string, string>;
  /** What the provider takes: links, local files uploaded through the router, its own LoRA ids,
   * file names on its own server (ComfyUI `models/loras`). */
  source: ("url" | "provider_upload" | "provider_id" | "server_file")[];
  /** Base models whose LoRAs fit, e.g. ["flux.1"]; empty = unknown, every LoRA is offered with a hint. */
  baseFamilies: string[];
  /** Strength range from the schema (`scale`/`weight`/`strength` of one item). */
  scale?: { min: number; max: number; default: number };
}

export type PriceUnit = "image" | "second" | "request";

export interface PriceHint {
  unit: PriceUnit;
  usd: number;
  offerId?: string;
}

/** Price table from the provider's catalog; `estimateCost` picks the tier matching the input. */
export interface Pricing {
  tiers: { variant: Record<string, string>; unit: PriceUnit; usd: number }[];
  /** Input fields that select the tier. */
  variantFields: string[];
  /** Input field the unit price is multiplied by (e.g. `duration_seconds`). */
  quantityField?: string;
  /** Schema defaults of the variant and quantity fields, for inputs that omit them. */
  defaults: Record<string, string | number | boolean>;
  /** A price-affecting field is not covered by the table: estimates are lower bounds; quote for the exact price. */
  floor: boolean;
  /** Reference images change the per-image price: `base` replaces the tier price once one is given, `each` is added per reference beyond `included`. */
  references?: ReferencePrice & { fields: string[] };
}

export interface ReferencePrice {
  base?: number;
  each?: number;
  included?: number;
}

export interface CatalogModel {
  /** Router provider key, e.g. "spicyapi". */
  provider: string;
  /** Exactly the id the router receives as `model`. */
  model: string;
  name: string;
  /** Name the cross-provider merge uses instead of `name` (override `canonical`); see `merge.ts`. */
  canonical?: string;
  /** Picker group heading, e.g. "kling". */
  family?: string;
  modality: Modality;
  tasks: Task[];
  controls: Control[];
  extra: Record<string, InputSpec>;
  media: MediaSlots;
  lora?: LoraSupport;
  content: ContentLevel;
  priceHint?: PriceHint;
  pricing?: Pricing;
  /** Input field of the prompt; `null` when the model takes none (e.g. upscalers). Missing = `prompt`. */
  promptField?: string | null;
  /** The prompt goes into the array `field` as this item (`{{text}}`), e.g. MiniMax H3's `content`. */
  promptItem?: { field: string; item: unknown };
  /** Schema `const` fields: always sent with this value, never shown (e.g. Luma's `type: video`). */
  fixed?: Record<string, unknown>;
  /** Boolean schema switch of the provider's safety filter; turned off, a request counts as permissive. */
  safetyField?: string;
  description?: string;
  /** Required input fields from the schema. */
  required?: string[];
  /** Conditional schema keywords (`if`/`then`/`else`/`allOf`/`oneOf`/`anyOf`), passed through unchanged. */
  conditions?: Record<string, unknown>;
  /** How an `outpaint` endpoint takes the new canvas. */
  expand?: ExpandSpec;
  /** ComfyUI template: the job input is this graph with the Composer's values (`renderWorkflow`). */
  workflow?: Workflow;
}
