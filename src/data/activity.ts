/**
 * Activity log, UI side (docs/activity.md): the list the popover and the Activity page show, kept
 * newest first and merged from `activity_list` pages and `activity-event`s. Pure helpers only; the
 * store holds the list, `activity-mock.ts` stands in for the core in the browser preview.
 */
import { formatUsd } from "../catalog/price";
import type {
  Activity,
  ActivityDetail,
  ActivityKind,
  ActivityQuery,
  ActivityState,
  ActivityStep,
} from "../core";
import i18n, { type TKey } from "../i18n";

export type { Activity, ActivityDetail, ActivityKind, ActivityState, ActivityStep };

export const ACTIVE: readonly ActivityState[] = ["preparing", "queued", "running"];
export const isActive = (a: Pick<Activity, "state">) => ACTIVE.includes(a.state);

export const KINDS: readonly ActivityKind[] = [
  "generate",
  "chain",
  "upscale",
  "mediaTool",
  "training",
  "import",
  "export",
  "dataset",
  "autoTag",
  "chat",
  "edit",
  "other",
];

/** Step keys of the contract; any other key shows its `detail` (or the key) as is. */
export const STEP_KEYS = [
  "budget",
  "preflight",
  "loraResolve",
  "loraUpload",
  "refsPrepare",
  "refsShrink",
  "submit",
  "queued",
  "running",
  "progress",
  "download",
  "saved",
  "failed",
  "cancelled",
  "chainStep",
  "podPhase",
  "trainStep",
  "upload",
  "export",
  "import",
  "render",
  "toolRun",
  "autoTag",
  "interrupted",
] as const;
const KNOWN = new Set<string>(STEP_KEYS);

/** Newer copies replace older ones (events can overtake a page); newest first by creation. */
export function upsert(list: Activity[], items: Activity[]): Activity[] {
  const by = new Map(list.map((a) => [a.id, a]));
  for (const a of items) {
    const old = by.get(a.id);
    if (!old || a.updatedAt >= old.updatedAt) by.set(a.id, a);
  }
  return [...by.values()].sort((a, b) => b.createdAt - a.createdAt);
}

export type StateFilter = "active" | "failed" | "done" | "all";

export interface ActivityFilter {
  state: StateFilter;
  /** "" = every kind / provider / project. */
  kind: ActivityKind | "";
  provider: string;
  project: string;
  search: string;
}

export const NO_FILTER: ActivityFilter = {
  state: "all",
  kind: "",
  provider: "",
  project: "",
  search: "",
};

const STATES: Record<StateFilter, readonly ActivityState[] | null> = {
  active: ACTIVE,
  failed: ["failed"],
  done: ["done", "cancelled"],
  all: null,
};

/** The same filter as `activity_list` applies, for entries that arrive by event. */
export function matches(a: Activity, f: ActivityFilter): boolean {
  const states = STATES[f.state];
  if (states && !states.includes(a.state)) return false;
  if (f.kind && a.kind !== f.kind) return false;
  if (f.provider && a.provider !== f.provider) return false;
  if (f.project && (a.project ?? "").toLowerCase() !== f.project.toLowerCase()) return false;
  const q = f.search.trim().toLowerCase();
  if (!q) return true;
  return [a.title, a.model, a.provider, a.error, a.id, a.project].some((x) =>
    x?.toLowerCase().includes(q),
  );
}

/** One page of the history for this filter; `before` continues after the oldest shown entry. */
export function queryOf(f: ActivityFilter, limit: number, before?: number): ActivityQuery {
  const states = STATES[f.state];
  return {
    limit,
    includeDismissed: true,
    ...(before !== undefined ? { before } : {}),
    ...(states ? { state: [...states] } : {}),
    ...(f.kind ? { kind: [f.kind] } : {}),
    ...(f.project ? { project: f.project } : {}),
    ...(f.search.trim() ? { search: f.search.trim() } : {}),
  };
}

/** Finished entries the popover keeps below the running and failed ones. */
export const POPOVER_DONE = 5;

/**
 * The topbar popover: running/preparing/queued first, then failed, then the last few done or
 * cancelled ones; dismissed entries never. Newest first within each group.
 */
export function popoverRows(list: Activity[]): Activity[] {
  const shown = list.filter((a) => !a.dismissed);
  const end = (a: Activity) => a.finishedAt ?? a.updatedAt;
  const byEnd = (a: Activity, b: Activity) => end(b) - end(a);
  return [
    ...shown.filter(isActive).sort((a, b) => b.createdAt - a.createdAt),
    ...shown.filter((a) => a.state === "failed").sort(byEnd),
    ...shown
      .filter((a) => a.state === "done" || a.state === "cancelled")
      .sort(byEnd)
      .slice(0, POPOVER_DONE),
  ];
}

/** Failures the user has not looked at since `seenAt` (popover or Activity page opened). */
export const unseenFailures = (list: Activity[], seenAt: number) =>
  list.some((a) => a.state === "failed" && !a.dismissed && (a.finishedAt ?? a.updatedAt) > seenAt);

const translated = (key: TKey, params?: Record<string, unknown>) => i18n.t(key, params ?? {});

/** A step's line: the translated key, else (unknown key) the free text or the key itself. */
export function stepLabel(s: Pick<ActivityStep, "key" | "params" | "detail">): string {
  if (!KNOWN.has(s.key)) return s.detail || s.key;
  const params: Record<string, unknown> = { ...s.params };
  if (s.key === "podPhase") {
    const phase = String(s.params?.phase ?? "");
    const k = `progress.phase.${phase}`;
    params.phaseText = i18n.exists(k) ? translated(k as TKey) : phase;
  }
  const text = translated(`activity.step.${s.key}` as TKey, params);
  // A param the sender left out: the wording without numbers instead of a raw placeholder.
  const bare = `activity.stepBare.${s.key}`;
  return text.includes("{{") && i18n.exists(bare) ? translated(bare as TKey) : text;
}

/** The step the entry is at: the last running one, else the last one. */
export function currentStep(a: Pick<Activity, "steps">): ActivityStep | undefined {
  return [...a.steps].reverse().find((s) => s.state === "running") ?? a.steps.at(-1);
}

/** The one line under the title: the current step (and its free text), or the error. */
export function statusLine(a: Activity): string {
  // Failed, or done with some jobs failed ("1 of 3 failed: …").
  if ((a.state === "failed" || a.state === "done") && a.error)
    return a.error.split("\n")[0] ?? a.error;
  const s = currentStep(a);
  if (!s || a.state === "cancelled") return translated(`activity.state.${a.state}`);
  const label = stepLabel(s);
  return s.detail && KNOWN.has(s.key) && s.state !== "failed" ? `${label} · ${s.detail}` : label;
}

export const elapsedOf = (a: Activity, now: number) =>
  Math.max(0, (a.finishedAt ?? (isActive(a) ? now : a.updatedAt)) - a.createdAt);

/** "850 ms", "12 s", "3 min 4 s", "1 h 2 min". */
export function formatDuration(ms: number): string {
  if (ms < 1000) return translated("activity.duration.ms", { n: Math.round(ms) });
  const s = Math.floor(ms / 1000);
  if (s < 60) return translated("activity.duration.s", { s });
  const m = Math.floor(s / 60);
  if (m < 60) return translated("activity.duration.m", { m, s: s % 60 });
  return translated("activity.duration.h", { h: Math.floor(m / 60), m: m % 60 });
}

export function costText(a: Pick<Activity, "costUsd" | "costEstimated">): string {
  if (a.costUsd === null || a.costUsd === undefined) return "";
  const usd = formatUsd(a.costUsd);
  return a.costEstimated ? translated("activity.costEstimated", { usd }) : usd;
}

/** Title: the free text, else the model's display name, else the kind. */
export function titleOf(a: Activity, modelName?: (provider: string, model: string) => string) {
  if (a.title) return a.title;
  if (a.model) return modelName?.(a.provider ?? "", a.model) || a.model;
  return translated(`activity.kind.${a.kind}`);
}

/** Steps grouped for the timeline: the shared ones first, then one group per job (in job order). */
export function stepGroups(a: Pick<Activity, "steps" | "jobIds">) {
  const order = [...a.jobIds];
  for (const s of a.steps) if (s.jobId && !order.includes(s.jobId)) order.push(s.jobId);
  const shared = a.steps.filter((s) => !s.jobId);
  const groups: { jobId: string | null; index: number; steps: ActivityStep[] }[] = shared.length
    ? [{ jobId: null, index: 0, steps: shared }]
    : [];
  order.forEach((id, i) => {
    const steps = a.steps.filter((s) => s.jobId === id);
    if (steps.length) groups.push({ jobId: id, index: i + 1, steps });
  });
  return groups;
}

const startOfDay = (ts: number) => {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** Day groups of a newest-first list; `label` is Today, Yesterday or the date. */
export function byDay(list: Activity[], now: number) {
  const today = startOfDay(now);
  const groups: { day: number; label: string; items: Activity[] }[] = [];
  for (const a of list) {
    const day = startOfDay(a.createdAt);
    let g = groups.at(-1);
    if (!g || g.day !== day) {
      const label =
        day === today
          ? translated("activity.today")
          : day === startOfDay(today - 1)
            ? translated("activity.yesterday")
            : new Date(day).toLocaleDateString(undefined, {
                weekday: "short",
                day: "numeric",
                month: "short",
                year:
                  new Date(day).getFullYear() === new Date(now).getFullYear()
                    ? undefined
                    : "numeric",
              });
      g = { day, label, items: [] };
      groups.push(g);
    }
    g.items.push(a);
  }
  return groups;
}

const SECRET = /key|token|secret|password|authorization|cookie/i;

/** Second line of defence (the core already redacts): values of secret-looking fields go. */
export function redact(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [
        k,
        SECRET.test(k) && typeof x === "string" ? "[redacted]" : redact(x),
      ]),
    );
  return v;
}

export const prettyJson = (v: unknown) => JSON.stringify(redact(v), null, 2);

const iso = (ts: number | null | undefined) => (ts ? new Date(ts).toISOString() : "-");

/** "Copy diagnostics": plain text for a bug report; secrets stay out (see `redact`). */
export function diagnosticsText(a: ActivityDetail, modelName?: (p: string, m: string) => string) {
  const d = (key: string, params?: Record<string, unknown>) =>
    translated(`activity.diag.${key}` as TKey, params);
  const lines = [
    d("head", { id: a.id }),
    d("title", { title: titleOf(a, modelName) }),
    d("kind", { kind: a.kind, source: a.source }),
    d("state", { state: a.state, step: a.errorStep ?? "-" }),
    d("project", { project: a.project ?? "-" }),
    d("model", { provider: a.provider ?? "-", model: a.model ?? "-" }),
    d("times", { created: iso(a.createdAt), finished: iso(a.finishedAt) }),
    d("duration", { duration: formatDuration(elapsedOf(a, Date.now())) }),
    d("cost", { cost: costText(a) || "-" }),
    d("jobs", { count: a.count, ids: a.jobIds.join(", ") || "-" }),
    d("outputs", { ids: a.outputs.join(", ") || "-" }),
    "",
    d("steps"),
    ...a.steps.map((s) =>
      [
        iso(s.startedAt),
        s.endedAt ? formatDuration(s.endedAt - s.startedAt) : "…",
        s.state,
        s.key,
        stepLabel(s),
        s.fraction !== null && s.fraction !== undefined ? `${Math.round(s.fraction * 100)}%` : "",
        s.jobId ? `job=${s.jobId}` : "",
        s.detail && KNOWN.has(s.key) ? `| ${s.detail}` : "",
      ]
        .filter(Boolean)
        .join("  "),
    ),
  ];
  if (a.error) lines.push("", d("error"), a.error);
  if (a.request !== undefined && a.request !== null)
    lines.push("", d("request"), prettyJson(a.request));
  if (a.trace?.length) lines.push("", d("trace"), prettyJson(a.trace));
  return lines.join("\n");
}

export const canRetry = (a: Activity) =>
  (a.state === "failed" || a.state === "cancelled") &&
  (a.kind === "generate" || (a.kind === "chain" && !!a.links?.chainRunId));

/** Only generations carry Composer settings (their outputs or their stored request). */
export const canCompose = (a: Activity) => a.kind === "generate";
