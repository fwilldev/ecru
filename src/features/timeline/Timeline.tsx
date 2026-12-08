import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import type { TKey } from "../../i18n";
import {
  Ban,
  ChevronDown,
  Clapperboard,
  Copy,
  Download,
  Eraser,
  Film,
  FoldHorizontal,
  FolderOpen,
  ImagePlus,
  Maximize,
  Maximize2,
  Minus,
  PanelLeftOpen,
  Plus,
  RotateCw,
  Scan,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Spline,
  Trash2,
  TriangleAlert,
  UnfoldHorizontal,
  Wrench,
  UserRoundPlus,
} from "lucide-react";
import { openAddToCharacter } from "../references/AddToCharacter";
import {
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewportStore,
  type Edge,
  type ViewportStore,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import type { ContentLevel } from "../../catalog/types";
import {
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  EmptyState,
  IconButton,
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuTrigger,
  Switch,
  cx,
  toast,
} from "../../components";
import { formatUsd } from "../../catalog/price";
import type { Asset } from "../../data/assets";
import { PROVIDERS } from "../../data/catalog";
import { assetReveal } from "../../core";
import { actions, findAsset, useStudio } from "../../data/store";
import { useShortcut } from "../../shortcuts/registry";
import { Inspector } from "../inspector/Inspector";
import { openEditor } from "../editor/Editor";
import { studioView } from "../studio/view";
import {
  CARD_H,
  LANE_H,
  MAX_TIME_SCALE,
  MIN_TIME_SCALE,
  THUMB_H,
  clampTimeScale,
  layoutTimeline,
  lineageOf,
  remapX,
  timeToX,
  type Layout,
} from "./layout";
import {
  LOD_AGGREGATE,
  MAX_ZOOM,
  MIN_ZOOM,
  cull,
  fitViewport,
  modeOf,
  renderRect,
  xsOf,
  type Viewport,
} from "./lod";
import { ClusterCanvas, MiniOverview, zoomInAt } from "./overview";
import { edgeTypes, lodOf, nodeTypes, type AssetNode, type ThreadEdgeData } from "./nodes";

const AXIS_H = 28;
const GUTTER_W = 48;

interface Filters {
  kind: string[];
  model: string[];
  provider: string[];
  content: ContentLevel[];
}
const NO_FILTERS: Filters = { kind: [], model: [], provider: [], content: [] };

// Reuse node objects for unchanged assets so React Flow only re-renders what moved or changed.
const nodeCache = new WeakMap<Asset, AssetNode>();

const pass = (list: string[], v: string) => !list.length || list.includes(v);

// ponytail: per-project time scale in localStorage, like the composer panel state, until app.db holds UI state.
const scaleKey = (project: string | null) => `ecru.timeScale.${project ?? ""}`;
const readScale = (key: string) => clampTimeScale(Number(localStorage.getItem(key) ?? 1));
/** Buttons and keys step along powers of √2, so stepping back always lands on 1× again. */
const stepScale = (v: number, dir: -1 | 1) => 2 ** ((Math.round(Math.log2(v) * 2) + dir) / 2);

export function Timeline({
  composerOpen,
  onOpenComposer,
}: {
  composerOpen: boolean;
  onOpenComposer: () => void;
}) {
  return (
    <ReactFlowProvider>
      <TimelineInner composerOpen={composerOpen} onOpenComposer={onOpenComposer} />
    </ReactFlowProvider>
  );
}

function TimelineInner({
  composerOpen,
  onOpenComposer,
}: {
  composerOpen: boolean;
  onOpenComposer: () => void;
}) {
  const { t } = useTranslation();
  const scenario = useStudio((s) => s.scenario);
  const library = useStudio((s) => s.library);
  const assets = useStudio((s) => s.assets);
  const selected = useStudio((s) => s.selected);
  const inspector = useStudio((s) => s.inspector);
  const project = useStudio((s) => s.project);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [lineageOnly, setLineageOnly] = useState(false);
  const [legend, setLegend] = useState(true);
  const [hover, setHover] = useState<string | null>(null);
  const [menuTarget, setMenuTarget] = useState<string | null>(null);
  const rf = useReactFlow<AssetNode, Edge>();
  const view = useRef<HTMLDivElement>(null);
  const size = useSize(view);

  const visible = useMemo(() => {
    let list = assets.filter(
      (a) =>
        pass(filters.kind, a.kind) &&
        pass(filters.model, a.modelName) &&
        pass(filters.provider, a.provider) &&
        pass(filters.content, a.content),
    );
    if (lineageOnly && selected) {
      const keep = lineageOf(selected, assets);
      list = list.filter((a) => keep.has(a.id));
    }
    return list;
  }, [assets, filters, lineageOnly, selected]);

  // Finished jobs and edits replace asset objects; only re-layout when the set of assets changes.
  const structure = useMemo(() => visible.map((a) => a.id).join(), [visible]);
  const storeKey = scaleKey(project);
  const [scaleState, setScaleState] = useState<{ key: string; value: number }>();
  const timeScale = useMemo(
    () => (scaleState?.key === storeKey ? scaleState.value : readScale(storeKey)),
    [scaleState, storeKey],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const layout = useMemo(() => layoutTimeline(visible, timeScale), [structure, timeScale]);
  const ordered = useMemo(() => {
    const byId = new Map(visible.map((a) => [a.id, a]));
    return layout.order.map((id) => byId.get(id)).filter((a): a is Asset => !!a);
  }, [visible, layout]);

  const xs = useMemo(() => xsOf(layout), [layout]);
  const viewW = Math.max(1, size.w - GUTTER_W);
  const viewH = Math.max(1, size.h - AXIS_H);
  // Re-renders only when the snapped render rectangle or the LOD side changes, not on every pan frame.
  const rectKey = useViewportStore(
    useCallback(
      (st: ViewportStore) => {
        const [x, y, zoom] = st.transform;
        const r = renderRect({ x, y, zoom }, viewW, viewH);
        return `${r.x0}|${r.y0}|${r.x1}|${r.y1}|${zoom < LOD_AGGREGATE ? "a" : "n"}`;
      },
      [viewW, viewH],
    ),
  );
  const culled = useMemo(() => {
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = rectKey.split("|").map(Number);
    const ids = cull(layout, xs, { x0, y0, x1, y1 });
    const aggregate = rectKey.endsWith("a") || modeOf(1, ids.length) === "aggregate";
    return { ids: aggregate ? [] : ids, aggregate };
  }, [rectKey, layout, xs]);
  const shown = useMemo(() => new Set(culled.ids), [culled]);

  const baseNodes = useMemo(
    () =>
      ordered.map((a) => {
        const p = layout.placed.get(a.id);
        const x = p?.x ?? 0;
        const y = p?.y ?? 0;
        const prev = nodeCache.get(a);
        if (prev && prev.position.x === x && prev.position.y === y) return prev;
        const node: AssetNode = {
          id: a.id,
          type: "asset",
          position: { x, y },
          data: { asset: a },
          width: p?.w,
          height: CARD_H,
          draggable: false,
          connectable: false,
          selectable: false,
        };
        nodeCache.set(a, node);
        return node;
      }),
    [ordered, layout],
  );
  const nodes = useMemo(
    () =>
      baseNodes
        .filter((n) => shown.has(n.id))
        .map((n) => (n.id === selected ? { ...n, selected: true } : n)),
    [baseNodes, selected, shown],
  );
  const edges = useMemo<Edge<ThreadEdgeData>[]>(
    () =>
      layout.threads
        .filter((th) => shown.has(th.source) && shown.has(th.target))
        .map((th) => ({
          id: th.id,
          source: th.source,
          target: th.target,
          type: "thread",
          data: { role: th.role },
          selectable: false,
          focusable: false,
        })),
    [layout, shown],
  );

  // Hover lights the full lineage and dims the rest; selection lights its threads only.
  const highlight = useMemo(() => {
    const focus = hover ?? selected;
    if (!focus || !visible.some((a) => a.id === focus)) return "";
    const lit = lineageOf(focus, visible);
    const ids = [...lit].map((id) => `"${id}"`);
    const cards = ids.map((id) => `.tl-view [data-asset=${id}]`).join(",");
    const threads = layout.threads
      .filter((th) => lit.has(th.source) && lit.has(th.target))
      .map((th) => `.tl-view .thread[data-s="${th.source}"][data-t="${th.target}"]`)
      .join(",");
    let css = threads
      ? `${threads}{stroke-opacity:1;stroke-width:1.5;marker-end:url(#tl-arrow-hi)}`
      : "";
    if (hover) css += `.tl-view.is-hovering .card{opacity:.35}${cards}{opacity:1 !important}`;
    return css;
  }, [hover, selected, visible, layout]);

  const centerOn = useCallback(
    (id: string) => {
      const p = layout.placed.get(id);
      const el = view.current;
      if (!p || !el) return;
      const { x, y, zoom } = rf.getViewport();
      const sx = p.x * zoom + x;
      const sy = p.y * zoom + y;
      const W = el.clientWidth - GUTTER_W;
      const H = el.clientHeight - AXIS_H;
      if (sx < 24 || sy < 24 || sx + p.w * zoom > W - 24 || sy + CARD_H * zoom > H - 24) {
        void rf.setCenter(p.x + p.w / 2, p.y + CARD_H / 2, {
          zoom: Math.max(zoom, LOD_AGGREGATE * 1.5),
          duration: 160,
        });
      }
    },
    [rf, layout],
  );

  const step = (dir: -1 | 1) => {
    if (!ordered.length) return;
    const i = ordered.findIndex((a) => a.id === selected);
    const next =
      ordered[
        i < 0
          ? dir > 0
            ? 0
            : ordered.length - 1
          : Math.max(0, Math.min(ordered.length - 1, i + dir))
      ];
    if (next) {
      actions.select(next.id);
      centerOn(next.id);
    }
  };
  const laneStep = (dir: -1 | 1) => {
    const cur = selected ? layout.placed.get(selected) : undefined;
    if (!cur) return step(1);
    let best: { id: string; d: number } | undefined;
    for (const p of layout.placed.values()) {
      if (p.lane !== cur.lane + dir) continue;
      const d = Math.abs(p.x - cur.x);
      if (!best || d < best.d) best = { id: p.id, d };
    }
    if (best) {
      actions.select(best.id);
      centerOn(best.id);
    }
  };

  // A time-scale change re-lays out once; the viewport then moves so the anchor's time stays under it.
  const anchor = useRef<{ from: Layout; sx: number } | null>(null);
  const layoutRef = useRef(layout);
  useLayoutEffect(() => {
    layoutRef.current = layout;
    const a = anchor.current;
    if (!a || a.from === layout) return;
    anchor.current = null;
    const { x, y, zoom } = rf.getViewport();
    const fx = remapX(a.from, layout, (a.sx - x) / zoom);
    void rf.setViewport({ x: a.sx - fx * zoom, y, zoom });
  }, [layout, rf]);
  const setTimeScale = useCallback(
    (next: number, sx: number) => {
      const value = clampTimeScale(next);
      if (value === timeScale) return;
      anchor.current = { from: anchor.current?.from ?? layoutRef.current, sx };
      localStorage.setItem(storeKey, String(value));
      setScaleState({ key: storeKey, value });
    },
    [timeScale, storeKey],
  );
  const stepTime = useCallback(
    (dir: -1 | 1) => setTimeScale(stepScale(timeScale, dir), viewW / 2),
    [setTimeScale, timeScale, viewW],
  );

  // Option/Alt + wheel (or pinch) stretches time under the cursor; coalesced to one relayout per frame.
  const scaleRef = useRef({ set: setTimeScale, value: timeScale });
  useEffect(() => {
    scaleRef.current = { set: setTimeScale, value: timeScale };
  }, [setTimeScale, timeScale]);
  useEffect(() => {
    const el = view.current;
    if (!el) return;
    let factor = 1;
    let sx = 0;
    let frame = 0;
    const onWheel = (e: WheelEvent) => {
      if (!e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
      const d = e.deltaY || e.deltaX;
      const k = e.deltaMode === 1 ? 0.05 : e.ctrlKey ? 0.01 : 0.002;
      factor *= Math.exp(-d * k);
      sx = e.clientX - el.getBoundingClientRect().left - GUTTER_W;
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        const { set, value } = scaleRef.current;
        set(value * factor, sx);
        factor = 1;
      });
    };
    el.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel, { capture: true });
      cancelAnimationFrame(frame);
    };
  }, []);

  const fit = useCallback(
    () => void rf.setViewport(fitViewport(layout, viewW, viewH), { duration: 200 }),
    [rf, layout, viewW, viewH],
  );
  const zoomTo = useCallback((v: Viewport) => void rf.setViewport(v, { duration: 200 }), [rf]);
  const zoomSelection = useCallback(() => {
    const p = selected ? layout.placed.get(selected) : undefined;
    if (!p) return fit();
    const zoom = Math.min(1.25, (viewW - 240) / p.w, (viewH - 240) / CARD_H);
    zoomTo({
      x: viewW / 2 - (p.x + p.w / 2) * zoom,
      y: viewH / 2 - (p.y + CARD_H / 2) * zoom,
      zoom,
    });
  }, [selected, layout, fit, zoomTo, viewW, viewH]);

  // Start on the newest work at 100%: "now" sits near the right edge, lane 1 at the top.
  const initial = useRef<string>("");
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const el = view.current;
    if (!ready || !el || initial.current === scenario || !visible.length) return;
    initial.current = scenario;
    const W = el.clientWidth - GUTTER_W;
    if (scenario.startsWith("stress")) {
      // Zoomed out far enough for the thumbnail level of detail, on the newest work.
      void rf.setViewport({ x: W - 96 - layout.width * 0.16, y: 24, zoom: 0.16 });
      return;
    }
    void rf.setViewport({ x: Math.min(48, W - 96 - layout.width), y: 24, zoom: 1 });
  }, [ready, scenario, visible.length, layout.width, rf]);

  // Filters re-lay out the lanes; frame the result instead of leaving the view on empty grid.
  const filterKey = `${JSON.stringify(filters)}|${lineageOnly}`;
  const lastFilter = useRef(filterKey);
  useEffect(() => {
    if (lastFilter.current === filterKey) return;
    lastFilter.current = filterKey;
    const id = requestAnimationFrame(() => fit());
    return () => cancelAnimationFrame(id);
  }, [filterKey, fit]);

  useEffect(() => {
    studioView.fit = fit;
    studioView.zoomSelection = zoomSelection;
    studioView.toggleLegend = () => setLegend((l) => !l);
    studioView.setViewport = (v) => void rf.setViewport(v);
  }, [fit, zoomSelection, rf]);

  const navEnabled = visible.length > 0;
  useShortcut("timeline.prev", () => step(-1), navEnabled);
  useShortcut("timeline.next", () => step(1), navEnabled);
  useShortcut("timeline.up", () => laneStep(-1), navEnabled && !inspector);
  useShortcut("timeline.down", () => laneStep(1), navEnabled && !inspector);
  useShortcut("timeline.zoomIn", () => void rf.zoomIn({ duration: 120 }), !inspector);
  useShortcut("timeline.zoomOut", () => void rf.zoomOut({ duration: 120 }), !inspector);
  useShortcut("timeline.fit", fit, !inspector);
  useShortcut("timeline.timeIn", () => stepTime(1), !inspector);
  useShortcut("timeline.timeOut", () => stepTime(-1), !inspector);
  useShortcut("timeline.zoomSelection", zoomSelection, !inspector);
  useShortcut("timeline.legend", () => setLegend((l) => !l), !inspector);
  useShortcut(
    "asset.inspect",
    () => selected && actions.select(selected, true),
    !!selected && !inspector,
  );
  useShortcut("asset.useAsRef", () => selected && actions.useAsReference(selected), !!selected);

  const total = visible.reduce((s, a) => s + a.cost, 0);
  const filterCount = Object.values(filters).reduce((n, l) => n + l.length, 0);

  let body: ReactNode;
  if (scenario === "loadError" || (library === "error" && !assets.length)) {
    body = (
      <EmptyState
        error
        icon={<TriangleAlert />}
        title={t("timeline.errorTitle")}
        body={t("timeline.errorBody")}
        actions={
          <Button
            onClick={scenario === "live" ? actions.reload : () => actions.setScenario("sample")}
          >
            {t("common.retry")}
          </Button>
        }
      />
    );
  } else if (!assets.length && (library === "loading" || library === "idle")) {
    body = <EmptyState compact icon={<Sparkles />} title={t("timeline.loading")} body="" />;
  } else if (!assets.length) {
    body = (
      <EmptyState icon={<Sparkles />} title={t("studio.emptyTitle")} body={t("studio.emptyBody")} />
    );
  } else if (!visible.length) {
    body = (
      <EmptyState
        compact
        icon={<Scan />}
        title={t("timeline.noMatchTitle")}
        body={t("timeline.noMatchBody")}
        actions={
          <Button
            onClick={() => {
              setFilters(NO_FILTERS);
              setLineageOnly(false);
            }}
          >
            {t("timeline.clearFilters")}
          </Button>
        }
      />
    );
  }

  const menuAsset = menuTarget ? findAsset(menuTarget) : undefined;

  return (
    <section className="timeline">
      <div className="tl-toolbar">
        {!composerOpen && (
          <IconButton
            label={t("studio.expand")}
            icon={<PanelLeftOpen />}
            shortcut="composer.toggle"
            onClick={onOpenComposer}
          />
        )}
        <h2 className="t-panel">{t("studio.timeline")}</h2>
        <span className="t-mono fg-3 tl-meta">
          {t("timeline.meta", { count: visible.length, cost: formatUsd(total) })}
        </span>
        <span className="tl-sep" />
        <FilterMenu
          label={t("timeline.filter.kind")}
          all={t("timeline.filter.allTypes")}
          options={[
            { value: "image", label: t("composer.image") },
            { value: "video", label: t("composer.video") },
          ]}
          value={filters.kind}
          onChange={(kind) => setFilters({ ...filters, kind })}
        />
        <FilterMenu
          label={t("timeline.filter.model")}
          options={[...new Set(assets.map((a) => a.modelName))]
            .sort()
            .map((m) => ({ value: m, label: m }))}
          value={filters.model}
          onChange={(model) => setFilters({ ...filters, model })}
        />
        <FilterMenu
          label={t("timeline.filter.provider")}
          options={[...new Set(assets.map((a) => a.provider))].map((p) => ({
            value: p,
            label: PROVIDERS[p] ?? p,
          }))}
          value={filters.provider}
          onChange={(provider) => setFilters({ ...filters, provider })}
        />
        <FilterMenu
          label={t("timeline.filter.content")}
          options={(["filtered", "permissive", "explicit"] as const).map((c) => ({
            value: c,
            label: t(`content.${c}`),
          }))}
          value={filters.content}
          onChange={(content) => setFilters({ ...filters, content: content as ContentLevel[] })}
        />
        {filterCount > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setFilters(NO_FILTERS)}>
            {t("timeline.clearFilters")}
          </Button>
        )}
        <span className="spacer" />
        <Switch
          checked={lineageOnly}
          onCheckedChange={setLineageOnly}
          disabled={!selected}
          label={t("timeline.lineageOnly")}
        />
        <span className="tl-sep" />
        <IconButton
          label={t("timeline.legend")}
          icon={<Spline />}
          shortcut="timeline.legend"
          active={legend}
          onClick={() => setLegend((l) => !l)}
        />
      </div>

      <div ref={view} className={cx("tl-view", hover && "is-hovering")}>
        <style>{highlight}</style>
        <svg className="tl-defs" aria-hidden>
          <defs>
            <marker
              id="tl-arrow"
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="7"
              markerHeight="7"
              markerUnits="userSpaceOnUse"
              orient="auto"
            >
              <path d="M0 0 L8 4 L0 8 Z" className="tl-arrow" />
            </marker>
            <marker
              id="tl-arrow-hi"
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="8"
              markerHeight="8"
              markerUnits="userSpaceOnUse"
              orient="auto"
            >
              <path d="M0 0 L8 4 L0 8 Z" className="tl-arrow-hi" />
            </marker>
          </defs>
        </svg>
        {!body && <Grid />}
        {body ?? (
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <div className={cx("tl-flow", culled.aggregate && "is-aggregate")}>
                <ReactFlow
                  nodes={nodes}
                  edges={edges}
                  nodeTypes={nodeTypes}
                  edgeTypes={edgeTypes}
                  minZoom={MIN_ZOOM}
                  maxZoom={MAX_ZOOM}
                  panOnScroll
                  zoomOnPinch
                  zoomOnDoubleClick={false}
                  nodesDraggable={false}
                  nodesConnectable={false}
                  elementsSelectable={false}
                  onlyRenderVisibleElements
                  attributionPosition="top-right"
                  onInit={() => setReady(true)}
                  onNodeClick={(_, n) => actions.select(n.id, true)}
                  onPaneClick={(e) => {
                    if (!culled.aggregate) return actions.select(null);
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    zoomTo(zoomInAt(e.clientX - r.left, e.clientY - r.top, rf.getViewport()));
                  }}
                  onNodeMouseEnter={(_, n) => setHover(n.id)}
                  onNodeMouseLeave={() => setHover(null)}
                  onNodeContextMenu={(_, n) => setMenuTarget(n.id)}
                  onPaneContextMenu={() => setMenuTarget(null)}
                ></ReactFlow>
                {culled.aggregate && (
                  <ClusterCanvas
                    layout={layout}
                    xs={xs}
                    assets={visible}
                    width={viewW}
                    height={viewH}
                  />
                )}
              </div>
            </ContextMenuTrigger>
            <ContextMenuContent>
              {menuAsset ? (
                <AssetMenuItems
                  asset={menuAsset}
                  Item={ContextMenuItem}
                  Separator={ContextMenuSeparator}
                />
              ) : (
                <>
                  <ContextMenuItem icon={<Maximize />} shortcut="timeline.fit" onSelect={fit}>
                    {t("timeline.fit")}
                  </ContextMenuItem>
                  <ContextMenuItem
                    icon={<Scan />}
                    shortcut="timeline.zoomSelection"
                    disabled={!selected}
                    onSelect={zoomSelection}
                  >
                    {t("timeline.zoomSelection")}
                  </ContextMenuItem>
                  <ContextMenuItem
                    icon={<Spline />}
                    shortcut="timeline.legend"
                    onSelect={() => setLegend((l) => !l)}
                  >
                    {t("timeline.legend")}
                  </ContextMenuItem>
                </>
              )}
            </ContextMenuContent>
          </ContextMenu>
        )}
        {!body && (
          <>
            <Axis layout={layout} width={size.w} />
            <Gutter lanes={layout.lanes} height={size.h} />
            {legend && !culled.aggregate && <Legend />}
            {culled.aggregate && (
              <div className="tl-float tl-lod-hint t-mono fg-3">{t("timeline.overviewMode")}</div>
            )}
            <MiniOverview
              layout={layout}
              assets={visible}
              viewW={viewW}
              viewH={viewH}
              label={t("timeline.overview")}
            />
            <ZoomBar
              onFit={fit}
              onSelection={zoomSelection}
              hasSelection={!!selected}
              timeScale={timeScale}
              onTimeStep={stepTime}
            />
          </>
        )}
        {inspector && selected && <Inspector list={ordered} onStep={step} />}
      </div>
    </section>
  );
}

export function AssetMenuItems({
  asset: a,
  Item,
  Separator,
}: {
  asset: Asset;
  Item: typeof ContextMenuItem;
  Separator: () => ReactNode;
}) {
  const { t } = useTranslation();
  const done = a.status === "done";
  const live = useStudio((s) => s.scenario) === "live";
  const soon = (key: TKey) => () =>
    toast({ tone: "info", title: t(key), description: t("prototype.notWired") });
  const reveal = () =>
    assetReveal(a.id).catch((e: unknown) =>
      toast({ tone: "err", title: t("actions.showInFolder"), description: String(e) }),
    );
  if (a.status === "running" || (a.status === "failed" && live)) {
    return (
      <>
        {a.status === "running" ? (
          <Item icon={<Ban />} onSelect={() => actions.cancel(a.id)}>
            {t("timeline.cancel")}
          </Item>
        ) : (
          <Item icon={<RotateCw />} onSelect={() => actions.retry(a.id)}>
            {t("timeline.retry")}
          </Item>
        )}
        {a.prompt && (
          <Item icon={<Copy />} onSelect={() => copyPrompt(a.prompt, t("timeline.copied"))}>
            {t("timeline.copyPrompt")}
          </Item>
        )}
        <Separator />
        <Item icon={<Trash2 />} danger onSelect={() => actions.remove([a.id])}>
          {t(a.status === "running" ? "jobs.dismiss" : "actions.delete")}
        </Item>
      </>
    );
  }
  return (
    <>
      <Item
        icon={<ImagePlus />}
        shortcut="asset.useAsRef"
        disabled={!done}
        onSelect={() => actions.useAsReference(a.id)}
      >
        {t("actions.useAsRef")}
      </Item>
      {a.kind === "image" && (
        <Item
          icon={<Clapperboard />}
          disabled={!done}
          onSelect={() => actions.useAsStartFrame(a.id)}
        >
          {t("timeline.useAsStart")}
        </Item>
      )}
      {a.prompt && (
        <Item icon={<Copy />} onSelect={() => copyPrompt(a.prompt, t("timeline.copied"))}>
          {t("timeline.copyPrompt")}
        </Item>
      )}
      <Item icon={<Shuffle />} onSelect={() => actions.remix(a.id)}>
        {t("actions.remix")}
      </Item>
      {a.kind === "image" && (
        <Item icon={<UserRoundPlus />} disabled={!done} onSelect={() => openAddToCharacter([a.id])}>
          {t("characters.addToCharacter")}
        </Item>
      )}
      <Item
        icon={<Film />}
        disabled={!done || a.kind !== "video"}
        onSelect={() => actions.extractLastFrame(a.id)}
      >
        {t("actions.extractLastFrame")}
      </Item>
      {a.kind === "video" ? (
        <Item
          icon={<Clapperboard />}
          disabled={!done}
          onSelect={() => void actions.continueClip(a.id)}
        >
          {t("actions.continueClip")}
        </Item>
      ) : (
        <>
          <Item
            icon={<SlidersHorizontal />}
            shortcut="asset.adjust"
            disabled={!done}
            onSelect={() => void openEditor(a.id)}
          >
            {t("actions.adjust")}
          </Item>
          <Item icon={<Maximize2 />} disabled={!done} onSelect={() => actions.upscale(a.id)}>
            {t("actions.upscale")}
          </Item>
          <Item
            icon={<Eraser />}
            disabled={!done}
            onSelect={() => actions.openTool("bg_remove", [a.id])}
          >
            {t("actions.removeBackground")}
          </Item>
        </>
      )}
      <Item icon={<Wrench />} disabled={!done} onSelect={() => actions.openTool("", [a.id])}>
        {t("actions.openInTools")}
      </Item>
      <Item icon={<Sparkles />} disabled={!done} onSelect={() => void actions.findSimilar(a.id)}>
        {t("actions.findSimilar")}
      </Item>
      <Separator />
      <Item icon={<Download />} disabled={!done} onSelect={soon("actions.download")}>
        {t("actions.download")}
      </Item>
      <Item
        icon={<FolderOpen />}
        disabled={!done}
        onSelect={a.media ? reveal : soon("actions.showInFolder")}
      >
        {t("actions.showInFolder")}
      </Item>
      <Separator />
      <Item icon={<Trash2 />} danger onSelect={() => actions.remove([a.id])}>
        {t("actions.delete")}
      </Item>
    </>
  );
}

function copyPrompt(text: string, label: string) {
  void navigator.clipboard?.writeText(text);
  toast({ tone: "ok", title: label });
}

function FilterMenu({
  label,
  all,
  options,
  value,
  onChange,
}: {
  label: string;
  all?: string;
  options: { value: string; label: string }[];
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const { t } = useTranslation();
  const text =
    value.length === 0
      ? (all ?? label)
      : value.length === 1
        ? (options.find((o) => o.value === value[0])?.label ?? label)
        : t("timeline.filter.many", { label, count: value.length });
  return (
    <Menu>
      <MenuTrigger className="chip chip-menu" data-active={value.length > 0 || undefined}>
        {text}
        <ChevronDown aria-hidden />
      </MenuTrigger>
      <MenuContent>
        {options.map((o) => (
          <MenuCheckboxItem
            key={o.value}
            checked={value.includes(o.value)}
            onSelect={(e) => e.preventDefault()}
            onCheckedChange={(on) =>
              onChange(on ? [...value, o.value] : value.filter((v) => v !== o.value))
            }
          >
            {o.label}
          </MenuCheckboxItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

function useSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(
      ([e]) => e && setSize({ w: e.contentRect.width, h: e.contentRect.height }),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

const transformSel = (s: ViewportStore) => s.transform;
const INTERVALS = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 240, 480];
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const secFmt = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const dateFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

/** Time axis in mono: scaled ticks per segment, collapsed pauses as breaks, "now" marker. */
function Axis({ layout, width }: { layout: ReturnType<typeof layoutTimeline>; width: number }) {
  const [tx, , zoom] = useViewportStore(transformSel);
  // Marks are laid out in zoomed flow px and only rebuilt when the zoom or the screen-sized window
  // changes; panning just moves the container (pans used to re-render every tick, see lod.ts).
  const bucket = Math.floor(-tx / Math.max(1, width));
  return (
    <AxisMarks layout={layout} width={width} zoom={zoom} bucket={bucket} offset={GUTTER_W + tx} />
  );
}

const AxisMarks = memo(function AxisMarks({
  layout,
  width,
  zoom,
  bucket,
  offset,
}: {
  layout: ReturnType<typeof layoutTimeline>;
  width: number;
  zoom: number;
  bucket: number;
  offset: number;
}) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  const items = useMemo(() => {
    const ppm = layout.pxPerMin;
    const minutes = INTERVALS.find((m) => m * ppm * zoom >= 96) ?? 480;
    const fmt = minutes < 1 ? secFmt : timeFmt;
    const step = minutes * 60_000;
    const w = Math.max(1, width);
    // Window of three screens around the current one, in zoomed flow px.
    const lo = (bucket - 1) * w - 40;
    const hi = (bucket + 2) * w + 40;
    const at = (x: number) => x * zoom;
    const inside = (zx: number) => zx >= lo && zx <= hi;
    const marks: ReactNode[] = [];
    const reserved: [number, number][] = [];
    let prevDay = "";
    layout.segments.forEach((seg, i) => {
      const day = dateFmt.format(seg.t0);
      const zx0 = at(seg.x0);
      const free = (l: number) => l >= (reserved.at(-1)?.[1] ?? -Infinity);
      if (day !== prevDay && inside(zx0) && free(zx0 - 8)) {
        reserved.push([zx0 - 8, zx0 + 64]);
        marks.push(
          <span key={`d${i}`} className="tl-day" style={{ left: zx0 }}>
            {day}
          </span>,
        );
      }
      prevDay = day;
      const next = layout.segments[i + 1];
      if (!next) return;
      const bx = at(next.x0 - layout.breakW / 2);
      if (!inside(bx) || !free(bx - 30)) return;
      reserved.push([bx - 30, bx + 30]);
      const hours = Math.round((next.t0 - seg.t1) / 3_600_000);
      marks.push(
        <span
          key={`b${i}`}
          className="tl-break"
          style={{ left: bx }}
          title={t("timeline.breakHint")}
        >
          {hours >= 1 ? t("timeline.gapHours", { n: hours }) : t("timeline.gapShort")}
        </span>,
      );
    });
    const ticks: ReactNode[] = [];
    const pad = ((layout.breakW / 2 - 8) * 60_000) / ppm;
    layout.segments.forEach((seg, i) => {
      const segLo = at(seg.x0 - layout.breakW);
      const segHi = at(seg.x0 + ((seg.t1 - seg.t0) / 60_000) * ppm + layout.breakW);
      if (segHi < lo || segLo > hi) return;
      const from = i === 0 ? seg.t0 - 10 * 60_000 : seg.t0 - pad;
      const to = i === layout.segments.length - 1 ? seg.t1 + 30 * 60_000 : seg.t1 + pad;
      for (let tt = Math.ceil(from / step) * step; tt <= to; tt += step) {
        const zx = at(seg.x0 + ((tt - seg.t0) / 60_000) * ppm);
        if (!inside(zx)) continue;
        ticks.push(<span key={`t${i}-${tt}`} className="tl-tick" style={{ left: zx }} />);
        if (reserved.some(([l, r]) => zx + 32 > l && zx - 32 < r)) continue;
        ticks.push(
          <span key={`l${i}-${tt}`} className="tl-tick-label" style={{ left: zx }}>
            {fmt.format(tt)}
          </span>,
        );
      }
    });
    return [...ticks, ...marks];
  }, [layout, zoom, bucket, width, t]);
  const nowX = timeToX(layout.segments.slice(-1), now, layout.pxPerMin);
  const nowZx = nowX === undefined ? undefined : nowX * zoom;
  const style = { transform: `translateX(${offset}px)` };
  return (
    <>
      <div className="tl-axis">
        <div className="tl-axis-track" style={style}>
          {items}
          {nowZx !== undefined && (
            <span className="tl-now" style={{ left: nowZx }}>
              {t("timeline.now")}
            </span>
          )}
        </div>
      </div>
      {nowZx !== undefined && (
        <div className="tl-now-track" style={style}>
          <div className="tl-now-line" style={{ left: nowZx }} />
        </div>
      )}
    </>
  );
});

/** Background grid that pans and zooms with the flow: minor lines per 32 flow px, major per 160. */
function Grid() {
  const [tx, ty, zoom] = useViewportStore(transformSel);
  // Coarsen by 5× steps when zoomed out so the grid never turns into noise.
  let minor = 32 * zoom;
  while (minor < 12) minor *= 5;
  const major = minor * 5;
  const pos = `${tx}px ${ty}px`;
  return (
    <div
      className="tl-grid"
      style={{
        backgroundSize: `${major}px ${major}px, ${major}px ${major}px, ${minor}px ${minor}px, ${minor}px ${minor}px`,
        backgroundPosition: [pos, pos, pos, pos].join(","),
      }}
    />
  );
}

function Gutter({ lanes, height }: { lanes: number; height: number }) {
  const { t } = useTranslation();
  const [, ty, zoom] = useViewportStore(transformSel);
  const labels: ReactNode[] = [];
  for (let l = 0; l < lanes; l++) {
    const sy = AXIS_H + ty + (l * LANE_H + THUMB_H / 2) * zoom;
    if (sy < AXIS_H || sy > height) continue;
    labels.push(
      <span key={l} className="tl-lane" style={{ top: sy }}>
        {t("timeline.lane", { n: l + 1 })}
      </span>,
    );
  }
  return <div className="tl-gutter">{zoom >= 0.12 && labels}</div>;
}

function Legend() {
  const { t } = useTranslation();
  return (
    <div className="tl-float tl-legend">
      <div className="t-label">{t("timeline.threads")}</div>
      {(["reference", "first", "style"] as const).map((role) => (
        <div key={role} className="tl-legend-row">
          <svg aria-hidden>
            <line x1="0" y1="4" x2="32" y2="4" className={`thread thread-${role}`} />
          </svg>
          {t(`timeline.legendRole.${role}`)}
        </div>
      ))}
    </div>
  );
}

const zoomSel = (s: ViewportStore) => s.transform[2];

function ZoomBar({
  onFit,
  onSelection,
  hasSelection,
  timeScale,
  onTimeStep,
}: {
  onFit: () => void;
  onSelection: () => void;
  hasSelection: boolean;
  timeScale: number;
  onTimeStep: (dir: -1 | 1) => void;
}) {
  const { t } = useTranslation();
  const rf = useReactFlow();
  const zoom = useViewportStore(zoomSel);
  return (
    <div className="tl-float tl-zoom" data-lod={lodOf(zoom)}>
      <IconButton
        size="sm"
        label={t("timeline.zoomOut")}
        shortcut="timeline.zoomOut"
        icon={<Minus />}
        onClick={() => void rf.zoomOut({ duration: 120 })}
      />
      <span className="t-mono tl-zoom-value">
        {t("timeline.percent", { n: Math.round(zoom * 100) })}
      </span>
      <IconButton
        size="sm"
        label={t("timeline.zoomIn")}
        shortcut="timeline.zoomIn"
        icon={<Plus />}
        onClick={() => void rf.zoomIn({ duration: 120 })}
      />
      <span className="tl-sep" />
      <IconButton
        size="sm"
        label={t("timeline.timeOut")}
        shortcut="timeline.timeOut"
        icon={<FoldHorizontal />}
        disabled={timeScale <= MIN_TIME_SCALE}
        onClick={() => onTimeStep(-1)}
      />
      <span className="t-mono tl-zoom-value" title={t("timeline.timeScaleHint")}>
        {t("timeline.timeScaleValue", { n: Math.round(timeScale * 100) / 100 })}
      </span>
      <IconButton
        size="sm"
        label={t("timeline.timeIn")}
        shortcut="timeline.timeIn"
        icon={<UnfoldHorizontal />}
        disabled={timeScale >= MAX_TIME_SCALE}
        onClick={() => onTimeStep(1)}
      />
      <span className="tl-sep" />
      <IconButton
        size="sm"
        label={t("timeline.fit")}
        shortcut="timeline.fit"
        icon={<Maximize />}
        onClick={onFit}
      />
      <IconButton
        size="sm"
        label={t("timeline.zoomSelection")}
        shortcut="timeline.zoomSelection"
        icon={<Scan />}
        disabled={!hasSelection}
        onClick={onSelection}
      />
    </div>
  );
}
