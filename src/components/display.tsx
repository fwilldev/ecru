import { useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react";
import { Collapsible, ScrollArea as RScroll } from "radix-ui";
import { cx } from "./button";
import type { ContentLevel } from "../catalog/types";
import { TONE_ICON, type Tone } from "./toast";

/** Status badge: tone color always paired with an icon and text. */
export function Badge({ tone, children }: { tone?: Tone; children: ReactNode }) {
  const Icon = tone ? TONE_ICON[tone] : null;
  return (
    <span className={cx("badge", tone && `tone-${tone}`)}>
      {Icon && <Icon aria-hidden />}
      {children}
    </span>
  );
}

export function StatusDot({ tone }: { tone?: Tone }) {
  return <span className={cx("status-dot", tone && `tone-${tone}`)} aria-hidden />;
}

/** Small mono uppercase marker, e.g. CHEAPEST. Neutral on purpose, never a status color. */
export const Tag = ({ children }: { children: ReactNode }) => (
  <span className="tag">{children}</span>
);

export type { ContentLevel };

/** Orientation only, never a gate. Levels differ by outline style, not color. */
export function ContentLabel({ level }: { level: ContentLevel }) {
  const { t } = useTranslation();
  return (
    <span className={cx("clabel", level !== "filtered" && `clabel-${level}`)}>
      {t(`content.${level}`)}
    </span>
  );
}

export function Skeleton({
  width,
  height,
  text,
  style,
}: {
  width?: number | string;
  height?: number | string;
  text?: boolean;
  style?: CSSProperties;
}) {
  return (
    <span
      className={cx("skeleton", text && "skeleton-text")}
      style={{ width, height, ...style }}
      aria-hidden
    />
  );
}

export function ScrollArea({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <RScroll.Root className={cx("scroll-root", className)} type="hover">
      <RScroll.Viewport className="scroll-viewport">{children}</RScroll.Viewport>
      <RScroll.Scrollbar className="scroll-bar" orientation="vertical">
        <RScroll.Thumb className="scroll-thumb" />
      </RScroll.Scrollbar>
      <RScroll.Scrollbar className="scroll-bar" orientation="horizontal">
        <RScroll.Thumb className="scroll-thumb" />
      </RScroll.Scrollbar>
      <RScroll.Corner />
    </RScroll.Root>
  );
}

export function PanelHeader({
  title,
  meta,
  actions,
}: {
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="panel-head">
      <h2 className="t-panel">{title}</h2>
      {meta && <span className="t-mono fg-3">{meta}</span>}
      {actions && <div className="panel-head-actions">{actions}</div>}
    </div>
  );
}

interface SectionProps {
  label: ReactNode;
  aux?: ReactNode;
  /** Collapsible sections remember nothing yet; `defaultOpen` sets the initial state. */
  collapsible?: boolean;
  defaultOpen?: boolean;
  children?: ReactNode;
}

export function Section({ label, aux, collapsible, defaultOpen = true, children }: SectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  if (!collapsible) {
    return (
      <section className="section">
        <div className="section-head">
          <h3 className="t-label">{label}</h3>
          {aux && <div className="section-aux">{aux}</div>}
        </div>
        {children}
      </section>
    );
  }
  return (
    <Collapsible.Root asChild open={open} onOpenChange={setOpen}>
      <section className="section">
        <div className="section-head">
          <Collapsible.Trigger className="section-toggle">
            <ChevronDown aria-hidden />
            <h3 className="t-label">{label}</h3>
          </Collapsible.Trigger>
          {aux && <div className="section-aux">{aux}</div>}
        </div>
        <Collapsible.Content>{children}</Collapsible.Content>
      </section>
    </Collapsible.Root>
  );
}

interface EmptyStateProps {
  icon: ReactNode;
  title: ReactNode;
  body?: ReactNode;
  actions?: ReactNode;
  compact?: boolean;
  error?: boolean;
}

/** Designed empty/error screen with a clear next action. */
export function EmptyState({ icon, title, body, actions, compact, error }: EmptyStateProps) {
  return (
    <div className={cx("empty", compact && "empty-compact", error && "empty-err")}>
      <div className="empty-mark brackets">{icon}</div>
      <div className="empty-text">
        <h2 className={compact ? "t-strong" : "t-big"}>{title}</h2>
        {body && <p className="empty-body">{body}</p>}
      </div>
      {actions && <div className="empty-actions">{actions}</div>}
    </div>
  );
}
