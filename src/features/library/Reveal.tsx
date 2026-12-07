import { useTranslation } from "react-i18next";
import { Eye, EyeOff } from "lucide-react";
import { actions, useStudio } from "../../data/store";

/**
 * Eye toggle over a result while "Blur all" is on: reveals it, or blurs it again. A plain button,
 * not an IconButton: grids render hundreds of them and a tooltip per item is not worth it.
 */
export function Reveal({ id }: { id: string }) {
  const { t } = useTranslation();
  const blurAll = useStudio((s) => s.blurAll);
  const revealed = useStudio((s) => s.revealed.has(id));
  if (!blurAll) return null;
  const label = t(revealed ? "blur.hide" : "blur.reveal");
  return (
    <button
      type="button"
      className={revealed ? "reveal-eye nodrag is-revealed" : "reveal-eye nodrag"}
      aria-label={label}
      aria-pressed={revealed}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        actions.toggleReveal(id);
      }}
    >
      {revealed ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
    </button>
  );
}
