import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { HiresToggle } from "../hires/HiresToggle";
import { openOnboarding } from "../onboarding/state";
import {
  Brush,
  CircleAlert,
  Check,
  ExternalLink,
  Clapperboard,
  Image as ImageIcon,
  ImagePlus,
  Minus,
  PanelLeftClose,
  Plus,
  PlugZap,
  RefreshCw,
  RotateCcw,
  Settings2,
  Upload,
  X,
} from "lucide-react";
import type { Task } from "../../catalog/types";
import { estimateCost, formatUsd } from "../../catalog/price";
import { intelSourceOpen, modelPageOpen } from "../../core";
import { loadIntel } from "../../catalog/intel";
import { formatBytes } from "../../loras/loras";
import { ANY_CLOTHING, characterOutfits } from "../../characters/characters";
import { parseCharacter, serializeCharacter } from "../../characters/fields";
import type { CatalogModel } from "../../catalog/types";
import {
  Button,
  Checkbox,
  EmptyState,
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  ModelPicker,
  PanelHeader,
  ScrollArea,
  Section,
  Segmented,
  Select,
  Textarea,
  Tooltip,
  cx,
  toast,
} from "../../components";
import { ASSET_MIME, mediaOf } from "../../data/assets";
import { autoTagOn, setAutoTag } from "../../prompt-ai/autotag";
import { PROVIDERS, offerKey } from "../../data/catalog";
import { cameraValue, groupPresets, type Preset } from "../../presets/presets";
import { AiSwitcher, useComposerAi } from "../prompt-ai/ComposerAi";
import { openReferences } from "../references/tab";
import { AssetPicker } from "../references/common";
import {
  actions,
  blockerOf,
  budgetLeft,
  catalogOf,
  composedInput,
  currentModel,
  findAsset,
  getState,
  inlineLimit,
  live as liveData,
  offersFor,
  presetsOf,
  slotsOf,
  takesImage,
  tasksFor,
  useStudio,
  type Slot,
} from "../../data/store";
import { navigate } from "../../shell/routes";
import { useShortcut } from "../../shortcuts/registry";
import { Advanced, Controls } from "./controls";
import { LoraSection } from "./LoraSection";
import { modelOptions } from "./options";
import { planPaste } from "./paste";
import { MaskEditor } from "./MaskEditor";
import { PhraseChip } from "./PhraseChip";

const MAX_PROMPT = 2000;

/** The Recreate request the prompt was last focused for; a remount must not focus again. */
let focusedAt = 0;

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
  const promptFocus = useStudio((s) => s.promptFocus);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (promptFocus === focusedAt) return;
    focusedAt = promptFocus;
    // After the closing dialog or lightbox has handed focus back to its trigger.
    const timer = setTimeout(() => promptRef.current?.focus(), 80);
    return () => clearTimeout(timer);
  }, [promptFocus]);
  const model = catalog.find((m) => offerKey(m) === c.offer);
  // Re-render once the rankings are loaded.
  const [, setIntelReady] = useState(false);
  useEffect(() => {
    void loadIntel().then(setIntelReady);
  }, []);
  const slots = slotsOf(model, c.task);
  const blocker = useStudio(blockerOf);
  const presets = groupPresets(useStudio(presetsOf));
  const characters = useStudio((s) => s.characters);
  const character = characters.find((ch) => ch.id === c.character);
  const outfits = character ? characterOutfits(character) : [];
  const outfit = outfits.find((o) => o.name === c.outfit);
  const ai = useComposerAi({
    prompt: c.prompt,
    modality: c.modality,
    model,
    task: c.task,
    slotIds: c.slots,
    character: character && {
      // Without the outfit lines: Suggest gets the chosen outfit alone, so it cannot mix them up.
      description: serializeCharacter({ ...parseCharacter(character.description), outfits: [] }),
      phrase: c.phrase?.on ? c.phrase.text : undefined,
      outfit:
        c.outfit === ANY_CLOTHING
          ? "any"
          : outfit && { prompt: outfit.prompt, appended: !!c.phrase?.wearOn && !!c.phrase.wear },
    },
    onPrompt: (prompt) => actions.composer({ prompt }),
  });

  const options = modelOptions(offersFor(catalog, c.modality, c.task), c.task, t);

  const input = model ? (isLive ? composedInput(getState(), model) : c.values) : null;
  const estimate = model && input ? estimateCost(model, input, c.count) : null;
  const quoted =
    isLive && model && input && quote?.key === `${offerKey(model)}|${JSON.stringify(input)}`
      ? quote.usd
      : null;
  const filled = slots.filter((_, i) => c.slots[i]).length;

  // Pasting images (or videos for video slots) anywhere in the Composer fills the free slots.
  const pasteMedia = (e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files);
    if (!files.some((f) => f.type.startsWith("image/") || f.type.startsWith("video/"))) return;
    e.preventDefault();
    const plan = planPaste(slots, c.slots, files);
    void (async () => {
      for (const { index, file } of plan.fills) await actions.importDropped(file, index);
    })();
    if (plan.left)
      toast({
        tone: "warn",
        title: t(slots.length ? "composer.pasteFull" : "jobs.noSlot"),
        description: t("composer.pasteLeft", { count: plan.left }),
      });
  };

  const catalogFailed =
    scenario === "catalogError" || (isLive && catalogState === "error" && !catalog.length);
  useShortcut(
    "generate",
    actions.generate,
    scenario !== "noProvider" && !catalogFailed && hasProvider && !blocker,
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
            <>
              <Button variant="primary" onClick={() => openOnboarding("providers")}>
                {t("studio.setUpProvider")}
              </Button>
              <Button variant="ghost" onClick={() => navigate("settings")}>
                {t("onboarding.openSettings")}
              </Button>
            </>
          }
        />
      </aside>
    );
  }

  return (
    <aside className="composer" onPaste={pasteMedia}>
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
            <>
              <span className="t-mono fg-3">
                {t("composer.modelCount", {
                  count: options.length,
                  modality: t(`composer.${c.modality}`),
                })}
              </span>
              {model?.workflow && (
                <IconButton
                  size="sm"
                  label={t("composer.localRefresh")}
                  icon={<RefreshCw />}
                  onClick={() => void liveData.refreshLocal(model.provider)}
                />
              )}
            </>
          }
        >
          <ModelPicker
            models={options}
            value={c.modelKey}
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
            onEloSource={() => void intelSourceOpen().catch(() => undefined)}
          />
          {model?.workflow && <LocalNotes model={model} />}
        </Section>

        <Section label={t("composer.prompt")} aux={<AiSwitcher task="enhance" />}>
          <Textarea
            ref={promptRef}
            className="prompt-box"
            aria-label={t("composer.prompt")}
            placeholder={t("composer.promptPlaceholder")}
            value={c.prompt}
            maxLength={MAX_PROMPT}
            readOnly={ai.busy}
            onChange={(e) => actions.composer({ prompt: e.target.value })}
            footer={
              <>
                {ai.buttons}
                <span className="count t-mono">
                  {t("composer.charCount", { n: c.prompt.length, max: MAX_PROMPT })}
                </span>
              </>
            }
          />
          {ai.panel}
        </Section>

        {characters.length > 0 && (
          <Section label={t("composer.character")}>
            <Select
              aria-label={t("composer.character")}
              value={c.character ?? "none"}
              onValueChange={(id) => actions.useCharacter(id === "none" ? undefined : id)}
              options={[
                { value: "none", label: t("composer.noCharacter") },
                ...characters.map((ch) => ({ value: ch.id, label: ch.name })),
              ]}
            />
            {outfits.length > 0 && (
              <div className="outfit-pick">
                <Select
                  aria-label={t("composer.outfit")}
                  value={c.outfit ?? "base"}
                  onValueChange={(v) => actions.setOutfit(v === "base" ? undefined : v)}
                  options={[
                    { value: "base", label: t("composer.outfitBase") },
                    ...outfits.map((o) => ({
                      value: o.name,
                      label: t("composer.outfitNamed", { name: o.name }),
                    })),
                    { value: ANY_CLOTHING, label: t("composer.outfitAny") },
                  ]}
                />
              </div>
            )}
            <PhraseChip />
          </Section>
        )}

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
              {slots.map((s, i) =>
                s.role === "mask" ? (
                  <MaskSlot
                    key={i}
                    index={i}
                    assetId={c.slots[i] ?? null}
                    imageId={c.slots[slots.findIndex(takesImage)] ?? null}
                  />
                ) : (
                  <RefSlot key={i} slot={s} index={i} assetId={c.slots[i] ?? null} />
                ),
              )}
            </div>
          </Section>
        )}

        {model?.lora && <LoraSection model={model} />}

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

        <Section
          collapsible
          label={t("composer.presets")}
          aux={
            <IconButton
              size="sm"
              label={t("presets.manage")}
              icon={<Settings2 />}
              onClick={() => openReferences("presets")}
            />
          }
        >
          {c.modality === "video" && (
            <PresetGroup
              label={t("presets.camera")}
              presets={presets.camera}
              value={c.camera}
              onChange={(camera) => actions.composer({ camera })}
              hint={
                model &&
                c.camera &&
                cameraValue(
                  model,
                  presets.camera.find((p) => p.name === c.camera) ?? { name: c.camera },
                )
                  ? t("presets.cameraField")
                  : undefined
              }
            />
          )}
          <PresetGroup
            label={t("presets.shot")}
            presets={presets.shot}
            value={c.shot}
            onChange={(shot) => actions.composer({ shot })}
          />
          <PresetGroup
            label={t("presets.filter")}
            presets={presets.filter}
            value={c.filter}
            onChange={(filter) => actions.composer({ filter })}
          />
          <PresetGroup
            label={t("presets.style")}
            presets={presets.style}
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
        <AutoTag />
        {c.modality === "image" && <HiresToggle model={model} />}
        <Button
          variant="primary"
          size="lg"
          block
          shortcut="generate"
          className="generate"
          loading={submitting}
          disabled={submitting || !!blocker}
          aria-describedby="composer-preflight"
          onClick={actions.generate}
        >
          {t(submitting ? "composer.submitting" : "composer.generate")}
        </Button>
        <PreflightLine blocker={blocker} model={model} live={isLive} preflight={preflight} />
      </div>
    </aside>
  );
}

/** Remembered per install, off by default. */
function AutoTag() {
  const { t } = useTranslation();
  const [on, setOn] = useState(autoTagOn);
  return (
    <Tooltip content={t("autoTag.hint")}>
      <div className="auto-tag">
        <Checkbox
          checked={on}
          onCheckedChange={(v) => {
            setOn(v === true);
            setAutoTag(v === true);
          }}
          label={t("autoTag.label")}
        />
      </div>
    </Tooltip>
  );
}

/** What a ComfyUI template still needs on the server: custom nodes, model files. */
function LocalNotes({ model }: { model: CatalogModel }) {
  const { t } = useTranslation();
  const wf = model.workflow;
  if (!wf) return null;
  const missing = (wf.downloads ?? []).filter((d) => d.missing);
  return (
    <>
      {wf.missingNodes.length > 0 && (
        <p className="t-meta warn-text local-note">
          {t("composer.localMissingNodes", { nodes: wf.missingNodes.join(", ") })}
        </p>
      )}
      {wf.missingModels.length > 0 && (
        <p className="t-meta warn-text local-note">
          {t("composer.localMissingModels", { fields: wf.missingModels.join(", ") })}
        </p>
      )}
      {missing.length > 0 && (
        <div className="local-downloads">
          <p className="t-meta fg-2">{t("composer.localDownloads")}</p>
          <ul>
            {missing.map((d) => (
              <li key={d.file}>
                <span className="t-mono" title={d.note}>
                  {d.file}
                </span>
                <span className="t-mono t-meta fg-3">
                  {t("composer.localDownloadMeta", {
                    size: formatBytes(d.bytes),
                    folder: d.folder,
                  })}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<ExternalLink />}
                  onClick={() =>
                    void modelPageOpen(model.provider, model.model, d.file).catch((e: unknown) =>
                      toast({
                        tone: "err",
                        title: t("composer.localDownloadFailed"),
                        description: String(e),
                      }),
                    )
                  }
                >
                  {t("composer.localDownloadOpen")}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** The painted mask of an inpaint model: needs the picture in the image slot first. */
function MaskSlot({
  index,
  assetId,
  imageId,
}: {
  index: number;
  assetId: string | null;
  imageId: string | null;
}) {
  const { t } = useTranslation();
  const mask = useStudio((s) => s.assets.find((a) => a.id === assetId));
  const image = useStudio((s) => s.assets.find((a) => a.id === imageId));
  const [open, setOpen] = useState(false);
  return (
    <div className={cx("slot", mask && "is-filled")}>
      <div className={cx("slot-box", !mask && "is-empty")}>
        {mask && <img src={mediaOf(mask).thumb} alt="" className="slot-mask" />}
        <Tooltip content={image ? t("mask.open") : t("mask.needsImage")}>
          <button
            type="button"
            className="slot-add"
            aria-label={t("mask.open")}
            disabled={!image}
            onClick={() => setOpen(true)}
          >
            <Brush aria-hidden />
          </button>
        </Tooltip>
        {mask && (
          <IconButton
            size="sm"
            className="slot-rm"
            label={t("composer.removeRef")}
            icon={<X />}
            onClick={() => actions.setSlot(index, null)}
          />
        )}
      </div>
      <span className="slot-label t-label">{t("roles.mask")}</span>
      {image && open && (
        <MaskEditor
          open={open}
          onOpenChange={setOpen}
          image={{ id: image.id, src: mediaOf(image).full }}
          onSave={(file) => void actions.importDropped(file, index)}
        />
      )}
    </div>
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
  else if (preflight.state === "checking")
    text = t(preflight.uploading ? "composer.preflightUploading" : "composer.preflightChecking");
  else if (preflight.state === "blocked") text = preflight.message ?? t("composer.preflightFailed");
  else if (preflight.state === "skipped") text = t("composer.preflightSkipped");
  else if (preflight.state === "ok") text = t("composer.preflightPassed");
  else text = t("composer.preflightReady");
  if (!blocked && preflight.downscaled?.length)
    text += ` · ${t("composer.downscaled", { count: preflight.downscaled.length, px: preflight.downscaled[0]?.longSide ?? 2048 })}`;
  return (
    <div
      id="composer-preflight"
      className={cx("preflight t-meta", blocked && "is-blocked")}
      title={text}
    >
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
  presets,
  value,
  onChange,
  hint,
}: {
  label: string;
  presets: Preset[];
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
        {presets.length === 0 && <span className="t-meta fg-3">{t("presets.noneInGroup")}</span>}
        {presets.map((p) => (
          <Tooltip key={p.name} content={p.text}>
            <button
              type="button"
              className="chip"
              aria-pressed={value === p.name}
              onClick={() => onChange(value === p.name ? undefined : p.name)}
            >
              {p.label}
            </button>
          </Tooltip>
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
  const [picking, setPicking] = useState(false);
  const wantsVideo = slot.role === "video";
  const provider = useStudio((s) => currentModel(s)?.provider ?? "");
  const limit = inlineLimit(provider);
  const shrinks = !!asset && asset.kind === "image" && limit !== null && asset.file.size > limit;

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
          <Menu>
            <Tooltip content={t("composer.slotHint")}>
              <MenuTrigger asChild>
                <button type="button" className="slot-add" aria-label={t("composer.slotHint")}>
                  <Plus aria-hidden />
                </button>
              </MenuTrigger>
            </Tooltip>
            <MenuContent>
              <MenuItem icon={<ImagePlus />} onSelect={() => setPicking(true)}>
                {t("composer.slotLibrary")}
              </MenuItem>
              <MenuItem icon={<Upload />} onSelect={() => file.current?.click()}>
                {t("composer.slotFiles")}
              </MenuItem>
            </MenuContent>
          </Menu>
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
      <AssetPicker
        open={picking}
        onOpenChange={setPicking}
        kind={wantsVideo ? "video" : "image"}
        onPick={(ids) => {
          setPicking(false);
          if (ids[0]) actions.setSlot(index, ids[0]);
        }}
      />
      <span className="slot-label t-label">{t(`roles.${slot.role}`)}</span>
      {shrinks && (
        <Tooltip
          content={t("composer.downscaledHint", { mb: ((limit ?? 0) / 1048576).toFixed(0) })}
        >
          <span className="slot-note t-mono" tabIndex={0}>
            {t("composer.sentAsJpeg", { px: 2048 })}
          </span>
        </Tooltip>
      )}
    </div>
  );
}
