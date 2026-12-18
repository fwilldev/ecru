import { Suspense, lazy, useEffect, useState, type ComponentType } from "react";
import { Toaster, TooltipProvider } from "./components";
import { useShortcut } from "./shortcuts/registry";
import { CommandPalette } from "./shell/command-palette";
import { LibraryPage } from "./features/library/Library";
import { StudioPage } from "./features/studio/StudioPage";
import { LorasPage, ReferencesPage, ToolsPage } from "./shell/pages";
import { navigate, useRoute, type Route } from "./shell/routes";
import { SettingsPage } from "./shell/settings-page";
import { ShortcutsDialog } from "./shell/shortcuts-dialog";
import { setShortcutsOpen, useOverlays } from "./shell/overlays";
import { HelpDialog } from "./help/HelpDialog";
import { TopBar } from "./shell/topbar";
import { Onboarding, useFirstRun } from "./features/onboarding/Onboarding";
import { AppBackground } from "./features/settings/Appearance";
import { actions, getState, useStudio } from "./data/store";
import { onOpenSettings } from "./core";
import { inTauri } from "./shell/window-controls";
import { DeleteDialog } from "./features/library/Trash";
import { HiresDialog } from "./features/hires/HiresDialog";
import { TagsHost } from "./features/library/Library";
import { EditorHost } from "./features/editor/Editor";
import { EditorPage } from "./features/editor/home/EditorHome";
import { AddToCharacterHost } from "./features/references/AddToCharacter";
import { EditPromptHost } from "./features/prompt-ai/EditPrompt";
import { startMcpBridge } from "./features/mcp/bridge";
import { reloadFonts } from "./features/editor/fonts";
import { McpConfirmHost } from "./features/mcp/confirm";
import { ChatPage } from "./features/chat/ChatPage";
import { TemplatesPage } from "./features/templates/TemplatesPage";
import { ModelDetailsHost, ModelsPage } from "./features/models/ModelsPage";
import { ActivityPage } from "./features/activity/ActivityPage";
import { loadFavorites, loadModelNotes } from "./data/favorites";

// Dev-only route; the import is dropped from production bundles.
const DevComponents = import.meta.env.DEV
  ? lazy(() => import("./features/dev-components/components-page"))
  : () => null;

const PAGES: Record<Route, ComponentType> = {
  studio: StudioPage,
  chat: ChatPage,
  templates: TemplatesPage,
  library: LibraryPage,
  editor: EditorPage,
  tools: ToolsPage,
  references: ReferencesPage,
  loras: LorasPage,
  models: ModelsPage,
  settings: SettingsPage,
  activity: ActivityPage,
  "dev/components": DevComponents,
};

export default function App() {
  const route = useRoute();
  const [palette, setPalette] = useState(false);
  const help = useOverlays().shortcuts;
  const bg = useStudio((s) => s.background.on);

  useFirstRun();
  useShortcut("palette", () => setPalette((o) => !o));
  useShortcut("help", () => setShortcutsOpen(true), !palette);
  useShortcut("settings", () => navigate("settings"));
  useEffect(() => {
    if (!inTauri) return;
    const off = onOpenSettings(() => navigate("settings"));
    return () => void off.then((u) => u());
  }, []);
  useEffect(() => {
    if (!inTauri) return;
    const off = startMcpBridge();
    void reloadFonts().catch(() => undefined);
    return () => void off.then((u) => u());
  }, []);
  const selected = useStudio((s) => s.selected);
  const undoable = useStudio((s) => s.trash.length > 0);
  useShortcut("undoDelete", () => void actions.undoDelete(), undoable);
  useShortcut(
    "asset.openInStudio",
    () => {
      const a = getState().assets.find((x) => x.id === getState().selected);
      if (a?.status === "done") void actions.openInStudio(a.id);
    },
    !!selected,
  );
  useShortcut("nav.studio", () => navigate("studio"));
  useShortcut("nav.library", () => navigate("library"));
  useShortcut("nav.tools", () => navigate("tools"));
  useShortcut("nav.references", () => navigate("references"));
  useShortcut("nav.loras", () => navigate("loras"));
  useShortcut("nav.chat", () => navigate("chat"));
  useShortcut("nav.templates", () => navigate("templates"));
  useShortcut("nav.models", () => navigate("models"));
  useShortcut("nav.editor", () => navigate("editor"));
  useEffect(() => void loadFavorites(), []);
  useEffect(() => loadModelNotes(), []);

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
        <CommandPalette open={palette} onOpenChange={setPalette} />
        <ShortcutsDialog open={help} onOpenChange={setShortcutsOpen} />
        <HelpDialog />
        <Onboarding />
        <EditorHost />
        <AddToCharacterHost />
        <McpConfirmHost />
        <DeleteDialog />
        <HiresDialog />
        <TagsHost />
        <EditPromptHost />
        <ModelDetailsHost />
      </Toaster>
    </TooltipProvider>
  );
}
