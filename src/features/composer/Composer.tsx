import { useEffect, useRef, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  CircleAlert,
  Check,
  Clapperboard,
  Image as ImageIcon,
  ListVideo,
  Minus,
  PanelLeftClose,
  Plus,
  PlugZap,
  RotateCcw,
  ScanText,
  Sparkles,
  WandSparkles,
  X,
} from "lucide-react";
import type { Task } from "../../catalog/types";
import { estimateCost, formatUsd } from "../../catalog/price";
import type { CatalogModel } from "../../catalog/types";
import {
  Button,
  EmptyState,
  IconButton,
  ModelPicker,
  PanelHeader,
  Popover,
  ScrollArea,
  Section,
  Segmented,
  Slider,
  Textarea,
  Tooltip,
  cx,
  toast,
  type ModelOption,
} from "../../components";
import { ASSET_MIME, mediaOf } from "../../data/assets";
import {
  CAMERA_PRESETS,
  FILTER_PRESETS,
  PROVIDERS,
  STYLE_PRESETS,
  offerKey,
} from "../../data/catalog";
import { SAMPLE_LORAS, describe, enhance, shotList, stream } from "../../data/prompt-ai";
import {
  actions,
  blockerOf,
  budgetLeft,
  catalogOf,
  composedInput,
  findAsset,
  getState,
  offersFor,
  slotsOf,
  tasksFor,
  useStudio,
  type Slot,
} from "../../data/store";
import type { TKey } from "../../i18n";
import { navigate } from "../../shell/routes";
import { useShortcut } from "../../shortcuts/registry";
import { Advanced, Controls } from "./controls";

const MAX_PROMPT = 2000;

export function Composer({ onCollapse }: { onCollapse: () => void }) {
  const { t } = useTranslation();
  const scenario = useStudio((s) => s.scenario);
  const c = useStudio((s) => s.composer);
  const catalog = useStudio(catalogOf);
  const isLive = scenario === "live";
  const hasProvider = useStudio((s) => s.hasProvider);
  const catalogState = useStudio((s) => s.catalogState);
  const quote = useStudio((s) => s.quote);
  const budgets = useStudio((s) => s.budgets);
  const left = useStudio(budgetLeft);
  const preflight = useStudio((s) => s.preflight);
  const submitting = useStudio((s) => s.submitting);
  const model = catalog.find((m) => offerKey(m) === c.offer);
  const slots = slotsOf(model, c.task);
  const blocker = useStudio(blockerOf);
  const [aiBusy, setAiBusy] = useState<string | null>(null);
  const cancel = useRef<() => void>(undefined);
  useEffect(() => () => cancel.current?.(), []);

  const options: ModelOption[] = (() => {
    const offers = offersFor(catalog, c.modality, c.task);
    const names = [...new Set(offers.map((m) => m.name))];
    return names.map((name) => {
      const list = offers.filter((m) => m.name === name);
      const sorted = [...list].sort(
        (a, b) => (a.priceHint?.usd ?? Infinity) - (b.priceHint?.usd ?? Infinity),
      );
      const first = sorted[0];
      const family = first?.family ?? name;
      return {
        id: name,
        name,
        family,
        mark: family
          .replace(/[^a-z]/gi, "")
          .slice(0, 3)
          .toUpperCase(),
        sub: t("composer.modelSub", {
          family,
          tasks: (first?.tasks ?? []).map((k) => t(`tasks.${k}`)).join(" / "),
        }),
        providers: sorted.map((m, i) => ({
          id: offerKey(m),
          name: PROVIDERS[m.provider] ?? m.provider,
          price: m.priceHint
            ? t(`price.${m.priceHint.unit}`, { price: formatUsd(m.priceHint.usd) })
            : "",
          content: m.content,
          cheapest: i === 0 && sorted.length > 1,
        })),
      };
    });
  })();

  const input = model ? (isLive ? composedInput(getState(), model) : c.values) : null;
  const estimate = model && input ? estimateCost(model, input, c.count) : null;
  const quoted =
    isLive && model && input && quote?.key === `${offerKey(model)}|${JSON.stringify(input)}`
      ? quote.usd
      : null;
  const filled = slots.filter((_, i) => c.slots[i]).length;

  const runAi = (kind: "enhance" | "describe" | "shots") => {
    if (aiBusy) return;
    let text: string;
    if (kind === "describe") {
      const id = c.slots.find((x) => x && findAsset(x)?.kind === "image");
      if (!id) {
        toast({ tone: "warn", title: t("promptAi.needImage") });
        return;
      }
      text = describe(findAsset(id));
    } else text = kind === "enhance" ? enhance(c.prompt) : shotList(c.prompt);
    setAiBusy(kind);
    cancel.current = stream(
      text,
      (prompt) => actions.composer({ prompt }),
      () => setAiBusy(null),
    );
  };

  const catalogFailed =
    scenario === "catalogError" || (isLive && catalogState === "error" && !catalog.length);
  useShortcut(
    "generate",
    actions.generate,
    scenario !== "noProvider" && !catalogFailed && hasProvider,
  );

  if (scenario === "noProvider" || (isLive && catalogState === "ready" && !hasProvider)) {
    return (
      <aside className="composer">
        <PanelHeader
          title={t("studio.composer")}
          actions={<CollapseButton onClick={onCollapse} />}
        />
        <EmptyState
          compact
          icon={<PlugZap />}
          title={t("studio.noProviderTitle")}
          body={t("studio.noProviderBody")}
          actions={
            <Button variant="primary" onClick={() => navigate("settings")}>
              {t("studio.setUpProvider")}
            </Button>
          }
        />
      </aside>
    );
  }

  const loraFamilies = model?.lora?.baseFamilies ?? [];

  return (
    <aside className="composer">
      <PanelHeader
        title={t("studio.composer")}
        actions={
          <>
            <IconButton
              label={t("composer.reset")}
              icon={<RotateCcw />}
              onClick={actions.resetComposer}
            />
            <CollapseButton onClick={onCollapse} />
          </>
        }
      />
      <ScrollArea className="composer-body">
        <div className="section">
          <div className="composer-mode">
            <Segmented
              aria-label={t("composer.mode")}
              value={c.modality}
              onValueChange={(v) => actions.setModality(v as "image" | "video")}
              options={[
                { value: "image", label: t("composer.image"), icon: <ImageIcon /> },
                { value: "video", label: t("composer.video"), icon: <Clapperboard /> },
              ]}
            />
            <Segmented
              mono
              aria-label={t("composer.task")}
              value={c.task}
              onValueChange={(v) => actions.setTask(v as Task)}
              options={tasksFor(
                catalog.length || isLive ? catalog : catalogOf({ scenario: "sample", catalog: [] }),
                c.modality,
              ).map((k) => ({
                value: k,
                label: t(`tasks.${k}`),
              }))}
            />
          </div>
        </div>

        <Section
          label={t("composer.model")}
          aux={
            <span className="t-mono fg-3">
              {t("composer.modelCount", {
                count: options.length,
                modality: t(`composer.${c.modality}`),
              })}
            </span>
          }
        >
          <ModelPicker
            models={options}
            value={c.modelName}
            onValueChange={actions.setModel}
            provider={c.offer}
            onProviderChange={actions.setOffer}
            state={
              catalogFailed
                ? "error"
                : isLive && catalogState === "loading" && !catalog.length
                  ? "loading"
                  : "ready"
            }
            onRetry={actions.reload}
          />
        </Section>

        <Section
          label={t("composer.prompt")}
          aux={
            <Tooltip content={t("promptAi.modelHint")}>
              <span className="prompt-llm t-mono" tabIndex={0}>
                <Sparkles aria-hidden />
                {t("promptAi.model")}
              </span>
            </Tooltip>
          }
        >
          <Textarea
            className="prompt-box"
            aria-label={t("composer.prompt")}
            placeholder={t("composer.promptPlaceholder")}
            value={c.prompt}
            maxLength={MAX_PROMPT}
            readOnly={!!aiBusy}
            onChange={(e) => actions.composer({ prompt: e.target.value })}
            footer={
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<WandSparkles />}
                  loading={aiBusy === "enhance"}
                  onClick={() => runAi("enhance")}
                >
                  {t("promptAi.enhance")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<ScanText />}
                  loading={aiBusy === "describe"}
                  onClick={() => runAi("describe")}
                >
                  {t("promptAi.describe")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<ListVideo />}
                  loading={aiBusy === "shots"}
                  onClick={() => runAi("shots")}
                >
                  {t("promptAi.shots")}
                </Button>
                <span className="count t-mono">
                  {t("composer.charCount", { n: c.prompt.length, max: MAX_PROMPT })}
                </span>
              </>
            }
          />
        </Section>

        {slots.length > 0 && (
          <Section
            label={t("composer.references")}
            aux={
              <span className="t-mono fg-3">
                {t("composer.ofTotal", { n: filled, total: slots.length })}
              </span>
            }
          >
            <div className="slots">
              {slots.map((s, i) => (
                <RefSlot key={i} slot={s} index={i} assetId={c.slots[i] ?? null} />
              ))}
            </div>
          </Section>
        )}

        {model?.lora && (
          <Section
            collapsible
            defaultOpen={c.loras.length > 0}
            key={`lora-${c.offer}-${c.loras.length > 0}`}
            label={t("composer.loras")}
            aux={
              <>
                <span className="t-mono fg-3">
                  {t("composer.loraAux", {
                    family: loraFamilies.join(", "),
                    n: c.loras.length,
                    max: model.lora.max,
                  })}
                </span>
                <Popover
                  align="end"
                  trigger={
                    <IconButton
                      size="sm"
                      label={t("composer.addLora")}
                      icon={<Plus />}
                      disabled={c.loras.length >= model.lora.max}
                    />
                  }
                >
                  <div className="lora-pick">
                    {SAMPLE_LORAS.map((l) => {
                      const ok = loraFamilies.includes(l.family);
                      const used = c.loras.some((x) => x.ref === l.ref);
                      return (
                        <button
                          key={l.ref}
                          type="button"
                          className="menu-item"
                          disabled={!ok || used}
                          title={
                            ok ? undefined : t("composer.loraIncompatible", { family: l.family })
                          }
                          onClick={() =>
                            actions.composer({
                              loras: [...c.loras, { name: l.name, ref: l.ref, scale: 0.8 }],
                            })
                          }
                        >
                          <img
                            src={mediaOf({ theme: l.theme, ratio: "1x1", kind: "image" }).thumb}
                            alt=""
                          />
                          <span className="menu-text">{l.name}</span>
                          <span className="menu-aux t-mono">
                            {ok ? l.family : t("composer.incompatible")}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </Popover>
              </>
            }
          >
            {c.loras.length === 0 ? (
              <p className="fg-3 t-meta">{t("composer.noLoras")}</p>
            ) : (
              <div className="loras">
                {c.loras.map((l, i) => {
                  const sample = SAMPLE_LORAS.find((x) => x.ref === l.ref || x.name === l.name);
                  return (
                    <div className="lora" key={l.ref}>
                      <img
                        src={
                          mediaOf({
                            theme: sample?.theme ?? "abstract-amber",
                            ratio: "1x1",
                            kind: "image",
                          }).thumb
                        }
                        alt=""
                      />
                      <div className="lora-top">
                        <span className="t-meta">{l.name}</span>
                        <IconButton
                          size="sm"
                          label={t("composer.removeLora")}
                          icon={<X />}
                          onClick={() =>
                            actions.composer({ loras: c.loras.filter((_, k) => k !== i) })
                          }
                        />
                      </div>
                      <Slider
                        aria-label={t("composer.loraScale", { name: l.name })}
                        value={l.scale}
                        min={0}
                        max={1.5}
                        step={0.05}
                        format={(v) => v.toFixed(2)}
                        onValueChange={(scale) =>
                          actions.composer({
                            loras: c.loras.map((x, k) => (k === i ? { ...x, scale } : x)),
                          })
                        }
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </Section>
        )}

        {model && (
          <Section label={t("composer.controls")}>
            <Controls
              model={model}
              values={c.values}
              onChange={(field, v) => actions.composer({ values: { ...c.values, [field]: v } })}
            />
            <Advanced
              key={c.offer}
              model={model}
              values={c.values}
              onChange={(field, v) => actions.composer({ values: { ...c.values, [field]: v } })}
            />
          </Section>
        )}

        <Section collapsible label={t("composer.presets")}>
          {c.modality === "video" && (
            <PresetGroup
              label={t("presets.camera")}
              group="camera"
              ids={CAMERA_PRESETS}
              value={c.camera}
              onChange={(camera) => actions.composer({ camera })}
              hint={
                model?.controls.some((x) => x.kind === "camera" && x.field)
                  ? t("presets.cameraField")
                  : undefined
              }
            />
          )}
          <PresetGroup
            label={t("presets.filter")}
            group="filter"
            ids={FILTER_PRESETS}
            value={c.filter}
            onChange={(filter) => actions.composer({ filter })}
          />
          <PresetGroup
            label={t("presets.style")}
            group="style"
            ids={STYLE_PRESETS}
            value={c.style}
            onChange={(style) => actions.composer({ style })}
          />
        </Section>
      </ScrollArea>

      <div className="composer-foot">
        <div className="cost-row">
          <div>
            <div className="t-label">{t("composer.count")}</div>
            <div className="stepper">
              <button
                type="button"
                aria-label={t("composer.fewer")}
                disabled={c.count <= 1}
                onClick={() => actions.composer({ count: c.count - 1 })}
              >
                <Minus aria-hidden />
              </button>
              <span className="t-mono" aria-live="polite">
                {c.count}
              </span>
              <button
                type="button"
                aria-label={t("composer.more")}
                disabled={c.count >= 4}
                onClick={() => actions.composer({ count: c.count + 1 })}
              >
                <Plus aria-hidden />
              </button>
            </div>
          </div>
          <div className="estimate">
            {quoted !== null ? (
              <>
                <Tooltip
                  content={t("composer.quoted", {
                    provider: PROVIDERS[model?.provider ?? ""] ?? model?.provider,
                  })}
                >
                  <div className="t-mono fg-3" tabIndex={0}>
                    {t("composer.formulaUnits", { count: c.count, price: formatUsd(quoted) })}
                  </div>
                </Tooltip>
                <div className="estimate-total">{formatUsd(quoted * c.count)}</div>
              </>
            ) : estimate ? (
              <>
                <div
                  className="t-mono fg-3"
                  title={estimate.floor ? t("composer.lowerBound") : t("composer.estimated")}
                >
                  {estimate.floor ? t("composer.atLeast") : ""}
                  {estimate.unit === "second"
                    ? t("composer.formulaSeconds", {
                        count: c.count,
                        seconds: estimate.units / c.count,
                        price: formatUsd(estimate.unitUsd),
                      })
                    : t("composer.formulaUnits", {
                        count: c.count,
                        price: formatUsd(estimate.unitUsd),
                      })}
                </div>
                <div className="estimate-total">{formatUsd(estimate.totalUsd)}</div>
              </>
            ) : (
              <div className="t-mono fg-3">{t("composer.noPrice")}</div>
            )}
          </div>
        </div>
        {isLive && budgets.length > 0 && left !== null && (
          <div className="t-mono fg-3 budget-line">
            {budgets.length === 1 && budgets[0]
              ? t("composer.budgetLeftOf", {
                  scope:
                    budgets[0].scope === "global" ? t("composer.budgetGlobal") : budgets[0].scope,
                  left: formatUsd(Math.max(0, left)),
                  limit: formatUsd(budgets[0].limitUsd),
                })
              : t("composer.budgetLeft", { left: formatUsd(Math.max(0, left)) })}
          </div>
        )}
        <Button
          variant="primary"
          size="lg"
          block
          shortcut="generate"
          className="generate"
          loading={submitting}
          disabled={submitting}
          onClick={actions.generate}
        >
          {t(submitting ? "composer.submitting" : "composer.generate")}
        </Button>
        <PreflightLine blocker={blocker} model={model} live={isLive} preflight={preflight} />
      </div>
    </aside>
  );
}

function PreflightLine({
  blocker,
  model,
  live,
  preflight,
}: {
  blocker: ReturnType<typeof blockerOf>;
  model: CatalogModel | undefined;
  live: boolean;
  preflight: ReturnType<typeof getState>["preflight"];
}) {
  const { t } = useTranslation();
  const blocked = !!blocker || preflight.state === "blocked";
  let text: string;
  if (blocker) text = t(`composer.blocker.${blocker}`);
  else if (!live)
    text = t("composer.preflightOk", {
      provider: PROVIDERS[model?.provider ?? ""] ?? "",
      balance: formatUsd(38.2),
    });
  else if (preflight.state === "checking") text = t("composer.preflightChecking");
  else if (preflight.state === "blocked") text = preflight.message ?? t("composer.preflightFailed");
  else if (preflight.state === "skipped") text = t("composer.preflightSkipped");
  else if (preflight.state === "ok") text = t("composer.preflightPassed");
  else text = t("composer.preflightReady");
  return (
    <div className={cx("preflight t-meta", blocked && "is-blocked")} title={text}>
      {blocked ? <CircleAlert aria-hidden /> : <Check aria-hidden />}
      <span className="preflight-text">{text}</span>
    </div>
  );
}

function CollapseButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <IconButton
      label={t("studio.collapse")}
      icon={<PanelLeftClose />}
      shortcut="composer.toggle"
      onClick={onClick}
    />
  );
}

function PresetGroup({
  label,
  group,
  ids,
  value,
  onChange,
  hint,
}: {
  label: string;
  group: string;
  ids: string[];
  value?: string;
  onChange: (v: string | undefined) => void;
  hint?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="preset-group">
      <div className="field-head">
        <span className="t-meta fg-2">{label}</span>
        {hint && <span className="t-mono fg-3">{hint}</span>}
      </div>
      <div className="chips" role="group" aria-label={label}>
        {ids.map((id) => (
          <button
            key={id}
            type="button"
            className="chip"
            aria-pressed={value === id}
            onClick={() => onChange(value === id ? undefined : id)}
          >
            {t(`presets.${group}s.${id}` as TKey)}
          </button>
        ))}
      </div>
    </div>
  );
}

function RefSlot({ slot, index, assetId }: { slot: Slot; index: number; assetId: string | null }) {
  const { t } = useTranslation();
  const asset = useStudio((s) => s.assets.find((a) => a.id === assetId));
  const [over, setOver] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const wantsVideo = slot.role === "video";

  const accept = (e: DragEvent) => {
    const types = e.dataTransfer.types;
    if (types.includes(ASSET_MIME) || types.includes("Files")) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setOver(true);
    }
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const id = e.dataTransfer.getData(ASSET_MIME);
    if (id) {
      const a = findAsset(id);
      if (!a || (a.kind === "video") !== wantsVideo) {
        toast({
          tone: "warn",
          title: t(wantsVideo ? "composer.needsVideo" : "composer.needsImage"),
        });
        return;
      }
      actions.setSlot(index, id);
      return;
    }
    const f = e.dataTransfer.files[0];
    if (!f) return;
    if (!f.type.startsWith(wantsVideo ? "video/" : "image/")) {
      toast({ tone: "warn", title: t(wantsVideo ? "composer.needsVideo" : "composer.needsImage") });
      return;
    }
    void actions.importDropped(f, index);
  };

  return (
    <div className={cx("slot", asset && "is-filled")}>
      <div
        className={cx("slot-box", !asset && "is-empty", over && "is-over")}
        onDragOver={accept}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
      >
        {asset ? (
          <>
            <img src={mediaOf(asset).thumb} alt="" />
            <IconButton
              size="sm"
              className="slot-rm"
              label={t("composer.removeRef")}
              icon={<X />}
              onClick={() => actions.setSlot(index, null)}
            />
          </>
        ) : (
          <Tooltip content={t("composer.slotHint")}>
            <button
              type="button"
              className="slot-add"
              aria-label={t("composer.slotHint")}
              onClick={() => file.current?.click()}
            >
              <Plus aria-hidden />
            </button>
          </Tooltip>
        )}
        <input
          ref={file}
          type="file"
          hidden
          accept={wantsVideo ? "video/*" : "image/*"}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void actions.importDropped(f, index);
            e.target.value = "";
          }}
        />
      </div>
      <span className="slot-label t-label">{t(`roles.${slot.role}`)}</span>
    </div>
  );
}
