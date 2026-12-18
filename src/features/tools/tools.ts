/**
 * Tools (Phase 9). Local tools are the router's ffmpeg operations; provider tools are catalog models
 * whose task is not a generation task (upscale, background removal, lip sync, …). A package that adds
 * a model with such a task adds a tool: its form comes from the model's media slots and controls, so
 * no new UI page is needed.
 */
import { assetRef, buildInput, type Values } from "../../catalog/input";
import { cheapestFirst } from "../../catalog/price";
import type { CatalogModel, Modality, Task } from "../../catalog/types";
import type { MediaOp } from "../../core";
import type { AssetKind } from "../../data/assets";

export type InputKind = "image" | "video" | "audio" | "visual" | "sound";

export type Param =
  | "asset_id"
  | "asset_ids"
  | "base_asset_id"
  | "overlay_asset_id"
  | "video_asset_id"
  | "audio_asset_id";

export interface MediaToolDef {
  id: MediaOp;
  /** Asset inputs and the router parameter each fills (`asset_ids` is a list). */
  inputs: { param: Param; kind: InputKind }[];
  /** A list input takes this many assets at least. */
  min?: number;
}

export const MEDIA_TOOLS: MediaToolDef[] = [
  { id: "extract_frame", inputs: [{ param: "asset_id", kind: "video" }] },
  { id: "reframe", inputs: [{ param: "asset_id", kind: "visual" }] },
  { id: "trim", inputs: [{ param: "asset_id", kind: "video" }] },
  { id: "concat", inputs: [{ param: "asset_ids", kind: "video" }], min: 2 },
  {
    id: "overlay",
    inputs: [
      { param: "base_asset_id", kind: "visual" },
      { param: "overlay_asset_id", kind: "image" },
    ],
  },
  {
    id: "mux_audio",
    inputs: [
      { param: "video_asset_id", kind: "video" },
      { param: "audio_asset_id", kind: "sound" },
    ],
  },
];

export const mediaTool = (id: MediaOp): MediaToolDef =>
  MEDIA_TOOLS.find((m) => m.id === id) ?? { id, inputs: [] };

export const ASPECTS = ["9:16", "1:1", "4:5", "16:9", "21:9"] as const;

/** Tasks that make something new from a prompt; everything else in the catalog is a tool. Hires
 * has its own page (any refiner, not only `hires` templates). */
const GENERATION: Task[] = ["t2i", "edit", "t2v", "i2v", "r2v", "v2v", "extend", "hires"];
/** Need a mask, a canvas growth or return a selection: offered in the editor only. */
const EDITOR_ONLY: Task[] = ["erase", "outpaint", "segment", "v_erase", "v_segment"];

export const isToolTask = (t: Task) => !GENERATION.includes(t) && !EDITOR_ONLY.includes(t);

/** Provider tools in the catalog: one entry per tool task, with the models offering it (cheapest first). */
export function providerTools(catalog: CatalogModel[]): { task: Task; models: CatalogModel[] }[] {
  const tasks = [...new Set(catalog.flatMap((m) => m.tasks.filter(isToolTask)))];
  return tasks.sort().map((task) => ({
    task,
    models: cheapestFirst(catalog.filter((m) => m.tasks.includes(task))),
  }));
}

/**
 * The media a model works on: its media slots decide (an upscaler takes what it returns); with both or
 * neither kind of slot, the catalog modality. Catalog sections can file a video upscaler as an image
 * model, the slots cannot lie about what the request carries.
 */
export function inputKind(m: CatalogModel): Modality {
  const image = !!m.media.images?.length;
  const video = !!m.media.videos?.length;
  if (video && !image) return "video";
  if (image && !video) return "image";
  // No slot tells (e.g. SpicyAPI's Seedance draft upscale takes a task id): a video in the id or name wins.
  if (m.modality !== "video" && /video/i.test(`${m.model} ${m.name}`)) return "video";
  return m.modality;
}

/** Media kinds a tool's models work on, in a fixed order (image first). */
export const inputKinds = (models: CatalogModel[]): Modality[] =>
  (["image", "video", "audio"] as const).filter((k) => models.some((m) => inputKind(m) === k));

/** Does an asset of this kind fit the input? */
export function accepts(kind: InputKind, asset: { kind: AssetKind; hasAudio?: boolean }) {
  if (kind === "visual") return asset.kind !== "svg";
  if (kind === "sound") return asset.kind === "video";
  return kind === asset.kind;
}

export interface MediaForm {
  assets: Record<string, string[]>;
  at: "first" | "last" | "time";
  seconds: number;
  aspect: string;
  mode: "crop" | "pad";
  start: number;
  end: number;
  x: number;
  y: number;
  width: number;
}

export const DEFAULT_FORM: MediaForm = {
  assets: {},
  at: "last",
  seconds: 0,
  aspect: "9:16",
  mode: "crop",
  start: 0,
  end: 0,
  x: 0,
  y: 0,
  width: 0,
};

/** Router parameters of a media tool, or the reason it cannot run yet. */
export function mediaParams(
  def: MediaToolDef,
  f: MediaForm,
): { params: Record<string, unknown> } | { missing: string } {
  const params: Record<string, unknown> = {};
  for (const input of def.inputs) {
    const ids = f.assets[input.param] ?? [];
    if (input.param === "asset_ids") {
      if (ids.length < (def.min ?? 1)) return { missing: input.param };
      params.asset_ids = ids;
    } else {
      if (!ids[0]) return { missing: input.param };
      params[input.param] = ids[0];
    }
  }
  switch (def.id) {
    case "extract_frame":
      params.at = f.at === "time" ? Math.max(0, f.seconds) : f.at;
      break;
    case "reframe":
      params.aspect = f.aspect;
      params.mode = f.mode;
      break;
    case "trim":
      if (f.end && f.end <= f.start) return { missing: "end" };
      params.start = Math.max(0, f.start);
      if (f.end) params.end = f.end;
      break;
    case "overlay":
      params.x = Math.round(f.x);
      params.y = Math.round(f.y);
      if (f.width > 0) params.width = Math.round(f.width);
      break;
    default:
      break;
  }
  return { params };
}

export interface ToolSlot {
  field: string;
  kind: "image" | "video" | "audio";
  /** Index within the field (fields with several items). */
  index: number;
  required: boolean;
}

/** Every media input of a tool model, one per item. */
export function toolSlots(m: CatalogModel): ToolSlot[] {
  const out: ToolSlot[] = [];
  const add = (
    kind: ToolSlot["kind"],
    list: { field: string; max: number; required?: boolean }[],
  ) => {
    for (const s of list)
      for (let i = 0; i < s.max; i++)
        out.push({ field: s.field, kind, index: i, required: i === 0 && (s.required ?? false) });
  };
  add("image", m.media.images ?? []);
  add("video", m.media.videos ?? []);
  add("audio", m.media.audio ?? []);
  // A schema without `required` still needs its first media input.
  const first = out[0];
  if (first && !out.some((s) => s.required)) out[0] = { ...first, required: true };
  return out;
}

/** Job input of a provider tool: the chosen assets in their fields, plus controls and prompt. */
export function toolInput(
  m: CatalogModel,
  picks: (string | null)[],
  values: Values,
  prompt = "",
): Record<string, unknown> {
  const slots = toolSlots(m);
  const images: { assetId: string; role: "reference"; field: string }[] = [];
  const videos: string[] = [];
  const audio = new Map<string, string[]>();
  slots.forEach((s, i) => {
    const id = picks[i];
    if (!id) return;
    if (s.kind === "image") images.push({ assetId: id, role: "reference", field: s.field });
    else if (s.kind === "video") videos.push(id);
    else audio.set(s.field, [...(audio.get(s.field) ?? []), id]);
  });
  const input = buildInput(m, { prompt, values, snippets: [], images, videos, loras: [] });
  for (const [field, ids] of audio) {
    const spec = (m.media.audio ?? []).find((a) => a.field === field);
    input[field] = spec && (spec.list || spec.max > 1) ? ids.map(assetRef) : assetRef(ids[0] ?? "");
  }
  return input;
}

/** The first required slot without an asset, or null when the tool can run. */
export function missingSlot(m: CatalogModel, picks: (string | null)[]): ToolSlot | null {
  return toolSlots(m).find((s, i) => s.required && !picks[i]) ?? null;
}
