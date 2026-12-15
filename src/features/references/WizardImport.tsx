import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { FileArchive, RefreshCw, ScanEye, Trash2, X } from "lucide-react";
import {
  Button,
  IconButton,
  Input,
  Section,
  Segmented,
  Select,
  Switch,
  Tag,
  TextModelPicker,
  Textarea,
  cx,
  toast,
} from "../../components";
import { formatUsd } from "../../catalog/price";
import {
  datasetZipImport,
  intelSourceOpen,
  settingSet,
  settingsGet,
  type CaptionStyle,
} from "../../core";
import { MAX_PORTRAITS } from "../../characters/dataset";
import { live } from "../../data/store";
import {
  IMPORT_GROUPS,
  InvalidAnswer,
  analyzeImage,
  importCaption,
  importSummary,
  parseVisionAnswer,
  perImageUsd,
  pool,
  stripOldTrigger,
  type ImportItem,
  type VisionAnswer,
} from "../../loras/dataset-import";
import { aiState, choiceFor, loadAi, loadModels, useAi } from "../../prompt-ai/state";
import { inTauri } from "../../shell/window-controls";
import { Thumb } from "./common";
import { useExtras, type ExtrasCtx } from "./WizardExtras";
import { countLabel } from "../../loras/extras";

export type Choice = { providerId: string; model: string };

/** app.db: the vision model last used for a dataset import (JSON `{ providerId, model }`). */
const SETTING_VISION = "lora.importVision";

/** Vision models of the browser preview (no core, no paid call). */
const PREVIEW_VISION = {
  providers: [{ id: "preview", name: "Preview" }],
  models: {
    preview: [
      { id: "vision-mini", name: "Vision Mini", vision: true, price: [1e-7, 4e-7] },
      { id: "text-only", name: "Text Only", vision: false, price: [5e-8, 2e-7] },
    ],
  },
};

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Trigger word and caption style, shared by both sources of the dataset step. */
export function CaptionFields({
  trigger,
  setTrigger,
  style,
  setStyle,
}: {
  trigger: string;
  setTrigger: (s: string) => void;
  style: CaptionStyle;
  setStyle: (s: CaptionStyle) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <span className="t-label">{t("loraWizard.trigger")}</span>
      <Input
        mono
        aria-label={t("loraWizard.trigger")}
        value={trigger}
        onChange={(e) => setTrigger(e.target.value.replace(/\s+/g, "_"))}
      />
      <span />
      <span className="t-meta fg-3">{t("loraWizard.triggerHint")}</span>
      <span className="t-label">{t("loraWizard.captionStyle")}</span>
      <Segmented
        aria-label={t("loraWizard.captionStyle")}
        value={style}
        onValueChange={(v) => setStyle(v as CaptionStyle)}
        options={(["natural", "tags"] as const).map((v) => ({
          value: v,
          label: t(`loraWizard.style.${v}`),
        }))}
      />
    </>
  );
}

/**
 * The vision model of the import and of "Describe": the draft's, else the one last used, else the
 * Describe choice (picked once `enabled`). The browser preview lists two sample models (no core).
 */
export function useVision(vision: Choice | null, setVision: (v: Choice) => void, enabled = true) {
  const loaded = useAi((s) => s.loaded);
  const allProviders = useAi((s) => s.providers);
  const listed = useAi((s) => s.models);
  const providers = inTauri ? allProviders.filter((p) => p.keySet) : PREVIEW_VISION.providers;
  const models = (inTauri ? listed : PREVIEW_VISION.models) as typeof listed;
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    if (inTauri && !aiState().loaded) void loadAi().catch(() => undefined);
  }, []);
  useEffect(() => {
    if (vision || !enabled) return;
    if (!inTauri) return setVision({ providerId: "preview", model: "vision-mini" });
    if (!loaded) return;
    void settingsGet()
      .catch(() => ({}) as Record<string, string>)
      .then((s) => {
        let last: Choice | null = null;
        try {
          last = JSON.parse(s[SETTING_VISION] ?? "null") as Choice | null;
        } catch {
          last = null;
        }
        const pick = last ?? choiceFor("describe");
        if (pick) setVision(pick);
      });
  }, [vision, loaded, setVision, enabled]);
  const providerId = vision?.providerId;
  const have = !!providerId && !!models[providerId];
  useEffect(() => {
    if (!inTauri || !providerId || have) return;
    loadModels(providerId).then(
      () => setFailed(null),
      () => setFailed(providerId),
    );
  }, [providerId, have]);

  const choose = (v: Choice) => {
    setVision(v);
    if (inTauri) void settingSet(SETTING_VISION, JSON.stringify(v)).catch(() => undefined);
  };
  const current = providerId ? models[providerId]?.find((m) => m.id === vision?.model) : undefined;
  return {
    providers,
    models,
    current,
    canAnalyze: current?.vision === true,
    failed: failed === providerId && !have,
    choose,
    switchProvider: (id: string) => {
      const pickFrom = (l: (typeof listed)[string]) =>
        choose({ providerId: id, model: l.find((m) => m.vision === true)?.id ?? "" });
      const l = models[id];
      if (l) pickFrom(l);
      else void loadModels(id).then(pickFrom, () => setFailed(id));
    },
  };
}

/** One vision call (the preview's sample answers outside the app; `attempt` lets them refuse once). */
export function analyzeAsset(
  assetId: string,
  vision: Choice,
  style: CaptionStyle,
  classifyOnly: boolean,
  signal: AbortSignal,
  attempt: number,
): Promise<VisionAnswer> {
  if (inTauri) return analyzeImage(assetId, vision, style, classifyOnly, signal);
  return import("../../loras/mock")
    .then((m) => m.previewAnalyze(assetId, attempt))
    .then((text): VisionAnswer => {
      const a = parseVisionAnswer(text, classifyOnly);
      if (!a) throw new InvalidAnswer(text);
      return a;
    });
}

/** The vision-model picker (`TextModelPicker` with `needsVision`) of the import and of "Describe". */
export function VisionPicker({
  v,
  vision,
}: {
  v: ReturnType<typeof useVision>;
  vision: Choice | null;
}) {
  const { t } = useTranslation();
  return (
    <>
      <span className="t-label">{t("loraWizard.import.vision")}</span>
      <div className="ai-choice">
        <TextModelPicker
          needsVision
          providers={v.providers}
          models={v.models}
          value={vision}
          onChange={v.choose}
          onProviderChange={v.switchProvider}
          error={v.failed ? t("promptAi.modelsFailed") : undefined}
          onCapsSource={() => void intelSourceOpen("models.dev").catch(() => undefined)}
          aria-label={t("loraWizard.import.vision")}
          placeholder={t(v.providers.length ? "promptAi.pickModel" : "promptAi.noProviderShort")}
        />
        {vision && v.current && !v.canAnalyze && (
          <span className="t-meta warn-text">{t("loraWizard.import.notVision")}</span>
        )}
      </div>
    </>
  );
}

/**
 * Step 2 from a ZIP: (a) the vision-capable text model, (b) the ZIP (unpacked by the core into the
 * library), (c) "Analyze N images" sorts each image into portrait / upper / full / other and
 * captions it in the base's style (3 at a time, cancelable, retry per image). Never starts by itself.
 */
export function ImportStep({
  items,
  setItems,
  vision,
  setVision,
  zipCaptions,
  setZipCaptions,
  style,
  setStyle,
  trigger,
  setTrigger,
  extras,
}: {
  items: ImportItem[];
  setItems: Dispatch<SetStateAction<ImportItem[]>>;
  vision: Choice | null;
  setVision: (v: Choice) => void;
  zipCaptions: boolean;
  setZipCaptions: (v: boolean) => void;
  style: CaptionStyle;
  setStyle: (s: CaptionStyle) => void;
  trigger: string;
  setTrigger: (s: string) => void;
  extras: ExtrasCtx;
}) {
  const { t } = useTranslation();
  const v = useVision(vision, setVision);
  const canAnalyze = v.canAnalyze;
  const x = useExtras(extras, canAnalyze ? vision : null, v.current?.price ?? undefined);
  const fileInput = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const ctrl = useRef<AbortController | null>(null);
  const attempts = useRef(new Map<string, number>());
  const hasZipCaptions = items.some((i) => i.zipCaption);
  const todo = items.filter((i) => !i.analyzed);
  const usd = perImageUsd(v.current?.price);
  const sum = importSummary(items);
  const update = (assetId: string, f: (x: ImportItem) => ImportItem) =>
    setItems((list) => list.map((x) => (x.assetId === assetId ? f(x) : x)));

  const importZip = (file: File) => {
    setImporting(true);
    datasetZipImport(file)
      .then((list) => {
        const caps = stripOldTrigger(list.map((x) => x.caption));
        setItems(
          list.map((x, i) => ({
            assetId: x.assetId,
            name: x.name,
            group: "other",
            caption: "",
            zipCaption: caps[i] ?? null,
            analyzed: false,
          })),
        );
        setErrors({});
        setZipCaptions(caps.some(Boolean));
        toast({ tone: "ok", title: t("loraWizard.import.imported", { count: list.length }) });
        if (inTauri) void live.loadLibrary(true);
      })
      .catch((e: unknown) =>
        toast({ tone: "err", title: t("loraWizard.import.importFailed"), description: errText(e) }),
      )
      .finally(() => setImporting(false));
  };

  const analyzeOne = (it: ImportItem, classifyOnly: boolean, signal: AbortSignal) => {
    const n = attempts.current.get(it.assetId) ?? 0;
    attempts.current.set(it.assetId, n + 1);
    if (!vision) return Promise.reject(new Error(t("loraWizard.import.notVision")));
    return analyzeAsset(it.assetId, vision, style, classifyOnly, signal, n);
  };

  const run = async (list: ImportItem[]) => {
    if (!list.length || ctrl.current) return;
    const c = new AbortController();
    ctrl.current = c;
    setProgress({ done: 0, total: list.length });
    await pool(
      list,
      3,
      async (it) => {
        const classifyOnly = zipCaptions && !!it.zipCaption;
        setBusy((b) => new Set([...b, it.assetId]));
        try {
          const a = await analyzeOne(it, classifyOnly, c.signal);
          update(it.assetId, (x) => ({
            ...x,
            group: a.group,
            nude: a.nude,
            caption: classifyOnly ? x.caption : a.caption,
            analyzed: true,
          }));
          setErrors((x) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== it.assetId)));
        } catch (e) {
          if (!c.signal.aborted)
            setErrors((x) => ({
              ...x,
              [it.assetId]:
                e instanceof InvalidAnswer
                  ? t("loraWizard.import.invalid", { answer: e.message })
                  : errText(e),
            }));
        } finally {
          setBusy((b) => {
            const n = new Set(b);
            n.delete(it.assetId);
            return n;
          });
          setProgress((p) => p && { ...p, done: p.done + 1 });
        }
      },
      c.signal,
    );
    ctrl.current = null;
    setProgress(null);
  };

  return (
    <>
      <Section
        label={t("loraWizard.import.title")}
        aux={
          extras.extras.length > 0 && (
            <span className="t-mono fg-3">{countLabel(items.length, 0, extras.extras.length)}</span>
          )
        }
      >
        <p className="fg-2 t-meta wizard-intro">{t("loraWizard.import.intro")}</p>
        <div className="wizard-grid">
          <VisionPicker v={v} vision={vision} />
          <span className="t-label">{t("loraWizard.import.zip")}</span>
          <div className="wizard-actions">
            <Button
              icon={<FileArchive />}
              loading={importing}
              disabled={!canAnalyze || importing || !!progress}
              onClick={() => fileInput.current?.click()}
            >
              {t(importing ? "loraWizard.import.importing" : "loraWizard.import.pickZip")}
            </Button>
            {items.length > 0 && (
              <span className="t-mono t-meta fg-3">
                {t("loraWizard.import.imported", { count: items.length })}
              </span>
            )}
          </div>
          <span />
          <span className="t-meta fg-3">{t("loraWizard.import.zipHint")}</span>
          <CaptionFields
            trigger={trigger}
            setTrigger={setTrigger}
            style={style}
            setStyle={setStyle}
          />
          {hasZipCaptions && (
            <>
              <span />
              <div>
                <Switch
                  checked={zipCaptions}
                  onCheckedChange={setZipCaptions}
                  label={t("loraWizard.import.zipCaptions")}
                />
                <p className="t-meta fg-3">{t("loraWizard.import.zipCaptionsHint")}</p>
              </div>
            </>
          )}
        </div>
        {items.length > 0 && (
          <>
            <div className="wizard-actions">
              {progress ? (
                <>
                  <Button loading>{t("loraWizard.import.analyzing", progress)}</Button>
                  <Button icon={<X />} onClick={() => ctrl.current?.abort()}>
                    {t("common.cancel")}
                  </Button>
                </>
              ) : (
                <Button
                  variant="primary"
                  icon={<ScanEye />}
                  disabled={!canAnalyze || !todo.length}
                  onClick={() => void run(todo)}
                >
                  {t("loraWizard.import.analyze", { count: todo.length })}
                </Button>
              )}
              {usd !== null && (
                <span className="t-mono t-meta fg-2">
                  {t("loraWizard.import.perImage", { price: formatUsd(usd) })}
                </span>
              )}
            </div>
            <p className="t-meta fg-2">{t("loraWizard.import.summary", { ...sum.count })}</p>
            {sum.tooManyPortraits && (
              <p className="t-meta warn-text">
                {t("loraWizard.import.tooManyPortraits", {
                  count: sum.count.face,
                  max: MAX_PORTRAITS,
                })}
              </p>
            )}
            <p className="t-meta fg-3">{t("loraWizard.import.refusalNote")}</p>
          </>
        )}
        {x.toolbar}
      </Section>

      {(items.length > 0 || extras.extras.length > 0) &&
        IMPORT_GROUPS.map((g) => {
          const list = items.filter((i) => i.group === g);
          const added = extras.extras.filter((e) => e.group === g).length;
          return (
            <Section
              key={g}
              label={t(`loraWizard.group.${g}`)}
              aux={
                <>
                  <span className="t-mono fg-3">{countLabel(list.length, 0, added)}</span>
                  {x.add(g)}
                </>
              }
            >
              <div className="dataset-grid">
                {list.map((it) => {
                  const working = busy.has(it.assetId);
                  const err = errors[it.assetId];
                  const fromZip = zipCaptions && !!it.zipCaption;
                  return (
                    <div key={it.assetId} className={cx("dataset-item", err && "is-off")}>
                      <div className="dataset-slot">
                        <Thumb id={it.assetId} />
                        <span className="t-meta dataset-slot-label">
                          {t("loraWizard.slotLabel", {
                            shot: it.name,
                            state: t(
                              working
                                ? "loraWizard.import.stateBusy"
                                : it.analyzed
                                  ? "loraWizard.import.stateDone"
                                  : "loraWizard.import.stateNew",
                            ),
                          })}
                        </span>
                      </div>
                      <div className="dataset-tools">
                        <Select
                          compact
                          aria-label={t("loraWizard.import.group")}
                          value={it.group}
                          onValueChange={(x) =>
                            update(it.assetId, (y) => ({ ...y, group: x as ImportItem["group"] }))
                          }
                          options={IMPORT_GROUPS.map((x) => ({
                            value: x,
                            label: t(`loraWizard.group.${x}`),
                          }))}
                        />
                        {it.nude && <Tag>{t("loraWizard.import.nude")}</Tag>}
                        <IconButton
                          size="sm"
                          label={t("loraWizard.import.retry")}
                          icon={<RefreshCw className={working ? "spin" : undefined} />}
                          disabled={!canAnalyze || working || !!progress}
                          onClick={() => void run([it])}
                        />
                        <IconButton
                          size="sm"
                          label={t("loraWizard.drop")}
                          icon={<Trash2 />}
                          disabled={working}
                          onClick={() => setItems((l) => l.filter((x) => x.assetId !== it.assetId))}
                        />
                      </div>
                      {err && <p className="t-meta err-text">{err}</p>}
                      <Textarea
                        aria-label={t("loraWizard.caption")}
                        rows={3}
                        placeholder={t("loraWizard.import.noCaption")}
                        value={importCaption(it, zipCaptions)}
                        onChange={(e) =>
                          update(it.assetId, (y) =>
                            fromZip
                              ? { ...y, zipCaption: e.target.value }
                              : { ...y, caption: e.target.value },
                          )
                        }
                      />
                    </div>
                  );
                })}
                {x.cards(g)}
              </div>
            </Section>
          );
        })}
      {x.nodes}
      <input
        ref={fileInput}
        type="file"
        accept=".zip,application/zip"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) importZip(f);
          e.target.value = "";
        }}
      />
    </>
  );
}
