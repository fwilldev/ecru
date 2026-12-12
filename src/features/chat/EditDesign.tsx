import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Dialog, toast } from "../../components";
import type { LocalOp } from "../editor/localEdit";
import { chat, designOf, saveDesign } from "./backend";
import { DesignPreview } from "./DesignPreview";
import { LocalEditOps } from "./LocalEditStep";
import type { Design } from "./api";

/**
 * "Edit design" on a layout result, without the LLM: the design's layers in the plan card's editor
 * with a live preview; Save renders them again from the original source as a new version (the
 * previous one stays) and adds it to the chat message.
 */
export function EditDesign({
  assetId,
  messageId,
  onOpenChange,
  onSaved,
}: {
  assetId: string;
  messageId: string;
  onOpenChange: (open: boolean) => void;
  onSaved: (assetId: string) => void;
}) {
  const { t } = useTranslation();
  const [design, setDesign] = useState<Design | null>(null);
  const [ops, setOps] = useState<LocalOp[]>([]);
  const [saving, setSaving] = useState(false);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let live = true;
    designOf(assetId).then(
      (d) => {
        if (!live) return;
        if (!d) setMissing(true);
        else {
          setDesign(d);
          setOps(d.ops);
        }
      },
      () => live && setMissing(true),
    );
    return () => {
      live = false;
    };
  }, [assetId]);

  const save = async () => {
    if (!design) return;
    setSaving(true);
    try {
      const id = await saveDesign({
        source: design.source,
        ops,
        revisionOf: assetId,
        name: t("chat.design.versionName"),
      });
      await chat.chatLinkAssets(messageId, [id]);
      onSaved(id);
      toast({ tone: "ok", title: t("chat.design.saved") });
      onOpenChange(false);
    } catch (e) {
      toast({ tone: "err", title: t("chat.design.saveFailed"), description: String(e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      wide
      onOpenChange={onOpenChange}
      title={t("chat.design.editTitle")}
      description={t("chat.design.editBody")}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" loading={saving} disabled={!design} onClick={() => void save()}>
            {t("chat.design.saveVersion")}
          </Button>
        </>
      }
    >
      {missing ? (
        <p className="t-meta fg-3">{t("chat.design.notADesign")}</p>
      ) : design ? (
        <div className="design-edit">
          <DesignPreview source={design.source} ops={ops} max={560} />
          <div className="design-edit-layers">
            <LocalEditOps ops={ops} editable onChange={setOps} />
          </div>
        </div>
      ) : (
        <p className="t-meta fg-3">{t("chat.design.loading")}</p>
      )}
    </Dialog>
  );
}
