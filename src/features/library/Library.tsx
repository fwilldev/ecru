import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TKey } from "../../i18n";
import {
  Check,
  EyeOff,
  FileArchive,
  FolderPlus,
  Images,
  Search,
  Tag as TagIcon,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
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
  EmptyState,
  Input,
  Kbd,
  ScrollArea,
  Section,
  Select,
  Switch,
  cx,
  toast,
} from "../../components";
import { mediaOf, type Asset } from "../../data/assets";
import { PROVIDERS } from "../../data/catalog";
import { actions, useStudio } from "../../data/store";
import { navigate } from "../../shell/routes";
import { useShortcut } from "../../shortcuts/registry";
import { Inspector } from "../inspector/Inspector";
import { AssetMenuItems } from "../timeline/Timeline";

type Sort = "newest" | "oldest" | "cost";

const toggle = <T,>(list: T[], v: T) =>
  list.includes(v) ? list.filter((x) => x !== v) : [...list, v];

export function LibraryPage() {
  const { t } = useTranslation();
  const assets = useStudio((s) => s.assets);
  const selected = useStudio((s) => s.selected);
  const inspector = useStudio((s) => s.inspector);
  const [query, setQuery] = useState("");
  const [kinds, setKinds] = useState<string[]>([]);
  const [providers, setProviders] = useState<string[]>([]);
  const [content, setContent] = useState<ContentLevel[]>([]);
  const [collection, setCollection] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>("newest");
  const [blur, setBlur] = useState(false);
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [picked, setPicked] = useState<string[]>([]);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [menuTarget, setMenuTarget] = useState<Asset | null>(null);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out = assets.filter(
      (a) =>
        (!kinds.length || kinds.includes(a.kind)) &&
        (!providers.length || providers.includes(a.provider)) &&
        (!content.length || content.includes(a.content)) &&
        (!collection || a.collections.includes(collection)) &&
        (!q || `${a.prompt} ${a.modelName} ${a.tags.join(" ")} ${a.id}`.toLowerCase().includes(q)),
    );
    const by: Record<Sort, (a: Asset, b: Asset) => number> = {
      newest: (a, b) => b.createdAt - a.createdAt,
      oldest: (a, b) => a.createdAt - b.createdAt,
      cost: (a, b) => b.cost - a.cost,
    };
    return out.sort(by[sort]);
  }, [assets, query, kinds, providers, content, collection, sort]);

  const count = (pred: (a: Asset) => boolean) => assets.filter(pred).length;
  const collections = [...new Set(assets.flatMap((a) => a.collections))].sort();
  const pickedSet = new Set(picked);
  const pickedBytes = assets
    .filter((a) => pickedSet.has(a.id))
    .reduce((s, a) => s + a.file.size, 0);

  const step = (dir: -1 | 1) => {
    const i = list.findIndex((a) => a.id === selected);
    const next = list[Math.max(0, Math.min(list.length - 1, i + dir))];
    if (next) actions.select(next.id, true);
  };
  useShortcut("timeline.prev", () => step(-1), inspector);
  useShortcut("timeline.next", () => step(1), inspector);
  useShortcut("asset.close", () => setPicked([]), !inspector && picked.length > 0);

  const click = (e: MouseEvent, a: Asset) => {
    if (e.shiftKey && anchor) {
      const ids = list.map((x) => x.id);
      const [from, to] = [ids.indexOf(anchor), ids.indexOf(a.id)].sort((x, y) => x - y);
      setPicked([...new Set([...picked, ...ids.slice(from, (to ?? 0) + 1)])]);
      return;
    }
    if (e.metaKey || e.ctrlKey || picked.length) {
      setPicked(toggle(picked, a.id));
      setAnchor(a.id);
      return;
    }
    if (blur && a.content === "explicit" && !revealed.has(a.id)) {
      setRevealed(new Set(revealed).add(a.id));
      return;
    }
    actions.select(a.id, true);
  };

  const soon = (key: TKey) =>
    toast({ tone: "info", title: t(key), description: t("prototype.notWired") });

  if (!assets.length) {
    return (
      <div className="page">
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

  return (
    <div className="library">
      <ScrollArea className="lib-side">
        <Section label={t("library.collections")}>
          <div className="facets">
            <button
              type="button"
              className="facet"
              aria-pressed={!collection}
              onClick={() => setCollection(null)}
            >
              <span>{t("library.allAssets")}</span>
              <span className="t-mono">{assets.length}</span>
            </button>
            {collections.map((c) => (
              <button
                key={c}
                type="button"
                className="facet"
                aria-pressed={collection === c}
                onClick={() => setCollection(c)}
              >
                <span>{c}</span>
                <span className="t-mono">{count((a) => a.collections.includes(c))}</span>
              </button>
            ))}
          </div>
        </Section>
        <Section label={t("timeline.filter.kind")}>
          {(["image", "video"] as const).map((k) => (
            <FacetCheck
              key={k}
              checked={kinds.includes(k)}
              onChange={() => setKinds(toggle(kinds, k))}
              label={t(`library.kind.${k}`)}
              n={count((a) => a.kind === k)}
            />
          ))}
        </Section>
        <Section label={t("timeline.filter.provider")}>
          {[...new Set(assets.map((a) => a.provider))].map((p) => (
            <FacetCheck
              key={p}
              checked={providers.includes(p)}
              onChange={() => setProviders(toggle(providers, p))}
              label={PROVIDERS[p] ?? p}
              n={count((a) => a.provider === p)}
            />
          ))}
        </Section>
        <Section label={t("timeline.filter.content")}>
          {(["filtered", "permissive", "explicit"] as const).map((c) => (
            <FacetCheck
              key={c}
              checked={content.includes(c)}
              onChange={() => setContent(toggle(content, c))}
              label={<ContentLabel level={c} />}
              n={count((a) => a.content === c)}
            />
          ))}
        </Section>
      </ScrollArea>

      <div className="lib-main">
        <div className="lib-head">
          <h1 className="t-page">{t("nav.library")}</h1>
          <span className="t-mono fg-3">
            {t("library.count", { n: list.length, total: assets.length })}
          </span>
          <span className="spacer" />
          <Input
            className="lib-search"
            icon={<Search aria-hidden />}
            placeholder={t("library.search")}
            aria-label={t("library.search")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            trailing={
              query && (
                <button
                  type="button"
                  className="input-clear"
                  aria-label={t("library.clearSearch")}
                  onClick={() => setQuery("")}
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
            options={(["newest", "oldest", "cost"] as const).map((s) => ({
              value: s,
              label: t(`library.sortBy.${s}`),
            }))}
          />
          <Switch checked={blur} onCheckedChange={setBlur} label={t("library.blurExplicit")} />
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
              <div className="lib-scroll">
                <div className={cx("masonry", picked.length > 0 && "is-picking")}>
                  {list.map((a) => {
                    const hidden = blur && a.content === "explicit" && !revealed.has(a.id);
                    return (
                      <div
                        key={a.id}
                        className={cx(
                          "tile",
                          pickedSet.has(a.id) && "is-picked",
                          selected === a.id && "is-current",
                          hidden && "is-blurred",
                        )}
                        onClick={(e) => click(e, a)}
                        onContextMenu={() => setMenuTarget(a)}
                      >
                        <div
                          className="tile-media"
                          style={{ aspectRatio: `${a.width} / ${a.height}` }}
                        >
                          {a.status === "done" ? (
                            <img src={mediaOf(a).thumb} alt="" loading="lazy" decoding="async" />
                          ) : (
                            <div className={cx("tile-placeholder", `is-${a.status}`)}>
                              {a.status === "failed" ? <TriangleAlert aria-hidden /> : null}
                              <span className="t-label">
                                {t(a.status === "failed" ? "timeline.failed" : "timeline.running")}
                              </span>
                            </div>
                          )}
                          {hidden && (
                            <span className="tile-reveal t-label">
                              <EyeOff aria-hidden />
                              {t("library.reveal")}
                            </span>
                          )}
                          {a.kind === "video" && a.status === "done" && (
                            <span className="card-badge t-mono">
                              {t("timeline.seconds", { n: a.duration?.toFixed(1) })}
                            </span>
                          )}
                          <button
                            type="button"
                            className="tile-check"
                            role="checkbox"
                            aria-checked={pickedSet.has(a.id)}
                            aria-label={t("library.select", { id: a.id })}
                            onClick={(e) => {
                              e.stopPropagation();
                              setPicked(toggle(picked, a.id));
                              setAnchor(a.id);
                            }}
                          >
                            {pickedSet.has(a.id) && <Check aria-hidden />}
                          </button>
                        </div>
                        <div className="tile-cap">
                          <span className="tile-name">{a.modelName}</span>
                          <span className="t-mono">
                            {a.provider === "local" ? t("timeline.local") : formatUsd(a.cost)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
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
              onClick={() => soon("library.addTags")}
            >
              {t("library.addTags")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={<FolderPlus />}
              onClick={() => soon("library.addToCollection")}
            >
              {t("library.addToCollection")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={<FileArchive />}
              onClick={() => soon("library.exportZip")}
            >
              {t("library.exportZip")}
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
              {t("actions.delete")}
            </Button>
            <span className="tl-sep" />
            <Button size="sm" variant="ghost" onClick={() => setPicked([])}>
              {t("library.clear")}
              <Kbd keys="escape" />
            </Button>
          </div>
        )}

        {inspector && selected && <Inspector list={list} onStep={step} />}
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
