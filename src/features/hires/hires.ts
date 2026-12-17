/**
 * Hires: any image in, a sharper and larger image out (upscale, then a low-denoise refine pass). The
 * generator and the refiner are chosen apart, so a Nano Banana or imported picture can be refined by a
 * local ComfyUI template or a cloud image-to-image model. Every entry point (asset menu, Tools, chat,
 * Composer follow-up) builds its steps here and runs them as a chain; docs/hires.md.
 */
import { buildInput, type Values } from "../../catalog/input";
import { estimateCost } from "../../catalog/price";
import {
  denoiseValue,
  maxHeight,
  optionMp,
  refinerFits,
  refinerOf,
  sizeFor,
  type Fit,
} from "../../catalog/refiner";
import type { CatalogModel } from "../../catalog/types";
import { composeHires, type Graph } from "../../catalog/workflow";
import type { ChainStep } from "../../core";
import { offerKey } from "../../data/catalog";
import { loraRef } from "../../loras/loras";
import { toolInput } from "../tools/tools";

export interface HiresLora {
  id: string;
  name: string;
  scale: number;
}

export interface HiresSettings {
  /**
   * `offerKey` of the refiner (a ComfyUI hires template or a cloud refiner); "" = upscale only, null =
   * automatic; `generator` = an edit with the source's own model, `gen:<offerKey>` = with that model.
   */
  refiner: string | null;
  /** Upscale before a cloud refiner, or alone: `local` (bundled Real-ESRGAN), an upscaler's `offerKey`, `none`. */
  upscaler: string;
  /** Upscale model file of a ComfyUI hires template; "" = the template's default. */
  upscaleModel: string;
  height: number;
  /** null = the refiner family's default. */
  denoise: number | null;
  steps: number | null;
  /** Empty: the source's own prompt, or a description plus the neutral prompt. */
  prompt: string;
  loras: HiresLora[];
  /** Generator refine: the edit instruction; "" = `GENERATOR_PROMPT`. */
  genPrompt?: string;
}

export const GENERATOR = "generator";
export const GEN_PREFIX = "gen:";
export const GENERATOR_PROMPT =
  "Keep the image identical: same composition, face, expression, pose, colours and lighting. Only add natural fine detail: skin texture and pores, individual hair strands, fabric texture. Do not add or remove anything.";
export const isGenerator = (refiner: string | null) =>
  refiner === GENERATOR || !!refiner?.startsWith(GEN_PREFIX);

export const HEIGHTS = { fast: 1728, standard: 2304 } as const;
export const DENOISE = { min: 0.1, max: 0.35 } as const;
export const NEUTRAL_PROMPT = "natural photo, sharp focus";
export const LOCAL_UPSCALE = "local";
export const NO_UPSCALE = "none";
export const LOCAL_UPSCALE_OP = "local_upscale";
/** app.db: the last hires values (JSON) and the Composer toggle. */
export const SETTING_HIRES = "hires.settings";
export const SETTING_HIRES_COMPOSER = "hires.composer";

export const DEFAULT_HIRES: HiresSettings = {
  refiner: null,
  upscaler: LOCAL_UPSCALE,
  upscaleModel: "",
  height: HEIGHTS.standard,
  denoise: null,
  steps: null,
  prompt: "",
  loras: [],
};

export function readSettings(raw: string | undefined): HiresSettings {
  try {
    const v = JSON.parse(raw ?? "null") as Partial<HiresSettings> | null;
    return v && typeof v === "object" ? { ...DEFAULT_HIRES, ...v } : DEFAULT_HIRES;
  } catch {
    return DEFAULT_HIRES;
  }
}

const isLocalHires = (m: CatalogModel) => !!m.workflow && m.tasks.includes("hires");

export interface RefinerChoice {
  model: CatalogModel;
  local: boolean;
  oneCall: boolean;
  /** `small`: the output cannot reach the target; the run clamps the height to `max`. */
  fit: Fit;
  max?: number;
}

const FIT_ORDER: Record<Fit, number> = { fits: 0, unknown: 1, small: 2 };

/** Local hires templates first, then cloud refiners (reaching the target, unknown, smaller). */
export function refiners(catalog: CatalogModel[], w: number, h: number): RefinerChoice[] {
  const local = catalog
    .filter(isLocalHires)
    .map((model) => ({ model, local: true, oneCall: false, fit: "fits" as Fit }));
  const cloud = catalog
    .flatMap((model): RefinerChoice[] => {
      if (model.workflow) return [];
      const r = refinerOf(model);
      if (!r) return [];
      const fit = r.oneCall ? "unknown" : refinerFits(r, w, h);
      return [
        {
          model,
          local: false,
          oneCall: r.oneCall,
          fit,
          ...(fit === "small" ? { max: maxHeight(r, w, h) } : {}),
        },
      ];
    })
    .sort((a, b) => FIT_ORDER[a.fit] - FIT_ORDER[b.fit]);
  return [...local, ...cloud];
}

/** An image edit model without a strength control (Nano Banana, GPT Image, Seedream, …). */
export const editsImages = (m: CatalogModel) =>
  m.modality === "image" && !m.workflow && m.tasks.includes("edit") && !!m.media.images?.length;

/** Models a generator refine can use: edit models without a denoise/strength control. */
export const generatorModels = (catalog: CatalogModel[]) =>
  catalog.filter((m) => editsImages(m) && !refinerOf(m));

/** The edit model of a generator refine: the source's own generator, or the chosen one. */
export function generatorOf(
  refiner: string | null,
  src: { generator?: string },
  catalog: CatalogModel[],
): CatalogModel | undefined {
  const key = refiner === GENERATOR ? src.generator : refiner?.slice(GEN_PREFIX.length);
  const m = key ? catalog.find((x) => offerKey(x) === key) : undefined;
  return m && editsImages(m) ? m : undefined;
}

/** Upscalers that take an image (cloud models and the ComfyUI SeedVR2 template). */
export const upscalers = (catalog: CatalogModel[]) =>
  catalog.filter((m) => m.tasks.includes("upscale") && !!m.media.images?.length);

const FAMILY_DENOISE: [RegExp, number][] = [
  [/krea[-_ ]?2|krea\/2/i, 0.12],
  [/z-image|zimage/i, 0.2],
  [/qwen/i, 0.2],
  [/sdxl|juggernaut/i, 0.3],
  [/flux/i, 0.25],
];

/** The refiner's default denoise: the template's, else by family (Krea 2 0.12 … SDXL 0.3), else 0.2. */
export function familyDenoise(m: CatalogModel | undefined): number {
  const own = m?.extra.denoise?.default;
  if (typeof own === "number") return own;
  const name = m ? `${m.family ?? ""} ${m.model} ${m.name}` : "";
  return FAMILY_DENOISE.find(([re]) => re.test(name))?.[1] ?? 0.2;
}

/** The family's hires template for a ComfyUI t2i template (same `family` as its LoRA filter). */
export function hiresTemplateFor(catalog: CatalogModel[], m: CatalogModel | undefined) {
  if (!m?.workflow || !m.tasks.includes("t2i")) return undefined;
  const fam = m.workflow.lora?.families[0] ?? m.family;
  return catalog.find(
    (x) =>
      isLocalHires(x) &&
      x.provider === m.provider &&
      (x.workflow?.lora?.families[0] ?? x.family) === fam,
  );
}

/** The refiner a new hires run starts with: the saved one, a same-family template, any template, a cloud refiner. */
export function defaultRefiner(
  catalog: CatalogModel[],
  saved: string | null,
  family: string | undefined,
  w: number,
  h: number,
): string {
  const list = refiners(catalog, w, h);
  if (saved === "" || (saved && isGenerator(saved))) return saved;
  if (saved && list.some((r) => offerKey(r.model) === saved)) return saved;
  const pick =
    list.find((r) => r.local && family && r.model.workflow?.lora?.families.includes(family)) ??
    list.find((r) => r.local) ??
    list.find((r) => r.fit === "fits") ??
    list.find((r) => r.fit === "unknown") ??
    list[0];
  return pick ? offerKey(pick.model) : "";
}

/** Settings with an automatic refiner resolved for this source. */
export function resolved(
  s: HiresSettings,
  catalog: CatalogModel[],
  src: { width: number; height: number; generator?: string },
  family?: string,
): HiresSettings & { refiner: string } {
  const [w, h] = targetSize(src.width, src.height, s.height);
  // A remembered generator refine needs an edit model for this source, else the automatic choice.
  const saved = isGenerator(s.refiner) && !generatorOf(s.refiner, src, catalog) ? null : s.refiner;
  return { ...s, refiner: defaultRefiner(catalog, saved, family, w, h) };
}

const r16 = (v: number) => Math.max(16, Math.round(v / 16) * 16);

/** Output size for `height`, keeping the source ratio on a 16 px grid. */
export function targetSize(w: number, h: number, height: number): [number, number] {
  if (!w || !h) return [0, r16(height)];
  return [r16((w * height) / h), r16(height)];
}

export interface HiresSource {
  id: string;
  width: number;
  height: number;
  /** The generation's prompt; empty for imports and foreign pictures. */
  prompt: string;
  loras: HiresLora[];
  /** `offerKey` of the model that made it (generator refine). */
  generator?: string;
}

const MAX_PROMPT = 600;

/** The refine prompt: the user's, else the source's own (shortened), else a description + the neutral one. */
export function hiresPrompt(s: HiresSettings, src: HiresSource, description?: string | null) {
  const own = s.prompt.trim() || src.prompt.trim();
  if (own) return own.length > MAX_PROMPT ? `${own.slice(0, MAX_PROMPT).trimEnd()}…` : own;
  const d = description?.trim().replace(/[.\s]+$/, "");
  return d ? `${d}, ${NEUTRAL_PROMPT}` : NEUTRAL_PROMPT;
}

/** The LoRAs of the refine pass: the chosen ones, else those of the source generation. */
export const hiresLoras = (s: HiresSettings, src: HiresSource) =>
  s.loras.length ? s.loras : src.loras.filter((l) => l.id);

const PLACEHOLDER = "@hires-source";
const FACTOR = /^(upscale_)?(scale|factor)(_?factor|_by)?$/;

/** A numeric scale/factor field of an upscaler set to reach `height`. */
function factorValues(m: CatalogModel, src: HiresSource, height: number): Values {
  const factor = src.height ? height / src.height : 2;
  for (const [field, spec] of Object.entries(m.extra)) {
    if (!FACTOR.test(field) || (spec.type !== "number" && spec.type !== "integer")) continue;
    const v = Math.min(spec.maximum ?? 8, Math.max(spec.minimum ?? 1, factor));
    return { [field]: spec.type === "integer" ? Math.ceil(v) : Math.round(v * 100) / 100 };
  }
  return {};
}

/** Size controls of an image-to-image refiner: the one reaching the target, `auto`, or left out. */
export function sizeInput(m: CatalogModel, input: Record<string, unknown>, w: number, h: number) {
  const fit = sizeFor(m, w, h);
  for (const c of m.controls) {
    if ((c.kind !== "resolution" && c.kind !== "aspect_ratio") || !c.field) continue;
    if (fit && fit[0] === c.field) input[c.field] = fit[1];
    else if (c.options.includes("auto")) input[c.field] = "auto";
    // Left out, an image-to-image run keeps the source size; undefined drops it from the JSON.
    else if (!m.required?.includes(c.field)) input[c.field] = undefined;
  }
}

/** Width/height fields of a refiner (Civitai variants) set to the target. */
function sideInput(m: CatalogModel, input: Record<string, unknown>, w: number, h: number) {
  const width = m.extra.width;
  const height = m.extra.height;
  if (!w || !width || !height) return;
  input.width = Math.min(width.maximum ?? w, w);
  input.height = Math.min(height.maximum ?? h, h);
}

/** The largest size tier of an edit model, and the ratio option nearest the source (or `auto`). */
function largestValues(m: CatalogModel, src: { width: number; height: number }): Values {
  const v: Values = {};
  for (const c of m.controls) {
    if (!c.field) continue;
    if (c.kind === "resolution") {
      const best = [...c.options]
        .map((o) => [o, optionMp(o)?.mp ?? -1] as const)
        .sort((a, b) => b[1] - a[1])[0];
      if (best && best[1] > 0) v[c.field] = best[0];
    } else if (c.kind === "aspect_ratio") {
      if (c.options.includes("auto")) v[c.field] = "auto";
      else if (src.width && src.height) {
        const want = Math.log(src.width / src.height);
        const ratio = (o: string) => {
          const r = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(o);
          return r ? Math.log(Number(r[1]) / Number(r[2])) : NaN;
        };
        const near = c.options
          .filter((o) => Number.isFinite(ratio(o)))
          .sort((a, b) => Math.abs(ratio(a) - want) - Math.abs(ratio(b) - want))[0];
        if (near) v[c.field] = near;
      }
    }
  }
  return v;
}

/** The target height a refiner can reach: the asked one, or its maximum (never failing silently). */
export function reachableHeight(
  refiner: CatalogModel | undefined,
  src: { width: number; height: number },
  height: number,
): number {
  const r = refiner && !refiner.workflow ? refinerOf(refiner) : null;
  if (!r || r.oneCall || !src.width || !src.height) return height;
  const [w, h] = targetSize(src.width, src.height, height);
  return refinerFits(r, w, h) === "small" ? Math.min(height, maxHeight(r, w, h)) : height;
}

const withSource = (input: Record<string, unknown>, ref: string) =>
  JSON.parse(JSON.stringify(input).replaceAll(`{{asset:${PLACEHOLDER}}}`, ref)) as Record<
    string,
    unknown
  >;

export type PlanError = "refiner" | "upscaler" | "nothing" | "generator";
export type HiresPlan = { steps: ChainStep[]; total: number | null } | { error: PlanError };

/** Values of a local hires template for this run (size, denoise, steps, upscale model). */
export function templateValues(m: CatalogModel, s: HiresSettings, w: number, h: number): Values {
  const v: Values = { height: h, width: w, denoise: s.denoise ?? familyDenoise(m) };
  if (s.steps) v.steps = s.steps;
  if (s.upscaleModel && m.extra.upscale_model?.enum?.includes(s.upscaleModel))
    v.upscale_model = s.upscaleModel;
  return v;
}

/** The chain steps of one hires run on `src`. */
export function hiresSteps(
  src: HiresSource,
  s: HiresSettings,
  catalog: CatalogModel[],
  prompt: string,
): HiresPlan {
  if (isGenerator(s.refiner)) {
    const g = generatorOf(s.refiner, src, catalog);
    if (!g) return { error: "generator" };
    const slot = g.media.images?.[0];
    const input = buildInput(g, {
      prompt: s.genPrompt?.trim() || GENERATOR_PROMPT,
      values: largestValues(g, src),
      snippets: [],
      images: slot ? [{ assetId: src.id, role: "reference", field: slot.field }] : [],
      videos: [],
      loras: [],
    });
    const est = estimateCost(g, input, 1)?.totalUsd ?? null;
    const step: ChainStep = {
      label: g.name,
      kind: "generate",
      provider: g.provider,
      model: g.model,
      input,
      roles: slot ? { [slot.field]: "reference" } : {},
      estimatedCostUsd: est,
    };
    return { steps: [step], total: est };
  }
  const refiner = s.refiner ? catalog.find((m) => offerKey(m) === s.refiner) : undefined;
  if (s.refiner && !refiner) return { error: "refiner" };
  const [w, h] = targetSize(src.width, src.height, reachableHeight(refiner, src, s.height));
  const loras = hiresLoras(s, src).map((l) => ({ ref: loraRef(l.id), scale: l.scale }));
  const steps: ChainStep[] = [];
  let total: number | null = 0;
  const add = (step: ChainStep, m?: CatalogModel) => {
    const est = m ? (estimateCost(m, step.input, 1)?.totalUsd ?? null) : 0;
    total = total === null || est === null ? null : total + est;
    steps.push({ ...step, estimatedCostUsd: est });
  };

  if (refiner && isLocalHires(refiner)) {
    const field = Object.keys(refiner.workflow?.media ?? {})[0] ?? "image";
    const input = buildInput(refiner, {
      prompt,
      values: templateValues(refiner, s, w, h),
      snippets: [],
      images: [{ assetId: src.id, role: "reference", field }],
      videos: [],
      loras: refiner.lora ? loras : [],
    });
    add(
      {
        label: refiner.name,
        kind: "generate",
        provider: refiner.provider,
        model: refiner.model,
        input,
        roles: { [field]: "reference" },
      },
      refiner,
    );
    return { steps, total };
  }

  const r = refiner ? refinerOf(refiner) : null;
  if (refiner && !r) return { error: "refiner" };
  if (!r?.oneCall && s.upscaler !== NO_UPSCALE) {
    if (s.upscaler === LOCAL_UPSCALE) {
      add({
        label: "Local upscale",
        kind: "edit",
        op: LOCAL_UPSCALE_OP,
        input: { asset_id: src.id, height: h },
      });
    } else {
      const u = catalog.find((m) => offerKey(m) === s.upscaler);
      if (!u) return { error: "upscaler" };
      const tier = sizeFor(u, w, h);
      const values = u.workflow
        ? { height: h, width: w }
        : { ...factorValues(u, src, h), ...(tier ? { [tier[0]]: tier[1] } : {}) };
      const input = toolInput(u, [src.id], values);
      const field = u.media.images?.[0]?.field ?? "image";
      add(
        {
          label: u.name,
          kind: "generate",
          provider: u.provider,
          model: u.model,
          input,
          roles: { [field]: "reference" },
        },
        u,
      );
    }
  }
  if (!refiner || !r) return steps.length ? { steps, total } : { error: "nothing" };

  const slot = refiner.media.images?.[0];
  const values: Values = { [r.field]: denoiseValue(r, s.denoise ?? familyDenoise(refiner)) };
  if (s.steps && "num_inference_steps" in refiner.extra) values.num_inference_steps = s.steps;
  const built = buildInput(refiner, {
    prompt,
    values: r.oneCall ? { ...values, ...factorValues(refiner, src, h) } : values,
    snippets: [],
    images: slot ? [{ assetId: PLACEHOLDER, role: "reference", field: slot.field }] : [],
    videos: [],
    loras: refiner.lora ? loras.slice(0, refiner.lora.max) : [],
  });
  sizeInput(refiner, built, w, h);
  sideInput(refiner, built, w, h);
  const source = steps.length ? `{{step:${steps.length}}}` : `{{asset:${src.id}}}`;
  add(
    {
      label: refiner.name,
      kind: "generate",
      provider: refiner.provider,
      model: refiner.model,
      input: withSource(built, source),
      roles: slot ? { [slot.field]: "reference" } : {},
    },
    refiner,
  );
  return { steps, total };
}

/**
 * The Composer's ComfyUI t2i job with the family's hires pass in the same graph, or null when the
 * model has no hires template (then the hires runs as a follow-up chain on the result).
 */
export function inGraphHires(
  catalog: CatalogModel[],
  model: CatalogModel,
  input: Record<string, unknown>,
  values: Values,
  s: HiresSettings,
  prompt: string,
  loras: { ref: string; scale: number }[],
): Graph | null {
  const hires = hiresTemplateFor(catalog, model);
  const refiner = s.refiner ? catalog.find((m) => offerKey(m) === s.refiner) : undefined;
  if (s.refiner === "" || isGenerator(s.refiner) || !hires?.workflow || !model.workflow)
    return null;
  if (refiner && !isLocalHires(refiner)) return null;
  const ratio = String(values.aspect_ratio ?? "");
  const opts = model.workflow.inputs.aspect_ratio?.options;
  const [sw, sh] = opts?.[ratio] ?? Object.values(opts ?? {})[0] ?? [1, 1];
  const [w, h] = targetSize(sw, sh, s.height);
  // Same model files as the generation, so the shared loaders merge into one.
  const shared = Object.fromEntries(
    Object.entries(values).filter(
      ([k]) => k in hires.extra && /^(ckpt|unet|clip|vae)_name\d*$|^weight_dtype$/.test(k),
    ),
  );
  const field = Object.keys(hires.workflow.media)[0] ?? "image";
  const node = hires.workflow.media[field]?.to.split(".")[0] ?? "";
  const second = buildInput(hires, {
    prompt: s.prompt.trim() || prompt,
    values: { ...shared, ...templateValues(hires, s, w, h) },
    snippets: [],
    images: [{ assetId: PLACEHOLDER, role: "reference", field }],
    videos: [],
    loras: s.loras.length ? s.loras.map((l) => ({ ref: loraRef(l.id), scale: l.scale })) : loras,
  }) as Graph;
  return composeHires(input as Graph, second, node);
}

/**
 * Values of one refine step on `src` without a chain (chat plan steps): the template's size, denoise
 * and steps, or the refiner's strength field (and factor for one-call upscalers).
 */
export function refineValues(m: CatalogModel, s: HiresSettings, src: HiresSource): Values {
  const [w, h] = targetSize(src.width, src.height, reachableHeight(m, src, s.height));
  if (isLocalHires(m)) return templateValues(m, s, w, h);
  const r = refinerOf(m);
  // No strength control: an edit at the largest tier (generator refine).
  if (!r) return editsImages(m) ? largestValues(m, src) : {};
  const v: Values = { [r.field]: denoiseValue(r, s.denoise ?? familyDenoise(m)) };
  const size = sizeFor(m, w, h);
  if (size) v[size[0]] = size[1];
  return r.oneCall ? { ...v, ...factorValues(m, src, h) } : v;
}
