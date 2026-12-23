import { Fragment, useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  Boxes,
  Brain,
  Eye,
  Search,
  SearchX,
  Shield,
  ShieldHalf,
  ShieldOff,
  Star,
  Wrench,
} from "lucide-react";
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  EmptyState,
  Input,
  PanelHeader,
  ScrollArea,
  Segmented,
  Select,
  Skeleton,
  Tag,
  Tooltip,
  cx,
  toast,
  tokenPrice,
  closeModelDetails,
  markKey,
  useModelDetailsRequest,
  useModelMarks,
  variantKey,
  type ModelDetailsRequest,
  type VariantFacets,
} from "../../components";
import { loadIntel } from "../../catalog/intel";
import { formatUsd } from "../../catalog/price";
import { offerKey } from "../../data/catalog";
import {
  clearFavorites,
  loadFavorites,
  setFavorite,
  setVariantFavorite,
  type ContentFilter,
} from "../../data/favorites";
import { actions, useStudio } from "../../data/store";
import { intelSourceOpen } from "../../core";
import { aiState, loadAi, loadModels, useAi } from "../../prompt-ai/state";
import { openSettings } from "../../shell/routes";
import { inTauri } from "../../shell/window-controls";
import {
  filterEntries,
  hasUncensored,
  isFavoriteEntry,
  mediaEntries,
  sortEntries,
  textEntries,
  variantCount,
  type ModelEntry,
  type ModelTab,
  type Offer,
  type ModelsDev,
  type SortKey,
} from "./data";
import { loadMedia, loadModelsDev, previewTextProviders, type MediaSource } from "./load";
import { Logo, makerLogo, providerLogo } from "./logos";
import "./models.css";

const PAGE = 150;

/** Models page: every known image, video and text model, who offers it and whether the user can run it. */
export function ModelsPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<ModelTab>("image");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("default");
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [onlyRecommended, setOnlyRecommended] = useState(false);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [onlyUncensored, setOnlyUncensored] = useState(false);
  const [level, setLevel] = useState<ContentFilter | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<string | null>(null);
  const { favorites } = useModelMarks();
  const hint = useLevelHint();
  const { media, mediaError, text } = useModelData(tab === "text");

  const all = tab === "text" ? text : media?.filter((e) => e.tab === tab);
  const shown = useMemo(
    () =>
      all &&
      sortEntries(
        filterEntries(all, {
          query,
          onlyAvailable,
          onlyRecommended,
          onlyFavorites,
          onlyUncensored: onlyUncensored && tab === "text",
          content: level,
          favorites,
        }),
        sort,
        favorites,
      ),
    [
      all,
      query,
      onlyAvailable,
      onlyRecommended,
      onlyFavorites,
      onlyUncensored,
      level,
      tab,
      favorites,
      sort,
    ],
  );
  const opened = all?.find((e) => e.key === open) ?? null;
  const count = (k: ModelTab) =>
    k === "text" ? text?.length : media?.filter((e) => e.tab === k).length;
  const hasElo = !!shown?.some((e) => e.elo);
  const favCount = shown?.filter((e) => isFavoriteEntry(e, favorites)).length ?? 0;

  return (
    <div className="page models-page">
      <PanelHeader
        title={t("nav.models")}
        meta={shown ? t("models.count", { count: shown.length }) : undefined}
        actions={
          <>
            <Segmented
              aria-label={t("models.kind")}
              value={tab}
              onValueChange={(v) => {
                setTab(v as ModelTab);
                setLimit(PAGE);
                if (v === "text" && sort === "elo") setSort("default");
              }}
              options={(["image", "video", "text"] as const).map((k) => ({
                value: k,
                label: count(k) ? `${t(`models.tab.${k}`)} ${count(k)}` : t(`models.tab.${k}`),
              }))}
            />
            <Input
              icon={<Search aria-hidden />}
              type="search"
              aria-label={t("models.search")}
              placeholder={t("models.search")}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLimit(PAGE);
              }}
            />
          </>
        }
      />
      <div className="models-toolbar">
        <Checkbox
          label={t("models.onlyAvailable")}
          checked={onlyAvailable}
          onCheckedChange={setOnlyAvailable}
        />
        <button
          type="button"
          className="chip"
          aria-pressed={onlyRecommended}
          onClick={() => setOnlyRecommended(!onlyRecommended)}
        >
          {t("models.recommended")}
        </button>
        <button
          type="button"
          className="chip"
          aria-pressed={onlyFavorites}
          onClick={() => setOnlyFavorites(!onlyFavorites)}
        >
          <Star aria-hidden />
          {t("models.onlyFavorites")}
        </button>
        {tab === "text" && (
          <button
            type="button"
            className="chip"
            aria-pressed={onlyUncensored}
            onClick={() => setOnlyUncensored(!onlyUncensored)}
          >
            {t("models.uncensoredAvailable")}
          </button>
        )}
        <span className="models-levels" role="group" aria-label={t("models.contentFilter")}>
          {LEVELS.map((l) => (
            <button
              key={l}
              type="button"
              className="chip"
              aria-pressed={level === l}
              title={`${hint(l)} ${t("models.assessment")}`}
              onClick={() => setLevel(level === l ? null : l)}
            >
              <LevelIcon level={l} />
              {t(`models.filter.${l}`)}
            </button>
          ))}
        </span>
        <span className="spacer" />
        <Select
          compact
          aria-label={t("models.sort")}
          value={sort}
          onValueChange={(v) => setSort(v as SortKey)}
          options={(["default", "name", "elo", "price"] as const)
            .filter((k) => k !== "elo" || tab !== "text")
            .map((k) => ({ value: k, label: t(`models.sortBy.${k}`) }))}
        />
      </div>
      <ScrollArea className="page-body">
        <div className="models-body">
          {!shown ? (
            mediaError && tab !== "text" ? (
              <EmptyState icon={<Boxes />} title={t("models.loadFailed")} body={mediaError} error />
            ) : (
              <div className="models-table" aria-busy aria-label={t("models.loading")}>
                {Array.from({ length: 8 }, (_, i) => (
                  <div key={i} className="models-row is-skeleton">
                    <Skeleton width={16} height={16} />
                    <Skeleton text width="60%" />
                    <Skeleton text width="40%" />
                    <Skeleton text width="70%" />
                  </div>
                ))}
              </div>
            )
          ) : !shown.length ? (
            <EmptyState
              icon={all?.length ? <SearchX /> : <Boxes />}
              title={t(all?.length ? "models.noMatch" : "models.emptyTitle")}
              body={t(all?.length ? "models.noMatchBody" : "models.emptyBody")}
              actions={
                all?.length ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setQuery("");
                      setOnlyAvailable(false);
                      setOnlyRecommended(false);
                      setOnlyFavorites(false);
                      setOnlyUncensored(false);
                      setLevel(null);
                    }}
                  >
                    {t("models.clearFilters")}
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => openSettings("providers")}>
                    {t("models.setUpProvider")}
                  </Button>
                )
              }
            />
          ) : (
            <div className={cx("models-table", tab === "text" && "is-text")} role="table">
              <div className="models-row models-head t-label" role="row">
                <span role="columnheader" aria-label={t("models.favorite")} />
                <span role="columnheader">{t("models.col.model")}</span>
                <span role="columnheader" className="models-maker">
                  {t("models.col.maker")}
                </span>
                {tab === "text" ? (
                  <span role="columnheader" className="models-caps">
                    {t("models.col.caps")}
                  </span>
                ) : (
                  <span role="columnheader" className="models-elo">
                    {t("models.col.elo")}
                  </span>
                )}
                <span role="columnheader">{t("models.col.availability")}</span>
                <span role="columnheader" className="models-price">
                  {t(tab === "text" ? "models.col.perMillion" : "models.col.from")}
                </span>
              </div>
              {shown.slice(0, limit).map((e, i) => (
                <Fragment key={e.key}>
                  {favCount > 0 && (i === 0 || i === favCount) && (
                    <div className="models-group t-label" role="row">
                      <span role="cell">{t(i ? "models.others" : "models.favorites")}</span>
                    </div>
                  )}
                  <Row e={e} fav={isFavoriteEntry(e, favorites)} onOpen={() => setOpen(e.key)} />
                </Fragment>
              ))}
            </div>
          )}
          {shown && shown.length > limit && (
            <div className="models-more">
              <Button size="sm" variant="ghost" onClick={() => setLimit(limit + PAGE * 2)}>
                {t("models.showMore", { count: shown.length - limit })}
              </Button>
            </div>
          )}
          <footer className="models-foot t-meta fg-3">
            {hasElo && tab !== "text" && (
              <button
                type="button"
                className="text-link"
                onClick={() => void intelSourceOpen().catch(() => undefined)}
              >
                {t("intel.attribution")}
              </button>
            )}
            {tab === "text" && (
              <button
                type="button"
                className="text-link"
                onClick={() => void intelSourceOpen("models.dev").catch(() => undefined)}
              >
                {t("textModel.capsAttribution")}
              </button>
            )}
            <p>
              {t("models.disclaimer")} {t("models.noGuarantee")}
            </p>
          </footer>
        </div>
      </ScrollArea>
      <ModelCard entry={opened} onClose={() => setOpen(null)} />
    </div>
  );
}

/** Right click → Details in any model list: the model card, loaded on demand. */
export function ModelDetailsHost() {
  const req = useModelDetailsRequest();
  return req ? <ModelDetails key={`${req.kind}:${req.value}`} req={req} /> : null;
}

/** The entry of a model list row: by name (media) or base model (text), else by offer id. */
export function entryFor(list: ModelEntry[] | null, req: ModelDetailsRequest) {
  if (!list) return undefined;
  const key = req.kind === "text" ? markKey("text", req.value) : markKey(req.kind, req.name);
  return (
    list.find((e) => e.key === key) ??
    list.find((e) =>
      e.offers.some(
        (o) =>
          o.model === req.value ||
          `${o.provider}:${o.model}` === req.value ||
          (o.catalog && offerKey(o.catalog) === req.value),
      ),
    )
  );
}

function ModelDetails({ req }: { req: ModelDetailsRequest }) {
  const { t } = useTranslation();
  const text = req.kind === "text";
  const { media, mediaError, text: textList } = useModelData(text);
  const list = text ? textList : media;
  const entry = entryFor(list, req);
  const failed = (!text && !!mediaError) || (!!list && !entry);
  useEffect(() => {
    if (!failed) return;
    toast({ tone: "warn", title: t("picker.noDetails"), description: req.name });
    closeModelDetails();
  }, [failed, req.name, t]);
  return <ModelCard entry={entry ?? null} onClose={closeModelDetails} />;
}

/** Media rows load once per visit; text rows once the Text tab opens (live lists follow). */
export function useModelData(wantText: boolean) {
  const [source, setSource] = useState<MediaSource | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [md, setMd] = useState<ModelsDev | null>(null);
  const [intel, setIntel] = useState(false);
  const aiProviders = useAi((s) => s.providers);
  const aiModels = useAi((s) => s.models);
  // A new set whenever the model notes change (`applyModelNotes`): rebuild with the new notes.
  const { recommended } = useModelMarks();

  useEffect(() => {
    void loadFavorites();
    void loadIntel().then(setIntel);
    loadMedia().then(setSource, (e: unknown) => setMediaError(String(e)));
  }, []);
  useEffect(() => {
    if (!wantText || md) return;
    void loadModelsDev().then(setMd);
    if (!inTauri) return;
    void loadAi()
      .then(() => {
        for (const p of aiState().providers)
          if (p.keySet && !p.local && !aiState().models[p.id])
            void loadModels(p.id).catch(() => undefined);
      })
      .catch(() => undefined);
  }, [wantText, md]);

  const media = useMemo(
    () => source && mediaEntries(source.models, source.providerNames, source.setUp),
    // `intel`: group again once the Elo data is there.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [source, intel, recommended],
  );
  const text = useMemo(() => {
    if (!md) return null;
    const providers = inTauri
      ? aiProviders.map((p) => ({ id: p.id, name: p.name, keySet: p.keySet }))
      : previewTextProviders(md, source?.providerNames ?? {});
    return textEntries(md, providers, aiModels);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [md, aiProviders, aiModels, source, recommended]);
  return { media: media || null, mediaError, text };
}

const priceLabel = (e: ModelEntry, t: TFunction) => {
  if (e.from) return t(`price.${e.from.unit}`, { price: formatUsd(e.from.usd) });
  const priced = e.offers.filter((o) => o.tokenPrice);
  const best = priced.sort(
    (a, b) =>
      (a.tokenPrice?.[0] ?? 0) +
      (a.tokenPrice?.[1] ?? 0) -
      (b.tokenPrice?.[0] ?? 0) -
      (b.tokenPrice?.[1] ?? 0),
  )[0];
  return best ? tokenPrice(best.tokenPrice) : undefined;
};

function Availability({ e, short }: { e: ModelEntry; short?: boolean }) {
  const { t } = useTranslation();
  const ready = [...new Set(e.offers.filter((o) => o.setUp).map((o) => o.providerName))];
  if (ready.length)
    return (
      <span className="models-avail is-ready" title={ready.join(", ")}>
        <span className="status-dot tone-ok" aria-hidden />
        {t("models.availableVia", {
          providers:
            short && ready.length > 2
              ? t("models.andMore", {
                  first: ready.slice(0, 2).join(", "),
                  count: ready.length - 2,
                })
              : ready.join(", "),
        })}
      </span>
    );
  const names = [...new Set(e.offers.map((o) => o.providerName))];
  return (
    <span className="models-avail" title={names.join(", ")}>
      {t("models.needsProvider", {
        providers:
          short && names.length > 3
            ? t("models.andMore", { first: names.slice(0, 3).join(", "), count: names.length - 3 })
            : names.join(", "),
      })}
    </span>
  );
}

/**
 * `variant`: star exactly this text model id instead of the whole model. `all`: unstarring also
 * removes the model's starred variants (a row counts as favorite when only a variant is starred).
 */
function FavoriteToggle({
  e,
  on,
  variant,
  all,
}: {
  e: ModelEntry;
  on: boolean;
  variant?: string;
  all?: boolean;
}) {
  const { t } = useTranslation();
  const label = variant
    ? t(on ? "models.unfavoriteVariant" : "models.favoriteVariant")
    : t(on ? "models.unfavorite" : "models.favorite");
  return (
    <Tooltip content={label}>
      <button
        type="button"
        className="star-btn"
        aria-label={label}
        aria-pressed={on}
        onClick={(ev) => {
          ev.stopPropagation();
          const save = variant
            ? setVariantFavorite(variant, !on)
            : on && all
              ? clearFavorites([e.key, ...e.offers.map((o) => variantKey(o.model))])
              : setFavorite(e.kind, e.name, !on);
          save.catch((err: unknown) =>
            toast({ tone: "err", title: t("models.saveFailed"), description: String(err) }),
          );
        }}
      >
        <Star aria-hidden />
      </button>
    </Tooltip>
  );
}

function VariantMarks({ e }: { e: ModelEntry }) {
  const { t } = useTranslation();
  const n = variantCount(e);
  if (!n) return null;
  return (
    <>
      <span className="models-variants t-mono fg-3">{t("models.variantsCount", { count: n })}</span>
      {hasUncensored(e) && <Tag>{t("models.uncensored")}</Tag>}
    </>
  );
}

/** "1017 · Thinking · Abliterated · by Lyber" */
function variantLabel(f: VariantFacets | undefined, t: TFunction): string {
  if (!f) return "";
  return [
    f.snapshot,
    f.thinking && t("models.facet.thinking"),
    f.uncensored && t(`models.facet.${f.uncensored}`),
    f.tee && t("models.facet.tee"),
    f.preview && t("models.facet.preview"),
    f.latest && t("models.facet.latest"),
    f.quant,
    ...(f.tags ?? []),
    f.publisher && t("models.facet.by", { publisher: f.publisher }),
  ]
    .filter(Boolean)
    .join(" · ");
}

const LEVELS: ContentFilter[] = ["strict", "mixed", "open"];
const LEVEL_ICON = { strict: Shield, mixed: ShieldHalf, open: ShieldOff };

const LevelIcon = ({ level }: { level: ContentFilter }) => {
  const Icon = LEVEL_ICON[level];
  return <Icon aria-hidden />;
};

/** The explanation of a level; without adult wording while explicit content is hidden. */
function useLevelHint() {
  const { t } = useTranslation();
  const safe = useStudio((s) => s.hideExplicit);
  return (l: ContentFilter) => t(safe ? `models.filterHintSafe.${l}` : `models.filterHint.${l}`);
}

/** Ecru's content-filter level, never guessed: callers render it only when known. */
function FilterBadge({ level }: { level: ContentFilter }) {
  const { t } = useTranslation();
  const hint = useLevelHint();
  return (
    <Tooltip
      content={t("models.filterTitle", { level: t(`models.filter.${level}`), hint: hint(level) })}
    >
      <span className="clabel models-level">
        <LevelIcon level={level} />
        {t(`models.filter.${level}`)}
      </span>
    </Tooltip>
  );
}

/** The card's "Content filter" line: Ecru's level and, for media, which providers filter on top. */
function ContentLine({ e }: { e: ModelEntry }) {
  const { t } = useTranslation();
  const hint = useLevelHint();
  const providers = new Map<string, boolean>();
  for (const o of e.offers)
    if (o.providerFilter !== undefined)
      providers.set(o.providerName, (providers.get(o.providerName) ?? false) || o.providerFilter);
  if (!e.content && !providers.size) return null;
  return (
    <div className="model-sheet-content">
      <div className="t-label">{t("models.contentFilter")}</div>
      <p className="t-meta">
        {e.content ? (
          <>
            <FilterBadge level={e.content} /> {hint(e.content)}
          </>
        ) : (
          <span className="fg-3">{t("models.filterUnknown")}</span>
        )}
      </p>
      {providers.size > 0 && (
        <p className="t-meta fg-3">
          {[...providers]
            .map(([provider, filtered]) =>
              t(filtered ? "models.providerFilter" : "models.noProviderFilter", { provider }),
            )
            .join(" · ")}
        </p>
      )}
      {e.content && <p className="t-meta fg-3">{t("models.filterNoGuarantee")}</p>}
    </div>
  );
}

function Recommended() {
  const { t } = useTranslation();
  return (
    <Tooltip content={t("models.pickedTitle")}>
      <span className="models-pick">
        <Badge tone="info">{t("models.recommended")}</Badge>
      </span>
    </Tooltip>
  );
}

function Caps({ e }: { e: ModelEntry }) {
  const { t } = useTranslation();
  const cap = (on: boolean | null | undefined, label: string, icon: ReactNode) =>
    on ? (
      <span className="mt-cap" role="img" title={label} aria-label={label}>
        {icon}
      </span>
    ) : null;
  return (
    <span className="models-caps mt-caps">
      {!!e.context && (
        <span
          className="t-mono"
          title={t("textModel.contextTitle", { tokens: e.context.toLocaleString("en-US") })}
        >
          {t("textModel.context", { k: Math.round(e.context / 1000) })}
        </span>
      )}
      {cap(e.vision, t("textModel.vision"), <Eye aria-hidden />)}
      {cap(e.reasoning, t("textModel.reasoning"), <Brain aria-hidden />)}
      {cap(e.tools, t("textModel.tools"), <Wrench aria-hidden />)}
    </span>
  );
}

function Row({ e, fav, onOpen }: { e: ModelEntry; fav: boolean; onOpen: () => void }) {
  const { t } = useTranslation();
  const key = (ev: KeyboardEvent) => {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    ev.preventDefault();
    onOpen();
  };
  return (
    <div
      className={cx("models-row", !e.available && "is-unavailable")}
      role="row"
      tabIndex={0}
      aria-label={e.name}
      onClick={onOpen}
      onKeyDown={key}
    >
      <span role="cell">
        <FavoriteToggle e={e} on={fav} all />
      </span>
      <span role="cell" className="models-name">
        <Logo src={makerLogo(e.maker, e.name)} />
        <span className="t-strong models-name-text">{e.name}</span>
        {e.content && <FilterBadge level={e.content} />}
        <VariantMarks e={e} />
        {e.recommended && <Recommended />}
      </span>
      <span role="cell" className="models-maker fg-2">
        {e.maker}
      </span>
      {e.tab === "text" ? (
        <span role="cell">
          <Caps e={e} />
        </span>
      ) : (
        <span
          role="cell"
          className="models-elo t-mono"
          title={
            e.elo
              ? t("models.eloTitle", {
                  board: t(`tasks.${e.elo.board}`),
                  rank: e.elo.rank,
                  total: e.elo.total,
                })
              : undefined
          }
        >
          {e.elo ? (e.elo.upTo ? t("intel.upTo", { value: e.elo.value }) : e.elo.value) : ""}
        </span>
      )}
      <span role="cell" className="models-avail-cell">
        <Availability e={e} short />
      </span>
      <span role="cell" className="models-price t-mono">
        {priceLabel(e, t) ?? ""}
      </span>
    </div>
  );
}

/** Model card: description, tasks, Elo, every offer with its price and whether it is set up. */
export function ModelCard({
  entry: e,
  onClose,
}: {
  entry: ModelEntry | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { favorites } = useModelMarks();
  if (!e) return null;
  const runnable = e.offers.find((o) => o.setUp && o.catalog);
  const plain = e.offers.filter((o) => !o.variant);
  const variants = e.offers.filter((o) => o.variant);
  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && onClose()}
      title={e.name}
      footer={
        <>
          {!e.available && (
            <Button
              variant={e.kind === "text" ? "primary" : "secondary"}
              onClick={() => {
                onClose();
                openSettings("providers");
              }}
            >
              {t("models.setUpProvider")}
            </Button>
          )}
          {e.kind === "media" && (
            <Button
              variant="primary"
              disabled={!runnable}
              onClick={() => {
                if (runnable?.catalog && actions.openInComposer(offerKey(runnable.catalog)))
                  onClose();
                else toast({ tone: "warn", title: t("models.notInComposer") });
              }}
            >
              {t("models.useInComposer")}
            </Button>
          )}
        </>
      }
    >
      <div className="model-sheet">
        <div className="model-sheet-head">
          <Logo src={makerLogo(e.maker, e.name)} className="is-large" />
          <div>
            <p className="t-strong">{e.maker || t("models.unknownMaker")}</p>
            <p className="fg-3 t-meta">{t(`models.tab.${e.tab}`)}</p>
          </div>
          <span className="spacer" />
          {e.recommended && <Recommended />}
          <FavoriteToggle e={e} on={favorites.has(e.key)} />
        </div>
        <p className="model-sheet-desc">
          {e.description ?? t("models.noDescription")}
          {e.description && !e.noted && (
            <span className="fg-3 t-meta">
              {" "}
              {t(e.fromModelsDev ? "models.fromModelsDev" : "models.fromCatalog")}
            </span>
          )}
        </p>
        {e.tasks.length > 0 && (
          <div className="model-sheet-tags">
            {e.tasks.map((k) => (
              <Tag key={k}>{t(`tasks.${k}`)}</Tag>
            ))}
          </div>
        )}
        {e.kind === "text" && <Caps e={e} />}
        <ContentLine e={e} />
        {e.elo && (
          <p className="t-meta">
            <span className="t-mono">
              {t("models.eloLine", {
                value: e.elo.upTo ? t("intel.upTo", { value: e.elo.value }) : e.elo.value,
                board: t(`tasks.${e.elo.board}`),
                rank: e.elo.rank,
                total: e.elo.total,
              })}
            </span>{" "}
            <button
              type="button"
              className="text-link"
              onClick={() => void intelSourceOpen().catch(() => undefined)}
            >
              {t("intel.attribution")}
            </button>
          </p>
        )}
        <div className="t-label">{t("models.offers", { count: plain.length })}</div>
        <ul className="model-sheet-offers">
          {plain.map((o) => (
            <OfferRow key={`${o.provider}:${o.model}`} o={o} />
          ))}
        </ul>
        {variants.length > 0 && (
          <>
            <div className="t-label">{t("models.variants", { count: variants.length })}</div>
            <ul className="model-sheet-offers is-variants">
              {variants.map((o) => (
                <OfferRow
                  key={`${o.provider}:${o.model}`}
                  o={o}
                  label={variantLabel(o.facets, t)}
                  level={o.content !== e.content ? o.content : undefined}
                  star={
                    <FavoriteToggle
                      e={e}
                      variant={o.model}
                      on={favorites.has(variantKey(o.model))}
                    />
                  }
                />
              ))}
            </ul>
          </>
        )}
        <p className="t-meta fg-3 model-sheet-note">{t("models.noGuarantee")}</p>
      </div>
    </Dialog>
  );
}

function OfferRow({
  o,
  label,
  level,
  star,
}: {
  o: Offer;
  label?: string;
  level?: ContentFilter;
  star?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <li>
      {/* No logo still takes its grid cell, else the row shifts. */}
      {providerLogo(o.provider) ? <Logo src={providerLogo(o.provider)} /> : <span />}
      <span className="model-sheet-who">
        {label && (
          <span className="t-strong">
            {label} {level && <FilterBadge level={level} />}
          </span>
        )}
        <span className={label ? "fg-3 t-meta" : "t-strong"}>{o.providerName}</span>
      </span>
      <span className="t-mono fg-3 model-sheet-id" title={o.model}>
        {o.model}
      </span>
      <span className="t-mono">
        {o.price
          ? t(`price.${o.price.unit}`, { price: formatUsd(o.price.usd) })
          : (tokenPrice(o.tokenPrice) ?? "")}
      </span>
      <Badge tone={o.setUp ? "ok" : undefined}>
        {t(o.setUp ? "models.setUp" : "models.notSetUp")}
      </Badge>
      {star ?? <span />}
    </li>
  );
}
