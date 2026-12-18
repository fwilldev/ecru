import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Ban, CircleCheck, TriangleAlert } from "lucide-react";
import { cx } from "../../components";
import { cleanName } from "../../catalog/merge";
import type { Activity, ActivityState, StepState } from "../../core";
import { catalogOf, useStudio } from "../../data/store";
import "./activity.css";

/** Display name of a provider's model from the catalog, else the raw id. */
export function useModelName() {
  const catalog = useStudio(catalogOf);
  return (provider: string, model: string) => {
    const m = catalog.find((x) => x.provider === provider && x.model === model);
    return m ? cleanName(m) || m.name : model;
  };
}

/** Wall clock that ticks every second while `on` (elapsed times of running entries). */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

export function StateIcon({ state }: { state: ActivityState | StepState }) {
  if (state === "done") return <CircleCheck aria-hidden className="act-icon act-ok" />;
  if (state === "failed") return <TriangleAlert aria-hidden className="act-icon fg-err" />;
  if (state === "cancelled" || state === "skipped")
    return <Ban aria-hidden className="act-icon fg-3" />;
  return (
    <span className={cx("jobs-spin act-spin", state === "preparing" && "is-slow")} aria-hidden />
  );
}

/** Thin bar for a known fraction; nothing when the source has no number. */
export function Fraction({ value }: { value?: number | null }) {
  if (value === null || value === undefined) return null;
  const f = Math.min(1, Math.max(0, value));
  return (
    <span className="act-bar" role="progressbar" aria-valuenow={Math.round(f * 100)}>
      <span style={{ transform: `scaleX(${f})` }} />
    </span>
  );
}

/** The entry's project when it is not the one open (popover, list). */
export function ProjectChip({ a }: { a: Pick<Activity, "project"> }) {
  const { t } = useTranslation();
  const current = useStudio((s) => s.project);
  if (!a.project || a.project.toLowerCase() === current?.toLowerCase()) return null;
  return (
    <span className="act-chip t-mono" title={t("activity.otherProject", { name: a.project })}>
      {a.project}
    </span>
  );
}
