import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowUp,
  ImagePlus,
  LayoutTemplate,
  Palette,
  Paperclip,
  Square,
  Upload,
  User,
  X,
} from "lucide-react";
import {
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  cx,
  tokenMs,
} from "../../components";
import { ASSETS_MIME, ASSET_MIME, mediaOf } from "../../data/assets";
import { characterOutfits } from "../../characters/characters";
import { actions, useStudio } from "../../data/store";
import { AssetPicker } from "../references/common";
import { ChatThumb } from "./Gallery";
import { insertMention, mentionQuery, onQueued, readDraft, takeQueued, writeDraft } from "./state";
import { useTemplateStore } from "../templates/store";

export interface ComposerHandle {
  focus: () => void;
  prefill: (text: string) => void;
  /** Adds library assets to the next message's attachments. */
  attach: (ids: string[]) => void;
}

interface Suggestion {
  key: string;
  label: string;
  sub?: string;
  thumb?: string;
  assetId?: string;
  icon?: "template" | "brand";
}

/**
 * Multiline input: Enter sends, Shift+Enter breaks; attachments by picker, file dialog, drag, drop and
 * paste; @ mentions. Unsent text and attachments are kept per chat (`draftId`) as a draft.
 */
export function ChatComposer({
  ref,
  draftId,
  running,
  toolbar,
  onSend,
  onStop,
}: {
  ref: Ref<ComposerHandle>;
  /** Chat id the draft belongs to (`NEW_CHAT` before the chat exists). */
  draftId: string;
  running: boolean;
  /** Model, quality and settings controls; rendered in the box next to the attach button. */
  toolbar: ReactNode;
  onSend: (text: string, attachments: string[]) => Promise<boolean>;
  onStop: () => void;
}) {
  const { t } = useTranslation();
  const [draftFor, setDraftFor] = useState(draftId);
  const [text, setText] = useState(() => readDraft(draftId).text);
  const [attachments, setAttachments] = useState<string[]>(() => readDraft(draftId).attachments);
  // Another chat opened: show its draft (adjusted while rendering, so no frame shows the old one).
  if (draftFor !== draftId) {
    const d = readDraft(draftId);
    setDraftFor(draftId);
    setText(d.text);
    setAttachments(d.attachments);
  }
  useEffect(() => writeDraft(draftId, { text, attachments }), [draftId, text, attachments]);
  const [picking, setPicking] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const characters = useStudio((s) => s.characters);
  const { templates, brands } = useTemplateStore();
  const recent = useStudio((s) => s.assets);
  const blurAll = useStudio((s) => s.blurAll);
  const revealed = useStudio((s) => s.revealed);

  useImperativeHandle(ref, () => ({
    focus: () => box.current?.focus(),
    prefill: (next) => {
      setText(next);
      requestAnimationFrame(() => {
        box.current?.focus();
        box.current?.setSelectionRange(next.length, next.length);
      });
    },
    attach: (ids) => setAttachments((l) => [...l, ...ids.filter((id) => !l.includes(id))]),
  }));

  // The chip scales out first; WAAPI resolves at once when the duration token is 0 (reduced motion).
  const detach = (id: string, el: HTMLElement | null) => {
    const drop = () => setAttachments((l) => l.filter((x) => x !== id));
    if (!el) return drop();
    const pop = getComputedStyle(el).getPropertyValue("--scale-pop").trim();
    el.animate([{}, { opacity: 0, transform: `scale(${pop})` }], {
      duration: tokenMs(el, "--dur-exit"),
      easing: getComputedStyle(el).getPropertyValue("--ease-out").trim(),
      fill: "forwards",
    }).finished.then(drop, drop);
  };

  const attach = (ids: string[]) =>
    setAttachments((l) => [...l, ...ids.filter((id) => !l.includes(id))]);

  // Tiles dropped on the Chat tab from another page.
  useEffect(() => {
    const take = () => {
      const ids = takeQueued();
      if (ids.length) setAttachments((l) => [...l, ...ids.filter((id) => !l.includes(id))]);
    };
    take();
    return onQueued(take);
  }, []);

  const suggestions: Suggestion[] = mention
    ? [
        ...characters.flatMap((ch) => [
          { key: ch.id, label: ch.name, sub: t("chat.mention.character") },
          ...characterOutfits(ch).map((o) => ({
            key: `${ch.id}:${o.name}`,
            label: t("chat.mention.outfitLabel", { name: ch.name, outfit: o.name }),
            sub: t("chat.mention.outfit"),
          })),
        ]),
        ...templates.map((tpl) => ({
          key: `template:${tpl.id}`,
          label: tpl.name,
          sub: t("chat.mention.template"),
          icon: "template" as const,
        })),
        ...brands.map((b) => ({
          key: `brand:${b.id}`,
          label: b.name,
          sub: t("chat.mention.brand"),
          icon: "brand" as const,
        })),
        ...recent
          .filter((a) => a.status === "done")
          .slice(-8)
          .reverse()
          .map((a) => ({
            key: a.id,
            label: a.id,
            sub: a.prompt || a.modelName,
            thumb: mediaOf(a).thumb,
            assetId: a.id,
          })),
      ]
        .filter((s) => s.label.toLowerCase().includes(mention.query.toLowerCase()))
        .slice(0, 8)
    : [];

  const pick = (s: Suggestion) => {
    const el = box.current;
    if (!mention || !el) return;
    const next = insertMention(text, mention.start, el.selectionStart, s.label);
    setText(next.text);
    if (s.assetId) attach([s.assetId]);
    setMention(null);
    requestAnimationFrame(() => el.setSelectionRange(next.caret, next.caret));
  };

  const submit = async () => {
    const body = text.trim();
    if (!body || running) return;
    const sent = attachments;
    setText("");
    setAttachments([]);
    setMention(null);
    if (!(await onSend(body, sent))) {
      setText(body);
      setAttachments(sent);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const by = e.key === "ArrowDown" ? 1 : -1;
        setActive((i) => (i + by + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const s = suggestions[Math.min(active, suggestions.length - 1)];
        if (s) pick(s);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMention(null);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  const importFiles = async (files: File[]) => {
    const media = files.filter((f) => ["image/", "video/"].some((k) => f.type.startsWith(k)));
    const ids = await Promise.all(media.map((f) => actions.importAsset(f)));
    attach(ids.filter((x): x is string => !!x));
  };

  const accepts = (e: DragEvent) =>
    [ASSET_MIME, ASSETS_MIME, "Files"].some((k) => e.dataTransfer.types.includes(k));

  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const many = e.dataTransfer.getData(ASSETS_MIME);
    const one = e.dataTransfer.getData(ASSET_MIME);
    if (many || one) {
      attach(many ? (JSON.parse(many) as string[]) : [one]);
      return;
    }
    void importFiles(Array.from(e.dataTransfer.files));
  };

  const paste = (e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files);
    if (!files.length) return;
    e.preventDefault();
    void importFiles(files);
  };

  return (
    <div
      className={cx("chat-composer", over && "is-over", running && "is-running")}
      onDragOver={(e) => {
        if (!accepts(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setOver(true);
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setOver(false)}
      onDrop={drop}
    >
      {suggestions.length > 0 && (
        <ul className="mention-list menu" role="listbox" aria-label={t("chat.mention.label")}>
          {suggestions.map((s, i) => (
            <li
              key={s.key}
              role="option"
              aria-selected={i === active}
              className={cx("menu-item", i === active && "is-active")}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(s);
              }}
            >
              {s.thumb ? (
                <span
                  className={cx(
                    "mention-thumb",
                    blurAll && s.assetId && !revealed.has(s.assetId) && "is-blurred",
                  )}
                >
                  <img src={s.thumb} alt="" />
                </span>
              ) : s.icon === "template" ? (
                <LayoutTemplate className="mention-icon" aria-hidden />
              ) : s.icon === "brand" ? (
                <Palette className="mention-icon" aria-hidden />
              ) : (
                <User className="mention-icon" aria-hidden />
              )}
              <span className="menu-text">{s.label}</span>
              {s.sub && <span className="menu-aux mention-sub">{s.sub}</span>}
            </li>
          ))}
        </ul>
      )}
      {attachments.length > 0 && (
        <div className="chat-attachments">
          {attachments.map((id) => (
            <span key={id} className="chat-attachment">
              <ChatThumb id={id} small />
              <IconButton
                size="sm"
                className="chat-attachment-rm"
                label={t("chat.removeAttachment")}
                icon={<X />}
                onClick={(e) => detach(id, e.currentTarget.closest(".chat-attachment"))}
              />
            </span>
          ))}
        </div>
      )}
      <div className="chat-input">
        {running && <span className="chat-busy" aria-hidden />}
        <textarea
          ref={box}
          rows={1}
          value={text}
          aria-label={t("chat.input")}
          placeholder={t("chat.placeholder")}
          onChange={(e) => {
            setText(e.target.value);
            setMention(mentionQuery(e.target.value, e.target.selectionStart));
            setActive(0);
          }}
          onKeyDown={onKey}
          onPaste={paste}
          onBlur={() => setMention(null)}
        />
        <div className="chat-bar">
          <Menu>
            <MenuTrigger asChild>
              <IconButton label={t("chat.attach")} icon={<Paperclip />} />
            </MenuTrigger>
            <MenuContent side="top">
              <MenuItem icon={<ImagePlus />} onSelect={() => setPicking(true)}>
                {t("chat.attachLibrary")}
              </MenuItem>
              <MenuItem icon={<Upload />} onSelect={() => fileInput.current?.click()}>
                {t("chat.attachFiles")}
              </MenuItem>
            </MenuContent>
          </Menu>
          <input
            ref={fileInput}
            type="file"
            accept="image/*,video/*"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files?.length) void importFiles(Array.from(e.target.files));
              e.target.value = "";
            }}
          />
          {toolbar}
          {running ? (
            <IconButton
              className="chat-send is-stop"
              label={t("chat.stop")}
              icon={<Square />}
              onClick={onStop}
            />
          ) : (
            <IconButton
              className="chat-send"
              label={t("chat.send")}
              icon={<ArrowUp />}
              disabled={!text.trim()}
              onClick={() => void submit()}
            />
          )}
        </div>
      </div>
      <p className="chat-input-hint t-meta fg-3">{t("chat.hint")}</p>
      <AssetPicker
        open={picking}
        onOpenChange={setPicking}
        onPick={(ids) => {
          setPicking(false);
          attach(ids);
        }}
      />
    </div>
  );
}
