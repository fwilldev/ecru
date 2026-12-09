import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Check, Download, GraduationCap, Plus, Sparkles, Wand2 } from "lucide-react";
import {
  Button,
  Dialog,
  EmptyState,
  Field,
  Input,
  PanelHeader,
  ScrollArea,
  Section,
  Segmented,
  Select,
  Textarea,
  cx,
  toast,
} from "../../components";
import { formatUsd } from "../../catalog/price";
import type { CatalogModel } from "../../catalog/types";
import {
  baseModelsList,
  datasetExport,
  enginesList,
  podOffers,
  trainingStart,
  type BaseModel,
  type Character,
  type PodChoice,
  type PodOffers,
  type TrainerInfo,
} from "../../core";
import { characterModels } from "../../characters/characters";
import {
  GROUPS,
  datasetModel,
  datasetPrompts,
  defaultCap,
  defaultTrigger,
  podEstimate,
  sortOffers,
  stepsFor,
  trainingEstimate,
  withTrigger,
  type VariationGroup,
} from "../../characters/dataset";
import { runStep, stepEstimate, type Step } from "../../characters/studio";
import { PROVIDERS } from "../../data/catalog";
import { budgetLeft, catalogOf, live, useStudio } from "../../data/store";
import { runAi } from "../../prompt-ai/state";
import { navigate } from "../../shell/routes";
import { inTauri } from "../../shell/window-controls";
import { TrainingList } from "../loras/TrainingList";
import {
  baseProblem,
  engineGroups,
  groupArchs,
  sourceLabel,
  trainersFor,
} from "../../loras/engines";
import { AddBaseModel } from "./AddBaseModel";
import { ModelChoice } from "./Characters";
import { Thumb } from "./common";
import { characterText, parseCharacter } from "../../characters/fields";

const fail = (title: string) => (err: unknown) =>
  toast({ tone: "err", title, description: String(err instanceof Error ? err.message : err) });

interface Item {
  assetId: string;
  on: boolean;
  caption: string;
}

/**
 * Guided LoRA setup for one character: (a) more images from the character set with a cheap edit
 * model, (b) captions with the trigger word (prompt AI or by hand), (c) the dataset as a zip and
 * (d) a training run at a provider whose package declares a trainer. The result joins the LoRA
 * library linked to the character (core, `training.rs`).
 */
export function LoraWizard({ character, onBack }: { character: Character; onBack: () => void }) {
  const { t } = useTranslation();
  const catalog = useStudio(catalogOf);
  const models = characterModels(catalog);
  const [model, setModel] = useState<CatalogModel | undefined>(() => datasetModel(models));
  const [groups, setGroups] = useState<VariationGroup[]>([...GROUPS]);
  const [count, setCount] = useState(12);
  const [items, setItems] = useState<Item[]>(() =>
    character.images.map((i) => ({ assetId: i.assetId, on: true, caption: "" })),
  );
  const [busy, setBusy] = useState<{ done: number; of: number } | null>(null);
  const [captioning, setCaptioning] = useState(false);
  const [trigger, setTrigger] = useState(() => defaultTrigger(character.name));
  const left = useStudio(budgetLeft);

  const anchors = ["face", "body"]
    .map((v) => character.images.find((i) => i.view === v)?.assetId)
    .filter((x): x is string => !!x);
  const steps: Step[] = model
    ? datasetPrompts(
        characterText(parseCharacter(character.description).fields),
        groups,
        count,
      ).map((prompt, i) => ({
        view: i % 6 === 5 ? "face" : "body",
        model,
        prompt,
        refs: anchors.slice(0, Math.max(1, Math.min(anchors.length, refsOf(model)))),
        count: 1,
        draft: true,
        character: character.name,
      }))
    : [];
  const cost = steps.reduce((sum, s) => sum + (stepEstimate(s)?.totalUsd ?? 0), 0);
  const floor = steps.some((s) => stepEstimate(s)?.floor);
  const over = left !== null && cost > left + 1e-9;
  const chosen = items.filter((i) => i.on);

  const generate = () => {
    if (!steps.length || busy) return;
    if (over) {
      toast({ tone: "warn", title: t("composer.blocker.budget") });
      return;
    }
    setBusy({ done: 0, of: steps.length });
    let done = 0;
    void Promise.allSettled(
      steps.map((s) =>
        runStep(s).then((made) => {
          done += 1;
          setBusy({ done, of: steps.length });
          setItems((list) => [
            ...list,
            ...made.map((a) => ({ assetId: a.id, on: true, caption: "" })),
          ]);
        }),
      ),
    ).then((results) => {
      setBusy(null);
      const failed = results.filter((r) => r.status === "rejected");
      if (failed.length)
        fail(t("loraWizard.someFailed", { count: failed.length }))(
          (failed[0] as PromiseRejectedResult).reason,
        );
    });
  };

  /** Captions one image after the other with the Describe model (vision) and the caption prompt. */
  const captionAll = async () => {
    setCaptioning(true);
    for (const it of items.filter((i) => i.on && !i.caption.trim())) {
      const text = await new Promise<string | null>((resolve) =>
        runAi(
          "characterCaption",
          { prompt: "", modality: "image", imageAssetId: it.assetId },
          { onText: () => undefined, onDone: resolve, onError: () => resolve(null) },
        ),
      );
      if (text === null) {
        toast({ tone: "err", title: t("loraWizard.captionFailed") });
        break;
      }
      setItems((list) =>
        list.map((x) => (x.assetId === it.assetId ? { ...x, caption: oneLine(text) } : x)),
      );
    }
    setCaptioning(false);
  };

  const dataset = () =>
    chosen.map((i) => ({ assetId: i.assetId, caption: withTrigger(i.caption, trigger) }));

  return (
    <div className="page">
      <PanelHeader
        title={t("loraWizard.title", { name: character.name })}
        actions={
          <Button size="sm" variant="ghost" icon={<ArrowLeft />} onClick={onBack}>
            {t("characters.back")}
          </Button>
        }
      />
      <ScrollArea className="page-body scroll-root">
        <div className="refs-col lora-wizard">
          <p className="fg-2">{t("loraWizard.intro")}</p>

          <Section label={t("loraWizard.datasetTitle")}>
            {models.length === 0 ? (
              <p className="fg-3">{t("loraWizard.noModel")}</p>
            ) : (
              <div className="wizard-grid">
                <span className="t-label">{t("characters.editModel")}</span>
                <ModelChoice
                  label={t("characters.editModel")}
                  models={models.map((x) => x.model)}
                  suitable={(m) => !!models.find((x) => x.model === m)?.suitable}
                  value={model}
                  onChange={setModel}
                />
                <span className="t-label">{t("loraWizard.vary")}</span>
                <div className="chips" role="group" aria-label={t("loraWizard.vary")}>
                  {GROUPS.map((g) => (
                    <button
                      key={g}
                      type="button"
                      className="chip"
                      aria-pressed={groups.includes(g)}
                      onClick={() =>
                        setGroups(
                          groups.includes(g) ? groups.filter((x) => x !== g) : [...groups, g],
                        )
                      }
                    >
                      {t(`loraWizard.group.${g}`)}
                    </button>
                  ))}
                </div>
                <span className="t-label">{t("loraWizard.count")}</span>
                <Segmented
                  mono
                  aria-label={t("loraWizard.count")}
                  value={String(count)}
                  onValueChange={(v) => setCount(Number(v))}
                  options={[4, 8, 12, 16].map((n) => ({ value: String(n), label: String(n) }))}
                />
              </div>
            )}
            <div className="wizard-actions">
              <Button
                variant="primary"
                icon={<Wand2 />}
                loading={!!busy}
                disabled={!model || !!busy || !anchors.length}
                onClick={generate}
              >
                {busy
                  ? t("loraWizard.generating", { done: busy.done, of: busy.of })
                  : t("loraWizard.generate", { count })}
              </Button>
              <span className={over ? "t-mono t-meta err-text" : "t-mono t-meta fg-2"}>
                {t(floor ? "characters.costFloor" : "characters.cost", { price: formatUsd(cost) })}
              </span>
            </div>
            <p className="t-meta fg-3">{t("loraWizard.adultNote")}</p>
          </Section>

          <Section
            label={t("loraWizard.reviewTitle")}
            aux={
              <span className="t-mono fg-3">
                {t("loraWizard.selected", { n: chosen.length, total: items.length })}
              </span>
            }
          >
            <div className="wizard-grid">
              <span className="t-label">{t("loraWizard.trigger")}</span>
              <Input
                mono
                aria-label={t("loraWizard.trigger")}
                value={trigger}
                onChange={(e) => setTrigger(e.target.value.replace(/\s+/g, "_"))}
              />
            </div>
            <div className="wizard-actions">
              <Button
                icon={<Sparkles />}
                loading={captioning}
                disabled={captioning || !chosen.length}
                onClick={() => void captionAll()}
              >
                {t("loraWizard.captionAll")}
              </Button>
              <span className="t-meta fg-3">{t("loraWizard.captionHint")}</span>
            </div>
            <div className="dataset-grid">
              {items.map((it) => (
                <div key={it.assetId} className={cx("dataset-item", !it.on && "is-off")}>
                  <button
                    type="button"
                    className="dataset-pick"
                    aria-pressed={it.on}
                    aria-label={t(it.on ? "loraWizard.deselect" : "loraWizard.select")}
                    onClick={() =>
                      setItems(
                        items.map((x) => (x.assetId === it.assetId ? { ...x, on: !x.on } : x)),
                      )
                    }
                  >
                    <Thumb id={it.assetId} />
                    {it.on && <Check aria-hidden />}
                  </button>
                  <Textarea
                    aria-label={t("loraWizard.caption")}
                    rows={3}
                    value={it.caption}
                    disabled={!it.on}
                    placeholder={t("loraWizard.captionPlaceholder")}
                    onChange={(e) =>
                      setItems(
                        items.map((x) =>
                          x.assetId === it.assetId ? { ...x, caption: e.target.value } : x,
                        ),
                      )
                    }
                  />
                  <span className="t-mono t-meta fg-3 dataset-final">
                    {withTrigger(it.caption, trigger)}
                  </span>
                </div>
              ))}
            </div>
          </Section>

          <TrainSection
            character={character}
            trigger={trigger}
            dataset={dataset}
            images={chosen.length}
          />
          <TrainingList characterId={character.id} />
        </div>
      </ScrollArea>
    </div>
  );
}

const refsOf = (m: CatalogModel) => (m.media.images ?? []).reduce((n, s) => n + s.max, 0);
const oneLine = (s: string) =>
  s
    .replace(/\s+/g, " ")
    .replace(/^["']|["']$/g, "")
    .trim();

/** A local preset fits the GPU set in Settings › Local (unknown memory: the user decides). */
export const fitsGpu = (x: TrainerInfo) =>
  !x.local || !x.spec.vram_gb || !x.vramGb || x.vramGb >= x.spec.vram_gb;

function TrainSection({
  character,
  trigger,
  dataset,
  images,
}: {
  character: Character;
  trigger: string;
  dataset: () => { assetId: string; caption: string }[];
  images: number;
}) {
  const { t } = useTranslation();
  const trainers = useStudio((s) => s.trainers);
  const groups = engineGroups(trainers);
  const fixed = trainers.filter((x) => !x.spec.engine);
  const [pick, setPick] = useState(() => {
    const ready = fixed.find((x) => x.keySet && fitsGpu(x));
    if (ready) return `${ready.provider}|${ready.spec.id}`;
    const group = groups.find((g) => trainers.some((x) => x.provider === g.provider && x.keySet));
    if (group) return `group|${group.provider}`;
    const any = fixed[0];
    return any ? `${any.provider}|${any.spec.id}` : groups[0] ? `group|${groups[0].provider}` : "";
  });
  const group = pick.startsWith("group|") ? pick.slice(6) : null;
  const [bases, setBases] = useState<BaseModel[]>([]);
  const [baseId, setBaseId] = useState("");
  const [engineId, setEngineId] = useState("");
  const [adding, setAdding] = useState(false);
  const loadBases = () =>
    baseModelsList().then(
      (l) => setBases(l ?? []),
      () => undefined,
    );
  const [archNames, setArchNames] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!inTauri) return;
    void loadBases();
    enginesList().then(
      (e) => setArchNames(Object.fromEntries(e.architectures.map((a) => [a.id, a.name]))),
      () => undefined,
    );
  }, []);
  const archName = (id: string) => archNames[id] ?? id;
  const archs = group ? groupArchs(trainers, group) : new Set<string | undefined>();
  const base =
    bases.find((b) => b.id === baseId) ??
    (group ? bases.find((b) => archs.has(b.arch)) : undefined);
  const choices = group && base ? trainersFor(trainers, group, base) : [];
  const [steps, setSteps] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [starting, setStarting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const trainer = group
    ? (choices.find((c) => c.spec.id === engineId) ?? choices[0])
    : trainers.find((x) => `${x.provider}|${x.spec.id}` === pick);
  const problem = group && trainer && base ? baseProblem(trainer, base) : null;
  const noEngine = !!group && !!base && !choices.length;
  const needsToken = !!group && !!base?.gated && !!trainer && !trainer.hfToken;
  const [pod, setPod] = useState<{ choice: PodChoice; usd: number; secs: number } | null>(null);
  const usd = trainer?.spec.pod
    ? (pod?.usd ?? null)
    : trainer
      ? trainingEstimate(trainer.spec, steps)
      : null;
  const missingEnv = trainer?.missingEnv ?? [];
  const sendSteps = trainer?.spec.steps ? stepsFor(trainer.spec, steps) : null;
  const tooFew = !!trainer && images < trainer.spec.min_images;
  const tooMany = !!trainer?.spec.max_images && images > trainer.spec.max_images;
  const tooSmall = !!trainer && !fitsGpu(trainer);

  const exportZip = () => {
    if (!inTauri) return toast({ tone: "info", title: t("references.desktopOnly") });
    setExporting(true);
    datasetExport(character.name, trigger, dataset())
      .then(
        (path) => toast({ tone: "ok", title: t("loraWizard.exported"), description: path }),
        fail(t("loraWizard.exportFailed")),
      )
      .finally(() => setExporting(false));
  };

  const start = () => {
    if (!trainer || usd === null) return;
    setStarting(true);
    trainingStart({
      characterId: character.id,
      provider: trainer.provider,
      trainer: trainer.spec.id,
      name: t("loraWizard.loraName", { name: character.name }),
      triggerWord: trigger,
      steps: sendSteps,
      images: dataset(),
      confirmedUsd: usd,
      pod: trainer.spec.pod ? pod?.choice : undefined,
      baseModel: trainer.spec.engine ? base?.id : undefined,
    })
      .then(
        () => {
          setConfirm(false);
          toast({ tone: "info", title: t("training.started") });
          return live.loadTrainings();
        },
        fail(t("training.startFailed")),
      )
      .finally(() => setStarting(false));
  };

  return (
    <Section label={t("loraWizard.trainTitle")}>
      <div className="wizard-actions">
        <Button icon={<Download />} loading={exporting} disabled={!images} onClick={exportZip}>
          {t("loraWizard.export", { count: images })}
        </Button>
        <span className="t-meta fg-3">{t("loraWizard.exportHint")}</span>
      </div>
      {trainers.length === 0 ? (
        <EmptyState compact icon={<GraduationCap />} title={t("loraWizard.noTrainer")} />
      ) : (
        <div className="wizard-grid">
          <span className="t-label">{t("loraWizard.trainer")}</span>
          <Select
            aria-label={t("loraWizard.trainer")}
            value={pick}
            onValueChange={(v) => {
              setPick(v);
              setSteps(null);
              setEngineId("");
            }}
            options={[
              ...fixed.map((x) => ({
                value: `${x.provider}|${x.spec.id}`,
                label: `${x.spec.name} · ${PROVIDERS[x.provider] ?? x.providerName}${
                  !fitsGpu(x)
                    ? ` · ${t("loraWizard.needsVram", { gb: x.spec.vram_gb })}`
                    : x.keySet
                      ? ""
                      : ` · ${t(x.local ? "loraWizard.needsSetup" : "loraWizard.needsKey")}`
                }`,
              })),
              ...groups.map((g) => ({
                value: `group|${g.provider}`,
                label: t(g.local ? "baseModels.groupLocal" : "baseModels.groupPod", {
                  provider: PROVIDERS[g.provider] ?? g.providerName,
                }),
              })),
            ]}
          />
          {group && (
            <>
              <span className="t-label">{t("baseModels.base")}</span>
              <div className="wizard-base">
                <Select
                  aria-label={t("baseModels.base")}
                  value={base?.id ?? ""}
                  placeholder={t("baseModels.pick")}
                  onValueChange={(v) => {
                    setBaseId(v);
                    setEngineId("");
                    setSteps(null);
                  }}
                  options={bases.map((b) => ({
                    value: b.id,
                    disabled: !archs.has(b.arch),
                    label: `${b.name} · ${archName(b.arch)}${
                      b.suggested ? ` · ${t("baseModels.suggested")}` : ""
                    }${archs.has(b.arch) ? "" : ` · ${t("baseModels.notHere")}`}`,
                  }))}
                />
                <Button size="sm" icon={<Plus />} onClick={() => setAdding(true)}>
                  {t("baseModels.add")}
                </Button>
              </div>
              {choices.length > 1 && (
                <>
                  <span className="t-label">{t("baseModels.engine")}</span>
                  <Segmented
                    mono
                    aria-label={t("baseModels.engine")}
                    value={trainer?.spec.id ?? ""}
                    onValueChange={(v) => {
                      setEngineId(v);
                      setSteps(null);
                    }}
                    options={choices.map((c) => ({
                      value: c.spec.id,
                      label: c.spec.id.split(":")[0] ?? c.spec.id,
                    }))}
                  />
                </>
              )}
            </>
          )}
          {trainer?.spec.steps && (
            <>
              <span className="t-label">{t("loraWizard.steps")}</span>
              <Field hint={t("loraWizard.stepsHint", { def: trainer.spec.steps.default })}>
                {(id) => (
                  <Input
                    id={id}
                    mono
                    type="number"
                    min={trainer.spec.steps?.min}
                    max={trainer.spec.steps?.max}
                    value={String(sendSteps ?? "")}
                    onChange={(e) => setSteps(Number(e.target.value) || null)}
                  />
                )}
              </Field>
            </>
          )}
        </div>
      )}
      {group && base && (
        <p className="t-mono t-meta fg-3">
          {t("baseModels.facts", {
            source: sourceLabel(base.source),
            family: base.baseFamily,
            license: base.license ?? t("baseModels.licenseUnknown"),
          })}
        </p>
      )}
      {noEngine && base && (
        <p className="t-meta warn-text">
          {t("baseModels.noEngine", { arch: archName(base.arch) })}
        </p>
      )}
      {problem && base && (
        <p className="t-meta warn-text">
          {t(`baseModels.problem.${problem}`, { name: base.name })}
        </p>
      )}
      {needsToken && base && (
        <p className="t-meta warn-text">{t("baseModels.gated", { name: base.name })}</p>
      )}
      {trainer?.spec.dataset_note && <p className="t-meta fg-2">{trainer.spec.dataset_note}</p>}
      {trainer?.spec.vram_note && (
        <p className="t-mono t-meta fg-3">
          {t("baseModels.vram", { gb: trainer.spec.vram_gb, note: trainer.spec.vram_note })}
        </p>
      )}
      {trainer?.spec.pod && !problem && (
        <PodSetup
          key={`${pick}|${trainer.spec.id}`}
          trainer={trainer}
          steps={sendSteps}
          onChange={setPod}
        />
      )}
      {adding && (
        <AddBaseModel
          onClose={() => setAdding(false)}
          onSaved={(m) => {
            setAdding(false);
            void loadBases().then(() => setBaseId(m.id));
          }}
        />
      )}
      {missingEnv.length > 0 && (
        <p className="t-meta warn-text">
          {t("loraWizard.needsEnv", {
            names: missingEnv.join(", "),
            provider: trainer?.providerName,
          })}
        </p>
      )}
      {trainer && !trainer.spec.pod && (
        <p className="t-mono t-meta fg-2">
          {t("loraWizard.trainFacts", {
            price: usd === null ? "—" : formatUsd(usd),
            duration: trainer.spec.duration ?? "—",
            family: trainer.spec.base_family,
            min: trainer.spec.min_images,
          })}
        </p>
      )}
      {tooSmall && trainer && (
        <p className="t-meta warn-text">
          {t("loraWizard.vramShort", {
            name: trainer.spec.name,
            need: trainer.spec.vram_gb,
            have: trainer.vramGb,
          })}
        </p>
      )}
      {(tooFew || tooMany) && trainer && (
        <p className="t-meta err-text">
          {tooFew
            ? t("loraWizard.tooFew", { min: trainer.spec.min_images })
            : t("loraWizard.tooMany", { max: trainer.spec.max_images })}
        </p>
      )}
      <div className="wizard-actions">
        <Button
          variant="primary"
          icon={<GraduationCap />}
          disabled={
            !trainer ||
            !trainer.keySet ||
            usd === null ||
            tooFew ||
            tooMany ||
            tooSmall ||
            missingEnv.length > 0 ||
            !!problem ||
            needsToken ||
            (!!group && !base) ||
            !trigger
          }
          onClick={() => setConfirm(true)}
        >
          {t("loraWizard.train")}
        </Button>
        {trainer && !trainer.keySet && (
          <Button variant="ghost" onClick={() => navigate("settings")}>
            {trainer.local
              ? t("loraWizard.setUpLocal")
              : t("loraWizard.addKey", {
                  provider: PROVIDERS[trainer.provider] ?? trainer.provider,
                })}
          </Button>
        )}
      </div>
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t("loraWizard.confirmTitle")}
        description={
          trainer?.spec.pod && pod
            ? t("loraWizard.confirmPodBody", {
                price: formatUsd(pod.usd),
                limit: formatUsd(pod.choice.maxUsd),
                gpu: pod.choice.gpu,
                trainer: trainer.spec.name,
                count: images,
                trigger,
              })
            : t("loraWizard.confirmBody", {
                price: usd === null ? "—" : formatUsd(usd),
                provider: trainer ? (PROVIDERS[trainer.provider] ?? trainer.provider) : "",
                trainer: trainer?.spec.name ?? "",
                count: images,
                trigger,
              })
        }
        footer={
          <>
            <Button onClick={() => setConfirm(false)}>{t("common.cancel")}</Button>
            <Button variant="primary" loading={starting} disabled={starting} onClick={start}>
              {t("loraWizard.confirmAction", { price: usd === null ? "—" : formatUsd(usd) })}
            </Button>
          </>
        }
      />
    </Section>
  );
}

const minutes = (secs: number) => Math.max(1, Math.round(secs / 60));

/**
 * Rented GPU: GPU and cloud tier with the hourly price, the estimated total and the cost limit (the
 * pod is deleted when its price × runtime reaches it). Reports the choice and the estimate.
 */
function PodSetup({
  trainer,
  steps,
  onChange,
}: {
  trainer: TrainerInfo;
  steps: number | null;
  onChange: (v: { choice: PodChoice; usd: number; secs: number } | null) => void;
}) {
  const { t } = useTranslation();
  const [offers, setOffers] = useState<PodOffers | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gpu, setGpu] = useState("");
  const [cloud, setCloud] = useState<"SECURE" | "COMMUNITY">("SECURE");
  const [cap, setCap] = useState<string | null>(null);
  useEffect(() => {
    podOffers(trainer.provider, trainer.spec.id).then(
      (o) => {
        setOffers(o);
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
  }, [trainer.provider, trainer.spec.id]);
  const offer = offers?.gpus.find((g) => g.id === gpu);
  const est = offer ? podEstimate(trainer.spec, offer, cloud, steps) : null;
  const maxUsd = cap === null ? (est ? defaultCap(est.usd) : 0) : Number(cap) || 0;
  const below = !!est && maxUsd < est.usd;
  useEffect(() => {
    onChange(
      est && !below ? { choice: { gpu, cloud, maxUsd }, usd: est.usd, secs: est.secs } : null,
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
