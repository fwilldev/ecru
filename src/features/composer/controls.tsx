import { useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { ChevronRight, Dices } from "lucide-react";
import type { Values } from "../../catalog/input";
import type { CatalogModel, Control, InputSpec } from "../../catalog/types";
import { Field, IconButton, Input, Segmented, Select, Slider, Switch, cx } from "../../components";

interface Props {
  model: CatalogModel;
  values: Values;
  onChange: (field: string, value: Values[string]) => void;
}

const WIDE: Control["kind"][] = ["aspect_ratio", "resolution", "negative"];

/** A full-width segmented row holds about this many mono characters; longer sets become a select. */
const SEG_MAX_CHARS = 44;

function fitsSegmented(options: string[]) {
  return options.length <= 6 && options.join("").length <= SEG_MAX_CHARS;
}

/** Renders the model's common controls generically from `controls`; camera lives under Presets. */
export function Controls({ model, values, onChange }: Props) {
  const { t } = useTranslation();
  const list = model.controls.filter(
    (c): c is Control & { field: string } => c.kind !== "camera" && !!c.field,
  );
  return (
    <div className="ctl-grid">
      {list.map((c) => (
        <div key={c.field} className={cx(WIDE.includes(c.kind) && "ctl-wide")}>
          <ControlField
            control={c}
            value={values[c.field]}
            onChange={(v) => onChange(c.field, v)}
            t={t}
          />
        </div>
      ))}
    </div>
  );
}

function ControlField({
  control: c,
  value,
  onChange,
  t,
}: {
  control: Control & { field: string };
  value: Values[string];
  onChange: (v: Values[string]) => void;
  t: TFunction;
}) {
  const label = t(`controls.${c.kind}`);
  switch (c.kind) {
    case "aspect_ratio":
    case "resolution":
      return (
        <Field label={label}>
          {(id) =>
            // Real catalogs list up to a dozen ratios or long names like `landscape_16_9`; those overflow a segmented row.
            !fitsSegmented(c.options) ? (
              <Select
                id={id}
                aria-label={label}
                value={String(value ?? "")}
                onValueChange={onChange}
                options={c.options.map((o) => ({ value: o, label: o }))}
              />
            ) : (
              <Segmented
                mono
                aria-label={label}
                value={String(value ?? "")}
                onValueChange={onChange}
                options={c.options.map((o) => ({ value: o, label: o }))}
              />
            )
          }
        </Field>
      );
    case "duration": {
      const opts = c.options;
      return opts ? (
        <Field label={label}>
          {() => (
            <Segmented
              mono
              aria-label={label}
              value={String(value ?? opts[0])}
              onValueChange={(v) => onChange(Number(v))}
              options={opts.map((o) => ({
                value: String(o),
                label: t("units.seconds", { n: o }),
              }))}
            />
          )}
        </Field>
      ) : (
        <Field label={label} aux={t("units.seconds", { n: value ?? c.min })}>
          {(id) => (
            <Slider
              id={id}
              aria-label={label}
              value={Number(value ?? c.min)}
              min={c.min}
              max={c.max}
              step={c.step ?? 1}
              onValueChange={onChange}
              format={() => String(c.max)}
            />
          )}
        </Field>
      );
    }
    case "audio":
      return (
        <Field label={label}>
          {() => (
            <div className="ctl-row">
              <Switch
                checked={!!value}
                onCheckedChange={onChange}
                label={t("controls.generateAudio")}
              />
            </div>
          )}
        </Field>
      );
    case "seed":
      return (
        <Field label={label}>
          {(id) => (
            <Input
              id={id}
              mono
              inputMode="numeric"
              placeholder={t("controls.random")}
              value={value === undefined ? "" : String(value)}
              onChange={(e) => onChange(e.target.value.replace(/\D/g, "") || undefined)}
              trailing={
                <IconButton
                  size="sm"
                  label={t("controls.randomize")}
                  icon={<Dices />}
                  onClick={() => onChange(Math.floor(Math.random() * 999_999))}
                />
              }
            />
          )}
        </Field>
      );
    case "negative":
      return (
        <Field label={label}>
          {(id) => (
            <Input
              id={id}
              placeholder={t("controls.negativePlaceholder")}
              value={String(value ?? "")}
              onChange={(e) => onChange(e.target.value)}
            />
          )}
        </Field>
      );
  }
}

/** Every schema field without a common control, unchanged, so any model is usable without overrides. */
export function Advanced({ model, values, onChange }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const fields = Object.entries(model.extra);
  if (!fields.length) return null;
  return (
    <div className="adv">
      <button
        type="button"
        className="adv-toggle"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <ChevronRight aria-hidden />
        <span className="t-label">{t("composer.advanced")}</span>
        <span className="t-mono fg-3">{t("composer.fieldCount", { count: fields.length })}</span>
      </button>
      {open && (
        <div className="ctl-grid adv-body">
          {fields.map(([field, spec]) => (
            <div key={field} className={cx(spec.type === "string" && !spec.enum && "ctl-wide")}>
              <ExtraField
                field={field}
                spec={spec}
                value={values[field]}
                onChange={(v) => onChange(field, v)}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ExtraField({
  field,
  spec,
  value,
  onChange,
}: {
  field: string;
  spec: InputSpec;
  value: Values[string];
  onChange: (v: Values[string]) => void;
}) {
  const { t } = useTranslation();
  const label = <span className="t-mono adv-name">{spec.title ?? field}</span>;
  const current = value ?? spec.default;
  const choices = spec.enum;
  if (choices) {
    return (
      <Field label={label}>
        {(id) => (
          <Select
            id={id}
            aria-label={field}
            value={current === undefined ? undefined : String(current)}
            onValueChange={onChange}
            options={choices.map((o) => ({ value: o, label: o }))}
          />
        )}
      </Field>
    );
  }
  if (spec.type === "boolean") {
    return (
      <Field label={label}>
        {() => (
          <div className="ctl-row">
            <Switch
              checked={!!current}
              onCheckedChange={onChange}
              label={t(current ? "common.on" : "common.off")}
            />
          </div>
        )}
      </Field>
    );
  }
  if (
    (spec.type === "number" || spec.type === "integer") &&
    spec.minimum !== undefined &&
    spec.maximum !== undefined
  ) {
    const int = spec.type === "integer";
    const span = spec.maximum - spec.minimum;
    return (
      <Field label={label}>
        {(id) => (
          <Slider
            id={id}
            aria-label={field}
            value={Number(current ?? spec.minimum)}
            min={spec.minimum}
            max={spec.maximum}
            step={int ? 1 : span <= 1 ? 0.05 : 0.5}
            onValueChange={onChange}
            format={(v) => (int ? String(v) : v.toFixed(2))}
          />
        )}
      </Field>
    );
  }
  return (
    <Field label={label}>
      {(id) => (
        <Input
          id={id}
          mono={spec.type !== "string"}
          value={current === undefined ? "" : String(current)}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}
