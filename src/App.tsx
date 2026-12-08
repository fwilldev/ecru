import { Suspense, lazy, useState, type ComponentType } from "react";
import { Toaster, TooltipProvider } from "./components";
import { useShortcut } from "./shortcuts/registry";
import { CommandPalette } from "./shell/command-palette";
import { LibraryPage } from "./features/library/Library";
import { StudioPage } from "./features/studio/StudioPage";
import { LorasPage, ReferencesPage, ToolsPage } from "./shell/pages";
import { navigate, useRoute, type Route } from "./shell/routes";
import { SettingsPage } from "./shell/settings-page";
import { ShortcutsDialog } from "./shell/shortcuts-dialog";
import { TopBar } from "./shell/topbar";
import { Onboarding, useFirstRun } from "./features/onboarding/Onboarding";
import { AppBackground } from "./features/settings/Appearance";
import { useStudio } from "./data/store";
import { EditorHost } from "./features/editor/Editor";
import { AddToCharacterHost } from "./features/references/AddToCharacter";

// Dev-only route; the import is dropped from production bundles.
const DevComponents = import.meta.env.DEV
  ? lazy(() => import("./features/dev-components/components-page"))
  : () => null;

const PAGES: Record<Route, ComponentType> = {
  studio: StudioPage,
  library: LibraryPage,
  tools: ToolsPage,
  references: ReferencesPage,
  loras: LorasPage,
  settings: SettingsPage,
  "dev/components": DevComponents,
};

export default function App() {
  const route = useRoute();
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const bg = useStudio((s) => s.background.on);

  useFirstRun();
  useShortcut("palette", () => setPalette((o) => !o));
  useShortcut("help", () => setHelp(true), !palette);
  useShortcut("settings", () => navigate("settings"));
  useShortcut("nav.studio", () => navigate("studio"));
  useShortcut("nav.library", () => navigate("library"));
  useShortcut("nav.tools", () => navigate("tools"));
  useShortcut("nav.references", () => navigate("references"));
  useShortcut("nav.loras", () => navigate("loras"));

  const Page = PAGES[route];
  return (
    <TooltipProvider>
      <Toaster>
        <AppBackground />
        <div className="app" data-bg={bg || undefined}>
          <TopBar route={route} onPalette={() => setPalette(true)} />
          <main className="app-main">
            <Suspense>
              <Page />
            </Suspense>
          </main>
        </div>
        <CommandPalette
          open={palette}
          onOpenChange={setPalette}
          onShortcuts={() => setHelp(true)}
        />
        <ShortcutsDialog open={help} onOpenChange={setHelp} />
        <Onboarding />
        <EditorHost />
        <AddToCharacterHost />
      </Toaster>
    </TooltipProvider>
  );
}
