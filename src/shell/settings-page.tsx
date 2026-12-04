import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileArchive, PlugZap } from "lucide-react";
import { Badge, Button, EmptyState, PanelHeader, ScrollArea, Section, toast } from "../components";
import { AboutSection } from "../features/about/About";
import { exportDiagnostics, ffmpegStatus, type FfmpegStatus } from "../core";
import { inTauri } from "./window-controls";

export function SettingsPage() {
  const { t } = useTranslation();
  const [ffmpeg, setFfmpeg] = useState<FfmpegStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (inTauri) ffmpegStatus().then(setFfmpeg, () => undefined);
  }, []);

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
          <Section label={t("settings.providers")}>
            <EmptyState
              compact
              icon={<PlugZap />}
              title={t("settings.noProvidersTitle")}
              body={t("settings.noProvidersBody")}
            />
          </Section>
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
        </div>
      </ScrollArea>
    </div>
  );
}
