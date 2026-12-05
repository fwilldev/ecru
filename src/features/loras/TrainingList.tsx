import { useTranslation } from "react-i18next";
import { CircleAlert, CircleCheck, LoaderCircle, X } from "lucide-react";
import { IconButton, toast } from "../../components";
import { formatUsd } from "../../catalog/price";
import { trainingCancel, type Training } from "../../core";
import { PROVIDERS } from "../../data/catalog";
import { useStudio } from "../../data/store";

const RUNNING = ["uploading", "queued", "running", "downloading"];

export const isRunning = (t: Training) => RUNNING.includes(t.state);

/** Training runs (newest first): state, trainer, price; running ones can be stopped. */
/** Step and total of a local run (the trainer's progress bar), when known. */
function progressOf(x: Training): { step: number; total: number } | null {
  const p = x.request.progress as { step?: unknown; total?: unknown } | undefined;
  return typeof p?.step === "number" && typeof p.total === "number"
    ? { step: p.step, total: p.total }
    : null;
}

export function TrainingList({
  compact,
  characterId,
}: {
  compact?: boolean;
  characterId?: string;
}) {
  const { t } = useTranslation();
  const all = useStudio((s) => s.trainings);
  const list = all
    .filter((x) => !characterId || x.characterId === characterId)
    .slice(0, compact ? 3 : 20);
  if (!list.length) return null;
  return (
    <div className="trainings" aria-label={t("training.title")}>
      <p className="t-label">{t("training.title")}</p>
      <ul className="ref-list">
        {list.map((x) => (
          <li key={x.id} className="ref-row training-row">
            {x.state === "succeeded" ? (
              <CircleCheck className="tone-ok" aria-hidden />
            ) : x.state === "failed" || x.state === "cancelled" ? (
              <CircleAlert className="tone-warn" aria-hidden />
            ) : (
              <LoaderCircle className="spin" aria-hidden />
            )}
            <div className="training-text">
              <p className="t-strong">{x.name}</p>
              <p className="t-mono t-meta fg-3">
                {t("training.meta", {
                  state: t(`training.state.${x.state}`),
                  provider: PROVIDERS[x.provider] ?? x.provider,
                  trainer: x.trainer,
                  price: x.estimateUsd !== null ? formatUsd(x.estimateUsd) : "—",
                })}
              </p>
              {x.state === "running" && progressOf(x) && (
                <p className="t-mono t-meta fg-2">{t("training.progress", progressOf(x) ?? {})}</p>
              )}
              {x.error && <p className="t-meta err-text">{x.error}</p>}
            </div>
            {isRunning(x) && (
              <IconButton
                size="sm"
                label={t("training.stop")}
                icon={<X />}
                onClick={() =>
                  void trainingCancel(x.id).catch((e: unknown) =>
                    toast({ tone: "err", title: t("training.stopFailed"), description: String(e) }),
                  )
                }
              />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
