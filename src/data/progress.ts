/**
 * The one progress shape the core sends: a job's `progressInfo` (ComfyUI websocket steps or queue
 * position, a provider's own percent or queue position) and a training's `request.progress`
 * (trainer steps, queue position, rented-pod phase). Card, Inspector, job list and training row all
 * render it through `progressView`, so a number shows only where a real one exists.
 */
import i18n from "../i18n";

export interface ProgressInfo {
  /** 0…1 overall, when the source knows it. */
  fraction?: number | null;
  step?: number | null;
  total?: number | null;
  /** 0 = running now, n = position n in the queue. */
  queue?: number | null;
  /** Rented GPU runs: what the pod does before the trainer reports steps. */
  phase?: "pod" | "boot" | "upload" | "start" | "fetch" | null;
}

export interface ProgressView {
  /** 0…1 or null (indeterminate). */
  fraction: number | null;
  text: string | null;
}

const num = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

export function progressView(p: unknown, opts: { local?: boolean } = {}): ProgressView {
  if (!p || typeof p !== "object") return { fraction: null, text: null };
  const { fraction, step, total, queue, phase } = p as ProgressInfo;
  const steps = num(step) && num(total) && total > 0;
  const f = num(fraction) ? fraction : steps ? step / total : null;
  let text: string | null = null;
  if (steps) text = i18n.t("progress.step", { step, total });
  else if (num(queue))
    text =
      queue === 0
        ? i18n.t(opts.local ? "jobs.localRunning" : "progress.running")
        : i18n.t(opts.local ? "jobs.localQueued" : "progress.queued", { count: queue });
  else if (phase) text = i18n.t(`progress.phase.${phase}`);
  return { fraction: f === null ? null : Math.min(1, Math.max(0, f)), text };
}
