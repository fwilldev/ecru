import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronsUpDown } from "lucide-react";
import { Command } from "cmdk";
import { Popover as P } from "radix-ui";
import { cx } from "./button";

interface ComboboxProps {
  id?: string;
  value: string;
  onValueChange: (v: string) => void;
  options: string[];
  placeholder?: string;
  mono?: boolean;
  "aria-label"?: string;
}

/** Options matching what was typed; all of them while the field is empty or holds an option. */
const comboMatches = (options: string[], value: string) => {
  const q = value.trim().toLowerCase();
  return !q || options.includes(value)
    ? options
    : options.filter((o) => o.toLowerCase().includes(q));
};

/**
 * Text field with a filtered suggestion list (cmdk keyboard nav, the model picker's styling). Free text
 * stays allowed: the typed value is offered as its own first entry when it is not an option.
 */
export function Combobox({
  id,
  value,
  onValueChange,
  options,
  placeholder,
  mono,
  ...rest
}: ComboboxProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const typed = value.trim();
  const list = comboMatches(options, value);
  const pick = (v: string) => {
    onValueChange(v);
    setOpen(false);
  };
  return (
    <Command shouldFilter={false} loop className="combobox">
      <P.Root open={open} onOpenChange={setOpen}>
        <P.Anchor asChild>
          <div className={cx("input", mono && "input-mono")}>
            <Command.Input
              id={id}
              aria-label={rest["aria-label"]}
              value={value}
              placeholder={placeholder}
              onValueChange={(v) => {
                onValueChange(v);
                setOpen(true);
              }}
              onFocus={() => setOpen(true)}
              onClick={() => setOpen(true)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && open) {
                  e.preventDefault();
                  setOpen(false);
                } else if (e.key === "ArrowDown" && !open) setOpen(true);
              }}
            />
            <ChevronsUpDown aria-hidden />
          </div>
        </P.Anchor>
        <P.Portal>
          <P.Content
            className="popover cmd-popover"
            sideOffset={4}
            align="start"
            collisionPadding={8}
            style={{ width: "var(--radix-popover-trigger-width)", padding: 0 }}
            // Focus stays in the field: typing filters, arrows move through the list.
            onOpenAutoFocus={(e) => e.preventDefault()}
            onInteractOutside={(e) => {
              if ((e.target as HTMLElement | null)?.closest(".combobox")) e.preventDefault();
            }}
          >
            <Command.List className="cmd-list">
              {typed && !options.includes(typed) && (
                <Command.Item
                  value={`free:${typed}`}
                  className="menu-item"
                  onSelect={() => pick(typed)}
                >
                  <span className="menu-text">{t("combobox.useTyped", { value: typed })}</span>
                </Command.Item>
              )}
              {list.map((o) => (
                <Command.Item key={o} value={o} className="menu-item" onSelect={() => pick(o)}>
                  <span className={cx("menu-text", mono && "t-mono")}>{o}</span>
                </Command.Item>
              ))}
            </Command.List>
          </P.Content>
        </P.Portal>
      </P.Root>
    </Command>
  );
}
