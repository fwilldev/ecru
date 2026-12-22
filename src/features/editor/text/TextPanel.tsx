/** The text tool's options bar and the text section of the Properties panel. */
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  CaseSensitive,
  CaseUpper,
  Check,
  ChevronDown,
  Italic,
  Search,
  Strikethrough,
  Underline,
} from "lucide-react";
import { Command } from "cmdk";
import {
  Button,
  Checkbox,
  IconButton,
  Popover,
  Section,
  Segmented,
  Select,
  Slider,
  Textarea,
  cx,
} from "../../../components";
import type { TKey } from "../../../i18n";
import type { Ctx } from "../actions";
import * as act from "../actions";
import { useAiPrefs } from "../ai/prefs";
import { BLACK, WHITE } from "../colors";
import { defaultEffect, type Effect, type TextLayer } from "../document";
import { fontInfo, fontStack, loadFont, useFonts, weightsOf } from "../fonts";
import type { CharLook, TextAlign, TextOp } from "../localEdit";
import { EffectFields } from "../panels/Effects";
import { SliderRow } from "../panels/Properties";
import { useEd } from "../store";
import { convertText, editText, whenReady } from "./layer";
import {
  newTextOp,
  patchChars,
  patchLayer,
  patchText,
  resetText,
  textRange,
  textTarget,
  toggleChars,
} from "./session";
import { pieces, retype, type CharKey, type CharStyle } from "./style";

/** Gives the keys back to the text being typed after a control was used. */
const backToText = () =>
  window.setTimeout(() =>
    document.querySelector<HTMLElement>("[data-canvas-text]")?.focus({ preventScroll: true }),
  );

/** What the controls show: the selected characters, the active text, or the next new one. */
function useText(c: Ctx) {
  useEd(c.store, (s) => s.doc);
  useEd(c.store, (s) => s.active);
  useEd(c.store, (s) => s.textEdit);
  useEd(c.store, (s) => s.textSize);
  useEd(c.store, (s) => s.fg);
  useEd(c.store, (s) => s.view);
  useAiPrefs();
  const l = textTarget(c);
  const o = l?.text ?? newTextOp(c);
  const h = l?.frame.h ?? c.store.s.doc.height;
  const [a, b] = l ? textRange(c) : [0, 0];
  const on = pieces(o).filter((p) => b <= a || (p.start < b && p.end > a));
  const style = (on[0] ?? pieces(o)[0])?.style as CharStyle;
  const mixed = (k: CharKey) => on.some((p) => p.style[k] !== style[k]);
  const px = (pct: number) => Math.round(((pct * h) / 100) * 10) / 10;
  return { l, o, h, style, mixed, px, seal: () => !c.store.s.textEdit && c.store.seal() };
}

export function FontPicker({
  value,
  mixed,
  onPick,
}: {
  value: string;
  mixed?: boolean;
  onPick: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const fonts = useFonts();
  useEffect(() => {
    if (open) for (const f of fonts) void loadFont(f.id);
  }, [open, fonts]);
  const label = mixed ? t("editorText.mixed") : (fontInfo(value)?.label ?? value);
  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) backToText();
      }}
      className="cmd-popover edp-fonts"
      trigger={
        <button
          type="button"
          className="select-trigger select-trigger-compact edp-font"
          aria-label={t("editorPro.font")}
        >
          <span style={mixed ? undefined : { fontFamily: fontStack(value) }}>{label}</span>
          <ChevronDown aria-hidden />
        </button>
      }
    >
      <Command loop defaultValue={fontInfo(value)?.label}>
        <div className="cmd-input">
          <Search aria-hidden />
          <Command.Input
            placeholder={t("editorText.searchFonts")}
            aria-label={t("editorText.searchFonts")}
          />
        </div>
        <Command.List className="cmd-list">
          <Command.Empty className="cmd-empty">{t("editorText.noFonts")}</Command.Empty>
          {fonts.map((f) => (
            <Command.Item
              key={f.id}
              value={f.label}
              keywords={[f.id]}
              disabled={f.missing}
              className="menu-item"
              onSelect={() => {
                onPick(f.id);
                setOpen(false);
                backToText();
              }}
            >
              <span className="menu-check">
                {f.id === value && !mixed && <Check aria-hidden />}
              </span>
              <span className="menu-text edp-font-name" style={{ fontFamily: fontStack(f.id) }}>
                {f.label}
              </span>
            </Command.Item>
          ))}
        </Command.List>
      </Command>
    </Popover>
  );
}

/** Number field in px that takes effect while typing valid numbers, plus a slider. */
function PxField({
  label,
  value,
  mixed,
  min,
  max,
  onChange,
  onCommit,
}: {
  label: string;
  value: number;
  mixed?: boolean;
  min: number;
  max: number;
  onChange: (v: number) => void;
  onCommit: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="edp-px">
      <Slider
        aria-label={label}
        value={Math.min(max, Math.max(min, value))}
        min={min}
        max={max}
        step={1}
        format={() => ""}
        onValueChange={onChange}
        onValueCommit={onCommit}
      />
      <label className="edp-num edp-px-num">
        <input
          type="number"
          aria-label={t("editorText.inPx", { label })}
          min={min}
          value={draft ?? (mixed ? "" : value)}
          placeholder={mixed ? "–" : undefined}
          onFocus={(e) => e.target.select()}
          onChange={(e) => {
            setDraft(e.target.value);
            const v = Number(e.target.value);
            if (e.target.value && Number.isFinite(v) && v >= min) onChange(v);
          }}
          onBlur={() => {
            setDraft(null);
            onCommit();
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.currentTarget.blur();
            backToText();
          }}
        />
        <span className="t-meta fg-3">{t("editorText.px")}</span>
      </label>
    </div>
  );
}

function ColorField({
  label,
  value,
  onChange,
  onCommit,
}: {
  label: string;
  value: string | undefined;
  onChange: (v: string) => void;
  onCommit: () => void;
}) {
  return (
    <label className="edp-color" title={label}>
      <input
        type="color"
        aria-label={label}
        value={value && /^#[0-9a-f]{6}/i.test(value) ? value.slice(0, 7) : WHITE}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onCommit}
      />
    </label>
  );
}

const ALIGN_ICON: Record<TextAlign, ReactNode> = {
  left: <AlignLeft />,
  center: <AlignCenter />,
  right: <AlignRight />,
  justify: <AlignJustify />,
};

function Aligns({ c, t: o, justify }: { c: Ctx; t: TextOp; justify: boolean }) {
  const { t } = useTranslation();
  const now = o.align ?? "center";
  return (
    <div className="edp-toggles" role="group" aria-label={t("editorPro.align")}>
      {(["left", "center", "right", "justify"] as const)
        .filter((a) => a !== "justify" || justify)
        .map((a) => (
          <IconButton
            key={a}
            size="sm"
            icon={ALIGN_ICON[a]}
            label={t(`editorText.align.${a}`)}
            active={now === a}
            onClick={() => patchText(c, { align: a })}
          />
        ))}
    </div>
  );
}

function StyleButtons({ c, all }: { c: Ctx; all?: boolean }) {
  const { t } = useTranslation();
  const { style: s } = useText(c);
  const flag = (k: "uppercase" | "small_caps") =>
    patchChars(c, {
      [k]: !s[k],
      ...(s[k] ? {} : { [k === "uppercase" ? "small_caps" : "uppercase"]: false }),
    });
  return (
    <div className="edp-toggles" role="group" aria-label={t("editorText.styles")}>
      <IconButton
        size="sm"
        icon={<Bold />}
        label={t("editorPro.bold")}
        active={s.weight >= 600}
        onClick={() => toggleChars(c, "bold")}
      />
      <IconButton
        size="sm"
        icon={<Italic />}
        label={t("editorPro.italic")}
        active={s.italic}
        onClick={() => toggleChars(c, "italic")}
      />
      <IconButton
        size="sm"
        icon={<Underline />}
        label={t("editorText.underline")}
        active={s.underline}
        onClick={() => toggleChars(c, "underline")}
      />
      {all && (
        <>
          <IconButton
            size="sm"
            icon={<Strikethrough />}
            label={t("editorText.strike")}
            active={s.strike}
            onClick={() => toggleChars(c, "strike")}
          />
          <IconButton
            size="sm"
            icon={<CaseUpper />}
            label={t("editorText.allCaps")}
            active={s.uppercase}
            onClick={() => flag("uppercase")}
          />
          <IconButton
            size="sm"
            icon={<CaseSensitive />}
            label={t("editorText.smallCaps")}
            active={s.small_caps}
            onClick={() => flag("small_caps")}
          />
        </>
      )}
    </div>
  );
}

function Weight({ c }: { c: Ctx }) {
  const { t } = useTranslation();
  const { style: s, mixed } = useText(c);
  const has = weightsOf(s.font);
  const list = has.includes(s.weight) ? has : [...has, s.weight].sort((a, b) => a - b);
  return (
    <Select
      compact
      aria-label={t("editorText.weight")}
      value={mixed("weight") ? "" : String(s.weight)}
      placeholder={t("editorText.mixed")}
      onValueChange={(v) => {
        if (v) patchChars(c, { weight: Number(v) });
        backToText();
      }}
      options={list.map((w) => ({
        value: String(w),
        label: w % 100 ? String(w) : t(`editorText.weights.${w}` as TKey),
      }))}
    />
  );
}

/** Clicks on the controls must not take the keys from the text that is being typed. */
const keepFocus = (e: { target: EventTarget; preventDefault: () => void }) => {
  const field = (e.target as HTMLElement).closest("input, textarea, label");
  if (!field && document.querySelector("[data-canvas-text]")) e.preventDefault();
};

/** Black or white, whichever a new outline or background needs to set the letters off. */
const against = (color: string) => {
  const n = parseInt(/^#([0-9a-f]{6})/i.exec(color)?.[1] ?? "ffffff", 16);
  const light = 0.3 * (n >> 16) + 0.59 * ((n >> 8) & 255) + 0.11 * (n & 255);
  return light < 110 ? WHITE : BLACK;
};

const topOf = (docH: number) => Math.max(200, Math.round(docH * 0.4));

/** Options bar of the text tool: the style of the active text, or of the next one. */
export function TextOptions({ c }: { c: Ctx }) {
  const { t } = useTranslation();
  const { o, h, style, mixed, px, seal, l } = useText(c);
  return (
    <div className="edp-text-opts" onMouseDown={keepFocus}>
      <FontPicker
        value={style.font}
        mixed={mixed("font")}
        onPick={(font) => patchChars(c, { font })}
      />
      <Weight c={c} />
      <StyleButtons c={c} />
      <PxField
        label={t("editorPro.textSize")}
        value={px(style.size_pct)}
        mixed={mixed("size_pct")}
        min={1}
        max={topOf(h)}
        onChange={(v) => patchChars(c, { size_pct: (v / h) * 100 }, "size")}
        onCommit={seal}
      />
      <ColorField
        label={t("editorPro.textColor")}
        value={style.color}
        onChange={(color) => patchChars(c, { color }, "color")}
        onCommit={seal}
      />
      <Aligns c={c} t={o} justify={l?.text.box_w_pct !== undefined} />
      <Button size="sm" variant="ghost" onClick={() => resetText(c)}>
        {t("editorText.reset")}
      </Button>
      {!l && <span className="t-meta fg-3">{t("editorPro.textHint")}</span>}
    </div>
  );
}

/** Text section of the Properties panel. */
export function TextProps({ c, layer }: { c: Ctx; layer: TextLayer }) {
  const { t } = useTranslation();
  const { o, h, style, mixed, px, seal } = useText(c);
  const size = (style.size_pct * h) / 100;
  const chars = (p: CharLook, key: string) => patchChars(c, p, key);
  const fx = layer.effects ?? [];
  const shadowAt = fx.findIndex((e) => e.type === "drop_shadow");
  const shadow = fx[shadowAt];
  const setShadow = (e: Effect | null, key: string | null = null) =>
    patchLayer(
      c,
      (x) => {
        const cur = x.effects ?? [];
        const at = cur.findIndex((f) => f.type === "drop_shadow");
        const effects = e
          ? at < 0
            ? [...cur, e]
            : cur.map((f, i) => (i === at ? e : f))
          : cur.filter((_, i) => i !== at);
        const out: TextLayer = { ...x, effects };
        if (!effects.length) delete out.effects;
        // Text from a template or the chat may carry the old fixed shadow: one shadow only.
        if (!x.text.shadow) return out;
        const text = { ...x.text };
        delete text.shadow;
        return { ...out, text };
      },
      key,
    );
  const boxed = o.box_w_pct !== undefined;
  return (
    <div onMouseDown={keepFocus}>
      <Section label={t("editorPro.kind.text")}>
        <Textarea
          aria-label={t("editorPro.textContent")}
          value={o.text}
          rows={3}
          onChange={(e) => {
            const { value, selectionEnd } = e.target;
            patchLayer(c, (l) => editText(l, (x) => retype(x, value, selectionEnd)), "typed");
          }}
          onBlur={seal}
        />
        <div className="ed-actions">
          <Button size="sm" variant="ghost" onClick={() => run(c, act.rasterizeActive)}>
            {t("editorText.toPixels")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => run(c, () => act.selectionFrom(c, "alpha"))}
          >
            {t("editorText.toSelection")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => run(c, act.duplicatePicked)}>
            {t("editorText.duplicate")}
          </Button>
        </div>
      </Section>
      <Section label={t("editorText.character")} collapsible>
        <div className="edp-row">
          <FontPicker
            value={style.font}
            mixed={mixed("font")}
            onPick={(font) => patchChars(c, { font })}
          />
          <Weight c={c} />
        </div>
        <div className="edp-row edp-wrap">
          <StyleButtons c={c} all />
          <ColorField
            label={t("editorText.fill")}
            value={style.color}
            onChange={(color) => chars({ color }, "color")}
            onCommit={seal}
          />
        </div>
        <span className="t-meta fg-2">{t("editorPro.textSize")}</span>
        <PxField
          label={t("editorPro.textSize")}
          value={px(style.size_pct)}
          mixed={mixed("size_pct")}
          min={1}
          max={topOf(h)}
          onChange={(v) => chars({ size_pct: (v / h) * 100 }, "size")}
          onCommit={seal}
        />
        <SliderRow
          label={t("editorText.tracking")}
          value={Math.round(style.letter_spacing * 1000)}
          min={-200}
          max={1000}
          step={5}
          onChange={(v) => chars({ letter_spacing: v / 1000 }, "track")}
          onCommit={seal}
          onReset={() => chars({ letter_spacing: 0 }, "track")}
        />
        <div className="edp-row edp-wrap">
          <Checkbox
            label={t("editorText.autoLeading")}
            checked={o.line_height === undefined}
            onCheckedChange={(v) => patchText(c, { line_height: v ? undefined : 1.2 })}
          />
        </div>
        {o.line_height !== undefined && (
          <SliderRow
            label={t("editorPro.lineHeight")}
            value={Math.round(o.line_height * 100)}
            min={50}
            max={300}
            format={(v) => `${v}% · ${Math.round((v / 100) * size)} px`}
            onChange={(v) => patchText(c, { line_height: v / 100 }, "leading")}
            onCommit={seal}
          />
        )}
        <SliderRow
          label={t("editorText.baselineShift")}
          value={Math.round(style.baseline_shift * size)}
          min={-Math.ceil(size)}
          max={Math.ceil(size)}
          format={(v) => `${v} px`}
          onChange={(v) => chars({ baseline_shift: v / size }, "shift")}
          onCommit={seal}
          onReset={() => chars({ baseline_shift: 0 }, "shift")}
        />
        <SliderRow
          label={t("editorText.hScale")}
          value={Math.round(style.h_scale)}
          min={25}
          max={300}
          format={(v) => `${v}%`}
          onChange={(v) => chars({ h_scale: v }, "hscale")}
          onCommit={seal}
          onReset={() => chars({ h_scale: 100 }, "hscale")}
        />
      </Section>
      <Section label={t("editorText.paragraph")} collapsible>
        <div className="edp-row edp-wrap">
          <Aligns c={c} t={o} justify={boxed} />
        </div>
        <Segmented
          aria-label={t("editorText.kind")}
          value={boxed ? "box" : "point"}
          onValueChange={(v) => {
            if ((v === "box") === boxed) return;
            // Text from a template counts as a box only once it has a width of its own.
            patchLayer(c, convertText);
          }}
          options={[
            { value: "point", label: t("editorText.point") },
            { value: "box", label: t("editorText.box") },
          ]}
        />
        {boxed && o.box_h_pct !== undefined && (
          <>
            <Segmented
              aria-label={t("editorText.valign")}
              value={o.valign ?? "top"}
              onValueChange={(v) => patchText(c, { valign: v as TextOp["valign"] })}
              options={(["top", "middle", "bottom"] as const).map((v) => ({
                value: v,
                label: t(`editorText.valigns.${v}`),
              }))}
            />
            <div className="ed-actions">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => patchText(c, { box_h_pct: undefined, valign: undefined })}
              >
                {t("editorText.fitBox")}
              </Button>
            </div>
          </>
        )}
        <SliderRow
          label={t("editorText.paragraphSpacing")}
          value={Math.round((o.paragraph_spacing ?? 0) * size)}
          min={0}
          max={Math.ceil(size * 3)}
          format={(v) => `${v} px`}
          onChange={(v) => patchText(c, { paragraph_spacing: v / size }, "gap")}
          onCommit={seal}
        />
      </Section>
      <Section label={t("editorText.appearance")} collapsible>
        <div className="edp-row">
          <Checkbox
            label={t("editorPro.outline")}
            checked={!!o.outline}
            onCheckedChange={(v) =>
              patchText(
                c,
                v
                  ? { outline: against(style.color), outline_width: 0.04 }
                  : { outline: undefined, outline_width: undefined },
              )
            }
          />
          {o.outline && (
            <ColorField
              label={t("editorText.outlineColor")}
              value={o.outline}
              onChange={(outline) => patchText(c, { outline }, "outline")}
              onCommit={seal}
            />
          )}
        </div>
        {o.outline && (
          <SliderRow
            label={t("editorText.outlineWidth")}
            value={Math.round((o.outline_width ?? 0.04) * size * 2) / 2}
            min={0.5}
            max={Math.max(4, Math.ceil(size / 3))}
            step={0.5}
            format={(v) => `${v} px`}
            onChange={(v) => patchText(c, { outline_width: v / size }, "outlineWidth")}
            onCommit={seal}
          />
        )}
        <div className="edp-row">
          <Checkbox
            label={t("editorPro.textBackground")}
            checked={!!o.background}
            onCheckedChange={(v) =>
              patchText(
                c,
                v
                  ? {
                      background: against(style.color),
                      padding_pct: style.size_pct * 0.25,
                      radius_pct: style.size_pct * 0.12,
                    }
                  : { background: undefined, padding_pct: undefined, radius_pct: undefined },
              )
            }
          />
          {o.background && (
            <ColorField
              label={t("editorText.backgroundColor")}
              value={o.background}
              onChange={(background) => patchText(c, { background }, "background")}
              onCommit={seal}
            />
          )}
        </div>
        {o.background && (
          <>
            <SliderRow
              label={t("editorText.padding")}
              value={Math.round(px(o.padding_pct ?? 1.2))}
              min={0}
              max={Math.ceil(size * 2)}
              format={(v) => `${v} px`}
              onChange={(v) => patchText(c, { padding_pct: (v / h) * 100 }, "padding")}
              onCommit={seal}
            />
            <SliderRow
              label={t("editorText.radius")}
              value={Math.round(px(o.radius_pct ?? 0.8))}
              min={0}
              max={Math.ceil(size * 2)}
              format={(v) => `${v} px`}
              onChange={(v) => patchText(c, { radius_pct: (v / h) * 100 }, "radius")}
              onCommit={seal}
            />
          </>
        )}
        <div className={cx("edp-filter edp-text-shadow", shadow && !shadow.enabled && "is-off")}>
          <div className="edp-row">
            <Checkbox
              label={t("editorPro.shadow")}
              checked={shadow ? shadow.enabled : !!o.shadow}
              onCheckedChange={(v) => {
                if (!v) setShadow(shadow ? { ...shadow, enabled: false } : null);
                else
                  setShadow(
                    shadow
                      ? { ...shadow, enabled: true }
                      : {
                          ...defaultEffect("drop_shadow"),
                          size: Math.max(2, Math.round(size * 0.12)),
                          distance: Math.max(1, Math.round(size * 0.08)),
                        },
                  );
              }}
            />
            {shadow?.enabled && (
              <ColorField
                label={t("editorText.shadowColor")}
                value={shadow.color}
                onChange={(color) => setShadow({ ...shadow, color }, "shadow:color")}
                onCommit={seal}
              />
            )}
          </div>
          {shadow?.enabled && (
            <EffectFields effect={shadow} put={(e, k) => setShadow(e, `shadow:${k}`)} seal={seal} />
          )}
        </div>
      </Section>
    </div>
  );
}

/** Commands on the finished text: a running session ends first, and fonts must be there. */
function run(c: Ctx, fn: (c: Ctx) => void) {
  c.store.text?.end();
  const l = textTarget(c);
  if (l)
    whenReady(l.text, () => {
      // Texts end in the pixel store asynchronously; the command reads them from there.
      void c.pixels.sync(c.store.s.doc).then(() => fn(c));
    });
}
