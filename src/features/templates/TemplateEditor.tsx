import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ImagePlus,
  Plus,
  Save,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  Badge,
  Button,
  Checkbox,
  IconButton,
  Input,
  PanelHeader,
  ScrollArea,
  Select,
  Textarea,
  cx,
  toast,
} from "../../components";
import { assetImport } from "../../core";
import { useBlurred } from "../../data/store";
import type { PlanStepArgs } from "../chat/api";
import { ensureFonts, fontStack, useFonts } from "../editor/fonts";
import { ANCHORS, type LocalOp, type TextLook } from "../editor/localEdit";
import { ADJUST_DEF, ADJUST_KEYS, type AdjustKey } from "../editor/recipe";
import { Reveal } from "../library/Reveal";
import { AssetPicker, thumbOf } from "../references/common";
import {
  FORMATS,
  STANDARD_STYLES,
  templateSave,
  type Slot,
  type SlotType,
  type Template,
} from "./api";
import { hexOf, move, previewKind, sampleVars, usePreview } from "./preview";
import { reloadTemplates, useTemplateStore } from "./store";

/* Shared fields (also used by the Use form and the brand kit editor) */

export function Labeled({
  label,
  wide,
  children,
}: {
  label: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <label className={cx("tpl-field", wide && "is-wide")}>
      <span className="t-label fg-3">{label}</span>
      {children}
    </label>
  );
}

export function NumField({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
}: {
  label: string;
  value: number | undefined;
  min: number;
  max: number;
  step?: number;
  onChange: (n: number | undefined) => void;
}) {
  return (
    <Labeled label={label}>
      <Input
        mono
        type="number"
        min={min}
        max={max}
        step={step}
        aria-label={label}
        value={value ?? ""}
        onChange={(e) => {
          if (e.target.value === "") return onChange(undefined);
          const n = Number(e.target.value);
          if (Number.isFinite(n)) onChange(Math.min(max, Math.max(min, n)));
        }}
      />
    </Labeled>
  );
}

/** A colour: swatch picker plus the text (any CSS colour, alpha or a `{{brand.color.…}}`). */
export function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | undefined;
  onChange: (c: string | undefined) => void;
}) {
  return (
    <Labeled label={label}>
      <span className="tpl-color">
        <input
          type="color"
          aria-label={label}
          value={hexOf(value) ?? hexOf("black")}
          onChange={(e) => onChange(e.target.value)}
        />
        <Input
          mono
          aria-label={label}
          value={value ?? ""}
          onChange={(e) => onChange(e.target.value || undefined)}
        />
      </span>
    </Labeled>
  );
}

export function FontSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string | undefined;
  onChange: (id: string) => void;
}) {
  const fonts = useFonts();
  return (
    <Labeled label={label}>
      <Select
        compact
        aria-label={label}
        value={value}
        options={fonts.map((f) => ({
          value: f.id,
          label: <span style={{ fontFamily: fontStack(f.id) }}>{f.label}</span>,
        }))}
        onValueChange={onChange}
      />
    </Labeled>
  );
}

/** A library thumbnail that follows "Blur all", with the reveal eye. */
export function BlurThumb({ id, onRemove }: { id: string; onRemove?: () => void }) {
  const { t } = useTranslation();
  const blurred = useBlurred(id);
  const src = thumbOf(id);
  return (
    <figure className={cx("tpl-thumb", blurred && "is-blurred")}>
      {src ? <img src={src} alt="" loading="lazy" /> : <span className="t-mono t-meta">{id}</span>}
      <Reveal id={id} />
      {onRemove && (
        <IconButton size="sm" label={t("templates.remove")} icon={<X />} onClick={onRemove} />
      )}
    </figure>
  );
}

/** Asset ids from the library or imported files; `multiple` adds, else replaces. */
export function AssetField({
  label,
  kind,
  ids,
  multiple,
  onChange,
}: {
  label: string;
  kind: "image" | "video";
  ids: string[];
  multiple?: boolean;
  onChange: (ids: string[]) => void;
}) {
  const { t } = useTranslation();
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const add = (more: string[]) =>
    onChange(multiple ? [...new Set([...ids, ...more])] : more.slice(0, 1));
  return (
    <div className="tpl-asset-field">
      <span className="t-label fg-3">{label}</span>
      <div className="tpl-thumbs">
        {ids.map((id) => (
          <BlurThumb key={id} id={id} onRemove={() => onChange(ids.filter((x) => x !== id))} />
        ))}
      </div>
      <div className="tpl-row">
        <Button size="sm" icon={<ImagePlus />} onClick={() => setPicking(true)}>
          {t("templates.fromLibrary")}
        </Button>
        <Button size="sm" icon={<Upload />} loading={busy} onClick={() => file.current?.click()}>
          {t("templates.importFile")}
        </Button>
        <input
          ref={file}
          type="file"
          hidden
          multiple={multiple}
          accept={kind === "video" ? "video/*" : "image/*"}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (!files.length) return;
            setBusy(true);
            Promise.all(files.map((f) => assetImport(f)))
              .then((items) => add(items.map((i) => i.id)))
              .catch((err: unknown) =>
                toast({
                  tone: "err",
                  title: t("templates.importFailed"),
                  description: String(err),
                }),
              )
              .finally(() => setBusy(false));
          }}
        />
      </div>
      <AssetPicker
        kind={kind}
        open={picking}
        onOpenChange={setPicking}
        onPick={(picked) => {
          setPicking(false);
          add(picked);
        }}
      />
    </div>
  );
}

/** The fields of a text look (text ops and brand text styles). */
export function TextLookFields({
  look,
  onChange,
}: {
  look: TextLook;
  onChange: (patch: Partial<TextLook>) => void;
}) {
  const { t } = useTranslation();
  const weight =
    typeof look.weight === "number" ? look.weight : look.weight === "bold" ? 700 : undefined;
  return (
    <>
      <FontSelect
        label={t("templates.font")}
        value={look.font}
        onChange={(font) => onChange({ font })}
      />
      <NumField
        label={t("templates.weight")}
        value={weight}
        min={100}
        max={900}
        step={100}
        onChange={(w) => onChange({ weight: w })}
      />
      <NumField
        label={t("templates.size")}
        value={look.size_pct}
        min={0.5}
        max={50}
        step={0.5}
        onChange={(size_pct) => onChange({ size_pct })}
      />
      <ColorField
        label={t("templates.color")}
        value={look.color}
        onChange={(color) => onChange({ color })}
      />
      <NumField
        label={t("templates.spacing")}
        value={look.letter_spacing}
        min={-0.2}
        max={1}
        step={0.01}
        onChange={(letter_spacing) => onChange({ letter_spacing })}
      />
      <NumField
        label={t("templates.lineHeight")}
        value={look.line_height}
        min={0.6}
        max={3}
        step={0.05}
        onChange={(line_height) => onChange({ line_height })}
      />
      <Checkbox
        checked={!!look.uppercase}
        label={t("templates.uppercase")}
        onCheckedChange={(uppercase) => onChange({ uppercase })}
      />
      <Checkbox
        checked={!!look.shadow}
        label={t("templates.shadow")}
        onCheckedChange={(shadow) => onChange({ shadow })}
      />
    </>
  );
}

const anchorOptions = (t: TFunction) =>
  ANCHORS.map((a) => ({ value: a, label: t(`chat.local.anchor.${a}`) }));

const LOGOS = ["{{brand.logo}}", "{{brand.logo.dark}}", "{{brand.logo.light}}"];
const LOGO_LABELS = ["brand", "dark", "light"] as const;
const OP_KINDS = ["canvas", "shape", "text", "overlay_image", "adjust"] as const;

/** A new layer of a kind with sensible defaults. */
export function newOp(kind: (typeof OP_KINDS)[number], t: Template): LocalOp {
  switch (kind) {
    case "canvas":
      return { op: "canvas", width: t.width, height: t.height, fit: "cover" };
    case "shape":
      return { op: "shape", anchor: "bottom", w_pct: 100, h_pct: 30, fill: "black", opacity: 0.5 };
    case "text":
      return { op: "text", text: "{{slot:headline}}", anchor: "bottom" };
    case "overlay_image":
      return {
        op: "overlay_image",
        asset: "{{brand.logo}}",
        anchor: "bottom-right",
        width_pct: 14,
      };
    case "adjust":
      return { op: "adjust", contrast: 10 };
  }
}

type Patch = Record<string, unknown>;

/** The fields of one layer. */
function OpFields({ op, onChange }: { op: LocalOp; onChange: (o: LocalOp) => void }) {
  const { t } = useTranslation();
  const o = op as unknown as Patch;
  const set = (patch: Patch) => {
    const next = Object.entries({ ...o, ...patch }).filter(([, v]) => v !== undefined);
    onChange(Object.fromEntries(next) as unknown as LocalOp);
  };
  const num = (label: string, k: string, min: number, max: number, step = 1) => (
    <NumField
      label={label}
      value={o[k] as number | undefined}
      min={min}
      max={max}
      step={step}
      onChange={(n) => set({ [k]: n })}
    />
  );
  const anchor = (
    <Labeled label={t("templates.anchor")}>
      <Select
        compact
        aria-label={t("templates.anchor")}
        value={o.anchor as string | undefined}
        options={anchorOptions(t)}
        onValueChange={(a) => set({ anchor: a, x_pct: undefined, y_pct: undefined })}
      />
    </Labeled>
  );
  const color = (label: string, k: string) => (
    <ColorField
      label={label}
      value={o[k] as string | undefined}
      onChange={(c) => set({ [k]: c })}
    />
  );
  const common = (
    <Labeled label={t("templates.layerId")}>
      <Input
        mono
        aria-label={t("templates.layerId")}
        value={(o.id as string) ?? ""}
        onChange={(e) => set({ id: e.target.value || undefined })}
      />
    </Labeled>
  );
  switch (op.op) {
    case "canvas":
      return (
        <>
          {common}
          {num(t("templates.width"), "width", 16, 8192)}
          {num(t("templates.height"), "height", 16, 8192)}
          <Labeled label={t("templates.fit")}>
            <Select
              compact
              aria-label={t("templates.fit")}
              value={op.fit ?? "cover"}
              options={(["cover", "contain"] as const).map((v) => ({
                value: v,
                label: t(`templates.fits.${v}`),
              }))}
              onValueChange={(fit) => set({ fit })}
            />
          </Labeled>
          {anchor}
          <Labeled label={t("templates.background")}>
            <Select
              compact
              aria-label={t("templates.background")}
              value={!op.background || op.background === "blur" ? "blur" : "color"}
              options={[
                { value: "blur", label: t("templates.blur") },
                { value: "color", label: t("templates.solid") },
              ]}
              onValueChange={(v) => set({ background: v === "blur" ? "blur" : "black" })}
            />
          </Labeled>
          {op.background && op.background !== "blur" && color(t("templates.color"), "background")}
        </>
      );
    case "shape":
      return (
        <>
          {common}
          {anchor}
          {num(t("templates.widthPct"), "w_pct", 0.1, 100, 0.5)}
          {num(t("templates.heightPct"), "h_pct", 0.1, 100, 0.5)}
          {num(t("templates.margin"), "margin_pct", 0, 40, 0.5)}
          <Checkbox
            checked={!!op.gradient}
            label={t("templates.gradient")}
            onCheckedChange={(on) =>
              set(
                on
                  ? {
                      gradient: {
                        from: "transparent",
                        to: op.fill ?? "black",
                        direction: "bottom",
                      },
                      fill: undefined,
                    }
                  : { gradient: undefined, fill: "black" },
              )
            }
          />
          {op.gradient ? (
            <>
              <ColorField
                label={t("templates.from")}
                value={op.gradient.from}
                onChange={(from) =>
                  op.gradient && set({ gradient: { ...op.gradient, from: from ?? "transparent" } })
                }
              />
              <ColorField
                label={t("templates.to")}
                value={op.gradient.to}
                onChange={(to) =>
                  op.gradient && set({ gradient: { ...op.gradient, to: to ?? "black" } })
                }
              />
              <Labeled label={t("templates.direction")}>
                <Select
                  compact
                  aria-label={t("templates.direction")}
                  value={op.gradient.direction ?? "bottom"}
                  options={(["top", "bottom", "left", "right"] as const).map((v) => ({
                    value: v,
                    label: t(`templates.directions.${v}`),
                  }))}
                  onValueChange={(direction) =>
                    op.gradient && set({ gradient: { ...op.gradient, direction } })
                  }
                />
              </Labeled>
            </>
          ) : (
            color(t("templates.fill"), "fill")
          )}
          {num(t("templates.radius"), "radius_pct", 0, 50)}
          {num(t("templates.opacity"), "opacity", 0, 1, 0.05)}
        </>
      );
    case "overlay_image":
      return (
        <>
          {common}
          <Labeled label={t("templates.logo")}>
            <Select
              compact
              aria-label={t("templates.logo")}
              value={LOGOS.includes(op.asset) ? op.asset : "custom"}
              options={[
                ...LOGOS.map((v, i) => ({
                  value: v,
                  label: t(`templates.logos.${LOGO_LABELS[i] ?? "brand"}`),
                })),
                { value: "custom", label: t("templates.logos.custom") },
              ]}
              onValueChange={(v) => set({ asset: v === "custom" ? "" : v })}
            />
          </Labeled>
          {!LOGOS.includes(op.asset) && (
            <Labeled label={t("templates.assetId")}>
              <Input
                mono
                aria-label={t("templates.assetId")}
                value={op.asset}
                onChange={(e) => set({ asset: e.target.value })}
              />
            </Labeled>
          )}
          {anchor}
          {num(t("templates.widthPct"), "width_pct", 1, 100)}
          {num(t("templates.margin"), "margin_pct", 0, 40, 0.5)}
          {num(t("templates.opacity"), "opacity", 0, 1, 0.05)}
        </>
      );
    case "text":
      return (
        <>
          {common}
          <Labeled wide label={t("templates.text")}>
            <Input
              aria-label={t("templates.text")}
              value={op.text}
              onChange={(e) => set({ text: e.target.value })}
            />
          </Labeled>
          <Labeled label={t("templates.style")}>
            <Select
              compact
              aria-label={t("templates.style")}
              value={(o.style as string | undefined) ?? "none"}
              options={[
                { value: "none", label: t("templates.noStyle") },
                ...STANDARD_STYLES.map((s) => ({ value: s, label: t(`templates.styles.${s}`) })),
              ]}
              onValueChange={(v) => set({ style: v === "none" ? undefined : v })}
            />
          </Labeled>
          {anchor}
          <Labeled label={t("templates.align")}>
            <Select
              compact
              aria-label={t("templates.align")}
              value={op.align}
              options={(["left", "center", "right"] as const).map((v) => ({
                value: v,
                label: t(`templates.aligns.${v}`),
              }))}
              onValueChange={(align) => set({ align })}
            />
          </Labeled>
          <TextLookFields look={op} onChange={(p) => set(p as Patch)} />
          <Checkbox
            checked={!!op.fit}
            label={t("templates.fitText")}
            onCheckedChange={(fit) => set({ fit })}
          />
          {num(t("templates.maxWidth"), "max_width_pct", 10, 100)}
          {num(t("templates.maxHeight"), "max_height_pct", 2, 100)}
          {num(t("templates.margin"), "margin_pct", 0, 40, 0.5)}
        </>
      );
    case "adjust":
      return (
        <>
          {common}
          {ADJUST_KEYS.filter((k) => typeof o[k] === "number").map((k: AdjustKey) => (
            <span key={k}>
              {num(
                t(`editor.adjust.${k}`),
                k,
                ADJUST_DEF[k].min,
                ADJUST_DEF[k].max,
                ADJUST_DEF[k].step,
              )}
            </span>
          ))}
          <Labeled label={t("templates.addAdjust")}>
            <Select
              compact
              aria-label={t("templates.addAdjust")}
              options={ADJUST_KEYS.filter((k) => typeof o[k] !== "number").map((k) => ({
                value: k,
                label: t(`editor.adjust.${k}`),
              }))}
              onValueChange={(k) => set({ [k]: ADJUST_DEF[k as AdjustKey].default })}
            />
          </Labeled>
        </>
      );
    default:
      return common;
  }
}

/** The layers of one local edit: fields per layer, add, remove, reorder. */
function Layers({
  template,
  ops,
  onChange,
}: {
  template: Template;
  ops: LocalOp[];
  onChange: (ops: LocalOp[]) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="tpl-layers">
      <ol>
        {ops.map((o, i) => (
          <li key={i} className="tpl-layer">
            <div className="tpl-layer-head">
              <span className="t-strong">{t(`templates.ops.${o.op}`)}</span>
              {o.id && <Badge>{o.id}</Badge>}
              <span className="tpl-gap" />
              <IconButton
                size="sm"
                label={t("templates.up")}
                icon={<ArrowUp />}
                disabled={i === 0}
                onClick={() => onChange(move(ops, i, -1))}
              />
              <IconButton
                size="sm"
                label={t("templates.down")}
                icon={<ArrowDown />}
                disabled={i === ops.length - 1}
                onClick={() => onChange(move(ops, i, 1))}
              />
              <IconButton
                size="sm"
                label={t("templates.removeLayer")}
                icon={<Trash2 />}
                onClick={() => onChange(ops.filter((_, j) => j !== i))}
              />
            </div>
            <div className="tpl-fields">
              <OpFields op={o} onChange={(n) => onChange(ops.map((x, j) => (j === i ? n : x)))} />
            </div>
          </li>
        ))}
      </ol>
      <Labeled label={t("templates.addLayer")}>
        <Select
          compact
          aria-label={t("templates.addLayer")}
          options={OP_KINDS.map((k) => ({ value: k, label: t(`templates.ops.${k}`) }))}
          onValueChange={(k) => onChange([...ops, newOp(k as (typeof OP_KINDS)[number], template)])}
        />
      </Labeled>
    </div>
  );
}

const SLOT_TYPES: SlotType[] = ["image", "video", "text", "choice", "color"];

function Slots({ slots, onChange }: { slots: Slot[]; onChange: (s: Slot[]) => void }) {
  const { t } = useTranslation();
  const set = (i: number, patch: Partial<Slot>) =>
    onChange(slots.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <div className="tpl-slots">
      {slots.map((s, i) => (
        <div key={i} className="tpl-fields tpl-slot">
          <Labeled label={t("templates.slotKey")}>
            <Input
              mono
              aria-label={t("templates.slotKey")}
              value={s.key}
              onChange={(e) =>
                set(i, { key: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "") })
              }
            />
          </Labeled>
          <Labeled label={t("templates.slotLabel")}>
            <Input
              aria-label={t("templates.slotLabel")}
              value={s.label}
              onChange={(e) => set(i, { label: e.target.value })}
            />
          </Labeled>
          <Labeled label={t("templates.slotType")}>
            <Select
              compact
              aria-label={t("templates.slotType")}
              value={s.type}
              options={SLOT_TYPES.map((v) => ({ value: v, label: t(`templates.slotTypes.${v}`) }))}
              onValueChange={(v) => set(i, { type: v as SlotType })}
            />
          </Labeled>
          <Labeled label={t("templates.default")}>
            <Input
              aria-label={t("templates.default")}
              value={s.default ?? ""}
              onChange={(e) => set(i, { default: e.target.value || null })}
            />
          </Labeled>
          {s.type === "choice" && (
            <Labeled wide label={t("templates.choices")}>
              <Input
                aria-label={t("templates.choices")}
                value={(s.choices ?? []).join(", ")}
                onChange={(e) =>
                  set(i, {
                    choices: e.target.value
                      .split(",")
                      .map((c) => c.trim())
                      .filter(Boolean),
                  })
                }
              />
            </Labeled>
          )}
          {s.type === "choice" &&
            (s.choices ?? []).map((c) => (
              <Labeled wide key={c} label={t("templates.choicePrompt", { choice: c })}>
                <Input
                  aria-label={t("templates.choicePrompt", { choice: c })}
                  value={s.prompts?.[c] ?? ""}
                  onChange={(e) => set(i, { prompts: { ...s.prompts, [c]: e.target.value } })}
                />
              </Labeled>
            ))}
          <Checkbox
            checked={s.required}
            label={t("templates.required")}
            onCheckedChange={(required) => set(i, { required })}
          />
          <IconButton
            size="sm"
            label={t("templates.removeSlot")}
            icon={<Trash2 />}
            onClick={() => onChange(slots.filter((_, j) => j !== i))}
          />
        </div>
      ))}
      <Button
        size="sm"
        icon={<Plus />}
        onClick={() =>
          onChange([
            ...slots,
            { key: `slot${slots.length + 1}`, label: "", type: "text", required: false },
          ])
        }
      >
        {t("templates.addSlot")}
      </Button>
    </div>
  );
}

/** The live preview box of an image template. */
export function PreviewBox({
  template,
  vars,
  brand,
  overrides,
}: {
  template: Template;
  vars: Parameters<typeof usePreview>[1];
  brand: string | null;
  overrides?: Record<string, unknown>;
}) {
  const { t } = useTranslation();
  const p = usePreview(template, vars, brand, 640, overrides);
  const kind = previewKind(template, vars);
  // The picked input (product image, clip) shown small when no live render is possible.
  const input = template.slots
    .filter((s) => s.type === "image" || s.type === "video")
    .map((s) => vars[s.key])
    .flat()
    .find((v): v is string => typeof v === "string" && !!v);
  const blurred = useBlurred(p.source ?? "");
  return (
    <div
      className="tpl-preview"
      style={{
        aspectRatio: `${template.width} / ${template.height}`,
        // At most 60 % of the window high: the width follows the format.
        maxWidth: `calc(60vh * ${template.width} / ${template.height})`,
      }}
    >
      {kind === "video" || kind === "model" ? (
        <div className="tpl-preview-note">
          <span className="t-meta fg-3">
            {t(kind === "video" ? "templates.noVideoPreview" : "templates.modelPreview")}
          </span>
          {input && (
            <span className="tpl-preview-input">
              <span className="t-label fg-3">{t("templates.input")}</span>
              <BlurThumb id={input} />
            </span>
          )}
        </div>
      ) : p.url ? (
        <div className={cx("tpl-preview-img", !!p.source && blurred && "is-blurred")}>
          <img src={p.url} alt={t("templates.preview")} />
          {p.source && <Reveal id={p.source} />}
        </div>
      ) : (
        <span className="t-meta fg-3">
          {p.error ?? t(p.busy ? "templates.rendering" : "templates.noPreview")}
        </span>
      )}
      {p.missingFonts.length > 0 && (
        <p className="tpl-warn t-meta" role="alert">
          {t("templates.missingFonts", { fonts: p.missingFonts.join(", ") })}
        </p>
      )}
    </div>
  );
}

/** Form-based template editor: format, slots, layers with their fields, live preview. */
export function TemplateEditor({ initial, onClose }: { initial: Template; onClose: () => void }) {
  const { t } = useTranslation();
  const { brands } = useTemplateStore();
  const fonts = useFonts();
  const [d, setD] = useState(initial);
  const [sample, setSample] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<Template>) => setD((x) => ({ ...x, ...patch }));
  const setStep = (i: number, patch: Partial<PlanStepArgs>) =>
    setD((x) => ({ ...x, steps: x.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));
  const format = FORMATS.find(([w, h]) => w === d.width && h === d.height);

  useEffect(() => {
    void ensureFonts(fonts.map((f) => f.id));
  }, [fonts]);

  const save = () => {
    setSaving(true);
    setError(null);
    templateSave(d)
      .then((saved) => {
        setD(saved);
        toast({ tone: "ok", title: t("templates.saved"), description: saved.name });
        return reloadTemplates();
      })
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setSaving(false));
  };

  return (
    <div className="page tpl-page">
      <PanelHeader
        title={d.name || t("templates.untitled")}
        meta={t("templates.editing")}
        actions={
          <>
            <Button size="sm" variant="ghost" icon={<ArrowLeft />} onClick={onClose}>
              {t("templates.back")}
            </Button>
            <Button size="sm" variant="primary" icon={<Save />} loading={saving} onClick={save}>
              {t("templates.save")}
            </Button>
          </>
        }
      />
      <div className="tpl-split">
        <ScrollArea className="tpl-form">
          <div className="tpl-form-body">
            {error && (
              <p className="tpl-error t-meta" role="alert">
                {error}
              </p>
            )}
            <div className="tpl-fields">
              <Labeled wide label={t("templates.name")}>
                <Input
                  aria-label={t("templates.name")}
                  value={d.name}
                  onChange={(e) => set({ name: e.target.value })}
                />
              </Labeled>
              <Labeled wide label={t("templates.description")}>
                <Textarea
                  aria-label={t("templates.description")}
                  rows={2}
                  value={d.description}
                  onChange={(e) => set({ description: e.target.value })}
                />
              </Labeled>
              <Labeled label={t("templates.kind")}>
                <Select
                  compact
                  aria-label={t("templates.kind")}
                  value={d.kind}
                  options={(["image", "video"] as const).map((v) => ({
                    value: v,
                    label: t(`templates.kinds.${v}`),
                  }))}
                  onValueChange={(v) => set({ kind: v as Template["kind"] })}
                />
              </Labeled>
              <Labeled label={t("templates.format")}>
                <Select
                  compact
                  aria-label={t("templates.format")}
                  value={format ? `${format[0]}x${format[1]}` : "custom"}
                  options={[
                    ...FORMATS.map(([w, h]) => ({
                      value: `${w}x${h}`,
                      label: t("templates.size_wh", { w, h }),
                    })),
                    { value: "custom", label: t("templates.custom") },
                  ]}
                  onValueChange={(v) => {
                    const [w, h] = v.split("x").map(Number);
                    if (w && h) set({ width: w, height: h });
                  }}
                />
              </Labeled>
              <NumField
                label={t("templates.width")}
                value={d.width}
                min={16}
                max={8192}
                onChange={(n) => n && set({ width: n })}
              />
              <NumField
                label={t("templates.height")}
                value={d.height}
                min={16}
                max={8192}
                onChange={(n) => n && set({ height: n })}
              />
              <Labeled label={t("templates.brand")}>
                <Select
                  compact
                  aria-label={t("templates.brand")}
                  value={d.brand_id ?? "none"}
                  options={[
                    { value: "none", label: t("templates.noBrand") },
                    ...brands.map((b) => ({ value: b.id, label: b.name })),
                  ]}
                  onValueChange={(v) => set({ brand_id: v === "none" ? null : v })}
                />
              </Labeled>
              <Labeled wide label={t("templates.captionHint")}>
                <Input
                  aria-label={t("templates.captionHint")}
                  value={d.caption_hint}
                  onChange={(e) => set({ caption_hint: e.target.value })}
                />
              </Labeled>
            </div>
            <h3 className="t-label">{t("templates.slots")}</h3>
            <Slots slots={d.slots} onChange={(slots) => set({ slots })} />
            {d.steps.map((s, i) => (
              <section key={i} className="tpl-step">
                <h3 className="t-label">
                  {t("templates.step", {
                    n: i + 1,
                    action: t(`templates.actions.${s.action}`, { defaultValue: s.action }),
                  })}
                </h3>
                {s.action === "local_edit" && (
                  <>
                    <Labeled label={t("templates.source")}>
                      <Input
                        mono
                        aria-label={t("templates.source")}
                        value={s.source ?? ""}
                        onChange={(e) => setStep(i, { source: e.target.value })}
                      />
                    </Labeled>
                    <Layers
                      template={d}
                      ops={s.ops ?? []}
                      onChange={(ops) => setStep(i, { ops })}
                    />
                  </>
                )}
                {s.action === "generate" && (
                  <div className="tpl-fields">
                    <Labeled wide label={t("templates.prompt")}>
                      <Textarea
                        aria-label={t("templates.prompt")}
                        rows={3}
                        value={s.prompt ?? ""}
                        onChange={(e) => setStep(i, { prompt: e.target.value })}
                      />
                    </Labeled>
                    <Labeled wide label={t("templates.model")}>
                      <Input
                        mono
                        aria-label={t("templates.model")}
                        value={s.model ?? ""}
                        onChange={(e) => setStep(i, { model: e.target.value })}
                      />
                    </Labeled>
                  </div>
                )}
                {s.action !== "local_edit" && s.action !== "generate" && (
                  <p className="t-mono t-meta fg-3">{JSON.stringify(s)}</p>
                )}
              </section>
            ))}
          </div>
        </ScrollArea>
        <ScrollArea className="tpl-side">
          <div className="tpl-form-body">
            <PreviewBox template={d} vars={sampleVars(d, sample[0] ?? null)} brand={d.brand_id} />
            {d.kind === "image" && (
              <AssetField
                label={t("templates.sampleImage")}
                kind="image"
                ids={sample}
                onChange={setSample}
              />
            )}
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}
