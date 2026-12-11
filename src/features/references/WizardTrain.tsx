import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Field, Input, Section, Segmented, Select, cx } from "../../components";
import { formatUsd } from "../../catalog/price";
import {
  podOffers,
  type BaseModel,
  type EnginesInfo,
  type PodChoice,
  type PodOffers,
  type TrainerInfo,
} from "../../core";
import { defaultCap, podEstimate, sortOffers, trainingEstimate } from "../../characters/dataset";
import { PROVIDERS } from "../../data/catalog";
import { useStudio } from "../../data/store";
import {
  PRESETS,
  advancedFields,
  presetSteps,
  resolutionFor,
  trainOptions,
  type AdvancedField,
  type Preset,
  type TrainOption,
} from "../../loras/base-models";
import { navigate } from "../../shell/routes";

/** Provider name without its parenthetical ("RunPod (rented GPU)" → "RunPod"): the option says the kind. */
const shortProvider = (t: { provider: string; providerName: string }): string =>
  (PROVIDERS[t.provider] ?? t.providerName).replace(/\s*\([^)]*\)\s*$/, "");

/** A local preset fits the GPU set in Settings › Local (unknown memory: the user decides). */
export const fitsGpu = (x: TrainerInfo) =>
  !x.local || !x.spec.vram_gb || !x.vramGb || x.vramGb >= x.spec.vram_gb;

const minutes = (secs: number) => Math.max(1, Math.round(secs / 60));

export interface PodPick {
  choice: PodChoice;
  usd: number;
  secs: number;
  gpuName: string;
}

/** What step 3 settled: the way to train, steps, Advanced values, GPU, estimate, readiness. */
export interface TrainChoice {
  option: TrainOption;
  preset: Preset;
  /** Advanced inputs as typed (kept when going back). */
  raw: Partial<Record<AdvancedField, string>>;
  steps: number | null;
  advanced?: { rank?: number; lr?: number; resolution?: number };
  pod?: PodPick;
  usd: number | null;
  minutes: number | null;
  ready: boolean;
  warnings: string[];
}

/**
 * Step 3: every way to train the base (its provider's own trainer, a rented GPU per engine, this
 * computer) with price and duration; a preset instead of raw steps; Advanced holds steps, rank,
 * learning rate and resolution where the trainer takes them.
 */
export function TrainStep({
  base,
  info,
  images,
  value,
  onChange,
}: {
  base: BaseModel;
  info: EnginesInfo;
  images: number;
  value: TrainChoice | null;
  onChange: (c: TrainChoice | null) => void;
}) {
  const { t } = useTranslation();
  const trainers = useStudio((s) => s.trainers);
  const options = trainOptions(trainers, base);
  const usable = (o: TrainOption) => !o.problem && o.trainer.keySet && fitsGpu(o.trainer);
  const [key, setKey] = useState(
    () => value?.option.key ?? (options.find(usable) ?? options[0])?.key ?? "",
  );
  const [preset, setPreset] = useState<Preset>(value?.preset ?? "standard");
  const [raw, setRaw] = useState<Partial<Record<AdvancedField, string>>>(value?.raw ?? {});
  const [pod, setPod] = useState<PodPick | null>(value?.pod ?? null);
  const opt = options.find((o) => o.key === key);
  const spec = opt?.trainer.spec;
  const fields = spec ? advancedFields(spec) : [];
  const num = (k: AdvancedField) => {
    const v = Number(raw[k]);
    return fields.includes(k) && raw[k]?.trim() && Number.isFinite(v) && v > 0 ? v : undefined;
  };
  const steps = spec ? (num("steps") ?? presetSteps(spec, preset)) : null;
  const advanced = { rank: num("rank"), lr: num("lr"), resolution: num("resolution") };
  const hasAdvanced = Object.values(advanced).some((v) => v !== undefined);

  const trainer = opt?.trainer;
  const usd =
    !opt || !spec
      ? null
      : opt.kind === "pod"
        ? (pod?.usd ?? null)
        : opt.kind === "local"
          ? 0
          : trainingEstimate(spec, steps);
  const warnings: string[] = [];
  let ready = !!opt && usd !== null;
  const block = (w: string) => {
    warnings.push(w);
    ready = false;
  };
  if (trainer && spec) {
    const provider = shortProvider(trainer);
    if (!trainer.keySet)
      block(
        t(trainer.local ? "loraWizard.needsSetupLong" : "loraWizard.needsKeyLong", { provider }),
      );
    if (trainer.missingEnv?.length)
      block(t("loraWizard.needsEnv", { names: trainer.missingEnv.join(", "), provider }));
    if (opt.problem) block(t(`baseModels.problem.${opt.problem}`, { name: base.name }));
    if (spec.engine && base.gated && !trainer.hfToken)
      block(t("baseModels.gated", { name: base.name }));
    if (spec.engine && base.source.kind === "civitai" && !trainer.civitaiKey)
      warnings.push(t("loraWizard.civitaiKey", { name: base.name }));
    if (!fitsGpu(trainer))
      block(
        t("loraWizard.vramShort", {
          name: spec.name,
          need: spec.vram_gb,
          have: trainer.vramGb,
        }),
      );
    if (images < spec.min_images) block(t("loraWizard.tooFew", { min: spec.min_images }));
    if (spec.max_images && images > spec.max_images)
      block(t("loraWizard.tooMany", { max: spec.max_images }));
  }

  const sig = JSON.stringify([key, preset, raw, steps, usd, pod?.choice, ready, warnings]);
  useEffect(() => {
    onChange(
      opt
        ? {
            option: opt,
            preset,
            raw,
            steps,
            advanced: hasAdvanced ? advanced : undefined,
            pod: opt.kind === "pod" ? (pod ?? undefined) : undefined,
            usd,
            minutes: opt.kind === "pod" && pod ? minutes(pod.secs) : null,
            ready,
            warnings,
          }
        : null,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);

  if (!options.length)
    return (
      <Section label={t("loraWizard.whereTitle")}>
        <p className="t-meta warn-text">{t("loraWizard.noWay", { name: base.name })}</p>
      </Section>
    );

  return (
    <>
      <Section label={t("loraWizard.whereTitle")}>
        <div className="train-options" role="radiogroup" aria-label={t("loraWizard.whereTitle")}>
          {options.map((o) => (
            <OptionCard
              key={o.key}
              option={o}
              steps={presetSteps(o.trainer.spec, preset)}
              selected={o.key === key}
              onPick={() => {
                if (o.key === key) return;
                setKey(o.key);
                setPod(null);
              }}
            />
          ))}
        </div>
      </Section>
      {opt && spec && (
        <Section label={t("loraWizard.howTitle")}>
          <div className="wizard-grid">
            <span className="t-label">{t("loraWizard.preset")}</span>
            <Segmented
              aria-label={t("loraWizard.preset")}
              value={preset}
              onValueChange={(v) => setPreset(v as Preset)}
              options={(Object.keys(PRESETS) as Preset[]).map((p) => ({
                value: p,
                label: t(`loraWizard.presets.${p}`),
              }))}
            />
            <span />
            <span className="t-meta fg-3">
              {t("loraWizard.presetSteps", { steps: presetSteps(spec, preset) ?? "—" })}
            </span>
          </div>
          <details className="wizard-advanced" open={hasAdvanced || !!raw.steps}>
            <summary className="t-label">{t("loraWizard.advanced")}</summary>
            <div className="wizard-grid">
              {fields.map((k) => (
                <AdvancedInput
                  key={k}
                  field={k}
                  value={raw[k] ?? ""}
                  placeholder={
                    k === "steps"
                      ? String(presetSteps(spec, preset) ?? "")
                      : k === "resolution"
                        ? String(resolutionFor(base, info))
                        : t("loraWizard.engineDefault")
                  }
                  onChange={(v) => setRaw((r) => ({ ...r, [k]: v }))}
                />
              ))}
            </div>
            <p className="t-meta fg-3">{t("loraWizard.advancedHint")}</p>
          </details>
          {spec.dataset_note && <p className="t-meta fg-2">{spec.dataset_note}</p>}
          {opt.kind === "pod" && !opt.problem && (
            <PodSetup
              key={opt.key}
              trainer={opt.trainer}
              steps={steps}
              initial={pod}
              onChange={setPod}
            />
          )}
          {opt.kind === "hosted" && (
            <p className="t-mono t-meta fg-2">
              {t("loraWizard.hostedFacts", {
                price: usd === null ? "—" : formatUsd(usd),
                duration: spec.duration ?? "—",
                min: spec.min_images,
              })}
            </p>
          )}
          {warnings.map((w) => (
            <p key={w} className="t-meta warn-text">
              {w}
            </p>
          ))}
          {trainer && !trainer.keySet && (
            <Button variant="ghost" onClick={() => navigate("settings")}>
              {trainer.local
                ? t("loraWizard.setUpLocal")
                : t("loraWizard.addKey", {
                    provider: PROVIDERS[trainer.provider] ?? trainer.provider,
                  })}
            </Button>
          )}
        </Section>
      )}
    </>
  );
}

function AdvancedInput({
  field,
  value,
  placeholder,
  onChange,
}: {
  field: AdvancedField;
  value: string;
  placeholder: string;
  onChange: (v: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <span className="t-label">{t(`loraWizard.adv.${field}`)}</span>
      <Input
        mono
        aria-label={t(`loraWizard.adv.${field}`)}
        type="number"
        min={0}
        step={field === "lr" ? 0.00001 : field === "steps" ? 50 : 1}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </>
  );
}

/** One way to train: who, how it is billed, price and duration at the preset's steps. */
function OptionCard({
  option,
  steps,
  selected,
  onPick,
}: {
  option: TrainOption;
  steps: number | null;
  selected: boolean;
  onPick: () => void;
}) {
  const { t } = useTranslation();
  const { trainer, kind } = option;
  const spec = trainer.spec;
  const quote = usePodQuote(kind === "pod" && !option.problem ? trainer : null, steps);
  const facts =
    kind === "hosted"
      ? t("loraWizard.optHosted", {
          price: formatUsd(trainingEstimate(spec, steps) ?? 0),
          duration: spec.duration ?? "—",
        })
      : kind === "local"
        ? t("loraWizard.optLocal", { gb: spec.vram_gb ?? "—" })
        : quote
          ? t("loraWizard.optPod", {
              price: formatUsd(quote.usd),
              minutes: minutes(quote.secs),
              gpu: quote.gpu,
            })
          : t("loraWizard.optPodNoQuote");
  const issue = option.problem
    ? t("loraWizard.optProblem")
    : !trainer.keySet
      ? t(trainer.local ? "loraWizard.needsSetup" : "loraWizard.needsKey")
      : !fitsGpu(trainer)
        ? t("loraWizard.needsVram", { gb: spec.vram_gb })
        : null;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      className={cx("train-option", selected && "is-on")}
      onClick={onPick}
    >
      <span className="t-strong">
        {t(`loraWizard.kind.${kind}`, {
          provider: shortProvider(trainer),
        })}
      </span>
      <span className="t-meta fg-2">{spec.name}</span>
      <span className="t-mono t-meta fg-2">{facts}</span>
      {issue && <span className="t-meta warn-text">{issue}</span>}
    </button>
  );
}

/** Estimate on the default GPU (cheapest free cloud first), from live or list prices. */
function usePodQuote(trainer: TrainerInfo | null, steps: number | null) {
  const [offers, setOffers] = useState<PodOffers | null>(null);
  useEffect(() => {
    if (!trainer) return;
    podOffers(trainer.provider, trainer.spec.id).then(setOffers, () => undefined);
  }, [trainer?.provider, trainer?.spec.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!trainer || !offers) return null;
  const cloud = offers.clouds[0] ?? "SECURE";
  const gpu =
    offers.gpus.find((g) => g.id === offers.defaultGpu) ??
    sortOffers(offers.gpus, cloud).find((g) => g.availability !== "NONE");
  const est = gpu ? podEstimate(trainer.spec, gpu, cloud, steps) : null;
  return est && gpu ? { ...est, gpu: gpu.name } : null;
}

/**
 * Rented GPU: GPU and cloud tier with the hourly price, the estimated total and the cost limit (the
 * pod is deleted when its price × runtime reaches it). Reports the choice and the estimate.
 */
function PodSetup({
  trainer,
  steps,
  initial,
  onChange,
}: {
  trainer: TrainerInfo;
  steps: number | null;
  initial: PodPick | null;
  onChange: (v: PodPick | null) => void;
}) {
  const { t } = useTranslation();
  const [offers, setOffers] = useState<PodOffers | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gpu, setGpu] = useState(initial?.choice.gpu ?? "");
  const [cloud, setCloud] = useState<"SECURE" | "COMMUNITY">(initial?.choice.cloud ?? "SECURE");
  const [cap, setCap] = useState<string | null>(initial ? String(initial.choice.maxUsd) : null);
  useEffect(() => {
    podOffers(trainer.provider, trainer.spec.id).then(
      (o) => {
        setOffers(o);
        if (initial) return;
        const c = o.clouds[0] ?? "SECURE";
        setCloud(c);
        // A sold-out default would only hit the capacity error: take the cheapest free one instead.
        const free = sortOffers(o.gpus, c).filter(
          (g) => g.availability !== "NONE" && g.usdPerHr[c] !== undefined,
        );
        setGpu((free.find((g) => g.id === o.defaultGpu) ?? free[0] ?? o.gpus[0])?.id ?? "");
      },
      (e: unknown) => setError(String(e)),
    );
  }, [trainer.provider, trainer.spec.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const offer = offers?.gpus.find((g) => g.id === gpu);
  const est = offer ? podEstimate(trainer.spec, offer, cloud, steps) : null;
  const maxUsd = cap === null ? (est ? defaultCap(est.usd) : 0) : Number(cap) || 0;
  const below = !!est && maxUsd < est.usd;
  useEffect(() => {
    onChange(
      est && offer && !below
        ? { choice: { gpu, cloud, maxUsd }, usd: est.usd, secs: est.secs, gpuName: offer.name }
        : null,
    );
  }, [est?.usd, est?.secs, gpu, cloud, maxUsd, below]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <p className="t-meta err-text">{error}</p>;
  if (!offers) return <p className="t-meta fg-3">{t("loraWizard.podLoading")}</p>;
  return (
    <div className="wizard-grid">
      <span className="t-label">{t("loraWizard.podGpu")}</span>
      <Select
        aria-label={t("loraWizard.podGpu")}
        value={gpu}
        onValueChange={setGpu}
        options={sortOffers(offers.gpus, cloud).map((g) => ({
          value: g.id,
          disabled: g.availability === "NONE",
          label: t(g.availability ? "loraWizard.podGpuOptionStock" : "loraWizard.podGpuOption", {
            name: g.name,
            vram: g.vramGb,
            price: g.usdPerHr[cloud] === undefined ? "—" : formatUsd(g.usdPerHr[cloud] ?? 0),
            stock: g.availability ? t(`loraWizard.podStock.${g.availability}`) : "",
          }),
        }))}
      />
      <span className="t-label">{t("loraWizard.podCloud")}</span>
      <Segmented
        mono
        aria-label={t("loraWizard.podCloud")}
        value={cloud}
        onValueChange={(v) => setCloud(v as "SECURE" | "COMMUNITY")}
        options={offers.clouds.map((c) => ({ value: c, label: t(`loraWizard.cloud.${c}`) }))}
      />
      <span className="t-label">{t("loraWizard.podLimit")}</span>
      <Field
        hint={t("loraWizard.podLimitHint")}
        error={below ? t("loraWizard.podLimitLow") : undefined}
      >
        {(id) => (
          <Input
            id={id}
            mono
            type="number"
            min={0}
            step={0.5}
            value={cap ?? (est ? String(defaultCap(est.usd)) : "")}
            onChange={(e) => setCap(e.target.value)}
          />
        )}
      </Field>
      <p className="t-mono t-meta fg-2 wizard-wide">
        {est && offer
          ? t("loraWizard.podFacts", {
              perHour: formatUsd(offer.usdPerHr[cloud] ?? 0),
              minutes: minutes(est.secs),
              price: formatUsd(est.usd),
              source: t(offer.live ? "loraWizard.podLive" : "loraWizard.podList"),
            })
          : t("loraWizard.podNoPrice")}
      </p>
      <p className="t-meta fg-3 wizard-wide">{t("loraWizard.podFallbackHint")}</p>
    </div>
  );
}
