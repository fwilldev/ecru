import { useTranslation } from "react-i18next";
import { Button, Dialog } from "../../../components";
import { formatUsd } from "../../../catalog/price";
import type { Ctx } from "../actions";
import { useEd } from "../store";
import { answerRemove } from "./retouchTools";

/** The Remove brush runs on release: before the first paid run it says what a stroke costs. */
export function RemovePrice({ c }: { c: Ctx }) {
  const { t } = useTranslation();
  const ask = useEd(c.store, (s) => s.removeAsk);
  const price =
    ask?.usd == null
      ? t("editorAi.priceUnknown")
      : t("editorAi.price", { usd: formatUsd(ask.usd) });
  return (
    <Dialog
      open={!!ask}
      onOpenChange={(o) => !o && answerRemove(c, false)}
      title={t("editorRetouch.removeTitle")}
      description={t(ask?.usd == null ? "editorRetouch.removeUnknown" : "editorRetouch.removeAsk", {
        model: ask?.model.name ?? "",
        price,
      })}
      footer={
        <>
          <Button variant="ghost" data-autofocus onClick={() => answerRemove(c, false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => answerRemove(c, true)}>
            {t("editorRetouch.removeFor", { price })}
          </Button>
        </>
      }
    />
  );
}
