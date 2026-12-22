/**
 * Generic translation of a provider's catalog entry (JSON Schema 2020-12 of the model input plus
 * pricing and content hints) into a `CatalogModel`. Heuristics map well-known fields onto common
 * controls and media slots; every other field lands unchanged in `extra` ("Advanced"), so any model
 * is usable without an override. Overrides from the provider package correct the rest.
 */
import type {
  CatalogModel,
  ContentLevel,
  Control,
  ExpandSpec,
  ImageRole,
  InputSpec,
  LoraSupport,
  MaskSpec,
  MediaSlot,
  MediaSlots,
  Modality,
  PriceUnit,
  Pricing,
  ReferencePrice,
  Task,
} from "./types";
import type { Workflow } from "./workflow";

export interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  required?: string[];
  enum?: unknown[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  maxItems?: number;
  title?: string;
  description?: string;
  format?: string;
  contentMediaType?: string | string[];
  "x-ui"?: XUi;
  "x-pricing"?: { variantFields?: string[]; floor?: boolean; references?: ReferencePrice };
  /** Ecru extension: wrapping and roles of a media field (see `MediaSlot`); on the prompt, an `item`
   * with `{{text}}`. `field` sends it to another input field; items sharing one array are joined. */
  "x-ecru"?: Pick<MediaSlot, "item" | "roleValues" | "roles"> &
    Pick<MaskSpec, "polarity" | "format"> & { field?: string; expand?: ExpandSpec };
  [k: string]: unknown;
}

interface XUi {
  order?: number;
  primary?: boolean;
  widget?: string;
  accept?: string[];
  step?: number;
  affects_price?: boolean;
  /** On the prompt: per media field, how the model addresses item `{index}`. */
  reference_tokens?: Record<string, string>;
}

export interface RawTier {
  variant?: string;
  unit: string;
  price: number | string;
}

/** One model as the Rust core's catalog loader (or a bundled `catalog.ts`) delivers it. */
export interface CatalogEntry {
  id: string;
  name: string;
  family?: string;
  description?: string;
  modality: string;
  tasks: string[];
  schema?: JsonSchema;
  pricing?: RawTier[];
  quantityField?: string;
  /** Provider's own content label, already mapped by `policy_map`. */
  content?: ContentLevel;
  /** Provider flag "made for explicit content". */
  explicit?: boolean;
  tags?: string[];
  /** ComfyUI template (Rust `comfyui::entry`). */
  workflow?: Workflow;
  /** Pending per-model detail request (catalog.yaml source `detail`), see `modelDetail`. */
  detail?: string;
}

/** `overrides/*.yaml` of a provider package (config/schemas/override.schema.json). */
export interface Override {
  match: string | string[];
  name?: string;
  /** Same model as other providers' entries with this name (`merge.ts`), when the heuristic misses it. */
  canonical?: string;
  family?: string;
  /** Provider task names or `Task`s, mapped like a catalog entry's. */
  tasks?: string[];
  content?: ContentLevel;
  controls?: Control[];
  media?: Partial<MediaSlots>;
  /** Merged into the detected LoRA support (or a full one for models without); null removes it. */
  lora?: Partial<LoraSupport> | null;
  hide?: string[];
  reference_price?: ReferencePrice;
  expand?: ExpandSpec;
  /** `schema_mode: replace` replaces the entry's schema (the core does it for YAML catalogs). */
  schema?: JsonSchema;
  schema_mode?: "fill" | "replace";
}

const TASKS: Record<string, Task> = {
  "text-to-image": "t2i",
  // Image in, prompt, image out is one task for the user: providers split it into i2i and edit.
  "image-to-image": "edit",
  i2i: "edit",
  "image-edit": "edit",
  edit: "edit",
  "text-to-video": "t2v",
  "image-to-video": "i2v",
  "reference-to-video": "r2v",
  "video-to-video": "v2v",
  "video-edit": "v2v",
  "video-extend": "extend",
  "lip-sync": "lipsync",
  lipsync: "lipsync",
  upscale: "upscale",
  "image-upscale": "upscale",
  "video-upscale": "upscale",
  "background-removal": "bg_remove",
  "remove-background": "bg_remove",
  "image-matting": "bg_remove",
  hires: "hires",
  inpaint: "edit",
  inpainting: "edit",
  "object-removal": "erase",
  "image-eraser": "erase",
  outpainting: "outpaint",
  "image-expand": "outpaint",
  segmentation: "segment",
  "image-segmentation": "segment",
  relighting: "relight",
  "replace-background": "bg_replace",
  "background-replacement": "bg_replace",
  "face-restoration": "face_restore",
  "face-restore": "face_restore",
  "frame-interpolation": "interpolate",
  "layer-decomposition": "layer_decompose",
  layerize: "layer_decompose",
  erase: "erase",
  outpaint: "outpaint",
  segment: "segment",
  relight: "relight",
  bg_replace: "bg_replace",
  face_restore: "face_restore",
  interpolate: "interpolate",
  layer_decompose: "layer_decompose",
  v_erase: "v_erase",
  v_segment: "v_segment",
  v_bg_remove: "v_bg_remove",
};
for (const t of Object.values(TASKS)) TASKS[t] = t;

const tasksOf = (names: string[]): Task[] => [...new Set(names.flatMap((t) => TASKS[t] ?? []))];

const MODALITIES: Modality[] = ["image", "video", "audio"];
const UNITS: Record<string, PriceUnit> = {
  per_image: "image",
  per_second: "second",
  per_request: "request",
  image: "image",
  second: "second",
  request: "request",
};
const CONDITIONAL = ["if", "then", "else", "allOf", "oneOf", "anyOf", "dependentRequired"];
const EXPLICIT_WORD = /(^|[^a-z])(spicy|uncensored|nsfw|explicit)([^a-z]|$)/;
const SAFETY =
  /^(enable_safety_checker|safety_checker|safety_filter|enable_safety_filter|safe_mode)$/;

const typeOf = (p: JsonSchema): string | undefined =>
  Array.isArray(p.type) ? p.type.find((t) => t !== "null") : p.type;
const isNum = (p: JsonSchema) => typeOf(p) === "integer" || typeOf(p) === "number";
const scalar = (v: unknown): v is string | number | boolean =>
  typeof v === "string" || typeof v === "number" || typeof v === "boolean";
const strings = (list: unknown[] | undefined) => (list ?? []).filter(scalar).map(String);

/**
 * Content level per provider and model, in this order (handover B): 1 override, 2 provider
 * marking (explicit flag, "spicy"/"uncensored" in id or name, tags; then the provider's own
 * label), 3 a safety switch in the schema means filtered, 4 the package default (provider.yaml
 * `content`), else filtered.
 */
export function contentLevel(
  entry: CatalogEntry,
  override?: ContentLevel,
  fallback: ContentLevel = "filtered",
): ContentLevel {
  if (override) return override;
  const tags = (entry.tags ?? []).map((t) => t.toLowerCase());
  if (
    entry.explicit === true ||
    EXPLICIT_WORD.test(entry.id.toLowerCase()) ||
    EXPLICIT_WORD.test(entry.name.toLowerCase()) ||
    tags.some((t) => EXPLICIT_WORD.test(t))
  )
    return "explicit";
  return entry.content ?? fallback;
}

function mediaKind(name: string, p: JsonSchema): "image" | "video" | "audio" | "mask" | null {
  const item = typeOf(p) === "array" ? (p.items ?? {}) : p;
  const ui = p["x-ui"] ?? {};
  const upload =
    ui.widget === "upload" ||
    ui.widget === "multi-upload" ||
    item.format === "uri" ||
    item.contentMediaType !== undefined ||
    /(_url|_urls|^images?$|_images?$|^videos?$|^audio$|^mask$)/.test(name);
  if (!upload || typeOf(item) !== "string") return null;
  const mimes = [
    ...strings([item.contentMediaType].flat()),
    ...strings(ui.accept),
    ...strings([p.contentMediaType].flat()),
  ].join(" ");
  if (/mask/.test(name)) return "mask";
  if (mimes.startsWith("image/") || /image|frame|photo|face/.test(name)) return "image";
  if (mimes.startsWith("video/") || /video/.test(name)) return "video";
  if (mimes.startsWith("audio/") || /audio|voice|speech/.test(name)) return "audio";
  return null;
}

function imageRole(name: string, modality: string): ImageRole {
  if (/last|end|tail/.test(name)) return "last";
  if (/style/.test(name)) return "style";
  if (/reference|ref_|refs/.test(name)) return "reference";
  if (/first|start/.test(name)) return "first";
  return modality === "video" ? "first" : "reference";
}

/**
 * LoRA base family from a model family or id, shared across providers: LoRAs trained on one base
 * model fit every endpoint of that base. Unknown bases keep their own name (without `-lora`), so
 * LoRAs tagged with it still match; overrides correct the rest.
 */
const BASE_FAMILIES: [RegExp, string][] = [
  // Krea 2 is its own architecture; FLUX.1 Krea dev stays flux.1 (a FLUX.1 dev fine-tune).
  [/krea[-._/]?2/, "krea-2"],
  [/chroma/, "chroma"],
  [/hidream/, "hidream"],
  [/(sd|stable[-._]?diffusion)[-._]?3[._]5/, "sd3.5"],
  [/hunyuan[-._]?video/, "hunyuan-video"],
  [/flux[-._]?3[-._]?klein/, "flux.3-klein"],
  [/flux[-._]?2[-._]?klein[-._]?(base[-._]?)?4b/, "flux.2-klein-4b"],
  [/flux[-._]?2[-._]?klein[-._]?(base[-._]?)?9b/, "flux.2-klein-9b"],
  [/flux[-._]?2/, "flux.2"],
  [/flux[-._]?1|flux[-._](lora|dev|schnell|krea)|(^|\/)flux$/, "flux.1"],
  [/z[-._]?image/, "z-image"],
  [/qwen[-._]?image[-._]?2[._]\d/, "qwen-image-2"],
  [/qwen[-._]?image/, "qwen-image"],
  [/wan[-._/]?v?2[._]2[-._]5b/, "wan2.2-5b"],
  [/wan[-._/]?v?2[._]2/, "wan2.2"],
  [/wan[-._/]?v?2[._]1/, "wan2.1"],
  [/ltx[-._]?2/, "ltx-2"],
  [/sdxl|pony[-._]?xl|illustrious/, "sdxl"],
];

export function loraBaseFamily(familyOrId: string): string {
  const s = familyOrId.toLowerCase();
  for (const [re, base] of BASE_FAMILIES) if (re.test(s)) return base;
  return s
    .replace(/[-_/]lora$/, "")
    .replace(/\/lora\//, "/")
    .replace(/[-_]lora\b/, "");
}

function loraOf(
  name: string,
  p: JsonSchema,
  familyOrId: string,
  upload: boolean,
): LoraSupport | undefined {
  if (!/lora/.test(name) || typeOf(p) !== "array") return undefined;
  const items = p.items?.properties ?? {};
  const props = Object.keys(items);
  const has = (k: string) => props.includes(k);
  const scaleKey = ["scale", "weight", "strength"].find(has);
  const sp = scaleKey ? items[scaleKey] : undefined;
  const scale = sp
    ? {
        min: sp.minimum ?? 0,
        max: sp.maximum ?? 2,
        default: typeof sp.default === "number" ? sp.default : 1,
      }
    : undefined;
  const urlSource: LoraSupport["source"] = upload ? ["url", "provider_upload"] : ["url"];
  const base = {
    field: name,
    max: p.maxItems ?? 1,
    baseFamilies: [loraBaseFamily(familyOrId)],
    ...(scale ? { scale } : {}),
  };
  if (has("url") && scaleKey === "scale")
    return { ...base, itemShape: "url_scale", source: urlSource };
  if (has("id") && scaleKey === "scale")
    return { ...base, itemShape: "id_scale", source: ["provider_id"] };
  const ref = ["path", "url", "lora_url", "id"].find(has);
  if (ref === undefined || scaleKey === undefined) return undefined;
  return {
    ...base,
    itemShape: "custom",
    template: { [ref]: ref === "id" ? "{{id}}" : "{{url}}", [scaleKey]: "{{scale}}" },
    source: ref === "id" ? ["provider_id"] : urlSource,
  };
}

function controlOf(name: string, p: JsonSchema): Control | null {
  const options = strings(p.enum);
  const def = scalar(p.default) ? p.default : undefined;
  if (/aspect|^ratio$/.test(name) && options.length)
    return { kind: "aspect_ratio", field: name, options, default: def as string | undefined };
  if (/^(resolution|size|image_size|output_resolution)$/.test(name) && options.length)
    return { kind: "resolution", field: name, options, default: def as string | undefined };
  if (/duration/.test(name) && isNum(p)) {
    const nums = (p.enum ?? []).filter((v): v is number => typeof v === "number" && v > 0);
    const min = p.minimum ?? (nums.length ? Math.min(...nums) : 1);
    const max = p.maximum ?? (nums.length ? Math.max(...nums) : min);
    const step = p["x-ui"]?.step ?? (typeOf(p) === "integer" ? 1 : undefined);
    return {
      kind: "duration",
      field: name,
      min,
      max,
      ...(step ? { step } : {}),
      ...(nums.length ? { options: nums } : {}),
    };
  }
  if (
    typeOf(p) === "boolean" &&
    /^(generate_audio|generateAudio|audio|with_audio|enable_audio|sound)$/.test(name)
  )
    return { kind: "audio", field: name, default: typeof def === "boolean" ? def : undefined };
  if (name === "seed" && isNum(p)) return { kind: "seed", field: name };
  if (/^negative(_prompt)?$/.test(name) && typeOf(p) === "string")
    return { kind: "negative", field: name };
  if (/camera/.test(name) && options.length)
    return { kind: "camera", field: name, presets: options };
  return null;
}

function inputSpec(p: JsonSchema): InputSpec {
  const t = typeOf(p);
  const type: InputSpec["type"] =
    t === "string" || t === "number" || t === "integer" || t === "boolean" ? t : "json";
  const spec: InputSpec = { type };
  if (p.title) spec.title = p.title;
  if (p.description) spec.description = p.description;
  if (scalar(p.default)) spec.default = p.default;
  if (p.enum && type !== "json") spec.enum = strings(p.enum);
  if (p.minimum !== undefined) spec.minimum = p.minimum;
  if (p.maximum !== undefined) spec.maximum = p.maximum;
  return spec;
}

/** `field=value;…` (URL-encoded) or one bare value selecting the only variant field. */
function parseVariant(variant: string | undefined, fields: string[]): Record<string, string> {
  if (!variant) return {};
  const [only] = fields;
  if (!variant.includes("=")) return fields.length === 1 && only ? { [only]: variant } : {};
  return Object.fromEntries(
    variant.split(";").map((pair) => {
      const [k = "", ...v] = pair.split("=");
      return [decodeURIComponent(k), decodeURIComponent(v.join("="))];
    }),
  );
}

function pricingOf(entry: CatalogEntry, props: [string, JsonSchema][]): Pricing | undefined {
  const affects = props.filter(([, p]) => p["x-ui"]?.affects_price).map(([n]) => n);
  const quantityField = entry.quantityField;
  const variantFields =
    entry.schema?.["x-pricing"]?.variantFields ?? affects.filter((n) => n !== quantityField);
  const tiers = (entry.pricing ?? []).flatMap((t) => {
    const unit = UNITS[t.unit];
    const usd = Number(t.price);
    return unit && Number.isFinite(usd)
      ? [{ variant: parseVariant(t.variant, variantFields), unit, usd }]
      : [];
  });
  if (!tiers.length) return undefined;
  const defaults: Pricing["defaults"] = {};
  for (const [n, p] of props)
    if ((variantFields.includes(n) || n === quantityField) && scalar(p.default))
      defaults[n] = p.default;
  return {
    tiers,
    variantFields,
    ...(quantityField ? { quantityField } : {}),
    defaults,
    floor:
      entry.schema?.["x-pricing"]?.floor === true ||
      affects.some((n) => !variantFields.includes(n) && n !== quantityField),
  };
}

const globRe = (g: string) =>
  new RegExp(`^${g.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);

export const overrideMatches = (o: Override, id: string) =>
  [o.match].flat().some((g) => globRe(g).test(id));

/** Applies matching overrides in order; later ones win. */
export function applyOverrides(model: CatalogModel, overrides: Override[]): CatalogModel {
  let m = model;
  for (const o of overrides) {
    if (!overrideMatches(o, m.model)) continue;
    const drop = [...(o.hide ?? []), ...(o.controls ?? []).flatMap((c) => c.field ?? [])];
    const kinds = (o.controls ?? []).map((c) => c.kind);
    m = {
      ...m,
      extra: Object.fromEntries(Object.entries(m.extra).filter(([k]) => !drop.includes(k))),
      media: { ...m.media, ...o.media },
      controls: [...m.controls.filter((c) => !kinds.includes(c.kind)), ...(o.controls ?? [])],
    };
    if (o.name) m.name = o.name;
    if (o.canonical) m.canonical = o.canonical;
    if (o.family) m.family = o.family;
    if (o.tasks) m.tasks = tasksOf(o.tasks);
    if (o.content) m.content = o.content;
    if (o.expand) m.expand = o.expand;
    if (o.lora === null) delete m.lora;
    else if (o.lora) m.lora = { ...m.lora, ...o.lora } as LoraSupport;
    if (o.reference_price && m.pricing)
      m.pricing = { ...m.pricing, references: withFields(o.reference_price, m.media) };
  }
  return m;
}

/** The reference surcharge applies to every image slot of the model. */
const withFields = (r: ReferencePrice, media: MediaSlots) => ({
  ...r,
  fields: (media.images ?? []).map((s) => s.field),
});

/** One catalog entry → `CatalogModel`; null for entries the app cannot use (e.g. text models). */
/** Package facts the translation needs beyond the entry (provider.yaml). */
export interface PackageHints {
  /** provider.yaml `lora.upload`: local LoRA files can be uploaded through the router. */
  loraUpload?: boolean;
}

export function toCatalogModel(
  provider: string,
  entry: CatalogEntry,
  overrides: Override[] = [],
  fallback?: ContentLevel,
  hints: PackageHints = {},
): CatalogModel | null {
  if (!MODALITIES.includes(entry.modality as Modality)) return null;
  // `catalog.ts` entries never pass the core's override step, so a replacing schema applies here.
  const replaced = [...overrides]
    .reverse()
    .find((o) => o.schema_mode === "replace" && o.schema && overrideMatches(o, entry.id))?.schema;
  const schema = replaced ?? entry.schema ?? {};
  const required = schema.required ?? [];
  // x-ui.order sorts descending (SpicyAPI); otherwise the schema's own key order.
  const props = Object.entries(schema.properties ?? {})
    .map((e, i) => ({ e, i, o: e[1]["x-ui"]?.order }))
    .sort((a, b) => (b.o ?? -Infinity) - (a.o ?? -Infinity) || a.i - b.i)
    .map(({ e }) => e);

  const controls: Control[] = [];
  const extra: Record<string, InputSpec> = {};
  const media: MediaSlots = {};
  let promptField: string | null = null;
  let promptItem: CatalogModel["promptItem"];
  let safetyField: string | undefined;
  let lora: LoraSupport | undefined;

  const tokens = Object.assign(
    {},
    ...props.map(([, p]) => p["x-ui"]?.reference_tokens ?? {}),
  ) as Record<string, string>;
  const fixed: Record<string, unknown> = {};
  for (const [name, p] of props) {
    const ui = p["x-ui"] ?? {};
    if (p.const !== undefined) {
      fixed[name] = p.const;
      continue;
    }
    if (ui.widget === "hidden") continue;
    // Dotted names are nested body fields (`parameters.duration`); the last segment says what it is.
    const key = name.slice(name.lastIndexOf(".") + 1);
    const kind = mediaKind(key, p);
    const textual = ui.widget === undefined || ui.widget === "textarea" || ui.widget === "text";
    if (
      !kind &&
      !promptField &&
      typeOf(p) === "string" &&
      (key === "prompt" || (ui.primary && textual))
    ) {
      promptField = name;
      const x = p["x-ecru"];
      if (x?.item !== undefined) promptItem = { field: x.field ?? name, item: x.item };
      continue;
    }
    if (kind === "mask") {
      if (!media.mask) {
        const x = p["x-ecru"] ?? {};
        media.mask = {
          field: name,
          ...(required.includes(name) ? { required: true } : {}),
          ...(x.polarity ? { polarity: x.polarity } : {}),
          ...(x.format ? { format: x.format } : {}),
        };
      }
      continue;
    }
    if (kind) {
      const list = typeOf(p) === "array";
      const slot: MediaSlot = { field: name, max: list ? (p.maxItems ?? 4) : 1 };
      if (list) slot.list = true;
      if (required.includes(name)) slot.required = true;
      if (kind === "image") slot.roles = [imageRole(name, entry.modality)];
      if (tokens[name]?.includes("{index}")) slot.token = tokens[name];
      Object.assign(slot, p["x-ecru"]);
      const key = kind === "image" ? "images" : kind === "video" ? "videos" : "audio";
      (media[key] ??= []).push(slot);
      continue;
    }
    if (!lora && (lora = loraOf(name, p, entry.family ?? entry.id, !!hints.loraUpload))) continue;
    const control = controlOf(key, p);
    if (control && !controls.some((c) => c.kind === control.kind)) {
      controls.push({ ...control, field: name });
      continue;
    }
    if (!safetyField && typeOf(p) === "boolean" && SAFETY.test(name)) safetyField = name;
    extra[name] = inputSpec(p);
  }

  const conditions = Object.fromEntries(
    CONDITIONAL.filter((k) => schema[k] !== undefined).map((k) => [k, schema[k]]),
  );
  const pricing = pricingOf(entry, props);
  const refPrice = schema["x-pricing"]?.references;
  if (pricing && refPrice) pricing.references = withFields(refPrice, media);
  const cheapest = pricing?.tiers.reduce((a, b) => (b.usd < a.usd ? b : a));
  const tasks = tasksOf(entry.tasks);

  const model: CatalogModel = {
    provider,
    model: entry.id,
    name: entry.name,
    ...(entry.family ? { family: entry.family } : {}),
    modality: entry.modality as Modality,
    tasks,
    controls,
    extra,
    media,
    ...(lora ? { lora } : {}),
    content: contentLevel(entry, undefined, safetyField ? "filtered" : fallback),
    ...(cheapest ? { priceHint: { unit: cheapest.unit, usd: cheapest.usd } } : {}),
    ...(pricing ? { pricing } : {}),
    promptField,
    ...(promptItem ? { promptItem } : {}),
    ...(Object.keys(fixed).length ? { fixed } : {}),
    ...(safetyField ? { safetyField } : {}),
    ...(entry.description ? { description: entry.description } : {}),
    ...(required.length ? { required } : {}),
    ...(Object.keys(conditions).length ? { conditions } : {}),
    ...(schema["x-ecru"]?.expand ? { expand: schema["x-ecru"].expand } : {}),
  };
  if (entry.workflow) {
    model.workflow = entry.workflow;
    // Template LoRAs are file names on the server, loaded by LoraLoader nodes.
    if (model.lora && entry.workflow.lora)
      model.lora = {
        ...model.lora,
        source: ["server_file"],
        baseFamilies: entry.workflow.lora.families,
        max: entry.workflow.lora.max,
      };
  }
  return applyOverrides(model, overrides);
}

/** All entries of one provider; unusable ones are dropped. */
export const toCatalogModels = (
  provider: string,
  entries: CatalogEntry[],
  overrides: Override[] = [],
  fallback?: ContentLevel,
  hints: PackageHints = {},
) => entries.flatMap((e) => toCatalogModel(provider, e, overrides, fallback, hints) ?? []);
