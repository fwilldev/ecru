import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronsUpDown,
  CircleAlert,
  Info,
  LoaderCircle,
  PlugZap,
  Search,
  Star,
} from "lucide-react";
import { Command } from "cmdk";
import { Popover as P, RadioGroup } from "radix-ui";
import { Button, cx } from "./button";
import { openModelDetails } from "./model-details";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "./overlays";
import { ContentLabel, Skeleton, Tag, type ContentLevel } from "./display";

import { Segmented } from "./fields";
import {
  isFavoriteRow,
  isRecommendedRow,
  toggleFavoriteRow,
  useModelMarks,
  type MarkKind,
} from "./model-marks";
import { makerName } from "./text-models";
import { toast } from "./toast";

/** An Elo as the lists show it; `upTo` when Arena ranked only a named variant (shown "≤ 1415"). */
export interface EloMark {
  value: number;
  title: string;
  upTo?: boolean;
}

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
  /** Lowest known price across its offers, formatted ("$0.004/img"); omitted when unknown. */
  from?: string;
  /** The same price as a number: the list's price order. */
  fromUsd?: number;
  /** Arena score for the current task; `title` is its tooltip (value, interval, rank). */
  elo?: EloMark;
  /** Short note after the name in the list, e.g. "multi-ref". */
  badge?: ReactNode;
  /** Why the model is listed, e.g. "Follows instructions": see `ModelRow.note`. */
  note?: string;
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

/** One row of the model list: a model (Composer) or one provider's offer of it (ModelSelect). */
export interface ModelRow {
  value: string;
  name: string;
  family: string;
  elo?: EloMark;
  /** Formatted price: a model's cheapest ("$0.004/img") or an offer's own. */
  price?: string;
  /** Price order (lowest first); rows without one come last. */
  cost?: number;
  /** Provider names: the filter's values and the row's provider column. */
  providers: string[];
  /** Short note after the name, e.g. "multi-ref". */
  badge?: ReactNode;
  /** Why the model is listed: said once in the heading when a whole group shares it, else per row. */
  note?: string;
  disabled?: boolean;
  /** Search terms besides the name, e.g. the model id. */
  keywords?: string[];
}

interface ModelMenuProps {
  rows: ModelRow[];
  selected?: string;
  onSelect: (value: string) => void;
  /** Rows shown first under their own heading (e.g. recommended models), in this order. */
  pinned?: { heading: string; values: string[] };
  /** Rows right under the favorites (e.g. "Best quality"); same shape as `pinned`. */
  picks?: { heading: string; values: string[] };
  /**
   * Extra first row, e.g. "None"; selecting it calls `onSelect(none.value)`. `on`: it is the current
   * choice even though `selected` names the model it stands for ("Auto").
   */
  none?: { value: string; label: string; note?: string; on?: boolean };
  onEloSource?: () => void;
  /** Header of the price column; "From" when omitted. */
  priceHead?: { label: string; title?: string };
  /** Shown in the header while no row has a price, e.g. "Included in plan". */
  note?: string;
  /** Shown above the list instead of the provider filter (the text picker's provider choice). */
  toolbar?: ReactNode;
  /** Shown instead of "no match" while the rows load. */
  loading?: string;
  /** Replaces "no match", e.g. when the list could not be loaded. */
  empty?: string;
  /** Which favorites and editorial picks apply (`model-marks.ts`); media by default. */
  kind?: MarkKind;
}

type Sort = "default" | "elo" | "price";
const LAST = Number.MAX_VALUE;

const providersOf = (m: ModelOption) => [...new Set(m.providers.map((p) => p.provider ?? p.name))];
const ALL = "";

/**
 * The model table every model choice shares: search, provider filter, columns Model · Elo ·
 * Provider · From with sortable headers. Family groups in the default order; sorted, one ranked
 * list with the maker per row. A column shows when any row fills it. The user's favorites always
 * lead under "Favorites", in every order; in the default order the caller's `picks` and `pinned`
 * rows follow (minus favorites). Every row has a star; the search line can show favorites only.
 */
export function ModelMenu({
  rows,
  selected,
  onSelect,
  pinned,
  picks,
  none,
  onEloSource,
  priceHead,
  note,
  toolbar,
  loading,
  empty,
  kind = "media",
}: ModelMenuProps) {
  const { t } = useTranslation();
  const { favorites, recommended } = useModelMarks();
  const [only, setOnly] = useState(ALL);
  const [onlyFavs, setOnlyFavs] = useState(false);
  // The row under the last right click: its "Details" item opens the model card.
  const [ctxRow, setCtxRow] = useState<ModelRow | null>(null);
  const [sorted, setSort] = useState<Sort>("default");
  const allProviders = [...new Set(rows.flatMap((r) => r.providers))];
  const filter = allProviders.includes(only) ? only : ALL;
  const hasElo = rows.some((r) => r.elo);
  const hasPrice = rows.some((r) => r.price);
  const hasCost = rows.some((r) => r.cost != null);
  const sort =
    (sorted === "elo" && !hasElo) || (sorted === "price" && !hasCost) ? "default" : sorted;
  const isFav = (r: ModelRow) => isFavoriteRow(favorites, kind, r);
  const filtered = rows.filter(
    (r) => (!filter || r.providers.includes(filter)) && (!onlyFavs || isFav(r)),
  );
  const shown =
    sort === "elo"
      ? [...filtered].sort((a, b) => (b.elo?.value ?? -1) - (a.elo?.value ?? -1))
      : sort === "price"
        ? [...filtered].sort((a, b) => (a.cost ?? LAST) - (b.cost ?? LAST))
        : filtered;
  // Favorites lead in every order; the caller's picks and pinned rows only in the default one.
  const favs = shown.filter(isFav);
  const best =
    sort === "default"
      ? (picks?.values ?? []).flatMap((v) =>
          shown.filter((r) => r.value === v && !favs.includes(r)),
        )
      : [];
  const pins =
    pinned && sort === "default"
      ? pinned.values.flatMap((v) =>
          shown.filter((r) => r.value === v && !favs.includes(r) && !best.includes(r)),
        )
      : ([] as ModelRow[]);
  const rest = shown.filter((r) => !pins.includes(r) && !favs.includes(r) && !best.includes(r));
  // A sorted list is one ranking: group headings would repeat for nearly every row.
  const flat = sort !== "default";
  const families = flat ? [] : [...new Set(rest.map((r) => makerName(r.family)))];
  const marks = rows.some((r) => r.value === selected) || !!none;
  /** The note all rows of a group share. */
  const shared = (list: ModelRow[]) => {
    const note = list[0]?.note;
    return note && list.every((r) => r.note === note) ? note : undefined;
  };
  const heading = (label: string, list: ModelRow[]) => {
    const note = shared(list);
    return note ? t("picker.groupNote", { group: label, note }) : label;
  };
  const star = (r: ModelRow, on: boolean) =>
    void toggleFavoriteRow(kind, r, on).catch((e: unknown) =>
      toast({ tone: "err", title: t("models.saveFailed"), description: String(e) }),
    );
  /** `said` is the note the group's heading already shows. */
  const item = (r: ModelRow, said?: string, picked = false) => (
    <Command.Item
      key={r.value}
      value={r.value}
      keywords={[r.name, ...(r.keywords ?? [])]}
      disabled={r.disabled}
      className="menu-item model-row"
      onSelect={() => onSelect(r.value)}
    >
      {marks && (
        <span className="menu-check">
          {r.value === selected && !none?.on && <Check aria-hidden />}
        </span>
      )}
      <span className="mt-name">
        <span className="menu-text" title={r.name}>
          {r.name}
        </span>
        {flat && r.family && <span className="mt-maker">{makerName(r.family)}</span>}
        {!picked && isRecommendedRow(recommended, kind, r) && (
          <span className="mt-pick" title={t("models.pickedTitle")}>
            <Tag>{t("models.recommended")}</Tag>
          </span>
        )}
        {r.badge}
      </span>
      {r.note && r.note !== said && <span className="mt-why">{r.note}</span>}
      {r.elo && (
        <span className="mt-elo t-mono" title={r.elo.title}>
          {r.elo.upTo ? t("intel.upTo", { value: r.elo.value }) : r.elo.value}
        </span>
      )}
      {r.providers.length > 0 && <ProviderNames names={r.providers} />}
      {r.price && <span className="mt-price t-mono">{r.price}</span>}
      {/* Not a tab stop (there are hundreds); the Models page has the same star for the keyboard. */}
      <button
        type="button"
        tabIndex={-1}
        className="star-btn mt-star"
        aria-label={t(isFav(r) ? "picker.unfavorite" : "picker.favorite")}
        title={t(isFav(r) ? "picker.unfavorite" : "picker.favorite")}
        aria-pressed={isFav(r)}
        onClick={(e) => {
          e.stopPropagation();
          star(r, !isFav(r));
        }}
      >
        <Star aria-hidden />
      </button>
    </Command.Item>
  );
  const sortable = hasElo || hasCost;
  const head = (key: Sort, label: string, className: string, title?: string) =>
    sortable && (key === "default" || (key === "elo" ? hasElo : hasCost)) ? (
      <button
        type="button"
        className={cx("mt-sort", className)}
        aria-pressed={sort === key}
        title={title ?? t(`picker.sort.${key}`)}
        // A second click on a sorted column returns to the default order.
        onClick={() => setSort(sort === key ? "default" : key)}
      >
        {label}
        {sort === key && key === "elo" && <ArrowDown aria-hidden />}
        {sort === key && key === "price" && <ArrowUp aria-hidden />}
      </button>
    ) : (
      <span className={className} title={title}>
        {label}
      </span>
    );

  return (
    <Command className="cmd" loop filter={modelFilter}>
      <div className="cmd-input">
        <Search aria-hidden />
        <Command.Input placeholder={t("picker.search")} />
        <button
          type="button"
          className="chip"
          aria-pressed={onlyFavs}
          title={t("picker.onlyFavoritesTitle")}
          onClick={() => setOnlyFavs(!onlyFavs)}
          // cmdk would take Enter for the highlighted model.
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && e.stopPropagation()}
        >
          <Star aria-hidden />
          {t("picker.onlyFavorites")}
        </button>
      </div>
      {toolbar}
      {!toolbar && allProviders.length > 1 && (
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
      <ContextMenu>
        <ContextMenuTrigger
          asChild
          onContextMenu={(e) => {
            const item = (e.target as HTMLElement).closest("[cmdk-item]");
            const value = item?.getAttribute("data-value");
            const row = rows.find((r) => r.value === value) ?? null;
            setCtxRow(row);
            // No model row under the pointer (header, "None"): no menu.
            if (!row) e.preventDefault();
          }}
        >
          <Command.List className="cmd-list mt-list">
            {(hasElo || hasPrice || allProviders.length > 0 || note) && (
              <div className="mt-head t-label" data-check={marks || undefined}>
                {head("default", t("picker.col.model"), "mt-name")}
                {hasElo && head("elo", t("picker.col.elo"), "mt-elo")}
                {allProviders.length > 0 && (
                  <span className="mt-prov">{t("picker.col.provider")}</span>
                )}
                {hasPrice
                  ? head(
                      "price",
                      priceHead?.label ?? t("picker.col.from"),
                      "mt-price",
                      priceHead?.title,
                    )
                  : note && <span className="mt-price mt-note">{note}</span>}
              </div>
            )}
            {loading ? (
              <Command.Loading>
                <div className="cmd-empty cmd-loading" role="status">
                  <LoaderCircle className="spin" aria-hidden />
                  {loading}
                </div>
              </Command.Loading>
            ) : (
              <Command.Empty className="cmd-empty">
                {onlyFavs && !filtered.length
                  ? t("picker.noFavorites")
                  : (empty ?? t("picker.noMatch"))}
              </Command.Empty>
            )}
            {none && (
              <Command.Item
                value={none.value}
                keywords={[none.label]}
                className="menu-item"
                onSelect={() => onSelect(none.value)}
              >
                <span className="menu-check">
                  {(none.on ?? !selected) && <Check aria-hidden />}
                </span>
                <span className="menu-text">{none.label}</span>
                {none.note && <span className="mt-why">{none.note}</span>}
              </Command.Item>
            )}
            {favs.length > 0 && (
              <Command.Group heading={heading(t("picker.favorites"), favs)}>
                {favs.map((r) => item(r, shared(favs)))}
              </Command.Group>
            )}
            {picks && best.length > 0 && (
              <Command.Group heading={picks.heading}>
                {best.map((r) => item(r, undefined, true))}
              </Command.Group>
            )}
            {pinned && pins.length > 0 && (
              <Command.Group heading={heading(pinned.heading, pins)}>
                {pins.map((r) => item(r, shared(pins), true))}
              </Command.Group>
            )}
            {flat && !favs.length && rest.map((r) => item(r, shared(rest)))}
            {flat && favs.length > 0 && rest.length > 0 && (
              <Command.Group heading={heading(t("picker.others"), rest)}>
                {rest.map((r) => item(r, shared(rest)))}
              </Command.Group>
            )}
            {families.map((f) => {
              const list = rest.filter((r) => makerName(r.family) === f);
              return (
                <Command.Group key={f} heading={heading(f, list)}>
                  {list.map((r) => item(r, shared(list)))}
                </Command.Group>
              );
            })}
          </Command.List>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem
            icon={<Info />}
            disabled={!ctxRow}
            onSelect={() =>
              ctxRow && openModelDetails({ kind, value: ctxRow.value, name: ctxRow.name })
            }
          >
            {t("picker.details")}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<Star />}
            disabled={!ctxRow}
            onSelect={() => ctxRow && star(ctxRow, !isFav(ctxRow))}
          >
            {t(ctxRow && isFav(ctxRow) ? "picker.unfavorite" : "picker.favorite")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {hasElo && onEloSource && (
        <button type="button" className="cmd-empty" onClick={onEloSource}>
          {t("intel.attribution")}
        </button>
      )}
    </Command>
  );
}

/** Elo next to a model name outside the list (picker card, select trigger). */
export function EloTag({ elo }: { elo?: EloMark }) {
  const { t } = useTranslation();
  if (!elo) return null;
  return (
    <span className="model-elo t-mono" title={elo.title}>
      {t(elo.upTo ? "intel.eloShortUpTo" : "intel.eloShort", { value: elo.value })}
    </span>
  );
}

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
  const model = models.find((m) => m.id === value);
  const running = model?.providers.find((p) => p.id === provider);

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
            <span className="name-row">
              <span className="name t-strong">{model?.name ?? t("picker.choose")}</span>
              <EloTag elo={model?.elo} />
            </span>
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
            className="popover cmd-popover model-pop"
            sideOffset={4}
            align="start"
            collisionPadding={8}
            style={{ padding: 0 }}
          >
            <ModelMenu
              rows={models.map((m) => ({
                value: m.id,
                name: m.name,
                family: m.family,
                elo: m.elo,
                price: m.from,
                cost: m.fromUsd,
                providers: providersOf(m),
              }))}
              selected={model?.id}
              onSelect={(id) => {
                onValueChange?.(id);
                setOpen(false);
              }}
              onEloSource={onEloSource}
            />
            {/* The open list covers the card's provider rows, so the switch is offered here too. */}
            {model && model.providers.length > 1 && (
              <MenuProviders
                model={model}
                value={provider}
                onValueChange={(id) => {
                  onProviderChange?.(id);
                  setOpen(false);
                }}
              />
            )}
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

interface ModelSelectProps {
  /** Models as in the Composer (one row each); `value` is the id of one of their offers. */
  models: ModelOption[];
  value?: string;
  onValueChange: (offer: string) => void;
  "aria-label": string;
  id?: string;
  placeholder?: string;
  /** Adds a "none" row first; selecting it calls `onValueChange("")`. */
  noneLabel?: string;
  /**
   * Adds an "Auto" row first; selecting it calls `onValueChange("")`. While `on`, `value` is the model
   * Auto takes, and the closed field says so.
   */
  auto?: { label: string; note?: string; on: boolean };
  /** Model ids shown first under `heading`, after the favorites; `picks` before `pinned`. */
  pinned?: { heading: string; values: string[] };
  picks?: { heading: string; values: string[] };
  onEloSource?: () => void;
  disabled?: boolean;
  className?: string;
  /** Shown above the open list, e.g. a switch that widens it. */
  header?: ReactNode;
  /** A wider list that uses the height the window leaves. */
  wide?: boolean;
}

const NONE = "__none";

/** The offer a newly picked model runs on: the current provider when it has the model, else the cheapest. */
const offerFor = (m: ModelOption, current?: ProviderOffer) =>
  m.providers.find(
    (p) => current && (p.provider ?? p.name) === (current.provider ?? current.name),
  ) ?? m.providers[0];

/**
 * Select-sized model choice with the Composer's list: one row per model (Elo, from-price,
 * providers); the chosen model's providers are radio rows under the list, as on the Composer card.
 */
export function ModelSelect({
  models,
  value,
  onValueChange,
  "aria-label": label,
  id,
  placeholder,
  noneLabel,
  auto,
  pinned,
  picks,
  onEloSource,
  disabled,
  className,
  header,
  wide,
}: ModelSelectProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const model = models.find((m) => m.providers.some((p) => p.id === value));
  const offer = model?.providers.find((p) => p.id === value);
  return (
    <P.Root open={open} onOpenChange={setOpen}>
      <P.Trigger
        id={id}
        className={cx("select-trigger model-select", className)}
        aria-label={label}
        disabled={disabled}
        data-placeholder={model ? undefined : ""}
      >
        <span className="model-select-value">
          {model && offer ? (
            <>
              <span className="model-select-name" title={model.name}>
                {auto?.on ? auto.label : model.name}
              </span>
              <EloTag elo={model.elo} />
              <span className="model-select-meta fg-3 t-mono">
                {[offer.price, offer.provider ?? offer.name].filter(Boolean).join(" · ")}
              </span>
            </>
          ) : (
            (noneLabel ?? placeholder ?? t("picker.choose"))
          )}
        </span>
        <ChevronDown aria-hidden />
      </P.Trigger>
      <P.Portal>
        <P.Content
          className={cx("popover cmd-popover model-pop", wide && "is-wide")}
          sideOffset={4}
          align="start"
          collisionPadding={8}
          style={{ padding: 0 }}
        >
          {header && <div className="model-select-head">{header}</div>}
          <ModelMenu
            rows={models.map((m) => ({
              value: m.id,
              name: m.name,
              family: m.family,
              elo: m.elo,
              price: m.from,
              cost: m.fromUsd,
              providers: providersOf(m),
              badge: m.badge,
              note: m.note,
            }))}
            selected={model?.id}
            pinned={pinned}
            picks={picks}
            none={
              auto
                ? { value: NONE, ...auto }
                : noneLabel
                  ? { value: NONE, label: noneLabel }
                  : undefined
            }
            onSelect={(v) => {
              const m = models.find((x) => x.id === v);
              const next = m && offerFor(m, offer);
              onValueChange(next ? next.id : "");
              setOpen(false);
            }}
            onEloSource={onEloSource}
          />
          {model && model.providers.length > 1 && (
            <MenuProviders model={model} value={value} onValueChange={onValueChange} />
          )}
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}

/** The chosen model's providers as radio rows at the foot of an open model list. */
function MenuProviders({
  model,
  value,
  onValueChange,
}: {
  model: ModelOption;
  value?: string;
  onValueChange: (offer: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <RadioGroup.Root
      className="prov-list model-select-provs"
      value={value}
      onValueChange={onValueChange}
      aria-label={t("picker.providerOf", { model: model.name })}
    >
      <span className="t-label fg-3 model-select-provs-head">
        {t("picker.providerOf", { model: model.name })}
      </span>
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
  );
}

/** The providers of a picker row: all names up to two, else the first and how many more. */
function ProviderNames({ names }: { names: string[] }) {
  const { t } = useTranslation();
  const [first = "", ...rest] = names;
  return (
    <span
      className="mt-prov t-mono"
      title={t("picker.providerCount", { count: names.length, names: names.join(", ") })}
    >
      {/* Two full names overflow the column ("SpicyAPI · NanoG…"); the tooltip lists them all. */}
      {rest.length === 0 ? first : t("picker.providerMore", { first, count: rest.length })}
    </span>
  );
}
