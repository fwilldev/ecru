/**
 * The LoRA wizard's choices, as pure functions: the base-model list (Civitai names, base-models.yaml),
 * where a trained LoRA runs, the caption style, the ways to train a base and the step presets.
 */
import type { CatalogModel } from "../catalog/types";
import type {
  BaseEntry,
  BaseModel,
  CaptionStyle,
  EnginesInfo,
  TrainerInfo,
  TrainerSpec,
} from "../core";
import { baseProblem, engineGroups, trainersFor, type BaseProblem } from "./engines";
import { normFamily } from "./loras";

/** Architectures an engine trains (pod or local). */
export const trainableArchs = (info: EnginesInfo) =>
  new Set(info.engines.flatMap((e) => e.architectures.map((a) => a.arch)));

/** Provider-hosted trainers (fal) that train exactly this base. */
export const hostedFor = (trainers: TrainerInfo[], base: BaseModel | undefined) =>
  base ? trainers.filter((t) => !t.spec.engine && t.spec.bases?.includes(base.id)) : [];

export interface BaseRow {
  entry: BaseEntry;
  /** The default checkpoint (starter), if the entry names one. */
  base: BaseModel | undefined;
  archName: string | null;
  /** An engine or a hosted trainer trains it. */
  trainable: boolean;
}

/** Rows of the base-model step in base-models.yaml order, image and video apart. */
export function baseRows(
  info: EnginesInfo,
  bases: BaseModel[],
  trainers: TrainerInfo[],
): Record<"image" | "video", BaseRow[]> {
  const archs = trainableArchs(info);
  const rows = info.baseModels.map((entry) => {
    const base = bases.find((b) => b.id === entry.starter);
    return {
      entry,
      base,
      archName: info.architectures.find((a) => a.id === entry.arch)?.name ?? entry.arch,
      trainable: !!entry.arch && (archs.has(entry.arch) || hostedFor(trainers, base).length > 0),
    };
  });
  return {
    image: rows.filter((r) => r.entry.group !== "video"),
    video: rows.filter((r) => r.entry.group === "video"),
  };
}

/**
 * Where a LoRA of this base family runs afterwards: providers whose catalog has a LoRA endpoint of
 * that family, and ComfyUI workflow templates (catalog models with a workflow) by name.
 */
export function runsAt(
  family: string,
  catalog: CatalogModel[],
  providerName: (id: string) => string,
): { providers: string[]; templates: string[] } {
  const fam = normFamily(family);
  const fits = catalog.filter((m) => m.lora?.baseFamilies.some((f) => normFamily(f) === fam));
  return {
    providers: [...new Set(fits.filter((m) => !m.workflow).map((m) => providerName(m.provider)))],
    templates: [...new Set(fits.filter((m) => m.workflow).map((m) => m.name))],
  };
}

/** Caption style of a base: its Civitai name's (Pony, Illustrious, NoobAI: tags), else its architecture's. */
export function captionStyleFor(base: BaseModel | undefined, info: EnginesInfo): CaptionStyle {
  if (!base) return "natural";
  const entry = info.baseModels.find((e) => e.name === base.civitaiBase);
  return (
    entry?.captionStyle ??
    info.architectures.find((a) => a.id === base.arch)?.captionStyle ??
    "natural"
  );
}

/** Training resolution of a base's architecture (sd1.5: 768, the rest 1024). */
export const resolutionFor = (base: BaseModel | undefined, info: EnginesInfo) =>
  info.architectures.find((a) => a.id === base?.arch)?.resolution ?? 1024;

export type TrainKind = "hosted" | "pod" | "local";

export interface TrainOption {
  key: string;
  kind: TrainKind;
  trainer: TrainerInfo;
  /** Why the base cannot feed this trainer, or null. */
  problem: BaseProblem | null;
}

/**
 * Every way to train a base: the provider's own trainer when it hosts exactly this base, a rented
 * GPU and this computer per engine that trains its architecture.
 */
export function trainOptions(trainers: TrainerInfo[], base: BaseModel | undefined): TrainOption[] {
  if (!base) return [];
  const hosted: TrainOption[] = hostedFor(trainers, base).map((t) => ({
    key: `${t.provider}|${t.spec.id}`,
    kind: "hosted",
    trainer: t,
    problem: null,
  }));
  const engines = engineGroups(trainers).flatMap((g) =>
    trainersFor(trainers, g.provider, base).map((t): TrainOption => ({
      key: `${t.provider}|${t.spec.id}`,
      kind: g.local ? "local" : "pod",
      trainer: t,
      problem: baseProblem(t, base),
    })),
  );
  return [...hosted, ...engines];
}

export type Preset = "fast" | "standard" | "thorough";
export const PRESETS: Record<Preset, number> = { fast: 0.6, standard: 1, thorough: 1.6 };

/** Steps of a preset: the trainer's default × factor, in 50s, inside its range. */
export function presetSteps(spec: TrainerSpec, preset: Preset): number | null {
  const s = spec.steps;
  if (!s) return null;
  const want = Math.max(50, Math.round((s.default * PRESETS[preset]) / 50) * 50);
  return Math.min(s.max ?? Infinity, Math.max(s.min ?? 1, want));
}

export type AdvancedField = "steps" | "rank" | "lr" | "resolution";

/** Advanced fields a trainer takes: engines all; a hosted trainer those its request body names. */
export function advancedFields(spec: TrainerSpec): AdvancedField[] {
  if (spec.engine) return ["steps", "rank", "lr", "resolution"];
  const body = JSON.stringify(spec.submit?.body ?? {});
  return [
    ...(spec.steps ? (["steps"] as const) : []),
    ...(["rank", "lr", "resolution"] as const).filter((k) => body.includes(`{{${k}}}`)),
  ];
}
