/** The Hires dialog of the asset menu and the Inspector (mounted once; `openHires(id)` shows it). */
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "../../components";
import { useStudio } from "../../data/store";
import { HiresPanel } from "./HiresPanel";
import { closeHires, loadHires, useHires } from "./state";

export function HiresDialog() {
  const { t } = useTranslation();
  const id = useHires((s) => s.dialog);
  const asset = useStudio((s) => s.assets.find((a) => a.id === id) ?? null);
  useEffect(() => {
    if (id) void loadHires();
  }, [id]);
  return (
    <Dialog
      open={!!id && !!asset}
      onOpenChange={(o) => !o && closeHires()}
      title={t("hires.dialogTitle", { name: asset?.modelName ?? "" })}
      description={t("hires.body")}
      wide
    >
      {asset && <HiresPanel source={asset} onStarted={closeHires} />}
    </Dialog>
  );
}
