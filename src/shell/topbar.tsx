import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { CircleHelp, Coffee, RotateCw, Search, Settings2 } from "lucide-react";
import { onRouterStatus, routerStatus, type RouterState, type RouterStatus } from "../core";
import {
  Button,
  Dialog,
  IconButton,
  Kbd,
  Popover,
  StatusDot,
  Tooltip,
  toast,
  useIndicator,
  type Tone,
} from "../components";
import { PROVIDERS } from "../data/catalog";
import { actions, saveDraft, spendOf, useStudio } from "../data/store";
import { ASSETS_MIME, ASSET_MIME } from "../data/assets";
import { queueAttachments } from "../features/chat/state";
import { spendSummary, type SpendPart, type SpendTotal } from "../data/spend";
import { UpdateNotice } from "../features/about/About";
import { platform } from "../shortcuts/registry";
import { openHelp } from "./overlays";
import { ProjectMenu } from "./projects";
import { ActivityMenu } from "../features/activity/ActivityMenu";
import { TABS, navigate, type Route, type Tab } from "./routes";
import { WindowControls, inTauri } from "./window-controls";
import { MonolithMark } from "./mark";
import { openKofi } from "./support";

const ROUTER_TONE: Record<RouterState, Tone | undefined> = {
  healthy: "ok",
  starting: "warn",
  restarting: "warn",
  failed: "err",
  stopped: undefined,
};

export function useRouterStatus() {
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

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function Amount({ part }: { part: SpendPart }) {
  const { t } = useTranslation();
  return (
    <span className="t-mono">
      {part.estimated ? t("spend.approx", { usd: usd.format(part.usd) }) : usd.format(part.usd)}
    </span>
  );
}

function SpendBlock({ title, total }: { title: string; total: SpendTotal }) {
  const { t } = useTranslation();
  return (
    <section className="spend-block">
      <div className="spend-row">
        <span className="t-label">{title}</span>
        <Amount part={total} />
      </div>
      {total.byProvider.map((p) => (
        <div key={`p-${p.key}`} className="spend-row t-meta fg-2">
          <span>{PROVIDERS[p.key] ?? p.key}</span>
          <Amount part={p} />
        </div>
      ))}
      {total.byCategory.length > 0 && <div className="spend-sep" />}
      {total.byCategory.map((c) => (
        <div key={`c-${c.key}`} className="spend-row t-meta fg-3">
          <span>{t(`spend.category.${c.key}`, { defaultValue: c.key })}</span>
          <Amount part={c} />
        </div>
      ))}
    </section>
  );
}

function SpendMenu() {
  const { t } = useTranslation();
  const scenario = useStudio((s) => s.scenario);
  const spend = useStudio((s) => s.spend);
  const assets = useStudio((s) => s.assets);
  const entries = useMemo(() => spendOf({ scenario, spend, assets }), [scenario, spend, assets]);
  // A minute tick, so "Today" starts at 0 after local midnight without a new ledger row.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);
  const sum = spendSummary(entries, now);
  return (
    <Popover
      align="end"
      trigger={
        <button type="button" className="tb-stat" aria-label={t("spend.label")}>
          <span className="t-label">{t("spend.today")}</span>
          <Amount part={sum.today} />
        </button>
      }
    >
      <div className="spend-pop">
        <SpendBlock title={t("spend.today")} total={sum.today} />
        <SpendBlock title={t("spend.month")} total={sum.month} />
        <p className="t-meta fg-3">{t("spend.hint")}</p>
      </div>
    </Popover>
  );
}

/** How long a drag must rest on a tab before the tab opens (spring-loading, as in the Finder). */
const SPRING_MS = 500;

const isMediaDrag = (dt: DataTransfer) =>
  [ASSET_MIME, ASSETS_MIME, "Files"].some((k) => dt.types.includes(k));

/** Asset ids of a Library/timeline drag: the multi-selection list, else the single id. */
function dropIds(dt: DataTransfer): string[] {
  try {
    const list: unknown = JSON.parse(dt.getData(ASSETS_MIME) || "[]");
    if (Array.isArray(list) && list.length) return list.filter((x) => typeof x === "string");
  } catch {
    // Malformed list: fall back to the single id.
  }
  const one = dt.getData(ASSET_MIME);
  return one ? [one] : [];
}

/**
 * Dragging a Library tile or a file onto a tab opens that page after a short rest, so the drag can
 * continue to a drop target there (Chat composer, Studio slots, References). Dropping right on the
 * Chat tab attaches to the chat's message.
 */
function useTabSpring(route: Route) {
  const timer = useRef<number | undefined>(undefined);
  const [over, setOver] = useState<Tab | null>(null);
  const stop = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    setOver(null);
  };
  // The drag usually ends on the opened page, where the tab never sees a dragleave.
  useEffect(() => {
    const end = () => {
      window.clearTimeout(timer.current);
      timer.current = undefined;
      setOver(null);
    };
    window.addEventListener("drop", end, true);
    window.addEventListener("dragend", end, true);
    return () => {
      end();
      window.removeEventListener("drop", end, true);
      window.removeEventListener("dragend", end, true);
    };
  }, []);
  return (tab: Tab) => ({
    "data-drop-over": over === tab || undefined,
    onDragEnter: (e: DragEvent) => {
      if (!isMediaDrag(e.dataTransfer)) return;
      setOver(tab);
      window.clearTimeout(timer.current);
      if (route !== tab) timer.current = window.setTimeout(() => navigate(tab), SPRING_MS);
    },
    onDragOver: (e: DragEvent) => {
      if (tab !== "chat" || !isMediaDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) stop();
    },
    onDrop: (e: DragEvent) => {
      if (tab !== "chat") return;
      e.preventDefault();
      stop();
      const ids = dropIds(e.dataTransfer);
      const files = Array.from(e.dataTransfer.files).filter((f) =>
        ["image/", "video/"].some((k) => f.type.startsWith(k)),
      );
      navigate("chat");
      if (ids.length) queueAttachments(ids);
      else
        void Promise.all(files.map((f) => actions.importAsset(f))).then((got) =>
          queueAttachments(got.filter((x): x is string => !!x)),
        );
    },
  });
}

const COMPACT_STEPS = 5;

/**
 * Steps the bar through `data-compact` levels (shell.css) until nothing is clipped. What fits depends
 * on content (jobs, spend, update notice, the platform's window controls), which media queries can't see.
 */
function useCompact() {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      const steps: number[] = [];
      el.dataset.compact = "";
      while (steps.length < COMPACT_STEPS && el.scrollWidth > el.clientWidth) {
        steps.push(steps.length + 1);
        el.dataset.compact = steps.join(" ");
      }
    };
    const ro = new ResizeObserver(fit);
    const mo = new MutationObserver(fit);
    ro.observe(el);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    fit();
    // Text measured with a fallback font can be wider than the real one.
    void document.fonts?.ready.then(fit);
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, []);
  return ref;
}

export function TopBar({ route, onPalette }: { route: Route; onPalette: () => void }) {
  const { t } = useTranslation();
  const router = useRouterStatus();
  const bar = useCompact();
  const nav = useIndicator<HTMLElement>('[aria-current="page"]', true);
  const spring = useTabSpring(route);
  const routerText = router
    ? t("router.label", {
        state: t(`router.state.${router.state}`),
        version: router.version ?? "?",
        port: router.port ?? "-",
      })
    : t("router.unknown");

  return (
    <header ref={bar} className="topbar" data-platform={platform} data-tauri-drag-region>
      <Tooltip content={t("beta.tooltip")}>
        <div className="wordmark" data-tauri-drag-region>
          <MonolithMark className="wordmark-mark" />
          <span className="wordmark-text">{t("app.wordmark")}</span>
        </div>
      </Tooltip>

      <ProjectMenu />

      <nav ref={nav} className="tabs ind ind-line" aria-label={t("nav.label")}>
        {TABS.map((tab) => (
          <Tooltip key={tab} content={t(`nav.${tab}`)} shortcut={`nav.${tab}`}>
            <a
              href={`#/${tab}`}
              className="tab"
              aria-current={route === tab ? "page" : undefined}
              {...spring(tab)}
              onClick={(e) => {
                e.preventDefault();
                navigate(tab);
              }}
            >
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

      <ActivityMenu />

      <SpendMenu />

      <Tooltip content={router?.error ? `${routerText}: ${router.error}` : routerText}>
        <div className="tb-stat" tabIndex={0} role="status">
          <StatusDot tone={router ? ROUTER_TONE[router.state] : undefined} />
          <span className="t-label">{t("router.short")}</span>
          <span className="t-mono fg-3 tb-hide-narrow">
            {router ? t(`router.state.${router.state}`) : t("router.offline")}
          </span>
        </div>
      </Tooltip>

      <ReloadButton />

      <IconButton
        label={t("support.tooltip")}
        icon={<Coffee />}
        className="tb-support"
        disabled={!inTauri}
        onClick={openKofi}
      />

      <IconButton label={t("help.title")} icon={<CircleHelp />} onClick={() => openHelp()} />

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

/** The only way to reload the WebView; warns while jobs run or a LoRA upload is going up. */
function ReloadButton() {
  const { t } = useTranslation();
  const running = useStudio((s) => s.assets.filter((a) => a.status === "running").length);
  const uploading = useStudio((s) => !!s.preflight.uploading && s.submitting);
  const [ask, setAsk] = useState(false);
  const reload = () => {
    saveDraft();
    window.location.reload();
  };
  return (
    <>
      <IconButton
        label={t("reload.label")}
        icon={<RotateCw />}
        onClick={() => (running || uploading ? setAsk(true) : reload())}
      />
      <Dialog
        open={ask}
        onOpenChange={setAsk}
        title={t("reload.title")}
        description={t(uploading ? "reload.uploading" : "reload.running", { count: running })}
        footer={
          <>
            <Button variant="ghost" data-autofocus onClick={() => setAsk(false)}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" onClick={reload}>
              {t("reload.confirm")}
            </Button>
          </>
        }
      />
    </>
  );
}
