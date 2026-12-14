/** Pure helpers for Settings › Data (export, import preview, summary). */
import type { DataKindCount, DataProgress } from "../../core";

/** Order of the kinds in the import preview and summary. */
export const KINDS = [
  "media",
  "projects",
  "characters",
  "references",
  "snippets",
  "loras",
  "trainings",
  "chains",
  "templates",
  "brands",
  "fonts",
  "chats",
  "prompts",
  "budgets",
  "settings",
] as const;
export type Kind = (typeof KINDS)[number];

export interface KindRow extends DataKindCount {
  kind: Kind;
}

/** Known kinds with at least one record, in `KINDS` order; `settings` only when they are applied. */
export function kindRows(kinds: Record<string, DataKindCount>, settings = true): KindRow[] {
  return KINDS.filter((k) => settings || k !== "settings").flatMap((kind) => {
    const c = kinds[kind];
    if (!c || c.new + c.present + c.updated + c.renamed === 0) return [];
    return [{ kind, ...c }];
  });
}

/** 0…1 of a progress event. */
export const share = (p: DataProgress | null): number =>
  p && p.total > 0 ? Math.min(1, Math.max(0, p.done / p.total)) : 0;

/** The core marks "made by a newer Ecru" with an `update:` prefix. */
export const isNewerFile = (e: unknown) => String(e).includes("update:");

export const isCancelled = (e: unknown) => String(e).includes("cancelled");
