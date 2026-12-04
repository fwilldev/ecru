import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Images,
  Layers,
  PanelLeftClose,
  PlugZap,
  Sparkles,
  UserSquare,
  Wrench,
} from "lucide-react";
import { Button, EmptyState, IconButton, PanelHeader } from "../components";
import { navigate } from "./routes";

export function StudioPage() {
  const { t } = useTranslation();
  return (
    <div className="studio">
      <aside className="composer">
        <PanelHeader
          title={t("studio.composer")}
          actions={<IconButton label={t("studio.collapse")} icon={<PanelLeftClose />} disabled />}
        />
        <EmptyState
          compact
          icon={<PlugZap />}
          title={t("studio.noProviderTitle")}
          body={t("studio.noProviderBody")}
          actions={
            <Button variant="primary" onClick={() => navigate("settings")}>
              {t("studio.setUpProvider")}
            </Button>
          }
        />
      </aside>
      <section className="timeline">
        <PanelHeader title={t("studio.timeline")} meta={t("studio.assetCount", { count: 0 })} />
        <div className="timeline-canvas">
          <EmptyState
            icon={<Sparkles />}
            title={t("studio.emptyTitle")}
            body={t("studio.emptyBody")}
          />
        </div>
      </section>
    </div>
  );
}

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

export function LibraryPage() {
  const { t } = useTranslation();
  return (
    <Placeholder
      title={t("nav.library")}
      icon={<Images />}
      empty={t("library.emptyTitle")}
      body={t("library.emptyBody")}
      action={t("common.openStudio")}
      onAction={() => navigate("studio")}
    />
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
