import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { History, Trash2 } from "lucide-react";
import { Button, Dialog, Section, Select, toast } from "../../components";
import { activityApi } from "../../data/activity-log";
import { actions, useStudio } from "../../data/store";

/** Days finished activity is kept ("0" = forever); the core prunes at start and every 6 h. */
const RETENTION = ["7", "30", "90", "365", "0"];

/** Settings › Data: how long the activity history is kept, a link to it, and Clear. */
export function ActivitySettings() {
  const { t } = useTranslation();
  const scenario = useStudio((s) => s.scenario);
  const [days, setDays] = useState("30");
  const [confirm, setConfirm] = useState(false);

  useEffect(() => {
    activityApi()
      .retention()
      .then(
        (v) => setDays(RETENTION.includes(v) ? v : "30"),
        () => undefined,
      );
  }, [scenario]);

  const save = (v: string) => {
    setDays(v);
    activityApi()
      .setRetention(v)
      .catch((e: unknown) =>
        toast({ tone: "err", title: t("providers.settingFailed"), description: String(e) }),
      );
  };

  return (
    <Section label={t("activity.settings.title")}>
      <div className="settings-row" data-setting-id="data.activity">
        <div>
          <p className="t-strong">{t("activity.settings.retention")}</p>
          <p className="fg-2">{t("activity.settings.retentionBody")}</p>
        </div>
        <Select
          compact
          aria-label={t("activity.settings.retention")}
          value={days}
          onValueChange={save}
          options={RETENTION.map((d) => ({
            value: d,
            label:
              d === "0"
                ? t("activity.settings.forever")
                : t("activity.settings.days", { count: Number(d) }),
          }))}
        />
      </div>
      <div className="settings-row">
        <div>
          <p className="t-strong">{t("activity.settings.open")}</p>
          <p className="fg-2">{t("activity.settings.openBody")}</p>
        </div>
        <Button icon={<History />} onClick={() => actions.openActivity()}>
          {t("activity.settings.openButton")}
        </Button>
      </div>
      <div className="settings-row" data-setting-id="data.activityClear">
        <div>
          <p className="t-strong">{t("activity.settings.clear")}</p>
          <p className="fg-2">{t("activity.settings.clearBody")}</p>
        </div>
        <Button variant="danger" icon={<Trash2 />} onClick={() => setConfirm(true)}>
          {t("activity.settings.clear")}
        </Button>
      </div>
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t("activity.settings.clearTitle")}
        description={t("activity.settings.clearBody")}
        footer={
          <>
            <Button variant="ghost" data-autofocus onClick={() => setConfirm(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirm(false);
                void actions.clearActivity();
              }}
            >
              {t("activity.settings.clearConfirm")}
            </Button>
          </>
        }
      />
    </Section>
  );
}
