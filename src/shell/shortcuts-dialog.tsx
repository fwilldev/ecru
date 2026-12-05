import { useTranslation } from "react-i18next";
import { Dialog, Kbd } from "../components";
import { SHORTCUTS, shortcutIds, type ShortcutGroup } from "../shortcuts/registry";

const GROUPS: ShortcutGroup[] = ["general", "navigation", "studio", "timeline"];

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
    </Dialog>
  );
}
