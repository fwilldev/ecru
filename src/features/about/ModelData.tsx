import { useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw } from "lucide-react";
import { Button, toast } from "../../components";
import { intelSourceOpen, modelNotesCheck } from "../../core";
import { setModelNotesState, useModelNotesState } from "../../data/favorites";
import { inTauri } from "../../shell/window-controls";

/** Settings › About: where the model notes come from, and "Check now" against `ecru-meta`. */
export function ModelDataRow() {
  const { t } = useTranslation();
  const state = useModelNotesState();
  const [busy, setBusy] = useState(false);

  const check = () => {
    setBusy(true);
    modelNotesCheck()
      .then(
        ({ newer, state }) => {
          setModelNotesState(state);
          if (newer)
            toast({
              tone: "ok",
              title: t("about.modelDataNewer", { version: state.version }),
              description: t("about.modelDataNewerBody"),
            });
        },
        () => undefined,
      )
      .finally(() => setBusy(false));
  };
  const openRepo = () =>
    intelSourceOpen("ecru-meta").catch((e: unknown) =>
      toast({ tone: "err", title: t("footer.openFailed"), description: String(e) }),
    );

  return (
    <div className="settings-row" data-setting-id="about.modelData">
      <div>
        <p className="t-strong">{t("about.modelData")}</p>
        <p className="fg-2">{t("about.modelDataBody")}</p>
        {state && (
          <p className="fg-2 t-mono" role="status">
            {t("about.modelDataStatus", {
              source: t(`about.modelDataSource.${state.source}`),
              version: state.version,
              updated: state.updated,
              checked: state.checkedAt
                ? t("about.modelDataChecked", {
                    time: new Date(state.checkedAt).toLocaleString("en-US", {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }),
                  })
                : t("about.modelDataNeverChecked"),
            })}
          </p>
        )}
        <button type="button" className="text-link" disabled={!inTauri} onClick={openRepo}>
          {t("about.modelDataRepo")}
        </button>
      </div>
      <Button icon={<RefreshCw />} loading={busy} onClick={check}>
        {t("about.modelDataCheck")}
      </Button>
    </div>
  );
}
