import { useTranslation } from "react-i18next";
import { Eye } from "lucide-react";
import { actions } from "../../data/store";

/**
 * Eye button over a blurred result. A plain button, not an IconButton: grids render hundreds of
 * them and a tooltip per item is not worth it.
 */
export function Reveal({ id }: { id: string }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="reveal-eye nodrag"
      aria-label={t("blur.reveal")}
      title={t("blur.reveal")}
      onClick={(e) => {
        e.stopPropagation();
        actions.reveal(id);
      }}
    >
      <Eye aria-hidden />
    </button>
  );
}
