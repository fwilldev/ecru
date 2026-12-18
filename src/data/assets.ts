import { buildInput, defaultValues, type ComposeRequest } from "../catalog/input";
import { estimateCost } from "../catalog/price";
import type { CatalogModel, ContentLevel, ImageRole, Task } from "../catalog/types";
import { CAMERA_PRESETS, FILTER_PRESETS, SAMPLE_CATALOG, STYLE_PRESETS } from "./catalog";

export type AssetKind = "image" | "video" | "svg";
export type AssetStatus = "done" | "running" | "failed";
export type Ratio = "16x9" | "9x16" | "1x1" | "3x4";

export interface AssetRef {
  assetId: string;
  role: ImageRole;
  field: string;
}

/** Tag of the crops and masks the editor uploads for an AI run: hidden from the library grid and the
 * Studio, still in the activity log and the lineage view. */
export const EDITOR_INPUT_TAG = "editor-input";
export const isEditorInput = (a: { tags: string[] }) => a.tags.includes(EDITOR_INPUT_TAG);

export interface Asset {
  id: string;
  kind: AssetKind;
  status: AssetStatus;
  createdAt: number;
  provider: string;
  model: string;
  modelName: string;
  task: Task | "import" | "extract";
  content: ContentLevel;
  prompt: string;
  negative?: string;
  presets: string[];
  /** `id`: the library entry (live jobs); sample assets have only a name. */
  loras: { id?: string; name: string; scale: number }[];
  input: Record<string, unknown>;
  refs: AssetRef[];
  width: number;
  height: number;
  duration?: number;
  fps?: number;
  cost: number;
  seed?: number;
  jobId: string;
  jobSeconds: number;
  /** Placeholder art: theme + ratio pick the bundled file. */
  theme: string;
  ratio: Ratio;
  file: { size: number; format: string; hash: string; path: string };
  /** 0…1 while running, when the source reports a real number. */
  progress?: number;
  error?: string;
  rating: number;
  tags: string[];
  collections: string[];
  /** Router `description` (PATCH); searched like the prompt. */
  notes?: string;
  /** Router review gate: draft (default), approved, rejected. */
  reviewStatus?: "draft" | "approved" | "rejected";
  /** Router assets: `media://` URLs. Sample assets use the bundled placeholder art instead. */
  media?: { thumb: string; full: string; video?: string };
  /** Exact width / height when known; cards and tiles use it instead of `ratio`. */
  aspect?: number;
  /** While running: step / queue line from the core, else the router's last status text. */
  progressText?: string;
  retryable?: boolean;
  /** The provider reported no USD cost (yet): `cost` is Ecru's estimate. */
  costEstimated?: boolean;
  /** The MCP client that started the job (Ecru's MCP server). */
  via?: string;
}

export const RATIO_VALUE: Record<Ratio, number> = {
  "16x9": 16 / 9,
  "9x16": 9 / 16,
  "1x1": 1,
  "3x4": 3 / 4,
};

const THEMES = [
  "portrait-neon",
  "portrait-red",
  "city-neon",
  "city-dusk",
  "texture-ice",
  "product-cream",
  "product-amber",
  "landscape-teal",
  "landscape-ice",
  "abstract-amber",
];
/** Themes with a bundled clip, and that clip's aspect ratio. */
const VIDEO_THEMES: Record<string, Ratio> = {
  "city-dusk": "16x9",
  "city-neon": "16x9",
  "landscape-teal": "16x9",
  "portrait-neon": "9x16",
};

export function mediaOf(a: Pick<Asset, "theme" | "ratio" | "kind" | "media">) {
  if (a.media) return a.media;
  const name = `${a.theme}-${a.ratio}`;
  return {
    thumb: `/sample/thumb/${name}.webp`,
    full: `/sample/img/${name}.webp`,
    video: a.kind === "video" ? `/sample/video/${name}.mp4` : undefined,
  };
}

export function ratioOf(aspect: unknown): Ratio {
  if (aspect === "9:16") return "9x16";
  if (aspect === "1:1") return "1x1";
  if (aspect === "3:4") return "3x4";
  return "16x9";
}

/** Video placeholders exist only for some themes and two ratios; keep the source theme when it fits. */
export function videoTheme(preferred: string, ratio: Ratio, rnd: () => number) {
  const want: Ratio = ratio === "9x16" ? "9x16" : "16x9";
  if (VIDEO_THEMES[preferred] === want) return { theme: preferred, ratio: want };
  const keys = Object.keys(VIDEO_THEMES).filter((k) => VIDEO_THEMES[k] === want);
  return { theme: keys[Math.floor(rnd() * keys.length)] ?? "city-dusk", ratio: want };
}

export function pixelSize(ratio: Ratio, long: number) {
  const r = RATIO_VALUE[ratio];
  return r >= 1
    ? { width: long, height: Math.round(long / r) }
    : { width: Math.round(long * r), height: long };
}

const LONG_SIDE: Record<string, number> = {
  "1K": 1024,
  "2K": 2048,
  "4K": 4096,
  "480p": 854,
  "720p": 1280,
  "768p": 1366,
  "1080p": 1920,
};

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hex = (rnd: () => number, n: number) =>
  Array.from({ length: n }, () => Math.floor(rnd() * 16).toString(16)).join("");

const PROMPTS: Record<string, string[]> = {
  portrait: [
    "Close portrait of a courier under a flickering neon sign, rain on the visor, rim light from the left.",
    "Profile of a woman in a dark trench coat, magenta haze, shallow depth of field, 85 mm.",
    "Studio portrait with a single hard key light, deep shadows, grain like expired film stock.",
  ],
  city: [
    "Skyline at dusk seen from a rooftop, warm windows against a violet sky, light fog.",
    "Wet street between towers at night, neon reflections pooling on asphalt, steam from a grate.",
    "Slow push-in over a dense city block, lights flickering on one by one.",
  ],
  texture: [
    "Rain streaks on cold glass, blue hour, abstract and soft, macro lens.",
    "Diagonal sleet over a dark window, backlit, fine texture for a style reference.",
  ],
  product: [
    "Amber glass bottle on a stone plinth, soft top light, long shadow, clean backdrop.",
    "Minimal perfume flacon on cream paper, morning light, editorial still life.",
  ],
  landscape: [
    "Layered mountain ridges in teal mist, pale moon, quiet and wide.",
    "Cold valley at first light, ridges fading into haze, small bright moon.",
  ],
  abstract: [
    "Soft amber light leaks, blurred bokeh, warm glow for a title background.",
    "Out-of-focus city lights melting into warm color fields.",
  ],
};

const TAGS = ["hero", "night", "rain", "portrait", "wide", "product", "selects", "draft"];
const COLLECTIONS = ["Night Shift", "Selects", "Lookbook SS27", "Product tests"];

function offersFor(task: Task, catalog: CatalogModel[]) {
  return catalog.filter((m) => m.tasks.includes(task));
}

export interface NewAsset {
  model: CatalogModel;
  task: Task;
  request: ComposeRequest;
  refs: AssetRef[];
  theme: string;
  createdAt: number;
  id: string;
  seed: number;
  rnd: () => number;
  loraNames?: string[];
  /** Used when the model has no aspect ratio control, e.g. upscalers keep the source ratio. */
  ratio?: Ratio;
}

/** Turns a composed request into an asset record, shared by sample data and the Generate button. */
export function makeAsset({
  model,
  task,
  request,
  refs,
  theme,
  createdAt,
  id,
  seed,
  rnd,
  loraNames = [],
  ratio: sourceRatio,
}: NewAsset): Asset {
  const values = { ...defaultValues(model), ...request.values };
  const input = buildInput(model, { ...request, values });
  const kind = model.modality === "video" ? "video" : "image";
  const aspect = model.controls.find((c) => c.kind === "aspect_ratio");
  let ratio = aspect ? ratioOf(values[aspect.field]) : (sourceRatio ?? "16x9");
  let th = theme;
  if (kind === "video") {
    // Clips exist in 16:9 and 9:16 only; record the ratio the placeholder actually has.
    ({ theme: th, ratio } = videoTheme(theme, ratio, rnd));
    if (aspect) input[aspect.field] = ratio.replace("x", ":");
  }
  const res = model.controls.find((c) => c.kind === "resolution");
  const resValue = res ? String(values[res.field]) : "";
  const upscale = resValue === "2x" || resValue === "4x";
  const long = LONG_SIDE[resValue] ?? (upscale ? (resValue === "2x" ? 4096 : 8192) : 1536);
  const dur = model.controls.find((c) => c.kind === "duration");
  const duration = kind === "video" && dur ? Number(values[dur.field]) : undefined;
  const est = estimateCost(model, { count: 1, duration });
  const size = pixelSize(ratio, long);
  const bytes =
    kind === "video"
      ? Math.round((duration ?? 5) * 1_600_000 * (long / 1920))
      : Math.round(size.width * size.height * 0.42);
  const ext = kind === "video" ? "mp4" : "png";
  const day = new Date(createdAt);
  const month = String(day.getMonth() + 1).padStart(2, "0");
  return {
    id,
    kind,
    status: "done",
    createdAt,
    provider: model.provider,
    model: model.model,
    modelName: model.name,
    task,
    content: model.content,
    prompt: request.prompt,
    negative: typeof values.negative_prompt === "string" ? values.negative_prompt : undefined,
    presets: [request.camera, ...request.snippets].filter((p): p is string => !!p),
    loras: request.loras.map((l, i) => ({ name: loraNames[i] ?? l.ref, scale: l.scale })),
    input,
    refs,
    ...size,
    duration,
    fps: kind === "video" ? 24 : undefined,
    cost: est?.totalUsd ?? 0,
    seed: typeof input.seed === "number" ? input.seed : seed,
    jobId: `job_${hex(rnd, 10)}`,
    jobSeconds: kind === "video" ? 60 + Math.round(rnd() * 140) : 6 + Math.round(rnd() * 20),
    theme: th,
    ratio,
    file: {
      size: bytes,
      format: kind === "video" ? "MP4 · H.264" : "PNG",
      hash: `sha256:${hex(rnd, 64)}`,
      path: `~/Ecru/assets/${day.getFullYear()}/${month}/${id}.${ext}`,
    },
    rating: 0,
    tags: [],
    collections: [],
  };
}

export const newAssetId = (rnd: () => number) => `ast_${hex(rnd, 8)}`;

/** Local derivations (frame extraction, imports) that never hit a provider. */
export function localAsset(
  base: Pick<Asset, "id" | "createdAt" | "theme" | "ratio" | "refs" | "prompt">,
  task: "extract" | "import",
  modelName: string,
  rnd: () => number,
): Asset {
  const size = pixelSize(base.ratio, 1920);
  return {
    ...base,
    ...size,
    kind: "image",
    status: "done",
    provider: "local",
    model: task === "extract" ? "ffmpeg/extract_frame" : "import",
    modelName,
    task,
    content: "filtered",
    presets: [],
    loras: [],
    input: task === "extract" ? { asset: `{{asset:${base.refs[0]?.assetId}}}`, at: "last" } : {},
    cost: 0,
    jobId: `job_${hex(rnd, 10)}`,
    jobSeconds: 1,
    file: {
      size: Math.round(size.width * size.height * 0.42),
      format: "PNG",
      hash: `sha256:${hex(rnd, 64)}`,
      path: `~/Ecru/assets/${base.id}.png`,
    },
    rating: 0,
    tags: [],
    collections: [],
  };
}

const pick = <T>(rnd: () => number, list: readonly T[]): T =>
  list[Math.floor(rnd() * list.length)] as T;

/**
 * Deterministic sample project: chains of edits, image-to-video, style references and frame
 * extractions over a few sessions, ending now. The last two are running, one is failed.
 */
export function sampleAssets(
  count = 52,
  seed = 7,
  now = Date.now(),
  catalog = SAMPLE_CATALOG,
  /** Share of assets generated in parallel batches; higher fills more lanes. */
  batch = 0.12,
): Asset[] {
  const rnd = rng(seed);
  const list: Asset[] = [];
  let t = 0;
  for (let i = 0; i < count; i++) {
    // Mostly a few minutes apart, sometimes a batch, sometimes a new session hours later.
    const roll = rnd();
    t +=
      roll < 0.08
        ? (2 + rnd() * 16) * 3_600_000
        : roll < 0.08 + batch
          ? 15_000
          : (1.5 + rnd() * 4) * 60_000;
    const done = list.filter((a) => a.status === "done");
    const recent = done.slice(-8);
    const parent = recent.length && rnd() < 0.62 ? pick(rnd, recent) : undefined;
    const id = newAssetId(rnd);
    const createdAt = t;

    if (parent?.kind === "video" && rnd() < 0.5) {
      list.push(
        localAsset(
          {
            id,
            createdAt,
            theme: parent.theme,
            ratio: parent.ratio,
            refs: [{ assetId: parent.id, role: "reference", field: "asset" }],
            prompt: "",
          },
          "extract",
          "Extract frame",
          rnd,
        ),
      );
      continue;
    }

    let task: Task;
    if (!parent) task = rnd() < 0.68 ? "t2i" : "t2v";
    else if (parent.kind === "video") task = "v2v";
    else task = pick(rnd, ["i2v", "i2v", "edit", "upscale"] as Task[]);
    const offers = offersFor(task, catalog);
    const model = pick(rnd, offers);
    const theme = parent?.theme ?? pick(rnd, THEMES);
    const kindWord = theme.split("-")[0] ?? "abstract";
    const prompt = model.tasks.includes("upscale") ? "" : pick(rnd, PROMPTS[kindWord] ?? []);

    const values: ComposeRequest["values"] = {};
    for (const c of model.controls) {
      if (c.kind === "aspect_ratio") values[c.field] = pick(rnd, c.options);
      if (c.kind === "resolution") values[c.field] = pick(rnd, c.options);
      if (c.kind === "duration") values[c.field] = c.options ? pick(rnd, c.options) : c.min + 2;
      if (c.kind === "seed") values[c.field] = Math.floor(rnd() * 999_999);
      if (c.kind === "negative" && rnd() < 0.4) values[c.field] = "blur, text, watermark";
    }
    if (parent && model.modality === "image") {
      const aspect = model.controls.find((c) => c.kind === "aspect_ratio");
      if (aspect) values[aspect.field] = parent.ratio.replace("x", ":");
    }

    const refs: AssetRef[] = [];
    const slots = { images: model.media.images?.[0], videos: model.media.videos?.[0] };
    if (parent && task === "v2v" && slots.videos) {
      refs.push({ assetId: parent.id, role: "reference", field: slots.videos.field });
    } else if (parent && slots.images) {
      const roles = slots.images.roles ?? ["reference"];
      const role = roles.includes("first") ? "first" : "reference";
      refs.push({ assetId: parent.id, role, field: slots.images.field });
      const other = recent.find((a) => a.id !== parent.id && a.kind === "image");
      if (other && roles.includes("last") && rnd() < 0.6)
        refs.push({ assetId: other.id, role: "last", field: slots.images.field });
      else if (other && roles.includes("style") && rnd() < 0.4)
        refs.push({ assetId: other.id, role: "style", field: slots.images.field });
    }

    const camera = model.controls.some((c) => c.kind === "camera")
      ? rnd() < 0.5
        ? pick(rnd, CAMERA_PRESETS)
        : undefined
      : undefined;
    const snippets = [
      ...(rnd() < 0.3 ? [pick(rnd, FILTER_PRESETS)] : []),
      ...(rnd() < 0.3 ? [pick(rnd, STYLE_PRESETS)] : []),
    ];
    const loras =
      model.lora && rnd() < 0.5
        ? [{ ref: "https://huggingface.co/ecru/halation-v2", scale: 0.8 }]
        : [];
    const asset = makeAsset({
      model,
      task,
      request: {
        prompt,
        values,
        camera,
        snippets,
        images: refs.filter((r) => r.field !== slots.videos?.field),
        videos: refs.filter((r) => r.field === slots.videos?.field).map((r) => r.assetId),
        loras,
      },
      refs,
      theme,
      createdAt,
      id,
      seed: Math.floor(rnd() * 999_999),
      rnd,
      loraNames: loras.map(() => "Halation Film v2"),
      ratio: parent?.ratio,
    });
    asset.rating = rnd() < 0.3 ? 1 + Math.floor(rnd() * 5) : 0;
    asset.tags = TAGS.filter(() => rnd() < 0.18);
    asset.collections = rnd() < 0.4 ? [pick(rnd, COLLECTIONS)] : [];
    list.push(asset);
  }

  // Story beats the prototype must show: one failed and one cancelled job, two running ones at the end.
  const failed = list[Math.floor(count * 0.55)];
  if (failed && failed.provider !== "local") {
    failed.status = "failed";
    failed.error = "provider_error · 422: the input image was rejected. Nothing was charged.";
    failed.cost = 0;
  }
  const cancelled = list[Math.floor(count * 0.6)];
  if (cancelled && cancelled.provider !== "local") {
    cancelled.status = "failed";
    cancelled.error = "cancelled";
    cancelled.cost = 0;
  }
  const tail = list.filter((a) => a.provider !== "local").slice(-2);
  tail.forEach((a, i) => {
    a.status = "running";
    a.progress = i === 0 ? 0.42 : 0.78;
  });

  const shift = now - 60_000 - (list.at(-1)?.createdAt ?? 0);
  for (const a of list) a.createdAt += shift;
  return list;
}

/** Drag payload type for assets dragged from the timeline or library into reference slots. */
export const ASSET_MIME = "application/x-ecru-asset";
/** A multi-selection drag: JSON list of asset ids, next to ASSET_MIME with the first one. */
export const ASSETS_MIME = "application/x-ecru-assets";
