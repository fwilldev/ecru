/**
 * Engine trainers in the LoRA wizard: a package that runs engines (RunPod, local ai-toolkit) offers
 * one trainer per engine architecture; the user picks a base model and Ecru finds the trainers of
 * that package that train its architecture and take its source form.
 */
import type { BaseModel, TrainerInfo } from "../core";

export interface EngineGroup {
  provider: string;
  providerName: string;
  local: boolean;
}

/** Packages that offer engine trainers, in list order. */
export function engineGroups(trainers: TrainerInfo[]): EngineGroup[] {
  const out: EngineGroup[] = [];
  for (const t of trainers)
    if (t.spec.engine && !out.some((g) => g.provider === t.provider))
      out.push({ provider: t.provider, providerName: t.providerName, local: !!t.local });
  return out;
}

export type BaseProblem = "arch" | "needsRepo" | "needsFile" | "localDownload" | "podLocalFile";

/** Why a base model cannot feed a trainer, as an i18n key under `baseModels.problem`, or null. */
export function baseProblem(t: TrainerInfo, base: BaseModel): BaseProblem | null {
  if (t.spec.arch !== base.arch) return "arch";
  const sources = t.spec.sources ?? ["hf_repo"];
  const kind = base.source.kind === "hf_repo" ? "hf_repo" : "file";
  if (!sources.includes(kind) && !(kind === "hf_repo" && t.spec.repo_file))
    return kind === "file" ? "needsRepo" : "needsFile";
  if (t.local && (base.source.kind === "hf_file" || base.source.kind === "url"))
    return "localDownload";
  if (!t.local && base.source.kind === "file") return "podLocalFile";
  return null;
}

/** The group's trainers for a base model: usable ones first, the base's variant preferred. */
export function trainersFor(
  trainers: TrainerInfo[],
  provider: string,
  base: BaseModel,
): TrainerInfo[] {
  return trainers
    .filter((t) => t.provider === provider && t.spec.engine && t.spec.arch === base.arch)
    .filter((t) => !t.spec.variant || t.spec.variant === base.variant)
    .sort(
      (a, b) =>
        Number(!!baseProblem(a, base)) - Number(!!baseProblem(b, base)) ||
        Number((b.spec.variant ?? null) === (base.variant ?? null)) -
          Number((a.spec.variant ?? null) === (base.variant ?? null)),
    );
}

/** Architectures a group can train (for the base model picker). */
export const groupArchs = (trainers: TrainerInfo[], provider: string) =>
  new Set(trainers.filter((t) => t.provider === provider && t.spec.engine).map((t) => t.spec.arch));

/** A short label of a source for lists. */
export function sourceLabel(s: BaseModel["source"]): string {
  switch (s.kind) {
    case "hf_repo":
      return s.repo;
    case "hf_file":
      return `${s.repo}/${s.file.split("/").pop() ?? s.file}`;
    case "url":
      return s.url.replace(/^https?:\/\//, "").slice(0, 60);
    case "file":
      return s.path.split(/[/\\]/).pop() ?? s.path;
  }
}
