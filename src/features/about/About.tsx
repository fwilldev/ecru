import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, RefreshCw } from "lucide-react";
import { Button, Section } from "../../components";
import { appInfo, updateCheck, updateInstall, type AppInfo, type UpdateInfo } from "../../core";
import { inTauri } from "../../shell/window-controls";

type Phase =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "upToDate" }
  | { kind: "available"; update: UpdateInfo }
  | { kind: "installing" }
  | { kind: "unreachable" }
  | { kind: "failed"; error: string };

export function AboutSection() {
  const { t } = useTranslation();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });

  useEffect(() => {
    if (!inTauri) return;
    appInfo().then(setInfo, () => undefined);
    // Silent on failure: an unreachable update server must never block or nag.
    updateCheck().then(
      (update) => update && setPhase({ kind: "available", update }),
      () => undefined,
    );
  }, []);

  const check = () => {
    setPhase({ kind: "checking" });
    updateCheck().then(
      (update) => setPhase(update ? { kind: "available", update } : { kind: "upToDate" }),
      () => setPhase({ kind: "unreachable" }),
    );
  };

  const install = () => {
    setPhase({ kind: "installing" });
    updateInstall().catch((err: unknown) => setPhase({ kind: "failed", error: String(err) }));
  };

  const rows = info
    ? ([
        ["about.version", info.version],
        ["about.commit", info.commit],
        ["about.channel", info.channel],
      ] as const)
    : [];

  return (
    <Section label={t("about.title")}>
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
            onClick={install}
          >
            {t("about.install")}
          </Button>
        ) : (
          <Button
            icon={<RefreshCw />}
            loading={phase.kind === "checking"}
            disabled={!inTauri}
            onClick={check}
          >
            {t("about.check")}
          </Button>
        )}
      </div>
    </Section>
  );
}
