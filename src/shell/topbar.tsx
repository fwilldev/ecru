import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, FolderPlus, Search, Settings2 } from "lucide-react";
import { onRouterStatus, routerStatus, type RouterState, type RouterStatus } from "../core";
import {
  IconButton,
  Kbd,
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  StatusDot,
  Tooltip,
  toast,
  type Tone,
} from "../components";
import { spendToday, useStudio } from "../data/store";
import { UpdateNotice } from "../features/about/About";
import { platform } from "../shortcuts/registry";
import { TABS, navigate, type Route } from "./routes";
import { WindowControls, inTauri } from "./window-controls";

const ROUTER_TONE: Record<RouterState, Tone | undefined> = {
  healthy: "ok",
  starting: "warn",
  restarting: "warn",
  failed: "err",
  stopped: undefined,
};

function useRouterStatus() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<RouterStatus | null>(null);
  const shownBackup = useRef<string | null>(null);
  useEffect(() => {
    if (!inTauri) return;
    const unlisten = onRouterStatus(setStatus);
    routerStatus().then(setStatus, () => undefined);
    return () => void unlisten.then((u) => u());
  }, []);
  // Every later status event repeats the backup path; announce it once.
  const backup = status?.backup ?? null;
  useEffect(() => {
    if (!backup || shownBackup.current === backup) return;
    shownBackup.current = backup;
    toast({
      tone: "info",
      title: t("router.backupTitle"),
      description: t("router.backup", { path: backup }),
    });
  }, [backup, t]);
  return status;
}

const usd = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });

export function TopBar({ route, onPalette }: { route: Route; onPalette: () => void }) {
  const { t } = useTranslation();
  const router = useRouterStatus();
  const spend = useStudio(spendToday);
  const routerText = router
    ? t("router.label", {
        state: t(`router.state.${router.state}`),
        version: router.version ?? "?",
        port: router.port ?? "-",
      })
    : t("router.unknown");

  return (
    <header className="topbar" data-platform={platform} data-tauri-drag-region>
      <div className="wordmark" data-tauri-drag-region>
        {t("app.wordmark")}
      </div>

      <Menu>
        <MenuTrigger className="project">
          <span>{t("project.all")}</span>
          <ChevronDown aria-hidden />
        </MenuTrigger>
        <MenuContent>
          <MenuCheckboxItem checked>{t("project.all")}</MenuCheckboxItem>
          <MenuSeparator />
          <MenuItem icon={<FolderPlus />} disabled>
            {t("project.new")}
          </MenuItem>
        </MenuContent>
      </Menu>

      <nav className="tabs" aria-label={t("nav.label")}>
        {TABS.map((tab) => (
          <Tooltip key={tab} content={t(`nav.${tab}`)} shortcut={`nav.${tab}`}>
            <a href={`#/${tab}`} className="tab" aria-current={route === tab ? "page" : undefined}>
              {t(`nav.${tab}`)}
            </a>
          </Tooltip>
        ))}
      </nav>

      <div className="spacer" data-tauri-drag-region />

      <button type="button" className="cmdk-trigger" onClick={onPalette}>
        <Search aria-hidden />
        <span className="cmdk-text">{t("palette.trigger")}</span>
        <Kbd shortcut="palette" />
      </button>

      <UpdateNotice />

      <Tooltip content={t("spend.hint")}>
        <div className="tb-stat" tabIndex={0}>
          <span className="t-label">{t("spend.today")}</span>
          <span className="t-mono">{usd.format(spend)}</span>
        </div>
      </Tooltip>

      <Tooltip content={router?.error ? `${routerText}: ${router.error}` : routerText}>
        <div className="tb-stat" tabIndex={0} role="status">
          <StatusDot tone={router ? ROUTER_TONE[router.state] : undefined} />
          <span className="t-label">{t("router.short")}</span>
          <span className="t-mono fg-3 tb-hide-narrow">
            {router ? t(`router.state.${router.state}`) : t("router.offline")}
          </span>
        </div>
      </Tooltip>

      <IconButton
        label={t("nav.settings")}
        icon={<Settings2 />}
        shortcut="settings"
        active={route === "settings"}
        onClick={() => navigate("settings")}
      />

      <WindowControls />
    </header>
  );
}
