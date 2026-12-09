import type { ComponentProps, ReactElement, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check, X } from "lucide-react";
import { ContextMenu as CM, Dialog as D, DropdownMenu as DM, Popover as P } from "radix-ui";
import type { ShortcutId } from "../shortcuts/registry";
import { IconButton, Kbd, cx } from "./button";

interface ItemExtras {
  icon?: ReactNode;
  shortcut?: ShortcutId;
  /** Right-aligned text instead of a shortcut, e.g. a count. */
  aux?: ReactNode;
  danger?: boolean;
}

function itemBody({ icon, shortcut, aux }: ItemExtras, children: ReactNode) {
  return (
    <>
      {icon}
      <span className="menu-text">{children}</span>
      {shortcut ? (
        <span className="menu-aux">
          <Kbd shortcut={shortcut} />
        </span>
      ) : (
        aux && <span className="menu-aux t-mono">{aux}</span>
      )}
    </>
  );
}

/* Dropdown menu */
export const Menu = DM.Root;
export const MenuTrigger = DM.Trigger;

export function MenuContent({ className, ...rest }: ComponentProps<typeof DM.Content>) {
  return (
    <DM.Portal>
      <DM.Content
        className={cx("menu", className)}
        sideOffset={4}
        collisionPadding={8}
        align="start"
        {...rest}
      />
    </DM.Portal>
  );
}

export function MenuItem({
  icon,
  shortcut,
  aux,
  danger,
  children,
  className,
  ...rest
}: ComponentProps<typeof DM.Item> & ItemExtras) {
  return (
    <DM.Item className={cx("menu-item", danger && "is-danger", className)} {...rest}>
      {itemBody({ icon, shortcut, aux }, children)}
    </DM.Item>
  );
}

export function MenuCheckboxItem({
  children,
  aux,
  ...rest
}: ComponentProps<typeof DM.CheckboxItem> & { aux?: ReactNode }) {
  return (
    <DM.CheckboxItem className="menu-item" {...rest}>
      <span className="menu-check">
        <DM.ItemIndicator>
          <Check aria-hidden />
        </DM.ItemIndicator>
      </span>
      {itemBody({ aux }, children)}
    </DM.CheckboxItem>
  );
}

export const MenuSeparator = () => <DM.Separator className="menu-sep" />;
export const MenuLabel = ({ children }: { children: ReactNode }) => (
  <DM.Label className="menu-label t-label">{children}</DM.Label>
);

/* Context menu (right click) */
export const ContextMenu = CM.Root;
export const ContextMenuTrigger = CM.Trigger;

export function ContextMenuContent({ className, ...rest }: ComponentProps<typeof CM.Content>) {
  return (
    <CM.Portal>
      <CM.Content className={cx("menu", className)} collisionPadding={8} {...rest} />
    </CM.Portal>
  );
}

export function ContextMenuItem({
  icon,
  shortcut,
  aux,
  danger,
  children,
  className,
  ...rest
}: ComponentProps<typeof CM.Item> & ItemExtras) {
  return (
    <CM.Item className={cx("menu-item", danger && "is-danger", className)} {...rest}>
      {itemBody({ icon, shortcut, aux }, children)}
    </CM.Item>
  );
}

export const ContextMenuSeparator = () => <CM.Separator className="menu-sep" />;

/* Dialog */
interface DialogProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactElement;
  title: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  children?: ReactNode;
}

export function Dialog({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  footer,
  wide,
  children,
}: DialogProps) {
  const { t } = useTranslation();
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <D.Trigger asChild>{trigger}</D.Trigger>}
      <D.Portal>
        <D.Overlay className="dialog-scrim" />
        <D.Content
          className={cx("dialog", wide && "dialog-wide")}
          // Focus the dialog itself, not the close button, so no tooltip pops up on open; a footer
          // button marked `data-autofocus` (Cancel of a destructive dialog) takes it instead.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            const el = e.currentTarget as HTMLElement;
            (el.querySelector<HTMLElement>("[data-autofocus]") ?? el).focus();
          }}
        >
          <div className="dialog-head">
            <div>
              <D.Title className="t-panel">{title}</D.Title>
              {description ? (
                <D.Description className="dialog-desc">{description}</D.Description>
              ) : (
                <D.Description className="visually-hidden">{title}</D.Description>
              )}
            </div>
            <D.Close asChild>
              <IconButton label={t("common.close")} icon={<X />} size="sm" />
            </D.Close>
          </div>
          {children && <div className="dialog-body">{children}</div>}
          {footer && <div className="dialog-foot">{footer}</div>}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

export const DialogClose = D.Close;

/* Popover */
interface PopoverProps {
  trigger: ReactElement;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  align?: "start" | "center" | "end";
  className?: string;
}

export function Popover({
  trigger,
  children,
  open,
  onOpenChange,
  align = "start",
  className,
}: PopoverProps) {
  return (
    <P.Root open={open} onOpenChange={onOpenChange}>
      <P.Trigger asChild>{trigger}</P.Trigger>
      <P.Portal>
        <P.Content
          className={cx("popover", className)}
          sideOffset={4}
          align={align}
          collisionPadding={8}
        >
          {children}
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}
