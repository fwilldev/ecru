import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Badge, Button, Checkbox, Dialog, Input, Select, toast } from "../../components";
import { useStudio } from "../../data/store";
import { brandSave, emptyBrand, templateSave, type TemplateUse } from "../templates/api";
import { reloadTemplates, useTemplateStore } from "../templates/store";
import { ChatThumb } from "./Gallery";
import type { PlanStepArgs } from "./api";
import { planTexts, templateFromPlan } from "./saveTemplate";

/** Any CSS colour as `#rrggbb` for a colour input (the canvas normalises it). */
function hex(color: string | undefined): string | undefined {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx || !color) return undefined;
  ctx.fillStyle = color;
  return /^#[0-9a-f]{6}$/i.test(ctx.fillStyle) ? ctx.fillStyle : undefined;
}

const NONE = "__none";

/**
 * The top of a template plan's card: template, brand kit and slot values. Changing one expands the
 * template again in the core (`onChange`); images stay as the plan has them.
 */
export function TemplateHeader({
  use,
  editable,
  onChange,
}: {
  use: TemplateUse;
  editable: boolean;
  onChange: (next: TemplateUse) => void;
}) {
  const { t } = useTranslation();
  const { templates, brands } = useTemplateStore();
  const tpl = templates.find((x) => x.id === use.id);
  const slots =
    tpl?.slots ?? Object.keys(use.vars).map((key) => ({ key, label: key, type: "text" as const }));
  const set = (key: string, v: string) => onChange({ ...use, vars: { ...use.vars, [key]: v } });

  return (
    <div className="plan-template">
      <div className="plan-template-head">
        <span className="t-label fg-3">{t("chat.template.kicker")}</span>
        <span className="t-strong">{use.name}</span>
        <Param label={t("chat.template.brand")}>
          {editable ? (
            <Select
              compact
              aria-label={t("chat.template.brand")}
              value={use.brand ?? NONE}
              options={[
                { value: NONE, label: t("chat.template.noBrand") },
                ...brands.map((b) => ({ value: b.id, label: b.name })),
              ]}
              onValueChange={(v) =>
                onChange({
                  ...use,
                  brand: v === NONE ? null : v,
                  brandName: brands.find((b) => b.id === v)?.name ?? null,
                })
              }
            />
          ) : (
            <span>{use.brandName ?? t("chat.template.noBrand")}</span>
          )}
        </Param>
      </div>
      <div className="plan-params">
        {slots.map((s) => {
          const v = use.vars[s.key];
          const list = Array.isArray(v) ? (v as unknown[]).map(String) : null;
          const value = typeof v === "string" ? v : "";
          let field: ReactNode;
          if (s.type === "image" || s.type === "video") {
            const ids = list ?? (value ? [value] : []);
            field = (
              <span className="plan-inputs">
                {ids.map((id) => (
                  <ChatThumb key={id} id={id} small />
                ))}
                {list && <Badge>{t("chat.template.batch", { count: list.length })}</Badge>}
              </span>
            );
          } else if (list) {
            field = <Badge>{t("chat.template.batch", { count: list.length })}</Badge>;
          } else if (!editable) {
            field = <span>{value || "–"}</span>;
          } else if (s.type === "choice" && "choices" in s && s.choices?.length) {
            field = (
              <Select
                compact
                aria-label={s.label}
                value={value || s.choices[0]}
                options={s.choices.map((c) => ({ value: c, label: c }))}
                onValueChange={(c) => set(s.key, c)}
              />
            );
          } else if (s.type === "color") {
            field = (
              <input
                type="color"
                className="plan-color"
                aria-label={s.label}
                value={hex(value)}
                onChange={(e) => set(s.key, e.target.value)}
              />
            );
          } else {
            field = (
              <Input
                aria-label={s.label}
                value={value}
                maxLength={500}
                onChange={(e) => set(s.key, e.target.value)}
              />
            );
          }
          return (
            <Param key={s.key} label={s.label} wide={s.type === "text" && !list}>
              {field}
            </Param>
          );
        })}
      </div>
    </div>
  );
}

function Param({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <span className={wide ? "plan-param is-wide" : "plan-param"}>
      <span className="t-label fg-3">{label}</span>
      {children}
    </span>
  );
}

/** "Create template “Nord post”", "Set colours of “Acme”", … */
export function dataStepTitle(a: PlanStepArgs, t: TFunction): string {
  return a.action === "template"
    ? t(`chat.template.op.${a.template_op ?? "create"}`, { name: a.template, to: a.rename ?? "" })
    : t(`chat.template.brandOp.${a.brand_op ?? "create"}`, { name: a.brand });
}

const SKIP = new Set(["action", "template_op", "brand_op", "template", "brand", "label", "reason"]);

/** What a `template` or `brand` step changes, in one line. */
export function DataStepBody({ args }: { args: PlanStepArgs }) {
  const { t } = useTranslation();
  const def = args.definition as { slots?: unknown[]; width?: number; height?: number } | undefined;
  const fields = Object.keys(args).filter((k) => !SKIP.has(k));
  return (
    <>
      <p className="plan-reason t-meta fg-3">{t("chat.template.noModel")}</p>
      {def?.width && def.height && (
        <p className="t-meta">
          {t("chat.template.definition", {
            w: def.width,
            h: def.height,
            count: def.slots?.length ?? 0,
          })}
        </p>
      )}
      {!def && fields.length > 0 && (
        <p className="t-meta">{t("chat.template.changes", { fields: fields.join(", ") })}</p>
      )}
    </>
  );
}

/** Saves a finished plan as a template (and a new brand kit with its logo), without the LLM. */
export function SaveTemplateDialog({
  steps,
  resultId,
  title,
  open,
  onOpenChange,
}: {
  steps: PlanStepArgs[];
  resultId: string | undefined;
  title: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const { t } = useTranslation();
  const { brands } = useTemplateStore();
  const result = useStudio((s) => s.assets.find((a) => a.id === resultId));
  const texts = planTexts(steps);
  const [name, setName] = useState(title);
  const [brand, setBrand] = useState<string>(NONE);
  const [newBrand, setNewBrand] = useState("");
  const [textSlots, setTextSlots] = useState<boolean[]>(() => texts.map(() => true));
  const [saving, setSaving] = useState(false);
  const NEW = "__new";

  const save = async () => {
    setSaving(true);
    try {
      const withBrand = brand !== NONE;
      const { template, logos } = templateFromPlan(steps, {
        name,
        textSlots,
        withBrand,
        brandId: brand === NEW || brand === NONE ? null : brand,
        video: result?.kind === "video",
        size: [result?.width || 1080, result?.height || 1350],
        labels: {
          image: t("chat.template.slotImage"),
          video: t("chat.template.slotVideo"),
          text: (n) =>
            n === 1 ? t("chat.template.slotHeadline") : t("chat.template.slotText", { n }),
        },
      });
      if (brand === NEW) {
        const kit = await brandSave({
          ...emptyBrand(),
          name: newBrand.trim(),
          logos: { default: logos[0] ?? null },
        });
        template.brand_id = kit.id;
      }
      const saved = await templateSave(template);
      await reloadTemplates();
      toast({ title: t("chat.template.saved", { name: saved.name }), tone: "ok" });
      onOpenChange(false);
    } catch (e) {
      toast({ title: t("chat.template.saveFailed"), description: String(e), tone: "err" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("chat.template.saveTitle")}
      description={t("chat.template.saveHint")}
      footer={
        <Button
          variant="primary"
          loading={saving}
          disabled={!name.trim() || (brand === NEW && !newBrand.trim())}
          onClick={() => void save()}
        >
          {t("chat.template.save")}
        </Button>
      }
    >
      <div className="save-template">
        <label className="plan-param is-wide">
          <span className="t-label fg-3">{t("chat.template.name")}</span>
          <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </label>
        <span className="plan-param is-wide">
          <span className="t-label fg-3">{t("chat.template.brand")}</span>
          <Select
            aria-label={t("chat.template.brand")}
            value={brand}
            options={[
              { value: NONE, label: t("chat.template.noBrandSave") },
              ...brands.map((b) => ({ value: b.id, label: b.name })),
              { value: NEW, label: t("chat.template.newBrand") },
            ]}
            onValueChange={setBrand}
          />
        </span>
        {brand === NEW && (
          <label className="plan-param is-wide">
            <span className="t-label fg-3">{t("chat.template.newBrandName")}</span>
            <Input value={newBrand} maxLength={80} onChange={(e) => setNewBrand(e.target.value)} />
          </label>
        )}
        <p className="t-meta fg-2">
          {result?.kind === "video"
            ? t("chat.template.sourceVideo")
            : t("chat.template.sourceImage")}
        </p>
        {texts.map((text, i) => (
          <Checkbox
            key={i}
            checked={textSlots[i] ?? false}
            onCheckedChange={(c) =>
              setTextSlots((l) => l.map((x, j) => (j === i ? c === true : x)))
            }
            label={t("chat.template.textSlot", { text })}
          />
        ))}
        {brand !== NONE && <p className="t-meta fg-2">{t("chat.template.logoToBrand")}</p>}
      </div>
    </Dialog>
  );
}
