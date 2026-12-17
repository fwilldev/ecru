/**
 * The one Hires form (asset menu dialog, Tools page, Composer toggle): refiner, upscale, target
 * height, denoise; steps, prompt and LoRAs under Advanced. Values are remembered (app.db).
 */
import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Play, Plus, X } from "lucide-react";
import { formatUsd } from "../../catalog/price";
import {
  Button,
  Field,
  IconButton,
  Input,
  ModelSelect,
  Popover,
  Section,
  Segmented,
  Select,
  Slider,
  Switch,
  Textarea,
  toast,
} from "../../components";
import type { CatalogModel } from "../../catalog/types";
import { intelSourceOpen } from "../../core";
import type { Asset } from "../../data/assets";
import { offerKey } from "../../data/catalog";
import { catalogOf, lorasOf, useStudio } from "../../data/store";
import { clampScale, pickable, scaleRange } from "../../loras/loras";
import { LoraThumb } from "../composer/LoraSection";
import { modelChoices } from "../composer/options";
import {
  DENOISE,
  GENERATOR,
  GENERATOR_PROMPT,
  GEN_PREFIX,
  HEIGHTS,
  LOCAL_UPSCALE,
  NO_UPSCALE,
  familyDenoise,
  generatorModels,
  generatorOf,
  hiresSteps,
  isGenerator,
  refiners,
  resolved,
  targetSize,
  upscalers,
  type HiresSettings,
} from "./hires";
import { sourceOf, startHires } from "./run";
import { setHiresSettings, useHires } from "./state";
import "./hires.css";

const CUSTOM = "custom";

/** The refiner, upscaler and size a run would use for this source (also the Composer chip). */
export function useHiresChoice(
  source: (Pick<Asset, "width" | "height"> & Partial<Pick<Asset, "provider" | "model">>) | null,
) {
  const catalog = useStudio(catalogOf);
  const settings = useHires((s) => s.settings);
  const w = source?.width || 1152;
  const h = source?.height || 1536;
  const list = useMemo(
    () => refiners(catalog, ...targetSize(w, h, settings.height)),
    [catalog, w, h, settings.height],
  );
  const s = resolved(settings, catalog, {
    width: w,
    height: h,
    generator: source && "provider" in source ? `${source.provider}:${source.model}` : undefined,
  });
  const refiner = catalog.find((m) => offerKey(m) === s.refiner);
  const choice = list.find((r) => r.model === refiner);
  return { catalog, settings: s, list, refiner, choice };
}

export function HiresPanel({
  source,
  picker,
  onStarted,
  settingsOnly,
  generator,
}: {
  source: Asset | null;
  /** Tools page: the source picker (drop, paste, library). */
  picker?: ReactNode;
  onStarted?: () => void;
  /** Composer: the values only; every generation is the source. */
  settingsOnly?: boolean;
  /** Composer: the model that makes the source (offers "refine with the generator"). */
  generator?: CatalogModel;
}) {
  const { t } = useTranslation();
  const scenario = useStudio((s) => s.scenario);
  const project = useStudio((s) => s.project);
  const library = useStudio(lorasOf);
  const localUpscale = useHires((x) => x.localUpscale);
  const {
    catalog,
    settings: s,
    list,
    refiner,
    choice,
  } = useHiresChoice(
    source ??
      (generator
        ? { width: 1152, height: 1536, provider: generator.provider, model: generator.model }
        : null),
  );
  const [busy, setBusy] = useState(false);
  const [custom, setCustom] = useState(s.height !== HEIGHTS.fast && s.height !== HEIGHTS.standard);
  const set = (patch: Partial<HiresSettings>) => setHiresSettings(patch);

  const ups = upscalers(catalog);
  const local = !!refiner?.workflow;
  const needsUpscale = !local && !choice?.oneCall;
  // Without the bundled upscaler (or "none" with nothing else to run) fall back to what exists.
  const fallback = ups[0] ? offerKey(ups[0]) : NO_UPSCALE;
  const upscaler =
    s.upscaler === LOCAL_UPSCALE && !localUpscale
      ? fallback
      : !s.refiner && s.upscaler === NO_UPSCALE
        ? localUpscale
          ? LOCAL_UPSCALE
          : fallback
        : s.upscaler;

  const denoise = s.denoise ?? familyDenoise(refiner);
  const src = source ? sourceOf(source) : null;
  const plan = src ? hiresSteps(src, { ...s, upscaler }, catalog, "") : null;
  const steps = plan && "steps" in plan ? plan.steps.length : 0;
  const free = plan && "steps" in plan && plan.total === 0;
  const fit = choice?.fit;
  const upscaleModels = refiner?.extra.upscale_model?.enum ?? [];
  const loraChoices = refiner?.lora ? pickable(library, refiner) : [];
  const range = scaleRange(refiner?.lora);
  // Refine with the generator: an edit with the model that made the image (or a chosen edit model).
  const gen = isGenerator(s.refiner);
  const genSource = src ?? { generator: generator ? offerKey(generator) : undefined };
  const own = generatorOf(GENERATOR, genSource, catalog);
  const genModel = generatorOf(s.refiner, genSource, catalog);
  const genChoices = generatorModels(catalog);

  const run = async () => {
    if (!source || !src) return;
    if (scenario !== "live") {
      toast({ tone: "info", title: t("hires.run"), description: t("prototype.notWired") });
      return;
    }
    setBusy(true);
    try {
      const r = await startHires(src, { ...s, upscaler }, catalog, project);
      toast({
        tone: "ok",
        title: t("hires.started"),
        description: t("hires.startedBody", { count: r.steps.length }),
      });
      onStarted?.();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const known = ["refiner", "upscaler", "nothing", "generator"].includes(msg);
      toast({
        tone: "err",
        title: t("hires.failed"),
        description: known ? t(`hires.error.${msg as "refiner"}`) : msg,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="hires-form">
      {picker && (
        <Field label={t("hires.source")} hint={t("hires.dropHere")}>
          {() => picker}
        </Field>
      )}
      {(own || gen) && (
        <Switch
          checked={gen}
          onCheckedChange={(on) => set({ refiner: on ? GENERATOR : null, loras: [] })}
          label={t("hires.generatorSwitch", { model: (own ?? genModel)?.name ?? "" })}
        />
      )}
      {gen && (
        <>
          <p className="t-meta warn-text">{t("hires.generatorNote")}</p>
          <Field label={t("hires.generatorModel")}>
            {(fid) => (
              <ModelSelect
                id={fid}
                aria-label={t("hires.generatorModel")}
                models={modelChoices(genChoices, t, "edit")}
                value={genModel ? offerKey(genModel) : undefined}
                onValueChange={(v) =>
                  set({ refiner: own && v === offerKey(own) ? GENERATOR : `${GEN_PREFIX}${v}` })
                }
                onEloSource={() => void intelSourceOpen().catch(() => undefined)}
              />
            )}
          </Field>
          <Field label={t("hires.generatorPrompt")} hint={t("hires.generatorPromptHint")}>
            {(fid) => (
              <Textarea
                id={fid}
                value={s.genPrompt || GENERATOR_PROMPT}
                onChange={(e) =>
                  set({ genPrompt: e.target.value === GENERATOR_PROMPT ? "" : e.target.value })
                }
              />
            )}
          </Field>
        </>
      )}
      {!gen && (
        <>
          <Field
            label={t("hires.refiner")}
            hint={
              !list.length
                ? t("hires.noRefiner")
                : fit === "small" && choice?.max
                  ? t("hires.maxPx", { px: choice.max })
                  : fit === "unknown" && !choice?.oneCall
                    ? t("hires.sizeUnknown")
                    : choice?.oneCall
                      ? t("hires.oneCall")
                      : t("hires.refinerHint")
            }
          >
            {(fid) => (
              <ModelSelect
                id={fid}
                aria-label={t("hires.refiner")}
                models={modelChoices(
                  list.map((r) => r.model),
                  t,
                  (m) => (m.tasks.includes("hires") ? "hires" : (m.tasks[0] ?? "edit")),
                )}
                value={s.refiner || undefined}
                noneLabel={t("hires.refinerNone")}
                onValueChange={(v) => set({ refiner: v, denoise: null, loras: [] })}
                onEloSource={() => void intelSourceOpen().catch(() => undefined)}
              />
            )}
          </Field>
          {needsUpscale && (
            <Field
              label={t("hires.upscaler")}
              hint={localUpscale ? undefined : t("hires.noLocalUpscale")}
            >
              {(fid) => (
                <Select
                  id={fid}
                  aria-label={t("hires.upscaler")}
                  value={upscaler}
                  onValueChange={(v) => set({ upscaler: v })}
                  options={[
                    ...(localUpscale
                      ? [{ value: LOCAL_UPSCALE, label: t("hires.upscalerLocal") }]
                      : []),
                    ...ups.map((m) => ({
                      value: offerKey(m),
                      label: m.priceHint ? `${m.name} · ${formatUsd(m.priceHint.usd)}` : m.name,
                    })),
                    ...(s.refiner ? [{ value: NO_UPSCALE, label: t("hires.upscalerNone") }] : []),
                  ]}
                />
              )}
            </Field>
          )}
          {local && upscaleModels.length > 0 && (
            <Field label={t("hires.upscaleModel")}>
              {(fid) => (
                <Select
                  id={fid}
                  aria-label={t("hires.upscaleModel")}
                  value={s.upscaleModel || CUSTOM}
                  onValueChange={(v) => set({ upscaleModel: v === CUSTOM ? "" : v })}
                  options={[
                    { value: CUSTOM, label: t("hires.upscaleModelDefault") },
                    ...upscaleModels.map((f) => ({ value: f, label: f })),
                  ]}
                />
              )}
            </Field>
          )}
          <Field label={t("hires.height")}>
            {() => (
              <div className="hires-height">
                <Segmented
                  aria-label={t("hires.height")}
                  value={custom ? CUSTOM : String(s.height)}
                  onValueChange={(v) => {
                    setCustom(v === CUSTOM);
                    if (v !== CUSTOM) set({ height: Number(v) });
                  }}
                  options={[
                    { value: String(HEIGHTS.fast), label: t("hires.heightFast") },
                    { value: String(HEIGHTS.standard), label: t("hires.heightStandard") },
                    { value: CUSTOM, label: t("hires.heightCustom") },
                  ]}
                />
                {custom && (
                  <Input
                    type="number"
                    aria-label={t("hires.height")}
                    min={512}
                    max={8192}
                    step={16}
                    value={s.height}
                    onChange={(e) =>
                      set({ height: Math.max(512, Math.min(8192, Number(e.target.value) || 0)) })
                    }
                  />
                )}
              </div>
            )}
          </Field>
          {s.refiner && (
            <Field
              label={t("hires.denoise")}
              hint={t("hires.denoiseHint", { value: familyDenoise(refiner).toFixed(2) })}
            >
              {(fid) => (
                <Slider
                  id={fid}
                  aria-label={t("hires.denoise")}
                  value={denoise}
                  min={DENOISE.min}
                  max={DENOISE.max}
                  step={0.01}
                  format={(v) => v.toFixed(2)}
                  onValueChange={(v) => set({ denoise: v })}
                />
              )}
            </Field>
          )}
          {s.refiner && (
            <Section collapsible defaultOpen={false} label={t("hires.advanced")}>
              <Field label={t("hires.steps")}>
                {(fid) => (
                  <Input
                    id={fid}
                    type="number"
                    min={1}
                    max={60}
                    placeholder={t("hires.stepsDefault")}
                    value={s.steps ?? ""}
                    onChange={(e) => set({ steps: Number(e.target.value) || null })}
                  />
                )}
              </Field>
              <Field label={t("hires.prompt")} hint={t("hires.promptHint")}>
                {(fid) => (
                  <Textarea
                    id={fid}
                    value={s.prompt}
                    onChange={(e) => set({ prompt: e.target.value })}
                  />
                )}
              </Field>
              {refiner?.lora && (
                <Field label={t("hires.loras")} hint={t("hires.lorasHint")}>
                  {() => (
                    <div className="hires-loras">
                      {s.loras.map((l) => (
                        <div className="lora" key={l.id}>
                          <LoraThumb lora={library.find((x) => x.id === l.id)} />
                          <div className="lora-top">
                            <span className="t-meta lora-name">{l.name}</span>
                            <IconButton
                              size="sm"
                              label={t("hires.removeLora", { name: l.name })}
                              icon={<X />}
                              onClick={() => set({ loras: s.loras.filter((x) => x.id !== l.id) })}
                            />
                          </div>
                          <Slider
                            aria-label={t("hires.loraScale", { name: l.name })}
                            value={l.scale}
                            min={range.min}
                            max={range.max}
                            step={0.05}
                            format={(v) => v.toFixed(2)}
                            onValueChange={(v) =>
                              set({
                                loras: s.loras.map((x) =>
                                  x.id === l.id ? { ...x, scale: clampScale(v, refiner.lora) } : x,
                                ),
                              })
                            }
                          />
                        </div>
                      ))}
                      <Popover
                        align="start"
                        trigger={
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<Plus />}
                            disabled={s.loras.length >= (refiner.lora?.max ?? 0)}
                          >
                            {t("hires.addLora")}
                          </Button>
                        }
                      >
                        <div className="lora-pick" role="listbox" aria-label={t("hires.addLora")}>
                          {!loraChoices.some((x) => !x.problem) && (
                            <p className="t-meta fg-3 lora-pick-empty">{t("hires.noLoras")}</p>
                          )}
                          {loraChoices
                            .filter((x) => !x.problem)
                            .map(({ lora }) => (
                              <button
                                key={lora.id}
                                type="button"
                                role="option"
                                aria-selected={s.loras.some((x) => x.id === lora.id)}
                                className="menu-item"
                                disabled={s.loras.some((x) => x.id === lora.id)}
                                onClick={() =>
                                  set({
                                    loras: [
                                      ...s.loras,
                                      { id: lora.id, name: lora.name, scale: range.default },
                                    ],
                                  })
                                }
                              >
                                <LoraThumb lora={lora} size={24} />
                                <span className="menu-text">{lora.name}</span>
                              </button>
                            ))}
                        </div>
                      </Popover>
                    </div>
                  )}
                </Field>
              )}
            </Section>
          )}
        </>
      )}
      {!settingsOnly && (
        <div className="tool-actions">
          <Button
            variant="primary"
            icon={<Play />}
            loading={busy}
            disabled={busy || !source || !plan || "error" in plan}
            onClick={() => void run()}
          >
            {t(busy ? "hires.running" : "hires.run")}
          </Button>
          <span className="t-mono fg-2">
            {!plan || "error" in plan
              ? plan
                ? t(`hires.error.${plan.error}`)
                : ""
              : free
                ? t("hires.free")
                : plan.total === null
                  ? t("hires.priceUnknown")
                  : t("hires.price", { price: formatUsd(plan.total), count: steps })}
          </span>
        </div>
      )}
      <p className="t-meta fg-3 hires-credit">{t("hires.attribution")}</p>
    </div>
  );
}
