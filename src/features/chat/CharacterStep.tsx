import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { ArrowRight } from "lucide-react";
import { Button, Textarea } from "../../components";
import { useStudio } from "../../data/store";
import { isExtraView } from "../../characters/characters";
import { outfitName } from "../../characters/fields";
import {
  characterChanges,
  findCharacter,
  findOutfit,
  isOutfitSide,
  stepImages,
  type CharacterChange,
  type CharacterStepArgs,
} from "../../characters/step";
import { openCharacter } from "../references/tab";
import { ChatThumb } from "./Gallery";
import { stepRef } from "./state";

/** "Save outfit “Handwerk” to Ecru", "Update Ecru", … */
export function characterTitle(a: CharacterStepArgs, t: TFunction, outfit?: string) {
  return t(`chat.character.op.${a.character_op}`, {
    name: a.character,
    outfit: outfit ?? outfitName(a.outfit ?? ""),
    to: outfitName(a.rename ?? ""),
  });
}

const viewLabel = (view: string, t: TFunction) =>
  isExtraView(view)
    ? t("chat.character.extra")
    : view === "front"
      ? t("characters.front")
      : t(`views.${view}`, { defaultValue: view });

/** A `character` step on the plan card: diff of the text, editable outfit prompt, images per view. */
export function CharacterStepBody({
  args: a,
  editable,
  done,
  onEdit,
}: {
  args: CharacterStepArgs;
  editable: boolean;
  done: boolean;
  onEdit: (patch: Partial<CharacterStepArgs>) => void;
}) {
  const { t } = useTranslation();
  const characters = useStudio((s) => s.characters);
  // Before the run the diff is against the saved character; afterwards the plan only shows what it did.
  const ch = done ? undefined : findCharacter(characters, a.character);
  const changes = done ? [] : characterChanges(ch, a);
  const outfitPrompt = a.character_op === "add_outfit" || a.character_op === "update_outfit";
  const saved = done && findCharacter(characters, a.rename?.trim() || a.character);
  const label = (k: CharacterChange["key"]): string =>
    k === "name"
      ? t("chat.character.name")
      : k === "phrase"
        ? t("chat.character.phrase")
        : t(`characters.field.${k}`);

  return (
    <>
      <p className="plan-reason t-meta fg-3">
        {a.character_op === "remove_outfit"
          ? t("chat.character.removeHint", { name: a.character })
          : t("chat.character.noModel")}
      </p>
      {outfitPrompt &&
        (editable ? (
          <Textarea
            className="plan-prompt"
            aria-label={t("chat.character.outfitPrompt")}
            value={a.outfit_prompt ?? findOutfit(ch, a.outfit)?.prompt ?? ""}
            rows={2}
            onChange={(e) => onEdit({ outfit_prompt: e.target.value })}
          />
        ) : (
          a.outfit_prompt && <p className="plan-prompt-text t-meta">{a.outfit_prompt}</p>
        ))}
      {changes.length > 0 && (
        <dl className="plan-char-diff t-meta">
          {changes.map((c) => (
            <div key={c.key}>
              <dt className="fg-3">{label(c.key)}</dt>
              <dd>
                {c.from && <s className="fg-3">{c.from}</s>}
                {c.from && <ArrowRight aria-hidden />}
                {c.to || <em className="fg-3">{t("chat.character.empty")}</em>}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <StepImages args={a} />
      {saved && (
        <p className="plan-char-done t-meta">
          {t("chat.character.saved", { name: saved.name })}
          <Button size="sm" variant="ghost" onClick={() => openCharacter(saved.id)}>
            {t("chat.character.open")}
          </Button>
        </p>
      )}
    </>
  );
}

function StepImages({ args }: { args: CharacterStepArgs }) {
  const { t } = useTranslation();
  const list = stepImages(args);
  if (!list.length) return null;
  return (
    <div className="plan-char-images">
      {list.map(({ view, id }) => {
        const step = stepRef(id);
        return (
          <figure key={view} className={isOutfitSide(view) ? "is-side" : undefined}>
            {step ? (
              <span className="chip">
                {t(step[1] ? "chat.plan.stepFrame" : "chat.plan.stepResult", { n: step[0] })}
              </span>
            ) : (
              <ChatThumb id={id} small />
            )}
            <figcaption className="t-label fg-3">{viewLabel(view, t)}</figcaption>
          </figure>
        );
      })}
    </div>
  );
}
