import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { appInfo, updateCheck, updateInstall, type AppInfo, type UpdateInfo } from "../../core";

type Phase =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "upToDate" }
  | { kind: "available"; update: UpdateInfo }
  | { kind: "installing" }
  | { kind: "unreachable" }
  | { kind: "failed"; error: string };

/** Minimal Settings → About block; Phase 1d restyles it. */
export default function About() {
  const { t } = useTranslation();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });

  useEffect(() => {
    void appInfo().then(setInfo);
    // The startup check stays silent on failure and never blocks anything.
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

  return (
    <section aria-labelledby="about-title">
      <h2 id="about-title">{t("about.title")}</h2>
      {info && (
        <ul>
          <li>{t("about.version", { version: info.version })}</li>
          <li>{t("about.commit", { commit: info.commit })}</li>
          <li>{t("about.channel", { channel: info.channel })}</li>
        </ul>
      )}
      <button
        type="button"
        disabled={phase.kind === "checking" || phase.kind === "installing"}
        onClick={check}
      >
        {t("about.check")}
      </button>
      <p role="status">
        {phase.kind === "checking" && t("about.checking")}
        {phase.kind === "upToDate" && t("about.upToDate")}
        {phase.kind === "available" && t("about.available", { version: phase.update.version })}
        {phase.kind === "installing" && t("about.installing")}
        {phase.kind === "unreachable" && t("about.unreachable")}
        {phase.kind === "failed" && t("about.failed", { error: phase.error })}
      </p>
      {phase.kind === "available" && (
        <button type="button" onClick={install}>
          {t("about.install")}
        </button>
      )}
    </section>
  );
}
