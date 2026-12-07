import type { CatalogModel, LoraSupport } from "../catalog/types";
import type { Lora } from "../core";
import { matchLoraFile } from "../catalog/workflow";

/** What the Composer puts into the LoRA item; the core replaces it with what the provider takes. */
export const loraRef = (id: string) => `{{lora:${id}}}`;

/** Why a LoRA cannot be used with a model, or null when it fits. */
export type LoraProblem = "family" | "upload" | "provider" | "noRef" | "server";

/** The file name a library LoRA has (or would have) on a ComfyUI server. */
export function loraFileName(lora: Lora): string {
  if (lora.fileName) return lora.fileName;
  const last = lora.url?.split(/[?#]/)[0]?.split("/").pop();
  return last ? decodeURIComponent(last) : `${lora.name}.safetensors`;
}

/**
 * Compatibility of a library LoRA with a model's `LoraSupport`, checked before the job (handover E:
 * "a clear hint instead of a silent failure"). The base family must be listed (an untagged LoRA or a
 * model without known families passes); the source must be something the provider takes.
 */
export function loraProblem(lora: Lora, model: CatalogModel): LoraProblem | null {
  const s = model.lora;
  if (!s) return "family";
  const fam = normFamily(lora.baseFamily);
  if (fam && s.baseFamilies.length && !s.baseFamilies.some((f) => normFamily(f) === fam))
    return "family";
  if (s.source.includes("server_file")) {
    if (lora.sourceKind === "providerRef")
      return lora.provider === model.provider ? null : "provider";
    if (matchLoraFile(model.workflow?.loraFiles ?? [], loraFileName(lora))) return null;
    return lora.sourceKind === "localFile" && model.workflow?.loraCopy ? null : "server";
  }
  if (s.itemShape === "id_scale" || (s.source.length === 1 && s.source[0] === "provider_id"))
    return lora.sourceKind === "providerRef" && lora.provider === model.provider ? null : "noRef";
  if (lora.sourceKind === "providerRef")
    return lora.provider === model.provider ? null : "provider";
  if (lora.sourceKind === "localFile" && !lora.url && !s.source.includes("provider_upload"))
    return "upload";
  return null;
}

/** Strength range of the model (schema), or a common default. */
export const scaleRange = (s: LoraSupport | undefined) =>
  s?.scale ?? { min: 0, max: 2, default: 1 };

/** Keeps a strength inside the model's range, rounded to 0.05 like the slider. */
export function clampScale(v: number, s: LoraSupport | undefined): number {
  const { min, max } = scaleRange(s);
  const x = Number.isFinite(v) ? v : scaleRange(s).default;
  return Math.round(Math.min(max, Math.max(min, x)) * 100) / 100;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The word (or phrase) appears in the prompt as a whole word, case-insensitively. */
const mentions = (prompt: string, word: string) =>
  new RegExp(`(^|[^\\p{L}\\p{N}_])${escape(word)}($|[^\\p{L}\\p{N}_])`, "iu").test(prompt);

/**
 * Puts missing trigger words in front of the prompt ("w1, w2, prompt"). Idempotent: words that are
 * already in the prompt are not added again.
 */
export function withTriggerWords(prompt: string, words: string[]): string {
  const missing = [...new Set(words.map((w) => w.trim()).filter((w) => w && !mentions(prompt, w)))];
  if (!missing.length) return prompt;
  const rest = prompt.trim();
  return rest ? `${missing.join(", ")}, ${rest}` : missing.join(", ");
}

/** LoRAs of the library that fit the model first, then the others with their problem. */
export function pickable(loras: Lora[], model: CatalogModel) {
  return loras
    .map((l) => ({ lora: l, problem: loraProblem(l, model) }))
    .sort(
      (a, b) => Number(!!a.problem) - Number(!!b.problem) || a.lora.name.localeCompare(b.lora.name),
    );
}

/** Spellings of the same base model seen in packages and on model hubs. */
const ALIASES: Record<string, string> = {
  "sdxl-1.0": "sdxl",
  "sdxl1.0": "sdxl",
  "sdxl 1.0": "sdxl",
  "sd-xl": "sdxl",
  sd15: "sd1.5",
  "sd-1.5": "sd1.5",
  "sd 1.5": "sd1.5",
  "sd_1.5": "sd1.5",
  "flux-1": "flux.1",
  flux1: "flux.1",
  "flux.1-dev": "flux.1",
  "flux-2": "flux.2",
  flux2: "flux.2",
  "wan-2.1": "wan2.1",
  "wan-2.2": "wan2.2",
};

/** Lower-case base family with known aliases folded ("SDXL-1.0" → "sdxl"). */
export const normFamily = (f: string) => {
  const k = f.trim().toLowerCase();
  return ALIASES[k] ?? k;
};

/** Most used base models first; the rest follow alphabetically. */
const COMMON = [
  "flux.1",
  "sdxl",
  "sd1.5",
  "pony",
  "illustrious",
  "z-image",
  "qwen-image",
  "wan2.2",
];
const rank = (f: string) => (COMMON.includes(f) ? COMMON.indexOf(f) : COMMON.length);

/**
 * Base families for the library's family field: LoRA bases of the catalog's models, the families of
 * local (ComfyUI) templates, and `extra` (trainers, engine architectures, families already in the
 * library). Deduplicated after `normFamily`, common ones first.
 */
export function knownFamilies(models: CatalogModel[], extra: string[] = []): string[] {
  const all = [
    ...models.flatMap((m) => m.lora?.baseFamilies ?? []),
    ...models.flatMap((m) => (m.workflow && m.family ? [m.family] : [])),
    ...extra,
  ];
  return [...new Set(all.map(normFamily).filter(Boolean))].sort(
    (a, b) => rank(a) - rank(b) || a.localeCompare(b),
  );
}

/** A LoRA in the Composer: library id, the name for display, strength. */
export interface ComposerLora {
  id: string;
  name: string;
  scale: number;
}

/** LoRAs kept when switching models: compatible ones, at most `max`, strengths clamped. */
export function keepFor(list: ComposerLora[], loras: Lora[], model: CatalogModel): ComposerLora[] {
  if (!model.lora) return [];
  return list
    .filter((c) => {
      const l = loras.find((x) => x.id === c.id);
      return !l || !loraProblem(l, model);
    })
    .slice(0, model.lora.max)
    .map((c) => ({ ...c, scale: clampScale(c.scale, model.lora) }));
}

const mb = new Intl.NumberFormat("en-US", {
  style: "unit",
  unit: "megabyte",
  maximumFractionDigits: 1,
});
const gb = new Intl.NumberFormat("en-US", {
  style: "unit",
  unit: "gigabyte",
  maximumFractionDigits: 2,
});

/** File sizes of LoRA weights (MB below 1 GB, else GB; decimal units like Finder). */
export const formatBytes = (n: number) => (n >= 1e9 ? gb.format(n / 1e9) : mb.format(n / 1e6));
