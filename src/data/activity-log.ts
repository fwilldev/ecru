/**
 * Where activity calls go: the core inside Ecru (live), the in-memory log in the browser preview
 * and the sample scenarios. `activityLog` never throws: a log that cannot be written must not stop
 * the action it describes.
 */
import {
  SETTING_ACTIVITY_RETENTION,
  activityBegin,
  activityClear,
  activityDelete,
  activityDismiss,
  activityFinish,
  activityGet,
  activityList,
  activityStep,
  onActivityEvent,
  settingSet,
  settingsGet,
  type ActivityBegin,
  type ActivityFinish,
  type ActivityStepReq,
} from "../core";
import { activityMock } from "./activity-mock";

export type ActivityApi = typeof activityMock;

export const coreActivity: ActivityApi = {
  list: activityList,
  get: activityGet,
  begin: activityBegin,
  step: activityStep,
  finish: activityFinish,
  dismiss: activityDismiss,
  remove: activityDelete,
  clear: activityClear,
  listen: onActivityEvent,
  retention: () => settingsGet().then((s) => s[SETTING_ACTIVITY_RETENTION] ?? "30"),
  setRetention: (days: string) => settingSet(SETTING_ACTIVITY_RETENTION, days),
};

let current: ActivityApi = activityMock;

/** The store switches with the scenario. */
export const setActivityLive = (live: boolean) => {
  current = live ? coreActivity : activityMock;
};
export const activityApi = () => current;

const message = (e: unknown) =>
  String(e instanceof Error ? e.message : e).replace(/^(router|ffmpeg|budget):/, "");

export const activityLog = {
  /** The new entry's id, or undefined when the log is not available. */
  async begin(req: ActivityBegin): Promise<string | undefined> {
    try {
      return await current.begin(req);
    } catch {
      return undefined;
    }
  },
  step(req: ActivityStepReq) {
    void current.step(req).catch(() => undefined);
  },
  finish(req: ActivityFinish) {
    void current.finish(req).catch(() => undefined);
  },
  /** Error text as the log shows it (without the core's source prefix). */
  message,
  /**
   * A TS-side action from begin to finish: one running step, then done with its outputs or failed
   * at that step with the error (which is thrown on).
   */
  async run<T>(
    begin: ActivityBegin,
    step: Pick<ActivityStepReq, "key" | "params">,
    work: () => Promise<T>,
    outputs?: (v: T) => string[],
  ): Promise<T> {
    const id = await activityLog.begin(begin);
    if (id) activityLog.step({ id, ...step, state: "running" });
    try {
      const v = await work();
      if (id) activityLog.finish({ id, state: "done", outputs: outputs?.(v) ?? [] });
      return v;
    } catch (e) {
      if (id) activityLog.finish({ id, state: "failed", error: message(e), errorStep: step.key });
      throw e;
    }
  },
};
