import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Section, Slider, Switch } from "../../components";
import { BG_DIM } from "../../data/appearance";
import { actions, useStudio } from "../../data/store";
import { inTauri } from "../../shell/window-controls";
import monolith from "../../assets/ecru-bg-monolith-4k.webp";

export function AppearanceSection() {
  const { t } = useTranslation();
  const { on, dim } = useStudio((s) => s.background);
  return (
    <Section label={t("appearance.title")}>
      <div className="settings-row" data-setting-id="appearance.background">
        <div>
          <p className="t-strong">{t("appearance.background")}</p>
          <p className="fg-2">{t("appearance.backgroundBody")}</p>
        </div>
        <Switch
          checked={on}
          disabled={!inTauri}
          onCheckedChange={(v) => actions.setBackground({ on: v })}
          label={t(on ? "common.on" : "common.off")}
        />
      </div>
      {on && (
        <div className="settings-row">
          <div>
            <p className="t-strong">{t("appearance.dim")}</p>
            <p className="fg-2">{t("appearance.dimBody")}</p>
          </div>
          <div className="appearance-dim">
            <Slider
              value={dim}
              min={BG_DIM.min}
              max={BG_DIM.max}
              step={5}
              aria-label={t("appearance.dim")}
              format={(v) => t("appearance.percent", { value: v })}
              onValueChange={(v) => actions.setBackground({ dim: v }, false)}
              onValueCommit={(v) => actions.setBackground({ dim: v })}
            />
          </div>
        </div>
      )}
    </Section>
  );
}

/** One composited layer behind the app: image, navy dim, static grain tile (shell.css). */
export function AppBackground() {
  const { on, dim } = useStudio((s) => s.background);
  if (!on) return null;
  return (
    <div
      className="app-bg"
      aria-hidden
      style={{ backgroundImage: `url(${monolith})`, "--bg-dim": dim / 100 } as CSSProperties}
    />
  );
}
