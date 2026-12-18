import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ListChecks, RotateCw, X } from "lucide-react";
import { Button, IconButton, Popover, cx } from "../../components";
import {
  canRetry,
  costText,
  currentStep,
  elapsedOf,
  formatDuration,
  isActive,
  popoverRows,
  statusLine,
  titleOf,
  unseenFailures,
  type Activity,
} from "../../data/activity";
import { actions, useStudio } from "../../data/store";
import { Fraction, ProjectChip, StateIcon, useModelName, useNow } from "./common";

/**
 * Topbar overview of the activity log: what runs, what failed, the last few done, across all
 * projects. A row opens the entry on the Activity page; the footer opens the whole history.
 */
export function ActivityMenu() {
  const { t } = useTranslation();
  const list = useStudio((s) => s.activities);
  const seenAt = useStudio((s) => s.activitySeenAt);
  const rows = useMemo(() => popoverRows(list), [list]);
  const active = rows.filter(isActive).length;
  const unseen = useMemo(() => unseenFailures(list, seenAt), [list, seenAt]);
  const [open, setOpen] = useState(false);
  const now = useNow(open && active > 0);
  const finished = rows.filter((a) => !isActive(a)).map((a) => a.id);
  if (!rows.length) return null;

  const show = (o: boolean) => {
    setOpen(o);
    if (o) actions.markActivitySeen();
  };
  const go = (id?: string) => {
    setOpen(false);
    actions.openActivity(id);
  };

  return (
    <Popover
      align="end"
      open={open}
      onOpenChange={show}
      trigger={
        <button
          type="button"
          className="tb-stat tb-jobs"
          aria-label={t("activity.title")}
          data-unseen={unseen || undefined}
        >
          <ListChecks aria-hidden />
          {active > 0 && <span className="t-mono">{active}</span>}
          {active > 0 && <span className="t-mono tb-word">{t("activity.active")}</span>}
          {unseen && (
            <span className="act-dot" role="img" aria-label={t("activity.unseenFailures")} />
          )}
        </button>
      }
    >
      <div className="jobs-pop">
        <div className="jobs-head">
          <span className="t-label">{t("activity.title")}</span>
          {finished.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void actions.dismissActivity(finished)}
            >
              {t("activity.clearFinished")}
            </Button>
          )}
        </div>
        <ul className="jobs-list stagger">
          {rows.map((a) => (
            <Row key={a.id} a={a} now={now} onOpen={() => go(a.id)} />
          ))}
        </ul>
        <div className="act-pop-foot">
          <Button size="sm" variant="ghost" onClick={() => go()}>
            {t("activity.showAll")}
          </Button>
        </div>
      </div>
    </Popover>
  );
}

function Row({ a, now, onOpen }: { a: Activity; now: number; onOpen: () => void }) {
  const { t } = useTranslation();
  const name = useModelName();
  const running = isActive(a);
  const step = currentStep(a);
  const meta = [formatDuration(elapsedOf(a, now)), costText(a)].filter(Boolean).join(" · ");
  const line = statusLine(a);
  return (
    <li className="jobs-row act-row" data-state={a.state}>
      <StateIcon state={a.state} />
      <button type="button" className="jobs-text act-open" onClick={onOpen}>
        <div className="act-title">
          <span className="t-meta t-strong">{titleOf(a, name)}</span>
          <ProjectChip a={a} />
        </div>
        <div
          className={cx("t-mono", a.state === "failed" ? "fg-err" : a.error ? "act-warn" : "fg-3")}
          title={line}
        >
          {line}
        </div>
        {running && <Fraction value={step?.fraction} />}
        <div className="t-mono fg-3 act-meta">{meta}</div>
      </button>
      <div className="jobs-actions">
        {running ? (
          <Button size="sm" variant="ghost" onClick={() => void actions.cancelActivity(a.id)}>
            {t("activity.action.cancel")}
          </Button>
        ) : (
          <>
            {canRetry(a) && (
              <Button
                size="sm"
                variant="ghost"
                icon={<RotateCw />}
                onClick={() => void actions.retryActivity(a.id)}
              >
                {t("activity.action.retry")}
              </Button>
            )}
            <IconButton
              size="sm"
              label={t("activity.action.dismiss")}
              icon={<X />}
              onClick={() => void actions.dismissActivity([a.id])}
            />
          </>
        )}
      </div>
    </li>
  );
}
