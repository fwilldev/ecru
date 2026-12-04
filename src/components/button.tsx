import type { ComponentProps, ReactElement, ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { Tooltip as T } from "radix-ui";
import { SHORTCUTS, keyParts, type ShortcutId } from "../shortcuts/registry";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/** Renders a key combo ("mod+k") or a registered shortcut as platform-correct key caps. */
export function Kbd({ keys, shortcut }: { keys?: string; shortcut?: ShortcutId }) {
  const combo = shortcut ? SHORTCUTS[shortcut].keys : (keys ?? "");
  return (
    <span className="kbd-group">
      {keyParts(combo).map((k, i) => (
        <kbd key={i} className="kbd">
          {k}
        </kbd>
      ))}
    </span>
  );
}

export const TooltipProvider = ({ children }: { children: ReactNode }) => (
  <T.Provider delayDuration={400} skipDelayDuration={200}>
    {children}
  </T.Provider>
);

interface TooltipProps {
  content: ReactNode;
  shortcut?: ShortcutId;
  keys?: string;
  side?: "top" | "right" | "bottom" | "left";
  children: ReactElement;
  /** Controlled open state, mainly for the component overview. */
  open?: boolean;
}

export function Tooltip({
  content,
  shortcut,
  keys,
  side = "bottom",
  children,
  open,
}: TooltipProps) {
  return (
    <T.Root open={open}>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content className="tooltip" side={side} sideOffset={6} collisionPadding={8}>
          <span>{content}</span>
          {(shortcut || keys) && <Kbd shortcut={shortcut} keys={keys} />}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
}

interface ButtonProps extends ComponentProps<"button"> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
  icon?: ReactNode;
  loading?: boolean;
  block?: boolean;
  shortcut?: ShortcutId;
  keys?: string;
}

export function Button({
  variant = "secondary",
  size = "md",
  icon,
  loading,
  block,
  shortcut,
  keys,
  disabled,
  className,
  children,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        "btn",
        variant !== "secondary" && `btn-${variant}`,
        size !== "md" && `btn-${size}`,
        block && "btn-block",
        className,
      )}
      disabled={disabled}
      aria-disabled={loading || undefined}
      aria-busy={loading || undefined}
      {...rest}
      onClick={loading ? undefined : rest.onClick}
    >
      {loading ? <LoaderCircle className="spin" aria-hidden /> : icon}
      {children}
      {(shortcut || keys) && <Kbd shortcut={shortcut} keys={keys} />}
    </button>
  );
}

interface IconButtonProps extends ComponentProps<"button"> {
  /** Accessible name, also shown as tooltip. */
  label: string;
  icon: ReactNode;
  shortcut?: ShortcutId;
  active?: boolean;
  size?: "sm" | "md";
}

export function IconButton({
  label,
  icon,
  shortcut,
  active,
  size = "md",
  className,
  type = "button",
  ...rest
}: IconButtonProps) {
  return (
    <Tooltip content={label} shortcut={shortcut}>
      <button
        type={type}
        aria-label={label}
        data-active={active || undefined}
        className={cx("icon-btn", size === "sm" && "icon-btn-sm", className)}
        {...rest}
      >
        {icon}
      </button>
    </Tooltip>
  );
}
