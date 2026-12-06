import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { UserPlus } from "lucide-react";
import { Button, Section, Switch, Tag, toast } from "../../components";
import { providerOpen, settingSet, settingsGet, type ProviderInfo } from "../../core";
import { inTauri } from "../../shell/window-controls";

/** app.db; anything but `false` keeps partner links on (src-tauri/src/affiliates.rs). */
export const SETTING_PARTNER_LINKS = "partnerLinks.show";

/**
 * "Create account". The core resolves the link: a partner link (labelled here) only when the
 * package is an affiliate one, an id is set and "Show partner links" is on. Rendered only in
 * Settings › Providers and onboarding, never next to media or model lists.
 */
export function CreateAccount({ p }: { p: ProviderInfo }) {
  const { t } = useTranslation();
  if (!p.signup) return null;
  return (
    <div className="pv-signup">
      <Button
        size="sm"
        icon={<UserPlus />}
        onClick={() =>
          providerOpen(p.id, "signup").catch((e: unknown) =>
            toast({ tone: "err", title: t("providers.openFailed"), description: String(e) }),
          )
        }
      >
        {t("providers.createAccount")}
      </Button>
      {p.signup.affiliate && (
        <p className="pv-partner t-meta fg-2">
          <Tag>{t("partner.label")}</Tag>
          <span>{t("partner.disclosure")}</span>
        </p>
      )}
    </div>
  );
}

export function PartnerLinksSection({ onChanged }: { onChanged: () => void }) {
  const { t } = useTranslation();
  const [on, setOn] = useState(true);
  useEffect(() => {
    if (inTauri)
      settingsGet().then(
        (s) => setOn(s[SETTING_PARTNER_LINKS] !== "false"),
        () => undefined,
      );
  }, []);
  const toggle = (value: boolean) => {
    setOn(value);
    settingSet(SETTING_PARTNER_LINKS, String(value)).then(onChanged, (e: unknown) =>
      toast({ tone: "err", title: t("providers.settingFailed"), description: String(e) }),
    );
  };
  return (
    <Section label={t("partner.section")}>
      <div className="settings-row">
        <div>
          <p className="t-strong">{t("partner.toggleTitle")}</p>
          <p className="fg-2">{t("partner.toggleBody")}</p>
        </div>
        <Switch
          checked={on}
          disabled={!inTauri}
          onCheckedChange={toggle}
          label={t(on ? "common.on" : "common.off")}
        />
      </div>
    </Section>
  );
}
