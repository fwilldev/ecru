import { useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { FlipHorizontal2, FlipVertical2, Plus, Trash2, Upload } from "lucide-react";
import {
  Button,
  Checkbox,
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  Section,
  Segmented,
  Select,
  Slider,
  Textarea,
  cx,
  toast,
} from "../../../components";
import type { TKey } from "../../../i18n";
import { ADJUST, defaultAdjust, type AdjustDef, type AdjustGroup } from "../recipe";
import { PRESETS, activePreset, presetAdjust } from "../presets";
import {
  BW_CHANNELS,
  FILTER_FIELDS,
  FILTER_TYPES,
  HSL_CENTRES,
  HSL_RANGES,
  curveTable,
  defaultFilter,
  type Adjustment,
  type CurvePoint,
  type Filter,
  type HslRange,
} from "../adjustments";
import { identity, updateLayer, contentSize, type Layer } from "../document";
import { useEd } from "../store";
import type { Ctx } from "../actions";
import * as act from "../actions";
import { useFonts } from "../fonts";
import type { ShapeOp, TextOp } from "../localEdit";
import { BLACK, WHITE } from "../colors";
import { GenerativeSection } from "../ai/PromptBar";
import { EffectsEditor } from "./Effects";
import { AdjustPresets } from "./Presets";

/** Label + slider; double-click resets. `live` changes fold into one undo step until release. */
export function SliderRow({
  label,
  value,
  min,
  max,
  step = 1,
  format = (v: number) => `${Math.round(v * 100) / 100}`,
  onChange,
  onCommit,
  onReset,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format?: (v: number) => string;
  onChange: (v: number) => void;
  onCommit: () => void;
  onReset?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="ed-slider"
      onDoubleClick={onReset}
      title={onReset ? t("editor.resetHint") : undefined}
    >
      <span className="t-meta fg-2">{label}</span>
      <Slider
        value={value}
        min={min}
        max={max}
        step={step}
        aria-label={label}
        format={format}
        onValueChange={onChange}
        onValueCommit={onCommit}
      />
    </div>
  );
}

const GROUPS: AdjustGroup[] = ["light", "color", "detail", "effects"];

/**
 * Always-visible "Adjust" panel: the Basic sliders for the whole image. They edit the topmost
 * unmasked Basic adjustment layer and create it on the first move (`act.setQuickAdjust`). Hidden
 * while that layer is selected, because the properties below show the same sliders then.
 */
export function QuickAdjust({ c }: { c: Ctx }) {
  const { t } = useTranslation();
  const store = c.store;
  const doc = useEd(store, (s) => s.doc);
  const active = useEd(store, (s) => s.active);
  const quick = act.quickAdjustLayer(doc);
  if (quick && quick.id === active) return null;
  const values = quick?.adjust.type === "basic" ? quick.adjust.adjust : defaultAdjust();
  const seal = () => store.seal();
  return (
    <Section
      label={t("editorPro.quickAdjust.title")}
      collapsible
      aux={
        quick ? (
          <button
            type="button"
            className="ed-link t-meta"
            onClick={() => store.set({ active: quick.id, picked: [quick.id] })}
          >
            {t("editorPro.quickAdjust.showLayer")}
          </button>
        ) : undefined
      }
    >
      {GROUPS.map((g) => (
        <Section key={g} label={t(`editor.groups.${g}`)} collapsible defaultOpen={g !== "effects"}>
          {ADJUST.filter((d) => d.group === g).map((d: AdjustDef) => (
            <SliderRow
              key={d.key}
              label={t(`editor.adjust.${d.key}`)}
              value={values[d.key]}
              min={d.min}
              max={d.max}
              step={d.step}
              format={
                d.key === "exposure"
                  ? (v) => `${v > 0 ? "+" : ""}${v.toFixed(2)}`
                  : (v) => `${v > 0 && d.min < 0 ? "+" : ""}${v}`
              }
              onChange={(v) => act.setQuickAdjust(c, { [d.key]: v }, `quick:${d.key}`)}
              onCommit={seal}
              onReset={() => act.setQuickAdjust(c, { [d.key]: d.default }, null)}
            />
          ))}
        </Section>
      ))}
    </Section>
  );
}

export function PropertiesPanel({ c }: { c: Ctx }) {
  const { t } = useTranslation();
  const store = c.store;
  const active = useEd(store, (s) => s.active);
  const doc = useEd(store, (s) => s.doc);
  const l = store.activeLayer();
  void active;
  void doc;
  if (!l) return <p className="t-meta fg-3 edp-empty">{t("editorPro.noLayer")}</p>;

  const set = (fn: (x: Layer) => Layer, label: string, key: string | null = null) =>
    store.commit(updateLayer(store.s.doc, l.id, fn), label, key);
  const seal = () => store.seal();

  return (
    <div className="edp-props">
      {l.kind === "generative" && <GenerativeSection key={l.id} c={c} layer={l} />}
      {l.kind === "adjustment" && <AdjustmentEditor c={c} layer={l} />}
      {l.kind === "text" && <TextEditor layer={l} set={set} seal={seal} />}
      {l.kind === "shape" && <ShapeEditor layer={l} set={set} seal={seal} />}
      {l.kind !== "adjustment" && l.kind !== "group" && (
        <TransformEditor layer={l} c={c} set={set} seal={seal} />
      )}
      {l.kind !== "adjustment" && <FiltersEditor layer={l} set={set} seal={seal} />}
      {l.kind !== "adjustment" && <EffectsEditor layer={l} set={set} seal={seal} />}
      {l.mask && (
        <Section label={t("editorPro.mask")}>
          <div className="edp-row">
            <Checkbox
              label={t("editorPro.maskEnabled")}
              checked={l.mask.enabled}
              onCheckedChange={(v) =>
                set((x) => (x.mask ? { ...x, mask: { ...x.mask, enabled: v } } : x), "mask")
              }
            />
            <Checkbox
              label={t("editorPro.maskInvert")}
              checked={l.mask.invert}
              onCheckedChange={(v) =>
                set((x) => (x.mask ? { ...x, mask: { ...x.mask, invert: v } } : x), "mask")
              }
            />
            <Checkbox
              label={t("editorLayout.maskLinked")}
              checked={l.mask.linked}
              onCheckedChange={(v) =>
                set((x) => (x.mask ? { ...x, mask: { ...x.mask, linked: v } } : x), "mask")
              }
            />
          </div>
          <SliderRow
            label={t("editorPro.maskDensity")}
            value={Math.round(l.mask.density * 100)}
            min={0}
            max={100}
            format={(v) => `${v}%`}
            onChange={(v) =>
              set(
                (x) => (x.mask ? { ...x, mask: { ...x.mask, density: v / 100 } } : x),
                "mask",
                `density:${l.id}`,
              )
            }
            onCommit={seal}
          />
          <SliderRow
            label={t("editorPro.maskFeather")}
            value={l.mask.feather}
            min={0}
            max={250}
            step={0.5}
            format={(v) => `${v} px`}
            onChange={(v) =>
              set(
                (x) => (x.mask ? { ...x, mask: { ...x.mask, feather: v } } : x),
                "mask",
                `feather:${l.id}`,
              )
            }
            onCommit={seal}
          />
          <div className="ed-actions">
            <Button size="sm" variant="ghost" onClick={() => act.selectionFrom(c, "mask")}>
              {t("editorPro.selectionFromMask")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => act.applyMask(c)}
              disabled={l.kind === "adjustment"}
            >
              {t("editorPro.applyMask")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => act.deleteMask(c)}>
              {t("editorPro.deleteMask")}
            </Button>
          </div>
        </Section>
      )}
    </div>
  );
}

type Set = (fn: (x: Layer) => Layer, label: string, key?: string | null) => void;

function TransformEditor({
  layer: l,
  c,
  set,
  seal,
}: {
  layer: Layer;
  c: Ctx;
  set: Set;
  seal: () => void;
}) {
  const { t } = useTranslation();
  const tr = l.transform;
  const num = (k: "x" | "y" | "rotation", v: number) =>
    set((x) => ({ ...x, transform: { ...x.transform, [k]: v } }), "transform", `tr:${k}:${l.id}`);
  const size = contentSize(l, c.store.s.doc);
  return (
    <Section label={t("editorPro.transform")} collapsible defaultOpen={false}>
      <div className="edp-grid2">
        <label className="edp-num">
          <span className="t-meta fg-2">{t("editorPro.posX")}</span>
          <input
            type="number"
            value={Math.round(tr.x - (size.w * Math.abs(tr.scaleX)) / 2)}
            onChange={(e) => num("x", Number(e.target.value) + (size.w * Math.abs(tr.scaleX)) / 2)}
            onBlur={seal}
          />
        </label>
        <label className="edp-num">
          <span className="t-meta fg-2">{t("editorPro.posY")}</span>
          <input
            type="number"
            value={Math.round(tr.y - (size.h * Math.abs(tr.scaleY)) / 2)}
            onChange={(e) => num("y", Number(e.target.value) + (size.h * Math.abs(tr.scaleY)) / 2)}
            onBlur={seal}
          />
        </label>
      </div>
      <SliderRow
        label={t("editorPro.scale")}
        value={Math.round(Math.abs(tr.scaleX) * 1000) / 10}
        min={1}
        max={400}
        step={0.5}
        format={(v) => `${v}%`}
        onChange={(v) =>
          set(
            (x) => {
              const k = v / 100 / Math.abs(x.transform.scaleX || 1);
              return {
                ...x,
                transform: {
                  ...x.transform,
                  scaleX: x.transform.scaleX * k,
                  scaleY: x.transform.scaleY * k,
                },
              };
            },
            "transform",
            `scale:${l.id}`,
          )
        }
        onCommit={seal}
      />
      <SliderRow
        label={t("editorPro.rotation")}
        value={Math.round(tr.rotation * 10) / 10}
        min={-180}
        max={180}
        step={0.1}
        format={(v) => `${v}°`}
        onChange={(v) => num("rotation", v)}
        onCommit={seal}
        onReset={() => num("rotation", 0)}
      />
      <div className="ed-actions">
        <IconButton
          size="sm"
          label={t("editor.flipH")}
          icon={<FlipHorizontal2 />}
          onClick={() =>
            set((x) => ({ ...x, transform: { ...x.transform, flipH: !x.transform.flipH } }), "flip")
          }
        />
        <IconButton
          size="sm"
          label={t("editor.flipV")}
          icon={<FlipVertical2 />}
          onClick={() =>
            set((x) => ({ ...x, transform: { ...x.transform, flipV: !x.transform.flipV } }), "flip")
          }
        />
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            const { width: W, height: H } = c.store.s.doc;
            set(
              (x) => ({ ...x, transform: { ...identity(size.w, size.h), x: W / 2, y: H / 2 } }),
              "transform",
            );
          }}
        >
          {t("editorPro.resetTransform")}
        </Button>
      </div>
    </Section>
  );
}

function FiltersEditor({ layer: l, set, seal }: { layer: Layer; set: Set; seal: () => void }) {
  const { t } = useTranslation();
  const put = (i: number, f: Filter | null, key: string | null = null) =>
    set(
      (x) => ({
        ...x,
        filters: f
          ? x.filters.map((g, j) => (j === i ? f : g))
          : x.filters.filter((_, j) => j !== i),
      }),
      "filter",
      key,
    );
  return (
    <Section
      label={t("editorPro.filters")}
      aux={
        <Menu>
          <MenuTrigger asChild>
            <IconButton size="sm" label={t("editorPro.addFilter")} icon={<Plus />} />
          </MenuTrigger>
          <MenuContent>
            {FILTER_TYPES.map((f) => (
              <MenuItem
                key={f}
                onSelect={() =>
                  set((x) => ({ ...x, filters: [...x.filters, defaultFilter(f)] }), "filter")
                }
              >
                {t(`editorPro.filter.${f}` as TKey)}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      }
    >
      {!l.filters.length && <p className="t-meta fg-3">{t("editorPro.noFilters")}</p>}
      {l.filters.map((f, i) => (
        <div key={i} className={cx("edp-filter", !f.enabled && "is-off")}>
          <div className="edp-row">
            <Checkbox
              label={t(`editorPro.filter.${f.type}` as TKey)}
              checked={f.enabled}
              onCheckedChange={(v) => put(i, { ...f, enabled: v })}
            />
            <IconButton
              size="sm"
              label={t("editorPro.removeFilter")}
              icon={<Trash2 />}
              onClick={() => put(i, null)}
            />
          </div>
          {Object.entries(FILTER_FIELDS[f.type]).map(([k, [min, max, step]]) => (
            <SliderRow
              key={k}
              label={t(`editorPro.filterField.${k}` as TKey)}
              value={(f as unknown as Record<string, number>)[k] ?? 0}
              min={min}
              max={max}
              step={step}
              onChange={(v) => put(i, { ...f, [k]: v } as Filter, `filter:${i}:${k}`)}
              onCommit={seal}
            />
          ))}
          {f.type === "noise" && (
            <Checkbox
              label={t("editorPro.filterField.mono")}
              checked={f.mono}
              onCheckedChange={(v) => put(i, { ...f, mono: v })}
            />
          )}
        </div>
      ))}
    </Section>
  );
}

function TextEditor({
  layer: l,
  set,
  seal,
}: {
  layer: Extract<Layer, { kind: "text" }>;
  set: Set;
  seal: () => void;
}) {
  const { t } = useTranslation();
  const fonts = useFonts();
  const o = l.text;
  const put = (p: Partial<TextOp>, key: string | null = null) =>
    set(
      (x) =>
        x.kind === "text"
          ? {
              ...x,
              text: { ...x.text, ...p },
              name: p.text !== undefined ? p.text.slice(0, 40) || x.name : x.name,
            }
          : x,
      "text",
      key,
    );
  return (
    <Section label={t("editorPro.kind.text")}>
      <Textarea
        aria-label={t("editorPro.textContent")}
        value={o.text}
        rows={3}
        onChange={(e) => put({ text: e.target.value }, `text:${l.id}`)}
        onBlur={seal}
      />
      <div className="edp-row">
        <Select
          compact
          aria-label={t("editorPro.font")}
          value={o.font ?? "archivo"}
          onValueChange={(v) => put({ font: v })}
          options={fonts.map((f) => ({ value: f.id, label: f.label }))}
        />
        <label className="edp-color" title={t("editorPro.textColor")}>
          <input
            type="color"
            aria-label={t("editorPro.textColor")}
            value={o.color?.startsWith("#") ? o.color.slice(0, 7) : WHITE}
            onChange={(e) => put({ color: e.target.value }, `tc:${l.id}`)}
            onBlur={seal}
          />
        </label>
      </div>
      <SliderRow
        label={t("editorPro.textSize")}
        value={o.size_pct ?? 6}
        min={0.5}
        max={40}
        step={0.1}
        format={(v) => `${v}%`}
        onChange={(v) => put({ size_pct: v }, `ts:${l.id}`)}
        onCommit={seal}
      />
      <SliderRow
        label={t("editorPro.letterSpacing")}
        value={o.letter_spacing ?? 0}
        min={-0.2}
        max={1}
        step={0.01}
        onChange={(v) => put({ letter_spacing: v }, `ls:${l.id}`)}
        onCommit={seal}
      />
      <SliderRow
        label={t("editorPro.lineHeight")}
        value={o.line_height ?? 1.2}
        min={0.7}
        max={3}
        step={0.05}
        onChange={(v) => put({ line_height: v }, `lh:${l.id}`)}
        onCommit={seal}
      />
      <SliderRow
        label={t("editorPro.maxWidth")}
        value={o.max_width_pct ?? 90}
        min={5}
        max={100}
        format={(v) => `${v}%`}
        onChange={(v) => put({ max_width_pct: v }, `mw:${l.id}`)}
        onCommit={seal}
      />
      <Segmented
        aria-label={t("editorPro.align")}
        value={o.align ?? "center"}
        onValueChange={(v) => put({ align: v as TextOp["align"] })}
        options={(["left", "center", "right"] as const).map((a) => ({
          value: a,
          label: t(`editorPro.alignTo.${a}`),
        }))}
      />
      <div className="edp-row edp-wrap">
        <Checkbox
          label={t("editorPro.bold")}
          checked={o.weight === "bold" || (typeof o.weight === "number" && o.weight >= 600)}
          onCheckedChange={(v) => put({ weight: v ? "bold" : "normal" })}
        />
        <Checkbox
          label={t("editorPro.italic")}
          checked={!!o.italic}
          onCheckedChange={(v) => put({ italic: v })}
        />
        <Checkbox
          label={t("editorPro.uppercase")}
          checked={!!o.uppercase}
          onCheckedChange={(v) => put({ uppercase: v })}
        />
        <Checkbox
          label={t("editorPro.shadow")}
          checked={!!o.shadow}
          onCheckedChange={(v) => put({ shadow: v })}
        />
      </div>
      <div className="edp-row edp-wrap">
        <Checkbox
          label={t("editorPro.outline")}
          checked={!!o.outline}
          onCheckedChange={(v) => put({ outline: v ? BLACK : undefined })}
        />
        {o.outline && (
          <label className="edp-color">
            <input
              type="color"
              aria-label={t("editorPro.outline")}
              value={o.outline.slice(0, 7)}
              onChange={(e) => put({ outline: e.target.value })}
            />
          </label>
        )}
        <Checkbox
          label={t("editorPro.textBackground")}
          checked={!!o.background}
          onCheckedChange={(v) => put({ background: v ? BLACK : undefined })}
        />
        {o.background && (
          <label className="edp-color">
            <input
              type="color"
              aria-label={t("editorPro.textBackground")}
              value={o.background.slice(0, 7)}
              onChange={(e) => put({ background: e.target.value })}
            />
          </label>
        )}
      </div>
    </Section>
  );
}

function ShapeEditor({
  layer: l,
  set,
  seal,
}: {
  layer: Extract<Layer, { kind: "shape" }>;
  set: Set;
  seal: () => void;
}) {
  const { t } = useTranslation();
  const o = l.shape;
  const put = (p: Partial<ShapeOp>, key: string | null = null) =>
    set((x) => (x.kind === "shape" ? { ...x, shape: { ...x.shape, ...p } } : x), "shape", key);
  return (
    <Section label={t("editorPro.kind.shape")}>
      <Segmented
        aria-label={t("editorPro.tool.shape")}
        value={o.kind ?? "rect"}
        onValueChange={(v) => put({ kind: v as ShapeOp["kind"] })}
        options={(["rect", "ellipse", "line"] as const).map((k) => ({
          value: k,
          label: t(`editorPro.shapeKind.${k}`),
        }))}
      />
      <div className="edp-row edp-wrap">
        <Checkbox
          label={t("editorPro.fill")}
          checked={!!o.fill}
          onCheckedChange={(v) => put({ fill: v ? WHITE : undefined })}
        />
        {o.fill && (
          <label className="edp-color">
            <input
              type="color"
              aria-label={t("editorPro.fill")}
              value={o.fill.slice(0, 7)}
              onChange={(e) => put({ fill: e.target.value }, `sf:${l.id}`)}
              onBlur={seal}
            />
          </label>
        )}
        <Checkbox
          label={t("editorPro.stroke")}
          checked={!!o.stroke}
          onCheckedChange={(v) => put({ stroke: v ? BLACK : undefined })}
        />
        {o.stroke && (
          <label className="edp-color">
            <input
              type="color"
              aria-label={t("editorPro.stroke")}
              value={o.stroke.slice(0, 7)}
              onChange={(e) => put({ stroke: e.target.value }, `ss:${l.id}`)}
              onBlur={seal}
            />
          </label>
        )}
      </div>
      <SliderRow
        label={t("editorPro.strokeWidth")}
        value={o.stroke_pct ?? 0.4}
        min={0.1}
        max={10}
        step={0.1}
        format={(v) => `${v}%`}
        onChange={(v) => put({ stroke_pct: v }, `sw:${l.id}`)}
        onCommit={seal}
      />
      <SliderRow
        label={t("editorPro.radius")}
        value={o.radius_pct ?? 0}
        min={0}
        max={50}
        format={(v) => `${v}%`}
        onChange={(v) => put({ radius_pct: v }, `sr:${l.id}`)}
        onCommit={seal}
      />
    </Section>
  );
}

function AdjustmentEditor({
  c,
  layer: l,
}: {
  c: Ctx;
  layer: Extract<Layer, { kind: "adjustment" }>;
}) {
  const { t } = useTranslation();
  const store = c.store;
  const a = l.adjust;
  const put = (next: Adjustment, key: string | null = null) =>
    store.commit(
      updateLayer(store.s.doc, l.id, (x) => (x.kind === "adjustment" ? { ...x, adjust: next } : x)),
      "adjust",
      key,
    );
  const seal = () => store.seal();
  const title = t(`editorPro.adjustment.${a.type}` as TKey);
  return (
    <>
      <AdjustPresets c={c} layer={l} />
      <AdjustmentBody c={c} layer={l} put={put} seal={seal} title={title} />
    </>
  );
}

function AdjustmentBody({
  c,
  layer: l,
  put,
  seal,
  title,
}: {
  c: Ctx;
  layer: Extract<Layer, { kind: "adjustment" }>;
  put: (next: Adjustment, key?: string | null) => void;
  seal: () => void;
  title: string;
}) {
  const { t } = useTranslation();
  const a = l.adjust;
  switch (a.type) {
    case "basic": {
      const preset = activePreset(a.adjust);
      return (
        <>
          <Section label={t("editor.presetsTitle")} collapsible defaultOpen={false}>
            <div className="edp-chips">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={cx("edp-chip", preset === p.id && "is-on")}
                  aria-pressed={preset === p.id}
                  onClick={() => put({ ...a, adjust: presetAdjust(p) })}
                >
                  {t(`editor.presets.${p.id}` as TKey)}
                </button>
              ))}
            </div>
          </Section>
          {GROUPS.map((g) => (
            <Section
              key={g}
              label={t(`editor.groups.${g}`)}
              aux={
                <button
                  type="button"
                  className="ed-link t-meta"
                  disabled={ADJUST.filter((d) => d.group === g).every(
                    (d) => a.adjust[d.key] === d.default,
                  )}
                  onClick={() => {
                    const def = defaultAdjust();
                    const adjust = { ...a.adjust };
                    for (const d of ADJUST) if (d.group === g) adjust[d.key] = def[d.key];
                    put({ ...a, adjust });
                  }}
                >
                  {t("editor.reset")}
                </button>
              }
            >
              {ADJUST.filter((d) => d.group === g).map((d: AdjustDef) => (
                <SliderRow
                  key={d.key}
                  label={t(`editor.adjust.${d.key}`)}
                  value={a.adjust[d.key]}
                  min={d.min}
                  max={d.max}
                  step={d.step}
                  format={
                    d.key === "exposure"
                      ? (v) => `${v > 0 ? "+" : ""}${v.toFixed(2)}`
                      : (v) => `${v > 0 && d.min < 0 ? "+" : ""}${v}`
                  }
                  onChange={(v) =>
                    put({ ...a, adjust: { ...a.adjust, [d.key]: v } }, `basic:${l.id}:${d.key}`)
                  }
                  onCommit={seal}
                  onReset={() => put({ ...a, adjust: { ...a.adjust, [d.key]: d.default } })}
                />
              ))}
            </Section>
          ))}
        </>
      );
    }
    case "curves":
      return (
        <Section label={title}>
          <CurvesEditor
            value={a}
            onChange={(v, live) => put(v, live ? `curves:${l.id}` : null)}
            onCommit={seal}
          />
        </Section>
      );
    case "levels":
      return (
        <Section label={title}>
          {(["inBlack", "inWhite", "gamma", "outBlack", "outWhite"] as const).map((k) => (
            <SliderRow
              key={k}
              label={t(`editorPro.levels.${k}`)}
              value={a[k]}
              min={k === "gamma" ? 0.1 : 0}
              max={k === "gamma" ? 9.99 : 255}
              step={k === "gamma" ? 0.01 : 1}
              onChange={(v) => put({ ...a, [k]: v }, `levels:${l.id}:${k}`)}
              onCommit={seal}
            />
          ))}
        </Section>
      );
    case "hsl":
      return <HslEditor value={a} put={(v) => put(v, `hsl:${l.id}`)} seal={seal} title={title} />;
    case "color_balance":
      return (
        <BalanceEditor
          value={a}
          put={(v, key) => put(v, key ? `cb:${l.id}` : null)}
          seal={seal}
          title={title}
        />
      );
    case "bw":
      return (
        <Section label={title}>
          {BW_CHANNELS.map((k) => (
            <SliderRow
              key={k}
              label={t(`editorPro.bw.${k}`)}
              value={a[k]}
              min={-200}
              max={300}
              format={(v) => `${v}%`}
              onChange={(v) => put({ ...a, [k]: v }, `bw:${l.id}:${k}`)}
              onCommit={seal}
            />
          ))}
        </Section>
      );
    case "lut":
      return <LutEditor c={c} value={a} put={put} seal={seal} title={title} id={l.id} />;
    case "posterize":
      return (
        <Section label={title}>
          <SliderRow
            label={t("editorPro.posterizeLevels")}
            value={a.levels}
            min={2}
            max={64}
            onChange={(v) => put({ ...a, levels: v }, `post:${l.id}`)}
            onCommit={seal}
          />
        </Section>
      );
    case "threshold":
      return (
        <Section label={title}>
          <SliderRow
            label={t("editorPro.thresholdLevel")}
            value={a.level}
            min={1}
            max={255}
            onChange={(v) => put({ ...a, level: v }, `thr:${l.id}`)}
            onCommit={seal}
          />
        </Section>
      );
    case "invert":
      return (
        <Section label={title}>
          <p className="t-meta fg-3">{t("editorPro.invertHint")}</p>
        </Section>
      );
  }
}

const CURVE = 200;

function CurvesEditor({
  value,
  onChange,
  onCommit,
}: {
  value: Extract<Adjustment, { type: "curves" }>;
  onChange: (v: Extract<Adjustment, { type: "curves" }>, live: boolean) => void;
  onCommit: () => void;
}) {
  const { t } = useTranslation();
  const [ch, setCh] = useState<"rgb" | "r" | "g" | "b">("rgb");
  const svg = useRef<SVGSVGElement>(null);
  const pts = value[ch];
  const table = curveTable(pts);
  const path = Array.from(
    table,
    (y, x) => `${x ? "L" : "M"}${(x / 255) * CURVE},${CURVE - (y / 255) * CURVE}`,
  ).join(" ");
  const toPt = (e: { clientX: number; clientY: number }): CurvePoint => {
    const r = svg.current?.getBoundingClientRect();
    const x = ((e.clientX - (r?.left ?? 0)) / (r?.width ?? 1)) * 255;
    const y = 255 - ((e.clientY - (r?.top ?? 0)) / (r?.height ?? 1)) * 255;
    return [Math.round(Math.min(255, Math.max(0, x))), Math.round(Math.min(255, Math.max(0, y)))];
  };
  const write = (next: CurvePoint[], live: boolean) =>
    onChange({ ...value, [ch]: [...next].sort((a, b) => a[0] - b[0]) }, live);
  const startDrag = (i: number) => (e: RPointerEvent) => {
    e.stopPropagation();
    (e.target as Element).setPointerCapture?.(e.pointerId);
    let cur = [...pts];
    const move = (ev: PointerEvent) => {
      const p = toPt(ev);
      const r = svg.current?.getBoundingClientRect();
      const outside = r && (ev.clientY > r.bottom + 30 || ev.clientY < r.top - 30);
      const ends = i === 0 || i === pts.length - 1;
      if (outside && !ends && pts.length > 2) cur = pts.filter((_, j) => j !== i);
      else {
        const lo = (pts[i - 1]?.[0] ?? -1) + 1;
        const hi = (pts[i + 1]?.[0] ?? 256) - 1;
        cur = pts.map((q, j) =>
          j === i ? ([Math.min(hi, Math.max(lo, p[0])), p[1]] as CurvePoint) : q,
        );
      }
      write(cur, true);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      onCommit();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <div className="edp-curves">
      <Segmented
        aria-label={t("editorPro.channel")}
        value={ch}
        onValueChange={(v) => setCh(v as typeof ch)}
        options={(["rgb", "r", "g", "b"] as const).map((k) => ({
          value: k,
          label: t(`editorPro.channels.${k}`),
        }))}
      />
      <svg
        ref={svg}
        viewBox={`0 0 ${CURVE} ${CURVE}`}
        className={`edp-curve-box is-${ch}`}
        role="img"
        aria-label={t("editorPro.curveHint")}
        onPointerDown={(e) => {
          const p = toPt(e);
          if (pts.some((q) => q[0] === p[0]) || pts.length >= 16) return;
          write([...pts, p], false);
        }}
      >
        {[1, 2, 3].map((k) => (
          <g key={k} className="edp-curve-grid">
            <line x1={(k * CURVE) / 4} y1={0} x2={(k * CURVE) / 4} y2={CURVE} />
            <line x1={0} y1={(k * CURVE) / 4} x2={CURVE} y2={(k * CURVE) / 4} />
          </g>
        ))}
        <line className="edp-curve-diag" x1={0} y1={CURVE} x2={CURVE} y2={0} />
        <path d={path} className="edp-curve-line" />
        {pts.map(([x, y], i) => (
          <circle
            key={i}
            cx={(x / 255) * CURVE}
            cy={CURVE - (y / 255) * CURVE}
            r={5}
            className="edp-curve-pt"
            onPointerDown={startDrag(i)}
          />
        ))}
      </svg>
      <p className="t-meta fg-3">{t("editorPro.curveHint")}</p>
    </div>
  );
}

function HslEditor({
  value: a,
  put,
  seal,
  title,
}: {
  value: Extract<Adjustment, { type: "hsl" }>;
  put: (v: Adjustment) => void;
  seal: () => void;
  title: string;
}) {
  const { t } = useTranslation();
  const [range, setRange] = useState<HslRange>("reds");
  const r = a.ranges[range];
  return (
    <Section label={title}>
      <div className="edp-swatches" role="radiogroup" aria-label={t("editorPro.hslRange")}>
        {HSL_RANGES.map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={range === k}
            aria-label={t(`editorPro.hsl.${k}`)}
            title={t(`editorPro.hsl.${k}`)}
            className={cx("edp-hue", range === k && "is-on")}
            style={{ background: `hsl(${HSL_CENTRES[k]} 70% 50%)` }}
            onClick={() => setRange(k)}
          />
        ))}
      </div>
      {(["h", "s", "l"] as const).map((k) => (
        <SliderRow
          key={k}
          label={t(`editorPro.hslField.${k}`)}
          value={r[k]}
          min={-100}
          max={100}
          onChange={(v) => put({ ...a, ranges: { ...a.ranges, [range]: { ...r, [k]: v } } })}
          onCommit={seal}
        />
      ))}
    </Section>
  );
}

function BalanceEditor({
  value: a,
  put,
  seal,
  title,
}: {
  value: Extract<Adjustment, { type: "color_balance" }>;
  put: (v: Adjustment, live?: boolean) => void;
  seal: () => void;
  title: string;
}) {
  const { t } = useTranslation();
  const [tone, setTone] = useState<"shadows" | "midtones" | "highlights">("midtones");
  const v = a[tone];
  return (
    <Section label={title}>
      <Segmented
        aria-label={t("editorPro.tone")}
        value={tone}
        onValueChange={(x) => setTone(x as typeof tone)}
        options={(["shadows", "midtones", "highlights"] as const).map((k) => ({
          value: k,
          label: t(`editorPro.tones.${k}`),
        }))}
      />
      {([0, 1, 2] as const).map((i) => (
        <SliderRow
          key={i}
          label={t(`editorPro.balance.${i}` as TKey)}
          value={v[i]}
          min={-100}
          max={100}
          onChange={(x) => {
            const next = [...v] as typeof v;
            next[i] = x;
            put({ ...a, [tone]: next }, true);
          }}
          onCommit={seal}
        />
      ))}
      <Checkbox
        label={t("editorPro.preserveLuminosity")}
        checked={a.preserveLuminosity}
        onCheckedChange={(x) => put({ ...a, preserveLuminosity: x })}
      />
    </Section>
  );
}

function LutEditor({
  c,
  value: a,
  put,
  seal,
  title,
  id,
}: {
  c: Ctx;
  value: Extract<Adjustment, { type: "lut" }>;
  put: (v: Adjustment, key?: string | null) => void;
  seal: () => void;
  title: string;
  id: string;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  return (
    <Section label={title}>
      <p className="t-meta fg-2">
        {a.ref ? a.name || t("editorPro.lutLoaded") : t("editorPro.lutNone")}
      </p>
      <Button size="sm" icon={<Upload />} onClick={() => input.current?.click()}>
        {t("editorPro.lutImport")}
      </Button>
      <input
        ref={input}
        type="file"
        accept=".cube"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          try {
            const { file, title: lutTitle } = await c.pixels.addLut(await f.text());
            put({ ...a, ref: { file }, name: lutTitle || f.name.replace(/\.cube$/i, "") });
          } catch (err) {
            toast({ tone: "err", title: t("editorPro.lutFailed"), description: String(err) });
          }
        }}
      />
      {a.ref && (
        <SliderRow
          label={t("editorPro.intensity")}
          value={a.intensity}
          min={0}
          max={100}
          format={(v) => `${v}%`}
          onChange={(v) => put({ ...a, intensity: v }, `lut:${id}`)}
          onCommit={seal}
        />
      )}
    </Section>
  );
}
