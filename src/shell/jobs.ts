import { cleanName } from "../catalog/merge";
import type { Asset } from "../data/assets";

export type JobState = "running" | "failed" | "cancelled";

/** The router reports a cancel as `failed` with the error `cancelled` (src-tauri/src/jobs.rs). */
export const jobState = (a: Asset): JobState =>
  a.status === "running" ? "running" : a.error === "cancelled" ? "cancelled" : "failed";

/** Jobs the popover lists: not done and not cleared, newest first. */
export const visibleJobs = (assets: Asset[], dismissed: ReadonlySet<string>) =>
  assets.filter((a) => a.status !== "done" && !dismissed.has(a.id)).reverse();

/** "Nano Banana 3 · Nano Banana 3 Image Edit" → "Nano Banana 3"; the task shows as meta. */
export const jobTitle = (a: Asset) => cleanName({ name: a.modelName }) || a.modelName;
