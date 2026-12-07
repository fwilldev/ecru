import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert, CircleCheck, LoaderCircle, Server, X } from "lucide-react";
import { Button, IconButton, toast } from "../../components";
import { formatUsd } from "../../catalog/price";
import { podOrphans, podTerminate, trainingCancel, type Training } from "../../core";
import { PROVIDERS } from "../../data/catalog";
import { progressView } from "../../data/progress";
import { useStudio } from "../../data/store";

const RUNNING = ["uploading", "queued", "running", "downloading"];

export const isRunning = (t: Training) => RUNNING.includes(t.state);

/** Training runs (newest first): state, trainer, price, progress; running ones can be stopped. */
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
              <PodFallback x={x} />
              {isRunning(x) && <TrainingProgress x={x} />}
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

/** The GPU the run fell back to when its choice had no free machine. */
function PodFallback({ x }: { x: Training }) {
  const { t } = useTranslation();
  const f = x.request.podFallback as
    { from: string; to: string; cloud: "SECURE" | "COMMUNITY"; usdPerHr: number } | undefined;
  if (!f) return null;
  return (
    <p className="t-mono t-meta fg-2">
      {t("training.podFallback", {
        from: f.from,
        to: f.to,
        cloud: t(`loraWizard.cloud.${f.cloud}`),
        price: formatUsd(f.usdPerHr),
      })}
    </p>
  );
}

/** Step line with a bar (local and rented-GPU trainers), queue position or pod phase. */
function TrainingProgress({ x }: { x: Training }) {
  const { t } = useTranslation();
  const v = progressView(x.request.progress);
  if (v.fraction === null && !v.text) return null;
  const pct = v.fraction === null ? null : Math.round(v.fraction * 100);
  return (
    <div className="training-progress">
      <p className="t-mono t-meta fg-2">
        {pct !== null && t("timeline.percent", { n: pct })}
        {pct !== null && v.text && " · "}
        {v.text}
      </p>
      {pct !== null && (
        <span
          className="training-bar"
          role="progressbar"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <span style={{ transform: `scaleX(${pct / 100})` }} />
        </span>
      )}
    </div>
  );
}

/**
 * Pods named like Ecru's runs that no unfinished run owns (after a crash or a lost answer): they
 * keep costing until deleted, so they are listed with their hourly price and a Delete button.
 */
export function PodLeftovers() {
  const { t } = useTranslation();
  const trainers = useStudio((s) => s.trainers);
  const providers = [
    ...new Set(trainers.filter((x) => x.spec.pod && x.keySet).map((x) => x.provider)),
  ];
  const key = providers.join(",");
  const [pods, setPods] = useState<
    { provider: string; id: string; name: string; usdPerHr: number | null }[]
  >([]);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (!key) return;
    void Promise.all(
      key.split(",").map((p) =>
        podOrphans(p).then(
          (l) => l.map((x) => ({ ...x, provider: p })),
          () => [],
        ),
      ),
    ).then((all) => setPods(all.flat()));
  }, [key]);
  if (!pods.length) return null;
  const remove = (provider: string, id: string) => {
    setBusy(id);
    podTerminate(provider, id)
      .then(
        () => setPods((l) => l.filter((x) => x.id !== id)),
        (e: unknown) =>
          toast({ tone: "err", title: t("training.podDeleteFailed"), description: String(e) }),
      )
      .finally(() => setBusy(null));
  };
  return (
    <div className="trainings pod-leftovers" role="alert">
      <p className="t-label">{t("training.leftoversTitle")}</p>
      <p className="t-meta fg-2">{t("training.leftoversBody")}</p>
      <ul className="ref-list">
        {pods.map((p) => (
          <li key={p.id} className="ref-row training-row">
            <Server className="tone-warn" aria-hidden />
            <div className="training-text">
              <p className="t-strong t-mono">{p.name}</p>
              <p className="t-mono t-meta fg-3">
                {t("training.leftoverMeta", {
                  provider: PROVIDERS[p.provider] ?? p.provider,
                  price: p.usdPerHr === null ? "—" : formatUsd(p.usdPerHr),
                })}
              </p>
            </div>
            <Button
              size="sm"
              variant="danger"
              loading={busy === p.id}
              onClick={() => remove(p.provider, p.id)}
            >
              {t("training.podDelete")}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
