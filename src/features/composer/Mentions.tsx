/** Reference images in the prompt: the "@" strip and the line Ecru puts in front (`data/refs.ts`). */
import { useEffect, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { TriangleAlert } from "lucide-react";
import type { CatalogModel } from "../../catalog/types";
import { Switch, Tooltip, cx } from "../../components";
import { mediaOf } from "../../data/assets";
import { lostMentions, mention, numberedSlots, refLine, withReferences } from "../../data/refs";
import { actions, refPrompt, sentPrompt, useStudio } from "../../data/store";

/** Whether the caret sits right behind a fresh "@" (not inside an e-mail address or handle). */
export const mentionQuery = (text: string, caret: number) =>
  /(^|[\s(,.;:])@$/.test(text.slice(0, caret));

/** Puts `text` at the caret (replacing the "@" that asked for it) and keeps the caret behind it. */
export function insertMention(
  el: HTMLTextAreaElement | null,
  prompt: string,
  text: string,
  onChange: (prompt: string) => void,
) {
  const start = el?.selectionStart ?? prompt.length;
  const end = el?.selectionEnd ?? prompt.length;
  const head = prompt.slice(0, start).replace(/@$/, "");
  const tail = prompt.slice(end);
  const put = `${head && !/\s$|\($/.test(head) ? " " : ""}${text}${/^[\s,.;:!?)]/.test(tail) ? "" : " "}`;
  onChange(head + put + tail);
  const caret = head.length + put.length;
  requestAnimationFrame(() => {
    el?.focus();
    el?.setSelectionRange(caret, caret);
  });
}

/** The filled references as a row under the prompt; arrows and Enter work from the text field. */
export function MentionStrip({
  input,
  slots,
  onPick,
  onClose,
}: {
  input: RefObject<HTMLTextAreaElement | null>;
  /** Numbered slot indexes. */
  slots: number[];
  onPick: (n: number) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const filled = useStudio((s) => s.composer.slots);
  const assets = useStudio((s) => s.assets);
  const [active, setActive] = useState(0);
  const items = slots.flatMap((i, k) => {
    const a = assets.find((x) => x.id === filled[i]);
    return a ? [{ n: k + 1, a }] : [];
  });
  useEffect(() => {
    const el = input.current;
    const key = (e: KeyboardEvent) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      const item = items[active];
      if (step) setActive((active + step + items.length) % items.length);
      else if ((e.key === "Enter" || e.key === "Tab") && item) onPick(item.n);
      else if (e.key === "Escape") onClose();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    el?.addEventListener("keydown", key);
    return () => el?.removeEventListener("keydown", key);
  });
  return (
    <div className="mentions" role="listbox" aria-label={t("composer.mention")}>
      {items.map(({ n, a }, k) => (
        <button
          key={n}
          type="button"
          role="option"
          aria-selected={k === active}
          className="mention"
          onPointerEnter={() => setActive(k)}
          // Keeps the caret in the prompt.
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => onPick(n)}
        >
          <img src={mediaOf(a).thumb} alt="" />
          <span className="t-meta">{mention(n)}</span>
        </button>
      ))}
    </div>
  );
}

/** "Reference images: …" as it will be sent, with its switch; warns about mentions without image. */
export function RefLine({ model }: { model: CatalogModel | undefined }) {
  const { t } = useTranslation();
  const c = useStudio((s) => s.composer);
  const characters = useStudio((s) => s.characters);
  if (!model || model.promptField === null) return null;
  const r = refPrompt({ composer: c, characters }, model);
  const lost = lostMentions(c.prompt, r.slots, r.filled);
  const prompt = sentPrompt(c);
  const line = refLine(prompt, { ...r, auto: true });
  const count = numberedSlots(r.slots).filter((i) => r.filled[i]).length;
  return (
    <>
      {lost.length > 0 && (
        <p className="ref-lost t-meta" role="status">
          <TriangleAlert aria-hidden />
          {t("composer.mentionLost", { names: lost.join(", ") })}
        </p>
      )}
      {count > 0 && line && (
        <div className="phrase-chip ref-line">
          <Switch
            checked={r.auto}
            onCheckedChange={actions.setAutoRefs}
            label={<span className="t-label">{t("composer.autoRefs")}</span>}
          />
          <Tooltip
            content={t("composer.phraseSent", { prompt: withReferences(prompt, r) })}
            side="top"
          >
            <span className={cx("phrase-text t-mono t-meta", !r.auto && "is-off")} tabIndex={0}>
              {t("composer.phrasePlus", { text: line })}
            </span>
          </Tooltip>
        </div>
      )}
    </>
  );
}
