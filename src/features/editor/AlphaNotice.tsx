/** The editor is an early version: a badge with a short explanation, and one line on its home page. */
import { useTranslation } from "react-i18next";
import { Bug, X } from "lucide-react";
import { Button, IconButton, Popover, toast } from "../../components";
import { aboutIssues } from "../../core";
import { inTauri } from "../../shell/window-controls";
import { setAiPrefs, useAiPrefs } from "./ai/prefs";

function ReportButton() {
  const { t } = useTranslation();
  return (
    <Button
      size="sm"
      variant="ghost"
      icon={<Bug />}
      disabled={!inTauri}
      onClick={() =>
        void aboutIssues().catch((e: unknown) =>
          toast({ tone: "err", title: t("footer.openFailed"), description: String(e) }),
        )
      }
    >
      {t("help.issues")}
    </Button>
  );
}

export function AlphaBadge() {
  const { t } = useTranslation();
  return (
    <Popover
      trigger={
        <button type="button" className="edp-alpha t-label" title={t("editorPro.alpha.title")}>
          {t("editorPro.alpha.label")}
        </button>
      }
    >
      <div className="edp-alpha-pop">
        <p className="t-strong">{t("editorPro.alpha.title")}</p>
        <p className="fg-2">{t("editorPro.alpha.unstable")}</p>
        <p className="fg-2">{t("editorPro.alpha.safe")}</p>
        <div>
          <ReportButton />
        </div>
      </div>
    </Popover>
  );
}

export function AlphaLine() {
  const { t } = useTranslation();
  const hidden = useAiPrefs().alphaHidden;
  if (hidden) return null;
  return (
    <div className="edh-alpha" role="note">
      <p className="t-meta fg-2">{t("editorPro.alpha.line")}</p>
      <ReportButton />
      <IconButton
        label={t("editorPro.alpha.dismiss")}
        icon={<X />}
        onClick={() => setAiPrefs({ alphaHidden: true })}
      />
    </div>
  );
}
