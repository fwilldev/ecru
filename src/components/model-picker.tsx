import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronsUpDown, CircleAlert, PlugZap, Search } from "lucide-react";
import { Command } from "cmdk";
import { Popover as P, RadioGroup } from "radix-ui";
import { Button } from "./button";
import { ContentLabel, Skeleton, Tag, type ContentLevel } from "./display";
import { Segmented } from "./fields";

export interface ProviderOffer {
  id: string;
  name: string;
  /** Provider display name for the picker's filter and rows; defaults to `name`. */
  provider?: string;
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
  /** Artificial Analysis Elo for the current task; `title` is its tooltip (value, interval, rank). */
  elo?: { value: number; title: string };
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
  /** Opens the Elo source (attribution link shown while any model has an Elo). */
  onEloSource?: () => void;
}

/** cmdk filter: case-insensitive substring of the model name (fuzzy scoring matched unrelated models). */
export const modelFilter = (value: string, search: string, keywords?: string[]) => {
  const q = search.trim().toLowerCase();
  return !q || [value, ...(keywords ?? [])].some((s) => s.toLowerCase().includes(q)) ? 1 : 0;
};

const providersOf = (m: ModelOption) => [...new Set(m.providers.map((p) => p.provider ?? p.name))];
const ALL = "";

/**
 * Model card with family-grouped search, a provider filter and a per-provider price list that
 * switches the provider of the selected model. Shell only: data comes from props.
 */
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
  onEloSource,
}: ModelPickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(defaultOpen ?? false);
  const [only, setOnly] = useState(ALL);
  const [byElo, setByElo] = useState(false);
  const model = models.find((m) => m.id === value);
  const running = model?.providers.find((p) => p.id === provider);
  const allProviders = [...new Set(models.flatMap(providersOf))];
  const filter = allProviders.includes(only) ? only : ALL;
  const hasElo = models.some((m) => m.elo);
  const elo = (m: ModelOption) => (byElo && m.elo?.value) || -1;
  const filtered = filter ? models.filter((m) => providersOf(m).includes(filter)) : models;
  const shown = byElo ? [...filtered].sort((a, b) => elo(b) - elo(a)) : filtered;
  // Elo order: the family with the best model first.
  const families = [...new Set(shown.map((m) => m.family))];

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
            {model && (
              <span className="sub">
                {running
                  ? t("picker.subOn", {
                      sub: model.sub,
                      provider: running.provider ?? running.name,
                    })
                  : model.sub}
              </span>
            )}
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
              {allProviders.length > 1 && (
                <div className="cmd-filter">
                  <Segmented
                    mono
                    aria-label={t("picker.filter")}
                    value={filter}
                    onValueChange={setOnly}
                    options={[
                      { value: ALL, label: t("picker.allProviders") },
                      ...allProviders.map((p) => ({ value: p, label: p })),
                    ]}
                  />
                </div>
              )}
              {hasElo && (
                <div className="cmd-filter">
                  <Segmented
                    mono
                    aria-label={t("intel.sort")}
                    value={byElo ? "elo" : "default"}
                    onValueChange={(v) => setByElo(v === "elo")}
                    options={[
                      { value: "default", label: t("intel.sortDefault") },
                      { value: "elo", label: t("intel.sortElo") },
                    ]}
                  />
                </div>
              )}
              <Command.List className="cmd-list">
                <Command.Empty className="cmd-empty">{t("picker.noMatch")}</Command.Empty>
                {families.map((f) => (
                  <Command.Group key={f} heading={f}>
                    {shown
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
                          {m.elo && (
                            <span className="menu-aux t-mono" title={m.elo.title}>
                              {m.elo.value}
                            </span>
                          )}
                          {m.from && <span className="menu-aux t-mono">{m.from}</span>}
                          <ProviderNames names={providersOf(m)} />
                        </Command.Item>
                      ))}
                  </Command.Group>
                ))}
              </Command.List>
              {hasElo && onEloSource && (
                <button type="button" className="cmd-empty" onClick={onEloSource}>
                  {t("intel.attribution")}
                </button>
              )}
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

/** The providers of a picker row: all names up to two, else the first and how many more. */
function ProviderNames({ names }: { names: string[] }) {
  const { t } = useTranslation();
  const [first = "", ...rest] = names;
  return (
    <span
      className="menu-aux t-mono"
      title={t("picker.providerCount", { count: names.length, names: names.join(", ") })}
    >
      {names.length <= 2
        ? names.join(" · ")
        : t("picker.providerMore", { first, count: rest.length })}
    </span>
  );
}
