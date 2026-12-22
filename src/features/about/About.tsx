import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Coffee, Download, RefreshCw } from "lucide-react";
import { Button, Section, Tooltip } from "../../components";
import { appInfo, type AppInfo } from "../../core";
import { openKofi } from "../../shell/support";
import { inTauri } from "../../shell/window-controls";
import { ModelDataRow } from "./ModelData";
import { NoticesDialog } from "./Terms";
import { checkForUpdate, installUpdate, useUpdatePhase } from "./update";

export function AboutSection() {
  const { t } = useTranslation();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const phase = useUpdatePhase();

  useEffect(() => {
    if (inTauri) appInfo().then(setInfo, () => undefined);
  }, []);

  const rows = info
    ? ([
        ["about.version", info.version],
        ["about.commit", info.commit],
        ["about.channel", info.channel],
      ] as const)
    : [];

  return (
    <Section label={t("about.title")}>
      <div className="settings-row" role="note">
        <div>
          <p className="t-strong">{t("beta.title")}</p>
          <p className="fg-2">{t("beta.body")}</p>
        </div>
      </div>
      {rows.map(([key, value]) => (
        <div className="settings-row" key={key}>
          <p className="t-strong">{t(key)}</p>
          <p className="t-mono fg-2">{value}</p>
        </div>
      ))}
      <div className="settings-row">
        <div>
          <p className="t-strong">{t("about.updates")}</p>
          <p className="fg-2" role="status">
            {phase.kind === "checking" && t("about.checking")}
            {phase.kind === "upToDate" && t("about.upToDate")}
            {phase.kind === "available" && t("about.available", { version: phase.update.version })}
            {phase.kind === "installing" && t("about.installing")}
            {phase.kind === "unreachable" && t("about.unreachable")}
            {phase.kind === "failed" && t("about.failed", { error: phase.error })}
          </p>
        </div>
        {phase.kind === "available" || phase.kind === "installing" ? (
          <Button
            variant="primary"
            icon={<Download />}
            loading={phase.kind === "installing"}
            onClick={() => void installUpdate()}
          >
            {t("about.install")}
          </Button>
        ) : (
          <Button
            icon={<RefreshCw />}
            loading={phase.kind === "checking"}
            disabled={!inTauri}
            onClick={() => void checkForUpdate()}
          >
            {t("about.check")}
          </Button>
        )}
      </div>
      <div className="settings-row" data-setting-id="about.support">
        <div>
          <p className="t-strong">{t("support.title")}</p>
          <p className="fg-2">{t("support.body")}</p>
        </div>
        <Button icon={<Coffee />} disabled={!inTauri} onClick={openKofi}>
          {t("support.open")}
        </Button>
      </div>
      <ModelDataRow />
      <div className="settings-row">
        <div>
          <p className="t-strong">{t("about.notices")}</p>
          <p className="fg-2">{t("about.noticesHint")}</p>
        </div>
        <NoticesDialog trigger={<Button>{t("about.noticesShow")}</Button>} />
      </div>
    </Section>
  );
}

/** Unobtrusive top bar notice; renders only once an update is known. */
export function UpdateNotice() {
  const { t } = useTranslation();
  const phase = useUpdatePhase();
  if (phase.kind !== "available" && phase.kind !== "installing") return null;
  return (
    <Tooltip
      content={
        phase.kind === "available"
          ? t("about.available", { version: phase.update.version })
          : t("about.installing")
      }
    >
      <Button
        size="sm"
        variant="ghost"
        icon={<Download />}
        loading={phase.kind === "installing"}
        aria-label={t("about.install")}
        onClick={() => void installUpdate()}
      >
        <span className="tb-word">{t("about.install")}</span>
      </Button>
    </Tooltip>
  );
}
