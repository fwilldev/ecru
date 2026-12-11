import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Input, Select, cx } from "../../components";
import { ANCHORS, type Anchor, type LocalOp } from "../editor/localEdit";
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
    case "overlay_image":
      return t("chat.local.logo", { where: where(o.anchor, "bottom-right"), n: o.width_pct ?? 20 });
    case "text":
      return [
        t("chat.local.text", { text: o.text }),
        o.x_pct != null && o.y_pct != null
          ? t("chat.local.at", { x: o.x_pct, y: o.y_pct })
          : where(o.anchor, "bottom"),
        o.color ?? "white",
        o.shadow && t("chat.local.shadow"),
        o.outline && t("chat.local.outline", { color: o.outline }),
        o.background && t("chat.local.box", { color: o.background }),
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
          <span className="t-meta">{opSummary(o, t)}</span>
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
              {number(t("chat.local.size"), o.size_pct ?? 6, 1, 50, (n) => set(i, { size_pct: n }))}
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
