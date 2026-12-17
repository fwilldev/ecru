import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Check,
  CheckCheck,
  FileArchive,
  FolderPlus,
  Images,
  LayoutGrid,
  LocateFixed,
  ListChecks,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Star,
  Tag as TagIcon,
  Trash2,
  TriangleAlert,
  X,
  UserRoundPlus,
} from "lucide-react";
import { characterImages, openAddToCharacter } from "../references/AddToCharacter";
import type { ContentLevel } from "../../catalog/types";
import { formatUsd } from "../../catalog/price";
import {
  Button,
  Checkbox,
  ContentLabel,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  Dialog,
  EmptyState,
  IconButton,
  Input,
  Kbd,
  ScrollArea,
  Section,
  Segmented,
  Select,
  STAGGER_MAX,
  Switch,
  cx,
  useFresh,
  useIndicator,
} from "../../components";
import { ASSETS_MIME, ASSET_MIME, mediaOf, type Asset } from "../../data/assets";
import { PROVIDERS } from "../../data/catalog";
import { SETTING_BLUR_ALL, actions, useStudio } from "../../data/store";
import { assetsSearch, settingSet } from "../../core";
import { inTauri } from "../../shell/window-controls";
import { Reveal } from "./Reveal";
import { navigate } from "../../shell/routes";
import { useShortcut } from "../../shortcuts/registry";
import { Inspector } from "../inspector/Inspector";
import { AssetMenuItems } from "../inspector/AssetMenu";
import { TrashView } from "./Trash";
import {
  EMPTY_FILTER,
  activeFilters,
  counted,
  filterAssets,
  matches,
  parseQuery,
  parseTags,
  type LibraryFilter,
  type ReviewState,
  type Sort,
} from "./filter";
import { gridLayout, inWindow, lassoHits, masonryLayout, range, type Box } from "./layout";
import { Review } from "./Review";
import { onJump } from "../search/search";

const toggle = <T,>(list: T[], v: T) =>
  list.includes(v) ? list.filter((x) => x !== v) : [...list, v];

const REVIEW: ReviewState[] = ["draft", "approved", "rejected"];
const SORTS: Sort[] = ["newest", "oldest", "cost", "rating"];
const TOP_TAGS = 24;

type View = "grid" | "masonry";
const VIEW_KEY = "ecru.library.view";
/** Longer than the intro cascade (--dur-base + 7 × --stagger), so the flag never cuts it off. */
const INTRO_MS = 1000;

function isEditable(t: EventTarget | null) {
  return (
    t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
  );
}

/** `lead`: shown in the Studio instead of the page title (its Timeline/Library switch); the
 * collections sidebar stays on the Library page. */
export function LibraryPage({ lead }: { lead?: ReactNode } = {}) {
  const { t } = useTranslation();
  const assets = useStudio((s) => s.assets);
  const selected = useStudio((s) => s.selected);
  const inspector = useStudio((s) => s.inspector);
  const similar = useStudio((s) => s.similar);
  const projects = useStudio((s) => s.projects);
  const live = useStudio((s) => s.scenario) === "live";
  const blur = useStudio((s) => s.blurAll);
  const revealed = useStudio((s) => s.revealed);
  const [f, setF] = useState<LibraryFilter>(EMPTY_FILTER);
  const patch = (p: Partial<LibraryFilter>) => setF((x) => ({ ...x, ...p }));
  const facetInd = useIndicator<HTMLDivElement>('[aria-pressed="true"]');
  const [sort, setSort] = useState<Sort>("newest");
  const [view, setView] = useState<View>(
    () => (globalThis.localStorage?.getItem(VIEW_KEY) as View | null) ?? "grid",
  );
  const [found, setFound] = useState<{ q: string; ids: Set<string> } | null>(null);
  const hits = found && found.q === parseQuery(f.query).text ? found.ids : null;
  const [picked, setPicked] = useState<string[]>([]);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [menuTarget, setMenuTarget] = useState<Asset | null>(null);
  const [dialog, setDialog] = useState<null | "tags" | "collect" | "newCollection">(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dropping, setDropping] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState<string[] | null>(null);
  const trash = useStudio((s) => s.trash.length);
  const [trashOpen, setTrashOpen] = useState(false);
  const inTrash = trashOpen && !similar;
  const showCollection = (c: string | null) => {
    setTrashOpen(false);
    patch({ collection: c });
  };

  const setBlur = (on: boolean) => {
    void actions.setContentSetting("blurAll", on);
    if (inTauri) void settingSet(SETTING_BLUR_ALL, String(on)).catch(() => undefined);
  };
  const changeView = (v: View) => {
    setView(v);
    globalThis.localStorage?.setItem(VIEW_KEY, v);
  };

  // The router's full-text search (whole words, also review notes) next to the local text match.
  useEffect(() => {
    const q = parseQuery(f.query).text;
    if (!q || !live) return;
    let stale = false;
    const timer = setTimeout(() => {
      assetsSearch(q, null)
        .then((ids) => !stale && setFound({ q, ids: new Set(ids) }))
        .catch(() => undefined);
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [f.query, live]);

  // The global search: show its query, or open one hit (dropping a filter that hides it).
  const [reveal, setReveal] = useState<string | null>(null);
  useEffect(
    () =>
      onJump((jump) => {
        setTrashOpen(false);
        if (similar) actions.clearSimilar();
        if (jump.query !== undefined) setF({ ...EMPTY_FILTER, query: jump.query });
        if (jump.id) {
          const a = assets.find((x) => x.id === jump.id);
          if (jump.query === undefined && a && !matches(a, f, hits)) setF(EMPTY_FILTER);
          actions.select(jump.id, true);
          setReveal(jump.id);
        }
      }),
    [assets, f, hits, similar],
  );

  const list = useMemo(
    () => filterAssets(assets, f, sort, hits, similar?.ids ?? null),
    [assets, f, sort, hits, similar],
  );
  const listIds = useMemo(() => list.map((a) => a.id), [list]);

  const collections = useMemo(
    () =>
      [...new Set([...projects.map((p) => p.name), ...assets.flatMap((a) => a.collections)])].sort(
        (a, b) => a.localeCompare(b),
      ),
    [projects, assets],
  );
  const facets = useMemo(
    () => ({
      providers: counted(assets.map((a) => a.provider)),
      models: counted(assets.map((a) => a.modelName)).slice(0, 12),
      tags: counted(assets.flatMap((a) => a.tags)).slice(0, TOP_TAGS),
    }),
    [assets],
  );
  const count = (pred: (a: Asset) => boolean) => assets.filter(pred).length;
  const pickedSet = new Set(picked);
  const pickedBytes = assets
    .filter((a) => pickedSet.has(a.id))
    .reduce((s, a) => s + a.file.size, 0);
  const pickedDone = picked.filter((id) => assets.find((a) => a.id === id)?.status === "done");

  const step = (dir: -1 | 1) => {
    const i = list.findIndex((a) => a.id === selected);
    const next = list[Math.max(0, Math.min(list.length - 1, i + dir))];
    if (next) actions.select(next.id, true);
  };
  useShortcut("timeline.prev", () => step(-1), inspector && !reviewing);
  useShortcut("timeline.next", () => step(1), inspector && !reviewing);
  useShortcut("asset.close", () => setPicked([]), !inspector && !reviewing && picked.length > 0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (reviewing || inspector || isEditable(e.target)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setPicked(listIds);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [listIds, reviewing, inspector]);

  const click = (e: MouseEvent, a: Asset) => {
    if (e.shiftKey && anchor) {
      setPicked([...new Set([...picked, ...range(listIds, anchor, a.id)])]);
      return;
    }
    if (e.metaKey || e.ctrlKey || picked.length) {
      setPicked(toggle(picked, a.id));
      setAnchor(a.id);
      return;
    }
    setAnchor(a.id);
    actions.select(a.id, true);
  };

  if (!assets.length && !trash) {
    return (
      <div className="page">
        {lead && <div className="lib-head">{lead}</div>}
        <div className="page-body">
          <EmptyState
            icon={<Images />}
            title={t("library.emptyTitle")}
            body={t("library.emptyBody")}
            actions={<Button onClick={() => navigate("studio")}>{t("common.openStudio")}</Button>}
          />
        </div>
      </div>
    );
  }

  const filters = activeFilters(f);
  const similarTo = similar ? assets.find((a) => a.id === similar.to) : undefined;

  return (
    <div className={cx("library", lead != null && "is-embedded")}>
      <ScrollArea className="lib-side">
        <Section
          label={t("library.collections")}
          aux={
            <IconButton
              size="sm"
              label={t("library.newCollection")}
              icon={<Plus />}
              onClick={() => setDialog("newCollection")}
            />
          }
        >
          <div ref={facetInd} className="facets ind ind-fill">
            <button
              type="button"
              className="facet"
              aria-pressed={!f.collection && !inTrash}
              onClick={() => showCollection(null)}
            >
              <span>{t("library.allAssets")}</span>
              <span className="t-mono">{assets.length}</span>
            </button>
            {collections.map((c) => (
              <ContextMenu key={c}>
                <ContextMenuTrigger asChild>
                  <button
                    type="button"
                    className="facet"
                    aria-pressed={f.collection === c && !inTrash}
                    onClick={() => showCollection(f.collection === c && !inTrash ? null : c)}
                  >
                    <span className="facet-name">{c}</span>
                    <span className="t-mono">{count((a) => a.collections.includes(c))}</span>
                  </button>
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <ContextMenuItem icon={<Pencil />} onSelect={() => setRenaming(c)}>
                    {t("library.renameCollection")}
                  </ContextMenuItem>
                  <ContextMenuItem
                    icon={<ListChecks />}
                    onSelect={() =>
                      setReviewing(
                        assets
                          .filter((a) => a.collections.includes(c) && a.status === "done")
                          .map((a) => a.id),
                      )
                    }
                  >
                    {t("review.start")}
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem icon={<Trash2 />} danger onSelect={() => setDropping(c)}>
                    {t("library.deleteCollection")}
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            ))}
            <button
              type="button"
              className="facet"
              aria-pressed={inTrash}
              onClick={() => setTrashOpen(true)}
            >
              <span className="facet-name">
                <Trash2 aria-hidden />
                {t("trash.title")}
              </span>
              <span className="t-mono">{trash}</span>
            </button>
          </div>
        </Section>
        <Section label={t("timeline.filter.kind")}>
          {(["image", "video"] as const).map((k) => (
            <FacetCheck
              key={k}
              checked={f.kinds.includes(k)}
              onChange={() => patch({ kinds: toggle(f.kinds, k) })}
              label={t(`library.kind.${k}`)}
              n={count((a) => a.kind === k)}
            />
          ))}
        </Section>
        <Section label={t("review.title")}>
          {REVIEW.map((r) => (
            <FacetCheck
              key={r}
              checked={f.review.includes(r)}
              onChange={() => patch({ review: toggle(f.review, r) })}
              label={t(`review.status.${r}`)}
              n={count((a) => (a.reviewStatus ?? "draft") === r)}
            />
          ))}
          <div className="facet-row">
            <span className="t-meta fg-2">{t("library.minRating")}</span>
            <Select
              compact
              aria-label={t("library.minRating")}
              value={String(f.minRating)}
              onValueChange={(v) => patch({ minRating: Number(v) })}
              options={[0, 1, 2, 3, 4, 5].map((n) => ({
                value: String(n),
                label: n ? t("library.stars", { count: n }) : t("library.anyRating"),
              }))}
            />
          </div>
        </Section>
        <Section label={t("timeline.filter.provider")}>
          {facets.providers.map(([p, n]) => (
            <FacetCheck
              key={p}
              checked={f.providers.includes(p)}
              onChange={() => patch({ providers: toggle(f.providers, p) })}
              label={PROVIDERS[p] ?? p}
              n={n}
            />
          ))}
        </Section>
        <Section label={t("timeline.filter.model")} collapsible defaultOpen={false}>
          {facets.models.map(([m, n]) => (
            <FacetCheck
              key={m}
              checked={f.models.includes(m)}
              onChange={() => patch({ models: toggle(f.models, m) })}
              label={m}
              n={n}
            />
          ))}
        </Section>
        <Section label={t("timeline.filter.content")}>
          {(["filtered", "permissive", "explicit"] as ContentLevel[]).map((c) => (
            <FacetCheck
              key={c}
              checked={f.content.includes(c)}
              onChange={() => patch({ content: toggle(f.content, c) })}
              label={<ContentLabel level={c} />}
              n={count((a) => a.content === c)}
            />
          ))}
        </Section>
        {facets.tags.length > 0 && (
          <Section label={t("library.tags")}>
            <div className="chips">
              {facets.tags.map(([tag, n]) => (
                <button
                  key={tag}
                  type="button"
                  className="chip"
                  aria-pressed={f.tags.includes(tag)}
                  onClick={() => patch({ tags: toggle(f.tags, tag) })}
                >
                  {tag}
                  <span className="t-mono fg-3">{n}</span>
                </button>
              ))}
            </div>
          </Section>
        )}
        <Section label={t("library.date")}>
          <div className="date-range">
            <input
              type="date"
              className="input-native"
              aria-label={t("library.from")}
              value={f.from}
              onChange={(e) => patch({ from: e.target.value })}
            />
            <input
              type="date"
              className="input-native"
              aria-label={t("library.to")}
              value={f.to}
              onChange={(e) => patch({ to: e.target.value })}
            />
          </div>
        </Section>
        {filters > 0 && (
          <div className="lib-side-foot">
            <Button
              size="sm"
              variant="ghost"
              icon={<X />}
              onClick={() => setF({ ...f, ...EMPTY_FILTER, query: f.query })}
            >
              {t("library.clearFilters", { count: filters })}
            </Button>
          </div>
        )}
      </ScrollArea>

      {inTrash ? (
        <div className="lib-main">
          <TrashView />
        </div>
      ) : (
        <div className="lib-main">
          <div className="lib-head">
            {lead ?? <h1 className="t-page">{t("nav.library")}</h1>}
            <span className="t-mono fg-3">
              {t("library.count", { n: list.length, total: assets.length })}
            </span>
            {similar && (
              <span className="chip is-active">
                <Sparkles aria-hidden />
                {t(similar.source === "router" ? "library.similarTo" : "library.similarToLocal", {
                  name: similarTo?.modelName ?? similar.to,
                })}
                <button
                  type="button"
                  className="input-clear"
                  aria-label={t("library.clearSimilar")}
                  onClick={actions.clearSimilar}
                >
                  <X aria-hidden />
                </button>
              </span>
            )}
            <span className="spacer" />
            <Input
              className="lib-search"
              icon={<Search aria-hidden />}
              placeholder={t("library.search")}
              aria-label={t("library.search")}
              value={f.query}
              onChange={(e) => patch({ query: e.target.value })}
              trailing={
                f.query && (
                  <button
                    type="button"
                    className="input-clear"
                    aria-label={t("library.clearSearch")}
                    onClick={() => patch({ query: "" })}
                  >
                    <X aria-hidden />
                  </button>
                )
              }
            />
            <Select
              compact
              aria-label={t("library.sort")}
              value={sort}
              onValueChange={(v) => setSort(v as Sort)}
              options={SORTS.map((s) => ({ value: s, label: t(`library.sortBy.${s}`) }))}
            />
            <Segmented
              aria-label={t("library.view")}
              value={view}
              onValueChange={(v) => v && changeView(v as View)}
              options={[
                { value: "grid", label: t("library.grid") },
                { value: "masonry", label: t("library.masonry") },
              ]}
            />
            <IconButton
              label={t("library.selectAll")}
              icon={<CheckCheck />}
              onClick={() => setPicked(listIds)}
            />
            <Button
              size="sm"
              variant="ghost"
              icon={<ListChecks />}
              disabled={!list.some((a) => a.status === "done")}
              onClick={() =>
                setReviewing(
                  pickedDone.length
                    ? pickedDone
                    : list.filter((a) => a.status === "done").map((a) => a.id),
                )
              }
            >
              {t("review.start")}
            </Button>
            <Switch checked={blur} onCheckedChange={setBlur} label={t("library.blurAll")} />
          </div>

          {list.length === 0 ? (
            <div className="page-body">
              <EmptyState
                compact
                icon={<Search />}
                title={t("library.noMatchTitle")}
                body={t("library.noMatchBody")}
              />
            </div>
          ) : (
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <VirtualTiles
                  items={list}
                  reveal={reveal}
                  masonry={view === "masonry"}
                  onLasso={(ids, add) => setPicked(add ? [...new Set([...picked, ...ids])] : ids)}
                  className={cx("lib-scroll", picked.length > 0 && "is-picking")}
                  render={(a) => (
                    <Tile
                      a={a}
                      picked={pickedSet.has(a.id)}
                      current={selected === a.id}
                      hidden={blur && a.status === "done" && !revealed.has(a.id)}
                      onClick={(e) => click(e, a)}
                      onMenu={() => setMenuTarget(a)}
                      dragIds={
                        a.status !== "done"
                          ? null
                          : pickedSet.has(a.id)
                            ? pickedDone
                            : selected === a.id
                              ? [a.id]
                              : null
                      }
                      onCheck={() => {
                        setPicked(toggle(picked, a.id));
                        setAnchor(a.id);
                      }}
                    />
                  )}
                />
              </ContextMenuTrigger>
              <ContextMenuContent>
                {menuTarget && (
                  <AssetMenuItems
                    asset={menuTarget}
                    Item={ContextMenuItem}
                    Separator={ContextMenuSeparator}
                  />
                )}
              </ContextMenuContent>
            </ContextMenu>
          )}

          {picked.length > 0 && (
            <div className="selbar" role="toolbar" aria-label={t("library.bulk")}>
              <span className="t-label">{t("library.selected", { count: picked.length })}</span>
              <span className="t-mono fg-3">
                {t("library.size", { mb: (pickedBytes / 1e6).toFixed(1) })}
              </span>
              <span className="tl-sep" />
              <Button
                size="sm"
                variant="ghost"
                icon={<TagIcon />}
                onClick={() => setDialog("tags")}
              >
                {t("library.addTags")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<FolderPlus />}
                disabled={!pickedDone.length}
                onClick={() => setDialog("collect")}
              >
                {t("library.addToCollection")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<UserRoundPlus />}
                disabled={!characterImages(picked).length}
                onClick={() => openAddToCharacter(picked)}
              >
                {t("characters.addToCharacter")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<FileArchive />}
                disabled={!pickedDone.length}
                onClick={() => void actions.exportZip(pickedDone)}
              >
                {t("library.exportZip")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<Star />}
                disabled={!pickedDone.length}
                onClick={() => setReviewing(pickedDone)}
              >
                {t("review.start")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="is-danger"
                icon={<Trash2 />}
                onClick={() => {
                  actions.remove(picked);
                  setPicked([]);
                }}
              >
                {t("actions.deleteAsk")}
              </Button>
              <span className="tl-sep" />
              <Button size="sm" variant="ghost" onClick={() => setPicked([])}>
                {t("library.clear")}
                <Kbd keys="escape" />
              </Button>
            </div>
          )}

          {inspector && selected && !reviewing && <Inspector list={list} onStep={step} />}
          {reviewing && reviewing.length > 0 && (
            <Review ids={reviewing} onClose={() => setReviewing(null)} />
          )}
        </div>
      )}

      {dialog === "tags" && (
        <TagDialog
          open
          onOpenChange={(o) => !o && setDialog(null)}
          assets={assets.filter((a) => pickedSet.has(a.id))}
          onApply={(add, remove) => {
            void actions.tagMany(pickedDone, add, remove);
            setDialog(null);
          }}
        />
      )}
      {(dialog === "collect" || dialog === "newCollection") && (
        <NameDialog
          open
          onOpenChange={(o) => !o && setDialog(null)}
          title={t(dialog === "collect" ? "library.addToCollection" : "library.newCollection")}
          description={
            dialog === "collect"
              ? t("library.collectBody", { count: pickedDone.length })
              : t("library.newCollectionBody")
          }
          suggestions={collections}
          submit={t(dialog === "collect" ? "library.add" : "library.create")}
          onSubmit={(name) => {
            if (dialog === "collect" || pickedDone.length)
              void actions.collect(pickedDone, name, true);
            else void actions.createProject(name);
            setDialog(null);
          }}
        />
      )}
      {renaming !== null && (
        <NameDialog
          open
          onOpenChange={(o) => !o && setRenaming(null)}
          title={t("library.renameCollection")}
          description={t("library.renameBody")}
          initial={renaming ?? ""}
          submit={t("library.rename")}
          onSubmit={(name) => {
            if (renaming) void actions.renameCollection(renaming, name);
            setRenaming(null);
          }}
        />
      )}
      <Confirm
        open={dropping !== null}
        onOpenChange={(o) => !o && setDropping(null)}
        title={t("library.deleteCollectionTitle", { name: dropping ?? "" })}
        body={t("library.deleteCollectionBody")}
        confirm={t("library.deleteCollection")}
        onConfirm={() => {
          if (dropping) void actions.deleteCollection(dropping);
          if (f.collection === dropping) patch({ collection: null });
          setDropping(null);
        }}
      />
    </div>
  );
}

/** Marks the image as loading until it decodes, so its tile shows the shimmer meanwhile. */
function TileImg({ src }: { src: string }) {
  const [loading, setLoading] = useState(true);
  const done = () => setLoading(false);
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      data-loading={loading || undefined}
      onLoad={done}
      onError={done}
    />
  );
}

function Tile({
  a,
  picked,
  current,
  hidden,
  onClick,
  onMenu,
  onCheck,
  dragIds,
}: {
  a: Asset;
  picked: boolean;
  current: boolean;
  hidden: boolean;
  onClick: (e: MouseEvent) => void;
  onMenu: () => void;
  onCheck: () => void;
  /** Ids this tile drags (into Composer slots, character images); null: not draggable. */
  dragIds: string[] | null;
}) {
  const { t } = useTranslation();
  const thumb = mediaOf(a).thumb;
  const fresh = useFresh(a.createdAt);
  return (
    <div
      className={cx(
        "tile",
        picked && "is-picked",
        current && "is-current",
        hidden && "is-blurred",
        fresh && "is-new",
      )}
      data-tile={a.id}
      onClick={onClick}
      onContextMenu={onMenu}
      draggable={!!dragIds}
      onDragStart={(e) => {
        if (!dragIds) return;
        e.dataTransfer.setData(ASSET_MIME, a.id);
        e.dataTransfer.setData(ASSETS_MIME, JSON.stringify(dragIds));
        e.dataTransfer.effectAllowed = "copy";
      }}
    >
      <div className="tile-media">
        {a.status === "done" && thumb ? (
          <TileImg src={thumb} />
        ) : (
          <div className={cx("tile-placeholder", `is-${a.status}`)}>
            {a.status === "failed" ? <TriangleAlert aria-hidden /> : null}
            <span className="t-label">
              {t(
                a.status === "failed"
                  ? "timeline.failed"
                  : a.status === "running"
                    ? "timeline.running"
                    : "composer.video",
              )}
            </span>
          </div>
        )}
        {a.status === "done" && <Reveal id={a.id} />}
        {a.kind === "video" && a.status === "done" && (
          <span className="card-badge t-mono">
            {t("timeline.seconds", { n: a.duration?.toFixed(1) })}
          </span>
        )}
        {a.reviewStatus && a.reviewStatus !== "draft" && (
          <span className={cx("tile-review t-label", `is-${a.reviewStatus}`)}>
            {t(`review.status.${a.reviewStatus}`)}
          </span>
        )}
        {a.status === "done" && (
          <button
            type="button"
            className="tile-open"
            aria-label={t("actions.openInStudio")}
            title={t("actions.openInStudio")}
            onClick={(e) => {
              e.stopPropagation();
              void actions.openInStudio(a.id);
            }}
          >
            <LocateFixed aria-hidden />
          </button>
        )}
        <button
          type="button"
          className="tile-check"
          role="checkbox"
          aria-checked={picked}
          aria-label={t("library.select", { id: a.id })}
          onClick={(e) => {
            e.stopPropagation();
            onCheck();
          }}
        >
          {picked && <Check aria-hidden />}
        </button>
      </div>
      <div className="tile-cap">
        <span className="tile-name">{a.modelName}</span>
        {a.rating > 0 && (
          <span className="t-mono">{t("library.ratingShort", { n: a.rating })}</span>
        )}
        <span className="t-mono">
          {a.provider === "local" ? t("timeline.local") : formatUsd(a.cost)}
        </span>
      </div>
    </div>
  );
}

/**
 * Tiles positioned from `layout.ts`; only those inside the scroll window (plus a screen of overscan)
 * are mounted, so thousands of assets cost a few dozen DOM nodes and thumbnails off-screen are
 * released. Dragging on the empty area draws a lasso that selects by geometry.
 */
function VirtualTiles({
  items,
  masonry,
  render,
  onLasso,
  className,
  reveal,
}: {
  items: Asset[];
  /** Scrolls this asset into the middle once it is laid out. */
  reveal?: string | null;
  masonry: boolean;
  render: (item: Asset) => ReactNode;
  onLasso: (ids: string[], add: boolean) => void;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0, top: 0 });
  const [lasso, setLasso] = useState<null | {
    a: { x: number; y: number };
    b: { x: number; y: number };
  }>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() =>
      setBox((b) => ({ ...b, w: el.clientWidth, h: el.clientHeight })),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const layout = useMemo(
    () =>
      masonry
        ? masonryLayout(
            items.map((a) => a.aspect ?? (a.width && a.height ? a.width / a.height : 1)),
            box.w,
          )
        : gridLayout(items.length, box.w),
    [items, masonry, box.w],
  );
  const revealed = useRef<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!reveal || revealed.current === reveal || !el || !box.w) return;
    const b = layout.boxes[items.findIndex((a) => a.id === reveal)];
    if (!b) return;
    revealed.current = reveal;
    el.scrollTop = Math.max(0, b.y - (box.h - b.h) / 2);
  }, [reveal, layout, items, box.w, box.h]);
  const shown = box.w ? inWindow(layout.boxes, box.top - box.h, box.top + box.h * 2) : [];
  // Stagger only the first tiles of the initial mount; tiles recycled while scrolling never animate.
  const [intro, setIntro] = useState(true);
  const ready = box.w > 0;
  useEffect(() => {
    if (!ready) return;
    const id = setTimeout(() => setIntro(false), INTRO_MS);
    return () => clearTimeout(id);
  }, [ready]);

  const point = (e: { clientX: number; clientY: number }) => {
    const el = ref.current;
    const r = el?.getBoundingClientRect();
    return { x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0) + (el?.scrollTop ?? 0) };
  };
  // A drag of more than a few pixels is a lasso, wherever it starts; the click it ends with is dropped.
  // Selected tiles are draggable (native drag and drop) instead: the lasso starts anywhere else.
  const dragged = useRef(false);
  const down = (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, input, [draggable='true']"))
      return;
    const start = point(e);
    const add = e.shiftKey || e.metaKey || e.ctrlKey;
    dragged.current = false;
    const far = (p: { x: number; y: number }) =>
      Math.abs(p.x - start.x) + Math.abs(p.y - start.y) >= 6;
    const move = (ev: globalThis.MouseEvent) => {
      const p = point(ev);
      if (!dragged.current && !far(p)) return;
      dragged.current = true;
      setLasso({ a: start, b: p });
    };
    const up = (ev: globalThis.MouseEvent) => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      setLasso(null);
      if (!dragged.current) return;
      onLasso(
        lassoHits(layout.boxes, start, point(ev)).flatMap((i) => items[i]?.id ?? []),
        add,
      );
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  return (
    <div
      ref={ref}
      className={className}
      onMouseDown={down}
      onClickCapture={(e) => {
        if (dragged.current) {
          e.stopPropagation();
          dragged.current = false;
        }
      }}
      onScroll={(e) => {
        const top = e.currentTarget.scrollTop;
        setBox((b) => (Math.abs(b.top - top) < b.h / 4 ? b : { ...b, top }));
      }}
    >
      <div className="vgrid" style={{ height: layout.height }}>
        {shown.map((i, n) => {
          const item = items[i];
          const b: Box | undefined = layout.boxes[i];
          if (!item || !b) return null;
          const enter = intro && n < STAGGER_MAX;
          return (
            <div
              key={item.id}
              className={cx("vgrid-cell", enter && "is-enter")}
              style={{
                width: b.w,
                height: b.h,
                transform: `translate(${b.x}px, ${b.y}px)`,
                ...(enter && ({ "--i": n } as CSSProperties)),
              }}
            >
              {render(item)}
            </div>
          );
        })}
        {lasso && (
          <div
            className="lasso"
            style={{
              left: Math.min(lasso.a.x, lasso.b.x),
              top: Math.min(lasso.a.y, lasso.b.y),
              width: Math.abs(lasso.a.x - lasso.b.x),
              height: Math.abs(lasso.a.y - lasso.b.y),
            }}
          />
        )}
      </div>
    </div>
  );
}

function FacetCheck({
  checked,
  onChange,
  label,
  n,
}: {
  checked: boolean;
  onChange: () => void;
  label: ReactNode;
  n: number;
}) {
  return (
    <div className="facet-check">
      <Checkbox checked={checked} onCheckedChange={onChange} label={label} />
      <span className="t-mono fg-3">{n}</span>
    </div>
  );
}

/** The tag dialog of the asset context menus ("Tags…"). */
export function TagsHost() {
  const ids = useStudio((s) => s.tagging);
  const assets = useStudio((s) => s.assets);
  if (!ids) return null;
  return (
    <TagDialog
      open
      onOpenChange={(o) => !o && actions.closeTags()}
      assets={assets.filter((a) => ids.includes(a.id))}
      onApply={(add, remove) => {
        void actions.tagMany(ids, add, remove);
        actions.closeTags();
      }}
    />
  );
}

function TagDialog({
  open,
  onOpenChange,
  assets,
  onApply,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  assets: Asset[];
  onApply: (add: string[], remove: string[]) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [remove, setRemove] = useState<string[]>([]);
  const present = counted(assets.flatMap((a) => a.tags));
  const add = parseTags(text);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("library.addTags")}
      description={t("library.tagsBody", { count: assets.length })}
      footer={
        <Button disabled={!add.length && !remove.length} onClick={() => onApply(add, remove)}>
          {t("library.apply")}
        </Button>
      }
    >
      <Input
        autoFocus
        aria-label={t("library.addTags")}
        placeholder={t("library.tagsPlaceholder")}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (add.length || remove.length)) onApply(add, remove);
        }}
      />
      {present.length > 0 && (
        <>
          <p className="t-meta fg-3">{t("library.removeTags")}</p>
          <div className="chips">
            {present.map(([tag, n]) => (
              <button
                key={tag}
                type="button"
                className={cx("chip", remove.includes(tag) && "is-struck")}
                aria-pressed={remove.includes(tag)}
                onClick={() => setRemove(toggle(remove, tag))}
              >
                {tag}
                <span className="t-mono fg-3">{n}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </Dialog>
  );
}

function NameDialog({
  open,
  onOpenChange,
  title,
  description,
  initial = "",
  suggestions = [],
  submit,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description: string;
  initial?: string;
  suggestions?: string[];
  submit: string;
  onSubmit: (name: string) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial);
  const ok = name.trim().length > 0 && name.trim().length <= 80;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      footer={
        <Button disabled={!ok} onClick={() => onSubmit(name.trim())}>
          {submit}
        </Button>
      }
    >
      <Input
        autoFocus
        aria-label={t("library.collectionName")}
        placeholder={t("library.collectionName")}
        value={name}
        maxLength={80}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && ok) onSubmit(name.trim());
        }}
      />
      {suggestions.length > 0 && (
        <div className="chips">
          {suggestions.map((s) => (
            <button key={s} type="button" className="chip" onClick={() => onSubmit(s)}>
              <LayoutGrid aria-hidden />
              {s}
            </button>
          ))}
        </div>
      )}
    </Dialog>
  );
}

export function Confirm({
  open,
  onOpenChange,
  title,
  body,
  confirm,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  body: string;
  confirm: string;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={body}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="danger" onClick={onConfirm}>
            {confirm}
          </Button>
        </>
      }
    />
  );
}
