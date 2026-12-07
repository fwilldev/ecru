import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronsUpDown, CircleAlert, PlugZap, Search } from "lucide-react";
import { Command } from "cmdk";
import { Popover as P, RadioGroup } from "radix-ui";
import { Button } from "./button";
import { ContentLabel, Skeleton, Tag, type ContentLevel } from "./display";

export interface ProviderOffer {
  id: string;
  name: string;
  /** Already formatted with currency and unit, e.g. "$0.050/s". */
  price: string;
  content: ContentLevel;
  cheapest?: boolean;
}

export interface ModelOption {
  id: string;
  name: string;
  family: string;
  /** Two- or three-letter family mark. */
  mark: string;
  sub: string;
  /** Lowest known price across its offers, formatted ("from $0.004/img"); omitted when unknown. */
  from?: string;
  providers: ProviderOffer[];
}

interface ModelPickerProps {
  models: ModelOption[];
  value?: string;
  onValueChange?: (id: string) => void;
  provider?: string;
  onProviderChange?: (id: string) => void;
  state?: "ready" | "loading" | "empty" | "error";
  onSetup?: () => void;
  onRetry?: () => void;
  defaultOpen?: boolean;
}

/** cmdk filter: case-insensitive substring of the model name (fuzzy scoring matched unrelated models). */
export const modelFilter = (value: string, search: string, keywords?: string[]) => {
  const q = search.trim().toLowerCase();
  return !q || [value, ...(keywords ?? [])].some((s) => s.toLowerCase().includes(q)) ? 1 : 0;
};

/** Model card with family-grouped search and a per-provider price list. Shell only: data comes from props. */
export function ModelPicker({
  models,
  value,
  onValueChange,
  provider,
  onProviderChange,
  state = "ready",
  onSetup,
  onRetry,
  defaultOpen,
}: ModelPickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(defaultOpen ?? false);
  const model = models.find((m) => m.id === value);
  const families = [...new Set(models.map((m) => m.family))];

  if (state === "loading") {
    return (
      <div className="model-card" aria-busy>
        <div className="model-main">
          <Skeleton width={28} height={28} />
          <div>
            <Skeleton text width="50%" />
            <Skeleton text width="70%" />
          </div>
        </div>
        <div className="prov-list">
          {[0, 1].map((i) => (
            <div key={i} className="prov">
              <Skeleton width={10} height={10} />
              <Skeleton text width="40%" />
              <span />
              <Skeleton text width={48} />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (state === "empty" || state === "error") {
    const err = state === "error";
    return (
      <div className="model-card" data-invalid={err || undefined}>
        <div className="model-main is-static">
          <span className="model-mark">
            {err ? <CircleAlert aria-hidden /> : <PlugZap aria-hidden />}
          </span>
          <div>
            <span className="name t-strong">
              {t(err ? "picker.errorTitle" : "picker.emptyTitle")}
            </span>
            <span className="sub">{t(err ? "picker.errorBody" : "picker.emptyBody")}</span>
          </div>
        </div>
        <div className="model-empty">
          <Button
            size="sm"
            variant={err ? "secondary" : "primary"}
            onClick={err ? onRetry : onSetup}
          >
            {t(err ? "common.retry" : "picker.setup")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="model-card">
      <P.Root open={open} onOpenChange={setOpen}>
        <P.Trigger className="model-main" aria-label={t("picker.choose")}>
          <span className="model-mark">{model?.mark}</span>
          <div>
            <span className="name t-strong">{model?.name ?? t("picker.choose")}</span>
            {model && <span className="sub">{model.sub}</span>}
          </div>
          <ChevronsUpDown aria-hidden />
        </P.Trigger>
        <P.Portal>
          <P.Content
            className="popover cmd-popover"
            sideOffset={4}
            align="start"
            collisionPadding={8}
            style={{ width: "var(--radix-popover-trigger-width)", padding: 0 }}
          >
            <Command className="cmd" loop filter={modelFilter}>
              <div className="cmd-input">
                <Search aria-hidden />
                <Command.Input placeholder={t("picker.search")} />
              </div>
              <Command.List className="cmd-list">
                <Command.Empty className="cmd-empty">{t("picker.noMatch")}</Command.Empty>
                {families.map((f) => (
                  <Command.Group key={f} heading={f}>
                    {models
                      .filter((m) => m.family === f)
                      .map((m) => (
                        <Command.Item
                          key={m.id}
                          value={m.id}
                          keywords={[m.name]}
                          className="menu-item"
                          onSelect={() => {
                            onValueChange?.(m.id);
                            setOpen(false);
                          }}
                        >
                          <span className="menu-text">{m.name}</span>
                          {m.from && <span className="menu-aux t-mono">{m.from}</span>}
                          <span className="menu-aux t-mono">
                            {t("picker.providerCount", { count: m.providers.length })}
                          </span>
                        </Command.Item>
                      ))}
                  </Command.Group>
                ))}
              </Command.List>
            </Command>
          </P.Content>
        </P.Portal>
      </P.Root>
      {model && model.providers.length > 0 && (
        <RadioGroup.Root
          className="prov-list"
          value={provider}
          onValueChange={onProviderChange}
          aria-label={t("picker.provider")}
        >
          {model.providers.map((p) => (
            <RadioGroup.Item key={p.id} value={p.id} className="prov">
              <span className="prov-radio" aria-hidden />
              <span className="prov-name">
                {p.name}
                {p.cheapest && <Tag>{t("picker.cheapest")}</Tag>}
              </span>
              <ContentLabel level={p.content} />
              <span className="t-mono">{p.price}</span>
            </RadioGroup.Item>
          ))}
        </RadioGroup.Root>
      )}
    </div>
  );
}
