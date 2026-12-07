import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Boxes,
  Compass,
  Component,
  Database,
  FileArchive,
  ImagePlus,
  Images,
  Keyboard,
  Layers,
  LayoutPanelLeft,
  Maximize,
  PanelLeft,
  Play,
  Scan,
  ScanSearch,
  Search,
  Settings2,
  Spline,
  Wrench,
  UserSquare,
} from "lucide-react";
import { Command } from "cmdk";
import { Kbd, toast } from "../components";
import { exportDiagnostics } from "../core";
import { actions, blockerOf, getState, useStudio, type Scenario } from "../data/store";
import { openOnboarding } from "../features/onboarding/state";
import { studioView } from "../features/studio/view";
import type { ShortcutId } from "../shortcuts/registry";
import { TABS, navigate, type Route, type Tab } from "./routes";
import { inTauri } from "./window-controls";

const TAB_ICON: Record<Tab, ReactNode> = {
  studio: <LayoutPanelLeft />,
  library: <Images />,
  tools: <Wrench />,
  references: <UserSquare />,
  loras: <Layers />,
};

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onShortcuts: () => void;
}

export function CommandPalette({ open, onOpenChange, onShortcuts }: Props) {
  const { t } = useTranslation();
  const blocker = useStudio(blockerOf);

  const run = (fn: () => void) => () => {
    onOpenChange(false);
    fn();
  };

  const item = (
    value: string,
    icon: ReactNode,
    label: string,
    fn: () => void,
    shortcut?: ShortcutId,
    blocked?: string,
  ) => (
    <Command.Item
      key={value}
      value={value}
      keywords={[label]}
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
      onOpenChange={onOpenChange}
      label={t("palette.title")}
      overlayClassName="dialog-scrim"
      contentClassName="palette"
      loop
    >
      <div className="cmd-input">
        <Search aria-hidden />
        <Command.Input placeholder={t("palette.placeholder")} />
        <Kbd keys="escape" />
      </div>
      <Command.List className="cmd-list">
        <Command.Empty className="cmd-empty">{t("palette.empty")}</Command.Empty>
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
          {item("shortcuts", <Keyboard />, t("shortcuts.actions.help"), onShortcuts, "help")}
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
