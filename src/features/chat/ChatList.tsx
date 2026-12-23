import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { Check, ListChecks, PanelLeftClose, Pencil, Plus, Search, Trash2 } from "lucide-react";
import {
  Button,
  Checkbox,
  Dialog,
  IconButton,
  Input,
  ScrollArea,
  cx,
  toast,
} from "../../components";
import type { ChatHit, ChatInfo } from "./api";
import { chat } from "./backend";
import { hasWords, idRange, markParts, searchWords } from "./state";

export const LIST_MIN_W = 200;
export const LIST_MAX_W = 420;
export const LIST_DEFAULT_W = 248;
export const LIST_W_KEY = "ecru.chat.listWidth";
/** Wait after the last key before the messages are searched. */
const SEARCH_MS = 180;

const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

interface ChatListProps {
  chats: ChatInfo[];
  activeId: string | null;
  open: boolean;
  onCollapse: () => void;
  /** `messageId`: the message a search found. */
  onOpen: (id: string, messageId?: string) => void;
  onNew: () => void;
  onRename: (id: string, title: string) => void;
  onDelete: (ids: string[]) => void;
  width: number;
  onWidth: (w: number) => void;
}

/**
 * The chat page's left column: new chat, search over titles and messages, and the chats by last
 * activity. "Select" (or Cmd/Ctrl- and Shift-click) picks several chats to delete at once.
 */
export function ChatList({
  chats,
  activeId,
  open,
  onCollapse,
  onOpen,
  onNew,
  onRename,
  onDelete,
  width,
  onWidth,
}: ChatListProps) {
  const { t } = useTranslation();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState<ChatInfo[] | null>(null);
  const [query, setQuery] = useState("");
  const words = searchWords(query);
  const hits = useChatHits(query.trim(), chats);
  /** Null: not selecting. */
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const anchor = useRef<string | null>(null);

  const shown = words.length
    ? chats.filter((c) => hasWords(c.title, words) || hits.has(c.id))
    : chats;
  // Only what the list shows counts: a search never leaves hidden chats marked for deletion.
  const picked = selected ? shown.filter((c) => selected.has(c.id)) : [];

  const stopSelecting = () => {
    setSelected(null);
    anchor.current = null;
  };
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    anchor.current = id;
    setSelected(next);
  };
  const extend = (id: string) => {
    const range = idRange(
      shown.map((c) => c.id),
      anchor.current ?? activeId,
      id,
    );
    setSelected(new Set([...(selected ?? []), ...range]));
    anchor.current = id;
  };

  const selecting = !!selected;
  const asking = !!deleting;
  useEffect(() => {
    if (!selecting || asking) return;
    // Capture: Escape leaves the selection first, not the details panel.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setSelected(null);
      anchor.current = null;
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [selecting, asking]);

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
    // Collapsed, the column is 0 wide; `inert` keeps its controls out of the tab order.
    <aside className="chat-list-slot" aria-label={t("nav.chat")} inert={!open}>
      <div className="chat-list" style={{ width }}>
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
            onWidth(LIST_DEFAULT_W);
            save(LIST_DEFAULT_W);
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
          <IconButton
            size="sm"
            label={t("chat.list.collapse")}
            icon={<PanelLeftClose />}
            shortcut="chat.list"
            onClick={onCollapse}
          />
          <span className="t-label">{t("nav.chat")}</span>
          <Button size="sm" icon={<Plus />} onClick={onNew}>
            {t("chat.new")}
          </Button>
        </div>
        <div className="chat-list-tools">
          <Input
            type="search"
            icon={<Search aria-hidden />}
            aria-label={t("chat.list.search")}
            placeholder={t("chat.list.search")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
          />
          <IconButton
            size="sm"
            label={t(selecting ? "chat.list.cancel" : "chat.list.select")}
            icon={<ListChecks />}
            aria-pressed={selecting}
            active={selecting}
            disabled={!chats.length}
            onClick={() => (selecting ? stopSelecting() : setSelected(new Set()))}
          />
        </div>
        {selecting && (
          <div className="chat-list-selection">
            <Checkbox
              label={t("chat.list.selected", { count: picked.length })}
              checked={
                picked.length > 0 && (picked.length === shown.length ? true : "indeterminate")
              }
              onCheckedChange={() =>
                setSelected(new Set(picked.length === shown.length ? [] : shown.map((c) => c.id)))
              }
            />
            <span className="spacer" />
            <Button
              size="sm"
              variant="danger"
              icon={<Trash2 />}
              disabled={!picked.length}
              onClick={() => setDeleting(picked)}
            >
              {t("chat.list.delete")}
            </Button>
          </div>
        )}
        <ScrollArea className="chat-list-body">
          {shown.length === 0 && (
            <p className="t-meta fg-3 chat-list-empty">
              {t(words.length ? "chat.list.noMatch" : "chat.noChats")}
            </p>
          )}
          <ul>
            {shown.map((c) => {
              const hit = words.length ? hits.get(c.id) : undefined;
              const on = !!selected?.has(c.id);
              return (
                <li
                  key={c.id}
                  className={cx("chat-item", c.id === activeId && "is-active", on && "is-selected")}
                >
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
                        aria-pressed={selecting ? on : undefined}
                        onClick={(e) => {
                          if (e.shiftKey) extend(c.id);
                          else if (selecting || e.metaKey || e.ctrlKey) toggle(c.id);
                          else onOpen(c.id, hit?.messageId);
                        }}
                      >
                        {selecting && (
                          <span
                            className="checkbox"
                            data-state={on ? "checked" : "unchecked"}
                            aria-hidden
                          >
                            {on && <Check />}
                          </span>
                        )}
                        <span className="chat-item-text">
                          <span className="chat-item-title" title={c.title}>
                            <Marked text={c.title} words={words} />
                          </span>
                          {hit && (
                            <span className="t-meta chat-item-hit">
                              <Marked text={hit.snippet} words={words} />
                            </span>
                          )}
                          <time
                            className="t-mono t-meta fg-3 chat-item-when"
                            dateTime={new Date(c.updatedAt).toISOString()}
                          >
                            {when.format(c.updatedAt)}
                          </time>
                        </span>
                      </button>
                      {!selecting && (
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
                            onClick={() => setDeleting([c])}
                          />
                        </span>
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </ScrollArea>
      </div>
      <Dialog
        open={asking}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t("chat.deleteTitle", { count: deleting?.length ?? 1 })}
        description={t("chat.deleteBody", {
          count: deleting?.length ?? 1,
          title: deleting?.[0]?.title ?? "",
        })}
        footer={
          <>
            <Button variant="ghost" data-autofocus onClick={() => setDeleting(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (deleting) onDelete(deleting.map((c) => c.id));
                setDeleting(null);
                stopSelecting();
              }}
            >
              {t("chat.deleteConfirm", { count: deleting?.length ?? 1 })}
            </Button>
          </>
        }
      />
    </aside>
  );
}

const NO_HITS: ReadonlyMap<string, ChatHit> = new Map();

/** The messages found for `query`, per chat; the last result stays until the next one is there. */
function useChatHits(query: string, chats: ChatInfo[]) {
  const { t } = useTranslation();
  const [hits, setHits] = useState(NO_HITS);
  useEffect(() => {
    if (!query) return;
    let live = true;
    const id = window.setTimeout(() => {
      chat.chatSearch(query).then(
        (l) => live && setHits(new Map(l.map((h) => [h.chatId, h]))),
        (e: unknown) => {
          if (!live) return;
          setHits(NO_HITS);
          toast({ tone: "err", title: t("chat.list.searchFailed"), description: String(e) });
        },
      );
    }, SEARCH_MS);
    return () => {
      live = false;
      window.clearTimeout(id);
    };
    // `chats`: a new or finished answer may match too.
  }, [query, chats, t]);
  return hits;
}

/** The text with the searched words marked. */
function Marked({ text, words }: { text: string; words: string[] }) {
  return markParts(text, words).map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p));
}
