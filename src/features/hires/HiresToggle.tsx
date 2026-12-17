/** Composer: "Hires after generation" with a chip of the current values; the chip opens the form. */
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { CatalogModel } from "../../catalog/types";
import { Button, Checkbox, Popover, Tooltip } from "../../components";
import { offerKey } from "../../data/catalog";
import { LOCAL_UPSCALE, familyDenoise, generatorOf, hiresTemplateFor, isGenerator } from "./hires";
import { HiresPanel, useHiresChoice } from "./HiresPanel";
import { loadHires, setHiresComposer, setHiresSettings, useHires } from "./state";

export function HiresToggle({ model }: { model: CatalogModel | undefined }) {
  const { t } = useTranslation();
  const on = useHires((s) => s.composer);
  const local = useHires((s) => s.localUpscale);
  const {
    catalog,
    settings: s,
    list,
    refiner,
  } = useHiresChoice(
    model ? { width: 1152, height: 1536, provider: model.provider, model: model.model } : null,
  );
  const gen = isGenerator(s.refiner)
    ? generatorOf(s.refiner, { generator: model && offerKey(model) }, catalog)
    : undefined;
  useEffect(() => void loadHires(), []);
  const sameJob =
    on && !gen && !!hiresTemplateFor(catalog, model) && (!refiner || !!refiner.workflow);
  const chip = gen
    ? t("hires.composerChipGenerator", { model: gen.name })
    : refiner
      ? t("hires.composerChip", {
          refiner: refiner.name,
          height: s.height,
          denoise: (s.denoise ?? familyDenoise(refiner)).toFixed(2),
        })
      : t("hires.composerChipUpscale", {
          upscaler:
            s.upscaler === LOCAL_UPSCALE
              ? t("hires.upscalerLocal")
              : (catalog.find((m) => `${m.provider}:${m.model}` === s.upscaler)?.name ??
                s.upscaler),
          height: s.height,
        });
  return (
    <div className="hires-toggle">
      <Tooltip content={t("hires.composerHint")}>
        <div className="auto-tag">
          <Checkbox
            checked={on}
            onCheckedChange={(v) => setHiresComposer(v === true)}
            label={t("hires.composerLabel")}
          />
        </div>
      </Tooltip>
      {on && !list.length && (
        <div className="t-meta fg-3">
          {t("hires.composerNone")}{" "}
          {s.refiner !== "" && local && (
            <Button size="sm" variant="ghost" onClick={() => setHiresSettings({ refiner: "" })}>
              {t("hires.localOnly")}
            </Button>
          )}
        </div>
      )}
      {on && (
        <Popover
          align="start"
          className="hires-popover"
          trigger={
            <Button
              size="sm"
              variant="ghost"
              className="hires-chip"
              aria-label={t("hires.composerEdit")}
            >
              <span className="t-mono">
                {chip}
                {sameJob ? ` · ${t("hires.composerSameJob")}` : ""}
              </span>
            </Button>
          }
        >
          <HiresPanel source={null} settingsOnly generator={model} />
        </Popover>
      )}
    </div>
  );
}
