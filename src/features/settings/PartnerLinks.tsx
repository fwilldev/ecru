import { useTranslation } from "react-i18next";
import { UserPlus } from "lucide-react";
import { Button, Tag, toast } from "../../components";
import { providerOpen, type ProviderInfo } from "../../core";

/**
 * "Create account". The core resolves the link: a partner link (labelled here) whenever the
 * package is an affiliate one and an id is set. Rendered only in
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
