import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeftRight,
  Brush,
  CircleDashed,
  Crop,
  Eraser,
  Hand,
  Highlighter,
  Lasso,
  Move,
  MousePointerClick,
  PaintBucket,
  Pentagon,
  Pipette,
  Shapes,
  SquareDashed,
  Type,
  WandSparkles,
  ZoomIn,
  Blend,
  Stamp,
  Bandage,
  Target,
  Sun,
  Flame,
  Droplets,
  Droplet,
  Triangle,
  Fingerprint,
  SprayCan,
  Waves,
  AlignHorizontalJustifyStart,
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignVerticalJustifyStart,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignHorizontalDistributeCenter,
  AlignVerticalDistributeCenter,
} from "lucide-react";
import { Button, Checkbox, Kbd, Segmented, Select, Slider, Tooltip, cx } from "../../../components";
import type { TKey } from "../../../i18n";
import { SHORTCUTS, type ShortcutId } from "../../../shortcuts/registry";
import { TOOL_SLOTS, useEd, type BrushOpts, type EdStore, type ToolId } from "../store";
import type { Ctx } from "../actions";
import * as act from "../actions";
import { CROP_ASPECTS } from "../aspects";
import { TextOptions } from "../text/TextPanel";
import { ObjectOptions } from "../local/ObjectOptions";
import { DownloadButton } from "../local/ModelDownload";
import { useLocalModels } from "../local/models";
import { ALIGNS, type Align } from "../tools/layout";
import { canLiquify, isRetouch, removeModel, resetLiquify } from "../tools/retouchTools";
import { useEditorCatalog } from "../ai/PromptBar";
import { useAiPrefs } from "../ai/prefs";
import { formatUsd } from "../../../catalog/price";

export const TOOLS: { id: ToolId; icon: ReactNode; mask?: boolean }[] = [
  { id: "move", icon: <Move /> },
  { id: "marquee", icon: <SquareDashed />, mask: true },
  { id: "ellipse", icon: <CircleDashed />, mask: true },
  { id: "lasso", icon: <Lasso />, mask: true },
  { id: "polygon", icon: <Pentagon />, mask: true },
  { id: "selbrush", icon: <Highlighter />, mask: true },
  { id: "wand", icon: <WandSparkles />, mask: true },
  { id: "object", icon: <MousePointerClick />, mask: true },
  { id: "crop", icon: <Crop /> },
  { id: "brush", icon: <Brush /> },
  { id: "eraser", icon: <Eraser /> },
  { id: "fill", icon: <PaintBucket /> },
  { id: "gradient", icon: <Blend /> },
  { id: "eyedropper", icon: <Pipette /> },
  { id: "text", icon: <Type /> },
  { id: "shape", icon: <Shapes /> },
  { id: "clone", icon: <Stamp /> },
  { id: "heal", icon: <Bandage /> },
  { id: "spot", icon: <Target /> },
  { id: "remove", icon: <SprayCan /> },
  { id: "dodge", icon: <Sun /> },
  { id: "burn", icon: <Flame /> },
  { id: "sponge", icon: <Droplets /> },
  { id: "blur", icon: <Droplet /> },
  { id: "sharpen", icon: <Triangle /> },
  { id: "smudge", icon: <Fingerprint /> },
  { id: "liquify", icon: <Waves /> },
  { id: "hand", icon: <Hand />, mask: true },
  { id: "zoom", icon: <ZoomIn />, mask: true },
];

const toolShortcut = (id: ToolId) => `editor.${id}` as ShortcutId;
const hasShortcut = (id: ToolId) => `editor.${id}` in SHORTCUTS;
const slotOf = (id: ToolId) => TOOL_SLOTS.find((s) => s.includes(id)) ?? null;
/** The tool each slot shows (the one last used in it). */
const slotPick = new Map<ToolId[], ToolId>();

export function Toolbar({ store }: { store: EdStore }) {
  const { t } = useTranslation();
  const tool = useEd(store, (s) => s.tool);
  const mode = useEd(store, (s) => s.mode);
  const fg = useEd(store, (s) => s.fg);
  const bg = useEd(store, (s) => s.bg);
  const [, rerender] = useState(0);
  const slot = slotOf(tool);
  if (slot) slotPick.set(slot, tool);
  const shown = TOOLS.filter((x) => mode === "full" || x.mask).filter((x) => {
    const sl = slotOf(x.id);
    return !sl || (slotPick.get(sl) ?? sl[0]) === x.id;
  });
  return (
    <nav className="edp-tools" aria-label={t("editorPro.tools")}>
      {shown.map((x) => (
        <Tooltip
          key={x.id}
          side="right"
          content={
            <span className="edp-tip">
              {t(`editorPro.tool.${x.id}` as TKey)}{" "}
              {hasShortcut(x.id) && <Kbd shortcut={toolShortcut(x.id)} />}
            </span>
          }
        >
          <button
            type="button"
            className={cx("edp-tool", tool === x.id && "is-on")}
            aria-label={t(`editorPro.tool.${x.id}` as TKey)}
            aria-pressed={tool === x.id}
            onClick={() => {
              store.set({ tool: x.id, crop: x.id === "crop" ? store.s.crop : null });
              rerender((n) => n + 1);
            }}
          >
            {x.icon}
          </button>
        </Tooltip>
      ))}
      {mode === "full" && (
        <div className="edp-colors">
          <label className="edp-swatch is-fg" title={t("editorPro.fg")} style={{ background: fg }}>
            <input
              type="color"
              value={fg}
              aria-label={t("editorPro.fg")}
              onChange={(e) => store.set({ fg: e.target.value })}
            />
          </label>
          <label className="edp-swatch is-bg" title={t("editorPro.bg")} style={{ background: bg }}>
            <input
              type="color"
              value={bg}
              aria-label={t("editorPro.bg")}
              onChange={(e) => store.set({ bg: e.target.value })}
            />
          </label>
          <button
            type="button"
            className="edp-swap"
            aria-label={t("editorPro.swapColors")}
            title={t("editorPro.swapColors")}
            onClick={() => store.set({ fg: bg, bg: fg })}
          >
            <ArrowLeftRight />
          </button>
        </div>
      )}
    </nav>
  );
}

function Num({
  label,
  value,
  min,
  max,
  step = 1,
  unit = "",
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="edp-opt">
      <span className="t-meta fg-2">{label}</span>
      <Slider
        aria-label={label}
        value={value}
        min={min}
        max={max}
        step={step}
        onValueChange={onChange}
        format={(v) => `${Math.round(v * 10) / 10}${unit}`}
      />
    </div>
  );
}

export function BrushOptions({
  store,
  which,
  paint = which === "brush" || which === "eraser",
  opacity = paint,
  compact,
}: {
  store: EdStore;
  which: "brush" | "eraser" | "selbrush" | "spot" | "retouch" | "liquify";
  /** Size, hardness and opacity only (the popup at the pointer). */
  compact?: boolean;
  /** Opacity and flow. */
  paint?: boolean;
  opacity?: boolean;
}) {
  const { t } = useTranslation();
  // Liquify has a size only.
  const o = useEd(store, (s) => s[which] as BrushOpts);
  const tool = useEd(store, (s) => s.tool);
  if (compact && (tool === "clone" || tool === "heal")) opacity = true;
  const set = (p: Partial<BrushOpts>) => store.set({ [which]: { ...store.s[which], ...p } });
  return (
    <>
      <Num
        label={t("editorPro.opt.size")}
        value={o.size}
        min={1}
        max={1000}
        unit=" px"
        onChange={(size) => set({ size })}
      />
      {which !== "liquify" && (
        <Num
          label={t("editorPro.opt.hardness")}
          value={o.hardness}
          min={0}
          max={100}
          unit="%"
          onChange={(hardness) => set({ hardness })}
        />
      )}
      {opacity && (
        <Num
          label={t("editorPro.opt.opacity")}
          value={o.opacity}
          min={1}
          max={100}
          unit="%"
          onChange={(v) => set({ opacity: v })}
        />
      )}
      {paint && !compact && (
        <Num
          label={t("editorPro.opt.flow")}
          value={o.flow}
          min={1}
          max={100}
          unit="%"
          onChange={(flow) => set({ flow })}
        />
      )}
      {!compact && (
        <>
          <Num
            label={t("editorPro.opt.smoothing")}
            value={o.smoothing}
            min={0}
            max={100}
            unit="%"
            onChange={(smoothing) => set({ smoothing })}
          />
          <Checkbox
            label={t("editorPro.opt.pressure")}
            checked={o.pressure}
            onCheckedChange={(pressure) => set({ pressure })}
          />
        </>
      )}
    </>
  );
}

function SelectModeOption({ store }: { store: EdStore }) {
  const { t } = useTranslation();
  const mode = useEd(store, (s) => s.selectMode);
  return (
    <Segmented
      aria-label={t("editorPro.opt.selectMode")}
      value={mode}
      onValueChange={(v) => store.set({ selectMode: v as typeof mode })}
      options={(["replace", "add", "subtract", "intersect"] as const).map((m) => ({
        value: m,
        label: t(`editorPro.selectMode.${m}`),
      }))}
    />
  );
}

/** The bar under the header: options of the current tool. */
export function ToolOptions({ c }: { c: Ctx }) {
  const { t } = useTranslation();
  const store = c.store;
  const tool = useEd(store, (s) => s.tool);
  const wand = useEd(store, (s) => s.wand);
  const fill = useEd(store, (s) => s.fill);
  const grad = useEd(store, (s) => s.gradient);
  const shape = useEd(store, (s) => s.shape);
  const crop = useEd(store, (s) => s.crop);
  const aspect = useEd(store, (s) => s.cropAspect);
  const doc = useEd(store, (s) => s.doc);
  const target = useEd(store, (s) => s.target);
  // Re-render when the active layer changes (the warning below depends on it).
  useEd(store, (s) => s.active);
  const paintable =
    (["brush", "eraser", "fill", "gradient"] as ToolId[]).includes(tool) || isRetouch(tool);
  const needsPixels = paintable && !canPaint(c);
  const al = store.activeLayer();
  const warped = paintable && target === "content" && !!al && act.isWarped(al);
  let body: ReactNode = null;
  switch (tool) {
    case "brush":
    case "eraser":
    case "selbrush":
      body = <BrushOptions store={store} which={tool} />;
      break;
    case "marquee":
    case "ellipse":
    case "lasso":
    case "polygon":
      body = <SelectModeOption store={store} />;
      break;
    case "wand":
      body = (
        <>
          <SelectModeOption store={store} />
          <Num
            label={t("editorPro.opt.tolerance")}
            value={wand.tolerance}
            min={0}
            max={255}
            onChange={(tolerance) => store.set({ wand: { ...wand, tolerance } })}
          />
          <Checkbox
            label={t("editorPro.opt.contiguous")}
            checked={wand.contiguous}
            onCheckedChange={(contiguous) => store.set({ wand: { ...wand, contiguous } })}
          />
          <Checkbox
            label={t("editorPro.opt.allLayers")}
            checked={wand.allLayers}
            onCheckedChange={(allLayers) => store.set({ wand: { ...wand, allLayers } })}
          />
        </>
      );
      break;
    case "object":
      body = (
        <>
          <SelectModeOption store={store} />
          <ObjectOptions c={c} />
        </>
      );
      break;
    case "fill":
      body = (
        <>
          <Num
            label={t("editorPro.opt.tolerance")}
            value={fill.tolerance}
            min={0}
            max={255}
            onChange={(tolerance) => store.set({ fill: { ...fill, tolerance } })}
          />
          <Checkbox
            label={t("editorPro.opt.contiguous")}
            checked={fill.contiguous}
            onCheckedChange={(contiguous) => store.set({ fill: { ...fill, contiguous } })}
          />
        </>
      );
      break;
    case "gradient":
      body = (
        <>
          <Segmented
            aria-label={t("editorPro.opt.gradient")}
            value={grad.kind}
            onValueChange={(v) =>
              store.set({ gradient: { ...grad, kind: v as "linear" | "radial" } })
            }
            options={[
              { value: "linear", label: t("editorPro.opt.linear") },
              { value: "radial", label: t("editorPro.opt.radial") },
            ]}
          />
          <Checkbox
            label={t("editorPro.opt.toTransparent")}
            checked={grad.toTransparent}
            onCheckedChange={(toTransparent) => store.set({ gradient: { ...grad, toTransparent } })}
          />
        </>
      );
      break;
    case "shape":
      body = (
        <Segmented
          aria-label={t("editorPro.tool.shape")}
          value={shape}
          onValueChange={(v) => store.set({ shape: v as typeof shape })}
          options={(["rect", "ellipse", "line"] as const).map((k) => ({
            value: k,
            label: t(`editorPro.shapeKind.${k}`),
          }))}
        />
      );
      break;
    case "crop": {
      const r = crop ?? { x: 0, y: 0, w: doc.width, h: doc.height };
      body = (
        <>
          <div className="edp-opt">
            <span className="t-meta fg-2">{t("editor.aspect")}</span>
            <Select
              compact
              aria-label={t("editor.aspect")}
              value={aspect}
              onValueChange={(v) => act.setCropAspect(c, v)}
              options={CROP_ASPECTS.map((a) => ({
                value: a,
                label: t(`editor.aspects.${a.replace(":", "x")}` as TKey),
              }))}
            />
          </div>
          <span className="t-mono fg-2">
            {t("editor.size", { w: Math.round(r.w), h: Math.round(r.h) })}
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => store.set({ crop: null, cropAspect: "free" })}
          >
            {t("editor.resetCrop")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!crop}
            onClick={() => crop && act.applyCrop(c, crop)}
          >
            {t("editorPro.applyCrop")}
          </Button>
          <span className="t-meta fg-3">{t("editorPro.cropHint")}</span>
        </>
      );
      break;
    }
    case "eyedropper":
      body = <span className="t-meta fg-3">{t("editorPro.eyedropperHint")}</span>;
      break;
    case "clone":
    case "heal":
    case "spot":
    case "remove":
    case "dodge":
    case "burn":
    case "sponge":
    case "blur":
    case "sharpen":
    case "smudge":
      body = <RetouchOptions c={c} />;
      break;
    case "liquify":
      body = <LiquifyOptions c={c} />;
      break;
    case "text":
      body = <TextOptions c={c} />;
      break;
    case "move":
      body = <MoveOptions c={c} />;
      break;
    default:
      body = null;
  }
  return (
    <div className="edp-options" role="toolbar" aria-label={t("editorPro.toolOptions")}>
      <span className="t-label">{t(`editorPro.tool.${tool}` as TKey)}</span>
      {body}
      {needsPixels && (
        <span className="edp-warn t-meta">
          {t(
            target === "mask"
              ? "editorPro.noMask"
              : warped
                ? "editorRetouch.warped"
                : "editorPro.needsRaster",
          )}
        </span>
      )}
      {tool === "liquify" && !canLiquify(c, c.store.s) && (
        <span className="edp-warn t-meta">{t("editorRetouch.liquifyNeedsLayer")}</span>
      )}
    </div>
  );
}

function canPaint(c: Ctx) {
  const s = c.store.s;
  const l = c.store.activeLayer();
  if (!l) return false;
  if (s.target === "mask") return !!l.mask;
  return (l.kind === "raster" || l.kind === "generative") && !act.isWarped(l);
}

/** Switch between the tools of one toolbar slot (clone / heal / spot, …). */
function SlotSwitch({ store }: { store: EdStore }) {
  const { t } = useTranslation();
  const tool = useEd(store, (s) => s.tool);
  const slot = slotOf(tool);
  if (!slot) return null;
  return (
    <Select
      compact
      aria-label={t("editorRetouch.slot")}
      value={tool}
      onValueChange={(v) => store.set({ tool: v as ToolId })}
      options={slot.map((id) => ({ value: id, label: t(`editorPro.tool.${id}` as TKey) }))}
    />
  );
}

/** The Remove brush: which model a stroke runs, and its price before the first one. */
function RemoveOptions({ store }: { store: EdStore }) {
  const { t } = useTranslation();
  const catalog = useEditorCatalog();
  useAiPrefs();
  const plan = removeModel(catalog, [1024, 1024]);
  return (
    <>
      <SlotSwitch store={store} />
      <BrushOptions store={store} which="spot" paint={false} />
      {plan ? (
        <span className="t-meta fg-2" data-remove-model>
          {t("editorRetouch.removeModel", {
            model: plan.model.name,
            price:
              plan.usd === 0
                ? t("editorAi.free")
                : plan.usd === null
                  ? t("editorAi.priceUnknown")
                  : t("editorAi.price", { usd: formatUsd(plan.usd) }),
          })}
        </span>
      ) : (
        <span className="t-meta fg-2">{t("editorRetouch.removeNoModel")}</span>
      )}
      <span className="t-meta fg-3">{t("editorRetouch.removeHint")}</span>
    </>
  );
}

function RetouchOptions({ c }: { c: Ctx }) {
  const { t } = useTranslation();
  const store = c.store;
  const tool = useEd(store, (s) => s.tool);
  const o = useEd(store, (s) => s.retouch);
  const clone = useEd(store, (s) => s.clone);
  const erase = useLocalModels((s) => s.list).filter((m) => m.purpose === "erase");
  const set = (p: Partial<typeof o>) => store.set({ retouch: { ...store.s.retouch, ...p } });
  const cloning = tool === "clone" || tool === "heal";
  if (tool === "remove") return <RemoveOptions store={store} />;
  if (tool === "spot") {
    const missing = !erase.some((m) => m.installed);
    const def = erase.find((m) => m.default) ?? erase[0];
    return (
      <>
        <SlotSwitch store={store} />
        <BrushOptions store={store} which="spot" paint={false} />
        {missing && def ? (
          <>
            <span className="t-meta fg-2">{t("editorRetouch.spotNeedsModel")}</span>
            <DownloadButton id={def.id} />
          </>
        ) : (
          <span className="t-meta fg-3">{t("editorRetouch.spotHint")}</span>
        )}
      </>
    );
  }
  return (
    <>
      <SlotSwitch store={store} />
      <BrushOptions store={store} which="retouch" paint={false} opacity={cloning} />
      {cloning ? (
        <>
          <Checkbox
            label={t("editorRetouch.aligned")}
            checked={clone.aligned}
            onCheckedChange={(aligned) =>
              store.set({ clone: { ...store.s.clone, aligned, offset: null } })
            }
          />
          <span className="t-meta fg-3">
            {t(clone.src ? "editorRetouch.sourceSet" : "editorRetouch.sourceHint")}
          </span>
        </>
      ) : (
        <>
          <Num
            label={t(
              tool === "dodge" || tool === "burn"
                ? "editorRetouch.exposure"
                : "editorRetouch.strength",
            )}
            value={o.strength}
            min={1}
            max={100}
            unit="%"
            onChange={(strength) => set({ strength })}
          />
          {(tool === "dodge" || tool === "burn") && (
            <Segmented
              aria-label={t("editorRetouch.range")}
              value={o.range}
              onValueChange={(v) => set({ range: v as typeof o.range })}
              options={(["shadows", "midtones", "highlights"] as const).map((r) => ({
                value: r,
                label: t(`editorRetouch.ranges.${r}`),
              }))}
            />
          )}
          {tool === "sponge" && (
            <Segmented
              aria-label={t("editorRetouch.spongeMode")}
              value={o.saturate ? "saturate" : "desaturate"}
              onValueChange={(v) => set({ saturate: v === "saturate" })}
              options={(["desaturate", "saturate"] as const).map((r) => ({
                value: r,
                label: t(`editorRetouch.sponge.${r}`),
              }))}
            />
          )}
        </>
      )}
    </>
  );
}

function LiquifyOptions({ c }: { c: Ctx }) {
  const { t } = useTranslation();
  const store = c.store;
  const o = useEd(store, (s) => s.liquify);
  useEd(store, (s) => s.doc);
  const l = store.activeLayer();
  const set = (p: Partial<typeof o>) => store.set({ liquify: { ...store.s.liquify, ...p } });
  return (
    <>
      <Segmented
        aria-label={t("editorRetouch.liquifyMode")}
        value={o.mode}
        onValueChange={(v) => set({ mode: v as typeof o.mode })}
        options={(["push", "bloat", "pucker", "reconstruct"] as const).map((m) => ({
          value: m,
          label: t(`editorRetouch.liquify.${m}`),
        }))}
      />
      <Num
        label={t("editorPro.opt.size")}
        value={o.size}
        min={4}
        max={1000}
        unit=" px"
        onChange={(size) => set({ size })}
      />
      <Num
        label={t("editorRetouch.strength")}
        value={o.strength}
        min={1}
        max={100}
        unit="%"
        onChange={(strength) => set({ strength })}
      />
      {l?.liquify && (
        <Button size="sm" variant="ghost" onClick={() => resetLiquify(c, l)}>
          {t("editorRetouch.liquifyReset")}
        </Button>
      )}
    </>
  );
}

const ALIGN_ICON: Record<Align, ReactNode> = {
  left: <AlignHorizontalJustifyStart />,
  hcenter: <AlignHorizontalJustifyCenter />,
  right: <AlignHorizontalJustifyEnd />,
  top: <AlignVerticalJustifyStart />,
  vcenter: <AlignVerticalJustifyCenter />,
  bottom: <AlignVerticalJustifyEnd />,
};

function MoveOptions({ c }: { c: Ctx }) {
  const { t } = useTranslation();
  const store = c.store;
  const mode = useEd(store, (s) => s.transformMode);
  const picked = useEd(store, (s) => s.picked.length);
  const l = store.activeLayer();
  return (
    <>
      <Segmented
        aria-label={t("editorLayout.transformMode")}
        value={mode}
        onValueChange={(v) => store.set({ transformMode: v as typeof mode })}
        options={(["scale", "distort", "perspective"] as const).map((m) => ({
          value: m,
          label: t(`editorLayout.mode.${m}`),
        }))}
      />
      {l?.transform.quad && (
        <Button size="sm" variant="ghost" onClick={() => act.resetQuad(c, l.id)}>
          {t("editorLayout.resetWarp")}
        </Button>
      )}
      <span className="ed-sep" />
      <div className="edp-align" role="group" aria-label={t("editorLayout.align")}>
        {ALIGNS.map((a) => (
          <button
            key={a}
            type="button"
            className="edp-tool"
            aria-label={t(`editorLayout.aligns.${a}`)}
            title={t(picked > 1 ? `editorLayout.aligns.${a}` : "editorLayout.toCanvas", {
              what: t(`editorLayout.aligns.${a}`),
            })}
            onClick={() => act.alignPicked(c, a)}
          >
            {ALIGN_ICON[a]}
          </button>
        ))}
        <button
          type="button"
          className="edp-tool"
          aria-label={t("editorLayout.distributeH")}
          title={t("editorLayout.distributeH")}
          disabled={picked < 3}
          onClick={() => act.distributePicked(c, "horizontal")}
        >
          <AlignHorizontalDistributeCenter />
        </button>
        <button
          type="button"
          className="edp-tool"
          aria-label={t("editorLayout.distributeV")}
          title={t("editorLayout.distributeV")}
          disabled={picked < 3}
          onClick={() => act.distributePicked(c, "vertical")}
        >
          <AlignVerticalDistributeCenter />
        </button>
      </div>
    </>
  );
}
