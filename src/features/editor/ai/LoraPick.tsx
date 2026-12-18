/** LoRA choice of the AI bar for models that take LoRAs: the Composer's library and fit rules. */
import { useTranslation } from "react-i18next";
import { Layers } from "lucide-react";
import type { CatalogModel } from "../../../catalog/types";
import { Button, Popover } from "../../../components";
import { lorasOf, useStudio } from "../../../data/store";
import { loraRef, pickable, scaleRange } from "../../../loras/loras";
import { LoraThumb, useProblemText } from "../../composer/LoraSection";

export interface PickedLora {
  id: string;
  scale: number;
}

export const loraInput = (l: PickedLora[]) =>
  l.map((x) => ({ ref: loraRef(x.id), scale: x.scale }));

export function LoraPick({
  model,
  value,
  onChange,
}: {
  model: CatalogModel;
  value: PickedLora[];
  onChange: (v: PickedLora[]) => void;
}) {
  const { t } = useTranslation();
  const library = useStudio(lorasOf);
  const problemText = useProblemText();
  const support = model.lora;
  if (!support) return null;
  const range = scaleRange(support);
  const scale = Math.min(range.max, Math.max(range.min, 1));
  const full = value.length >= support.max;
  return (
    <Popover
      align="start"
      trigger={
        <Button size="sm" variant="ghost" icon={<Layers />}>
          {value.length ? t("editorAi.lorasN", { count: value.length }) : t("composer.loras")}
        </Button>
      }
    >
      <div
        className="lora-pick"
        style={{ width: "100%" }}
        role="listbox"
        aria-label={t("composer.addLora")}
      >
        {library.length === 0 && <p className="t-meta fg-3">{t("composer.noLibrary")}</p>}
        {pickable(library, model).map(({ lora, problem }) => {
          const used = value.some((x) => x.id === lora.id);
          return (
            <button
              key={lora.id}
              type="button"
              role="option"
              aria-selected={used}
              className="menu-item"
              disabled={!!problem || (!used && full)}
              onClick={() =>
                onChange(
                  used ? value.filter((x) => x.id !== lora.id) : [...value, { id: lora.id, scale }],
                )
              }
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
  );
}
