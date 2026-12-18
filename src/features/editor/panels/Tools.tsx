import type { ReactNode } from "react";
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
} from "lucide-react";
import { Button, Checkbox, Kbd, Segmented, Select, Slider, Tooltip, cx } from "../../../components";
import type { TKey } from "../../../i18n";
import type { ShortcutId } from "../../../shortcuts/registry";
import { useEd, type BrushOpts, type EdStore, type ToolId } from "../store";
import type { Ctx } from "../actions";
import * as act from "../actions";
import { CROP_ASPECTS, aspectValue } from "../aspects";
import { ObjectOptions } from "../local/ObjectOptions";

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
  { id: "hand", icon: <Hand />, mask: true },
  { id: "zoom", icon: <ZoomIn />, mask: true },
];

export const toolShortcut = (id: ToolId) => `editor.${id}` as ShortcutId;

export function Toolbar({ store }: { store: EdStore }) {
  const { t } = useTranslation();
  const tool = useEd(store, (s) => s.tool);
  const mode = useEd(store, (s) => s.mode);
  const fg = useEd(store, (s) => s.fg);
  const bg = useEd(store, (s) => s.bg);
  return (
    <nav className="edp-tools" aria-label={t("editorPro.tools")}>
      {TOOLS.filter((x) => mode === "full" || x.mask).map((x) => (
        <Tooltip
          key={x.id}
          side="right"
          content={
            <span className="edp-tip">
              {t(`editorPro.tool.${x.id}` as TKey)} <Kbd shortcut={toolShortcut(x.id)} />
            </span>
          }
        >
          <button
            type="button"
            className={cx("edp-tool", tool === x.id && "is-on")}
            aria-label={t(`editorPro.tool.${x.id}` as TKey)}
            aria-pressed={tool === x.id}
            onClick={() => store.set({ tool: x.id, crop: x.id === "crop" ? store.s.crop : null })}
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

function BrushOptions({
  store,
  which,
}: {
  store: EdStore;
  which: "brush" | "eraser" | "selbrush";
}) {
  const { t } = useTranslation();
  const o = useEd(store, (s) => s[which]);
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
      <Num
        label={t("editorPro.opt.hardness")}
        value={o.hardness}
        min={0}
        max={100}
        unit="%"
        onChange={(hardness) => set({ hardness })}
      />
      {which !== "selbrush" && (
        <>
          <Num
            label={t("editorPro.opt.opacity")}
            value={o.opacity}
            min={1}
            max={100}
            unit="%"
            onChange={(opacity) => set({ opacity })}
          />
          <Num
            label={t("editorPro.opt.flow")}
            value={o.flow}
            min={1}
            max={100}
            unit="%"
            onChange={(flow) => set({ flow })}
          />
        </>
      )}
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
  const paintable = (["brush", "eraser", "fill", "gradient"] as ToolId[]).includes(tool);
  const needsPixels = paintable && !canPaint(c);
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
              onValueChange={(v) => {
                const ratio = aspectValue(v, doc.width, doc.height);
                let next = r;
                if (ratio) {
                  const w = Math.min(r.w, r.h * ratio);
                  const h = w / ratio;
                  next = { x: r.x + (r.w - w) / 2, y: r.y + (r.h - h) / 2, w, h };
                }
                store.set({ cropAspect: v, crop: next });
              }}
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
    case "text":
      body = <span className="t-meta fg-3">{t("editorPro.textHint")}</span>;
      break;
    case "move":
      body = <span className="t-meta fg-3">{t("editorPro.moveHint")}</span>;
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
          {t(target === "mask" ? "editorPro.noMask" : "editorPro.needsRaster")}
        </span>
      )}
    </div>
  );
}

function canPaint(c: Ctx) {
  const s = c.store.s;
  const l = c.store.activeLayer();
  if (!l) return false;
  if (s.target === "mask") return !!l.mask;
  return l.kind === "raster" || l.kind === "generative";
}
