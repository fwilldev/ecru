/**
 * UI state of the editor's AI actions shared by the prompt bar, the variants strip and the
 * Properties panel: the running step's phase and the layer whose variants are on show.
 */
import { useSyncExternalStore } from "react";
import i18n from "../../../i18n";
import { toast } from "../../../components";
import { PreflightError, toolError } from "../../../data/store";
import type { Ctx } from "../actions";
import { runAction, type Phase, type RunSpec } from "./run";

export interface AiUi {
  phase: Phase | null;
  /** Generative layer whose variants strip is open. */
  strip: string | null;
}

let ui: AiUi = { phase: null, strip: null };
const listeners = new Set<() => void>();

export function setAi(patch: Partial<AiUi>) {
  ui = { ...ui, ...patch };
  for (const l of listeners) l();
}

export const useAi = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => ui,
  );

/** Runs one action with phases and error toasts; opens the variants strip on its layer. */
export async function startRun(c: Ctx, spec: RunSpec): Promise<boolean> {
  if (ui.phase) return false;
  try {
    const r = await runAction(c, spec, (phase) => setAi({ phase }));
    setAi({ phase: null, strip: r.layerId && spec.action !== "extract" ? r.layerId : ui.strip });
    return true;
  } catch (e) {
    setAi({ phase: null });
    toast({
      tone: "err",
      title: i18n.t(e instanceof PreflightError ? "composer.preflightFailed" : "editorAi.failed"),
      description: toolError(e),
    });
    return false;
  }
}
