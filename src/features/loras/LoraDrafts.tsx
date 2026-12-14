import { useTranslation } from "react-i18next";
import { FilePen } from "lucide-react";
import { useStudio } from "../../data/store";
import { dropLoraDraft, useLoraDrafts } from "../../loras/wizard-draft";
import { Thumb } from "../references/common";
import { DeleteButton } from "../references/ReferencesPage";
import { openLoraWizard } from "../references/tab";

/**
 * LoRA wizard drafts (newest first): the character, the step and when it was last changed; a click
 * reopens the wizard where it was left. Drafts of deleted characters are not listed.
 */
export function LoraDrafts() {
  const { t, i18n } = useTranslation();
  const characters = useStudio((s) => s.characters);
  const list = useLoraDrafts().flatMap((d) => {
    const c = characters.find((x) => x.id === d.characterId);
    return c ? [{ ...d, character: c }] : [];
  });
  if (!list.length) return null;
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" });
  return (
    <div className="trainings lora-drafts" aria-label={t("loras.drafts")}>
      <p className="t-label">{t("loras.drafts")}</p>
      <ul className="ref-list">
        {list.map(({ characterId, draft, updatedAt, character }) => {
          const face = character.images.find((i) => i.view === "face")?.assetId;
          return (
            <li key={characterId} className="ref-row training-row">
              <button
                type="button"
                className="lora-draft-open"
                onClick={() => openLoraWizard(characterId)}
              >
                {face ? (
                  <span className="lora-draft-thumb">
                    <Thumb id={face} />
                  </span>
                ) : (
                  <FilePen aria-hidden />
                )}
                <span className="training-text">
                  <span className="t-strong">{t("loras.draftName", { name: character.name })}</span>
                  <span className="t-mono t-meta fg-3">
                    {t("loras.draftMeta", {
                      step: t(`loraWizard.step.${draft.step}`),
                      n: draft.step,
                      when: updatedAt ? when.format(updatedAt) : "—",
                    })}
                  </span>
                </span>
              </button>
              <DeleteButton
                label={t("loras.draftDelete")}
                confirm={t("loras.draftDeleteConfirm")}
                onConfirm={() => dropLoraDraft(characterId)}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
