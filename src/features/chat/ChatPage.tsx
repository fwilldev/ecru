import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Command } from "cmdk";
import {
  Check,
  ChevronDown,
  LoaderCircle,
  Pencil,
  Plus,
  PlugZap,
  Search,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import {
  Button,
  Dialog,
  EmptyState,
  IconButton,
  Input,
  Popover,
  ScrollArea,
  Select,
  Tooltip,
  cx,
  toast,
  tokenMs,
} from "../../components";
import logo from "../../assets/ecru-logo-cream.svg";
import type { LlmModel, LlmProvider } from "../../core";
import { actions, findAsset, live, useStudio } from "../../data/store";
import { useShortcut } from "../../shortcuts/registry";
import { openSettings } from "../../shell/routes";
import type { ChatInfo, ChatLlm, ChatPlan, ChatQuality, ChatThinking } from "./api";
import { chat, llm } from "./backend";
import {
  AssetPanel,
  AssetPanelContext,
  AssetPanelToggle,
  PANEL_DEFAULT_W,
  PANEL_MAX_W,
  PANEL_MIN_W,
} from "./AssetPanel";
import { ChatComposer, type ComposerHandle } from "./ChatComposer";
import { ChatSettings } from "./ChatSettings";
import { Message } from "./Message";
import { PlanCard } from "./PlanCard";
import {
  LAST_LLM,
  LAST_THINKING,
  NEW_CHAT,
  PREF_PREFIX,
  applyEvent,
  clearDraft,
  applyProgress,
  byActivity,
  defaultLlm,
  pendingPair,
  prefLines,
  prefsOf,
  providerModel,
  thinkingLevels,
  thinkingOf,
  type UiMessage,
} from "./state";

const fail = (title: string) => (e: unknown) =>
  toast({ tone: "err", title, description: String(e instanceof Error ? e.message : e) });

/** `#/chat#<chatId>/<messageId>`: the chat and message to open (Inspector "From chat"). */
const target = () => {
  const m = /^#\/?chat#([^/]+)(?:\/(.+))?$/.exec(window.location.hash);
  return m ? { chat: m[1] ?? "", message: m[2] ?? null } : null;
};

export function openChatAt(chatId: string, messageId?: string) {
  window.location.replace(`#/chat#${chatId}${messageId ? `/${messageId}` : ""}`);
}

const LIST_MIN_W = 200;
const LIST_MAX_W = 420;
const LIST_W_KEY = "ecru.chat.listWidth";

const PANEL_W_KEY = "ecru.chat.panelWidth";
const PANEL_OPEN_KEY = "ecru.chat.panelOpen";

export function ChatPage() {
  const [panelWidth, setPanelWidth] = useState(() => {
    const v = Number(localStorage.getItem(PANEL_W_KEY));
    return v >= PANEL_MIN_W && v <= PANEL_MAX_W ? v : PANEL_DEFAULT_W;
  });
  const [panelOpen, setPanelOpen] = useState(() => localStorage.getItem(PANEL_OPEN_KEY) === "1");
  // Transition only while toggling, so dragging a resize handle stays direct.
  const [sliding, setSliding] = useState(false);
  const togglePanel = (open: boolean) => {
    setSliding(true);
    setPanelOpen(open);
    localStorage.setItem(PANEL_OPEN_KEY, open ? "1" : "0");
    window.setTimeout(() => setSliding(false), 400);
  };
  useShortcut("asset.close", () => togglePanel(false), panelOpen);
  const [listWidth, setListWidth] = useState(() => {
    const v = Number(localStorage.getItem(LIST_W_KEY));
    return v >= LIST_MIN_W && v <= LIST_MAX_W ? v : 248;
  });
  const { t } = useTranslation();
  const [chats, setChats] = useState<ChatInfo[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [thread, setThread] = useState<UiMessage[]>([]);
  const [running, setRunning] = useState(false);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [providers, setProviders] = useState<LlmProvider[] | null>(null);
  const [draftLlm, setDraftLlm] = useState<ChatLlm | null>(null);
  // Quality, thinking and pins chosen before the first message; applied when the chat is created.
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [models, setModels] = useState<Record<string, LlmModel[]>>({});
  const [focusMsg, setFocusMsg] = useState<string | null>(null);
  const composer = useRef<ComposerHandle>(null);
  const main = useRef<HTMLElement>(null);
  // Composer rect before the first message docks it; the layout effect flies it from there.
  const flyFrom = useRef<DOMRect | null>(null);
  // Offsets of the hero text and idea chips while they animate out above the docked layout.
  const [leaving, setLeaving] = useState<{ intro: number; ideas: number } | null>(null);
  const hero = thread.length === 0;
  const active = chats.find((c) => c.id === activeId) ?? null;
  const currentLlm = active?.llm ?? draftLlm;
  const quality = active?.quality ?? draft.quality;
  const pinned = active?.pinned ?? draft.pinned;
  const prefs = useMemo(() => prefsOf(settings), [settings]);
  const resultIds = useMemo(() => [...new Set(thread.flatMap((m) => m.assetIds))], [thread]);
  const panelApi = useMemo(
    () => ({
      show: (id: string) => {
        actions.select(id, false);
        if (!panelOpen) togglePanel(true);
      },
    }),
    [panelOpen],
  );

  const loadList = useCallback(
    () => chat.chatsList().then((l) => setChats(byActivity(l)), fail(t("chat.loadFailed"))),
    [t],
  );

  const open = useCallback(
    (id: string | null, messageId?: string | null) => {
      setActiveId(id);
      setFocusMsg(messageId ?? null);
      if (!id) {
        setThread([]);
        setRunning(false);
        return;
      }
      chat.chatGet(id).then(
        (f) => {
          setThread(f.messages);
          setRunning(f.running);
        },
        fail(t("chat.loadFailed")),
      );
    },
    [t],
  );

  useEffect(() => {
    void loadList().then(() => {
      const to = target();
      if (to) open(to.chat, to.message);
    });
    void llm.settings().then(setSettings, () => undefined);
    void llm.providers().then(setProviders, () => setProviders([]));
    void live.loadReferences();
    const onHash = () => {
      const to = target();
      if (to) void loadList().then(() => open(to.chat, to.message));
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [loadList, open]);

  // An answer that streamed when the page opened: poll until the core finished it.
  useEffect(() => {
    if (!running || !activeId || thread.some((m) => m.streaming)) return;
    const id = setInterval(() => {
      chat.chatGet(activeId).then(
        (f) => {
          setThread(f.messages);
          setRunning(f.running);
        },
        () => undefined,
      );
    }, 2000);
    return () => clearInterval(id);
  }, [running, activeId, thread]);

  useLayoutEffect(() => {
    const from = flyFrom.current;
    flyFrom.current = null;
    const box = main.current?.querySelector<HTMLElement>(".chat-composer");
    if (hero || !from || !box) return;
    const to = box.getBoundingClientRect();
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    box.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], {
      duration: tokenMs(box, "--dur-slow"),
      easing: getComputedStyle(box).getPropertyValue("--ease-emphasized").trim(),
    });
  }, [hero]);

  /** Captures the centred layout right before the first message docks the composer. */
  const depart = () => {
    const root = main.current;
    const box = root?.querySelector<HTMLElement>(".chat-composer");
    if (!root || !box || !tokenMs(root, "--dur-slow")) return;
    flyFrom.current = box.getBoundingClientRect();
    const top = (sel: string) => root.querySelector<HTMLElement>(sel)?.offsetTop ?? 0;
    setLeaving({ intro: top(".chat-hero-intro"), ideas: top(".chat-ideas") });
  };

  const fallbackLlm = providers ? defaultLlm(settings, providers) : null;
  const llmChoice = currentLlm ?? fallbackLlm;
  const pid = llmChoice?.providerId;
  useEffect(() => {
    if (!pid || models[pid]) return;
    llm.models(pid).then(
      (l) => setModels((m) => ({ ...m, [pid]: l })),
      () => setModels((m) => ({ ...m, [pid]: [] })),
    );
  }, [pid, models]);
  const api = providers?.find((p) => p.id === pid)?.api;
  const chosenModel = pid ? models[pid]?.find((m) => m.id === llmChoice?.model) : undefined;
  const thinking = thinkingOf(
    active ? active.thinking : draft.thinking,
    settings[LAST_THINKING],
    chosenModel,
    api,
  );

  const setSetting = (key: string, value: string) => {
    setSettings((s) => ({ ...s, [key]: value }));
    llm.set(key, value).catch(fail(t("chat.settingFailed")));
  };

  const patchChat = (patch: Parameters<typeof chat.chatSetLlm>[1]) => {
    if (!active) {
      setDraft((d) => ({
        quality: patch.quality ?? d.quality,
        thinking: patch.thinking ?? d.thinking,
        pinned: patch.pinned ?? d.pinned,
      }));
      return;
    }
    setChats((l) => l.map((c) => (c.id === active.id ? { ...c, ...patch } : c)));
    chat.chatSetLlm(active.id, patch).catch(fail(t("chat.settingFailed")));
  };

  const pickLlm = (next: ChatLlm) => {
    setSetting(LAST_LLM, JSON.stringify(next));
    if (active) patchChat({ llm: next });
    else setDraftLlm(next);
  };

  const pickThinking = (v: ChatThinking) => {
    setSetting(LAST_THINKING, v);
    patchChat({ thinking: v });
  };

  const newChat = async () => {
    let c = await chat.chatCreate(undefined, llmChoice ?? undefined);
    if (draft.quality !== c.quality || draft.thinking || Object.keys(draft.pinned).length) {
      c = await chat.chatSetLlm(c.id, { ...draft, thinking: draft.thinking ?? undefined });
      setDraft(EMPTY_DRAFT);
    }
    setChats((l) => byActivity([c, ...l]));
    setThread([]);
    setActiveId(c.id);
    composer.current?.focus();
    return c;
  };

  const send = async (text: string, attachments: string[]) => {
    if (!llmChoice) {
      toast({ tone: "warn", title: t("chat.needsLlm") });
      return false;
    }
    let c = active;
    try {
      c ??= await newChat();
    } catch (e) {
      fail(t("chat.createFailed"))(e);
      return false;
    }
    const chatId = c.id;
    if (hero) depart();
    setThread((l) => [...l, ...pendingPair(chatId, text, attachments, Date.now())]);
    setRunning(true);
    await chat
      .chatSend(
        {
          chatId,
          text,
          attachments,
          llm: c.llm ? undefined : llmChoice,
          quality: c.quality,
          thinking: thinking.value,
          preferences: prefLines(prefs),
        },
        (e) => {
          if (e.type === "title")
            setChats((l) => l.map((x) => (x.id === chatId ? { ...x, title: e.title } : x)));
          setThread((l) => applyEvent(l, e));
        },
      )
      .catch((e) =>
        setThread((l) => applyEvent(l, { type: "error", messageId: "", message: String(e) })),
      );
    setRunning(false);
    void loadList();
    return true;
  };

  const runPlan = async (messageId: string, plan: ChatPlan, edited: ChatPlan | null) => {
    const onProgress = (p: Parameters<typeof applyProgress>[1]) => {
      setThread((l) => applyProgress(l, p));
      // Results the store does not know yet (SVGs, chains): reload the library once.
      if (p.status === "done" && p.assetIds.some((id) => !findAsset(id)))
        void live.loadLibrary(true);
    };
    if (edited) setThread((l) => l.map((m) => (m.id === messageId ? { ...m, plan: edited } : m)));
    await chat
      .chatPlanRun(plan.id, edited, onProgress)
      .then(onProgress, fail(t("chat.plan.runFailed")));
  };

  const discard = (planId: string, messageId: string) => {
    setThread((l) => l.map((m) => (m.id === messageId ? { ...m, planStatus: "cancelled" } : m)));
    chat.chatPlanCancel(planId).catch(fail(t("chat.plan.cancelFailed")));
  };

  const rememberSwap = (task: string, from: string, to: string) =>
    setSetting(`${PREF_PREFIX}${task}`, JSON.stringify({ model: to, over: from }));

  if (providers && !providers.some((p) => p.keySet)) {
    return (
      <div className="page chat-page">
        <div className="page-body">
          <EmptyState
            icon={<PlugZap />}
            title={t("chat.noLlmTitle")}
            body={t("chat.noLlmBody")}
            actions={
              <Button variant="primary" onClick={() => openSettings("providers", "providers.text")}>
                {t("common.openSettings")}
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  return (
    <div
      className={cx("page chat-page", sliding && "is-sliding")}
      style={{
        gridTemplateColumns: `${listWidth}px minmax(0, 1fr) ${panelOpen ? panelWidth : 0}px`,
      }}
    >
      <AssetPanelContext.Provider value={panelApi}>
        <ChatList
          width={listWidth}
          onWidth={setListWidth}
          chats={chats}
          activeId={activeId}
          onOpen={(id) => open(id)}
          onNew={() => void newChat().catch(fail(t("chat.createFailed")))}
          onRename={(id, title) => {
            setChats((l) => l.map((c) => (c.id === id ? { ...c, title } : c)));
            chat.chatRename(id, title).catch(fail(t("chat.renameFailed")));
          }}
          onDelete={(id) => {
            setChats((l) => l.filter((c) => c.id !== id));
            clearDraft(id);
            if (id === activeId) open(null);
            chat.chatDelete(id).catch(fail(t("chat.deleteFailed")));
          }}
        />
        <section ref={main} className={cx("chat-main", hero && "is-hero")}>
          <header className="chat-head">
            <h2 className="t-panel chat-title">{active?.title ?? t("chat.newTitle")}</h2>
            <AssetPanelToggle open={panelOpen} onClick={() => togglePanel(!panelOpen)} />
          </header>
          {hero ? (
            <HeroIntro />
          ) : (
            <Thread
              messages={thread}
              focus={focusMsg}
              onSuggest={(text) => composer.current?.prefill(text)}
              onPrompt={(text) => void send(text, [])}
              onDesignSaved={(messageId, id) =>
                setThread((l) =>
                  l.map((m) => (m.id === messageId ? { ...m, assetIds: [...m.assetIds, id] } : m)),
                )
              }
              renderPlan={(m) =>
                active && m.plan ? (
                  <PlanCard
                    chatId={active.id}
                    message={m}
                    onRun={(edited) => runPlan(m.id, m.plan as ChatPlan, edited)}
                    onDiscard={() => discard((m.plan as ChatPlan).id, m.id)}
                    onCancel={() =>
                      chat
                        .chatPlanCancel((m.plan as ChatPlan).id)
                        .catch(fail(t("chat.plan.cancelFailed")))
                    }
                    onSwap={rememberSwap}
                  />
                ) : null
              }
            />
          )}
          <ChatComposer
            ref={composer}
            draftId={activeId ?? NEW_CHAT}
            running={running}
            toolbar={
              <>
                <LlmPicker
                  providers={providers ?? []}
                  settings={settings}
                  models={models}
                  value={llmChoice}
                  onChange={pickLlm}
                />
                <ThinkingSelect
                  value={thinking.value}
                  disabled={thinking.disabled}
                  levels={thinkingLevels(api)}
                  onChange={pickThinking}
                />
                <Select
                  compact
                  aria-label={t("chat.settings.quality")}
                  value={quality}
                  onValueChange={(q) => patchChat({ quality: q as ChatQuality })}
                  options={(["quality", "balanced", "cheap"] as const).map((q) => ({
                    value: q,
                    label: t(`chat.quality.${q}`),
                  }))}
                />
                <span className="chat-models">
                  <Popover
                    className="chat-settings"
                    trigger={
                      <Button size="sm" variant="ghost" icon={<SlidersHorizontal />}>
                        {t("chat.settings.button")}
                      </Button>
                    }
                  >
                    <ChatSettings
                      pinned={pinned}
                      prefs={prefs}
                      onPinned={(p) => patchChat({ pinned: p })}
                      onResetPref={(task) => setSetting(`${PREF_PREFIX}${task}`, "")}
                    />
                  </Popover>
                  {Object.keys(pinned).length > 0 && (
                    <span className="chat-models-dot" title={t("chat.settings.pinnedBadge")} />
                  )}
                </span>
              </>
            }
            onSend={send}
            onStop={() => activeId && chat.chatCancel(activeId).catch(fail(t("chat.stopFailed")))}
          />
          {hero && <Ideas onPrompt={(text) => void send(text, [])} />}
          {leaving && (
            <>
              <HeroIntro top={leaving.intro} onDone={() => setLeaving(null)} />
              <Ideas top={leaving.ideas} />
            </>
          )}
        </section>
        <AssetPanel
          ids={resultIds}
          width={panelWidth}
          onWidth={setPanelWidth}
          onSave={(w) => localStorage.setItem(PANEL_W_KEY, String(w))}
          onClose={() => togglePanel(false)}
          onAttach={(id) => composer.current?.attach([id])}
        />
      </AssetPanelContext.Provider>
    </div>
  );
}

interface Draft {
  quality: ChatQuality;
  thinking: ChatThinking | null;
  pinned: Record<string, string>;
}
const EMPTY_DRAFT: Draft = { quality: "balanced", thinking: null, pinned: {} };

/** Off/Low/Medium/High (Max for Claude Code); disabled with a reason when the model cannot think. */
function ThinkingSelect({
  value,
  disabled,
  levels,
  onChange,
}: {
  value: ChatThinking;
  disabled: boolean;
  levels: ChatThinking[];
  onChange: (v: ChatThinking) => void;
}) {
  const { t } = useTranslation();
  const select = (
    <Select
      compact
      aria-label={t("chat.thinking.label")}
      value={value}
      disabled={disabled}
      onValueChange={(v) => onChange(v as ChatThinking)}
      options={levels.map((l) => ({ value: l, label: t(`chat.thinking.${l}`) }))}
    />
  );
  // A disabled trigger gets no pointer events; the wrapper carries the tooltip.
  return disabled ? (
    <Tooltip content={t("chat.thinking.unsupported")}>
      <span className="chat-thinking-off" tabIndex={0}>
        {select}
      </span>
    </Tooltip>
  ) : (
    select
  );
}

function ChatList({
  width,
  onWidth,
  chats,
  activeId,
  onOpen,
  onNew,
  onRename,
  onDelete,
}: {
  chats: ChatInfo[];
  activeId: string | null;
  onOpen: (id: string) => void;
  onNew: () => void;
  onRename: (id: string, title: string) => void;
  width: number;
  onWidth: (w: number) => void;
  onDelete: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState<ChatInfo | null>(null);
  const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
  const save = (w: number) => localStorage.setItem(LIST_W_KEY, String(w));
  const clamp = (w: number) => Math.max(LIST_MIN_W, Math.min(LIST_MAX_W, w));
  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    let w = width;
    const move = (ev: PointerEvent) => {
      w = clamp(width + ev.clientX - x0);
      onWidth(w);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      save(w);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };
  return (
    <aside className="chat-list">
      <div
        className="composer-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label={t("studio.resize")}
        aria-valuemin={LIST_MIN_W}
        aria-valuemax={LIST_MAX_W}
        aria-valuenow={width}
        tabIndex={0}
        onPointerDown={startResize}
        onDoubleClick={() => {
          onWidth(248);
          save(248);
        }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          const w = clamp(width + (e.key === "ArrowLeft" ? -16 : 16));
          onWidth(w);
          save(w);
        }}
      />
      <div className="chat-list-head">
        <span className="t-label">{t("nav.chat")}</span>
        <Button size="sm" icon={<Plus />} onClick={onNew}>
          {t("chat.new")}
        </Button>
      </div>
      <ScrollArea className="chat-list-body">
        {chats.length === 0 && <p className="t-meta fg-3 chat-list-empty">{t("chat.noChats")}</p>}
        <ul>
          {chats.map((c) => (
            <li key={c.id} className={cx("chat-item", c.id === activeId && "is-active")}>
              {renaming === c.id ? (
                <form
                  className="chat-rename"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (name.trim()) onRename(c.id, name.trim());
                    setRenaming(null);
                  }}
                >
                  <Input
                    autoFocus
                    aria-label={t("chat.rename")}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onBlur={() => setRenaming(null)}
                    onKeyDown={(e) => e.key === "Escape" && setRenaming(null)}
                  />
                </form>
              ) : (
                <>
                  <button
                    type="button"
                    className="chat-item-open"
                    aria-current={c.id === activeId ? "page" : undefined}
                    onClick={() => onOpen(c.id)}
                  >
                    <span className="chat-item-title">{c.title}</span>
                    <span className="t-mono t-meta fg-3">{when.format(c.updatedAt)}</span>
                  </button>
                  <span className="chat-item-actions">
                    <IconButton
                      size="sm"
                      label={t("chat.rename")}
                      icon={<Pencil />}
                      onClick={() => {
                        setName(c.title);
                        setRenaming(c.id);
                      }}
                    />
                    <IconButton
                      size="sm"
                      label={t("chat.delete")}
                      icon={<Trash2 />}
                      onClick={() => setDeleting(c)}
                    />
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      </ScrollArea>
      <Dialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t("chat.deleteTitle")}
        description={t("chat.deleteBody", { title: deleting?.title ?? "" })}
        footer={
          <>
            <Button variant="ghost" data-autofocus onClick={() => setDeleting(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (deleting) onDelete(deleting.id);
                setDeleting(null);
              }}
            >
              {t("chat.delete")}
            </Button>
          </>
        }
      />
    </aside>
  );
}

/** Provider + model of the chat LLM; models that cannot call tools are disabled. Never auto-picked mid-chat. */
function LlmPicker({
  providers,
  settings,
  models,
  value,
  onChange,
}: {
  providers: LlmProvider[];
  settings: Record<string, string>;
  /** Loaded per provider by the page (it also needs the chosen model's flags). */
  models: Record<string, LlmModel[]>;
  value: ChatLlm | null;
  onChange: (l: ChatLlm) => void;
}) {
  const { t } = useTranslation();
  const ready = providers.filter((p) => p.keySet);
  const pid = value?.providerId;
  const list = (pid && models[pid]) || [];
  const loading = !!pid && !models[pid];
  const hint = (m: LlmModel) =>
    m.tools === false
      ? ` ${t("intel.noTools")}`
      : m.tools == null
        ? ` ${t("intel.toolsUnknown")}`
        : "";
  const chosen = list.find((m) => m.id === value?.model);
  // The saved model stays selectable while the live list loads or lacks it.
  const rows: LlmModel[] =
    value?.model && !chosen ? [{ id: value.model, name: value.model } as LlmModel, ...list] : list;
  const provider = ready.find((p) => p.id === pid);
  const label = value?.model
    ? `${provider?.name ?? pid} · ${chosen?.name ?? value.model}`
    : t("chat.llm.pickModel");
  return (
    <Popover
      className="chat-llm"
      trigger={
        <Button size="sm" variant="ghost" aria-label={t("chat.llm.model")} className="chat-llm-btn">
          <span className="chat-llm-label">{label}</span>
          <ChevronDown aria-hidden />
        </Button>
      }
    >
      <Select
        compact
        aria-label={t("chat.llm.provider")}
        value={pid}
        placeholder={t("chat.llm.pickProvider")}
        onValueChange={(id) => {
          const p = ready.find((x) => x.id === id);
          if (p) onChange({ providerId: p.id, model: providerModel(settings, p) });
        }}
        options={ready.map((p) => ({ value: p.id, label: p.name }))}
      />
      <Command className="cmd" loop>
        <div className="cmd-input">
          <Search aria-hidden />
          <Command.Input aria-label={t("chat.llm.search")} placeholder={t("chat.llm.search")} />
        </div>
        <Command.List className="cmd-list">
          {loading ? (
            <Command.Loading>
              <div className="cmd-empty chat-llm-loading" role="status">
                <LoaderCircle className="spin" aria-hidden />
                {t("chat.llm.loading")}
              </div>
            </Command.Loading>
          ) : (
            <Command.Empty className="cmd-empty">{t("chat.llm.none")}</Command.Empty>
          )}
          {rows.map((m: LlmModel) => (
            <Command.Item
              key={m.id}
              value={`${m.name} ${m.id}`}
              disabled={m.tools === false}
              className="menu-item"
              onSelect={() => pid && onChange({ providerId: pid, model: m.id })}
            >
              <span className="menu-text">
                {m.name}
                {/* The saved model's placeholder row knows nothing about tools until the list is there. */}
                {!(loading && m.id === value?.model) && hint(m)}
              </span>
              {m.id === value?.model && <Check aria-hidden />}
            </Command.Item>
          ))}
        </Command.List>
      </Command>
      {chosen?.tools == null && chosen && (
        <span className="t-meta warn-text chat-llm-hint">{t("chat.llm.toolsUnknown")}</span>
      )}
    </Popover>
  );
}

function Thread({
  messages,
  focus,
  onSuggest,
  onPrompt,
  onDesignSaved,
  renderPlan,
}: {
  messages: UiMessage[];
  focus: string | null;
  onSuggest: (text: string) => void;
  onPrompt: (text: string) => void;
  onDesignSaved: (messageId: string, assetId: string) => void;
  renderPlan: (m: UiMessage) => ReactNode;
}) {
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const tail = messages
    .map((m) => `${m.content.text.length}:${m.planStatus}:${m.content.toolCalls.length}`)
    .join("|");
  // Follow the stream and new results only while the user stays at the bottom.
  useEffect(() => {
    if (!focus && atBottom.current) end.current?.scrollIntoView({ block: "end" });
  }, [tail, focus]);
  useEffect(() => {
    if (!focus) return;
    box.current
      ?.querySelector(`[data-msg="${CSS.escape(focus)}"]`)
      ?.scrollIntoView({ block: "center" });
  }, [focus, messages.length]);
  useStudio((s) => s.assets.length);

  return (
    <div
      className="chat-thread"
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget;
        atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
    >
      <div className="chat-thread-inner">
        {messages.map((m) => (
          <Message
            key={m.id}
            message={m}
            focused={m.id === focus}
            plan={renderPlan(m)}
            onSuggest={onSuggest}
            onPrompt={onPrompt}
            onDesignSaved={(id) => onDesignSaved(m.id, id)}
          />
        ))}
        <div ref={end} />
      </div>
    </div>
  );
}

/** Logo, title and body of a new chat; with `top` it is the copy that animates out once the chat starts. */
function HeroIntro({ top, onDone }: { top?: number; onDone?: () => void }) {
  const { t } = useTranslation();
  const ghost = top !== undefined;
  return (
    <div
      className={cx("chat-hero-intro", ghost && "is-leaving")}
      style={ghost ? { top } : undefined}
      aria-hidden={ghost || undefined}
      onAnimationEnd={(e) => e.target === e.currentTarget && onDone?.()}
    >
      <img src={logo} alt="" className="chat-empty-logo" />
      <h3 className="t-page">{t("chat.emptyTitle")}</h3>
      <p className="fg-2">{t("chat.emptyBody")}</p>
    </div>
  );
}

const IDEAS = ["chat.ideas.portrait", "chat.ideas.video", "chat.ideas.logo"] as const;

/** Starter prompts under the centred composer. */
function Ideas({ top, onPrompt }: { top?: number; onPrompt?: (text: string) => void }) {
  const { t } = useTranslation();
  const ghost = top !== undefined;
  return (
    <div
      className={cx("chat-ideas", ghost && "is-leaving")}
      style={ghost ? { top } : undefined}
      inert={ghost}
    >
      {IDEAS.map((k) => (
        <button key={k} type="button" className="chip" onClick={() => onPrompt?.(t(k))}>
          {t(k)}
        </button>
      ))}
    </div>
  );
}
