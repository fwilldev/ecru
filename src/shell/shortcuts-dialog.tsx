import { useTranslation } from "react-i18next";
import { Dialog, Kbd } from "../components";
import { SHORTCUTS, shortcutIds, type ShortcutGroup } from "../shortcuts/registry";

const GROUPS: ShortcutGroup[] = [
  "general",
  "navigation",
  "studio",
  "timeline",
  "editorTools",
  "editorSelection",
  "editorLayers",
  "editorView",
  "editorPainting",
  "editor",
  "editorText",
];

export function ShortcutGroups() {
  const { t } = useTranslation();
  return (
    <div className="shortcut-groups">
      {GROUPS.map((g) => (
        <section key={g}>
          <h3 className="t-label">{t(`shortcuts.groups.${g}`)}</h3>
          <ul className="shortcut-list">
            {shortcutIds
              .filter((id) => SHORTCUTS[id].group === g)
              .map((id) => (
                <li key={id}>
                  <span>{t(`shortcuts.actions.${id}`)}</span>
                  <Kbd shortcut={id} />
                </li>
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("shortcuts.title")} wide>
      <ShortcutGroups />
    </Dialog>
  );
}
