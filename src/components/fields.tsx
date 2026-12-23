import { useId, type ComponentProps, type ReactNode } from "react";
import { Check, ChevronDown, CircleAlert, LoaderCircle, Minus } from "lucide-react";
import {
  Checkbox as RCheckbox,
  Label,
  RadioGroup as RRadio,
  Select as RSelect,
  Slider as RSlider,
  Switch as RSwitch,
  Tabs as RTabs,
  ToggleGroup,
} from "radix-ui";
import { cx } from "./button";
import { useIndicator } from "./motion";

interface FieldProps {
  label?: ReactNode;
  /** Right-aligned extra in the label row, e.g. a value or counter. */
  aux?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  children: (id: string) => ReactNode;
}

/** Label + control + hint/error. `children` receives the id to put on the control. */
export function Field({ label, aux, hint, error, children }: FieldProps) {
  const id = useId();
  return (
    <div className="field">
      {(label || aux) && (
        <div className="field-head">
          {label && (
            <Label.Root className="t-label" htmlFor={id}>
              {label}
            </Label.Root>
          )}
          {aux && <span className="t-mono fg-2">{aux}</span>}
        </div>
      )}
      {children(id)}
      {error ? (
        <span className="field-error" role="alert">
          <CircleAlert aria-hidden />
          {error}
        </span>
      ) : (
        hint && <span className="field-hint">{hint}</span>
      )}
    </div>
  );
}

interface InputProps extends ComponentProps<"input"> {
  icon?: ReactNode;
  invalid?: boolean;
  loading?: boolean;
  mono?: boolean;
  /** Trailing content inside the box, e.g. a Kbd or unit. */
  trailing?: ReactNode;
}

export function Input({
  icon,
  invalid,
  loading,
  mono,
  trailing,
  disabled,
  className,
  ...rest
}: InputProps) {
  return (
    <div
      className={cx("input", mono && "input-mono", className)}
      data-invalid={invalid || undefined}
      data-disabled={disabled || undefined}
    >
      {icon}
      <input disabled={disabled} aria-invalid={invalid || undefined} {...rest} />
      {loading ? <LoaderCircle className="spin" aria-hidden /> : trailing}
    </div>
  );
}

interface TextareaProps extends ComponentProps<"textarea"> {
  invalid?: boolean;
  footer?: ReactNode;
}

export function Textarea({ invalid, footer, disabled, className, ...rest }: TextareaProps) {
  return (
    <div
      className={cx("textarea", className)}
      data-invalid={invalid || undefined}
      data-disabled={disabled || undefined}
    >
      <textarea disabled={disabled} aria-invalid={invalid || undefined} {...rest} />
      {footer && <div className="textarea-foot">{footer}</div>}
    </div>
  );
}

export interface Option {
  value: string;
  label: ReactNode;
  disabled?: boolean;
  /** Heading over this and the following options of the same group. */
  group?: string;
}

interface SelectProps {
  id?: string;
  value?: string;
  defaultValue?: string;
  onValueChange?: (v: string) => void;
  options: Option[];
  placeholder?: ReactNode;
  disabled?: boolean;
  invalid?: boolean;
  compact?: boolean;
  open?: boolean;
  "aria-label"?: string;
}

/** Neighbouring options with the same `group`. */
function optionGroups(options: Option[]): [string, Option[]][] {
  const out: [string, Option[]][] = [];
  for (const o of options) {
    const last = out[out.length - 1];
    if (last && last[0] === (o.group ?? "")) last[1].push(o);
    else out.push([o.group ?? "", [o]]);
  }
  return out;
}

export function Select({ options, placeholder, invalid, compact, id, open, ...rest }: SelectProps) {
  return (
    <RSelect.Root {...rest} open={open}>
      <RSelect.Trigger
        id={id}
        aria-label={rest["aria-label"]}
        className={cx("select-trigger", compact && "select-trigger-compact")}
        data-invalid={invalid || undefined}
      >
        <RSelect.Value placeholder={placeholder} />
        <RSelect.Icon>
          <ChevronDown aria-hidden />
        </RSelect.Icon>
      </RSelect.Trigger>
      <RSelect.Portal>
        <RSelect.Content className="menu select-content" position="popper" sideOffset={4}>
          <RSelect.Viewport>
            {optionGroups(options).map(([group, list]) => (
              <RSelect.Group key={group}>
                {group && <RSelect.Label className="menu-label t-label">{group}</RSelect.Label>}
                {list.map((o) => (
                  <RSelect.Item
                    key={o.value}
                    value={o.value}
                    disabled={o.disabled}
                    className="menu-item"
                  >
                    <span className="menu-check">
                      <RSelect.ItemIndicator>
                        <Check aria-hidden />
                      </RSelect.ItemIndicator>
                    </span>
                    <RSelect.ItemText>{o.label}</RSelect.ItemText>
                  </RSelect.Item>
                ))}
              </RSelect.Group>
            ))}
          </RSelect.Viewport>
        </RSelect.Content>
      </RSelect.Portal>
    </RSelect.Root>
  );
}

interface SliderProps {
  id?: string;
  value: number;
  onValueChange?: (v: number) => void;
  /** Once per drag or key press, for saving. */
  onValueCommit?: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  "aria-label"?: string;
  format?: (v: number) => string;
}

export function Slider({
  value,
  onValueChange,
  onValueCommit,
  format = String,
  id,
  ...rest
}: SliderProps) {
  return (
    <div className="slider-row">
      <RSlider.Root
        className="slider"
        value={[value]}
        onValueChange={(v) => onValueChange?.(v[0] ?? value)}
        onValueCommit={(v) => onValueCommit?.(v[0] ?? value)}
        {...rest}
      >
        <RSlider.Track className="slider-track">
          <RSlider.Range className="slider-range" />
        </RSlider.Track>
        <RSlider.Thumb id={id} className="slider-thumb" aria-label={rest["aria-label"]} />
      </RSlider.Root>
      <span className="t-mono fg-2">{format(value)}</span>
    </div>
  );
}

interface CheckboxProps {
  checked: boolean | "indeterminate";
  onCheckedChange?: (v: boolean) => void;
  label: ReactNode;
  disabled?: boolean;
}

export function Checkbox({ checked, onCheckedChange, label, disabled }: CheckboxProps) {
  const id = useId();
  return (
    <Label.Root className="choice" htmlFor={id} data-disabled={disabled || undefined}>
      <RCheckbox.Root
        id={id}
        className="checkbox"
        checked={checked}
        onCheckedChange={(v) => onCheckedChange?.(v === true)}
        disabled={disabled}
      >
        <RCheckbox.Indicator>
          {checked === "indeterminate" ? <Minus aria-hidden /> : <Check aria-hidden />}
        </RCheckbox.Indicator>
      </RCheckbox.Root>
      {label}
    </Label.Root>
  );
}

interface SwitchProps {
  checked: boolean;
  onCheckedChange?: (v: boolean) => void;
  label: ReactNode;
  disabled?: boolean;
}

export function Switch({ checked, onCheckedChange, label, disabled }: SwitchProps) {
  const id = useId();
  return (
    <Label.Root className="choice" htmlFor={id} data-disabled={disabled || undefined}>
      <RSwitch.Root
        id={id}
        className="switch"
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
      >
        <RSwitch.Thumb className="switch-thumb" />
      </RSwitch.Root>
      {label}
    </Label.Root>
  );
}

interface RadioGroupProps {
  value: string;
  onValueChange?: (v: string) => void;
  options: Option[];
  disabled?: boolean;
  "aria-label"?: string;
}

export function RadioGroup({ options, ...rest }: RadioGroupProps) {
  const base = useId();
  return (
    <RRadio.Root className="radio-group" {...rest}>
      {options.map((o) => {
        const id = `${base}-${o.value}`;
        const off = rest.disabled || o.disabled;
        return (
          <Label.Root
            key={o.value}
            className="choice"
            htmlFor={id}
            data-disabled={off || undefined}
          >
            <RRadio.Item id={id} value={o.value} className="radio" disabled={o.disabled} />
            {o.label}
          </Label.Root>
        );
      })}
    </RRadio.Root>
  );
}

interface SegmentedProps {
  value: string;
  onValueChange?: (v: string) => void;
  options: (Option & { icon?: ReactNode })[];
  mono?: boolean;
  disabled?: boolean;
  "aria-label"?: string;
}

/**
 * Single-choice segmented control; never deselects to empty. Radix reads "" as "nothing chosen", so
 * the values get a prefix inside and "" stays a normal option (e.g. "All").
 */
export function Segmented({ options, mono, value, onValueChange, ...rest }: SegmentedProps) {
  const ref = useIndicator<HTMLDivElement>('[data-state="on"]');
  return (
    <ToggleGroup.Root
      ref={ref}
      type="single"
      className={cx("seg ind ind-fill", mono && "seg-mono")}
      value={`=${value}`}
      onValueChange={(v) => v && onValueChange?.(v.slice(1))}
      {...rest}
    >
      {options.map((o) => (
        <ToggleGroup.Item
          key={o.value}
          value={`=${o.value}`}
          disabled={o.disabled}
          className="seg-item"
        >
          {o.icon}
          {o.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}

interface TabsProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (v: string) => void;
  tabs: (Option & { content: ReactNode })[];
}

export function Tabs({ tabs, ...rest }: TabsProps) {
  const ref = useIndicator<HTMLDivElement>('[data-state="active"]', true);
  return (
    <RTabs.Root {...rest}>
      <RTabs.List ref={ref} className="tabs-list ind ind-line">
        {tabs.map((t) => (
          <RTabs.Trigger
            key={t.value}
            value={t.value}
            disabled={t.disabled}
            className="tabs-trigger"
          >
            {t.label}
          </RTabs.Trigger>
        ))}
      </RTabs.List>
      {tabs.map((t) => (
        <RTabs.Content key={t.value} value={t.value} className="tabs-content">
          {t.content}
        </RTabs.Content>
      ))}
    </RTabs.Root>
  );
}
