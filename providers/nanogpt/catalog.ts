/**
 * NanoGPT catalog (way 3): `GET /api/v1/image-models` and `/api/v1/video-models` are public. Image
 * parameters come as value lists (`resolutions: [...]`, `quality: [...]`), video parameters as UI
 * descriptors (`select` with options, `switch`, `number`), and prices in a dozen model-specific
 * shapes; none of it is JSON Schema, so this loader builds one per model for the generic
 * translation. Facts and sources: docs/providers/nanogpt.md.
 */
import type { CatalogEntry, JsonSchema, RawTier } from "../../src/catalog/schema";
import type { ImageRole } from "../../src/catalog/types";
import { json, type CatalogSource } from "../../src/catalog/source";

const BASE = "https://api.nano-gpt.com/api/v1";

type Price = Record<string, unknown>;

interface ImageModel {
  id: string;
  name: string;
  /** Maker or model line (`flux`, `kling`, `wan`, `openai`): groups the Composer's model picker. */
  owned_by?: string;
  description?: string;
  architecture?: { input_modalities?: string[] };
  pricing?: Price;
  capabilities?: Record<string, boolean>;
  supported_parameters?: Record<string, unknown>;
  tags?: string[];
}

interface Param {
  type?: string;
  default?: unknown;
  options?: { value: unknown; label?: string }[];
  enum?: unknown[];
  min?: number;
  max?: number;
  step?: number;
  aliases?: string[];
  max_items?: number;
  description?: string;
  label?: string;
}

interface VideoModel extends Omit<ImageModel, "supported_parameters"> {
  supported_parameters?: { parameters?: Record<string, Param> };
}

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;
const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const scalars = (v: unknown): (string | number)[] | null =>
  Array.isArray(v) && v.length && v.every((x) => typeof x === "string" || typeof x === "number")
    ? (v as (string | number)[])
    : null;

/** NanoGPT's own content marking (docs/providers/nanogpt.md › Catalog in Ecru). */
function contentHints(m: ImageModel): Pick<CatalogEntry, "content" | "tags"> {
  // The `nsfw` tag mirrors `capabilities.nsfw` ("uncensored / NSFW-capable") and is also on
  // mainstream models (Recraft, Seedream); it says the route does not filter, not that the model
  // is made for explicit content, so it must not trip the generic explicit-word rule.
  const tags = (m.tags ?? []).filter((t) => t.toLowerCase() !== "nsfw");
  return {
    ...(m.capabilities?.nsfw ? { content: "permissive" as const } : {}),
    ...(tags.length ? { tags } : {}),
  };
}

const dataUris = (kind: string, max: number, roles?: ImageRole[]): JsonSchema => ({
  type: "array",
  maxItems: max,
  items: { type: "string", format: "uri", contentMediaType: `${kind}/*` },
  ...(roles ? { "x-ecru": { roles } } : {}),
});
const dataUri = (kind: string, role?: ImageRole): JsonSchema => ({
  type: "string",
  format: "uri",
  contentMediaType: `${kind}/*`,
  ...(role ? { "x-ecru": { roles: [role] } } : {}),
});

// Value lists in `supported_parameters` that describe limits or other parameters, not request fields.
const IMAGE_META = new Set([
  "max_prompt_characters",
  "min_prompt_characters",
  "prompt_length",
  "resolutions",
  "max_images",
  "max_output_images",
  "max_input_images",
  "input_image_constraints",
  "fixed_image_count",
  "fixed_upscale_factor",
  "max_output_pixels",
  "quote_source_dimensions",
  "target_only_algorithms",
  "exact_factor_target_algorithms",
  "target_enlargement_per_edge",
  "optional_prompt",
  "image_size",
  "gif",
  "markup",
  "loras",
]);

/** One `supported_parameters` value of an image model as a JSON Schema property, or null. */
function imageParam(name: string, v: unknown): JsonSchema | null {
  if (IMAGE_META.has(name)) return null;
  const list = scalars(v);
  if (list) return { type: "string", enum: list.map(String) };
  if (v === true) return name === "seed" ? { type: "integer" } : { type: "string" };
  if (v === "integer" || v === "bool")
    return name === "seed" ? { type: "integer" } : { type: "boolean" };
  if (v === "boolean") return { type: "boolean" };
  if (!isObj(v)) return null;
  const def = v.default;
  const values = scalars(v.values);
  if (values)
    return {
      type: "string",
      enum: values.map(String),
      ...(typeof def === "string" ? { default: def } : {}),
    };
  const min = num(v.min) ?? num(v.minimum);
  const max = num(v.max) ?? num(v.maximum);
  if (min !== undefined || max !== undefined || v.type === "integer" || v.type === "number") {
    const integer = v.type === "integer" || name === "seed" || /steps/.test(name);
    return {
      type: integer ? "integer" : "number",
      ...(min !== undefined ? { minimum: min } : {}),
      ...(max !== undefined ? { maximum: max } : {}),
      // -1 means "random" for seeds; the seed control leaves the field empty instead.
      ...(num(def) !== undefined && !(name === "seed" && def === -1) ? { default: def } : {}),
    };
  }
  if (v.type === "boolean" || typeof def === "boolean")
    return { type: "boolean", ...(typeof def === "boolean" ? { default: def } : {}) };
  if (v.type === "string") return { type: "string" };
  return null;
}

const KNOWN_IMAGE_PRICE = new Set([
  "per_image",
  "currency",
  "per_image_with_references",
  "included_reference_images",
  "extra_reference_image_per_output",
  "by_rendering_speed",
  "lora",
]);

/**
 * Image prices: `per_image` keyed by the model's `size` values (or one flat price), optionally
 * per `rendering_speed`, plus the reference surcharge (`per_image_with_references`,
 * `included_reference_images`, `extra_reference_image_per_output`). Token billing, megapixel
 * bands and other shapes mark the estimate as a lower bound; the free quote has the exact price.
 */
export function imagePricing(
  p: Price,
  props: Record<string, JsonSchema>,
): Pick<CatalogEntry, "pricing"> & { xPricing?: Record<string, unknown> } {
  const sizes = (props.size?.enum ?? []).map(String);
  const speeds = (props.rendering_speed?.enum ?? []).map(String);
  const fields = new Set<string>();
  const tiers: RawTier[] = [];
  const add = (table: unknown, speed?: string) => {
    if (!isObj(table)) return;
    const entries = Object.entries(table).filter(([, usd]) => num(usd) !== undefined);
    const prices = new Set(entries.map(([, usd]) => usd));
    const parts = speed ? [`rendering_speed=${encodeURIComponent(speed)}`] : [];
    if (speed) fields.add("rendering_speed");
    const [only] = entries;
    if (prices.size === 1 && only) {
      tiers.push({ variant: parts.join(";"), unit: "per_image", price: only[1] as number });
      return;
    }
    for (const [key, usd] of entries) {
      // Price keys sometimes write `1024*1024` where the size list says `1024x1024`.
      const size = sizes.find((s) => s.replace("*", "x") === key.replace("*", "x"));
      if (size === undefined) continue;
      fields.add("size");
      tiers.push({
        variant: [...parts, `size=${encodeURIComponent(size)}`].join(";"),
        unit: "per_image",
        price: usd as number,
      });
    }
  };
  if (isObj(p.by_rendering_speed) && speeds.length) {
    for (const [speed, table] of Object.entries(p.by_rendering_speed))
      if (speeds.includes(speed)) add(table, speed);
  } else add(p.per_image);
  if (!tiers.length) {
    const from = num(p.starting_at) ?? num(p.minimum);
    if (from === undefined) return {};
    return {
      pricing: [{ variant: "", unit: "per_image", price: from }],
      xPricing: { variantFields: [], floor: true },
    };
  }
  const refs = {
    ...(num(p.per_image_with_references) !== undefined
      ? { base: p.per_image_with_references }
      : {}),
    ...(num(p.extra_reference_image_per_output) !== undefined
      ? { each: p.extra_reference_image_per_output }
      : {}),
    ...(num(p.included_reference_images) !== undefined
      ? { included: p.included_reference_images }
      : {}),
  };
  return {
    pricing: tiers,
    xPricing: {
      variantFields: [...fields],
      floor: Object.keys(p).some((k) => !KNOWN_IMAGE_PRICE.has(k)),
      ...(Object.keys(refs).length ? { references: refs } : {}),
    },
  };
}

const UPSCALE = /upscal|(^|[/-])sr([-/.]|$)|super-?res|denoise|focus|seedvr|clarity|vosr/;

export function imageEntry(m: ImageModel): CatalogEntry {
  const sp = m.supported_parameters ?? {};
  const text = m.architecture?.input_modalities?.includes("text") ?? true;
  const caps = m.capabilities ?? {};
  const properties: Record<string, JsonSchema> = {};
  if (text) properties.prompt = { type: "string" };
  const sizes = scalars(sp.resolutions)?.map(String) ?? [];
  // `size` takes the model's resolution values on the OpenAI-compatible route; the first one is
  // sent by default so the price tier is always known.
  if (sizes.length) properties.size = { type: "string", enum: sizes, default: sizes[0] };
  for (const [name, v] of Object.entries(sp)) {
    const p = imageParam(name, v);
    if (p) properties[name] = p;
  }
  const refs = num(sp.max_input_images);
  const required = text && !UPSCALE.test(m.id) ? ["prompt"] : [];
  if (caps.image_to_image) {
    if (refs !== undefined && refs > 1) properties.imageDataUrls = dataUris("image", refs);
    else properties.imageDataUrl = dataUri("image", "reference");
    if (!text) required.push(refs !== undefined && refs > 1 ? "imageDataUrls" : "imageDataUrl");
  }
  if (caps.inpainting) properties.maskDataUrl = dataUri("image");
  const tasks: string[] = [];
  const editOnly = /(^|[/-])edit($|[/-])|-edit$|kontext/.test(m.id);
  // Upscalers may take an optional prompt; the Composer does not ask for one on `upscale`.
  if (UPSCALE.test(m.id)) tasks.push("upscale");
  else if (!text) tasks.push("image-to-image");
  else {
    if (!editOnly || !caps.image_to_image) tasks.push("text-to-image");
    if (caps.image_to_image) tasks.push("edit");
  }
  const { pricing, xPricing } = imagePricing(m.pricing ?? {}, properties);
  return {
    id: m.id,
    name: m.name,
    ...(m.owned_by ? { family: m.owned_by } : {}),
    ...(m.description ? { description: m.description } : {}),
    modality: "image",
    tasks,
    schema: {
      type: "object",
      required,
      properties,
      ...(xPricing ? { "x-pricing": xPricing } : {}),
    },
    ...(pricing ? { pricing } : {}),
    ...contentHints(m),
  };
}

type MediaKind = "image" | "video" | "audio" | "mask";

/** Media fields in a video model's parameter list, by name (booleans like `generate_audio` are not). */
function mediaOf(name: string, p: Param): MediaKind | null {
  if (!["string", "text", "array"].includes(p.type ?? "")) return null;
  if (/lora|_id$|prompt|language|style|^mode$/.test(name)) return null;
  if (/mask/.test(name)) return "mask";
  if (/image/i.test(name)) return "image";
  if (/video/i.test(name)) return "video";
  if (/audio/i.test(name)) return "audio";
  return null;
}

/** The router uploads library files as `data:` URIs; NanoGPT takes those in `*DataUrl` fields. */
const dataField = (name: string, p: Param) => p.aliases?.find((a) => /DataUrl$/.test(a)) ?? name;

function roleOf(name: string): ImageRole {
  if (/last|end/i.test(name)) return "last";
  if (/reference|^images$/i.test(name)) return "reference";
  return "first";
}

function videoParam(name: string, p: Param): JsonSchema | null {
  const def = p.default;
  const values = (p.options ?? []).map((o) => o.value).filter((v) => v !== undefined);
  const description = p.description ?? p.label;
  const base = description ? { description } : {};
  if (values.length && p.type !== "switch" && p.type !== "boolean") {
    const numeric = values.every((v) => /^\d+(\.\d+)?$/.test(String(v)));
    // Durations go out as numbers so the duration control and per-second prices apply; the API
    // takes `duration` as a string or an integer (OpenAPI `oneOf`).
    if (numeric && name === "duration")
      return {
        ...base,
        type: "integer",
        enum: values.map(Number),
        ...(def !== undefined && def !== "" ? { default: Number(def) } : {}),
      };
    return {
      ...base,
      type: "string",
      enum: values.map(String),
      ...(def !== undefined && def !== "" ? { default: String(def) } : {}),
    };
  }
  switch (p.type) {
    case "switch":
    case "boolean":
      return {
        ...base,
        type: "boolean",
        ...(typeof def === "boolean" ? { default: def } : def === "true" ? { default: true } : {}),
      };
    case "number":
    case "integer": {
      const integer = p.type === "integer" || p.step === 1 || name === "seed";
      return {
        ...base,
        type: integer ? "integer" : "number",
        ...(p.min !== undefined ? { minimum: p.min } : {}),
        ...(p.max !== undefined ? { maximum: p.max } : {}),
        ...(num(def) !== undefined && !(name === "seed" && def === -1) ? { default: def } : {}),
      };
    }
    case "text":
    case "string":
      return {
        ...base,
        type: "string",
        ...(typeof def === "string" && def ? { default: def } : {}),
      };
    case "array":
      return { ...base, type: "array" };
    default:
      return null;
  }
}

const AUDIO_SWITCH = ["generate_audio", "generateAudio", "sound", "enable_audio", "audio"];
const KNOWN_VIDEO_PRICE = new Set([
  "currency",
  "unit",
  "note",
  "default_duration",
  "default_resolution",
  "supported_durations",
  "max_duration",
  "min_duration",
  "maximum_billable_duration",
  "fixed_duration_seconds",
  "per_second",
  "per_second_by_resolution",
  "per_duration",
  "per_video",
  "with_audio_per_second_by_resolution",
  "without_audio_per_second_by_resolution",
]);

/**
 * Video prices: per second (flat or by `resolution`, with/without audio), per duration or per
 * video. Anything else (minimum billable seconds, reference-video rates, multipliers, modes)
 * marks the estimate as a lower bound; a `minimum` alone becomes an "at least" price.
 */
export function videoPricing(
  p: Price,
  props: Record<string, JsonSchema>,
): Pick<CatalogEntry, "pricing" | "quantityField"> & { xPricing?: Record<string, unknown> } {
  const res = (props.resolution?.enum ?? []).map(String);
  const audio = AUDIO_SWITCH.find((f) => props[f]?.type === "boolean");
  const fields = new Set<string>();
  const tiers: RawTier[] = [];
  let perSecond = false;
  const byRes = (table: unknown, extra: string[] = []) => {
    if (!isObj(table)) return;
    for (const [r, usd] of Object.entries(table)) {
      if (num(usd) === undefined) continue;
      const parts = [...extra];
      if (res.length) {
        if (!res.includes(r)) continue;
        parts.push(`resolution=${encodeURIComponent(r)}`);
        fields.add("resolution");
      }
      tiers.push({ variant: parts.join(";"), unit: "per_second", price: usd as number });
      perSecond = true;
    }
  };
  if (audio && isObj(p.with_audio_per_second_by_resolution)) {
    fields.add(audio);
    byRes(p.with_audio_per_second_by_resolution, [`${audio}=true`]);
    byRes(p.without_audio_per_second_by_resolution, [`${audio}=false`]);
  } else byRes(p.per_second_by_resolution);
  if (!tiers.length && num(p.per_second) !== undefined) {
    tiers.push({ variant: "", unit: "per_second", price: p.per_second as number });
    perSecond = true;
  }
  if (!tiers.length && isObj(p.per_duration) && props.duration) {
    fields.add("duration");
    for (const [d, usd] of Object.entries(p.per_duration))
      if (num(usd) !== undefined)
        tiers.push({ variant: `duration=${d}`, unit: "per_request", price: usd as number });
  }
  if (!tiers.length && num(p.per_video) !== undefined)
    tiers.push({ variant: "", unit: "per_request", price: p.per_video as number });
  if (!tiers.length) {
    const from = num(p.minimum) ?? num(p.minimum_price) ?? num(p.starting_at);
    if (from === undefined) return {};
    return {
      pricing: [{ variant: "", unit: "per_request", price: from }],
      xPricing: { variantFields: [], floor: true },
    };
  }
  const quantity = perSecond && props.duration ? "duration" : undefined;
  return {
    pricing: tiers,
    ...(quantity ? { quantityField: quantity } : {}),
    xPricing: {
      variantFields: [...fields],
      floor: (perSecond && !quantity) || Object.keys(p).some((k) => !KNOWN_VIDEO_PRICE.has(k)),
    },
  };
}

export function videoEntry(m: VideoModel): CatalogEntry {
  const params = m.supported_parameters?.parameters ?? {};
  const caps = m.capabilities ?? {};
  // Video models take a prompt even when `input_modalities` lists no text: P-Video image-to-video
  // (["image"]) answers "requires a prompt" without one (real run 2026-12-05).
  const properties: Record<string, JsonSchema> = {};
  properties.prompt = { type: "string" };
  const have = new Set<MediaKind | "first">();
  for (const [name, p] of Object.entries(params)) {
    if (name === "prompt") continue;
    const kind = mediaOf(name, p);
    if (kind) {
      const field = dataField(name, p);
      const list = p.type === "array" || (p.max_items ?? 0) > 1;
      const role = kind === "image" ? roleOf(name) : undefined;
      if (role === "first") have.add("first");
      have.add(kind);
      properties[field] = list
        ? dataUris(kind, p.max_items ?? 4, role ? [role] : undefined)
        : dataUri(kind, role);
      continue;
    }
    const s = videoParam(name, p);
    if (s) properties[name] = s;
  }
  // Image-to-video models without a listed image field take the start frame as `imageDataUrl`.
  if (caps.image_to_video && !have.has("first"))
    properties.imageDataUrl = dataUri("image", "first");
  if (caps.video_to_video && !have.has("video")) properties.videoDataUrl = dataUri("video");
  if (caps.audio_input && !have.has("audio")) properties.audioDataUrl = dataUri("audio");

  const tasks: string[] = [];
  if (caps.text_to_video) tasks.push("text-to-video");
  if (caps.image_to_video) tasks.push("image-to-video");
  if (caps.video_to_video) {
    if (/upscal/.test(m.id)) tasks.push("upscale");
    else if (/extend/.test(m.id)) tasks.push("video-extend");
    else tasks.push("video-to-video");
  }
  if (caps.audio_input && /lip-?sync|avatar|talk/.test(m.id)) tasks.push("lip-sync");
  const { pricing, quantityField, xPricing } = videoPricing(m.pricing ?? {}, properties);
  return {
    id: `video:${m.id}`,
    name: m.name,
    ...(m.owned_by ? { family: m.owned_by } : {}),
    ...(m.description ? { description: m.description } : {}),
    modality: "video",
    tasks,
    schema: {
      type: "object",
      required: caps.text_to_video || caps.image_to_video ? ["prompt"] : [],
      properties,
      ...(xPricing ? { "x-pricing": xPricing } : {}),
    },
    ...(pricing ? { pricing } : {}),
    ...(quantityField ? { quantityField } : {}),
    ...contentHints(m),
  };
}

const source: CatalogSource = {
  async load({ authFetch }) {
    const [images, videos] = await Promise.all([
      authFetch(`${BASE}/image-models?detailed=true`).then((r) => json(r, "image-models")),
      authFetch(`${BASE}/video-models?detailed=true`).then((r) => json(r, "video-models")),
    ]);
    return [
      ...((images as { data?: ImageModel[] }).data ?? []).map(imageEntry),
      ...((videos as { data?: VideoModel[] }).data ?? []).map(videoEntry),
    ];
  },
};

export default source;
