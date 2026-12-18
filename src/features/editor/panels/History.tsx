import { useTranslation } from "react-i18next";
import { cx } from "../../../components";
import type { TKey } from "../../../i18n";
import { useEd, type EdStore } from "../store";

/** Undo steps, oldest first; clicking one jumps there (later steps stay until a new edit). */
export function HistoryPanel({ store }: { store: EdStore }) {
  const { t } = useTranslation();
  const history = useEd(store, (s) => s.history);
  const index = useEd(store, (s) => s.index);
  return (
    <ol className="edp-history" aria-label={t("editorPro.history.title")}>
      {history.map((e, i) => (
        <li key={i}>
          <button
            type="button"
            className={cx("edp-step", i === index && "is-on", i > index && "is-future")}
            aria-current={i === index ? "step" : undefined}
            onClick={() => store.goto(i)}
          >
            {t(`editorPro.history.${e.label.replace(/-/g, "_")}` as TKey)}
          </button>
        </li>
      ))}
    </ol>
  );
}
