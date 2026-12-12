import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Input, Select, cx } from "../../components";
import { ANCHORS, type Anchor, type LocalOp } from "../editor/localEdit";
import { fontInfo, useFonts } from "../editor/fonts";
import { ADJUST_DEF, ADJUST_KEYS, clampAdjust, type AdjustKey } from "../editor/recipe";

const ASPECTS = ["1:1", "4:5", "3:4", "3:2", "16:9", "9:16"];

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

/** One op as a short readable line ("Text "test", bottom, white, shadow", "Contrast +20", "Crop 1:1"). */
export function opSummary(o: LocalOp, t: TFunction): string {
  const where = (a: Anchor | undefined, fallback: Anchor) =>
    t(`chat.local.anchor.${a ?? fallback}`);
  switch (o.op) {
    case "adjust":
      return ADJUST_KEYS.filter((k) => typeof o[k] === "number")
        .map((k) => `${t(`editor.adjust.${k}`)} ${signed(o[k] ?? 0)}`)
        .join(", ");
    case "crop":
      return o.aspect
        ? t("chat.local.cropAspect", { aspect: o.aspect })
        : t("chat.local.cropRect", {
            w: Math.round((o.rect?.w ?? 1) * 100),
            h: Math.round((o.rect?.h ?? 1) * 100),
          });
    case "rotate":
      return t("chat.local.rotate", { n: o.degrees });
    case "flip":
      return t(o.axis === "h" ? "editor.flipH" : "editor.flipV");
    case "resize":
      return o.max
        ? t("chat.local.resizeMax", { n: o.max })
        : t("chat.local.resize", { w: o.width ?? "auto", h: o.height ?? "auto" });
    case "canvas":
      return [
        t("chat.local.canvas", {
          w: o.width,
          h: o.height,
          fit: t(o.fit === "contain" ? "chat.local.fitContain" : "chat.local.fitCover"),
        }),
        o.fit === "contain" && (o.background ?? "blur") === "blur" && t("chat.local.blurred"),
      ]
        .filter(Boolean)
        .join(", ");
    case "shape": {
      const at =
        o.x_pct != null && o.y_pct != null
          ? t("chat.local.at", { x: o.x_pct, y: o.y_pct })
          : where(o.anchor, "center");
      return [
        o.kind === "line"
          ? t("chat.local.line", { where: at, w: o.w_pct })
          : o.kind === "ellipse"
            ? t("chat.local.ellipse", { where: at, w: o.w_pct, h: o.h_pct })
            : t("chat.local.shape", { where: at, w: o.w_pct, h: o.h_pct }),
        o.gradient
          ? t("chat.local.fade", { from: o.gradient.from, to: o.gradient.to })
          : o.fill && t("chat.local.fill", { color: o.fill }),
        o.stroke && t("chat.local.stroke", { color: o.stroke }),
      ]
        .filter(Boolean)
        .join(", ");
    }
    case "overlay_image": {
      const at =
        o.x_pct != null && o.y_pct != null
          ? t("chat.local.at", { x: o.x_pct, y: o.y_pct })
          : where(o.anchor, "bottom-right");
      return [
        o.height_pct != null || (o.id && !o.id.startsWith("logo"))
          ? t("chat.local.image", { where: at, n: o.width_pct ?? 20 })
          : t("chat.local.logo", { where: at, n: o.width_pct ?? 20 }),
        o.mask === "circle" && t("chat.local.circle"),
      ]
        .filter(Boolean)
        .join(", ");
    }
    case "text":
      return [
        t("chat.local.text", { text: o.text }),
        o.font && (fontInfo(o.font)?.label ?? o.font),
        o.x_pct != null && o.y_pct != null
          ? t("chat.local.at", { x: o.x_pct, y: o.y_pct })
          : where(o.anchor, "bottom"),
        o.color ?? "white",
        o.italic && t("chat.local.italic"),
        o.shadow && t("chat.local.shadow"),
        o.outline && t("chat.local.outline", { color: o.outline }),
        o.background && t("chat.local.box", { color: o.background }),
        o.uppercase && t("chat.local.uppercase"),
        o.fit && t("chat.local.shrinks"),
      ]
        .filter(Boolean)
        .join(", ");
  }
}

/** Any CSS colour as `#rrggbb` for the colour input (the canvas normalises it); undefined if unknown. */
function hex(color: string | undefined): string | undefined {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return undefined;
  ctx.fillStyle = color ?? "white";
  return /^#[0-9a-f]{6}$/i.test(ctx.fillStyle) ? ctx.fillStyle : undefined;
}

/** The ops of a `local_edit` step: a summary per op and the main values to tweak before Run. */
export function LocalEditOps({
  ops,
  editable,
  onChange,
}: {
  ops: LocalOp[];
  editable: boolean;
  onChange: (ops: LocalOp[]) => void;
}) {
  const { t } = useTranslation();
  const fonts = useFonts();
  const set = (i: number, patch: Partial<LocalOp>) =>
    onChange(ops.map((o, j) => (j === i ? ({ ...o, ...patch } as LocalOp) : o)));
  const anchorSelect = (i: number, value: Anchor | undefined, fallback: Anchor) => (
    <Field label={t("chat.local.position")}>
      <Select
        compact
        aria-label={t("chat.local.position")}
        value={value ?? fallback}
        options={ANCHORS.map((a) => ({ value: a, label: t(`chat.local.anchor.${a}`) }))}
        onValueChange={(v) => set(i, { anchor: v as Anchor, x_pct: undefined, y_pct: undefined })}
      />
    </Field>
  );
  const number = (
    label: string,
    value: number,
    min: number,
    max: number,
    on: (n: number) => void,
  ) => (
    <Field label={label}>
      <Input
        mono
        type="number"
        min={min}
        max={max}
        aria-label={label}
        value={value}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n)) on(Math.min(max, Math.max(min, n)));
        }}
      />
    </Field>
  );

  return (
    <ul className="plan-local">
      {ops.map((o, i) => (
        <li key={i} className="plan-local-op">
          <span className="t-meta">
            {o.id && (
              <span className="plan-layer-id t-mono" title={t("chat.design.layer", { id: o.id })}>
                {o.id}
              </span>
            )}
            {opSummary(o, t)}
          </span>
          {o.op === "text" && o.font && (!fontInfo(o.font) || fontInfo(o.font)?.missing) && (
            <span className="plan-error t-meta" role="alert">
              {t("chat.local.fontMissing", { font: o.font })}
            </span>
          )}
          {editable && o.op === "canvas" && (
            <div className="plan-params">
              {number(t("chat.local.widthPx"), o.width, 16, 8192, (n) => set(i, { width: n }))}
              {number(t("chat.local.heightPx"), o.height, 16, 8192, (n) => set(i, { height: n }))}
              <Field label={t("chat.local.fit")}>
                <Select
                  compact
                  aria-label={t("chat.local.fit")}
                  value={o.fit ?? "cover"}
                  options={[
                    { value: "cover", label: t("chat.local.fitCover") },
                    { value: "contain", label: t("chat.local.fitContain") },
                  ]}
                  onValueChange={(v) => set(i, { fit: v as "cover" | "contain" })}
                />
              </Field>
              {o.fit === "contain" && (
                <Field label={t("chat.local.background")}>
                  <Select
                    compact
                    aria-label={t("chat.local.background")}
                    value={(o.background ?? "blur") === "blur" ? "blur" : "solid"}
                    options={[
                      { value: "blur", label: t("chat.local.blur") },
                      { value: "solid", label: t("chat.local.solid") },
                    ]}
                    onValueChange={(v) => set(i, { background: v === "blur" ? "blur" : "black" })}
                  />
                </Field>
              )}
              {o.fit === "contain" && o.background && o.background !== "blur" && (
                <Field label={t("chat.local.color")}>
                  <input
                    type="color"
                    className="plan-color"
                    aria-label={t("chat.local.color")}
                    value={hex(o.background)}
                    onChange={(e) => set(i, { background: e.target.value })}
                  />
                </Field>
              )}
            </div>
          )}
          {editable && o.op === "shape" && (
            <div className="plan-params">
              {anchorSelect(i, o.anchor, "center")}
              {number(t("chat.local.width"), o.w_pct, 0.1, 100, (n) => set(i, { w_pct: n }))}
              {number(t("chat.local.size"), o.h_pct, 0.1, 100, (n) => set(i, { h_pct: n }))}
              {!o.gradient && (
                <Field label={t("chat.local.color")}>
                  <input
                    type="color"
                    className="plan-color"
                    aria-label={t("chat.local.color")}
                    value={hex(o.fill)}
                    onChange={(e) => set(i, { fill: e.target.value })}
                  />
                </Field>
              )}
              {number(t("chat.local.opacity"), o.opacity ?? 1, 0, 1, (n) => set(i, { opacity: n }))}
            </div>
          )}
          {editable && o.op === "text" && (
            <div className="plan-params">
              <Field wide label={t("chat.local.textLabel")}>
                <Input
                  aria-label={t("chat.local.textLabel")}
                  value={o.text}
                  maxLength={500}
                  onChange={(e) => set(i, { text: e.target.value })}
                />
              </Field>
              {anchorSelect(i, o.anchor, "bottom")}
              {number(t("chat.local.size"), o.size_pct ?? 6, 0.5, 50, (n) =>
                set(i, { size_pct: n }),
              )}
              <Field label={t("chat.local.font")}>
                <Select
                  compact
                  aria-label={t("chat.local.font")}
                  value={o.font ?? "archivo"}
                  options={fonts.map((f) => ({ value: f.id, label: f.label }))}
                  onValueChange={(v) => set(i, { font: v })}
                />
              </Field>
              <Field label={t("chat.local.color")}>
                <input
                  type="color"
                  className="plan-color"
                  aria-label={t("chat.local.color")}
                  value={hex(o.color)}
                  onChange={(e) => set(i, { color: e.target.value })}
                />
              </Field>
            </div>
          )}
          {editable && o.op === "overlay_image" && (
            <div className="plan-params">
              {anchorSelect(i, o.anchor, "bottom-right")}
              {number(t("chat.local.width"), o.width_pct ?? 20, 1, 100, (n) =>
                set(i, { width_pct: n }),
              )}
            </div>
          )}
          {editable && o.op === "crop" && o.aspect && (
            <div className="plan-params">
              <Field label={t("chat.plan.aspect")}>
                <Select
                  compact
                  aria-label={t("chat.plan.aspect")}
                  value={o.aspect}
                  options={[...new Set([o.aspect, ...ASPECTS])].map((a) => ({
                    value: a,
                    label: a,
                  }))}
                  onValueChange={(v) => set(i, { aspect: v })}
                />
              </Field>
            </div>
          )}
          {editable && o.op === "adjust" && (
            <div className="plan-params">
              {ADJUST_KEYS.filter((k) => typeof o[k] === "number").map((k: AdjustKey) => (
                <span key={k}>
                  {number(
                    t(`editor.adjust.${k}`),
                    o[k] ?? 0,
                    ADJUST_DEF[k].min,
                    ADJUST_DEF[k].max,
                    (n) => set(i, { [k]: clampAdjust(k, n) }),
                  )}
                </span>
              ))}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function Field({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <span className={cx("plan-param", wide && "is-wide")}>
      <span className="t-label fg-3">{label}</span>
      {children}
    </span>
  );
}
