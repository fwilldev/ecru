import { useEffect, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { CircleHelp, FileArchive, Keyboard, Search, X } from "lucide-react";
import {
  Badge,
  Button,
  Input,
  PanelHeader,
  ScrollArea,
  Section,
  Select,
  toast,
} from "../components";
import { SETTING_TRASH_DAYS, TRASH_DAYS } from "../data/trash";
import { AboutSection } from "../features/about/About";
import { TermsDialog } from "../features/about/Terms";
import { AppearanceSection } from "../features/settings/Appearance";
import { BudgetsSection } from "../features/settings/Budgets";
import { DataSection } from "../features/settings/DataTransfer";
import { ActivitySettings } from "../features/activity/ActivitySettings";
import { LocalSection } from "../features/settings/Local";
import { LocalModelsSection } from "../features/editor/local/ModelDownload";
import { McpServerSection } from "../features/settings/McpServer";
import { PromptsSection, TextProvidersSection } from "../features/settings/PromptAi";
import { ContentSettings, ProvidersSection } from "../features/settings/Providers";
import {
  aboutOpen,
  appInfo,
  exportDiagnostics,
  ffmpegStatus,
  settingSet,
  settingsGet,
  type AppInfo,
  type FfmpegStatus,
} from "../core";
import { openHelp, setShortcutsOpen } from "./overlays";
import { openSettings, settingsTarget } from "./routes";
import {
  CATEGORIES,
  categoryOf,
  findSettings,
  isCategory,
  type Category,
} from "./settings-registry";
import { useRouterStatus } from "./topbar";
import { inTauri } from "./window-controls";

const LAST_KEY = "ecru.settings.category";
/** Matches the flash animation in shell.css (`--dur-slow` × 4). */
const FLASH_MS = 1500;
/** Sections fill in after async loads; the target may appear a moment later. */
const FIND_MS = 2000;

const subscribeHash = (cb: () => void) => {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
};

function useTarget(): { category: Category; id: string | null } {
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash);
  const { category, id } = settingsTarget(hash);
  const last = globalThis.localStorage?.getItem(LAST_KEY) ?? "";
  const cat = category && isCategory(category) ? category : isCategory(last) ? last : "providers";
  return { category: cat, id };
}

const reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Scrolls to the setting, focuses its first control and flashes it. */
function flash(el: HTMLElement) {
  el.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
  const control = el.matches("button, input, textarea, [tabindex]")
    ? el
    : el.querySelector<HTMLElement>("button, input, textarea, [role='switch'], [tabindex]");
  if (control) control.focus({ preventScroll: true });
  else {
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
  }
  el.classList.remove("is-flash");
  void el.offsetWidth;
  el.classList.add("is-flash");
  setTimeout(() => el.classList.remove("is-flash"), FLASH_MS);
}

export function SettingsPage() {
  const { t } = useTranslation();
  const { category, id } = useTarget();

  useEffect(() => {
    globalThis.localStorage?.setItem(LAST_KEY, category);
  }, [category]);

  useEffect(() => {
    if (!id) return;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const tryFind = () => {
      const el = document.querySelector<HTMLElement>(`[data-setting-id="${CSS.escape(id)}"]`);
      if (el) flash(el);
      else if (Date.now() - started < FIND_MS) timer = setTimeout(tryFind, 100);
      if (el || Date.now() - started >= FIND_MS) openSettings(category);
    };
    timer = setTimeout(tryFind, 0);
    return () => clearTimeout(timer);
  }, [id, category]);

  const label = (c: Category) => t(`settings.category.${c}`);
  const navKey = (e: KeyboardEvent<HTMLElement>) => {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = CATEGORIES.indexOf(category);
    const next = CATEGORIES[(i + step + CATEGORIES.length) % CATEGORIES.length] ?? category;
    openSettings(next);
    requestAnimationFrame(() =>
      e.currentTarget.querySelector<HTMLElement>(`[data-category="${next}"]`)?.focus(),
    );
  };

  return (
    <div className="page">
      <PanelHeader title={t("nav.settings")} />
      <div className="settings-layout">
        <aside className="settings-side">
          <SettingsSearch />
          <nav className="settings-nav" aria-label={t("settings.categories")} onKeyDown={navKey}>
            {CATEGORIES.map((c) => (
              <button
                key={c}
                type="button"
                data-category={c}
                className="settings-nav-item"
                aria-current={c === category ? "page" : undefined}
                tabIndex={c === category ? 0 : -1}
                onClick={() => openSettings(c)}
              >
                {label(c)}
              </button>
            ))}
          </nav>
          <div className="settings-nav-select">
            <Select
              aria-label={t("settings.categories")}
              value={category}
              onValueChange={(v) => openSettings(v)}
              options={CATEGORIES.map((c) => ({ value: c, label: label(c) }))}
            />
          </div>
        </aside>
        <ScrollArea className="page-body">
          <div className="settings-col" key={category}>
            <CategoryContent category={category} />
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}

/** Search over the registry: results across all categories, a click jumps there. */
function SettingsSearch() {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const found = findSettings(q, (k) => t(k));
  const go = (id: string) => {
    setQ("");
    openSettings(categoryOf(id), id);
  };
  return (
    <div className="settings-search">
      <Input
        icon={<Search aria-hidden />}
        placeholder={t("settings.search")}
        aria-label={t("settings.search")}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && found[0]) go(found[0].id);
          if (e.key === "Escape") setQ("");
        }}
        trailing={
          q && (
            <button
              type="button"
              className="input-clear"
              aria-label={t("settings.clearSearch")}
              onClick={() => setQ("")}
            >
              <X aria-hidden />
            </button>
          )
        }
      />
      {q.trim() && (
        <ul className="settings-results" aria-label={t("settings.searchResults")}>
          {found.length ? (
            found.map((s) => (
              <li key={s.id}>
                <button type="button" className="menu-item" onClick={() => go(s.id)}>
                  <span className="menu-text">{t(s.label)}</span>
                  <span className="menu-aux t-meta fg-3">
                    {t(`settings.category.${categoryOf(s.id)}`)}
                  </span>
                </button>
              </li>
            ))
          ) : (
            <li className="fg-3 t-meta">{t("settings.noResults")}</li>
          )}
        </ul>
      )}
    </div>
  );
}

function CategoryContent({ category }: { category: Category }) {
  switch (category) {
    case "providers":
      return (
        <>
          <ProvidersSection />
          <TextProvidersSection />
          <div data-setting-id="providers.budgets">
            <BudgetsSection />
          </div>
        </>
      );
    case "prompts":
      return <PromptsSection />;
    case "local":
      return (
        <>
          <LocalSection />
          <LocalModelsSection />
        </>
      );
    case "content":
      return (
        <>
          <ContentSettings />
          <TrashSection />
        </>
      );
    case "appearance":
      return <AppearanceSection />;
    case "integrations":
      return <McpServerSection />;
    case "data":
      return (
        <>
          <DataSection />
          <ActivitySettings />
        </>
      );
    case "about":
      return <AboutCategory />;
  }
}

function TrashSection() {
  const { t } = useTranslation();
  const [trashDays, setTrashDays] = useState("0");
  useEffect(() => {
    if (!inTauri) return;
    settingsGet().then(
      (s) => setTrashDays(s[SETTING_TRASH_DAYS] ?? "0"),
      () => undefined,
    );
  }, []);
  const save = (v: string) => {
    setTrashDays(v);
    settingSet(SETTING_TRASH_DAYS, v).catch((e: unknown) =>
      toast({ tone: "err", title: t("providers.settingFailed"), description: String(e) }),
    );
  };
  return (
    <Section label={t("settings.trash")}>
      <div className="settings-row" data-setting-id="content.trash">
        <div>
          <p className="t-strong">{t("settings.trashAuto")}</p>
          <p className="fg-2">{t("settings.trashAutoBody")}</p>
        </div>
        <Select
          compact
          aria-label={t("settings.trashAuto")}
          value={trashDays}
          disabled={!inTauri}
          onValueChange={save}
          options={TRASH_DAYS.map((d) => ({
            value: String(d),
            label: d ? t("settings.trashDays", { count: d }) : t("settings.trashOff"),
          }))}
        />
      </div>
    </Section>
  );
}

function AboutCategory() {
  const { t } = useTranslation();
  const [ffmpeg, setFfmpeg] = useState<FfmpegStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const router = useRouterStatus();

  useEffect(() => {
    if (!inTauri) return;
    ffmpegStatus().then(setFfmpeg, () => undefined);
    appInfo().then(setInfo, () => undefined);
  }, []);
  const open = (link: "repo" | "website") => () =>
    aboutOpen(link).catch((e: unknown) =>
      toast({ tone: "err", title: t("footer.openFailed"), description: String(e) }),
    );

  const found = !!(ffmpeg?.ffmpeg && ffmpeg.ffprobe);
  const os =
    ffmpeg?.platform === "macos" || ffmpeg?.platform === "windows" ? ffmpeg.platform : "linux";

  const exportDiag = () => {
    setBusy(true);
    exportDiagnostics()
      .then(
        (path) => toast({ tone: "ok", title: t("diagnostics.savedTitle"), description: path }),
        (err: unknown) =>
          toast({ tone: "err", title: t("diagnostics.failedTitle"), description: String(err) }),
      )
      .finally(() => setBusy(false));
  };

  return (
    <>
      <Section label={t("help.title")}>
        <div className="settings-row" data-setting-id="about.help">
          <div>
            <p className="t-strong">{t("help.title")}</p>
            <p className="fg-2">{t("help.settingsBody")}</p>
          </div>
          <Button icon={<CircleHelp />} onClick={() => openHelp()}>
            {t("help.open")}
          </Button>
        </div>
        <div className="settings-row" data-setting-id="about.shortcuts">
          <div>
            <p className="t-strong">{t("shortcuts.title")}</p>
            <p className="fg-2">{t("help.shortcutsBody")}</p>
          </div>
          <Button icon={<Keyboard />} onClick={() => setShortcutsOpen(true)}>
            {t("help.showShortcuts")}
          </Button>
        </div>
      </Section>
      <Section label={t("settings.media")}>
        <div className="settings-row" data-setting-id="about.ffmpeg">
          <div>
            <p className="t-strong">{t("settings.ffmpeg")}</p>
            <p className="fg-2">
              {ffmpeg
                ? found
                  ? t("ffmpeg.found", { version: ffmpeg.ffmpeg?.version ?? "" })
                  : t(`ffmpeg.hint.${os}`)
                : t("settings.ffmpegUnknown")}
            </p>
          </div>
          {ffmpeg && (
            <Badge tone={found ? "ok" : "warn"}>
              {t(found ? "settings.detected" : "settings.missing")}
            </Badge>
          )}
        </div>
      </Section>
      <Section label={t("settings.diagnostics")}>
        <div className="settings-row" data-setting-id="about.router">
          <div>
            <p className="t-strong">{t("settings.router")}</p>
            <p className="fg-2 t-mono">
              {router
                ? t("router.label", {
                    state: t(`router.state.${router.state}`),
                    version: router.version ?? "?",
                    port: router.port ?? "-",
                  })
                : t("router.unknown")}
            </p>
            {router?.error && <p className="fg-err">{router.error}</p>}
          </div>
        </div>
        <div className="settings-row" data-setting-id="about.diagnostics">
          <div>
            <p className="t-strong">{t("diagnostics.export")}</p>
            <p className="fg-2">{t("settings.diagnosticsBody")}</p>
          </div>
          <Button icon={<FileArchive />} loading={busy} disabled={!inTauri} onClick={exportDiag}>
            {t("diagnostics.exportShort")}
          </Button>
        </div>
      </Section>
      <div data-setting-id="about.version">
        <AboutSection />
      </div>
      <footer className="settings-foot t-meta fg-3">
        <p>{t("footer.partnerNote")}</p>
        <p className="settings-foot-links">
          {info && <span className="t-mono">{t("footer.version", { version: info.version })}</span>}
          <button type="button" className="text-link" disabled={!inTauri} onClick={open("repo")}>
            {t("footer.github")}
          </button>
          <button type="button" className="text-link" disabled={!inTauri} onClick={open("website")}>
            {t("footer.website")}
          </button>
          <span>{t("footer.license")}</span>
          <TermsDialog
            trigger={
              <button type="button" className="text-link">
                {t("terms.link")}
              </button>
            }
          />
        </p>
      </footer>
    </>
  );
}
