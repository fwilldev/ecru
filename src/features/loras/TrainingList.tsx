import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CircleAlert, CircleCheck, Images, LoaderCircle, Server, X } from "lucide-react";
import { Button, IconButton, Select, toast } from "../../components";
import { formatUsd } from "../../catalog/price";
import {
  podOrphans,
  podTerminate,
  trainingCancel,
  trainingFiles,
  trainingUseCheckpoint,
  type Training,
  type TrainingFiles,
} from "../../core";
import { PROVIDERS } from "../../data/catalog";
import { progressView } from "../../data/progress";
import { live, useStudio } from "../../data/store";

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
              <Samples x={x} />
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

/**
 * Sample images the trainer made during the run (ai-toolkit, every checkpoint), newest first, and
 * after a successful run the checkpoint that becomes the LoRA (default: the last).
 */
function Samples({ x }: { x: Training }) {
  const { t } = useTranslation();
  const count = Number(x.request.samplesCount ?? 0);
  const kept = typeof x.request.checkpointsDir === "string";
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<TrainingFiles | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    trainingFiles(x.id).then(setFiles, () => setFiles(null));
  }, [open, x.id, count, x.state]);
  if (!count && !kept) return null;
  const use = (name: string) => {
    setBusy(true);
    trainingUseCheckpoint(x.id, name === "final" ? null : name)
      .then(
        () => {
          toast({ tone: "ok", title: t("training.checkpointUsed") });
          void live.loadLoras();
          return trainingFiles(x.id).then(setFiles);
        },
        (e: unknown) =>
          toast({ tone: "err", title: t("training.checkpointFailed"), description: String(e) }),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div className="training-samples">
      <Button size="sm" variant="ghost" icon={<Images />} onClick={() => setOpen(!open)}>
        {t(open ? "training.hideSamples" : "training.showSamples", { count })}
      </Button>
      {open && files && (
        <>
          {files.samples.length > 0 && (
            <ul className="sample-grid">
              {files.samples.map((s) => (
                <li key={s.name}>
                  <img src={s.dataUrl} alt={t("training.sampleAlt", { step: s.step ?? "—" })} />
                  <span className="t-mono t-meta fg-3">
                    {t("training.sampleStep", { step: s.step ?? "—" })}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {x.state === "succeeded" && files.checkpoints.length > 0 && (
            <div className="training-checkpoint">
              <span className="t-label">{t("training.checkpoint")}</span>
              <Select
                aria-label={t("training.checkpoint")}
                value={files.chosen ?? "final"}
                disabled={busy}
                onValueChange={use}
                options={[
                  { value: "final", label: t("training.checkpointFinal") },
                  ...files.checkpoints.map((c) => ({
                    value: c.name,
                    label: t("training.checkpointStep", { step: c.step }),
                  })),
                ]}
              />
            </div>
          )}
        </>
      )}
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
