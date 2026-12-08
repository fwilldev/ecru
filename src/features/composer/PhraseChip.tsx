import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Pencil, RotateCcw } from "lucide-react";
import { Button, IconButton, Popover, Switch, Textarea, Tooltip, cx } from "../../components";
import { actions, sentPrompt, useStudio } from "../../data/store";

/** "+ Character phrase" under the character choice: appended on submit, switchable and editable. */
export function PhraseChip() {
  const { t } = useTranslation();
  const c = useStudio((s) => s.composer);
  const [open, setOpen] = useState(false);
  if (!c.character || !c.phrase) return null;
  const { on, text, wear, wearOn } = c.phrase;
  return (
    <div className="phrase-chip">
      <Switch
        checked={on}
        onCheckedChange={(v) => actions.setPhrase({ on: v })}
        label={<span className="t-label">{t("composer.phrase")}</span>}
      />
      <Tooltip content={t("composer.phraseSent", { prompt: sentPrompt(c) })} side="top">
        <span className={cx("phrase-text t-mono t-meta", !on && "is-off")} tabIndex={0}>
          {t("composer.phrasePlus", { text })}
        </span>
      </Tooltip>
      <Popover
        open={open}
        onOpenChange={setOpen}
        align="end"
        trigger={<IconButton size="sm" label={t("composer.phraseEdit")} icon={<Pencil />} />}
      >
        <PhraseEditor text={text} onDone={() => setOpen(false)} />
      </Popover>
      {wear && (
        <div className="phrase-wear">
          <Switch
            checked={wearOn}
            onCheckedChange={(v) => actions.setPhrase({ wearOn: v })}
            label={<span className="t-label">{t("composer.outfitWear")}</span>}
          />
          <Tooltip content={t("composer.phraseSent", { prompt: sentPrompt(c) })} side="top">
            <span className={cx("phrase-text t-mono t-meta", !wearOn && "is-off")} tabIndex={0}>
              {t("composer.outfitWearing", { text: wear })}
            </span>
          </Tooltip>
        </div>
      )}
    </div>
  );
}

function PhraseEditor({ text, onDone }: { text: string; onDone: () => void }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(text);
  const save = (value: string) => {
    actions.setPhrase({ text: value, on: true });
    onDone();
  };
  return (
    <div className="phrase-edit">
      <Textarea
        aria-label={t("composer.phrase")}
        value={draft}
        rows={3}
        onChange={(e) => setDraft(e.target.value)}
      />
      <p className="t-meta fg-3">{t("composer.phraseHint")}</p>
      <div className="phrase-edit-actions">
        <Button size="sm" variant="ghost" icon={<RotateCcw />} onClick={() => save("")}>
          {t("composer.phraseReset")}
        </Button>
        <Button size="sm" variant="primary" onClick={() => save(draft)}>
          {t("composer.phraseSave")}
        </Button>
      </div>
    </div>
  );
}
