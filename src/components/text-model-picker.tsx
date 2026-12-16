import { useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Brain, ChevronDown, Eye, Wrench } from "lucide-react";
import { Popover as P } from "radix-ui";
import { cx } from "./button";
import { Tag } from "./display";
import { Segmented } from "./fields";
import { isRecommendedRow, useModelMarks } from "./model-marks";
import { ModelMenu } from "./model-picker";
import { OTHER_MAKER, makerOf, tokenPrice } from "./text-models";

/** A text model as the core lists it (`LlmModel`). */
export interface TextModel {
  id: string;
  name: string;
  vision?: boolean | null;
  /** USD per prompt and per completion token. */
  price?: [number, number] | null;
  tools?: boolean | null;
  reasoning?: boolean | null;
  /** Context window in tokens. */
  context?: number | null;
  /** Fields the core filled from models.dev; the others come from the provider. */
  filled?: string[];
}

/** A text-model provider (`LlmProvider`, or a provider package with an `llm.yaml`). */
export interface TextProvider {
  id: string;
  name: string;
  auth?: string | null;
  api?: string;
  local?: boolean;
}

export interface TextModelChoice {
  providerId: string;
  model: string;
}

interface TextModelMenuProps {
  /** The chosen provider's models; undefined while they load. */
  models: TextModel[] | undefined;
  provider?: TextProvider;
  selected?: string;
  onSelect: (model: string) => void;
  /** Providers to switch between, shown from two up (or while none is chosen). */
  providers?: TextProvider[];
  onProvider?: (id: string) => void;
  /** The chat needs tool calls: models without them are disabled, unknown ones marked. */
  needsTools?: boolean;
  /** The task sends images: only models listed with vision can be picked. */
  needsVision?: boolean;
  /** Extra first row; selecting it calls `onSelect("")`. */
  noneLabel?: string;
  /** Model id tagged "Recommended". */
  recommended?: string;
  /** Shown instead of the loading row when the list could not be loaded. */
  error?: string;
  /** Opens models.dev (the attribution shown while any capability comes from there). */
  onCapsSource?: () => void;
}

const NONE = "__none";

/**
 * The text-model list in the shared model table: grouped by maker, price per 1M tokens when the
 * provider lists prices (a plan or local note otherwise), capability marks, provider switch.
 */
export function TextModelMenu({
  models,
  provider,
  selected,
  onSelect,
  providers = [],
  onProvider,
  needsTools,
  needsVision,
  noneLabel,
  recommended,
  error,
  onCapsSource,
}: TextModelMenuProps) {
  const { t } = useTranslation();
  const { recommended: picks } = useModelMarks();
  const loading = !!provider && !models && !error;
  const listed = models ?? [];
  const chosen = listed.find((m) => m.id === selected);
  // The saved model stays selectable while the live list loads or lacks it.
  const all: TextModel[] =
    selected && !chosen ? [{ id: selected, name: selected }, ...listed] : listed;
  const source = (m: TextModel, cap: string, label: string) =>
    t(m.filled?.includes(cap) ? "textModel.fromModelsDev" : "textModel.fromProvider", {
      cap: label,
    });
  const mark = (m: TextModel, cap: "vision" | "reasoning" | "tools", icon: ReactElement) => {
    const label = source(m, cap, t(`textModel.${cap}`));
    return (
      <span className="mt-cap" role="img" title={label} aria-label={label}>
        {icon}
      </span>
    );
  };
  const fromModelsDev = listed.some((m) => m.filled?.length);
  const rows = all
    .map((m) => ({
      value: m.id,
      name: m.name,
      family: makerOf(m.id, m.name),
      keywords: [m.id],
      price:
        m.price && m.price[0] === 0 && m.price[1] === 0 ? t("textModel.free") : tokenPrice(m.price),
      cost: m.price ? m.price[0] + m.price[1] : undefined,
      providers: [],
      disabled: (needsTools && m.tools === false) || (needsVision && m.vision !== true),
      badge: (
        <span className="mt-caps">
          {m.vision && mark(m, "vision", <Eye aria-hidden />)}
          {m.reasoning && mark(m, "reasoning", <Brain aria-hidden />)}
          {m.tools && mark(m, "tools", <Wrench aria-hidden />)}
          {!!m.context && (
            <span
              className="t-mono"
              title={source(
                m,
                "context",
                t("textModel.contextTitle", { tokens: m.context.toLocaleString("en-US") }),
              )}
            >
              {t("textModel.context", { k: Math.round(m.context / 1000) })}
            </span>
          )}
          {needsTools && m.tools === false && <span>{t("intel.noTools")}</span>}
          {needsVision && m.vision !== true && <span>{t("textModel.noVision")}</span>}
          {/* The saved model's placeholder row knows nothing about tools until the list is there. */}
          {needsTools && m.tools == null && !(loading && m.id === selected) && (
            <span>{t("intel.toolsUnknown")}</span>
          )}
          {/* The list tags Ecru's picks itself; this is the task's default when it is no pick. */}
          {m.id === recommended &&
            !isRecommendedRow(picks, "text", { value: m.id, name: m.name }) && (
              <Tag>{t("textModel.recommended")}</Tag>
            )}
        </span>
      ),
    }))
    // Makers A–Z, "Other" last; the provider's order inside a maker.
    .sort(
      (a, b) =>
        Number(a.family === OTHER_MAKER) - Number(b.family === OTHER_MAKER) ||
        a.family.localeCompare(b.family),
    );
  const plan = provider?.auth === "oauth" || provider?.api === "claude-code";

  return (
    <>
      <ModelMenu
        kind="text"
        rows={rows}
        selected={selected || undefined}
        none={noneLabel ? { value: NONE, label: noneLabel } : undefined}
        onSelect={(v) => onSelect(v === NONE ? "" : v)}
        priceHead={{ label: t("textModel.price"), title: t("textModel.priceTitle") }}
        note={
          !listed.length
            ? undefined
            : plan
              ? t("textModel.plan")
              : provider?.local
                ? t("textModel.local")
                : undefined
        }
        loading={loading ? t("textModel.loading") : undefined}
        empty={error ?? (provider ? t("textModel.none") : t("textModel.pickProvider"))}
        toolbar={
          (providers.length > 1 || (!provider && providers.length > 0)) && (
            <div className="cmd-filter">
              <Segmented
                mono
                aria-label={t("textModel.provider")}
                value={provider?.id ?? ""}
                onValueChange={onProvider}
                options={providers.map((p) => ({ value: p.id, label: p.name }))}
              />
            </div>
          )
        }
      />
      {needsTools && chosen && chosen.tools == null && (
        <span className="t-meta warn-text mt-warn">{t("textModel.toolsUnknown")}</span>
      )}
      {fromModelsDev &&
        (onCapsSource ? (
          <button type="button" className="cmd-empty" onClick={onCapsSource}>
            {t("textModel.capsAttribution")}
          </button>
        ) : (
          <span className="cmd-empty">{t("textModel.capsAttribution")}</span>
        ))}
    </>
  );
}

interface TextModelPickerProps extends Pick<
  TextModelMenuProps,
  "needsTools" | "needsVision" | "noneLabel" | "recommended" | "error" | "onCapsSource"
> {
  /** Providers that are ready (key set, signed in or running). */
  providers: TextProvider[];
  /** Loaded lists per provider id; a missing entry shows the loading row. */
  models: Record<string, TextModel[] | undefined>;
  value: TextModelChoice | null | undefined;
  onChange: (value: TextModelChoice) => void;
  /** The provider switch in the menu; the caller picks that provider's model. */
  onProviderChange?: (id: string) => void;
  "aria-label": string;
  placeholder?: string;
  /** Replaces the select-shaped trigger (chat toolbar button, inline line). */
  trigger?: ReactElement;
  id?: string;
  compact?: boolean;
  disabled?: boolean;
  className?: string;
  onOpenChange?: (open: boolean) => void;
}

/** The one text-model choice: a "Provider · Model" trigger opening `TextModelMenu`. */
export function TextModelPicker({
  providers,
  models,
  value,
  onChange,
  onProviderChange,
  "aria-label": label,
  placeholder,
  trigger,
  id,
  compact,
  disabled,
  className,
  onOpenChange,
  noneLabel,
  ...menu
}: TextModelPickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const provider = providers.find((p) => p.id === value?.providerId);
  const list = provider ? models[provider.id] : undefined;
  const name = list?.find((m) => m.id === value?.model)?.name ?? value?.model;
  const text = name
    ? [providers.length > 1 && provider?.name, name].filter(Boolean).join(" · ")
    : (noneLabel ?? placeholder ?? t("picker.choose"));
  return (
    <P.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        onOpenChange?.(o);
      }}
    >
      <P.Trigger asChild>
        {trigger ?? (
          <button
            type="button"
            id={id}
            className={cx("select-trigger", compact && "select-trigger-compact", className)}
            aria-label={label}
            disabled={disabled}
            data-placeholder={name ? undefined : ""}
          >
            <span>{text}</span>
            <ChevronDown aria-hidden />
          </button>
        )}
      </P.Trigger>
      <P.Portal>
        <P.Content
          className="popover cmd-popover model-pop is-text"
          sideOffset={4}
          align="start"
          collisionPadding={8}
          style={{ padding: 0 }}
        >
          <TextModelMenu
            {...menu}
            noneLabel={noneLabel}
            models={list}
            provider={provider}
            providers={providers}
            selected={value?.model}
            onProvider={onProviderChange}
            onSelect={(model) => {
              if (provider) onChange({ providerId: provider.id, model });
              setOpen(false);
            }}
          />
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}
