/** Composer: "Hires after generation" with a chip of the current values; the chip opens the form. */
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { CatalogModel } from "../../catalog/types";
import { Button, Checkbox, Popover, Tooltip } from "../../components";
import { LOCAL_UPSCALE, familyDenoise, hiresTemplateFor } from "./hires";
import { HiresPanel, useHiresChoice } from "./HiresPanel";
import { loadHires, setHiresComposer, setHiresSettings, useHires } from "./state";

export function HiresToggle({ model }: { model: CatalogModel | undefined }) {
  const { t } = useTranslation();
  const on = useHires((s) => s.composer);
  const local = useHires((s) => s.localUpscale);
  const { catalog, settings: s, list, refiner } = useHiresChoice(null);
  useEffect(() => void loadHires(), []);
  const sameJob = on && !!hiresTemplateFor(catalog, model) && (!refiner || !!refiner.workflow);
  const chip = refiner
    ? t("hires.composerChip", {
        refiner: refiner.name,
        height: s.height,
        denoise: (s.denoise ?? familyDenoise(refiner)).toFixed(2),
      })
    : t("hires.composerChipUpscale", {
        upscaler:
          s.upscaler === LOCAL_UPSCALE
            ? t("hires.upscalerLocal")
            : (catalog.find((m) => `${m.provider}:${m.model}` === s.upscaler)?.name ?? s.upscaler),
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
          <HiresPanel source={null} settingsOnly />
        </Popover>
      )}
    </div>
  );
}
