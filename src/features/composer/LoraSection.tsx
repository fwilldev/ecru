import { useTranslation } from "react-i18next";
import { Layers, Plus, Sparkles, TriangleAlert, X } from "lucide-react";
import type { CatalogModel } from "../../catalog/types";
import {
  Button,
  IconButton,
  Popover,
  Section,
  Slider,
  Switch,
  Tooltip,
  cx,
} from "../../components";
import type { Lora } from "../../core";
import { actions, lorasOf, useStudio } from "../../data/store";
import {
  loraFileName,
  loraProblem,
  pickable,
  scaleRange,
  type LoraProblem,
} from "../../loras/loras";
import { navigate } from "../../shell/routes";
import { thumbOf } from "../references/common";

/** Preview of a LoRA: its preview image, else a neutral mark. */
export function LoraThumb({ lora, size = 32 }: { lora: Lora | undefined; size?: number }) {
  const src = lora?.previewAssetId ? thumbOf(lora.previewAssetId) : undefined;
  return src ? (
    <img src={src} alt="" width={size} height={size} />
  ) : (
    <span className="lora-mark" style={{ width: size, height: size }} aria-hidden>
      <Layers />
    </span>
  );
}

export function useProblemText() {
  const { t } = useTranslation();
  return (p: LoraProblem, lora: Lora, model: CatalogModel) =>
    t(`composer.loraProblem.${p}`, {
      family: lora.baseFamily,
      families: model.lora?.baseFamilies.join(", ") ?? "",
      provider: lora.provider ?? "",
      file: loraFileName(lora),
    });
}

/** Composer LoRA section: picker filtered to the model's base families, strength per LoRA. */
export function LoraSection({ model }: { model: CatalogModel }) {
  const { t } = useTranslation();
  const c = useStudio((s) => s.composer);
  const library = useStudio(lorasOf);
  const problemText = useProblemText();
  const character = useStudio((s) => s.characters.find((ch) => ch.id === s.composer.character));
  const support = model.lora;
  if (!support) return null;
  const range = scaleRange(support);
  const full = c.loras.length >= support.max;
  const families = support.baseFamilies.join(", ") || t("composer.anyFamily");
  const choices = pickable(library, model);
  const fitting = choices.some((x) => !x.problem);
  // The picked character's own LoRA that fits this model: offered with one click, never added silently.
  const suggestion = character
    ? choices.find(
        (x) =>
          !x.problem &&
          x.lora.characterId === character.id &&
          !c.loras.some((l) => l.id === x.lora.id),
      )?.lora
    : undefined;

  return (
    <Section
      label={t("composer.loras")}
      aux={
        <>
          <span className="t-mono fg-3">
            {t("composer.loraAux", { family: families, n: c.loras.length, max: support.max })}
          </span>
          <Popover
            align="end"
            trigger={
              <IconButton
                size="sm"
                label={full ? t("composer.loraFull", { max: support.max }) : t("composer.addLora")}
                icon={<Plus />}
                disabled={full}
              />
            }
          >
            <div className="lora-pick" role="listbox" aria-label={t("composer.addLora")}>
              {library.length === 0 && (
                <div className="lora-pick-empty">
                  <p className="t-meta fg-3">{t("composer.noLibrary")}</p>
                  <button type="button" className="menu-item" onClick={() => navigate("loras")}>
                    <span className="menu-text">{t("composer.openLoras")}</span>
                  </button>
                </div>
              )}
              {choices.map(({ lora, problem }) => {
                const used = c.loras.some((x) => x.id === lora.id);
                return (
                  <button
                    key={lora.id}
                    type="button"
                    role="option"
                    aria-selected={used}
                    className="menu-item"
                    disabled={!!problem || used}
                    onClick={() => actions.addLora(lora.id)}
                  >
                    <LoraThumb lora={lora} size={24} />
                    <span className="menu-text">
                      {lora.name}
                      {problem && (
                        <span className="lora-why t-meta">{problemText(problem, lora, model)}</span>
                      )}
                    </span>
                    <span className="menu-aux t-mono">
                      {used ? t("composer.loraUsed") : lora.baseFamily || t("composer.noFamily")}
                    </span>
                  </button>
                );
              })}
            </div>
          </Popover>
        </>
      }
    >
      <p className="fg-3 t-meta">{t("composer.loraIntro", { family: families })}</p>
      {suggestion && character && !full && (
        <Button
          size="sm"
          variant="ghost"
          icon={<Sparkles />}
          onClick={() => actions.addLora(suggestion.id)}
        >
          {t("composer.useCharacterLora", { name: character.name })}
        </Button>
      )}
      {(fitting || c.loras.length > 0) && (
        <Switch
          checked={c.autoTrigger}
          onCheckedChange={(autoTrigger) => actions.composer({ autoTrigger })}
          label={t("composer.autoTrigger")}
        />
      )}
      {c.loras.length === 0 && !fitting ? (
        <div className="lora-empty">
          <p className="t-meta fg-2">{t("composer.noFittingLoras")}</p>
          <Button size="sm" variant="ghost" icon={<Layers />} onClick={() => navigate("loras")}>
            {t("composer.openLoras")}
          </Button>
        </div>
      ) : c.loras.length === 0 ? (
        <p className="fg-3 t-meta">{t("composer.noLoras")}</p>
      ) : (
        <div className="loras">
          {c.loras.map((l) => {
            const lora = library.find((x) => x.id === l.id);
            const problem = lora ? loraProblem(lora, model) : null;
            return (
              <div className={cx("lora", problem && "is-problem")} key={l.id}>
                <LoraThumb lora={lora} />
                <div className="lora-top">
                  <span className="t-meta lora-name">{l.name}</span>
                  {problem && lora && (
                    <Tooltip content={problemText(problem, lora, model)}>
                      <span className="lora-warn" tabIndex={0}>
                        <TriangleAlert aria-label={problemText(problem, lora, model)} />
                      </span>
                    </Tooltip>
                  )}
                  <IconButton
                    size="sm"
                    label={t("composer.removeLora")}
                    icon={<X />}
                    onClick={() => actions.removeLora(l.id)}
                  />
                </div>
                <Slider
                  aria-label={t("composer.loraScale", { name: l.name })}
                  value={l.scale}
                  min={range.min}
                  max={range.max}
                  step={0.05}
                  format={(v) => v.toFixed(2)}
                  onValueChange={(scale) => actions.setLoraScale(l.id, scale)}
                />
              </div>
            );
          })}
        </div>
      )}
    </Section>
  );
}
