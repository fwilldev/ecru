import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  ArrowRight,
  Download,
  GraduationCap,
  ImagePlus,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import {
  Button,
  Dialog,
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  PanelHeader,
  ScrollArea,
  Section,
  Segmented,
  Slider,
  Switch,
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
  trainingStart,
  type BaseModel,
  type CaptionStyle,
  type Character,
  type EnginesInfo,
} from "../../core";
import { characterModels } from "../../characters/characters";
import {
  DEFAULT_SHOTS,
  MAX_SHOTS,
  MIN_SHOTS,
  SHOT_GROUPS,
  assignSlots,
  datasetModel,
  defaultTrigger,
  migrateItems,
  shotCaption,
  shotList,
  shotPrompt,
  viewCaption,
  withTrigger,
  type Shot,
} from "../../characters/dataset";
import { characterText, parseCharacter } from "../../characters/fields";
import { runStep, stepEstimate, type Step } from "../../characters/studio";
import { PROVIDERS } from "../../data/catalog";
import { actions, budgetLeft, catalogOf, live, useStudio } from "../../data/store";
import { captionStyleFor } from "../../loras/base-models";
import { importCaption, type ImportItem } from "../../loras/dataset-import";
import {
  dropLoraDraft,
  loadLoraDrafts,
  loraDraftOf,
  saveLoraDraft,
  type DraftItem,
  type LoraDraft,
} from "../../loras/wizard-draft";
import { offerKey } from "../../data/catalog";
import { runAi } from "../../prompt-ai/state";
import { inTauri } from "../../shell/window-controls";
import { TrainingList } from "../loras/TrainingList";
import { ModelChoice } from "./Characters";
import { AssetPicker, Thumb } from "./common";
import { BaseStep } from "./WizardBase";
import { TrainStep, type TrainChoice } from "./WizardTrain";
import { CaptionFields, ImportStep } from "./WizardImport";

const fail = (title: string) => (err: unknown) =>
  toast({ tone: "err", title, description: String(err instanceof Error ? err.message : err) });

type Item = DraftItem;

const STEPS = [1, 2, 3, 4] as const;
type WizardStep = (typeof STEPS)[number];

/** Engines, architectures, base-model names and base models, loaded once (the mock in the browser). */
function useTrainingData() {
  const [info, setInfo] = useState<EnginesInfo | null>(null);
  const [bases, setBases] = useState<BaseModel[]>([]);
  const reload = () =>
    baseModelsList().then(
      (l) => setBases(l ?? []),
      () => undefined,
    );
  useEffect(() => {
    void enginesList().then(setInfo, () => undefined);
    void reload();
  }, []);
  return { info, bases, reload };
}

/**
 * Character LoRA in four steps, base model first: (1) the base model as Civitai names it, or an own
 * checkpoint; (2) the shot list filled with the character's views and cheap edits, captioned in the
 * base's style; (3) where to train it (the provider's own trainer, a rented GPU, this computer) with a
 * preset; (4) review and start. Going back keeps every choice.
 */
export function LoraWizard({ character, onBack }: { character: Character; onBack: () => void }) {
  // Work in progress is saved per character (app database) and restored when the wizard opens again.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void loadLoraDrafts().then(() => setReady(true));
  }, []);
  if (!ready) return <div className="page" aria-busy />;
  return <Wizard character={character} onBack={onBack} saved={loraDraftOf(character.id)} />;
}

function Wizard({
  character,
  onBack,
  saved,
}: {
  character: Character;
  onBack: () => void;
  saved: LoraDraft | null;
}) {
  const { t } = useTranslation();
  const [step, setStep] = useState<WizardStep>(saved?.step ?? 1);
  const [seen, setSeen] = useState<WizardStep>(saved?.seen ?? 1);
  const go = (s: WizardStep) => {
    setStep(s);
    setSeen((x) => (s > x ? s : x));
  };
  const { info, bases, reload } = useTrainingData();
  const [baseId, setBaseId] = useState<string | null>(saved?.baseId ?? null);
  const base = bases.find((b) => b.id === baseId);

  // Dataset (step 2).
  const catalog = useStudio(catalogOf);
  const models = characterModels(catalog);
  const [model, setModel] = useState<CatalogModel | undefined>(
    () =>
      models.find((x) => saved?.model && offerKey(x.model) === saved.model)?.model ??
      datasetModel(models),
  );
  const [count, setCount] = useState(saved?.count || DEFAULT_SHOTS);
  const [nsfw, setNsfw] = useState(saved?.nsfw ?? false);
  const shots = useMemo(() => shotList(count, nsfw), [count, nsfw]);
  const assigned = useMemo(() => assignSlots(shots, character.images), [shots, character.images]);
  /** slot id → image; `null`: dropped (the character's view is not used either). */
  const [items, setItems] = useState<Record<string, Item | null>>(() =>
    migrateItems(saved?.items ?? {}, shots, assigned),
  );
  // Import source (step 2 from a ZIP).
  const [source, setSource] = useState<LoraDraft["source"]>(saved?.source ?? "generate");
  const [imported, setImported] = useState<ImportItem[]>(saved?.imported ?? []);
  const [vision, setVisionState] = useState<LoraDraft["vision"]>(saved?.vision ?? null);
  const setVision = useCallback((v: LoraDraft["vision"]) => setVisionState(v), []);
  const [zipCaptions, setZipCaptions] = useState(saved?.zipCaptions ?? true);
  const itemOf = (s: Shot): Item | null => {
    const own = items[s.id];
    if (own !== undefined) return own;
    const a = assigned[s.id];
    return a ? { assetId: a, generated: false, caption: "" } : null;
  };
  const [trigger, setTrigger] = useState(() => saved?.trigger ?? defaultTrigger(character.name));
  const [styleOverride, setStyleOverride] = useState<CaptionStyle | null>(saved?.style ?? null);
  /** The user's references; `null`: the character's face and body views. */
  const [refPick, setRefPick] = useState<string[] | null>(saved?.refs ?? null);
  const style = styleOverride ?? (info ? captionStyleFor(base, info) : "natural");
  const captionOf = (s: Shot, it: Item) =>
    it.caption.trim() || (it.generated || it.own ? shotCaption(s, style) : viewCaption(s, style));
  const covered = shots.filter((s) => itemOf(s));
  const missing = shots.filter((s) => !itemOf(s));
  const fromZip = source === "import";
  const images = fromZip ? imported.length : covered.length;
  const dataset = () =>
    fromZip
      ? imported.map((it) => ({
          assetId: it.assetId,
          caption: withTrigger(importCaption(it, zipCaptions), trigger),
        }))
      : shots.flatMap((s) => {
          const it = itemOf(s);
          return it
            ? [{ assetId: it.assetId, caption: withTrigger(captionOf(s, it), trigger) }]
            : [];
        });

  const [train, setTrain] = useState<TrainChoice | null>(null);

  const draft: LoraDraft = {
    step: Math.min(step, 3) as LoraDraft["step"],
    seen: Math.min(seen, 3) as LoraDraft["seen"],
    baseId,
    model: model ? offerKey(model) : null,
    count,
    items,
    trigger,
    style: styleOverride,
    refs: refPick,
    nsfw,
    source,
    imported,
    vision,
    zipCaptions,
  };
  const json = JSON.stringify(draft);
  // Saved from the first change on (or right away when a draft was restored).
  const [first] = useState(json);
  const kept = saved !== null || json !== first;
  useEffect(() => {
    if (kept) saveLoraDraft(character.id, JSON.parse(json) as LoraDraft);
  }, [json, kept, character.id]);
  const discard = () => {
    dropLoraDraft(character.id);
    onBack();
  };

  return (
    <div className="page">
      <PanelHeader
        title={t("loraWizard.title", { name: character.name })}
        actions={
          <>
            {kept && (
              <>
                <span className="t-meta fg-3">{t("loraWizard.draftSaved")}</span>
                <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={discard}>
                  {t("loraWizard.draftDiscard")}
                </Button>
              </>
            )}
            <Button size="sm" variant="ghost" icon={<ArrowLeft />} onClick={onBack}>
              {t("characters.back")}
            </Button>
          </>
        }
      />
      <ScrollArea className="page-body scroll-root">
        <div className="refs-col lora-wizard">
          <ol className="wizard-steps" aria-label={t("loraWizard.stepsLabel")}>
            {STEPS.map((s) => (
              <li key={s}>
                <button
                  type="button"
                  className="wizard-step"
                  aria-current={s === step ? "step" : undefined}
                  disabled={s > seen}
                  onClick={() => go(s)}
                >
                  <span className="t-mono">{s}</span>
                  {t(`loraWizard.step.${s}`)}
                </button>
              </li>
            ))}
          </ol>

          {step === 1 && (
            <BaseStep
              info={info}
              bases={bases}
              value={baseId}
              onChange={(id) => {
                setBaseId(id);
                setTrain(null);
              }}
              onAdded={(m) => void reload().then(() => setBaseId(m.id))}
            />
          )}
          {step === 2 && (
            <Segmented
              aria-label={t("loraWizard.source")}
              value={source}
              onValueChange={(v) => setSource(v as LoraDraft["source"])}
              options={(["generate", "import"] as const).map((v) => ({
                value: v,
                label: t(`loraWizard.sourceOf.${v}`),
              }))}
            />
          )}
          {step === 2 && fromZip && (
            <ImportStep
              items={imported}
              setItems={setImported}
              vision={vision}
              setVision={setVision}
              zipCaptions={zipCaptions}
              setZipCaptions={setZipCaptions}
              style={style}
              setStyle={setStyleOverride}
              trigger={trigger}
              setTrigger={setTrigger}
            />
          )}
          {step === 2 && !fromZip && (
            <DatasetStep
              character={character}
              models={models}
              model={model}
              setModel={setModel}
              count={count}
              setCount={setCount}
              nsfw={nsfw}
              setNsfw={setNsfw}
              shots={shots}
              itemOf={itemOf}
              setItem={(id, it) => setItems((x) => ({ ...x, [id]: it }))}
              missing={missing}
              captionOf={captionOf}
              trigger={trigger}
              setTrigger={setTrigger}
              style={style}
              setStyle={setStyleOverride}
              refPick={refPick}
              setRefPick={setRefPick}
            />
          )}
          {step === 3 && base && info && (
            <TrainStep base={base} info={info} images={images} value={train} onChange={setTrain} />
          )}
          {step === 4 && base && (
            <ReviewStep
              character={character}
              base={base}
              images={images}
              style={style}
              trigger={trigger}
              train={train}
              dataset={dataset}
            />
          )}

          <div className="wizard-nav">
            {step > 1 && (
              <Button icon={<ArrowLeft />} onClick={() => go((step - 1) as WizardStep)}>
                {t("loraWizard.back")}
              </Button>
            )}
            {step < 4 && (
              <Button
                variant="primary"
                icon={<ArrowRight />}
                disabled={
                  (step === 1 && !base) ||
                  (step === 2 && (!images || !trigger)) ||
                  (step === 3 && !train?.ready)
                }
                onClick={() => go((step + 1) as WizardStep)}
              >
                {t("loraWizard.next")}
              </Button>
            )}
            {step === 2 && !fromZip && missing.length > 0 && (
              <span className="t-meta fg-3">
                {t("loraWizard.missingHint", { count: missing.length })}
              </span>
            )}
          </div>
          <TrainingList characterId={character.id} />
        </div>
      </ScrollArea>
    </div>
  );
}

/** `target` of the own-image pickers when they add to the references instead of a slot. */
const REFS = "__refs";

const refsOf = (m: CatalogModel) => (m.media.images ?? []).reduce((n, s) => n + s.max, 0);
const oneLine = (s: string) =>
  s
    .replace(/\s+/g, " ")
    .replace(/^["']|["']$/g, "")
    .trim();

/**
 * The fixed shot list (12–100 images, at most 12 portraits, the rest upper and full body; +4 nude
 * extras with "NSFW enabled"). The
 * character's views fill their slots first; missing slots are made with the cheap edit model (price
 * shown, budget respected). Each image can be dropped or made again; captions follow the base's style.
 */
function DatasetStep({
  character,
  models,
  model,
  setModel,
  count,
  setCount,
  nsfw,
  setNsfw,
  shots,
  itemOf,
  setItem,
  missing,
  captionOf,
  trigger,
  setTrigger,
  style,
  setStyle,
  refPick,
  setRefPick,
}: {
  character: Character;
  models: ReturnType<typeof characterModels>;
  model: CatalogModel | undefined;
  setModel: (m: CatalogModel) => void;
  count: number;
  setCount: (n: number) => void;
  nsfw: boolean;
  setNsfw: (v: boolean) => void;
  shots: Shot[];
  itemOf: (s: Shot) => Item | null;
  setItem: (slot: string, it: Item | null) => void;
  missing: Shot[];
  captionOf: (s: Shot, it: Item) => string;
  trigger: string;
  setTrigger: (s: string) => void;
  style: CaptionStyle;
  setStyle: (s: CaptionStyle) => void;
  refPick: string[] | null;
  setRefPick: (refs: string[] | null) => void;
}) {
  const { t } = useTranslation();
  const left = useStudio(budgetLeft);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [captioning, setCaptioning] = useState(false);
  const anchors = ["face", "body"]
    .map((v) => character.images.find((i) => i.view === v)?.assetId)
    .filter((x): x is string => !!x);
  const who = characterText(parseCharacter(character.description).fields);
  /** How many references the model takes (at least one). */
  const maxRefs = model ? Math.max(1, refsOf(model)) : 0;
  /** The references every generated image gets, capped at what the model takes. */
  const refs = (refPick ?? anchors).slice(0, maxRefs);
  // Own images: the slot the library picker or file dialog fills first; more images fill the
  // following missing slots in order.
  const [target, setTarget] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const placeOwn = (ids: string[]) => {
    if (target === REFS) {
      setRefPick([...new Set([...refs, ...ids])].slice(0, maxRefs));
      return;
    }
    if (!target) return;
    const free = [target, ...missing.map((s) => s.id).filter((id) => id !== target)];
    ids
      .slice(0, free.length)
      .forEach((assetId, i) =>
        setItem(free[i] as string, { assetId, generated: false, own: true, caption: "" }),
      );
    if (ids.length > free.length)
      toast({
        tone: "warn",
        title: t("loraWizard.ownNoSlot", { count: ids.length - free.length }),
      });
  };
  const importOwn = async (files: File[]) => {
    const ids = await Promise.all(
      files.filter((f) => f.type.startsWith("image/")).map((f) => actions.importAsset(f)),
    );
    placeOwn(ids.filter((x): x is string => !!x));
  };
  const stepOf = (s: Shot): Step | null =>
    model
      ? {
          view: s.group === "face" ? "face" : "body",
          model,
          prompt: shotPrompt(s, who),
          refs,
          count: 1,
          draft: true,
          character: character.name,
        }
      : null;
  const todo = missing.filter((s) => !busy.has(s.id));
  const cost = todo.reduce((sum, s) => {
    const st = stepOf(s);
    return sum + ((st && stepEstimate(st)?.totalUsd) || 0);
  }, 0);
  const floor = todo.some((s) => {
    const st = stepOf(s);
    return st && stepEstimate(st)?.floor;
  });
  const over = left !== null && cost > left + 1e-9;

  const make = (list: Shot[]) => {
    if (!list.length) return;
    if (over) {
      toast({ tone: "warn", title: t("composer.blocker.budget") });
      return;
    }
    setBusy((b) => new Set([...b, ...list.map((s) => s.id)]));
    void Promise.allSettled(
      list.map((s) => {
        const st = stepOf(s);
        if (!st) return Promise.reject(new Error(t("loraWizard.noModel")));
        return runStep(st)
          .then((made) => {
            const a = made[0];
            if (a) setItem(s.id, { assetId: a.id, generated: true, caption: "" });
          })
          .finally(() =>
            setBusy((b) => {
              const n = new Set(b);
              n.delete(s.id);
              return n;
            }),
          );
      }),
    ).then((results) => {
      const failed = results.filter((r) => r.status === "rejected");
      if (failed.length)
        fail(t("loraWizard.someFailed", { count: failed.length }))(
          (failed[0] as PromiseRejectedResult).reason,
        );
    });
  };

  /** Captions one image after the other with the Describe model, in the base's caption style. */
  const captionAll = async () => {
    setCaptioning(true);
    for (const s of shots) {
      const it = itemOf(s);
      if (!it || it.caption.trim()) continue;
      const text = await new Promise<string | null>((resolve) =>
        runAi(
          "characterCaption",
          { prompt: "", modality: "image", imageAssetId: it.assetId, captionStyle: style },
          { onText: () => undefined, onDone: resolve, onError: () => resolve(null) },
        ),
      );
      if (text === null) {
        toast({ tone: "err", title: t("loraWizard.captionFailed") });
        break;
      }
      setItem(s.id, { ...it, caption: oneLine(text) });
    }
    setCaptioning(false);
  };

  return (
    <>
      <Section
        label={t("loraWizard.datasetTitle")}
        aux={
          <span className="t-mono fg-3">
            {t("loraWizard.covered", { n: shots.length - missing.length, total: shots.length })}
          </span>
        }
      >
        <p className="fg-2 t-meta">{t("loraWizard.datasetIntro")}</p>
        <div className="wizard-grid">
          <span className="t-label">{t("loraWizard.count")}</span>
          <Slider
            aria-label={t("loraWizard.count")}
            value={count}
            min={MIN_SHOTS}
            max={MAX_SHOTS}
            step={1}
            format={(n) => (nsfw ? t("loraWizard.countPlus", { count: n }) : String(n))}
            onValueChange={setCount}
          />
          <span />
          <div>
            <Switch checked={nsfw} onCheckedChange={setNsfw} label={t("loraWizard.nsfw")} />
            <p className="t-meta fg-3">{t("loraWizard.nsfwHint")}</p>
          </div>
          <span className="t-label">{t("characters.editModel")}</span>
          {models.length === 0 ? (
            <p className="fg-3 t-meta">{t("loraWizard.noModel")}</p>
          ) : (
            <ModelChoice
              label={t("characters.editModel")}
              models={models.map((x) => x.model)}
              suitable={(m) => !!models.find((x) => x.model === m)?.suitable}
              value={model}
              onChange={setModel}
            />
          )}
          <CaptionFields
            trigger={trigger}
            setTrigger={setTrigger}
            style={style}
            setStyle={setStyle}
          />
          {model && (
            <>
              <span className="t-label">{t("loraWizard.refs")}</span>
              <div className="dataset-refs">
                {refs.map((id) => (
                  <span key={id} className="dataset-ref">
                    <Thumb id={id} />
                    <IconButton
                      size="sm"
                      className="dataset-ref-drop"
                      label={t("loraWizard.refDrop")}
                      icon={<X />}
                      onClick={() => setRefPick(refs.filter((x) => x !== id))}
                    />
                  </span>
                ))}
                {refs.length < maxRefs && (
                  <Menu>
                    <MenuTrigger asChild>
                      <IconButton
                        className="dataset-ref-add"
                        label={t("loraWizard.refAdd")}
                        icon={<Plus />}
                      />
                    </MenuTrigger>
                    <MenuContent>
                      <MenuItem
                        icon={<ImagePlus />}
                        onSelect={() => {
                          setTarget(REFS);
                          setPicking(true);
                        }}
                      >
                        {t("loraWizard.ownLibrary")}
                      </MenuItem>
                      <MenuItem
                        icon={<Upload />}
                        onSelect={() => {
                          setTarget(REFS);
                          fileInput.current?.click();
                        }}
                      >
                        {t("loraWizard.ownFiles")}
                      </MenuItem>
                    </MenuContent>
                  </Menu>
                )}
                <span className="t-mono t-meta fg-3">
                  {t("loraWizard.refsCount", { n: refs.length, max: maxRefs })}
                </span>
                {refPick !== null && (
                  <Button size="sm" variant="ghost" onClick={() => setRefPick(null)}>
                    {t("loraWizard.refsReset")}
                  </Button>
                )}
                <span className="t-meta fg-3">{t("loraWizard.refsHint")}</span>
              </div>
            </>
          )}
        </div>
        <div className="wizard-actions">
          <Button
            variant="primary"
            icon={<Wand2 />}
            loading={busy.size > 0}
            disabled={!model || !todo.length || !refs.length}
            onClick={() => make(todo)}
          >
            {busy.size
              ? t("loraWizard.generating", { count: busy.size })
              : t("loraWizard.generateMissing", { count: todo.length })}
          </Button>
          {todo.length > 0 && (
            <span className={over ? "t-mono t-meta err-text" : "t-mono t-meta fg-2"}>
              {t(floor ? "characters.costFloor" : "characters.cost", { price: formatUsd(cost) })}
            </span>
          )}
          <Button
            icon={<Sparkles />}
            loading={captioning}
            disabled={captioning || missing.length === shots.length}
            onClick={() => void captionAll()}
          >
            {t("loraWizard.captionAll")}
          </Button>
        </div>
        <p className="t-meta fg-3">
          {t(nsfw ? "loraWizard.adultNoteNsfw" : "loraWizard.adultNote")}
        </p>
        {!refs.length && <p className="t-meta warn-text">{t("loraWizard.noAnchors")}</p>}
      </Section>

      {SHOT_GROUPS.map((g) => {
        const list = shots.filter((s) => s.group === g);
        const have = list.filter((s) => itemOf(s)).length;
        return (
          <Section
            key={g}
            label={t(`loraWizard.group.${g}`)}
            aux={
              <span className="t-mono fg-3">
                {t("loraWizard.covered", { n: have, total: list.length })}
              </span>
            }
          >
            <div className="dataset-grid">
              {list.map((s) => {
                const it = itemOf(s);
                const working = busy.has(s.id);
                return (
                  <div key={s.id} className={cx("dataset-item", !it && "is-off")}>
                    <div className="dataset-slot">
                      {it ? <Thumb id={it.assetId} /> : <span className="dataset-missing" />}
                      <span className="t-meta dataset-slot-label">
                        {t("loraWizard.slotLabel", {
                          shot: t(`loraWizard.shot.${s.key}`),
                          state: t(
                            it
                              ? it.own
                                ? "loraWizard.slotOwn"
                                : it.generated
                                  ? "loraWizard.slotGenerated"
                                  : "loraWizard.slotCharacter"
                              : "loraWizard.slotMissing",
                          ),
                        })}
                      </span>
                    </div>
                    <div className="dataset-tools">
                      <Menu>
                        <MenuTrigger asChild>
                          <IconButton
                            size="sm"
                            label={t("loraWizard.addOwn")}
                            icon={<ImagePlus />}
                            disabled={working}
                          />
                        </MenuTrigger>
                        <MenuContent>
                          <MenuItem
                            icon={<ImagePlus />}
                            onSelect={() => {
                              setTarget(s.id);
                              setPicking(true);
                            }}
                          >
                            {t("loraWizard.ownLibrary")}
                          </MenuItem>
                          <MenuItem
                            icon={<Upload />}
                            onSelect={() => {
                              setTarget(s.id);
                              fileInput.current?.click();
                            }}
                          >
                            {t("loraWizard.ownFiles")}
                          </MenuItem>
                        </MenuContent>
                      </Menu>
                      <IconButton
                        size="sm"
                        label={t(it ? "loraWizard.regenerate" : "loraWizard.generateOne")}
                        icon={<RefreshCw className={working ? "spin" : undefined} />}
                        disabled={!model || working || !refs.length}
                        onClick={() => make([s])}
                      />
                      {it && (
                        <IconButton
                          size="sm"
                          label={t("loraWizard.drop")}
                          icon={<Trash2 />}
                          onClick={() => setItem(s.id, null)}
                        />
                      )}
                    </div>
                    {it && (
                      <Textarea
                        aria-label={t("loraWizard.caption")}
                        rows={3}
                        value={it.caption || captionOf(s, it)}
                        onChange={(e) => setItem(s.id, { ...it, caption: e.target.value })}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </Section>
        );
      })}
      <input
        ref={fileInput}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files?.length) void importOwn(Array.from(e.target.files));
          e.target.value = "";
        }}
      />
      <AssetPicker
        open={picking}
        onOpenChange={setPicking}
        onPick={(ids) => {
          setPicking(false);
          placeOwn(ids);
        }}
      />
    </>
  );
}

/** Summary, dataset export, cost-limit confirmation and the paid start. */
function ReviewStep({
  character,
  base,
  images,
  style,
  trigger,
  train,
  dataset,
}: {
  character: Character;
  base: BaseModel;
  images: number;
  style: CaptionStyle;
  trigger: string;
  train: TrainChoice | null;
  dataset: () => { assetId: string; caption: string }[];
}) {
  const { t } = useTranslation();
  const [confirm, setConfirm] = useState(false);
  const [starting, setStarting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const trainer = train?.option.trainer;
  const usd = train?.usd ?? null;
  const where = trainer
    ? t(`loraWizard.kind.${train.option.kind}`, {
        provider: PROVIDERS[trainer.provider] ?? trainer.providerName,
      })
    : "—";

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
    if (!train || !trainer || usd === null) return;
    setStarting(true);
    trainingStart({
      characterId: character.id,
      provider: trainer.provider,
      trainer: trainer.spec.id,
      name: t("loraWizard.loraName", { name: character.name }),
      triggerWord: trigger,
      steps: train.steps,
      images: dataset(),
      confirmedUsd: usd,
      pod: train.pod?.choice,
      baseModel: trainer.spec.engine ? base.id : undefined,
      advanced: train.advanced,
      captionStyle: style,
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

  const rows: [string, string][] = [
    [t("loraWizard.sum.base"), base.name],
    [
      t("loraWizard.sum.images"),
      t("loraWizard.sum.imagesValue", { count: images, style: t(`loraWizard.style.${style}`) }),
    ],
    [t("loraWizard.sum.trigger"), trigger],
    [t("loraWizard.sum.where"), trainer ? `${where} · ${trainer.spec.name}` : "—"],
    ...(train?.pod
      ? ([
          [
            t("loraWizard.sum.gpu"),
            t("loraWizard.sum.gpuValue", {
              gpu: train.pod.gpuName,
              cloud: t(`loraWizard.cloud.${train.pod.choice.cloud}`),
            }),
          ],
          [t("loraWizard.sum.limit"), formatUsd(train.pod.choice.maxUsd)],
        ] as [string, string][])
      : []),
    [t("loraWizard.sum.steps"), train?.steps ? String(train.steps) : "—"],
    [
      t("loraWizard.sum.estimate"),
      usd === null
        ? "—"
        : train?.minutes
          ? t("loraWizard.sum.estimateValue", { price: formatUsd(usd), minutes: train.minutes })
          : formatUsd(usd),
    ],
  ];

  return (
    <Section label={t("loraWizard.reviewTitle")}>
      <dl className="wizard-summary">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt className="t-label">{k}</dt>
            <dd className="t-mono">{v}</dd>
          </div>
        ))}
      </dl>
      {train?.warnings.map((w) => (
        <p key={w} className="t-meta warn-text">
          {w}
        </p>
      ))}
      <div className="wizard-actions">
        <Button
          variant="primary"
          icon={<GraduationCap />}
          disabled={!train?.ready || usd === null || !trigger || !images}
          onClick={() => setConfirm(true)}
        >
          {t("loraWizard.train")}
        </Button>
        <Button icon={<Download />} loading={exporting} disabled={!images} onClick={exportZip}>
          {t("loraWizard.export", { count: images })}
        </Button>
      </div>
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t("loraWizard.confirmTitle")}
        description={
          train?.pod
            ? t("loraWizard.confirmPodBody", {
                price: formatUsd(usd ?? 0),
                limit: formatUsd(train.pod.choice.maxUsd),
                gpu: train.pod.gpuName,
                trainer: trainer?.spec.name ?? "",
                count: images,
                trigger,
              })
            : t(
                train?.option.kind === "local"
                  ? "loraWizard.confirmLocalBody"
                  : "loraWizard.confirmBody",
                {
                  price: usd === null ? "—" : formatUsd(usd),
                  provider: trainer ? (PROVIDERS[trainer.provider] ?? trainer.provider) : "",
                  trainer: trainer?.spec.name ?? "",
                  count: images,
                  trigger,
                },
              )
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
