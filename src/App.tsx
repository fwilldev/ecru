import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import About from "./features/about/About";
import {
  exportDiagnostics,
  ffmpegStatus,
  onRouterStatus,
  routerStatus,
  type FfmpegStatus,
  type RouterStatus,
} from "./core";

export default function App() {
  const { t } = useTranslation();
  const [router, setRouter] = useState<RouterStatus | null>(null);
  const [ffmpeg, setFfmpeg] = useState<FfmpegStatus | null>(null);
  const [diagnostics, setDiagnostics] = useState<string | null>(null);

  useEffect(() => {
    const unlisten = onRouterStatus(setRouter);
    void routerStatus().then(setRouter);
    void ffmpegStatus().then(setFfmpeg);
    return () => void unlisten.then((u) => u());
  }, []);

  const exportDiag = () =>
    exportDiagnostics().then(
      (path) => setDiagnostics(t("diagnostics.saved", { path })),
      (err: unknown) => setDiagnostics(t("diagnostics.failed", { error: String(err) })),
    );

  const platform =
    ffmpeg?.platform === "macos" || ffmpeg?.platform === "windows" ? ffmpeg.platform : "linux";

  return (
    <main className="shell">
      <header>
        <h1>{t("app.name")}</h1>
        <p>{t("app.tagline")}</p>
        {router && (
          <p role="status">
            {t("router.label", {
              state: t(`router.state.${router.state}`),
              version: router.version ?? "?",
              port: router.port ?? "-",
            })}
          </p>
        )}
        {router?.error && <p>{router.error}</p>}
        {router?.backup && <p>{t("router.backup", { path: router.backup })}</p>}
      </header>
      <section>
        <h2>{t("placeholder.title")}</h2>
        <p>{t("placeholder.body")}</p>
      </section>
      {ffmpeg && (
        <section>
          <p>
            {ffmpeg.ffmpeg && ffmpeg.ffprobe
              ? t("ffmpeg.found", { version: ffmpeg.ffmpeg.version })
              : t("ffmpeg.missing")}
          </p>
          {!(ffmpeg.ffmpeg && ffmpeg.ffprobe) && <p>{t(`ffmpeg.hint.${platform}`)}</p>}
        </section>
      )}
      <section>
        <button type="button" onClick={() => void exportDiag()}>
          {t("diagnostics.export")}
        </button>
        {diagnostics && <p>{diagnostics}</p>}
      </section>
      <About />
    </main>
  );
}
