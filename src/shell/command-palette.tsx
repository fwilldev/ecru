import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Boxes,
  CircleHelp,
  Compass,
  Component,
  Database,
  FileArchive,
  History,
  ImagePlus,
  Images,
  Keyboard,
  Layers,
  LayoutPanelLeft,
  LayoutTemplate,
  Maximize,
  MessagesSquare,
  PanelLeft,
  Play,
  Scan,
  ScanSearch,
  Search,
  Settings2,
  SlidersHorizontal,
  Spline,
  SquarePen,
  UserSquare,
  Wrench,
} from "lucide-react";
import { Command } from "cmdk";
import { Kbd, toast } from "../components";
import { exportDiagnostics } from "../core";
import { actions, blockerOf, getState, useStudio, type Scenario } from "../data/store";
import { openOnboarding } from "../features/onboarding/state";
import { studioView } from "../features/studio/view";
import type { ShortcutId } from "../shortcuts/registry";
import { findFaq } from "../help/faq";
import { PROVIDERS } from "../data/catalog";
import { PREFIXES, parseQuery } from "../features/library/filter";
import {
  SEARCH_LIMIT,
  excerpt,
  openInLibrary,
  search,
  type Hit,
  type Results,
} from "../features/search/search";
import { openHelp, setShortcutsOpen } from "./overlays";
import { TABS, navigate, openSettings, type Route, type Tab } from "./routes";
import { categoryOf, findSettings } from "./settings-registry";
import { inTauri } from "./window-controls";

const TAB_ICON: Record<Tab, ReactNode> = {
  studio: <LayoutPanelLeft />,
  chat: <MessagesSquare />,
  templates: <LayoutTemplate />,
  library: <Images />,
  editor: <SquarePen />,
  tools: <Wrench />,
  references: <UserSquare />,
  loras: <Layers />,
  models: <Boxes />,
};

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const DEBOUNCE_MS = 150;

/** Library hits for the palette's text, debounced; null while nothing is searched. */
function useAssetSearch(q: string): Results | null {
  const [res, setRes] = useState<{ q: string; r: Results } | null>(null);
  useEffect(() => {
    if (!q.trim()) return;
    let stale = false;
    const id = setTimeout(() => {
      void search(q).then((r) => !stale && setRes({ q, r }));
    }, DEBOUNCE_MS);
    return () => {
      stale = true;
      clearTimeout(id);
    };
  }, [q]);
  return q.trim() && res ? res.r : null;
}

function HitRow({ hit, q }: { hit: Hit; q: string }) {
  const { t } = useTranslation();
  const hidden = useStudio((s) => s.blurAll && !s.revealed.has(hit.id));
  const [before, match, after] = excerpt(hit.prompt, parseQuery(q));
  return (
    <>
      <span className={hidden ? "search-thumb is-blurred" : "search-thumb"}>
        {hit.thumb && <img src={hit.thumb} alt="" loading="lazy" decoding="async" />}
        {hit.kind === "video" && <Play aria-hidden />}
      </span>
      <span className="search-hit-text">
        <span className="t-meta fg-3">
          {t("search.meta", {
            provider: PROVIDERS[hit.provider] ?? hit.provider,
            model: hit.model,
          })}
        </span>
        <span>
          {before}
          {match && <mark>{match}</mark>}
          {after}
        </span>
      </span>
    </>
  );
}

export function CommandPalette({ open, onOpenChange }: Props) {
  const { t } = useTranslation();
  const blocker = useStudio(blockerOf);
  const [q, setQ] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const results = useAssetSearch(q);
  const typed = q.trim();
  const setOpen = (o: boolean) => {
    if (!o) setQ("");
    onOpenChange(o);
  };

  const run = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };

  const item = (
    value: string,
    icon: ReactNode,
    label: string,
    fn: () => void,
    shortcut?: ShortcutId,
    blocked?: string,
    /** Already matched by our own search: cmdk must not filter it again. */
    found?: boolean,
  ) => (
    <Command.Item
      key={value}
      value={value}
      keywords={[label]}
      forceMount={found}
      className="menu-item"
      disabled={!!blocked}
      onSelect={run(fn)}
    >
      {icon}
      <span className="menu-text">{label}</span>
      {blocked ? (
        <span className="menu-aux t-meta">{blocked}</span>
      ) : (
        shortcut && (
          <span className="menu-aux">
            <Kbd shortcut={shortcut} />
          </span>
        )
      )}
    </Command.Item>
  );

  const go = (r: Route) => () => navigate(r);
  // Timeline commands need the Studio mounted; switch first, run after it renders.
  const inStudio = (fn: () => void) => () => {
    navigate("studio");
    setTimeout(fn, 50);
  };
  const selected = () => getState().selected;
  const SCENARIOS: Scenario[] = [
    ...(inTauri ? (["live"] as const) : []),
    "sample",
    "stress",
    "stress5000",
    "empty",
    "noProvider",
    "catalogError",
    "loadError",
  ];

  const diagnostics = () =>
    exportDiagnostics().then(
      (path) => toast({ tone: "ok", title: t("diagnostics.savedTitle"), description: path }),
      (err: unknown) =>
        toast({ tone: "err", title: t("diagnostics.failedTitle"), description: String(err) }),
    );

  return (
    <Command.Dialog
      open={open}
      onOpenChange={setOpen}
      label={t("palette.title")}
      overlayClassName="dialog-scrim"
      contentClassName="palette"
      loop
    >
      <div className="cmd-input">
        <Search aria-hidden />
        <Command.Input
          ref={input}
          value={q}
          onValueChange={setQ}
          placeholder={t("palette.placeholder")}
        />
        <Kbd keys="escape" />
      </div>
      <div className="search-chips" aria-label={t("search.prefixes")}>
        {PREFIXES.map((p) => (
          <button
            key={p}
            type="button"
            className="chip"
            onClick={() => {
              setQ((v) => `${p}:${v.replace(/^\s+/, "")}`);
              input.current?.focus();
            }}
          >
            {t(`search.prefix.${p}`)}
          </button>
        ))}
      </div>
      <Command.List className="cmd-list">
        <Command.Empty className="cmd-empty">{t("palette.empty")}</Command.Empty>
        {results && results.hits.length > 0 && (
          <Command.Group heading={t("search.group")} forceMount>
            {results.hits.map((h) => (
              <Command.Item
                key={`asset-${h.id}`}
                value={`asset-${h.id}`}
                forceMount
                className="menu-item search-hit"
                onSelect={run(() => openInLibrary({ id: h.id }))}
              >
                <HitRow hit={h} q={q} />
              </Command.Item>
            ))}
            <Command.Item
              value="asset-all"
              forceMount
              className="menu-item"
              onSelect={run(() => openInLibrary({ query: typed }))}
            >
              <Images />
              <span className="menu-text">{t("search.showAll", { count: results.total })}</span>
              {results.total > SEARCH_LIMIT && (
                <span className="menu-aux t-meta">
                  {t("search.more", { count: results.total - SEARCH_LIMIT })}
                </span>
              )}
            </Command.Item>
          </Command.Group>
        )}
        {typed && (
          <Command.Group heading={t("search.settings")}>
            {findSettings(typed, (k) => t(k)).map((st) =>
              item(
                `setting-${st.id}`,
                <SlidersHorizontal />,
                t(st.label),
                () => openSettings(categoryOf(st.id), st.id),
                undefined,
                undefined,
                true,
              ),
            )}
          </Command.Group>
        )}
        <Command.Group heading={t("search.help")}>
          {item("help", <CircleHelp />, t("help.title"), () => openHelp())}
          {(typed ? findFaq(typed) : []).map((f) =>
            item(
              `faq-${f.id}`,
              <CircleHelp />,
              f.question,
              () => openHelp(f.id),
              undefined,
              undefined,
              true,
            ),
          )}
        </Command.Group>
        <Command.Group heading={t("palette.navigation")}>
          {TABS.map((tab) =>
            item(
              `nav-${tab}`,
              TAB_ICON[tab],
              t("palette.goTo", { page: t(`nav.${tab}`) }),
              go(tab),
              `nav.${tab}`,
            ),
          )}
          {item("nav-activity", <History />, t("palette.goTo", { page: t("activity.title") }), () =>
            actions.openActivity(),
          )}
          {item(
            "nav-settings",
            <Settings2 />,
            t("palette.goTo", { page: t("nav.settings") }),
            go("settings"),
            "settings",
          )}
        </Command.Group>
        <Command.Group heading={t("palette.studio")}>
          {item(
            "generate",
            <Play />,
            t("shortcuts.actions.generate"),
            inStudio(actions.generate),
            "generate",
            blocker ? t(`composer.blocker.${blocker}`) : undefined,
          )}
          {item(
            "composer-toggle",
            <PanelLeft />,
            t("shortcuts.actions.composer.toggle"),
            inStudio(() => studioView.toggleComposer()),
            "composer.toggle",
          )}
          {item(
            "fit",
            <Maximize />,
            t("timeline.fit"),
            inStudio(() => studioView.fit()),
            "timeline.fit",
          )}
          {item(
            "zoom-selection",
            <Scan />,
            t("timeline.zoomSelection"),
            inStudio(() => studioView.zoomSelection()),
            "timeline.zoomSelection",
          )}
          {item(
            "legend",
            <Spline />,
            t("timeline.legend"),
            inStudio(() => studioView.toggleLegend()),
            "timeline.legend",
          )}
          {item(
            "inspect",
            <ScanSearch />,
            t("shortcuts.actions.asset.inspect"),
            () => {
              const id = selected();
              if (id) actions.select(id, true);
            },
            "asset.inspect",
          )}
          {item(
            "use-as-ref",
            <ImagePlus />,
            t("actions.useAsRef"),
            inStudio(() => {
              const id = selected();
              if (id) actions.useAsReference(id);
            }),
            "asset.useAsRef",
          )}
        </Command.Group>
        <Command.Group heading={t("palette.prototype")}>
          {SCENARIOS.map((s) =>
            item(`scenario-${s}`, <Database />, t(`prototype.scenario.${s}`), () =>
              actions.setScenario(s),
            ),
          )}
        </Command.Group>
        <Command.Group heading={t("palette.general")}>
          {inTauri &&
            item("onboarding", <Compass />, t("onboarding.palette"), () =>
              openOnboarding("welcome"),
            )}
          {item(
            "shortcuts",
            <Keyboard />,
            t("shortcuts.actions.help"),
            () => setShortcutsOpen(true),
            "help",
          )}
          {inTauri &&
            item("diagnostics", <FileArchive />, t("diagnostics.export"), () => void diagnostics())}
          {import.meta.env.DEV &&
            item("dev-components", <Component />, t("dev.components"), go("dev/components"))}
          {import.meta.env.DEV &&
            item("dev-toast", <Boxes />, t("dev.sampleToast"), () =>
              toast({
                tone: "info",
                title: t("dev.sampleToast"),
                description: t("dev.sampleToastBody"),
              }),
            )}
        </Command.Group>
      </Command.List>
    </Command.Dialog>
  );
}
