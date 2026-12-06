/**
 * OpenRouter catalog (way 3): `GET /api/v1/images/models` and `/api/v1/videos/models` are public
 * and describe parameters as capability descriptors (`enum`/`range`/`boolean`), not JSON Schema.
 * This loader turns each model into a JSON Schema the generic translation understands.
 * Facts and sources: docs/providers/openrouter.md.
 */
import type { CatalogEntry, JsonSchema, RawTier } from "../../src/catalog/schema";
import { json, type CatalogSource } from "../../src/catalog/source";

const BASE = "https://openrouter.ai/api/v1";

type Descriptor =
  | { type: "enum"; values: (string | number)[] }
  | { type: "range" | "integer"; min?: number | null; max?: number | null }
  | { type: "boolean" };

interface ImageModel {
  id: string;
  name: string;
  description?: string;
  supported_parameters?: Record<string, Descriptor>;
}

interface VideoModel {
  id: string;
  name: string;
  description?: string;
  supported_resolutions?: string[] | null;
  supported_aspect_ratios?: string[] | null;
  supported_sizes?: string[] | null;
  supported_durations?: number[] | null;
  supported_frame_images?: string[] | null;
  generate_audio?: boolean | null;
  seed?: boolean | null;
  pricing_skus?: Record<string, string>;
  input_modalities?: { type: string; supported_inputs?: Record<string, unknown> }[];
}

const imageRef = { type: "image_url", image_url: { url: "{{url}}" } };
const uris = (max: number, extra: Record<string, unknown> = {}): JsonSchema => ({
  type: "array",
  maxItems: max,
  items: { type: "string", format: "uri", contentMediaType: "image/*" },
  "x-ecru": { item: imageRef, ...extra },
});

function param(d: Descriptor): JsonSchema | null {
  if (d.type === "boolean") return { type: "boolean" };
  if (d.type === "enum") {
    // -1 is "auto" in video durations; the control offers the explicit values.
    const values = d.values.filter((v) => v !== -1);
    return values.every((v) => typeof v === "number")
      ? { type: "integer", enum: values }
      : { type: "string", enum: values.map(String) };
  }
  return {
    type: "integer",
    ...(d.min != null ? { minimum: d.min } : {}),
    ...(d.max != null ? { maximum: d.max } : {}),
  };
}

export function imageEntry(m: ImageModel): CatalogEntry {
  const properties: Record<string, JsonSchema> = { prompt: { type: "string" } };
  let refs: { min?: number | null; max?: number | null } | undefined;
  for (const [name, d] of Object.entries(m.supported_parameters ?? {})) {
    if (name === "input_references") refs = d.type === "boolean" || d.type === "enum" ? {} : d;
    else if (name === "seed") properties.seed = { type: "integer" };
    else if (name !== "n") {
      const p = param(d);
      if (p) properties[name] = p;
    }
  }
  const tasks: string[] = [];
  if (!refs?.min) tasks.push("t2i");
  if (refs && (refs.max ?? 1) > 0) {
    properties.input_references = uris(refs.max ?? 16);
    tasks.push("edit");
  }
  return {
    id: `image:${m.id}`,
    name: m.name,
    ...(m.description ? { description: m.description } : {}),
    modality: "image",
    tasks,
    schema: {
      type: "object",
      required: ["prompt", ...(refs?.min ? ["input_references"] : [])],
      properties,
    },
  };
}

const RES = /_(\d+p|\d+k)$/i;

/**
 * Per-second SKUs → price tiers. `duration_seconds[_with_audio|_without_audio][_<res>]` in USD,
 * `cents_per_…second…[_<res>]` in cents; an unsuffixed SKU covers resolutions without their own.
 * Token SKUs are skipped (no per-second price).
 */
function tiersOf(skus: Record<string, string>, resolutions: string[]): RawTier[] {
  const tiers: (RawTier & { rank: number })[] = [];
  for (const [sku, price] of Object.entries(skus)) {
    const cents = /^cents_per_.*second/.test(sku);
    if (!cents && !/^duration_seconds/.test(sku)) continue;
    if (/^(long_|reference_)|_(continuation|creative|precise)/.test(sku)) continue;
    const parts: string[] = [];
    const res = sku.match(RES)?.[1];
    if (res) {
      const value = resolutions.find((r) => r.toLowerCase() === res.toLowerCase());
      if (!value) continue;
      parts.push(`resolution=${encodeURIComponent(value)}`);
    }
    if (/_with_audio/.test(sku)) parts.push("generate_audio=true");
    if (/_without_audio/.test(sku)) parts.push("generate_audio=false");
    const usd = Number(price) / (cents ? 100 : 1);
    tiers.push({ variant: parts.join(";"), unit: "per_second", price: usd, rank: parts.length });
  }
  // Most specific first: estimateCost takes the first tier matching the input.
  return tiers
    .sort((a, b) => b.rank - a.rank)
    .map(({ variant, unit, price }) => ({ variant, unit, price }));
}

export function videoEntry(m: VideoModel): CatalogEntry {
  const properties: Record<string, JsonSchema> = { prompt: { type: "string" } };
  const tasks = ["text-to-video"];
  const frames = m.supported_frame_images ?? [];
  if (frames.length) {
    const roles = frames.map((f) => (f === "last_frame" ? "last" : "first"));
    properties.frame_images = uris(frames.length, {
      roles,
      item: { ...imageRef, frame_type: "{{role}}" },
      roleValues: { first: "first_frame", last: "last_frame" },
    });
    tasks.push("image-to-video");
  }
  const durations = (m.supported_durations ?? []).filter((d) => d > 0);
  if (durations.length) properties.duration = { type: "integer", enum: durations };
  if (m.supported_resolutions?.length)
    properties.resolution = { type: "string", enum: m.supported_resolutions };
  if (m.supported_aspect_ratios?.length)
    properties.aspect_ratio = { type: "string", enum: m.supported_aspect_ratios };
  if (m.supported_sizes?.length) properties.size = { type: "string", enum: m.supported_sizes };
  if (m.generate_audio) properties.generate_audio = { type: "boolean" };
  if (m.seed) properties.seed = { type: "integer" };
  if (m.input_modalities?.some((i) => i.type === "video")) {
    // Image references share this field; frames cover image input, so only the video goes here.
    properties.input_references = {
      type: "array",
      maxItems: 1,
      items: { type: "string", format: "uri", contentMediaType: "video/*" },
      "x-ecru": { item: { type: "video_url", video_url: { url: "{{url}}" } } },
    };
    if (/upscale/.test(m.id)) tasks.splice(0, tasks.length, "upscale");
    else tasks.push("video-to-video");
  }
  const pricing = tiersOf(m.pricing_skus ?? {}, m.supported_resolutions ?? []);
  return {
    id: `video:${m.id}`,
    name: m.name,
    ...(m.description ? { description: m.description } : {}),
    modality: "video",
    tasks,
    schema: {
      type: "object",
      required: ["prompt"],
      properties,
      // Reference images, long durations and similar SKUs are not in the tiers.
      ...(pricing.length
        ? {
            "x-pricing": {
              variantFields: ["resolution", "generate_audio"].filter((f) => f in properties),
              floor: true,
            },
          }
        : {}),
    },
    ...(pricing.length ? { pricing, quantityField: "duration" } : {}),
  };
}

interface ImageEndpoint {
  supported_parameters?: Record<string, Descriptor>;
  pricing?: { billable: string; unit: string; cost_usd: number | string; variant?: string }[];
}

/**
 * Flat per-image prices of `GET /images/models/{id}/endpoints` as tiers. A variant such as `low_1k`
 * is matched part by part against the enum values of the model's parameters (`quality=low`,
 * `resolution=1K`). Token prices are skipped: the price per image is only known afterwards.
 */
export function imagePrice(entry: CatalogEntry, endpoints: ImageEndpoint[]): CatalogEntry | null {
  const ep = endpoints[0];
  const props = entry.schema?.properties ?? {};
  const fields = new Set<string>();
  const tiers: RawTier[] = [];
  for (const p of ep?.pricing ?? []) {
    if (p.billable !== "output_image" || p.unit !== "image") continue;
    const parts: string[] = [];
    let ok = true;
    for (const bit of p.variant ? p.variant.split("_") : []) {
      const hit = Object.entries(props).find(([, s]) =>
        s.enum?.some((v) => String(v).toLowerCase() === bit.toLowerCase()),
      );
      const value = hit?.[1].enum?.find((v) => String(v).toLowerCase() === bit.toLowerCase());
      if (!hit || value === undefined) {
        ok = false;
        break;
      }
      fields.add(hit[0]);
      parts.push(`${encodeURIComponent(hit[0])}=${encodeURIComponent(String(value))}`);
    }
    if (ok) tiers.push({ variant: parts.join(";"), unit: "per_image", price: Number(p.cost_usd) });
  }
  if (!tiers.length) return null;
  const tokens = (ep?.pricing ?? []).some((p) => p.unit === "token");
  // Reference images billed per image (`input_image` / `input_reference`) become a surcharge per
  // reference; the highest one counts when an endpoint lists several.
  const each = Math.max(
    0,
    ...(ep?.pricing ?? [])
      .filter((p) => p.unit === "image" && /^input_(image|reference)$/.test(p.billable))
      .map((p) => Number(p.cost_usd) || 0),
  );
  return {
    ...entry,
    pricing: tiers,
    schema: {
      ...entry.schema,
      // Token-priced inputs (prompt, reference images) can add to the flat image price.
      "x-pricing": {
        variantFields: [...fields],
        floor: tokens,
        ...(each > 0 ? { references: { each } } : {}),
      },
    },
  };
}

const source: CatalogSource = {
  async price(entry, { authFetch }) {
    if (entry.modality !== "image" || entry.pricing?.length) return null;
    const id = entry.id.replace(/^image:/, "");
    const res = await json(await authFetch(`${BASE}/images/models/${id}/endpoints`), "endpoints");
    return imagePrice(entry, (res as { endpoints?: ImageEndpoint[] }).endpoints ?? []);
  },
  async load({ authFetch }) {
    const [images, videos] = await Promise.all([
      authFetch(`${BASE}/images/models`).then((r) => json(r, "images/models")),
      authFetch(`${BASE}/videos/models`).then((r) => json(r, "videos/models")),
    ]);
    return [
      ...((images as { data: ImageModel[] }).data ?? []).map(imageEntry),
      ...((videos as { data: VideoModel[] }).data ?? []).map(videoEntry),
    ];
  },
};

export default source;
