import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileArchive } from "lucide-react";
import { Badge, Button, PanelHeader, ScrollArea, Section, Select, toast } from "../components";
import { SETTING_TRASH_DAYS, TRASH_DAYS } from "../data/trash";
import { AboutSection } from "../features/about/About";
import { TermsDialog } from "../features/about/Terms";
import { AppearanceSection } from "../features/settings/Appearance";
import { BudgetsSection } from "../features/settings/Budgets";
import { LocalSection } from "../features/settings/Local";
import { McpServerSection } from "../features/settings/McpServer";
import { PromptAiSection } from "../features/settings/PromptAi";
import { ProvidersSection } from "../features/settings/Providers";
import {
  aboutOpen,
  appInfo,
  exportDiagnostics,
  ffmpegStatus,
  settingSet,
  settingsGet,
  type AppInfo,
  type FfmpegStatus,
} from "../core";
import { inTauri } from "./window-controls";

export function SettingsPage() {
  const { t } = useTranslation();
  const [ffmpeg, setFfmpeg] = useState<FfmpegStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [trashDays, setTrashDays] = useState("0");

  useEffect(() => {
    if (!inTauri) return;
    ffmpegStatus().then(setFfmpeg, () => undefined);
    appInfo().then(setInfo, () => undefined);
    settingsGet().then(
      (s) => setTrashDays(s[SETTING_TRASH_DAYS] ?? "0"),
      () => undefined,
    );
  }, []);
  const saveTrashDays = (v: string) => {
    setTrashDays(v);
    settingSet(SETTING_TRASH_DAYS, v).catch((e: unknown) =>
      toast({ tone: "err", title: t("providers.settingFailed"), description: String(e) }),
    );
  };
  const open = (link: "repo" | "website") => () =>
    aboutOpen(link).catch((e: unknown) =>
      toast({ tone: "err", title: t("footer.openFailed"), description: String(e) }),
    );

  const found = !!(ffmpeg?.ffmpeg && ffmpeg.ffprobe);
  const os =
    ffmpeg?.platform === "macos" || ffmpeg?.platform === "windows" ? ffmpeg.platform : "linux";

  const exportDiag = () => {
    setBusy(true);
    exportDiagnostics()
      .then(
        (path) => toast({ tone: "ok", title: t("diagnostics.savedTitle"), description: path }),
        (err: unknown) =>
          toast({ tone: "err", title: t("diagnostics.failedTitle"), description: String(err) }),
      )
      .finally(() => setBusy(false));
  };

  return (
    <div className="page">
      <PanelHeader title={t("nav.settings")} />
      <ScrollArea className="page-body">
        <div className="settings-col">
          <ProvidersSection />
          <PromptAiSection />
          <LocalSection />
          <BudgetsSection />
          <McpServerSection />
          <AppearanceSection />
          <Section label={t("settings.media")}>
            <div className="settings-row">
              <div>
                <p className="t-strong">{t("settings.ffmpeg")}</p>
                <p className="fg-2">
                  {ffmpeg
                    ? found
                      ? t("ffmpeg.found", { version: ffmpeg.ffmpeg?.version ?? "" })
                      : t(`ffmpeg.hint.${os}`)
                    : t("settings.ffmpegUnknown")}
                </p>
              </div>
              {ffmpeg && (
                <Badge tone={found ? "ok" : "warn"}>
                  {t(found ? "settings.detected" : "settings.missing")}
                </Badge>
              )}
            </div>
            <div className="settings-row">
              <div>
                <p className="t-strong">{t("settings.trashAuto")}</p>
                <p className="fg-2">{t("settings.trashAutoBody")}</p>
              </div>
              <Select
                compact
                aria-label={t("settings.trashAuto")}
                value={trashDays}
                disabled={!inTauri}
                onValueChange={saveTrashDays}
                options={TRASH_DAYS.map((d) => ({
                  value: String(d),
                  label: d ? t("settings.trashDays", { count: d }) : t("settings.trashOff"),
                }))}
              />
            </div>
          </Section>
          <Section label={t("settings.diagnostics")}>
            <div className="settings-row">
              <div>
                <p className="t-strong">{t("diagnostics.export")}</p>
                <p className="fg-2">{t("settings.diagnosticsBody")}</p>
              </div>
              <Button
                icon={<FileArchive />}
                loading={busy}
                disabled={!inTauri}
                onClick={exportDiag}
              >
                {t("diagnostics.exportShort")}
              </Button>
            </div>
          </Section>
          <AboutSection />
          <footer className="settings-foot t-meta fg-3">
            <p>{t("footer.partnerNote")}</p>
            <p className="settings-foot-links">
              {info && (
                <span className="t-mono">{t("footer.version", { version: info.version })}</span>
              )}
              <button
                type="button"
                className="text-link"
                disabled={!inTauri}
                onClick={open("repo")}
              >
                {t("footer.github")}
              </button>
              <button
                type="button"
                className="text-link"
                disabled={!inTauri}
                onClick={open("website")}
              >
                {t("footer.website")}
              </button>
              <span>{t("footer.license")}</span>
              <TermsDialog
                trigger={
                  <button type="button" className="text-link">
                    {t("terms.link")}
                  </button>
                }
              />
            </p>
          </footer>
        </div>
      </ScrollArea>
    </div>
  );
}
