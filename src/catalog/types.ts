/** Unified catalog model (handover sections B and E). The UI builds controls from it and derives the job `input`. */

export type Task = "t2i" | "i2i" | "edit" | "t2v" | "i2v" | "v2v" | "lipsync" | "upscale";

export type Modality = "image" | "video" | "audio";

/** Orientation only, never a gate. Rated per provider and model, not per family. */
export type ContentLevel = "filtered" | "permissive" | "explicit";

export type ImageRole = "first" | "last" | "reference" | "style";

export interface MediaSlots {
  images?: { field: string; max: number; roles?: ImageRole[] };
  videos?: { field: string; max: number };
  audio?: { field: string; max: number };
  mask?: { field: string };
}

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
  type: "string" | "number" | "integer" | "boolean";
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
  source: ("url" | "provider_upload" | "provider_id")[];
  baseFamilies: string[];
}

export interface PriceHint {
  unit: "image" | "second" | "request";
  usd: number;
  offerId?: string;
}

export interface CatalogModel {
  /** Router provider key, e.g. "spicyapi". */
  provider: string;
  /** Exactly the id the router receives as `model`. */
  model: string;
  name: string;
  /** Groups duplicates across providers, e.g. "kling". */
  family?: string;
  modality: Modality;
  tasks: Task[];
  controls: Control[];
  extra: Record<string, InputSpec>;
  media: MediaSlots;
  lora?: LoraSupport;
  content: ContentLevel;
  priceHint?: PriceHint;
}
