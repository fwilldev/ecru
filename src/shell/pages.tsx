import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Layers, UserSquare, Wrench } from "lucide-react";
import { Button, EmptyState, PanelHeader } from "../components";
import { navigate } from "./routes";

function Placeholder({
  title,
  icon,
  empty,
  body,
  action,
  onAction,
}: {
  title: string;
  icon: ReactNode;
  empty: string;
  body: string;
  action: string;
  onAction: () => void;
}) {
  return (
    <div className="page">
      <PanelHeader title={title} />
      <div className="page-body">
        <EmptyState
          icon={icon}
          title={empty}
          body={body}
          actions={<Button onClick={onAction}>{action}</Button>}
        />
      </div>
    </div>
  );
}

export function ToolsPage() {
  const { t } = useTranslation();
  return (
    <Placeholder
      title={t("nav.tools")}
      icon={<Wrench />}
      empty={t("tools.emptyTitle")}
      body={t("tools.emptyBody")}
      action={t("common.openLibrary")}
      onAction={() => navigate("library")}
    />
  );
}

export function ReferencesPage() {
  const { t } = useTranslation();
  return (
    <Placeholder
      title={t("nav.references")}
      icon={<UserSquare />}
      empty={t("references.emptyTitle")}
      body={t("references.emptyBody")}
      action={t("common.openLibrary")}
      onAction={() => navigate("library")}
    />
  );
}

export function LorasPage() {
  const { t } = useTranslation();
  return (
    <Placeholder
      title={t("nav.loras")}
      icon={<Layers />}
      empty={t("loras.emptyTitle")}
      body={t("loras.emptyBody")}
      action={t("common.openSettings")}
      onAction={() => navigate("settings")}
    />
  );
}
